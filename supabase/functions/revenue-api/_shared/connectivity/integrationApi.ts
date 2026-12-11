/**
 * API d'intégration FLOWTYM v1 : point d'entrée unique des flux poussés
 * (n8n, scripts de l'hôtel, partenaires). Spécification :
 * docs/api/flowtym-integration-v1.openapi.json (générée depuis canonical.ts).
 *
 * Routes (préfixe /functions/v1/revenue-api) :
 *   GET  /v1/connectors
 *   POST /v1/hotels/{hotelId}/ingest/{dataset}
 *   GET  /v1/hotels/{hotelId}/sync-runs[?dataset=&sourceSystem=&status=&limit=]
 *   GET  /v1/hotels/{hotelId}/sync-runs/{jobId}
 *   GET  /v1/hotels/{hotelId}/connectivity-status
 *   GET  /v1/hotels/{hotelId}/reconciliation?from=&to=
 *
 * Écriture : uniquement via le port canonique (RPC ingest_normalized_rows) avec
 * le jeton de l'appelant ; la RLS de la base s'applique. Aucune donnée n'est
 * envoyée vers un système externe.
 *
 * Le stockage est injecté (IntegrationStore) : l'implémentation Supabase est
 * dans supabaseIntegrationStore.ts, les tests de contrat utilisent un stockage
 * en mémoire.
 */
import {
  CANONICAL_DATASETS, batchFingerprint, validateCanonicalBatch,
  type CanonicalDataset, type CanonicalRecord, type RecordIssue,
} from "./canonical.ts";
import { CONNECTORS, MATURITY_LABELS_FR, findConnector } from "./registry.ts";
import { SOURCE_POLICIES } from "./sourcePriority.ts";
import { SOURCE_SYSTEMS, SOURCE_SYSTEM_ID_RE } from "./sourceSystems.ts";
import { summarizeFeeds, toSyncRun, type IngestionJobRow } from "./syncStatus.ts";
import type { SinkWriteResult } from "./ports.ts";

export const API_VERSION = "v1";
export const MAX_RECORDS_PER_REQUEST = 5000;
const WRITE_CHUNK = 1000;
const MAX_ISSUES_RETURNED = 500;
const IDEMPOTENCY_KEY_RE = /^[A-Za-z0-9_.:-]{8,128}$/;

export interface ApiHotel { id: string; organization_id: string; timezone: string; currency: string; room_count: number | null }
export interface ApiProfile { id: string; role: string }

export interface NewJob {
  organization_id: string;
  hotel_id: string;
  source_system: string;
  job_type: string;
  idempotency_key: string;
  records_read: number;
  records_rejected: number;
  created_by: string;
  metadata: Record<string, unknown>;
}

export interface ReconciliationReport {
  [k: string]: unknown;
}

/** Accès aux données nécessaire à l'API ; implémenté sur Supabase (RLS de l'appelant). */
export interface IntegrationStore {
  findJobByIdempotencyKey(organizationId: string, key: string): Promise<IngestionJobRow | null>;
  /** Lève une erreur portant `code: "23505"` si la clé existe déjà (requête concurrente). */
  createJob(job: NewJob): Promise<{ id: string }>;
  writeBatch(jobId: string, dataset: CanonicalDataset, observedAt: string, records: CanonicalRecord[]): Promise<SinkWriteResult>;
  finishJob(jobId: string, patch: { status: "completed" | "partial" | "failed"; records_written: number; error_summary?: string | null; metadata: Record<string, unknown> }): Promise<void>;
  listJobs(hotelId: string, filter: { dataset?: string; sourceSystem?: string; status?: string; limit: number }): Promise<IngestionJobRow[]>;
  getJob(hotelId: string, jobId: string): Promise<IngestionJobRow | null>;
  reconciliation(hotel: ApiHotel, from: string, to: string, asOf: string): Promise<ReconciliationReport>;
}

export interface ApiRequest {
  method: string;
  /** Chemin après /functions/v1/revenue-api, commençant par /v1/. */
  path: string;
  searchParams: URLSearchParams;
  headers: { get(name: string): string | null };
  readJson(): Promise<unknown>;
}

export interface ApiContext {
  profile: ApiProfile;
  loadHotel(hotelId: string): Promise<ApiHotel | null>;
  store: IntegrationStore;
  now(): Date;
}

export interface ApiResponse { status: number; body: Record<string, unknown> }

const ok = (body: Record<string, unknown>, status = 200): ApiResponse => ({ status, body: { ok: true, apiVersion: API_VERSION, ...body } });
const err = (status: number, code: string, message: string, extra: Record<string, unknown> = {}): ApiResponse =>
  ({ status, body: { ok: false, apiVersion: API_VERSION, error: code, message, ...extra } });

const MANAGER_ROLES = ["super_admin", "admin", "revenue_manager"];
/**
 * Rôle du compte technique n8n / scripts (migration 20261211230000) : dépôt de lots et suivi de
 * ses propres envois, sur les seuls hôtels rattachés. La base l'impose (RLS) ; ce contrôle évite
 * des réponses vides trompeuses et donne un refus explicite.
 */
export const INTEGRATION_ROLE = "integration";
const INGEST_ROLES = [...MANAGER_ROLES, INTEGRATION_ROLE];
const isDate = (v: string | null): v is string => !!v && /^\d{4}-\d{2}-\d{2}$/.test(v) && Number.isFinite(Date.parse(v + "T00:00:00Z"));

export async function handleIntegrationApi(req: ApiRequest, ctx: ApiContext): Promise<ApiResponse> {
  const path = req.path.replace(/\/$/, "");
  if (req.method === "GET" && path === "/v1/connectors") {
    return ok({
      maturityLevels: MATURITY_LABELS_FR,
      connectors: CONNECTORS,
      sourceSystems: SOURCE_SYSTEMS,
      sourcePolicies: SOURCE_POLICIES,
      outboundRateWrite: "absent",
    });
  }
  const m = path.match(/^\/v1\/hotels\/([0-9a-f-]{36})\/(.+)$/i);
  if (!m) return err(404, "ROUTE_NOT_FOUND", "Route inconnue");
  const hotel = await ctx.loadHotel(m[1]);
  if (!hotel) return err(404, "HOTEL_NOT_FOUND", "Hôtel introuvable ou accès refusé");
  const action = m[2];

  if (req.method === "POST") {
    const ingest = action.match(/^ingest\/([a-z_]+)$/);
    if (!ingest) return err(404, "ROUTE_NOT_FOUND", "Route inconnue");
    if (!INGEST_ROLES.includes(ctx.profile.role)) return err(403, "FORBIDDEN", "Droits revenue manager, administrateur ou compte d'intégration requis");
    return await ingestRoute(req, ctx, hotel, ingest[1]);
  }
  if (req.method !== "GET") return err(405, "METHOD_NOT_ALLOWED", "Méthode non autorisée");

  if (action === "sync-runs") {
    const limit = Math.min(200, Math.max(1, Number(req.searchParams.get("limit") ?? 50) || 50));
    const jobs = await ctx.store.listJobs(hotel.id, {
      dataset: req.searchParams.get("dataset") ?? undefined,
      sourceSystem: req.searchParams.get("sourceSystem") ?? undefined,
      status: req.searchParams.get("status") ?? undefined,
      limit,
    });
    return ok({ hotelId: hotel.id, data: jobs.map(toSyncRun) });
  }
  const one = action.match(/^sync-runs\/([0-9a-f-]{36})$/i);
  if (one) {
    const job = await ctx.store.getJob(hotel.id, one[1]);
    if (!job) return err(404, "SYNC_RUN_NOT_FOUND", "Synchronisation introuvable");
    const meta = (job.metadata ?? {}) as Record<string, unknown>;
    return ok({ hotelId: hotel.id, data: { ...toSyncRun(job), issues: Array.isArray(meta.issues) ? meta.issues : [] } });
  }
  if (action === "connectivity-status") {
    const now = ctx.now();
    const jobs = await ctx.store.listJobs(hotel.id, { limit: 200 });
    return ok({ hotelId: hotel.id, asOf: now.toISOString(), feeds: summarizeFeeds(jobs, now), basedOnLastJobs: jobs.length });
  }
  if (action === "reconciliation") {
    // Le rapprochement lit des données (tarifs Lighthouse, réservations de toutes sources) hors du
    // périmètre du compte d'intégration : la RLS les lui masque, le rapport serait faux.
    if (ctx.profile.role === INTEGRATION_ROLE) return err(403, "FORBIDDEN", "Le rapprochement est réservé aux utilisateurs de l'hôtel");
    const from = req.searchParams.get("from"), to = req.searchParams.get("to");
    if (!isDate(from) || !isDate(to) || from > to) return err(400, "INVALID_RANGE", "from et to obligatoires (AAAA-MM-JJ)");
    const days = (Date.parse(to) - Date.parse(from)) / 86_400_000;
    if (days > 92) return err(400, "RANGE_TOO_LARGE", "92 jours maximum");
    const asOf = ctx.now().toISOString();
    return ok({ hotelId: hotel.id, from, to, asOf, ...(await ctx.store.reconciliation(hotel, from, to, asOf)) });
  }
  return err(404, "ROUTE_NOT_FOUND", "Route inconnue");
}

async function ingestRoute(req: ApiRequest, ctx: ApiContext, hotel: ApiHotel, datasetParam: string): Promise<ApiResponse> {
  if (!(CANONICAL_DATASETS as readonly string[]).includes(datasetParam)) {
    return err(404, "UNKNOWN_DATASET", `Jeu de données inconnu ; attendu : ${CANONICAL_DATASETS.join(", ")}`);
  }
  const dataset = datasetParam as CanonicalDataset;
  let body: unknown;
  try { body = await req.readJson(); } catch { return err(400, "INVALID_JSON", "Corps JSON invalide"); }
  if (!body || typeof body !== "object" || Array.isArray(body)) return err(400, "INVALID_BODY", "Le corps doit être un objet");
  const b = body as Record<string, unknown>;
  const sourceSystem = b.sourceSystem, observedAt = b.observedAt, records = b.records;
  const options = (b.options && typeof b.options === "object" ? b.options : {}) as Record<string, unknown>;
  const onInvalid = options.onInvalid ?? "reject_batch";
  const dryRun = options.dryRun === true;
  const connectorId = typeof b.connectorId === "string" ? b.connectorId : "integration_api_v1";
  const client = (req.headers.get("x-flowtym-client") ?? "").toLowerCase();
  const transport = client === "n8n" ? "n8n" : "api";

  if (typeof sourceSystem !== "string" || !SOURCE_SYSTEM_ID_RE.test(sourceSystem)) {
    return err(400, "INVALID_SOURCE_SYSTEM", "sourceSystem obligatoire : minuscules, chiffres et _ (2 à 40), ex. topsys, dedge, lighthouse");
  }
  if (sourceSystem === "manual") return err(400, "INVALID_SOURCE_SYSTEM", "« manual » est réservé à la saisie dans l'application");
  if (typeof observedAt !== "string" || !Number.isFinite(Date.parse(observedAt)) || !/T.*(Z|[+-]\d{2}:?\d{2})$/.test(observedAt)) {
    return err(400, "INVALID_OBSERVED_AT", "observedAt obligatoire : date-heure ISO 8601 avec fuseau de l'extraction dans la source");
  }
  const now = ctx.now();
  if (Date.parse(observedAt) > now.getTime() + 5 * 60_000) return err(400, "INVALID_OBSERVED_AT", "observedAt est dans le futur");
  if (!Array.isArray(records) || records.length === 0) return err(400, "INVALID_RECORDS", "records doit être un tableau non vide");
  if (records.length > MAX_RECORDS_PER_REQUEST) return err(413, "TOO_MANY_RECORDS", `${MAX_RECORDS_PER_REQUEST} enregistrements maximum par requête ; découper le lot`);
  if (onInvalid !== "reject_batch" && onInvalid !== "skip_invalid") return err(400, "INVALID_OPTIONS", "options.onInvalid : reject_batch ou skip_invalid");
  const connector = findConnector(connectorId);
  if (!connector || connector.transport !== "push_api") return err(400, "INVALID_CONNECTOR", "connectorId inconnu ou non poussé (attendu : integration_api_v1)");
  // Un en-tête vide (fréquent dans les outils d'automatisation) vaut absence de clé.
  const rawKey = req.headers.get("idempotency-key");
  const clientKey = rawKey !== null && rawKey.trim() !== "" ? rawKey.trim() : null;
  if (clientKey !== null && !IDEMPOTENCY_KEY_RE.test(clientKey)) {
    return err(400, "INVALID_IDEMPOTENCY_KEY", "Idempotency-Key : 8 à 128 caractères parmi A-Z a-z 0-9 _ . : -");
  }

  const validation = validateCanonicalBatch(dataset, records);
  const issues: RecordIssue[] = validation.issues.slice(0, MAX_ISSUES_RETURNED);
  const counts = { received: records.length, accepted: validation.valid.length, rejected: validation.rejectedCount };
  if (validation.valid.length === 0 || (validation.rejectedCount > 0 && onInvalid === "reject_batch")) {
    return err(422, "VALIDATION_FAILED", "Lot refusé : aucune ligne n'a été écrite", { ...counts, issues, issuesTotal: validation.issues.length });
  }
  const fingerprint = await batchFingerprint(dataset, sourceSystem, observedAt, validation.valid);
  const idempotencyKey = clientKey !== null
    ? `${transport}:key:${hotel.id}:${clientKey}`
    : `${transport}:${dataset}:${sourceSystem}:${hotel.id}:${fingerprint}`;

  if (dryRun) {
    return ok({ dryRun: true, dataset, sourceSystem, observedAt, ...counts, fingerprint, issues, issuesTotal: validation.issues.length });
  }

  const existing = await ctx.store.findJobByIdempotencyKey(hotel.organization_id, idempotencyKey);
  if (existing) {
    const meta = (existing.metadata ?? {}) as Record<string, unknown>;
    if (meta.requestFingerprint !== fingerprint) {
      return err(409, "IDEMPOTENCY_KEY_REUSED", "Cette Idempotency-Key a déjà servi pour un contenu différent", { jobId: existing.id });
    }
    if (existing.status === "completed") {
      return ok({
        replayed: true, jobId: existing.id, idempotencyKey: clientKey ?? null, dataset, sourceSystem, observedAt,
        received: meta.received ?? counts.received, accepted: meta.recordsPrepared ?? counts.accepted, rejected: existing.records_rejected,
        inserted: meta.inserted ?? existing.records_written, alreadyPresent: meta.alreadyPresent ?? null, issues: [],
      });
    }
    if (existing.status === "running" || existing.status === "queued") {
      return err(409, "IN_PROGRESS", "Un envoi identique est en cours ; réessayer plus tard", { jobId: existing.id });
    }
    return err(409, "PREVIOUS_ATTEMPT_NOT_COMPLETED",
      `Un envoi identique a fini au statut ${existing.status}. Annuler ce job depuis l'historique des imports, puis renvoyer.`, { jobId: existing.id });
  }

  const metadata: Record<string, unknown> = {
    dataset, transport, connectorId, apiVersion: API_VERSION, observedAt, requestFingerprint: fingerprint,
    clientIdempotencyKey: clientKey, received: counts.received, recordsPrepared: counts.accepted, rowsRead: counts.received,
    rowsRejected: counts.rejected, issues, issuesTotal: validation.issues.length,
  };
  let jobId: string;
  try {
    jobId = (await ctx.store.createJob({
      organization_id: hotel.organization_id, hotel_id: hotel.id, source_system: sourceSystem,
      job_type: `${transport === "n8n" ? "n8n_import" : "api_import"}:${dataset}`, idempotency_key: idempotencyKey,
      records_read: counts.received, records_rejected: counts.rejected, created_by: ctx.profile.id, metadata,
    })).id;
  } catch (e) {
    if ((e as { code?: string }).code === "23505") return err(409, "IN_PROGRESS", "Un envoi identique vient d'être reçu ; réessayer plus tard");
    if (/RATE_LIMITED/.test(e instanceof Error ? e.message : String(e))) {
      return err(429, "RATE_LIMITED", "Trop d'envois en 10 minutes pour ce compte ; regrouper les lignes (5 000 par lot) et réessayer plus tard", { retryAfterSeconds: 600 });
    }
    throw e;
  }

  let inserted = 0, alreadyPresent = 0;
  try {
    for (let i = 0; i < validation.valid.length; i += WRITE_CHUNK) {
      const res = await ctx.store.writeBatch(jobId, dataset, observedAt, validation.valid.slice(i, i + WRITE_CHUNK));
      inserted += res.inserted;
      alreadyPresent += res.alreadyPresent;
    }
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    await ctx.store.finishJob(jobId, {
      status: inserted > 0 ? "partial" : "failed", records_written: inserted, error_summary: message.slice(0, 1000),
      metadata: { ...metadata, inserted, alreadyPresent, partialWrite: inserted > 0 },
    });
    return err(inserted > 0 ? 500 : 502, "WRITE_FAILED",
      inserted > 0 ? `${inserted} enregistrement(s) écrits avant l'erreur : annuler ce job puis renvoyer` : "Écriture impossible ; rien n'a été écrit",
      { jobId, inserted, detail: message.slice(0, 300) });
  }
  await ctx.store.finishJob(jobId, { status: "completed", records_written: inserted, metadata: { ...metadata, inserted, alreadyPresent } });
  return ok({
    replayed: false, jobId, idempotencyKey: clientKey ?? null, dataset, sourceSystem, observedAt, ...counts,
    inserted, alreadyPresent, issues, issuesTotal: validation.issues.length,
  }, 201);
}
