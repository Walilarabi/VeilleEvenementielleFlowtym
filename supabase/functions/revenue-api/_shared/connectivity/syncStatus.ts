/**
 * Historique et état de synchronisation, lus dans `data_ingestion_jobs` : une
 * seule table d'historique pour tous les transports (fichier, saisie, API, n8n,
 * connecteurs tirés). Aucune table parallèle.
 */
import { CANONICAL_DATASETS, type CanonicalDataset } from "./canonical.ts";

export interface IngestionJobRow {
  id: string;
  source_system: string;
  job_type: string;
  status: string;
  idempotency_key?: string | null;
  started_at?: string | null;
  finished_at?: string | null;
  created_at: string;
  records_read: number;
  records_written: number;
  records_rejected: number;
  error_summary?: string | null;
  metadata?: Record<string, unknown> | null;
}

export type Transport = "file" | "manual" | "api" | "n8n" | "pull" | "dedicated_import" | "other";

export interface SyncRun {
  id: string;
  sourceSystem: string;
  dataset: string | null;
  transport: Transport;
  connectorId: string | null;
  status: string;
  observedAt: string | null;
  createdAt: string;
  finishedAt: string | null;
  recordsRead: number;
  recordsWritten: number;
  recordsRejected: number;
  alreadyPresent: number | null;
  errorSummary: string | null;
  reverted: boolean;
}

export function transportOf(jobType: string): Transport {
  if (jobType.startsWith("file_import")) return "file";
  if (jobType.startsWith("manual_entry")) return "manual";
  if (jobType.startsWith("api_import")) return "api";
  if (jobType.startsWith("n8n_import")) return "n8n";
  if (jobType.startsWith("pull_sync")) return "pull";
  if (jobType === "pms_planning_import" || jobType === "rate_shop_import") return "dedicated_import";
  return "other";
}

export function toSyncRun(j: IngestionJobRow): SyncRun {
  const m = (j.metadata ?? {}) as Record<string, unknown>;
  const dataset = typeof m.dataset === "string" ? m.dataset : (j.job_type.includes(":") ? j.job_type.split(":")[1] : null);
  return {
    id: j.id,
    sourceSystem: j.source_system,
    dataset,
    transport: transportOf(j.job_type),
    connectorId: typeof m.connectorId === "string" ? m.connectorId : null,
    status: j.status,
    observedAt: typeof m.observedAt === "string" ? m.observedAt : null,
    createdAt: j.created_at,
    finishedAt: j.finished_at ?? null,
    recordsRead: j.records_read,
    recordsWritten: j.records_written,
    recordsRejected: j.records_rejected,
    alreadyPresent: typeof m.alreadyPresent === "number" ? m.alreadyPresent : null,
    errorSummary: j.error_summary ?? null,
    reverted: j.status === "cancelled" && typeof m.revertedAt === "string",
  };
}

/**
 * Fraîcheur attendue par jeu de données (heures entre deux extractions) au-delà
 * de laquelle la donnée est signalée « en retard ». Le budget n'a pas d'échéance.
 * Valeurs par défaut prudentes, à ajuster par hôtel quand un flux automatique existe.
 */
export const FRESHNESS_SLA_HOURS: Record<CanonicalDataset, number | null> = {
  reservations: 26,
  daily_performance: 26,
  competitor_rates: 26,
  market_demand: 50,
  budget_targets: null,
};

export interface FeedStatus {
  sourceSystem: string;
  dataset: string;
  lastSuccessJobId: string;
  lastSuccessAt: string;
  lastObservedAt: string | null;
  ageHours: number | null;
  freshness: "fresh" | "late" | "no_sla" | "unknown";
  lastTransport: Transport;
  lastFailure: { jobId: string; at: string; error: string | null } | null;
}

/**
 * Un flux = (source, jeu de données). Dernier succès (job completed, non annulé),
 * âge de la dernière extraction, et dernier échec postérieur au dernier succès.
 * « Connecté » n'est jamais déduit : seul un succès horodaté est rapporté.
 */
export function summarizeFeeds(jobs: IngestionJobRow[], now: Date): FeedStatus[] {
  const runs = jobs.map(toSyncRun).filter((r) => r.dataset !== null)
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  const byFeed = new Map<string, SyncRun[]>();
  for (const r of runs) {
    const k = `${r.sourceSystem}|${r.dataset}`;
    byFeed.set(k, [...(byFeed.get(k) ?? []), r]);
  }
  const out: FeedStatus[] = [];
  for (const list of byFeed.values()) {
    const success = list.find((r) => r.status === "completed");
    if (!success) continue;
    const failure = list.find((r) => (r.status === "failed" || r.status === "partial") && Date.parse(r.createdAt) > Date.parse(success.createdAt));
    const observedMs = success.observedAt ? Date.parse(success.observedAt) : NaN;
    const ageHours = Number.isFinite(observedMs) ? Math.round(((now.getTime() - observedMs) / 3_600_000) * 10) / 10 : null;
    const sla = (CANONICAL_DATASETS as readonly string[]).includes(success.dataset as string)
      ? FRESHNESS_SLA_HOURS[success.dataset as CanonicalDataset] : null;
    out.push({
      sourceSystem: success.sourceSystem,
      dataset: success.dataset as string,
      lastSuccessJobId: success.id,
      lastSuccessAt: success.finishedAt ?? success.createdAt,
      lastObservedAt: success.observedAt,
      ageHours,
      freshness: ageHours === null ? "unknown" : sla === null ? "no_sla" : ageHours > sla ? "late" : "fresh",
      lastTransport: success.transport,
      lastFailure: failure ? { jobId: failure.id, at: failure.createdAt, error: failure.errorSummary } : null,
    });
  }
  return out.sort((a, b) => a.dataset.localeCompare(b.dataset) || a.sourceSystem.localeCompare(b.sourceSystem));
}
