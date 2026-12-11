// Tests sur DONNÉES SYNTHÉTIQUES (générateur syntheticReservationHistory.ts) : aucune donnée réelle.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildReservationSourceReport,
  deriveReservationSnapshots,
  summarizeReservationPerformance,
  type ReservationEventRow,
} from "../../supabase/functions/revenue-api/_shared/importedData.ts";
import {
  compactReservationHistory,
  loadReservationWindow,
  parseReservationWindowPayload,
} from "../../supabase/functions/revenue-api/_shared/reservationWindow.ts";
import { generateSyntheticReservationHistory, SYNTHETIC_ROOM_TYPES } from "./syntheticReservationHistory.ts";

const FIRST_EXPORT = "2027-01-01T06:00:00.000Z";
const AS_OF = "2027-01-30T12:00:00.000Z"; // après le 30e export
const START = "2027-01-25", END = "2027-04-30";

function dates(from: string, to: string): string[] {
  const out: string[] = [];
  for (let t = Date.parse(from + "T00:00:00Z"); t <= Date.parse(to + "T00:00:00Z"); t += 86_400_000) out.push(new Date(t).toISOString().slice(0, 10));
  return out;
}

const history = generateSyntheticReservationHistory({ reservations: 4000, exports: 30, firstExportAt: FIRST_EXPORT, horizonDays: 200, seed: 7 });

test("volume synthétique : bien au-delà des anciens plafonds (1 000 réel, 10 000 annoncé)", () => {
  assert.ok(history.length > 100_000, `seulement ${history.length} observations`);
  const touching = history.filter((e) => e.arrival_date <= END && e.departure_date > START);
  assert.ok(touching.length > 10_000, `${touching.length} observations touchent la période`);
});

for (const sinceIso of [null, "2027-01-21T00:00:00.000Z"]) {
  test(`carnet reconstitué identique sur historique brut et fenêtre compacte (since=${sinceIso ?? "tout"})`, () => {
    const window = compactReservationHistory(history, { startDate: START, endDate: END, asOf: AS_OF, sinceIso });
    const opts = { asOf: AS_OF, referenceSource: "topsys", dates: dates(START, END), roomTypeIds: SYNTHETIC_ROOM_TYPES, hotelCurrency: "EUR", sinceIso };
    const full = deriveReservationSnapshots(history, opts);
    const compact = deriveReservationSnapshots(window.events, { ...opts, exports: window.exports });
    assert.ok(full.rows.length > 1000, `${full.rows.length} lignes de carnet`);
    assert.deepEqual(compact.exportsUsed, full.exportsUsed);
    assert.deepEqual(compact.datesWithUnmappedRoomType, full.datesWithUnmappedRoomType);
    assert.deepEqual(compact.datesWithUnknownRevenue, full.datesWithUnknownRevenue);
    assert.deepEqual(compact.rows, full.rows);
    // Le compactage réduit vraiment le volume transmis.
    assert.ok(window.events.length * 5 < history.length, `${window.events.length} observations compactes pour ${history.length}`);
  });
}

test("rapport de sources et performance identiques (état courant seul, since = asOf)", () => {
  const window = compactReservationHistory(history, { startDate: START, endDate: END, asOf: AS_OF, sinceIso: AS_OF });
  // Référence : rapport sur l'historique brut des réservations qui touchent la période (toutes leurs observations).
  const keys = new Set(history.filter((e) => e.arrival_date <= END && e.departure_date > START).map((e) => `${e.source_system}|${e.reservation_key}`));
  const touchingHistory = history.filter((e) => keys.has(`${e.source_system}|${e.reservation_key}`));
  const reference = buildReservationSourceReport(touchingHistory, AS_OF, null);
  const compact = buildReservationSourceReport(window.events, AS_OF, null, window.sourceStats);
  assert.deepEqual(compact, reference);
  assert.equal(compact.referenceSource, "topsys");
  assert.ok(compact.sources.length >= 2, "topsys et d_edge présents");
  const perfOpts = { asOf: AS_OF, startDate: START, endDate: END, configuredReference: null, hotelRoomCount: 120, hotelCurrency: "EUR" };
  assert.deepEqual(summarizeReservationPerformance(window.events, perfOpts), summarizeReservationPerformance(touchingHistory, perfOpts));
  assert.equal(window.events.length, keys.size, "une observation par réservation quand since = asOf");
});

test("réservation déplacée hors de la période : plus comptée à ses anciennes dates (ancienne lecture : fantôme)", () => {
  const base = { source_system: "topsys", reservation_key: "SYNTH-MOVE", external_reservation_id: "SYNTH-MOVE", status: "confirmed",
    rooms_count: 1, room_type_id: null, room_revenue: 200, revenue_basis: "net_of_tax", currency: "EUR" };
  const filler = { ...base, reservation_key: "SYNTH-FILL", external_reservation_id: "SYNTH-FILL", arrival_date: "2027-02-01", departure_date: "2027-03-01" };
  const events: ReservationEventRow[] = [
    { ...base, arrival_date: "2027-02-10", departure_date: "2027-02-12", observed_at: "2027-01-01T06:00:00Z" },
    { ...filler, observed_at: "2027-01-01T06:00:00Z" },
    { ...base, arrival_date: "2027-06-10", departure_date: "2027-06-12", observed_at: "2027-01-02T06:00:00Z" },
    { ...filler, observed_at: "2027-01-02T06:00:00Z" },
  ];
  const asOf = "2027-01-03T00:00:00Z";
  // Ancienne lecture : seules les observations dont le séjour touche la période étaient lues.
  const oldRead = events.filter((e) => e.arrival_date <= "2027-02-28" && e.departure_date > "2027-02-01");
  const oldPerf = summarizeReservationPerformance(oldRead, { asOf, startDate: "2027-02-01", endDate: "2027-02-28", configuredReference: null, hotelRoomCount: 10, hotelCurrency: "EUR" });
  assert.equal(oldPerf.daily.find((d) => d.stayDate === "2027-02-10")!.roomNightsOtb, 2, "l'ancienne lecture comptait la réservation déplacée");
  const window = compactReservationHistory(events, { startDate: "2027-02-01", endDate: "2027-02-28", asOf, sinceIso: asOf });
  const perf = summarizeReservationPerformance(window.events, { asOf, startDate: "2027-02-01", endDate: "2027-02-28", configuredReference: null, hotelRoomCount: 10, hotelCurrency: "EUR" });
  assert.equal(perf.daily.find((d) => d.stayDate === "2027-02-10")!.roomNightsOtb, 1);
});

test("réponse SQL incohérente : erreur explicite, jamais un résultat partiel", () => {
  assert.equal(parseReservationWindowPayload(null).ok, false);
  const bad = parseReservationWindowPayload({ baseline: [], changes: [{}], exports: [], source_stats: [], counts: { baseline: 0, changes: 2, exports: 0 } });
  assert.equal(bad.ok, false);
  assert.match((bad as { error: string }).error, /incohérents/);
  const good = parseReservationWindowPayload({ baseline: [], changes: [], exports: [{ source_system: "topsys", observed_at: "2027-01-01T06:00:00+00:00", coverage_start: "2027-01-01", coverage_end: "2027-02-01", rows: 3 }], source_stats: [], counts: { keys: 0, observations_scanned: 0, baseline: 0, changes: 0, exports: 1 } });
  assert.equal(good.ok, true);
});

/** Faux client PostgREST : plafonne chaque réponse à `maxRowsServer` lignes, comme Supabase. */
function fakeSupabase(tables: Record<string, any[]>, opts: { rpcError?: any; rpcData?: any; maxRowsServer?: number } = {}) {
  const cap = opts.maxRowsServer ?? 1000;
  return {
    rpc: async () => opts.rpcError ? { data: null, error: opts.rpcError } : { data: opts.rpcData, error: null },
    from(table: string) {
      const filters: Array<(r: any) => boolean> = [];
      let from = 0, to = Infinity;
      const q: any = {
        select: () => q, order: () => q,
        eq: (c: string, v: any) => (filters.push((r) => r[c] === v), q),
        lte: (c: string, v: any) => (filters.push((r) => r[c] <= v), q),
        gt: (c: string, v: any) => (filters.push((r) => r[c] > v), q),
        range: (a: number, b: number) => { from = a; to = b; return q; },
        then: (resolve: any) => {
          const rows = (tables[table] ?? []).filter((r) => filters.every((f) => f(r)));
          resolve({ data: rows.slice(from, Math.min(to + 1, from + cap)), error: null });
        },
      };
      return q;
    },
  };
}

test("voie de repli (fonction SQL absente) : toutes les observations lues malgré le plafond de 1 000 lignes", async () => {
  const rows = history.slice(0, 30_000).map((e, i) => ({ ...e, id: `id-${i}`, hotel_id: "H" }));
  const supabase = fakeSupabase({ hotel_reservation_events: rows }, { rpcError: { code: "PGRST202", message: "Could not find the function" } });
  const load = await loadReservationWindow(supabase, "H", { startDate: START, endDate: END, asOf: AS_OF, sinceIso: null });
  assert.equal(load.status, "ok");
  assert.equal(load.mode, "paged_fallback_migration_not_applied");
  const expected = rows.filter((e) => e.arrival_date <= END && e.departure_date > START && e.observed_at <= AS_OF).length;
  assert.equal(load.window.counts.observationsScanned, expected);
  assert.ok(expected > 1000);
});

test("voie normale : la réponse de la fonction SQL est validée puis utilisée", async () => {
  const supabase = fakeSupabase({}, { rpcData: { baseline: [], changes: [], exports: [], source_stats: [], counts: { keys: 0, observations_scanned: 0, baseline: 0, changes: 1, exports: 0 } } });
  const load = await loadReservationWindow(supabase, "H", { startDate: START, endDate: END, asOf: AS_OF, sinceIso: null });
  assert.equal(load.status, "error");
});
