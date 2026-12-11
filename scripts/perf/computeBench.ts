/**
 * Banc de mesure des calculs lourds, données SYNTHÉTIQUES générées ici (aucune donnée réelle).
 * Usage : npx tsx scripts/perf/computeBench.ts
 * Mesure : moteur de recommandation (365 nuits × N typologies), reconstruction du carnet à partir
 * des réservations (exports quotidiens), assemblage de la grille du planning tarifaire.
 * Chaque mesure = médiane de 5 exécutions après 1 échauffement, en millisecondes.
 */
import { performance } from "node:perf_hooks";
import { generateRoomTypeRecommendations, parsePricingConfig, type EngineInput } from "../../supabase/functions/revenue-api/_shared/pricingEngine";
import { deriveReservationSnapshots, type ReservationEventRow } from "../../supabase/functions/revenue-api/_shared/importedData";
import { buildRateCells } from "../../src/domain/ratePlanningGrid";

function median(xs: number[]) { const s = [...xs].sort((a, b) => a - b); return s[Math.floor(s.length / 2)]; }
function bench(label: string, fn: () => unknown, runs = 5) {
  fn();
  const times: number[] = [];
  for (let i = 0; i < runs; i++) { const t = performance.now(); fn(); times.push(performance.now() - t); }
  const m = median(times);
  console.log(`${label.padEnd(72)} ${m.toFixed(1).padStart(9)} ms`);
  return m;
}
let seed = 42;
const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
const iso = (base: string, days: number) => new Date(Date.parse(base + "T00:00:00Z") + days * 86400000).toISOString().slice(0, 10);

const ASOF = "2027-01-01T08:00:00Z";
const cfgRes = parsePricingConfig({
  base_rate_plan_code: "BAR",
  weights: { occupancy: 40, pickup: 30, event: 10, compset: 10, market_demand: 10 },
  thresholds: { normal: 40, high: 65, exceptional: 85 },
  rate_adjustments_pct: { low: -5, normal: 0, high: 5, exceptional: 10 },
  max_observation_age_hours: 48, max_inventory_age_hours: 48, max_pickup_snapshot_age_hours: 36,
  pickup_window_weights: { "24h": 1, "3d": 1, "7d": 1 }, pickup_scale_pct_of_capacity: { "24h": 10, "3d": 20, "7d": 30 },
  minimum_sources: 2, minimum_weight_coverage_pct: 50, compset_los: 1, compset_pos: 1, minimum_compset_hotels: 3,
  compset_gap_scale_pct: 20, compset_room_type: "standard", compset_rate_plan: "bar", compset_channel: "brand",
  market_demand_source_channel: "brand", market_demand_los: 1, market_demand_guests: 2,
  occupancy_pace_curve: [{ lead_days: 0, expected_occupancy_pct: 85 }, { lead_days: 30, expected_occupancy_pct: 50 }, { lead_days: 365, expected_occupancy_pct: 0 }],
}, { floor: 50, ceiling: 900, maxChangePct: 15 });
if (!cfgRes.ok) throw new Error(cfgRes.error);

function engineInput(nights: number, roomTypeCount: number, competitors: number): EngineInput {
  const roomTypes = Array.from({ length: roomTypeCount }, (_, i) => ({ id: `rt${i}`, code: `RT${i}`, name: `Typologie ${i}`, rooms_count: 20 }));
  const dates = Array.from({ length: nights }, (_, i) => iso("2027-01-02", i));
  const snapTimes = ["2026-12-25T07:00:00Z", "2026-12-29T07:00:00Z", "2026-12-31T07:00:00Z", "2027-01-01T07:00:00Z"];
  const rateObservations = [], reservationSnapshots = [], competitorRates = [], marketObservations = [];
  for (const d of dates) {
    for (const [i, rt] of roomTypes.entries()) {
      rateObservations.push({ room_type_id: rt.id, stay_date: d, snapshot_at: "2027-01-01T06:00:00Z", rate_amount: 100 + i * 30, availability_status: "available", source_status: "imported" });
      let otb = Math.floor(rnd() * 8);
      for (const at of snapTimes) { otb = Math.min(20, otb + Math.floor(rnd() * 3)); reservationSnapshots.push({ room_type_id: rt.id, stay_date: d, snapshot_at: at, source_status: "imported", rooms_otb: otb }); }
    }
    for (let c = 0; c < competitors; c++) competitorRates.push({ stay_date: d, competitor_id: `c${c}`, rate_amount: 90 + rnd() * 40, observed_at: "2027-01-01T05:00:00Z", source_status: "imported" });
    marketObservations.push({ stay_date: d, observed_at: "2027-01-01T05:00:00Z", demand_index: Math.round(rnd() * 100), source_status: "imported" });
  }
  return { asOf: ASOF, dates, currency: "EUR", hotelRoomCount: 20 * roomTypeCount, roomTypes, ratePlan: { id: "bar", code: "BAR", name: "BAR" },
    rateObservations, inventorySnapshots: [], reservationSnapshots, competitorRates, marketObservations, eventImpacts: [], allowedSourceStatuses: ["imported"] } as EngineInput;
}

console.log("== Moteur de recommandation (pricing engine pur, sans base) ==");
for (const [n, rt, c] of [[90, 4, 10], [365, 4, 10], [365, 8, 15]] as const) {
  const inp = engineInput(n, rt, c);
  bench(`${n} nuits × ${rt} typologies × ${c} concurrents (${n * rt} cellules)`, () => generateRoomTypeRecommendations(inp, cfgRes.config));
}

console.log("== Carnet reconstruit à partir des réservations (exports quotidiens) ==");
for (const [resaCount, exportsCount] of [[2000, 7], [8000, 30]] as const) {
  const exportTimes = Array.from({ length: exportsCount }, (_, i) => new Date(Date.parse("2027-01-01T07:00:00Z") - (exportsCount - 1 - i) * 86400000).toISOString());
  const events: ReservationEventRow[] = [];
  for (let r = 0; r < resaCount; r++) {
    const arrival = iso("2027-01-02", Math.floor(rnd() * 365));
    const los = 1 + Math.floor(rnd() * 4);
    const firstSeen = Math.floor(rnd() * exportsCount);
    for (let e = firstSeen; e < exportsCount; e++) {
      events.push({ source_system: "topsys", reservation_key: `R${r}`, external_reservation_id: `R${r}`, channel_reference: null,
        status: e === exportsCount - 1 && rnd() < 0.1 ? "cancelled" : "confirmed", booked_at: "2026-11-01T10:00:00Z",
        arrival_date: arrival, departure_date: iso(arrival, los), rooms_count: 1, room_type_id: `rt${r % 4}`,
        room_revenue: 120 * los, revenue_basis: "net_of_tax", currency: "EUR", observed_at: exportTimes[e] } as ReservationEventRow);
    }
  }
  const dates = Array.from({ length: 365 }, (_, i) => iso("2027-01-02", i));
  bench(`${resaCount} réservations, ${exportsCount} exports (${events.length} lignes), 365 nuits × 4 typologies`, () =>
    deriveReservationSnapshots(events, { asOf: ASOF, referenceSource: "topsys", dates, roomTypeIds: ["rt0", "rt1", "rt2", "rt3"], hotelCurrency: "EUR" }));
}

console.log("== Assemblage de la grille du planning tarifaire ==");
for (const nights of [60, 365]) {
  const roomTypes = Array.from({ length: 5 }, (_, i) => ({ id: `rt${i}`, code: `RT${i}`, name: `T${i}`, roomsCount: 10, isActive: true }));
  const ratePlans = ["BAR", "NRF", "BB", "FLEX"].map((c) => ({ id: c, code: c, name: c, roomTypeId: null, isActive: true, refundable: c !== "NRF", mealPlan: c === "BB" ? "BB" : null }));
  const dates = Array.from({ length: nights }, (_, i) => iso("2027-01-02", i));
  const observations = roomTypes.flatMap((rt) => ratePlans.flatMap((p) => dates.map((d) => ({ roomTypeId: rt.id, ratePlanId: p.id, stayDate: d, rateAmount: 100, availabilityStatus: "available", snapshotAt: "2027-01-01T06:00:00Z", sourceSystem: "topsys" }))));
  bench(`${nights} nuits × 5 typologies × 4 plans (${nights * 20} cellules)`, () => buildRateCells({ roomTypes, ratePlans, dates, entries: [], observations, recommendations: [] }));
}
