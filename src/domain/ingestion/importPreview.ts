/**
 * Normalisation et validation d'une feuille mappée, AVANT toute écriture.
 * Produit les enregistrements prêts pour la RPC `ingest_normalized_rows`, un statut par ligne,
 * la liste des anomalies (bloquantes ou non) et les doublons / contradictions internes au fichier.
 *
 * Règles :
 *  - une cellule vide ou illisible ne devient jamais 0 ;
 *  - une ligne contradictoire n'est jamais « corrigée » en silence : elle est rejetée et expliquée ;
 *  - deux lignes identiques pour la même clé : la seconde est ignorée (doublon) ;
 *  - deux lignes différentes pour la même clé : les deux sont rejetées (contradiction).
 */
import { DATASETS, getField, type DatasetId, type FieldDefinition } from "./datasets";
import type { ColumnMapping } from "./columnMapping";
import type { RawSheet } from "./tabularReader";
import {
  DEFAULT_PARSE_OPTIONS, addDaysIso, daysBetweenIso, isBlank, parseBooleanValue, parseDateTimeValue, parseDateValue,
  parseEnumValue, parseIntegerValue, parseMonthValue, parseNumberValue, type Parsed, type ParseOptions,
} from "./valueParsers";

export type Severity = "error" | "warning";

export interface RowIssue {
  rowNumber: number | null;
  field?: string;
  column?: string;
  severity: Severity;
  code: string;
  message: string;
  rawValue?: string;
}

export type RowStatus = "valid" | "warning" | "error" | "duplicate";

export interface RowResult {
  rowNumber: number;
  status: RowStatus;
  issues: RowIssue[];
}

export type NormalizedRecord = Record<string, string | number | boolean | null | Record<string, unknown>> & { natural_key: string };

export interface PreviewOptions {
  parse: ParseOptions;
  /** Date d'extraction du fichier (ISO) : date d'observation de toutes ses données. */
  observedAt: string;
  /** Statut appliqué quand l'export ne contient pas de colonne statut (ex. « réservations actives »). */
  defaultStatus?: "confirmed" | "tentative" | null;
  revenueBasis?: "net_of_tax" | "gross" | "unknown";
  defaultCurrency?: string;
  /** Tarifs concurrents au format large : une colonne par concurrent. */
  wideCompetitorColumns?: number[];
  /** Capacité connue de l'hôtel, pour contrôler les chambres totales. */
  hotelCapacity?: number | null;
  now?: Date;
}

export interface ImportPreview {
  dataset: DatasetId;
  records: NormalizedRecord[];
  rows: RowResult[];
  issues: RowIssue[];
  blockingErrors: string[];
  notes: string[];
  summary: {
    rowsRead: number;
    rowsAccepted: number;
    rowsWithWarnings: number;
    rowsRejected: number;
    duplicatesInFile: number;
    conflictsInFile: number;
    recordsToWrite: number;
    emptyCellsIgnored: number;
    dateRange: { start: string; end: string } | null;
  };
}

interface Ctx {
  sheet: RawSheet;
  mapping: ColumnMapping;
  options: PreviewOptions;
  dataset: DatasetId;
  rowIndex: number;
  issues: RowIssue[];
}

function rowNumberOf(ctx: Ctx): number {
  return ctx.sheet.rowNumbers[ctx.rowIndex] ?? ctx.rowIndex + 2;
}

function issue(ctx: Ctx, severity: Severity, code: string, message: string, field?: string, raw?: unknown) {
  const col = field !== undefined ? ctx.mapping[field] : undefined;
  ctx.issues.push({
    rowNumber: rowNumberOf(ctx),
    field: field ? getField(ctx.dataset, field).label : undefined,
    column: col !== undefined && col !== null ? ctx.sheet.headers[col] : undefined,
    severity, code, message,
    rawValue: raw === undefined || raw === null ? undefined : raw instanceof Date ? raw.toISOString() : String(raw),
  });
}

function rawOf(ctx: Ctx, field: string): unknown {
  const col = ctx.mapping[field];
  return col === null || col === undefined ? undefined : ctx.sheet.rows[ctx.rowIndex][col];
}

function mapped(ctx: Ctx, field: string): boolean {
  const col = ctx.mapping[field];
  return col !== null && col !== undefined;
}

/** Lit un champ typé ; signale l'anomalie et renvoie null si la valeur est absente ou invalide. */
function read(ctx: Ctx, field: string, scale?: number): string | number | boolean | null {
  const def: FieldDefinition = getField(ctx.dataset, field);
  const raw = rawOf(ctx, field);
  if (raw === undefined) return null;
  const p = ctx.options.parse;
  let parsed: Parsed<string | number | boolean>;
  switch (def.type) {
    case "date": parsed = parseDateValue(raw, p); break;
    case "datetime": parsed = parseDateTimeValue(raw, p); break;
    case "integer": parsed = parseIntegerValue(raw, p); break;
    case "number": case "money": case "percent": parsed = parseNumberValue(raw, p); break;
    case "boolean": parsed = parseBooleanValue(raw); break;
    case "enum": parsed = parseEnumValue(raw, def.enumValues ?? {}); break;
    case "month_or_date": parsed = parseMonthValue(raw, p); if (!parsed.ok && !parsed.empty) parsed = parseDateValue(raw, p); break;
    default: parsed = isBlank(raw) ? { ok: false, empty: true, reason: "vide" } : { ok: true, value: String(raw).trim().slice(0, 200) };
  }
  if (!parsed.ok) {
    if (parsed.empty) {
      if (def.required) issue(ctx, "error", "required_missing", `${def.label} manquant(e)`, field, raw);
      return null;
    }
    issue(ctx, def.required ? "error" : "warning", "invalid_value", `${def.label} : ${parsed.reason}${def.required ? "" : " (valeur ignorée, laissée inconnue)"}`, field, raw);
    return null;
  }
  if (typeof parsed.value === "number" && scale) return Number((parsed.value * scale).toFixed(4));
  return parsed.value;
}

/** Une colonne en fractions (0,85) plutôt qu'en pourcentages (85) : facteur 100, sinon 1. */
function fractionScale(sheet: RawSheet, column: number | null | undefined, parse: ParseOptions): number {
  if (column === null || column === undefined) return 1;
  const values = sheet.rows.map((r) => parseNumberValue(r[column], parse)).filter((v) => v.ok).map((v) => (v as { value: number }).value);
  if (values.length === 0) return 1;
  return values.every((v) => v >= 0 && v <= 1) && values.some((v) => v > 0 && v < 1) ? 100 : 1;
}

function rawPayload(ctx: Ctx, extra: Record<string, unknown> = {}): Record<string, unknown> {
  const values: Record<string, string> = {};
  for (const [field, col] of Object.entries(ctx.mapping)) {
    if (col === null || col === undefined) continue;
    const v = ctx.sheet.rows[ctx.rowIndex][col];
    if (!isBlank(v)) values[ctx.sheet.headers[col]] = v instanceof Date ? v.toISOString() : String(v);
    void field;
  }
  return { sheet: ctx.sheet.name, row: rowNumberOf(ctx), values, ...extra };
}

function money2(n: number | null): number | null {
  return n === null ? null : Math.round(n * 100) / 100;
}

// ---------------------------------------------------------------------------
// Normaliseurs par jeu de données (une ligne source → 0..n enregistrements)
// ---------------------------------------------------------------------------

function normalizeReservation(ctx: Ctx): NormalizedRecord[] {
  const id = read(ctx, "external_reservation_id") as string | null;
  const line = read(ctx, "line_ref") as string | null;
  let status = mapped(ctx, "status") ? (read(ctx, "status") as string | null) : (ctx.options.defaultStatus ?? null);
  const arrival = read(ctx, "arrival_date") as string | null;
  let departure = read(ctx, "departure_date") as string | null;
  const nights = read(ctx, "nights") as number | null;
  const bookedAt = read(ctx, "booked_at") as string | null;
  const updatedAt = read(ctx, "source_updated_at") as string | null;
  let cancelledAt = read(ctx, "cancelled_at") as string | null;
  let rooms = read(ctx, "rooms_count") as number | null;
  const guests = read(ctx, "guests_count") as number | null;
  const revenue = read(ctx, "room_revenue") as number | null;
  const currencyRaw = read(ctx, "currency") as string | null;

  if (!id || !status || !arrival) return [];
  if (!departure && nights !== null) {
    if (nights < 1) { issue(ctx, "error", "invalid_nights", "Nombre de nuits inférieur à 1", "nights", nights); return []; }
    departure = addDaysIso(arrival, nights);
  }
  if (!departure) { issue(ctx, "error", "departure_missing", "Départ manquant et aucune colonne Nuits exploitable", "departure_date"); return []; }
  const los = daysBetweenIso(arrival, departure);
  if (los <= 0) { issue(ctx, "error", "departure_before_arrival", `Départ (${departure}) antérieur ou égal à l'arrivée (${arrival})`, "departure_date"); return []; }
  if (los > 365) { issue(ctx, "error", "stay_too_long", `Séjour de ${los} nuits : vérifiez les dates`, "departure_date"); return []; }
  if (nights !== null && mapped(ctx, "departure_date") && nights !== los) {
    issue(ctx, "error", "nights_mismatch", `Nuits (${nights}) incohérentes avec arrivée/départ (${los} nuits)`, "nights", nights);
    return [];
  }
  if (rooms === null) {
    if (mapped(ctx, "rooms_count")) issue(ctx, "warning", "rooms_assumed", "Nombre de chambres vide : 1 chambre retenue", "rooms_count");
    rooms = 1;
  }
  if (rooms < 1 || rooms > 500) { issue(ctx, "error", "invalid_rooms", `Nombre de chambres invalide (${rooms})`, "rooms_count", rooms); return []; }
  if (guests !== null && (guests < 1 || guests > 2000)) { issue(ctx, "warning", "invalid_guests", `Nombre de personnes ignoré (${guests})`, "guests_count", guests); }
  if (revenue !== null && revenue < 0) { issue(ctx, "error", "negative_revenue", "Montant négatif", "room_revenue", revenue); return []; }
  if (revenue === 0 && status === "confirmed") issue(ctx, "warning", "zero_revenue", "Montant à 0 € sur une réservation confirmée (gratuité ?)", "room_revenue", revenue);
  if (cancelledAt && status !== "cancelled") {
    issue(ctx, "warning", "cancel_date_ignored", `Date d'annulation ignorée : le statut est « ${status} »`, "cancelled_at", cancelledAt);
    cancelledAt = null;
  }
  if (bookedAt && cancelledAt && cancelledAt < bookedAt) { issue(ctx, "error", "cancel_before_booking", "Annulation antérieure à la création", "cancelled_at", cancelledAt); return []; }
  if (bookedAt && bookedAt.slice(0, 10) > arrival && status !== "cancelled") issue(ctx, "warning", "booked_after_arrival", "Création postérieure à l'arrivée", "booked_at", bookedAt);
  const observedAt = ctx.options.observedAt;
  for (const [field, value] of [["booked_at", bookedAt], ["source_updated_at", updatedAt], ["cancelled_at", cancelledAt]] as const) {
    if (value && value > observedAt) issue(ctx, "warning", "after_extraction", `Date postérieure à la date d'extraction déclarée (${observedAt.slice(0, 16).replace("T", " ")}) : vérifiez cette dernière`, field, value);
  }
  const currency = (currencyRaw ?? ctx.options.defaultCurrency ?? "EUR").toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) { issue(ctx, "error", "invalid_currency", `Devise invalide « ${currency} »`, "currency", currencyRaw); return []; }
  if (status === "checked_out" && departure > observedAt.slice(0, 10)) issue(ctx, "warning", "checked_out_future", "Statut « parti » pour un départ futur", "status", status);

  return [{
    natural_key: `${id}#${line ?? "1"}`,
    reservation_key: `${id}#${line ?? "1"}`,
    external_reservation_id: id,
    channel_reference: read(ctx, "channel_reference") as string | null,
    status,
    booked_at: bookedAt,
    source_updated_at: updatedAt,
    cancelled_at: cancelledAt,
    arrival_date: arrival,
    departure_date: departure,
    rooms_count: rooms,
    guests_count: guests !== null && guests >= 1 && guests <= 2000 ? guests : null,
    room_type_label: read(ctx, "room_type") as string | null,
    rate_plan_label: read(ctx, "rate_plan") as string | null,
    channel: read(ctx, "channel") as string | null,
    segment: read(ctx, "segment") as string | null,
    room_revenue: money2(revenue),
    revenue_basis: ctx.options.revenueBasis ?? "unknown",
    currency,
    raw_payload: rawPayload(ctx),
  }];
}

function normalizeDailyPerformance(ctx: Ctx, scales: Record<string, number>): NormalizedRecord[] {
  const date = read(ctx, "stay_date") as string | null;
  const total = read(ctx, "total_rooms") as number | null;
  const ooo = read(ctx, "out_of_order_rooms") as number | null;
  const available = read(ctx, "rooms_available") as number | null;
  const sold = read(ctx, "rooms_sold") as number | null;
  const revenue = read(ctx, "room_revenue") as number | null;
  const adr = read(ctx, "adr") as number | null;
  const occ = read(ctx, "occupancy_pct", scales.occupancy_pct) as number | null;
  const bar = read(ctx, "current_bar") as number | null;
  if (!date) return [];
  const values = { total, ooo, available, sold, revenue, adr, occ, bar };
  if (Object.values(values).every((v) => v === null)) {
    issue(ctx, "error", "no_measure", "Aucune mesure renseignée sur cette date");
    return [];
  }
  for (const [field, v] of [["total_rooms", total], ["out_of_order_rooms", ooo], ["rooms_available", available], ["rooms_sold", sold], ["room_revenue", revenue]] as const) {
    if (v !== null && v < 0) { issue(ctx, "error", "negative_value", "Valeur négative", field, v); return []; }
  }
  if (adr !== null && adr <= 0) { issue(ctx, "error", "invalid_adr", "Prix moyen nul ou négatif", "adr", adr); return []; }
  if (bar !== null && bar <= 0) { issue(ctx, "error", "invalid_bar", "Tarif public nul ou négatif", "current_bar", bar); return []; }
  if (occ !== null && (occ < 0 || occ > 100)) { issue(ctx, "error", "invalid_occupancy", `Taux d'occupation hors 0-100 (${occ})`, "occupancy_pct", occ); return []; }
  if (total !== null && ooo !== null && ooo > total) { issue(ctx, "error", "ooo_over_total", "Hors service supérieur aux chambres totales", "out_of_order_rooms", ooo); return []; }
  const sellable = total !== null ? total - (ooo ?? 0) : null;
  if (total !== null && available !== null && ooo !== null && available > total - ooo) {
    issue(ctx, "error", "available_over_sellable", `Chambres restantes (${available}) supérieures aux chambres vendables (${total - ooo})`, "rooms_available", available);
    return [];
  }
  if (total !== null && sold !== null && sold > total) issue(ctx, "warning", "overbooking", `Chambres vendues (${sold}) supérieures aux chambres totales (${total}) : surbooking ?`, "rooms_sold", sold);
  if (total !== null && sold !== null && available !== null && sold + available > total) {
    issue(ctx, "warning", "inventory_sum", `Vendues + restantes (${sold + available}) > chambres totales (${total})`, "rooms_available", available);
  }
  if (revenue !== null && revenue > 0 && sold === 0) { issue(ctx, "error", "revenue_without_sales", "Chiffre d'affaires sans chambre vendue", "room_revenue", revenue); return []; }
  if (adr !== null && revenue !== null && sold !== null && sold > 0) {
    const computed = revenue / sold;
    if (Math.abs(computed - adr) / adr > 0.02) issue(ctx, "warning", "adr_mismatch", `ADR déclaré ${adr} ≠ CA / chambres vendues ${computed.toFixed(2)}`, "adr", adr);
  }
  if (occ !== null && sold !== null && sellable !== null && sellable > 0) {
    const computed = (sold / sellable) * 100;
    const computedTotal = total ? (sold / total) * 100 : computed;
    if (Math.abs(computed - occ) > 2 && Math.abs(computedTotal - occ) > 2) {
      issue(ctx, "warning", "occupancy_mismatch", `Occupation déclarée ${occ} % ≠ vendues / vendables ${computed.toFixed(1)} %`, "occupancy_pct", occ);
    }
  }
  if (total !== null && ctx.options.hotelCapacity && total !== ctx.options.hotelCapacity) {
    issue(ctx, "warning", "capacity_mismatch", `Chambres totales (${total}) différentes de la capacité enregistrée de l'hôtel (${ctx.options.hotelCapacity})`, "total_rooms", total);
  }
  return [{
    natural_key: date,
    stay_date: date,
    total_rooms: total,
    out_of_order_rooms: ooo,
    rooms_available: available,
    rooms_sold: sold,
    room_revenue: money2(revenue),
    adr: money2(adr),
    occupancy_pct: occ === null ? null : Math.round(occ * 100) / 100,
    current_bar: money2(bar),
    raw_payload: rawPayload(ctx),
  }];
}

function competitorCell(ctx: Ctx, raw: unknown, statusHint: string | null): { amount: number | null; status: string } | "empty" | "invalid" {
  if (isBlank(raw)) return statusHint && statusHint !== "available" ? { amount: null, status: statusHint } : "empty";
  const n = parseNumberValue(raw, ctx.options.parse);
  if (n.ok) {
    if (statusHint && statusHint !== "available") return { amount: null, status: statusHint };
    return { amount: n.value, status: "available" };
  }
  const st = parseEnumValue(raw, getField("competitor_rates", "availability_status").enumValues ?? {});
  if (st.ok) return { amount: null, status: st.value === "available" ? "unknown" : st.value };
  return "invalid";
}

function normalizeCompetitorRates(ctx: Ctx): NormalizedRecord[] {
  const date = read(ctx, "stay_date") as string | null;
  if (!date) return [];
  const statusHint = read(ctx, "availability_status") as string | null;
  const common = {
    room_type_label: read(ctx, "room_type_label") as string | null,
    rate_plan_label: read(ctx, "rate_plan_label") as string | null,
    los_nights: read(ctx, "los_nights") as number | null,
    guests_count: read(ctx, "guests_count") as number | null,
    breakfast_included: read(ctx, "breakfast_included") as boolean | null,
    refundable: read(ctx, "refundable") as boolean | null,
    channel: read(ctx, "channel") as string | null,
    currency: ((read(ctx, "currency") as string | null) ?? ctx.options.defaultCurrency ?? "EUR").toUpperCase(),
  };
  if (common.los_nights !== null && (common.los_nights < 1 || common.los_nights > 60)) { issue(ctx, "warning", "invalid_los", "Durée de séjour ignorée", "los_nights", common.los_nights); common.los_nights = null; }
  if (common.guests_count !== null && (common.guests_count < 1 || common.guests_count > 20)) { issue(ctx, "warning", "invalid_guests", "Nombre de personnes ignoré", "guests_count", common.guests_count); common.guests_count = null; }
  const pairs: { name: string; raw: unknown; header?: string }[] = [];
  const wide = ctx.options.wideCompetitorColumns ?? [];
  if (wide.length > 0) {
    for (const col of wide) pairs.push({ name: ctx.sheet.headers[col], raw: ctx.sheet.rows[ctx.rowIndex][col], header: ctx.sheet.headers[col] });
  } else {
    const name = read(ctx, "competitor_name") as string | null;
    if (!name) return [];
    if (!mapped(ctx, "rate_amount") && !statusHint) { issue(ctx, "error", "no_rate", "Ni tarif ni disponibilité"); return []; }
    pairs.push({ name, raw: rawOf(ctx, "rate_amount") ?? "" });
  }
  const out: NormalizedRecord[] = [];
  for (const p of pairs) {
    const cell = competitorCell(ctx, p.raw, statusHint);
    if (cell === "empty") { emptyCells.count++; continue; }
    if (cell === "invalid") {
      ctx.issues.push({ rowNumber: rowNumberOf(ctx), field: "Tarif", column: p.header ?? (ctx.mapping.rate_amount != null ? ctx.sheet.headers[ctx.mapping.rate_amount] : undefined), severity: "error", code: "invalid_rate", message: `Tarif de « ${p.name} » illisible`, rawValue: String(p.raw) });
      continue;
    }
    if (statusHint && statusHint !== "available" && !isBlank(p.raw) && parseNumberValue(p.raw, ctx.options.parse).ok) {
      issue(ctx, "warning", "rate_ignored_status", `Tarif ignoré pour « ${p.name} » : statut « ${statusHint} »`, "availability_status", p.raw);
    }
    if (cell.amount !== null && (cell.amount <= 0 || cell.amount >= 100000)) {
      ctx.issues.push({ rowNumber: rowNumberOf(ctx), field: "Tarif", column: p.header, severity: "error", code: "rate_out_of_range", message: `Tarif hors bornes pour « ${p.name} » (${cell.amount})`, rawValue: String(p.raw) });
      continue;
    }
    if (!/^[A-Z]{3}$/.test(common.currency)) { issue(ctx, "error", "invalid_currency", `Devise invalide « ${common.currency} »`, "currency"); return []; }
    const key = [p.name.toLowerCase(), date, common.room_type_label ?? "", common.rate_plan_label ?? "", common.los_nights ?? "", common.guests_count ?? "", common.channel ?? ""].join("|");
    out.push({
      natural_key: key,
      competitor_name: p.name.slice(0, 200),
      stay_date: date,
      rate_amount: money2(cell.amount),
      availability_status: cell.status,
      ...common,
      raw_payload: rawPayload(ctx, p.header ? { competitorColumn: p.header } : {}),
    });
  }
  return out;
}

const emptyCells = { count: 0 };

function normalizeMarketDemand(ctx: Ctx, scales: Record<string, number>): NormalizedRecord[] {
  const date = read(ctx, "stay_date") as string | null;
  const index = read(ctx, "demand_index", scales.demand_index) as number | null;
  const level = read(ctx, "demand_level") as string | null;
  const occ = read(ctx, "market_occupancy_pct", scales.market_occupancy_pct) as number | null;
  if (!date) return [];
  if (index === null && level === null && occ === null) { issue(ctx, "error", "no_measure", "Aucune mesure de demande sur cette date"); return []; }
  if (index !== null && (index < 0 || index > 100)) { issue(ctx, "error", "invalid_demand", `Indice hors 0-100 (${index})`, "demand_index", index); return []; }
  if (occ !== null && (occ < 0 || occ > 100)) { issue(ctx, "error", "invalid_occupancy", `Occupation hors 0-100 (${occ})`, "market_occupancy_pct", occ); return []; }
  return [{ natural_key: date, stay_date: date, demand_index: index === null ? null : Math.round(index * 100) / 100, demand_level: level, market_occupancy_pct: occ === null ? null : Math.round(occ * 100) / 100, note: read(ctx, "note") as string | null, raw_payload: rawPayload(ctx) }];
}

function normalizeBudget(ctx: Ctx, scales: Record<string, number>, monthlyDates: boolean): NormalizedRecord[] {
  const raw = rawOf(ctx, "period");
  const month = parseMonthValue(raw, ctx.options.parse);
  let granularity: "month" | "day";
  let periodStart: string | null;
  if (month.ok) { granularity = "month"; periodStart = month.value; }
  else {
    periodStart = read(ctx, "period") as string | null;
    if (!periodStart) return [];
    granularity = monthlyDates ? "month" : "day";
  }
  const rooms = read(ctx, "rooms_sold_target") as number | null;
  const occ = read(ctx, "occupancy_target_pct", scales.occupancy_target_pct) as number | null;
  const adr = read(ctx, "adr_target") as number | null;
  const revenue = read(ctx, "room_revenue_target") as number | null;
  if ([rooms, occ, adr, revenue].every((v) => v === null)) { issue(ctx, "error", "no_measure", "Aucun objectif renseigné"); return []; }
  if (rooms !== null && rooms < 0) { issue(ctx, "error", "negative_value", "Objectif négatif", "rooms_sold_target", rooms); return []; }
  if (occ !== null && (occ < 0 || occ > 100)) { issue(ctx, "error", "invalid_occupancy", `Occupation hors 0-100 (${occ})`, "occupancy_target_pct", occ); return []; }
  if (adr !== null && adr <= 0) { issue(ctx, "error", "invalid_adr", "ADR nul ou négatif", "adr_target", adr); return []; }
  if (revenue !== null && revenue < 0) { issue(ctx, "error", "negative_value", "CA négatif", "room_revenue_target", revenue); return []; }
  if (rooms && adr && revenue !== null && Math.abs(rooms * adr - revenue) / Math.max(revenue, 1) > 0.02) {
    issue(ctx, "warning", "budget_mismatch", `Chambres × ADR (${(rooms * adr).toFixed(0)}) ≠ CA objectif (${revenue})`, "room_revenue_target", revenue);
  }
  return [{ natural_key: `${granularity}|${periodStart}`, granularity, period_start: granularity === "month" ? `${periodStart.slice(0, 7)}-01` : periodStart, rooms_sold_target: rooms, occupancy_target_pct: occ, adr_target: money2(adr), room_revenue_target: money2(revenue) }];
}

// ---------------------------------------------------------------------------

function fingerprint(record: NormalizedRecord): string {
  const { raw_payload: _ignored, ...rest } = record;
  void _ignored;
  return JSON.stringify(rest);
}

export function buildImportPreview(sheet: RawSheet, dataset: DatasetId, mapping: ColumnMapping, options: PreviewOptions): ImportPreview {
  const def = DATASETS[dataset];
  const parse = options.parse ?? DEFAULT_PARSE_OPTIONS;
  const blockingErrors: string[] = [];
  const notes: string[] = [];
  const now = options.now ?? new Date();
  const observed = new Date(options.observedAt);
  if (!Number.isFinite(observed.getTime())) blockingErrors.push("Date d'extraction du fichier invalide.");
  else if (observed.getTime() > now.getTime() + 5 * 60_000) blockingErrors.push("La date d'extraction du fichier est dans le futur.");

  const wide = dataset === "competitor_rates" && (options.wideCompetitorColumns?.length ?? 0) > 0;
  for (const f of def.fields.filter((x) => x.required)) {
    if (mapped({ mapping } as Ctx, f.key)) continue;
    if (f.key === "status" && options.defaultStatus) continue;
    if (f.key === "competitor_name" && wide) continue;
    blockingErrors.push(f.key === "status"
      ? "Colonne Statut non mappée : mappez-la, ou indiquez explicitement que le fichier ne contient que des réservations confirmées."
      : `Champ obligatoire non mappé : ${f.label}.`);
  }
  if (dataset === "reservations" && !mapped({ mapping } as Ctx, "departure_date") && !mapped({ mapping } as Ctx, "nights")) {
    blockingErrors.push("Mappez la colonne Départ ou la colonne Nuits.");
  }
  if (def.requireOneOf && !def.requireOneOf.some((k) => mapped({ mapping } as Ctx, k))) {
    blockingErrors.push(`Mappez au moins une mesure parmi : ${def.requireOneOf.map((k) => getField(dataset, k).label).join(", ")}.`);
  }
  const usedColumns = Object.values(mapping).filter((c): c is number => c !== null);
  if (new Set(usedColumns).size !== usedColumns.length) blockingErrors.push("Une même colonne est affectée à plusieurs champs.");

  const scales: Record<string, number> = {};
  for (const f of def.fields.filter((x) => x.type === "percent" || x.key === "demand_index")) {
    scales[f.key] = fractionScale(sheet, mapping[f.key], parse);
    if (scales[f.key] === 100) notes.push(`${f.label} : valeurs lues comme des fractions (0,85) et converties en pourcentage (85).`);
  }
  let monthlyDates = false;
  if (dataset === "budget_targets" && mapping.period !== null && mapping.period !== undefined) {
    const col = mapping.period;
    const dates = sheet.rows.map((r) => (parseMonthValue(r[col], parse).ok ? null : parseDateValue(r[col], parse))).filter((d) => d && d.ok).map((d) => (d as { value: string }).value);
    monthlyDates = dates.length > 0 && dates.every((d) => d.endsWith("-01")) && new Set(dates.map((d) => d.slice(0, 7))).size === dates.length;
    if (monthlyDates) notes.push("Toutes les dates tombent le 1er du mois : objectifs lus comme mensuels.");
  }

  const allIssues: RowIssue[] = [];
  const rows: RowResult[] = [];
  const records: NormalizedRecord[] = [];
  const recordRow: number[] = [];
  emptyCells.count = 0;

  if (blockingErrors.length === 0) {
    sheet.rows.forEach((_, rowIndex) => {
      const ctx: Ctx = { sheet, mapping, options: { ...options, parse }, dataset, rowIndex, issues: [] };
      let produced: NormalizedRecord[] = [];
      switch (dataset) {
        case "reservations": produced = normalizeReservation(ctx); break;
        case "daily_performance": produced = normalizeDailyPerformance(ctx, scales); break;
        case "competitor_rates": produced = normalizeCompetitorRates(ctx); break;
        case "market_demand": produced = normalizeMarketDemand(ctx, scales); break;
        case "budget_targets": produced = normalizeBudget(ctx, scales, monthlyDates); break;
      }
      const hasError = ctx.issues.some((i) => i.severity === "error");
      // Une ligne de tarifs concurrents au format large peut produire des enregistrements valides
      // même si une cellule est illisible : seules les cellules en erreur sont écartées.
      const keep = dataset === "competitor_rates" ? produced : hasError ? [] : produced;
      for (const r of keep) { records.push(r); recordRow.push(rowIndex); }
      const status: RowStatus = hasError && keep.length === 0 ? "error" : ctx.issues.length > 0 ? "warning" : "valid";
      rows.push({ rowNumber: rowNumberOf(ctx), status, issues: ctx.issues });
      allIssues.push(...ctx.issues);
    });
  }

  // Doublons et contradictions internes au fichier.
  const byKey = new Map<string, number[]>();
  records.forEach((r, i) => { const list = byKey.get(r.natural_key) ?? []; list.push(i); byKey.set(r.natural_key, list); });
  const drop = new Set<number>();
  let duplicatesInFile = 0, conflictsInFile = 0;
  for (const [key, idx] of byKey) {
    if (idx.length < 2) continue;
    const fps = idx.map((i) => fingerprint(records[i]));
    const firstRow = rows[recordRow[idx[0]]].rowNumber;
    if (fps.every((f) => f === fps[0])) {
      for (const i of idx.slice(1)) {
        drop.add(i); duplicatesInFile++;
        const rr = rows[recordRow[i]];
        const msg: RowIssue = { rowNumber: rr.rowNumber, severity: "warning", code: "duplicate_in_file", message: `Doublon exact de la ligne ${firstRow} : ignoré` };
        rr.issues.push(msg); allIssues.push(msg);
        if (rr.status !== "error") rr.status = "duplicate";
      }
    } else {
      conflictsInFile++;
      const rowList = idx.map((i) => rows[recordRow[i]].rowNumber).join(", ");
      const hint = dataset === "reservations" ? " (réservation multi-chambres ? mappez la colonne Ligne / chambre)" : "";
      for (const i of idx) {
        drop.add(i);
        const rr = rows[recordRow[i]];
        const msg: RowIssue = { rowNumber: rr.rowNumber, severity: "error", code: "conflict_in_file", message: `Valeurs contradictoires pour la même clé « ${key} » (lignes ${rowList})${hint}` };
        rr.issues.push(msg); allIssues.push(msg);
        rr.status = "error";
      }
    }
  }
  const finalRecords = records.filter((_, i) => !drop.has(i));

  // Tarifs concurrents aberrants (comparés à la médiane du fichier pour la même date).
  if (dataset === "competitor_rates") {
    const byDate = new Map<string, number[]>();
    for (const r of finalRecords) if (typeof r.rate_amount === "number") { const l = byDate.get(String(r.stay_date)) ?? []; l.push(r.rate_amount); byDate.set(String(r.stay_date), l); }
    for (const r of finalRecords) {
      const list = byDate.get(String(r.stay_date));
      if (typeof r.rate_amount !== "number" || !list || list.length < 3) continue;
      const sorted = [...list].sort((a, b) => a - b);
      const median = sorted[Math.floor(sorted.length / 2)];
      if (r.rate_amount > median * 4 || r.rate_amount < median / 4) {
        const row = (r.raw_payload as { row?: number }).row ?? null;
        const msg: RowIssue = { rowNumber: row, severity: "warning", code: "rate_outlier", message: `Tarif de « ${r.competitor_name} » (${r.rate_amount} €) très éloigné de la médiane du jour (${median} €)` };
        allIssues.push(msg);
        const rr = rows.find((x) => x.rowNumber === row);
        if (rr) { rr.issues.push(msg); if (rr.status === "valid") rr.status = "warning"; }
      }
    }
  }

  const dates = finalRecords.map((r) => String(r.stay_date ?? r.arrival_date ?? r.period_start ?? "")).filter(Boolean).sort();
  return {
    dataset,
    records: finalRecords,
    rows,
    issues: allIssues,
    blockingErrors,
    notes,
    summary: {
      rowsRead: sheet.rows.length,
      rowsAccepted: rows.filter((r) => r.status === "valid" || r.status === "warning").length,
      rowsWithWarnings: rows.filter((r) => r.status === "warning").length,
      rowsRejected: rows.filter((r) => r.status === "error").length,
      duplicatesInFile,
      conflictsInFile,
      recordsToWrite: finalRecords.length,
      emptyCellsIgnored: emptyCells.count,
      dateRange: dates.length ? { start: dates[0], end: dates[dates.length - 1] } : null,
    },
  };
}

/** Rapport d'erreurs au format CSV (séparateur « ; », BOM UTF-8 pour Excel FR). */
export function issuesToCsv(issues: RowIssue[]): string {
  const esc = (v: unknown) => { const s = v === undefined || v === null ? "" : String(v); return /[;"\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const header = ["Ligne", "Gravité", "Champ", "Colonne", "Code", "Message", "Valeur lue"];
  const lines = issues.map((i) => [i.rowNumber ?? "", i.severity === "error" ? "Erreur" : "Avertissement", i.field ?? "", i.column ?? "", i.code, i.message, i.rawValue ?? ""].map(esc).join(";"));
  return "﻿" + [header.join(";"), ...lines].join("\r\n");
}

/** Clé d'idempotence stable : même contenu normalisé + même date d'extraction = même import. */
export function canonicalImportContent(dataset: DatasetId, sourceSystem: string, observedAt: string, records: NormalizedRecord[]): string {
  const body = records.map((r) => fingerprint(r)).sort().join("\n");
  return `${dataset}\n${sourceSystem}\n${new Date(observedAt).toISOString()}\n${body}`;
}
