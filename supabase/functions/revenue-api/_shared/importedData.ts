/**
 * FLOWTYM RMS — lecture des données importées (fichier, saisie manuelle, n8n)
 * pour le moteur de recommandation et le référentiel d'indicateurs.
 *
 * Tables lues (migration 20261211170000_manual_data_ingestion.sql) :
 * - hotel_reservation_events : une observation par réservation et par export ;
 * - hotel_competitor_rate_observations : tarifs concurrents, toute source ;
 * - hotel_market_demand_observations : indice de demande saisi ou importé ;
 * - hotel_budget_targets : objectifs budgétaires versionnés.
 *
 * Fonctions pures : ni base, ni horloge. L'instant de référence `asOf` est un
 * paramètre ; aucune observation postérieure n'est lue.
 *
 * Règles (brief, phase 12 et section 15) :
 * - chaque valeur garde sa source (`source_system`) et sa date d'observation ;
 * - une valeur inconnue reste `null`, jamais 0 ;
 * - une source partielle (channel manager, CRS : D-EDGE…) n'est jamais
 *   présentée comme le carnet total de l'hôtel ;
 * - une réservation vue par deux sources n'est comptée qu'une fois : le carnet
 *   est lu dans UNE source de référence complète (le PMS), les sources
 *   partielles servent au rapprochement, jamais à l'addition.
 *
 * Documentation : docs/IMPORTED_DATA_IN_ENGINE.md.
 */
import {
  calculateAdr,
  calculateAvailableRoomNights,
  calculateRevpar,
  summarizePerformance,
  calculateAlos,
  calculateCancellationRatePct,
  calculateOccupancyPct,
  calculateVariationPct,
  calculateVariationPoints,
  calculateWeightedLeadTimeDays,
  type NullableMetric,
} from "./kpi.ts";

const DAY_MS = 86_400_000;

/**
 * Systèmes dont l'export de réservations couvre tout l'hôtel (PMS). Doit rester
 * aligné avec les entrées `family: "pms"` de src/domain/ingestion/datasets.ts
 * (un test le vérifie).
 */
export const COMPLETE_RESERVATION_SOURCES = ["topsys", "mews", "apaleo", "medialog", "other_pms"] as const;

/** Statuts qui occupent une chambre dans le carnet. Option (tentative), annulation et no-show en sont exclus. */
const ON_THE_BOOKS_STATUSES = new Set(["confirmed", "checked_out"]);

// ---------------------------------------------------------------------------
// Lignes de la base
// ---------------------------------------------------------------------------

export interface ReservationEventRow {
  source_system: string;
  reservation_key: string;
  external_reservation_id: string;
  channel_reference?: string | null;
  status: string;
  booked_at?: string | null;
  source_updated_at?: string | null;
  cancelled_at?: string | null;
  arrival_date: string;
  departure_date: string;
  rooms_count: number | string | null;
  room_type_id: string | null;
  room_revenue?: number | string | null;
  revenue_basis?: string | null;
  currency?: string | null;
  channel?: string | null;
  segment?: string | null;
  observed_at: string;
  created_at?: string | null;
}

export interface CompetitorObservationRow {
  competitor_id: string | null;
  competitor_name: string;
  stay_date: string;
  observed_at: string;
  source_system: string;
  rate_amount: number | string | null;
  availability_status: string;
  room_type_label?: string | null;
  rate_plan_label?: string | null;
  los_nights?: number | string | null;
  guests_count?: number | string | null;
  channel?: string | null;
  currency?: string | null;
}

export interface MarketDemandObservationRow {
  stay_date: string;
  observed_at: string;
  source_system: string;
  demand_index: number | string | null;
  demand_level?: string | null;
  market_occupancy_pct?: number | string | null;
}

export interface BudgetTargetRow {
  granularity: string;
  period_start: string;
  rooms_sold_target: number | string | null;
  occupancy_target_pct: number | string | null;
  adr_target: number | string | null;
  room_revenue_target: number | string | null;
  currency?: string | null;
  source_system: string;
  created_at: string;
}

/** Forme attendue par le moteur (sous-ensemble de ReservationSnapshotRow de pricingEngine.ts). */
export interface DerivedReservationSnapshotRow {
  room_type_id: string | null;
  stay_date: string;
  snapshot_at: string;
  source_status: "imported";
  segment: null;
  channel: null;
  rooms_otb: number;
  booked_revenue: number | null;
  pickup_window_hours: null;
  source_system: string;
  origin: "reservation_events";
}

// ---------------------------------------------------------------------------
// Utilitaires
// ---------------------------------------------------------------------------

function toNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function ms(value: string | null | undefined): number | null {
  if (!value) return null;
  const t = Date.parse(value);
  return Number.isFinite(t) ? t : null;
}

function norm(value: string | null | undefined): string {
  return (value ?? "").trim().toLowerCase();
}

function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

function nightsOf(arrival: string, departure: string): string[] {
  const out: string[] = [];
  for (let d = arrival; d < departure; d = addDays(d, 1)) out.push(d);
  return out;
}

function isoKey(value: string): string {
  const t = ms(value);
  return t === null ? value : new Date(t).toISOString();
}

/** Ordre « plus récent d'abord » identique à la vue hotel_reservations_current. */
function isNewerObservation(a: ReservationEventRow, b: ReservationEventRow): boolean {
  const ao = ms(a.observed_at) ?? -Infinity, bo = ms(b.observed_at) ?? -Infinity;
  if (ao !== bo) return ao > bo;
  const au = ms(a.source_updated_at) ?? -Infinity, bu = ms(b.source_updated_at) ?? -Infinity;
  if (au !== bu) return au > bu;
  return (ms(a.created_at) ?? -Infinity) > (ms(b.created_at) ?? -Infinity);
}

/** État courant de chaque réservation (dernière observation au plus tard à `atMs`), par source. */
export function currentStates(events: ReservationEventRow[], atMs: number): Map<string, ReservationEventRow> {
  const states = new Map<string, ReservationEventRow>();
  for (const e of events) {
    const t = ms(e.observed_at);
    if (t === null || t > atMs) continue;
    const key = `${e.source_system}|${e.reservation_key}`;
    const prev = states.get(key);
    if (!prev || isNewerObservation(e, prev)) states.set(key, e);
  }
  return states;
}

// ---------------------------------------------------------------------------
// Source de référence et rapprochement inter-sources
// ---------------------------------------------------------------------------

export type ReferenceSourceStatus =
  | "configured"
  | "single_pms_source"
  | "no_reservation_data"
  | "partial_sources_only"
  | "several_pms_sources_configure_reference"
  | "configured_source_has_no_data";

export interface ReservationSourceReport {
  asOf: string;
  referenceSource: string | null;
  referenceStatus: ReferenceSourceStatus;
  /** Toutes les sources vues, avec leur portée et leur dernière date d'export. */
  sources: Array<{ sourceSystem: string; scope: "complete" | "partial"; lastObservedAt: string; exports: number; reservations: number }>;
  /** Réservations des sources partielles retrouvées dans la source de référence (comptées une seule fois). */
  partialMatched: number;
  /** Réservations des sources partielles absentes de la source de référence : signalées, jamais ajoutées. */
  partialUnmatched: number;
  /** Réservations actives de la source de référence dont la typologie n'est pas reconnue. */
  unmappedRoomTypeReservations: number;
}

/**
 * Choisit la source de réservations qui fait foi pour le carnet :
 * 1. la source configurée (`reservation_reference_source_system`), si elle a des données ;
 * 2. sinon l'unique source PMS présente ;
 * 3. sinon aucune : plusieurs PMS (ambigu) ou seulement des sources partielles.
 */
export function chooseReferenceSource(
  events: ReservationEventRow[],
  asOf: string,
  configured: string | null,
): { referenceSource: string | null; status: ReferenceSourceStatus } {
  const asOfMs = ms(asOf);
  if (asOfMs === null) throw new Error("asOf must be an ISO timestamp");
  const present = new Set(events.filter((e) => (ms(e.observed_at) ?? Infinity) <= asOfMs).map((e) => e.source_system));
  if (configured) {
    return present.has(configured)
      ? { referenceSource: configured, status: "configured" }
      : { referenceSource: null, status: present.size ? "configured_source_has_no_data" : "no_reservation_data" };
  }
  if (!present.size) return { referenceSource: null, status: "no_reservation_data" };
  const complete = [...present].filter((s) => (COMPLETE_RESERVATION_SOURCES as readonly string[]).includes(s));
  if (complete.length === 1) return { referenceSource: complete[0], status: "single_pms_source" };
  if (complete.length > 1) return { referenceSource: null, status: "several_pms_sources_configure_reference" };
  return { referenceSource: null, status: "partial_sources_only" };
}

/**
 * Rapprochement d'une réservation partielle (D-EDGE…) avec la source de
 * référence. Seules des références qui désignent la même réservation sont
 * comparées : la référence canal (numéro OTA/CRS). Deux identifiants internes
 * de systèmes différents ne sont jamais comparés entre eux (collision possible
 * de numéros).
 */
function referenceIdentifiers(states: Iterable<ReservationEventRow>): { channelRefs: Set<string>; externalIds: Set<string> } {
  const channelRefs = new Set<string>(), externalIds = new Set<string>();
  for (const s of states) {
    if (norm(s.channel_reference)) channelRefs.add(norm(s.channel_reference));
    externalIds.add(norm(s.external_reservation_id));
  }
  return { channelRefs, externalIds };
}

function matchesReference(partial: ReservationEventRow, ids: { channelRefs: Set<string>; externalIds: Set<string> }): boolean {
  const ext = norm(partial.external_reservation_id), ch = norm(partial.channel_reference);
  return (ext !== "" && ids.channelRefs.has(ext)) || (ch !== "" && (ids.channelRefs.has(ch) || ids.externalIds.has(ch)));
}

export function buildReservationSourceReport(
  events: ReservationEventRow[],
  asOf: string,
  configuredReference: string | null,
  /** Exports et dernière date par source calculés en base (observations compactées). */
  sourceStats?: Array<{ sourceSystem: string; exports: number; lastObservedAt: string }> | null,
): ReservationSourceReport {
  const asOfMs = ms(asOf);
  if (asOfMs === null) throw new Error("asOf must be an ISO timestamp");
  const { referenceSource, status } = chooseReferenceSource(events, asOf, configuredReference);
  const states = currentStates(events, asOfMs);
  const bySource = new Map<string, { last: number; exports: Set<string>; reservations: number }>();
  for (const e of events) {
    const t = ms(e.observed_at);
    if (t === null || t > asOfMs) continue;
    const s = bySource.get(e.source_system) ?? { last: -Infinity, exports: new Set<string>(), reservations: 0 };
    s.last = Math.max(s.last, t);
    s.exports.add(isoKey(e.observed_at));
    bySource.set(e.source_system, s);
  }
  for (const st of states.values()) bySource.get(st.source_system)!.reservations++;
  const declaredStats = new Map((sourceStats ?? []).map((x) => [x.sourceSystem, x] as const));

  const refStates = [...states.values()].filter((s) => s.source_system === referenceSource);
  const ids = referenceIdentifiers(refStates);
  let partialMatched = 0, partialUnmatched = 0;
  if (referenceSource) {
    for (const s of states.values()) {
      if (s.source_system === referenceSource) continue;
      if (matchesReference(s, ids)) partialMatched++; else partialUnmatched++;
    }
  }
  const unmappedRoomTypeReservations = refStates.filter((s) => ON_THE_BOOKS_STATUSES.has(s.status) && !s.room_type_id).length;
  return {
    asOf,
    referenceSource,
    referenceStatus: status,
    sources: [...bySource.entries()].map(([sourceSystem, s]) => ({
      sourceSystem,
      scope: sourceSystem === referenceSource || (COMPLETE_RESERVATION_SOURCES as readonly string[]).includes(sourceSystem) ? "complete" as const : "partial" as const,
      lastObservedAt: declaredStats.has(sourceSystem) ? new Date(ms(declaredStats.get(sourceSystem)!.lastObservedAt) as number).toISOString() : new Date(s.last).toISOString(),
      exports: declaredStats.get(sourceSystem)?.exports ?? s.exports.size,
      reservations: s.reservations,
    })).sort((a, b) => a.sourceSystem.localeCompare(b.sourceSystem)),
    partialMatched,
    partialUnmatched,
    unmappedRoomTypeReservations,
  };
}

// ---------------------------------------------------------------------------
// Carnet reconstitué : une photo par export de la source de référence
// ---------------------------------------------------------------------------

export interface DerivedSnapshotOptions {
  asOf: string;
  referenceSource: string;
  dates: string[];
  roomTypeIds: string[];
  hotelCurrency: string;
  /** Exports plus anciens ignorés (les photos servent à l'OTB courant et au pickup J-7). */
  sinceIso?: string | null;
  /**
   * Exports de la source de référence avec leur couverture, quand les observations ont été
   * compactées en base (réobservations identiques omises, voir reservationWindow.ts) : la
   * liste des exports et leur couverture ne peuvent alors plus se déduire des lignes reçues.
   * Absent : déduits des observations, comme avant.
   */
  exports?: ExportCoverage[] | null;
}

export interface ExportCoverage {
  sourceSystem: string;
  observedAt: string;
  /** Première arrivée de l'export (toutes réservations de l'export). */
  coverageStart: string;
  /** Dernier départ de l'export (exclu). */
  coverageEnd: string;
  rows: number;
}

export interface DerivedSnapshotsResult {
  rows: DerivedReservationSnapshotRow[];
  exportsUsed: string[];
  /** Nuitées dont la ventilation par typologie est incomplète (typologie non reconnue) : seule la ligne hôtel est produite. */
  datesWithUnmappedRoomType: string[];
  /** Nuitées dont le CA est inconnu (base HT non déclarée, devise différente ou montant absent). */
  datesWithUnknownRevenue: string[];
}

/**
 * Reconstitue le carnet (OTB) de chaque nuitée à chaque date d'export de la
 * source de référence. À l'instant d'un export E, l'état de chaque réservation
 * est sa dernière observation au plus tard à E : les exports complets comme les
 * exports différentiels sont gérés.
 *
 * Couverture : une nuitée sans aucune réservation n'est notée 0 que si elle se
 * trouve dans la période couverte par l'export E (de la première arrivée au
 * dernier départ de cet export). Hors de cette période, aucune ligne : le
 * carnet est inconnu, pas nul.
 *
 * CA : le CA d'un séjour est réparti également entre ses nuits, et seulement
 * s'il est déclaré hors taxes (`revenue_basis = net_of_tax`) dans la devise de
 * l'hôtel. Sinon le CA de la nuitée est inconnu.
 */
export function deriveReservationSnapshots(events: ReservationEventRow[], options: DerivedSnapshotOptions): DerivedSnapshotsResult {
  const asOfMs = ms(options.asOf);
  if (asOfMs === null) throw new Error("asOf must be an ISO timestamp");
  const sinceMs = ms(options.sinceIso ?? null) ?? -Infinity;
  const ref = events.filter((e) => e.source_system === options.referenceSource && (ms(e.observed_at) ?? Infinity) <= asOfMs);
  const wanted = new Set(options.dates);
  const declaredExports = options.exports
    ? new Map(options.exports
        .filter((x) => x.sourceSystem === options.referenceSource && (ms(x.observedAt) ?? Infinity) <= asOfMs)
        .map((x) => [isoKey(x.observedAt), x] as const))
    : null;
  const exportTimes = [...new Set(declaredExports ? declaredExports.keys() : ref.map((e) => isoKey(e.observed_at)))]
    .filter((t) => (ms(t) as number) >= sinceMs)
    .sort();
  const rows: DerivedReservationSnapshotRow[] = [];
  const unmappedDates = new Set<string>();
  const unknownRevenueDates = new Set<string>();

  // États tenus à jour en un seul passage chronologique (au lieu de tout rescanner à chaque
  // export : 2,5 s pour 8 000 réservations × 30 exports, voir scripts/perf/computeBench.ts).
  const chronological = ref.map((e) => ({ e, t: ms(e.observed_at) as number })).sort((a, b) => a.t - b.t);
  const states = new Map<string, ReservationEventRow>();
  // Ordre de sommation fixe (clé de réservation) : sinon le CA arrondi au centime dépendait de
  // l'ordre de lecture des lignes (écarts de 0,01 € entre deux lectures des mêmes données).
  let orderedKeys: string[] | null = null;
  let cursor = 0;
  const nightsCache = new Map<string, string[]>();
  const nightsOfCached = (arrival: string, departure: string) => {
    const k = `${arrival}|${departure}`;
    let n = nightsCache.get(k);
    if (!n) { n = nightsOf(arrival, departure); nightsCache.set(k, n); }
    return n;
  };
  const applyUntil = (limitMs: number, inclusive: boolean, collect?: ReservationEventRow[]) => {
    while (cursor < chronological.length && (inclusive ? chronological[cursor].t <= limitMs : chronological[cursor].t < limitMs)) {
      const { e } = chronological[cursor++];
      collect?.push(e);
      const key = `${e.source_system}|${e.reservation_key}`;
      const prev = states.get(key);
      if (!prev) orderedKeys = null;
      if (!prev || isNewerObservation(e, prev)) states.set(key, e);
    }
  };

  for (const exportAt of exportTimes) {
    const exportMs = ms(exportAt) as number;
    applyUntil(exportMs, false);
    const ofThisExport: ReservationEventRow[] = [];
    // État juste avant cet export, pour les réservations que l'export modifie.
    const before = new Map<string, ReservationEventRow>();
    for (let i = cursor; i < chronological.length && chronological[i].t === exportMs; i++) {
      const key = `${chronological[i].e.source_system}|${chronological[i].e.reservation_key}`;
      const prev = states.get(key);
      if (prev && !before.has(key)) before.set(key, prev);
    }
    applyUntil(exportMs, true, ofThisExport);
    const declared = declaredExports?.get(exportAt);
    const coverageStart = declared ? declared.coverageStart
      : ofThisExport.reduce((m, e) => (e.arrival_date < m ? e.arrival_date : m), "9999-12-31");
    const coverageEnd = declared ? declared.coverageEnd
      : ofThisExport.reduce((m, e) => (e.departure_date > m ? e.departure_date : m), "0000-01-01");
    // Une réservation modifiée ou déplacée dans cet export renseigne aussi sur ses anciennes
    // nuitées : elle n'y est plus. Sans cela, une nuitée vidée par une modification restait
    // hors couverture et le moteur relisait l'export précédent (réservation fantôme).
    const vacated = new Set<string>();
    for (const prev of before.values()) for (const d of nightsOfCached(prev.arrival_date, prev.departure_date)) vacated.add(d);
    const inCoverage = (d: string) => (d >= coverageStart && d < coverageEnd) || vacated.has(d);
    const covered = options.dates.filter(inCoverage);
    if (!covered.length) continue;

    const rooms = new Map<string, number>();            // `${roomTypeId|hotel}|${date}`
    const revenue = new Map<string, number | null>();
    const unmapped = new Set<string>();
    for (const roomTypeId of [...options.roomTypeIds, "hotel"]) {
      for (const d of covered) { rooms.set(`${roomTypeId}|${d}`, 0); revenue.set(`${roomTypeId}|${d}`, 0); }
    }
    if (!orderedKeys) orderedKeys = [...states.keys()].sort();
    for (const stateKey of orderedKeys) {
      const state = states.get(stateKey)!;
      if (!ON_THE_BOOKS_STATUSES.has(state.status)) continue;
      const roomCount = toNumber(state.rooms_count) ?? 1;
      const nights = nightsOfCached(state.arrival_date, state.departure_date);
      const stayRevenue = toNumber(state.room_revenue);
      const revenueUsable = state.revenue_basis === "net_of_tax" && stayRevenue !== null &&
        norm(state.currency || options.hotelCurrency) === norm(options.hotelCurrency) && nights.length > 0;
      const perNight = revenueUsable ? (stayRevenue as number) / nights.length : null;
      const knownRoomType = state.room_type_id && options.roomTypeIds.includes(state.room_type_id) ? state.room_type_id : null;
      for (const d of nights) {
        if (!wanted.has(d) || !inCoverage(d)) continue;
        const targets = knownRoomType ? ["hotel", knownRoomType] : ["hotel"];
        if (!knownRoomType) unmapped.add(d);
        for (const t of targets) {
          const k = `${t}|${d}`;
          rooms.set(k, (rooms.get(k) ?? 0) + roomCount);
          const prev = revenue.get(k);
          revenue.set(k, prev === null || prev === undefined || perNight === null ? null : prev + perNight);
        }
      }
    }
    for (const [k, roomsOtb] of rooms) {
      const [target, d] = k.split("|");
      if (target !== "hotel" && unmapped.has(d)) continue;
      const rev = revenue.get(k) ?? null;
      if (rev === null) unknownRevenueDates.add(d);
      rows.push({
        room_type_id: target === "hotel" ? null : target,
        stay_date: d,
        snapshot_at: exportAt,
        source_status: "imported",
        segment: null,
        channel: null,
        rooms_otb: roomsOtb,
        booked_revenue: rev === null ? null : Math.round(rev * 100) / 100,
        pickup_window_hours: null,
        source_system: options.referenceSource,
        origin: "reservation_events",
      });
    }
    for (const d of unmapped) unmappedDates.add(d);
  }
  return {
    rows,
    exportsUsed: exportTimes,
    datesWithUnmappedRoomType: [...unmappedDates].sort(),
    datesWithUnknownRevenue: [...unknownRevenueDates].sort(),
  };
}

/**
 * Une seule origine de carnet par cellule (typologie × nuitée, ou hôtel × nuitée) :
 * si des photos reconstituées à partir des réservations existent, elles
 * remplacent les photos importées par ailleurs pour cette cellule. Mélanger deux
 * origines dans un calcul de pickup créerait un écart artificiel.
 */
export function selectReservationSnapshotOrigin<T extends { room_type_id: string | null; stay_date: string }>(
  imported: T[],
  derived: T[],
): { rows: T[]; cellsFromReservations: number; cellsFromImportedSnapshots: number } {
  const key = (r: T) => `${r.room_type_id ?? "hotel"}|${r.stay_date}`;
  const derivedCells = new Set(derived.map(key));
  const kept = imported.filter((r) => !derivedCells.has(key(r)));
  return {
    rows: [...kept, ...derived],
    cellsFromReservations: derivedCells.size,
    cellsFromImportedSnapshots: new Set(kept.map(key)).size,
  };
}

// ---------------------------------------------------------------------------
// Tarifs concurrents et demande marché saisis ou importés
// ---------------------------------------------------------------------------

export interface CompsetDimensions {
  los: number;
  pos: number;
  roomType: string;
  ratePlan: string;
  channel: string;
}

export interface EngineCompetitorRate {
  stay_date: string;
  competitor_id: string;
  rate_amount: number;
  observed_at: string;
  source_status: "imported";
  source_system: string;
}

export interface CompetitorSelection {
  rows: EngineCompetitorRate[];
  /** Lignes retenues dont une ou plusieurs dimensions n'étaient pas renseignées (saisie manuelle typique). */
  unspecifiedDimensions: number;
  excluded: Record<"not_available" | "not_in_compset" | "other_currency" | "dimension_mismatch", number>;
}

/**
 * Tarifs concurrents de la table générique rendus comparables à ceux de
 * Lighthouse. Une dimension renseignée (durée, occupants, typologie, plan,
 * canal) doit correspondre à la configuration ; une dimension vide est
 * acceptée et comptée (`unspecifiedDimensions`) : c'est le cas d'un relevé
 * saisi à la main, que l'hôtelier déclare comparable. Un concurrent absent du
 * compset déclaré (`competitor_hotels`) est exclu, comme pour Lighthouse.
 */
export function selectComparableCompetitorRates(
  rows: CompetitorObservationRow[],
  dims: CompsetDimensions,
  hotelCurrency: string,
): CompetitorSelection {
  const out: CompetitorSelection = { rows: [], unspecifiedDimensions: 0, excluded: { not_available: 0, not_in_compset: 0, other_currency: 0, dimension_mismatch: 0 } };
  for (const r of rows) {
    const amount = toNumber(r.rate_amount);
    if (r.availability_status !== "available" || amount === null || amount <= 0) { out.excluded.not_available++; continue; }
    if (!r.competitor_id) { out.excluded.not_in_compset++; continue; }
    if (norm(r.currency || hotelCurrency) !== norm(hotelCurrency)) { out.excluded.other_currency++; continue; }
    const los = toNumber(r.los_nights), guests = toNumber(r.guests_count);
    const checks: Array<boolean | null> = [
      los === null ? null : los === dims.los,
      guests === null ? null : guests === dims.pos,
      norm(r.room_type_label) === "" ? null : norm(r.room_type_label) === norm(dims.roomType),
      norm(r.rate_plan_label) === "" ? null : norm(r.rate_plan_label) === norm(dims.ratePlan),
      norm(r.channel) === "" ? null : norm(r.channel) === norm(dims.channel),
    ];
    if (checks.some((c) => c === false)) { out.excluded.dimension_mismatch++; continue; }
    if (checks.some((c) => c === null)) out.unspecifiedDimensions++;
    out.rows.push({
      stay_date: r.stay_date, competitor_id: r.competitor_id, rate_amount: amount,
      observed_at: r.observed_at, source_status: "imported", source_system: r.source_system,
    });
  }
  return out;
}

export interface EngineMarketObservation {
  stay_date: string;
  observed_at: string;
  source_status: "imported";
  source_system: string;
  demand_index: number;
}

/**
 * Indice de demande saisi ou importé. Une observation qui ne porte qu'un
 * niveau qualitatif (« élevée ») ou un TO marché n'est pas convertie en indice :
 * ce serait inventer une valeur. Elle est comptée et ignorée.
 */
export function selectMarketDemandObservations(rows: MarketDemandObservationRow[]): { rows: EngineMarketObservation[]; withoutIndex: number } {
  const out: EngineMarketObservation[] = [];
  let withoutIndex = 0;
  for (const r of rows) {
    const index = toNumber(r.demand_index);
    if (index === null || index < 0 || index > 100) { withoutIndex++; continue; }
    out.push({ stay_date: r.stay_date, observed_at: r.observed_at, source_status: "imported", source_system: r.source_system, demand_index: index });
  }
  return { rows: out, withoutIndex };
}

// ---------------------------------------------------------------------------
// Indicateurs tirés des réservations, et comparaison au budget
// ---------------------------------------------------------------------------

export interface DailyBookingMetrics {
  stayDate: string;
  roomNightsOtb: number;
  roomRevenueNet: number | null;
  adr: NullableMetric;
  occupancyPct: NullableMetric;
  cancelledRoomNights: number;
  tentativeRoomNights: number;
  /** Carnet supérieur à la capacité : donnée impossible, l'occupation reste inconnue (null) et le jour est signalé. */
  exceedsCapacity: boolean;
}

export interface ReservationPerformance {
  asOf: string;
  referenceSource: string | null;
  referenceStatus: ReferenceSourceStatus;
  /** Faux uniquement si une source complète fait foi. */
  partial: boolean;
  daily: DailyBookingMetrics[];
  period: {
    roomNightsOtb: number;
    roomRevenueNet: number | null;
    adr: NullableMetric;
    occupancyPct: NullableMetric;
    alosNights: NullableMetric;
    cancellationRatePct: NullableMetric;
    leadTimeDays: NullableMetric;
    leadTimeMissingReason: "booked_at_missing" | null;
    /** Nuits dont le carnet dépasse la capacité déclarée (source partielle ou erronée) : l'occupation de la période est alors inconnue. */
    nightsOverCapacity: number;
  } | null;
}

/**
 * Indicateurs de réservation sur une période de séjour, lus dans la source de
 * référence uniquement, à l'état connu à `asOf`. Sans source complète, rien
 * n'est calculé (`partial: true`, `period: null`) : un carnet D-EDGE seul
 * n'est pas la performance de l'hôtel.
 *
 * - Taux d'annulation = nuitées annulées / nuitées réservées brutes (confirmées
 *   + séjournées + annulées) des séjours de la période.
 * - Durée moyenne de séjour = nuitées / séjours, sur les séjours actifs touchant la période (séjour entier compté).
 * - Délai moyen pondéré par les nuitées ; inconnu si une réservation active n'a pas de date de réservation.
 * - TO = nuitées OTB / (parc × jours) ; inconnu si le parc n'est pas renseigné.
 */
export function summarizeReservationPerformance(
  events: ReservationEventRow[],
  options: { asOf: string; startDate: string; endDate: string; configuredReference: string | null; hotelRoomCount: number | null; hotelCurrency: string },
): ReservationPerformance {
  const asOfMs = ms(options.asOf);
  if (asOfMs === null) throw new Error("asOf must be an ISO timestamp");
  const { referenceSource, status } = chooseReferenceSource(events, options.asOf, options.configuredReference);
  const base: ReservationPerformance = { asOf: options.asOf, referenceSource, referenceStatus: status, partial: true, daily: [], period: null };
  if (!referenceSource) return base;

  const dates: string[] = [];
  for (let d = options.startDate; d <= options.endDate; d = addDays(d, 1)) dates.push(d);
  const daily = new Map<string, { otb: number; revenue: number | null; cancelled: number; tentative: number }>(
    dates.map((d) => [d, { otb: 0, revenue: 0, cancelled: 0, tentative: 0 }]),
  );
  let stays = 0, stayNights = 0;
  let grossNights = 0, cancelledNights = 0;
  const lead: Array<{ leadTimeDays: number; roomNights: number }> = [];
  let leadMissing = false;

  // Trié par clé : sommes (CA, délai) indépendantes de l'ordre de lecture des lignes.
  const states = [...currentStates(events.filter((e) => e.source_system === referenceSource), asOfMs).entries()]
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)).map(([, st]) => st);
  for (const s of states) {
    const roomCount = toNumber(s.rooms_count) ?? 1;
    const nights = nightsOf(s.arrival_date, s.departure_date);
    const inPeriod = nights.filter((d) => daily.has(d));
    if (!inPeriod.length) continue;
    const roomNights = inPeriod.length * roomCount;
    const stayRevenue = toNumber(s.room_revenue);
    const perNight = s.revenue_basis === "net_of_tax" && stayRevenue !== null &&
      norm(s.currency || options.hotelCurrency) === norm(options.hotelCurrency) ? stayRevenue / nights.length : null;
    if (ON_THE_BOOKS_STATUSES.has(s.status)) {
      stays += roomCount; stayNights += nights.length * roomCount; grossNights += roomNights;
      for (const d of inPeriod) {
        const day = daily.get(d)!;
        day.otb += roomCount;
        day.revenue = day.revenue === null || perNight === null ? null : day.revenue + perNight;
      }
      const bookedMs = ms(s.booked_at);
      if (bookedMs === null) leadMissing = true;
      else lead.push({ leadTimeDays: Math.max(0, Math.round((Date.parse(`${s.arrival_date}T00:00:00Z`) - bookedMs) / DAY_MS)), roomNights });
    } else if (s.status === "cancelled") {
      grossNights += roomNights; cancelledNights += roomNights;
      for (const d of inPeriod) daily.get(d)!.cancelled += roomCount;
    } else if (s.status === "tentative") {
      for (const d of inPeriod) daily.get(d)!.tentative += roomCount;
    }
  }

  const capacity = options.hotelRoomCount !== null && options.hotelRoomCount > 0 ? options.hotelRoomCount : null;
  const dailyOut: DailyBookingMetrics[] = dates.map((d) => {
    const v = daily.get(d)!;
    const revenue = v.revenue === null ? null : Math.round(v.revenue * 100) / 100;
    return {
      stayDate: d,
      roomNightsOtb: v.otb,
      roomRevenueNet: revenue,
      adr: revenue === null ? null : calculateAdr(revenue, v.otb),
      occupancyPct: capacity === null ? null : calculateOccupancyPct(v.otb, capacity),
      cancelledRoomNights: v.cancelled,
      tentativeRoomNights: v.tentative,
      exceedsCapacity: capacity !== null && v.otb > capacity,
    };
  });
  const totalOtb = dailyOut.reduce((s, d) => s + d.roomNightsOtb, 0);
  const totalRevenue = dailyOut.every((d) => d.roomRevenueNet !== null) ? dailyOut.reduce((s, d) => s + (d.roomRevenueNet as number), 0) : null;
  return {
    ...base,
    partial: false,
    daily: dailyOut,
    period: {
      roomNightsOtb: totalOtb,
      roomRevenueNet: totalRevenue === null ? null : Math.round(totalRevenue * 100) / 100,
      adr: totalRevenue === null ? null : calculateAdr(totalRevenue, totalOtb),
      occupancyPct: capacity === null || dailyOut.some((d) => d.exceedsCapacity) ? null : calculateOccupancyPct(totalOtb, capacity * dates.length),
      alosNights: calculateAlos(stayNights, stays),
      cancellationRatePct: calculateCancellationRatePct(cancelledNights, grossNights),
      leadTimeDays: leadMissing ? null : calculateWeightedLeadTimeDays(lead),
      leadTimeMissingReason: leadMissing ? "booked_at_missing" : null,
      nightsOverCapacity: dailyOut.filter((d) => d.exceedsCapacity).length,
    },
  };
}

export interface BudgetComparison {
  granularity: "day" | "month";
  periodStart: string;
  budgetSource: string;
  budgetVersionAt: string;
  /** realised : réalisé importé ; on_the_books : carnet à asOf ; mixed : mois en partie passé. */
  basis: "realised" | "on_the_books" | "mixed";
  actual: { roomNights: number; roomRevenueNet: number | null; occupancyPct: NullableMetric; adr: NullableMetric };
  target: { roomNights: number | null; roomRevenueNet: number | null; occupancyPct: number | null; adr: number | null };
  variance: { roomNights: NullableMetric; roomRevenuePct: NullableMetric; occupancyPoints: NullableMetric; adrPct: NullableMetric };
}

/** Valeur journalière comparable au budget : réalisé importé pour une nuitée passée, sinon carnet. */
export interface DailyActual {
  stayDate: string;
  roomNights: number;
  roomRevenueNet: number | null;
  availableRoomNights: number | null;
  basis: "realised" | "on_the_books";
}

/** Dernière version de chaque objectif (même règle que la vue hotel_budget_targets_current). */
export function currentBudgetTargets(rows: BudgetTargetRow[], asOf: string): BudgetTargetRow[] {
  const asOfMs = ms(asOf) ?? Infinity;
  const latest = new Map<string, BudgetTargetRow>();
  for (const r of rows) {
    if ((ms(r.created_at) ?? Infinity) > asOfMs) continue;
    const key = `${r.granularity}|${r.period_start}`;
    const prev = latest.get(key);
    if (!prev || (ms(r.created_at) ?? 0) > (ms(prev.created_at) ?? 0)) latest.set(key, r);
  }
  return [...latest.values()].sort((a, b) => a.period_start.localeCompare(b.period_start));
}

/**
 * Compare au budget, par nuitée, le réalisé importé (nuitées passées) ou, à
 * défaut, le carnet de la source de référence. Objectif journalier : comparé
 * au jour. Objectif mensuel : comparé seulement si chaque jour du mois a une
 * valeur ; un budget mensuel n'est jamais réparti par jour (ce serait inventer
 * une saisonnalité).
 */
export function compareWithBudget(actuals: DailyActual[], budget: BudgetTargetRow[], asOf: string): BudgetComparison[] {
  const byDay = new Map(actuals.map((d) => [d.stayDate, d]));
  const out: BudgetComparison[] = [];
  for (const b of currentBudgetTargets(budget, asOf)) {
    let days: DailyActual[] = [];
    if (b.granularity === "day") {
      const d = byDay.get(b.period_start);
      if (d) days = [d];
    } else if (b.granularity === "month") {
      const monthDays: string[] = [];
      for (let d = b.period_start; d.slice(0, 7) === b.period_start.slice(0, 7); d = addDays(d, 1)) monthDays.push(d);
      if (monthDays.every((d) => byDay.has(d))) days = monthDays.map((d) => byDay.get(d)!);
    }
    if (!days.length) continue;
    const roomNights = days.reduce((s, d) => s + d.roomNights, 0);
    const revenue = days.every((d) => d.roomRevenueNet !== null) ? days.reduce((s, d) => s + (d.roomRevenueNet as number), 0) : null;
    const available = days.every((d) => d.availableRoomNights !== null) ? days.reduce((s, d) => s + (d.availableRoomNights as number), 0) : null;
    const occupancy = available === null ? null : calculateOccupancyPct(roomNights, available);
    const adr = revenue === null ? null : calculateAdr(revenue, roomNights);
    const bases = new Set(days.map((d) => d.basis));
    const target = {
      roomNights: toNumber(b.rooms_sold_target),
      roomRevenueNet: toNumber(b.room_revenue_target),
      occupancyPct: toNumber(b.occupancy_target_pct),
      adr: toNumber(b.adr_target),
    };
    out.push({
      granularity: b.granularity as "day" | "month",
      periodStart: b.period_start,
      budgetSource: b.source_system,
      budgetVersionAt: b.created_at,
      basis: bases.size > 1 ? "mixed" : [...bases][0],
      actual: { roomNights, roomRevenueNet: revenue === null ? null : Math.round(revenue * 100) / 100, occupancyPct: occupancy, adr },
      target,
      variance: {
        roomNights: target.roomNights === null ? null : roomNights - target.roomNights,
        roomRevenuePct: calculateVariationPct(revenue, target.roomRevenueNet),
        occupancyPoints: calculateVariationPoints(occupancy, target.occupancyPct),
        adrPct: calculateVariationPct(adr, target.adr),
      },
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Réalisé importé (historique journalier, table hotel_historical_daily)
// ---------------------------------------------------------------------------

export interface HistoricalDailyRow {
  stay_date: string;
  total_marketable_rooms: number | string | null;
  available_rooms?: number | string | null;
  out_of_order_rooms?: number | string | null;
  rooms_sold: number | string | null;
  accommodation_revenue?: number | string | null;
  source_status: string;
  updated_at?: string | null;
}

export interface RealisedPerformance {
  source: "hotel_historical_daily";
  daily: Array<{ stayDate: string; roomNightsSold: number; availableRoomNights: number; roomRevenueNet: number | null; occupancyPct: NullableMetric; adr: NullableMetric; revpar: NullableMetric }>;
  /** Nuitées passées de la période sans réalisé importé. */
  missingDates: string[];
  period: { days: number; roomNightsSold: number; availableRoomNights: number; roomRevenueNet: number | null; occupancyPct: NullableMetric; adr: NullableMetric; revpar: NullableMetric } | null;
}

/**
 * Réalisé des nuitées passées (avant la date de `asOf`), lu dans l'historique
 * importé. Chambres disponibles = chambres disponibles déclarées, sinon parc
 * commercialisable − hors service. Agrégat par sommes puis ratios
 * (`summarizePerformance`) ; CA inconnu sur un jour = CA, ADR et RevPAR de la
 * période inconnus. Statuts admis : `real` et `imported` (contrainte de hotel_historical_daily, qui ne connaît pas `live`) ; `fixture` et `simulation` exclues.
 */
export function summarizeRealisedHistory(rows: HistoricalDailyRow[], options: { asOf: string; startDate: string; endDate: string }): RealisedPerformance {
  const today = new Date(ms(options.asOf) ?? NaN).toISOString().slice(0, 10);
  const latest = new Map<string, HistoricalDailyRow>();
  for (const r of rows) {
    if (!["real", "imported"].includes(r.source_status)) continue;
    if (r.stay_date < options.startDate || r.stay_date > options.endDate || r.stay_date >= today) continue;
    const prev = latest.get(r.stay_date);
    if (!prev || (ms(r.updated_at) ?? 0) > (ms(prev.updated_at) ?? 0)) latest.set(r.stay_date, r);
  }
  const daily: RealisedPerformance["daily"] = [];
  const missingDates: string[] = [];
  for (let d = options.startDate; d <= options.endDate && d < today; d = addDays(d, 1)) {
    const r = latest.get(d);
    const sold = toNumber(r?.rooms_sold);
    const declaredAvailable = toNumber(r?.available_rooms);
    const total = toNumber(r?.total_marketable_rooms);
    const available = declaredAvailable ?? (total === null ? null : calculateAvailableRoomNights(total, toNumber(r?.out_of_order_rooms) ?? 0));
    if (!r || sold === null || available === null || sold > available) { missingDates.push(d); continue; }
    const revenue = toNumber(r.accommodation_revenue);
    daily.push({
      stayDate: d, roomNightsSold: sold, availableRoomNights: available, roomRevenueNet: revenue,
      occupancyPct: calculateOccupancyPct(sold, available),
      adr: revenue === null ? null : calculateAdr(revenue, sold),
      revpar: revenue === null ? null : calculateRevpar(revenue, available),
    });
  }
  let period: RealisedPerformance["period"] = null;
  if (daily.length) {
    const revenueKnown = daily.every((d) => d.roomRevenueNet !== null);
    const summary = summarizePerformance(daily.map((d) => ({ stayDate: d.stayDate, roomNightsSold: d.roomNightsSold, availableRoomNights: d.availableRoomNights, roomRevenueNet: d.roomRevenueNet ?? 0 })));
    if (summary) {
      period = {
        days: summary.days, roomNightsSold: summary.roomNightsSold, availableRoomNights: summary.availableRoomNights,
        roomRevenueNet: revenueKnown ? summary.roomRevenueNet : null, occupancyPct: summary.occupancyPct,
        adr: revenueKnown ? summary.adr : null, revpar: revenueKnown ? summary.revpar : null,
      };
    }
  }
  return { source: "hotel_historical_daily", daily, missingDates, period };
}

/**
 * Valeurs journalières à comparer au budget : réalisé importé pour une nuitée
 * passée, sinon carnet de la source de référence (jamais une source partielle).
 */
export function buildDailyActuals(realised: RealisedPerformance, bookings: ReservationPerformance, hotelRoomCount: number | null): DailyActual[] {
  const out = new Map<string, DailyActual>();
  if (!bookings.partial) {
    for (const d of bookings.daily) {
      out.set(d.stayDate, {
        stayDate: d.stayDate, roomNights: d.roomNightsOtb, roomRevenueNet: d.roomRevenueNet,
        availableRoomNights: hotelRoomCount !== null && hotelRoomCount > 0 ? hotelRoomCount : null, basis: "on_the_books",
      });
    }
  }
  for (const d of realised.daily) {
    out.set(d.stayDate, { stayDate: d.stayDate, roomNights: d.roomNightsSold, roomRevenueNet: d.roomRevenueNet, availableRoomNights: d.availableRoomNights, basis: "realised" });
  }
  return [...out.values()].sort((a, b) => a.stayDate.localeCompare(b.stayDate));
}
