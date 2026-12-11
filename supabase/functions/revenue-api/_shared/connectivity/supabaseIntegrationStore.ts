/**
 * Implémentation Supabase du stockage de l'API d'intégration v1. Toutes les
 * requêtes partent du client de l'appelant (jeton utilisateur) : la RLS
 * s'applique, aucune clé service n'est utilisée.
 */
import { buildReservationSourceReport, deriveReservationSnapshots, selectComparableCompetitorRates, type CompsetDimensions } from "../importedData.ts";
import type { CanonicalDataset, CanonicalRecord } from "./canonical.ts";
import type { ApiHotel, IntegrationStore, NewJob, ReconciliationReport } from "./integrationApi.ts";
import type { IngestionJobRow } from "./syncStatus.ts";
import { reconcileCompetitorRates, reconcileOnTheBooks, reconcileReservations } from "./reconciliation.ts";
import { readAllPages } from "../pagedRead.ts";
import { loadReservationWindow } from "../reservationWindow.ts";

const JOB_COLUMNS = "id,source_system,job_type,status,idempotency_key,started_at,finished_at,created_at,records_read,records_written,records_rejected,error_summary,metadata";
/** Plafond explicite des lectures paginées : au-delà, erreur (jamais un rapprochement sur une partie des données). */
const MAX_ROWS = 200_000;

function eachDate(from: string, to: string): string[] {
  const out: string[] = [];
  for (let t = Date.parse(from + "T00:00:00Z"); t <= Date.parse(to + "T00:00:00Z"); t += 86_400_000) out.push(new Date(t).toISOString().slice(0, 10));
  return out;
}

function missingRelation(error: { code?: string; message?: string } | null): boolean {
  return !!error && (error.code === "42P01" || error.code === "PGRST205" || /does not exist|schema cache/i.test(error.message ?? ""));
}

// deno-lint-ignore no-explicit-any
export function supabaseIntegrationStore(supabase: any): IntegrationStore {
  return {
    async findJobByIdempotencyKey(organizationId: string, key: string) {
      const { data, error } = await supabase.from("data_ingestion_jobs").select(JOB_COLUMNS)
        .eq("organization_id", organizationId).eq("idempotency_key", key).maybeSingle();
      if (error) throw new Error(`Lecture des envois précédents impossible : ${error.message}`);
      return (data ?? null) as IngestionJobRow | null;
    },
    async createJob(job: NewJob) {
      const { data, error } = await supabase.from("data_ingestion_jobs").insert({
        ...job, status: "running", started_at: new Date().toISOString(), records_written: 0,
      }).select("id").single();
      if (error) { const e = new Error(error.message) as Error & { code?: string }; e.code = error.code; throw e; }
      return { id: data.id as string };
    },
    async writeBatch(jobId: string, dataset: CanonicalDataset, observedAt: string, records: CanonicalRecord[]) {
      const { data, error } = await supabase.rpc("ingest_normalized_rows", { p_job_id: jobId, p_dataset: dataset, p_observed_at: observedAt, p_rows: records });
      if (error) throw new Error(missingRelation(error) || error.code === "PGRST202"
        ? "Schéma d'ingestion absent : migration 20261211170000_manual_data_ingestion.sql non appliquée" : error.message);
      const res = data as { received: number; inserted: number; insertedSecondary?: number; alreadyPresent: number };
      return { received: res.received, inserted: Math.max(res.inserted, res.insertedSecondary ?? 0), alreadyPresent: res.alreadyPresent };
    },
    async finishJob(jobId, patch) {
      const { error } = await supabase.from("data_ingestion_jobs").update({ ...patch, finished_at: new Date().toISOString() }).eq("id", jobId);
      if (error) throw new Error(`Clôture du job impossible : ${error.message}`);
    },
    async listJobs(hotelId, filter) {
      let q = supabase.from("data_ingestion_jobs").select(JOB_COLUMNS).eq("hotel_id", hotelId);
      if (filter.sourceSystem) q = q.eq("source_system", filter.sourceSystem);
      if (filter.status) q = q.eq("status", filter.status);
      if (filter.dataset) q = q.like("job_type", `%:${filter.dataset}`);
      const { data, error } = await q.order("created_at", { ascending: false }).limit(filter.limit);
      if (error) throw new Error(`Lecture de l'historique impossible : ${error.message}`);
      return (data ?? []) as IngestionJobRow[];
    },
    async getJob(hotelId, jobId) {
      const { data, error } = await supabase.from("data_ingestion_jobs").select(JOB_COLUMNS).eq("hotel_id", hotelId).eq("id", jobId).maybeSingle();
      if (error) throw new Error(`Lecture du job impossible : ${error.message}`);
      return (data ?? null) as IngestionJobRow | null;
    },
    async reconciliation(hotel: ApiHotel, from: string, to: string, asOf: string): Promise<ReconciliationReport> {
      // Avant : .limit(10000) plafonné à 1 000 lignes par Supabase, et le contrôle « >= 10000 » ne se déclenchait jamais.
      const [eventsLoad, snapRes, paramsRes, lhRes, compRes] = await Promise.all([
        loadReservationWindow(supabase, hotel.id, { startDate: from, endDate: to, asOf, sinceIso: null }),
        readAllPages(() => supabase.from("hotel_reservation_snapshots").select("id,stay_date,snapshot_at,rooms_otb,source_system")
          .eq("hotel_id", hotel.id).is("room_type_id", null).is("segment", null).is("channel", null)
          .in("source_status", ["live", "imported"]).gte("stay_date", from).lte("stay_date", to).lte("snapshot_at", asOf)
          .order("snapshot_at", { ascending: false }).order("id"), { maxRows: MAX_ROWS }),
        supabase.from("hotel_parameters_profiles").select("demand_thresholds").eq("hotel_id", hotel.id).maybeSingle(),
        readAllPages(() => supabase.from("lighthouse_rate_observations")
          .select("id,stay_date,competitor_id,rate_amount,availability_status,observed_at,los,pos,room_type,rate_plan,channel,currency")
          .eq("hotel_id", hotel.id).eq("availability_status", "available").not("competitor_id", "is", null)
          .in("source_status", ["live", "imported"]).gte("stay_date", from).lte("stay_date", to).lte("observed_at", asOf)
          .order("observed_at", { ascending: false }).order("id"), { maxRows: MAX_ROWS }),
        readAllPages(() => supabase.from("hotel_competitor_rate_observations")
          .select("id,competitor_id,competitor_name,stay_date,observed_at,source_system,rate_amount,availability_status,room_type_label,rate_plan_label,los_nights,guests_count,channel,currency")
          .eq("hotel_id", hotel.id).gte("stay_date", from).lte("stay_date", to).lte("observed_at", asOf)
          .order("observed_at", { ascending: false }).order("id"), { maxRows: MAX_ROWS }),
      ]);
      const tablesAbsent = eventsLoad.status === "table_absent_migration_not_applied" || missingRelation(compRes.error);
      if (eventsLoad.status === "error" || eventsLoad.status === "truncated") throw new Error(`Lecture des réservations à rapprocher impossible : ${eventsLoad.error.message}`);
      const firstError = [snapRes, lhRes, compRes].map((r) => r.error).find((e) => e && !missingRelation(e));
      if (firstError) throw new Error(`Lecture des données à rapprocher impossible : ${firstError.message}`);
      if ([snapRes, lhRes, compRes].some((r) => r.status === "truncated")) {
        throw new Error(`Volume trop important pour la période (plus de ${MAX_ROWS.toLocaleString("fr-FR")} lignes) : rapprochement refusé plutôt que fait sur une partie des données. Réduire l'intervalle`);
      }

      const events = eventsLoad.window.events as never[];
      const pricing = paramsRes.data?.demand_thresholds?.pricing_v1 ?? {};
      const configured = typeof pricing.reservation_reference_source_system === "string" ? pricing.reservation_reference_source_system : null;
      const sourceReport = buildReservationSourceReport(events, asOf, configured, eventsLoad.window.sourceStats);
      const reservations = reconcileReservations(events, asOf, sourceReport.referenceSource);

      // Carnet : réservations de la source de référence (reconstitué) contre photos d'autres sources.
      const derived = sourceReport.referenceSource
        ? deriveReservationSnapshots(events, { asOf, referenceSource: sourceReport.referenceSource, dates: eachDate(from, to), roomTypeIds: [], hotelCurrency: hotel.currency, exports: eventsLoad.window.exports }).rows
        : [];
      const reference = derived.filter((r) => r.room_type_id === null && r.rooms_otb !== null)
        .map((r) => ({ stay_date: r.stay_date, rooms_otb: r.rooms_otb as number, snapshot_at: r.snapshot_at, source_system: r.source_system }));
      const others = (snapRes.rows as { stay_date: string; snapshot_at: string; rooms_otb: number | null; source_system: string | null }[])
        .filter((r) => r.rooms_otb !== null && r.source_system)
        .map((r) => ({ stay_date: r.stay_date, rooms_otb: Number(r.rooms_otb), snapshot_at: r.snapshot_at, source_system: r.source_system as string }));
      const onTheBooks = reference.length
        ? { status: "compared", discrepancies: reconcileOnTheBooks(reference, others, { capacity: hotel.room_count }) }
        : { status: "no_reference_source", discrepancies: [] };

      // Tarifs concurrents : seulement sur les dimensions du compset configuré, pour comparer ce qui est comparable.
      // Mêmes clés que pricing_v1 (pricingEngine.parsePricingConfig) : compset_los, compset_pos, compset_room_type…
      const csLos = Number(pricing.compset_los), csPos = Number(pricing.compset_pos);
      let competitorRates: Record<string, unknown>;
      if (!Number.isFinite(csLos) || !Number.isFinite(csPos) || typeof pricing.compset_room_type !== "string") {
        competitorRates = { status: "compset_not_configured", discrepancies: [] };
      } else {
        const dims: CompsetDimensions = { los: csLos, pos: csPos, roomType: String(pricing.compset_room_type), ratePlan: String(pricing.compset_rate_plan ?? ""), channel: String(pricing.compset_channel ?? "") };
        const lh = (lhRes.rows as Record<string, unknown>[])
          .filter((r) => r.los === dims.los && r.pos === dims.pos && r.currency === hotel.currency &&
            r.room_type === dims.roomType && r.rate_plan === dims.ratePlan && r.channel === dims.channel)
          .map((r) => ({ competitor_id: String(r.competitor_id), stay_date: String(r.stay_date), rate_amount: Number(r.rate_amount), observed_at: String(r.observed_at), source_system: "lighthouse" }));
        const imported = selectComparableCompetitorRates(compRes.rows as never[], dims, hotel.currency).rows
          .map((r) => ({ competitor_id: r.competitor_id, stay_date: r.stay_date, rate_amount: r.rate_amount, observed_at: r.observed_at, source_system: r.source_system }));
        competitorRates = { status: "compared", discrepancies: reconcileCompetitorRates([...lh, ...imported]) };
      }
      return {
        importedTables: tablesAbsent ? "absent_migration_20261211170000_not_applied" : "available",
        reservationSources: sourceReport,
        reservations,
        onTheBooks,
        competitorRates,
      };
    },
  };
}
