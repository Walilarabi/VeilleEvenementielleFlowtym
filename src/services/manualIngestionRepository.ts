/**
 * Accès Supabase de l'alimentation manuelle et hybride : jobs d'ingestion, écriture par lots
 * via la RPC `ingest_normalized_rows`, historique, annulation, modèles d'import et lecture
 * des dernières valeurs pour la saisie manuelle.
 *
 * Toutes les écritures passent par la RLS de l'utilisateur connecté (admin / revenue manager).
 * Schéma requis : supabase/migrations/20261211170000_manual_data_ingestion.sql.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { readAllPages, truncatedReadMessage } from "../../supabase/functions/revenue-api/_shared/pagedRead.ts";
import type { DatasetId } from "../domain/ingestion/datasets";
import type { ImportTemplate } from "../domain/ingestion/columnMapping";
import { canonicalImportContent, type NormalizedRecord, type RowIssue } from "../domain/ingestion/importPreview";

export const MANUAL_INGESTION_MIGRATION = "20261211170000_manual_data_ingestion.sql";

export class IngestionSchemaMissingError extends Error {
  constructor(raw: string) {
    super(`Le schéma d'import n'est pas encore installé sur cette base (migration ${MANUAL_INGESTION_MIGRATION} à appliquer). Détail : ${raw}`);
    this.name = "IngestionSchemaMissingError";
  }
}

type PgError = { message?: string; code?: string; details?: string } | null | undefined;

function toError(context: string, error: PgError): Error {
  const raw = error?.message ?? "erreur inconnue";
  const code = error?.code ?? "";
  if (code === "42P01" || code === "PGRST202" || code === "PGRST205" || code === "42883" || /does not exist|Could not find the (function|table)/i.test(raw)) {
    return new IngestionSchemaMissingError(raw);
  }
  const known: Record<string, string> = {
    FORBIDDEN: "Droits insuffisants : seuls les administrateurs et revenue managers de l'hôtel peuvent importer ou annuler.",
    JOB_ALREADY_REVERTED: "Cet import a déjà été annulé.",
    JOB_STILL_RUNNING: "Cet import est encore en cours : attendez sa fin avant de l'annuler.",
    JOB_NOT_RUNNING: "Le job d'import n'est plus ouvert à l'écriture.",
    INVALID_OBSERVED_AT: "Date d'extraction invalide ou dans le futur.",
    BATCH_TOO_LARGE: "Lot trop volumineux.",
  };
  const key = Object.keys(known).find((k) => raw.includes(k));
  return new Error(`${context} : ${key ? known[key] : raw}`);
}

export interface IngestionHotel {
  id: string;
  organization_id: string;
  name: string;
  currency: string;
  timezone: string;
}

export async function loadIngestionHotel(supabase: SupabaseClient, hotelId: string): Promise<IngestionHotel> {
  const { data, error } = await supabase.from("hotels").select("id,organization_id,name,currency,timezone").eq("id", hotelId).maybeSingle();
  if (error) throw toError("Lecture de l'hôtel impossible", error);
  if (!data) throw new Error("Hôtel introuvable ou non accessible avec votre compte.");
  return data as IngestionHotel;
}

async function sha256Hex(value: string): Promise<string> {
  if (!globalThis.crypto?.subtle) throw new Error("SHA-256 indisponible : ouvrez l'application en HTTPS.");
  const digest = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

export type Transport = "file" | "manual" | "n8n";

export interface IngestionRunInput {
  hotel: IngestionHotel;
  userId: string;
  dataset: DatasetId;
  sourceSystem: string;
  transport: Transport;
  observedAt: string;
  records: NormalizedRecord[];
  fileName?: string;
  templateName?: string | null;
  rowsRead: number;
  rowsRejected: number;
  issues: RowIssue[];
  extraMetadata?: Record<string, unknown>;
}

export interface IngestionRunResult {
  jobId: string;
  alreadyImported: boolean;
  inserted: number;
  alreadyPresent: number;
  status: "completed" | "partial" | "failed";
  previousImportAt?: string;
}

const BATCH_SIZE = 1000;

/**
 * Crée le job, écrit les enregistrements par lots, puis clôt le job avec ses compteurs.
 * Un contenu identique déjà importé (même jeu, même source, même date d'extraction) n'est pas
 * réécrit : le job existant est renvoyé.
 */
export async function runIngestion(
  supabase: SupabaseClient,
  input: IngestionRunInput,
  onProgress?: (done: number, total: number) => void,
): Promise<IngestionRunResult> {
  if (input.records.length === 0) throw new Error("Aucune ligne valide à enregistrer.");
  const contentHash = await sha256Hex(canonicalImportContent(input.dataset, input.sourceSystem, input.observedAt, input.records));
  const idempotencyKey = `${input.transport}:${input.dataset}:${input.sourceSystem}:${input.hotel.id}:${contentHash}`;

  const { data: existing, error: lookupError } = await supabase
    .from("data_ingestion_jobs")
    .select("id,status,created_at,records_written,metadata")
    .eq("organization_id", input.hotel.organization_id)
    .eq("idempotency_key", idempotencyKey)
    .maybeSingle();
  if (lookupError) throw toError("Vérification des imports précédents impossible", lookupError);
  if (existing && existing.status === "completed") {
    return { jobId: existing.id, alreadyImported: true, inserted: 0, alreadyPresent: input.records.length, status: "completed", previousImportAt: existing.created_at };
  }
  if (existing) {
    throw new Error(`Un import identique existe déjà au statut « ${existing.status} » (créé le ${new Date(existing.created_at).toLocaleString("fr-FR")}). Annulez-le depuis l'historique avant de relancer.`);
  }

  const startedAt = new Date().toISOString();
  const metadata = {
    dataset: input.dataset,
    transport: input.transport,
    fileName: input.fileName ?? null,
    templateName: input.templateName ?? null,
    observedAt: input.observedAt,
    contentHash,
    rowsRead: input.rowsRead,
    rowsRejected: input.rowsRejected,
    recordsPrepared: input.records.length,
    // Les 500 premières anomalies sont conservées pour retélécharger le rapport depuis l'historique.
    issues: input.issues.slice(0, 500),
    issuesTotal: input.issues.length,
    ...input.extraMetadata,
  };
  const { data: job, error: jobError } = await supabase
    .from("data_ingestion_jobs")
    .insert({
      organization_id: input.hotel.organization_id,
      hotel_id: input.hotel.id,
      source_system: input.sourceSystem,
      job_type: `${input.transport === "manual" ? "manual_entry" : input.transport === "n8n" ? "n8n_import" : "file_import"}:${input.dataset}`,
      status: "running",
      idempotency_key: idempotencyKey,
      started_at: startedAt,
      records_read: input.rowsRead,
      records_written: 0,
      records_rejected: input.rowsRejected,
      created_by: input.userId,
      metadata,
    })
    .select("id")
    .single();
  if (jobError || !job) throw toError("Création du job d'import impossible", jobError);

  let inserted = 0, alreadyPresent = 0, done = 0;
  try {
    for (let offset = 0; offset < input.records.length; offset += BATCH_SIZE) {
      const batch = input.records.slice(offset, offset + BATCH_SIZE).map(({ natural_key: _key, ...rest }) => { void _key; return rest; });
      const { data, error } = await supabase.rpc("ingest_normalized_rows", {
        p_job_id: job.id, p_dataset: input.dataset, p_observed_at: input.observedAt, p_rows: batch,
      });
      if (error) throw toError("Écriture impossible", error);
      const res = data as { inserted: number; insertedSecondary?: number; alreadyPresent: number };
      inserted += Math.max(res.inserted, res.insertedSecondary ?? 0);
      alreadyPresent += res.alreadyPresent;
      done += batch.length;
      onProgress?.(done, input.records.length);
    }
    const { error: finishError } = await supabase.from("data_ingestion_jobs").update({
      status: "completed", finished_at: new Date().toISOString(), records_written: inserted,
      metadata: { ...metadata, inserted, alreadyPresent },
    }).eq("id", job.id);
    if (finishError) throw toError("Clôture du job impossible", finishError);
    return { jobId: job.id, alreadyImported: false, inserted, alreadyPresent, status: "completed" };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await supabase.from("data_ingestion_jobs").update({
      status: inserted > 0 ? "partial" : "failed", finished_at: new Date().toISOString(), records_written: inserted,
      error_summary: message.slice(0, 1000), metadata: { ...metadata, inserted, alreadyPresent, partialWrite: inserted > 0 },
    }).eq("id", job.id);
    throw new Error(message + (inserted > 0 ? ` ${inserted} enregistrement(s) déjà écrits : annulez cet import depuis l'historique ou relancez-le après correction.` : ""));
  }
}

export interface IngestionJobSummary {
  id: string;
  sourceSystem: string;
  jobType: string;
  status: string;
  createdAt: string;
  finishedAt: string | null;
  recordsRead: number;
  recordsWritten: number;
  recordsRejected: number;
  errorSummary: string | null;
  metadata: Record<string, unknown>;
}

export async function listIngestionJobs(supabase: SupabaseClient, hotelId: string, limit = 50): Promise<IngestionJobSummary[]> {
  const { data, error } = await supabase
    .from("data_ingestion_jobs")
    .select("id,source_system,job_type,status,created_at,finished_at,records_read,records_written,records_rejected,error_summary,metadata")
    .eq("hotel_id", hotelId)
    .order("created_at", { ascending: false })
    .limit(limit);
  if (error) throw toError("Lecture de l'historique impossible", error);
  return (data ?? []).map((j) => ({
    id: j.id, sourceSystem: j.source_system, jobType: j.job_type, status: j.status, createdAt: j.created_at,
    finishedAt: j.finished_at, recordsRead: j.records_read, recordsWritten: j.records_written,
    recordsRejected: j.records_rejected, errorSummary: j.error_summary, metadata: (j.metadata ?? {}) as Record<string, unknown>,
  }));
}

export async function revertIngestionJob(supabase: SupabaseClient, jobId: string, reason: string | null): Promise<Record<string, number>> {
  const { data, error } = await supabase.rpc("revert_ingestion_job", { p_job_id: jobId, p_reason: reason });
  if (error) throw toError("Annulation impossible", error);
  return ((data as { deleted?: Record<string, number> })?.deleted) ?? {};
}

// ---------------------------------------------------------------------------
// Modèles d'import
// ---------------------------------------------------------------------------

export async function listImportTemplates(supabase: SupabaseClient, hotelId: string): Promise<ImportTemplate[]> {
  const { data, error } = await supabase
    .from("ingestion_import_templates")
    .select("id,name,dataset,source_system,header_signature,column_mapping,parse_options")
    .eq("hotel_id", hotelId)
    .order("name");
  if (error) throw toError("Lecture des modèles d'import impossible", error);
  return (data ?? []).map((t) => ({
    id: t.id, name: t.name, dataset: t.dataset as DatasetId, sourceSystem: t.source_system,
    headerSignature: t.header_signature ?? [], columnMapping: t.column_mapping ?? {}, parseOptions: t.parse_options ?? {},
  }));
}

export async function saveImportTemplate(supabase: SupabaseClient, hotel: IngestionHotel, userId: string, template: ImportTemplate): Promise<void> {
  const row = {
    organization_id: hotel.organization_id, hotel_id: hotel.id, name: template.name.trim(), dataset: template.dataset,
    source_system: template.sourceSystem, header_signature: template.headerSignature, column_mapping: template.columnMapping,
    parse_options: template.parseOptions, updated_by: userId, updated_at: new Date().toISOString(),
  };
  const { data: existing, error: readError } = await supabase.from("ingestion_import_templates").select("id,version").eq("hotel_id", hotel.id).eq("name", row.name).maybeSingle();
  if (readError) throw toError("Enregistrement du modèle impossible", readError);
  const { error } = existing
    ? await supabase.from("ingestion_import_templates").update({ ...row, version: existing.version + 1 }).eq("id", existing.id)
    : await supabase.from("ingestion_import_templates").insert({ ...row, created_by: userId });
  if (error) throw toError("Enregistrement du modèle impossible", error);
}

export async function deleteImportTemplate(supabase: SupabaseClient, templateId: string): Promise<void> {
  const { error } = await supabase.from("ingestion_import_templates").delete().eq("id", templateId);
  if (error) throw toError("Suppression du modèle impossible", error);
}

// ---------------------------------------------------------------------------
// Saisie manuelle : dernières valeurs connues par date, avec leur provenance
// ---------------------------------------------------------------------------

export interface Provenance { sourceSystem: string; observedAt: string }

/** Plafond explicite des lectures de la grille (au-delà : erreur affichée, jamais une grille partielle). */
const GRID_MAX_ROWS = 100_000;

export interface DailyPerformanceValue {
  totalRooms: number | null; outOfOrderRooms: number | null; roomsAvailable: number | null; roomsSold: number | null;
  roomRevenue: number | null; currentBar: number | null; provenance: Provenance | null;
}

export async function loadLatestDailyPerformance(supabase: SupabaseClient, hotelId: string, from: string, to: string): Promise<Map<string, DailyPerformanceValue>> {
  // Lecture paginée : Supabase coupe chaque réponse à 1 000 lignes sans erreur. Une valeur saisie
  // une seule fois (ex. parc total) disparaissait de la grille après quelques dizaines d'exports.
  const [inv, res] = await Promise.all([
    readAllPages<any>(() => supabase.from("hotel_inventory_snapshots")
      .select("id,stay_date,snapshot_at,source_system,total_rooms,out_of_order_rooms,rooms_available,rooms_sold,current_bar")
      .eq("hotel_id", hotelId).is("room_type_id", null).gte("stay_date", from).lte("stay_date", to)
      .order("snapshot_at", { ascending: false }).order("id"), { maxRows: GRID_MAX_ROWS }),
    readAllPages<any>(() => supabase.from("hotel_reservation_snapshots")
      .select("id,stay_date,snapshot_at,source_system,rooms_otb,booked_revenue")
      .eq("hotel_id", hotelId).is("room_type_id", null).is("segment", null).is("channel", null)
      .gte("stay_date", from).lte("stay_date", to).order("snapshot_at", { ascending: false }).order("id"), { maxRows: GRID_MAX_ROWS }),
  ]);
  if (inv.error) throw toError("Lecture de l'inventaire impossible", inv.error);
  if (res.error) throw toError("Lecture des réservations agrégées impossible", res.error);
  if (inv.status === "truncated") throw new Error(truncatedReadMessage("Inventaire", inv.maxRows));
  if (res.status === "truncated") throw new Error(truncatedReadMessage("Réservations agrégées", res.maxRows));
  // Une saisie manuelle n'enregistre que les cellules modifiées : chaque mesure prend donc sa
  // dernière valeur connue (non nulle), avec la provenance de l'observation la plus récente utilisée.
  const out = new Map<string, DailyPerformanceValue>();
  const blank = (): DailyPerformanceValue => ({ totalRooms: null, outOfOrderRooms: null, roomsAvailable: null, roomsSold: null, roomRevenue: null, currentBar: null, provenance: null });
  const touch = (v: DailyPerformanceValue, sourceSystem: string, observedAt: string) => {
    if (!v.provenance || observedAt > v.provenance.observedAt) v.provenance = { sourceSystem, observedAt };
  };
  for (const row of inv.rows) {
    const v = out.get(row.stay_date) ?? blank();
    const before = JSON.stringify(v);
    if (v.totalRooms === null && row.total_rooms !== null) v.totalRooms = row.total_rooms;
    if (v.outOfOrderRooms === null && row.out_of_order_rooms !== null) v.outOfOrderRooms = row.out_of_order_rooms;
    if (v.roomsAvailable === null && row.rooms_available !== null) v.roomsAvailable = row.rooms_available;
    if (v.roomsSold === null && row.rooms_sold !== null) v.roomsSold = row.rooms_sold;
    if (v.currentBar === null && row.current_bar !== null) v.currentBar = Number(row.current_bar);
    if (JSON.stringify(v) !== before) touch(v, row.source_system, row.snapshot_at);
    out.set(row.stay_date, v);
  }
  for (const row of res.rows) {
    const v = out.get(row.stay_date) ?? blank();
    let used = false;
    if (v.roomRevenue === null && row.booked_revenue !== null) { v.roomRevenue = Number(row.booked_revenue); used = true; }
    if (v.roomsSold === null && row.rooms_otb !== null) { v.roomsSold = row.rooms_otb; used = true; }
    if (used) touch(v, row.source_system, row.snapshot_at);
    out.set(row.stay_date, v);
  }
  return out;
}

export interface CompetitorRef { id: string | null; name: string }

export async function loadCompetitors(supabase: SupabaseClient, hotelId: string): Promise<CompetitorRef[]> {
  const { data, error } = await supabase.from("competitor_hotels").select("id,competitor_name,is_active").eq("hotel_id", hotelId).eq("is_active", true).order("competitor_name");
  if (error) throw toError("Lecture des concurrents impossible", error);
  return (data ?? []).map((c) => ({ id: c.id, name: c.competitor_name }));
}

export interface CompetitorRateValue { amount: number | null; status: string; provenance: Provenance }

/** Dernière observation par concurrent et par date, toutes sources confondues (saisie, imports). */
export async function loadLatestCompetitorRates(supabase: SupabaseClient, hotelId: string, from: string, to: string): Promise<Map<string, CompetitorRateValue>> {
  const { rows: data, error, status, maxRows } = await readAllPages<any>(() => supabase.from("hotel_competitor_rate_observations")
    .select("id,competitor_name,stay_date,observed_at,source_system,rate_amount,availability_status,room_type_label,rate_plan_label,los_nights")
    .eq("hotel_id", hotelId).gte("stay_date", from).lte("stay_date", to)
    .order("observed_at", { ascending: false }).order("id"), { maxRows: GRID_MAX_ROWS });
  if (error) throw toError("Lecture des tarifs concurrents impossible", error);
  if (status === "truncated") throw new Error(truncatedReadMessage("Tarifs concurrents", maxRows));
  const out = new Map<string, CompetitorRateValue>();
  for (const r of data ?? []) {
    // La grille de saisie affiche le tarif « standard » (sans précision de chambre / plan / durée).
    if (r.room_type_label || r.rate_plan_label || (r.los_nights && r.los_nights !== 1)) continue;
    const key = `${r.competitor_name.toLowerCase()}|${r.stay_date}`;
    if (!out.has(key)) out.set(key, { amount: r.rate_amount === null ? null : Number(r.rate_amount), status: r.availability_status, provenance: { sourceSystem: r.source_system, observedAt: r.observed_at } });
  }
  return out;
}

export interface DemandValue { demandIndex: number | null; provenance: Provenance }

export async function loadLatestMarketDemand(supabase: SupabaseClient, hotelId: string, from: string, to: string): Promise<Map<string, DemandValue>> {
  const { rows: data, error, status, maxRows } = await readAllPages<any>(() => supabase.from("hotel_market_demand_observations")
    .select("id,stay_date,observed_at,source_system,demand_index")
    .eq("hotel_id", hotelId).gte("stay_date", from).lte("stay_date", to).order("observed_at", { ascending: false }).order("id"), { maxRows: GRID_MAX_ROWS });
  if (error) throw toError("Lecture de la demande impossible", error);
  if (status === "truncated") throw new Error(truncatedReadMessage("Demande marché", maxRows));
  const out = new Map<string, DemandValue>();
  for (const r of data ?? []) if (!out.has(r.stay_date) && r.demand_index !== null) out.set(r.stay_date, { demandIndex: Number(r.demand_index), provenance: { sourceSystem: r.source_system, observedAt: r.observed_at } });
  return out;
}

export interface BudgetValue { roomsSold: number | null; occupancyPct: number | null; adr: number | null; roomRevenue: number | null; provenance: Provenance }

export async function loadBudgetTargets(supabase: SupabaseClient, hotelId: string, fromMonth: string, toMonth: string): Promise<Map<string, BudgetValue>> {
  const { data, error } = await supabase.from("hotel_budget_targets_current")
    .select("period_start,created_at,source_system,rooms_sold_target,occupancy_target_pct,adr_target,room_revenue_target")
    .eq("hotel_id", hotelId).eq("granularity", "month").gte("period_start", fromMonth).lte("period_start", toMonth);
  if (error) throw toError("Lecture des objectifs impossible", error);
  const out = new Map<string, BudgetValue>();
  for (const r of data ?? []) out.set(r.period_start, {
    roomsSold: r.rooms_sold_target, occupancyPct: r.occupancy_target_pct === null ? null : Number(r.occupancy_target_pct),
    adr: r.adr_target === null ? null : Number(r.adr_target), roomRevenue: r.room_revenue_target === null ? null : Number(r.room_revenue_target),
    provenance: { sourceSystem: r.source_system, observedAt: r.created_at },
  });
  return out;
}
