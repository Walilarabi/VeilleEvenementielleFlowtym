/**
 * Lecture des réservations importées pour le moteur et les indicateurs, sans plafond silencieux.
 *
 * Voie normale : la fonction SQL `reservation_events_engine_window` (migration
 * 20261212090000) renvoie en une seule valeur jsonb l'état de chaque réservation juste avant
 * `since`, les seules observations qui changent quelque chose ensuite, et la couverture de
 * chaque export. Les réobservations identiques d'un export complet quotidien ne transitent
 * plus : le volume lu suit le nombre de réservations et de modifications, pas
 * réservations × exports. Le résultat de deriveReservationSnapshots est identique à celui
 * obtenu sur l'historique brut (prouvé par src/domain/reservationWindow.test.ts et par
 * scripts/perf/reservationWindowVolume.ts contre PostgreSQL).
 *
 * Voie de repli (migration non appliquée) : lecture paginée de toutes les observations des
 * séjours qui touchent la période, avec plafond explicite, puis le même compactage en
 * TypeScript. Limite connue et signalée (`mode`) : une réservation déplacée hors de la
 * période n'y est vue qu'à ses anciennes dates.
 */
import type { ExportCoverage, ReservationEventRow } from "./importedData.ts";
import { readAllPages, truncatedReadMessage } from "./pagedRead.ts";

export interface SourceStat { sourceSystem: string; exports: number; lastObservedAt: string }

export interface ReservationWindow {
  /** États avant `since` puis changements : à donner tels quels aux fonctions de importedData.ts. */
  events: ReservationEventRow[];
  exports: ExportCoverage[];
  sourceStats: SourceStat[];
  counts: { keys: number; observationsScanned: number; baseline: number; changes: number; exports: number };
}

export type ReservationWindowLoad =
  | { status: "ok"; mode: "db_window" | "paged_fallback_migration_not_applied"; window: ReservationWindow; error: null }
  | { status: "table_absent_migration_not_applied"; mode: null; window: ReservationWindow; error: null }
  | { status: "truncated" | "error"; mode: null; window: ReservationWindow; error: { message: string } };

const EMPTY: ReservationWindow = {
  events: [], exports: [], sourceStats: [], counts: { keys: 0, observationsScanned: 0, baseline: 0, changes: 0, exports: 0 },
};

const RESERVATION_EVENT_COLUMNS = "id,source_system,reservation_key,external_reservation_id,channel_reference,status,booked_at,source_updated_at,cancelled_at,arrival_date,departure_date,rooms_count,room_type_id,room_revenue,revenue_basis,currency,channel,segment,observed_at,created_at";

/** Plafond de la voie de repli : au-delà, refus explicite (la voie normale n'en a pas besoin). */
export const FALLBACK_MAX_OBSERVATIONS = 300_000;

const ms = (v: string | null | undefined) => {
  if (!v) return null;
  const t = Date.parse(v);
  return Number.isFinite(t) ? t : null;
};

function isMissing(error: { code?: string; message?: string } | null, kind: "function" | "relation"): boolean {
  if (!error) return false;
  if (kind === "function") return error.code === "PGRST202" || error.code === "42883" || /could not find the function|function .* does not exist/i.test(error.message ?? "");
  return error.code === "42P01" || error.code === "PGRST205" || /relation .* does not exist|schema cache/i.test(error.message ?? "");
}

const CONTENT_FIELDS = [
  "external_reservation_id", "channel_reference", "status", "booked_at", "source_updated_at", "cancelled_at",
  "arrival_date", "departure_date", "rooms_count", "room_type_id", "room_revenue", "revenue_basis", "currency", "channel", "segment",
] as const;

function normalizedContent(e: ReservationEventRow): string {
  return JSON.stringify(CONTENT_FIELDS.map((f) => {
    const v = (e as any)[f];
    if (v === undefined || v === null || v === "") return null;
    if (f === "booked_at" || f === "source_updated_at" || f === "cancelled_at") return ms(v);
    if (f === "rooms_count" || f === "room_revenue") return Number(v);
    return String(v);
  }));
}

/**
 * Même compactage que la fonction SQL, en TypeScript (voie de repli et preuve d'équivalence).
 * `events` : toutes les observations disponibles, jusqu'à n'importe quelle date.
 */
export function compactReservationHistory(
  events: ReservationEventRow[],
  options: { startDate: string; endDate: string; asOf: string; sinceIso: string | null },
): ReservationWindow {
  const asOfMs = ms(options.asOf);
  if (asOfMs === null) throw new Error("asOf must be an ISO timestamp");
  const sinceMs = options.sinceIso ? ms(options.sinceIso) : null;
  const known = events.filter((e) => (ms(e.observed_at) ?? Infinity) <= asOfMs);
  const keyOf = (e: ReservationEventRow) => `${e.source_system}|${e.reservation_key}`;
  const touching = new Set(known.filter((e) => e.arrival_date <= options.endDate && e.departure_date > options.startDate).map(keyOf));
  const byKey = new Map<string, ReservationEventRow[]>();
  for (const e of known) {
    const k = keyOf(e);
    if (!touching.has(k)) continue;
    const list = byKey.get(k);
    if (list) list.push(e); else byKey.set(k, [e]);
  }
  const baseline: ReservationEventRow[] = [], changes: ReservationEventRow[] = [];
  const stats = new Map<string, { exports: Set<number>; last: number }>();
  let scanned = 0;
  for (const list of byKey.values()) {
    list.sort((a, b) => (ms(a.observed_at) as number) - (ms(b.observed_at) as number));
    scanned += list.length;
    let previous: string | null = null, lastBefore: ReservationEventRow | null = null;
    for (const e of list) {
      const t = ms(e.observed_at) as number;
      const s = stats.get(e.source_system) ?? { exports: new Set<number>(), last: -Infinity };
      s.exports.add(t); s.last = Math.max(s.last, t); stats.set(e.source_system, s);
      const content = normalizedContent(e);
      if (sinceMs !== null && t < sinceMs) lastBefore = e;
      else if (content !== previous) changes.push(e);
      previous = content;
    }
    if (lastBefore) baseline.push(lastBefore);
  }
  const exportsMap = new Map<string, ExportCoverage>();
  for (const e of known) {
    const t = ms(e.observed_at) as number;
    if (sinceMs !== null && t < sinceMs) continue;
    const k = `${e.source_system}|${t}`;
    const x = exportsMap.get(k);
    if (!x) exportsMap.set(k, { sourceSystem: e.source_system, observedAt: new Date(t).toISOString(), coverageStart: e.arrival_date, coverageEnd: e.departure_date, rows: 1 });
    else {
      if (e.arrival_date < x.coverageStart) x.coverageStart = e.arrival_date;
      if (e.departure_date > x.coverageEnd) x.coverageEnd = e.departure_date;
      x.rows++;
    }
  }
  const exports = [...exportsMap.values()].sort((a, b) => a.sourceSystem.localeCompare(b.sourceSystem) || a.observedAt.localeCompare(b.observedAt));
  return {
    events: [...baseline, ...changes],
    exports,
    sourceStats: [...stats.entries()].map(([sourceSystem, s]) => ({ sourceSystem, exports: s.exports.size, lastObservedAt: new Date(s.last).toISOString() }))
      .sort((a, b) => a.sourceSystem.localeCompare(b.sourceSystem)),
    counts: { keys: byKey.size, observationsScanned: scanned, baseline: baseline.length, changes: changes.length, exports: exports.length },
  };
}

/** Valide la réponse de la fonction SQL ; toute incohérence d'effectifs est une erreur, jamais un résultat partiel. */
export function parseReservationWindowPayload(payload: any): { ok: true; window: ReservationWindow } | { ok: false; error: string } {
  if (!payload || typeof payload !== "object") return { ok: false, error: "réponse vide" };
  const { baseline, changes, exports, source_stats: sourceStats, counts } = payload;
  if (!Array.isArray(baseline) || !Array.isArray(changes) || !Array.isArray(exports) || !Array.isArray(sourceStats) || !counts) {
    return { ok: false, error: "réponse incomplète" };
  }
  if (Number(counts.baseline) !== baseline.length || Number(counts.changes) !== changes.length || Number(counts.exports) !== exports.length) {
    return { ok: false, error: `effectifs incohérents (attendu ${counts.baseline}+${counts.changes} observations et ${counts.exports} exports, reçu ${baseline.length}+${changes.length} et ${exports.length})` };
  }
  return {
    ok: true,
    window: {
      events: [...baseline, ...changes] as ReservationEventRow[],
      exports: exports.map((x: any) => ({
        sourceSystem: x.source_system, observedAt: x.observed_at, coverageStart: x.coverage_start, coverageEnd: x.coverage_end, rows: Number(x.rows),
      })),
      sourceStats: sourceStats.map((s: any) => ({ sourceSystem: s.source_system, exports: Number(s.exports), lastObservedAt: s.last_observed_at })),
      counts: {
        keys: Number(counts.keys), observationsScanned: Number(counts.observations_scanned),
        baseline: baseline.length, changes: changes.length, exports: exports.length,
      },
    },
  };
}

/**
 * Charge la fenêtre de réservations d'une période. `sinceIso` null : tout l'historique
 * (compacté, donc peu coûteux) ; sinon état à `sinceIso` puis changements.
 */
export async function loadReservationWindow(
  supabase: any,
  hotelId: string,
  range: { startDate: string; endDate: string; asOf: string; sinceIso: string | null },
): Promise<ReservationWindowLoad> {
  const rpc = await supabase.rpc("reservation_events_engine_window", {
    p_hotel_id: hotelId, p_start: range.startDate, p_end: range.endDate, p_as_of: range.asOf, p_since: range.sinceIso,
  });
  if (!rpc.error) {
    const parsed = parseReservationWindowPayload(rpc.data);
    if (!parsed.ok) return { status: "error", mode: null, window: EMPTY, error: { message: `Fenêtre de réservations invalide : ${parsed.error}` } };
    return { status: "ok", mode: "db_window", window: parsed.window, error: null };
  }
  if (isMissing(rpc.error, "relation")) return { status: "table_absent_migration_not_applied", mode: null, window: EMPTY, error: null };
  if (!isMissing(rpc.error, "function")) return { status: "error", mode: null, window: EMPTY, error: rpc.error };

  // Repli : migration 20261212090000 non appliquée.
  const paged = await readAllPages<ReservationEventRow>(() => supabase.from("hotel_reservation_events")
    .select(RESERVATION_EVENT_COLUMNS)
    .eq("hotel_id", hotelId).lte("arrival_date", range.endDate).gt("departure_date", range.startDate).lte("observed_at", range.asOf)
    .order("observed_at", { ascending: false }).order("id", { ascending: true }), { maxRows: FALLBACK_MAX_OBSERVATIONS });
  if (paged.status === "error") {
    if (isMissing(paged.error, "relation")) return { status: "table_absent_migration_not_applied", mode: null, window: EMPTY, error: null };
    return { status: "error", mode: null, window: EMPTY, error: paged.error! };
  }
  if (paged.status === "truncated") {
    return { status: "truncated", mode: null, window: EMPTY, error: { message: truncatedReadMessage("Observations de réservation (lecture de repli, migration 20261212090000 non appliquée)", paged.maxRows) } };
  }
  return { status: "ok", mode: "paged_fallback_migration_not_applied", window: compactReservationHistory(paged.rows, range), error: null };
}
