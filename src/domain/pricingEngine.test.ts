import { test } from "node:test";
import assert from "node:assert/strict";
import {
  generateRoomTypeRecommendations, parsePricingConfig, reservationTotalsBySnapshot,
  type CellRecommendation, type EngineInput, type PricingConfig,
} from "../../supabase/functions/revenue-api/_shared/pricingEngine";

// Jeu de test synthétique : aucune donnée hôtelière réelle.
const ASOF = "2026-03-10T08:00:00Z";
const baseCfg = {
  base_rate_plan_code: "BAR",
  weights: { occupancy: 40, pickup: 30, event: 10, compset: 10, market_demand: 10 },
  thresholds: { normal: 40, high: 65, exceptional: 85 },
  rate_adjustments_pct: { low: -5, normal: 0, high: 5, exceptional: 10 },
  max_observation_age_hours: 48, max_inventory_age_hours: 48, max_pickup_snapshot_age_hours: 36,
  pickup_window_weights: { "24h": 1, "3d": 1, "7d": 1 },
  pickup_scale_pct_of_capacity: { "24h": 10, "3d": 20, "7d": 30 },
  minimum_sources: 2, minimum_weight_coverage_pct: 50,
  compset_los: 1, compset_pos: 1, minimum_compset_hotels: 3, compset_gap_scale_pct: 20,
  compset_room_type: "standard", compset_rate_plan: "bar", compset_channel: "brand",
  market_demand_source_channel: "brand", market_demand_los: 1, market_demand_guests: 2,
};
const bounds = { floor: 60, ceiling: 600, maxChangePct: 15 };
function cfg(overrides: Record<string, unknown> = {}): PricingConfig {
  const r = parsePricingConfig({ ...baseCfg, ...overrides }, bounds);
  if (!r.ok) throw new Error(r.error);
  return r.config;
}

const STD = { id: "rt-std", code: "STD", name: "Standard", rooms_count: 30 };
const SUI = { id: "rt-sui", code: "SUI", name: "Suite", rooms_count: 5 };

function input(overrides: Partial<EngineInput> = {}): EngineInput {
  return {
    asOf: ASOF,
    dates: ["2026-03-12"],
    currency: "EUR",
    hotelRoomCount: 35,
    roomTypes: [STD, SUI],
    ratePlan: { id: "rp-bar", code: "BAR", name: "Best Available Rate" },
    rateObservations: [
      { room_type_id: STD.id, stay_date: "2026-03-12", snapshot_at: "2026-03-10T06:00:00Z", rate_amount: 100, availability_status: "available", source_status: "imported" },
      { room_type_id: SUI.id, stay_date: "2026-03-12", snapshot_at: "2026-03-10T06:00:00Z", rate_amount: 300, availability_status: "available", source_status: "imported" },
    ],
    inventorySnapshots: [],
    reservationSnapshots: [],
    competitorRates: ["c1", "c2", "c3"].map((id, i) => ({
      stay_date: "2026-03-12", competitor_id: id, rate_amount: 100 + i * 5, observed_at: "2026-03-10T05:00:00Z", source_status: "imported",
    })),
    marketObservations: [],
    eventImpacts: [],
    allowedSourceStatuses: ["live", "imported"],
    ...overrides,
  };
}

const rec = (cells: ReturnType<typeof generateRoomTypeRecommendations>, code: string) =>
  cells.find((c) => c.roomType.code === code) as CellRecommendation;

test("configuration errors are refused, not silently defaulted", () => {
  assert.equal(parsePricingConfig(null, bounds).ok, false);
  assert.equal(parsePricingConfig({ ...baseCfg, base_rate_plan_code: "" }, bounds).ok, false);
  assert.equal(parsePricingConfig(baseCfg, { ...bounds, floor: null }).ok, false);
  assert.equal(parsePricingConfig({ ...baseCfg, pickup_scale_pct_of_capacity: undefined, pickup_scale_rooms: undefined }, bounds).ok, false);
  assert.equal(parsePricingConfig({ ...baseCfg, occupancy_pace_curve: [{ lead_days: 3, expected_occupancy_pct: 140 }] }, bounds).ok, false);
  assert.equal(parsePricingConfig({ ...baseCfg, occupancy_pace_curve: [{ lead_days: 3, expected_occupancy_pct: 40 }, { lead_days: 3, expected_occupancy_pct: 30 }] }, bounds).ok, false);
});

test("same input gives the same output (deterministic, no clock read)", () => {
  const a = generateRoomTypeRecommendations(input(), cfg());
  const b = generateRoomTypeRecommendations(input(), cfg());
  assert.deepEqual(a, b);
});

test("compset is compared with the reference room type, so a suite is not pushed down by standard-room competitor rates", () => {
  const cells = generateRoomTypeRecommendations(input(), cfg());
  const std = rec(cells, "STD"), sui = rec(cells, "SUI");
  // Médiane 105 vs tarif de référence (plus bas tarif = Standard 100) : +5 %, signal 62,5 pour les deux.
  assert.equal(std.signals.compset.value, 62.5);
  assert.equal(sui.signals.compset.value, 62.5);
  assert.equal(sui.signals.compset.detail.referenceRoomTypeCode, "STD");
});

test("a configured reference room type is honoured", () => {
  const cells = generateRoomTypeRecommendations(input(), cfg({ compset_reference_room_type_code: "SUI" }));
  assert.equal(rec(cells, "STD").signals.compset.detail.referenceRate, 300);
});

test("observations after asOf are never used (no look-ahead)", () => {
  const future = { room_type_id: STD.id, stay_date: "2026-03-12", snapshot_at: "2026-03-11T06:00:00Z", rate_amount: 999, availability_status: "available", source_status: "imported" };
  const cells = generateRoomTypeRecommendations(input({ rateObservations: [...input().rateObservations, future] }), cfg());
  assert.equal(rec(cells, "STD").currentBar, 100);
});

test("simulation rows are excluded in production mode", () => {
  const sim = input().rateObservations.map((r) => ({ ...r, source_status: "simulation" }));
  const cells = generateRoomTypeRecommendations(input({ rateObservations: sim }), cfg());
  assert.ok(cells.every((c) => c.status === "skipped" && c.reason === "base_rate_observation_missing_or_unavailable"));
});

test("segment rows are summed into a total instead of being read as the whole OTB", () => {
  const rows = [
    { room_type_id: STD.id, stay_date: "2026-03-12", snapshot_at: "2026-03-10T06:00:00Z", source_status: "imported", segment: "LEISURE", channel: null, rooms_otb: 10, booked_revenue: 1000 },
    { room_type_id: STD.id, stay_date: "2026-03-12", snapshot_at: "2026-03-10T06:00:00Z", source_status: "imported", segment: "CORPORATE", channel: null, rooms_otb: 12, booked_revenue: 1440 },
  ];
  const totals = reservationTotalsBySnapshot(rows);
  assert.equal(totals.snapshots[0].roomsOtb, 22);
  assert.equal(totals.snapshots[0].bookedAdr, 2440 / 22);
  const crossed = reservationTotalsBySnapshot([...rows, { ...rows[0], segment: null, channel: "OTA" }]);
  assert.equal(crossed.snapshots.length, 0);
  assert.equal(crossed.ambiguousSnapshots, 1);
  const cells = generateRoomTypeRecommendations(input({ reservationSnapshots: rows }), cfg());
  assert.equal(rec(cells, "STD").occupancyPct, 73.33);
});

test("raw occupancy is not interpreted far from the stay date without a pace curve", () => {
  const far = "2026-05-10";
  const base = input();
  const cells = generateRoomTypeRecommendations(input({
    dates: [far],
    rateObservations: base.rateObservations.map((r) => ({ ...r, stay_date: far })),
    reservationSnapshots: [{ room_type_id: STD.id, stay_date: far, snapshot_at: "2026-03-10T06:00:00Z", source_status: "imported", rooms_otb: 6 }],
    competitorRates: [],
  }), cfg());
  const std = rec(cells, "STD");
  assert.equal(std.signals.occupancy.value, null);
  assert.equal(std.signals.occupancy.missingReason, "occupancy_not_lead_time_adjusted");
  assert.equal(std.decision.sufficient, false, "20 % at J-61 must not trigger a price cut");
  assert.equal(std.decision.suggestedBar, 100);
  assert.match(std.explanation, /^MAINTENIR/);
});

test("with a pace curve, occupancy is judged against what is expected at that lead time", () => {
  const far = "2026-05-10";
  const base = input();
  const cells = generateRoomTypeRecommendations(input({
    dates: [far],
    rateObservations: base.rateObservations.map((r) => ({ ...r, stay_date: far })),
    reservationSnapshots: [{ room_type_id: STD.id, stay_date: far, snapshot_at: "2026-03-10T06:00:00Z", source_status: "imported", rooms_otb: 12 }],
    competitorRates: base.competitorRates.map((r) => ({ ...r, stay_date: far })),
  }), cfg({ occupancy_pace_curve: [{ lead_days: 30, expected_occupancy_pct: 40 }, { lead_days: 90, expected_occupancy_pct: 10 }] }));
  const std = rec(cells, "STD");
  // Attendu à J-61 : 40 + 31/60 × (10 − 40) = 24,5 %. Réel 40 % : +15,5 pts sur une échelle de 20 → 88,75.
  assert.equal(std.signals.occupancy.detail.expectedOccupancyPct, 24.5);
  assert.equal(std.signals.occupancy.value, 88.75);
  assert.equal(std.signals.occupancy.detail.mode, "pace");
});

test("pickup J-1/J-3/J-7 is derived from timestamped OTB snapshots and normalised by room-type capacity", () => {
  const snap = (at: string, rooms: number, rt = STD.id) => ({ room_type_id: rt, stay_date: "2026-03-12", snapshot_at: at, source_status: "imported", rooms_otb: rooms });
  const rows = [
    snap("2026-03-03T07:00:00Z", 10), snap("2026-03-07T07:00:00Z", 11), snap("2026-03-09T07:00:00Z", 12), snap("2026-03-10T07:00:00Z", 13),
    snap("2026-03-03T07:00:00Z", 1, SUI.id), snap("2026-03-07T07:00:00Z", 2, SUI.id), snap("2026-03-09T07:00:00Z", 2, SUI.id), snap("2026-03-10T07:00:00Z", 4, SUI.id),
  ];
  const cells = generateRoomTypeRecommendations(input({ reservationSnapshots: rows }), cfg());
  const std = rec(cells, "STD"), sui = rec(cells, "SUI");
  assert.deepEqual(std.pickups, { "24h": 1, "3d": 2, "7d": 3 });
  assert.deepEqual(sui.pickups, { "24h": 2, "3d": 2, "7d": 3 });
  // +2 suites sur 5 (40 % du parc) pèse plus que +1 standard sur 30 (3 %).
  assert.ok(sui.signals.pickup.value! > std.signals.pickup.value!);
  assert.equal(std.signals.pickup.detail.scaleMode, "pct_of_room_type_capacity");
});

test("a PMS / reservation divergence blocks any price change", () => {
  const cells = generateRoomTypeRecommendations(input({
    reservationSnapshots: [{ room_type_id: STD.id, stay_date: "2026-03-12", snapshot_at: "2026-03-10T06:00:00Z", source_status: "imported", rooms_otb: 25 }],
    inventorySnapshots: [{ room_type_id: STD.id, stay_date: "2026-03-12", snapshot_at: "2026-03-10T06:00:00Z", rooms_available: 15, source_status: "imported" }],
  }), cfg());
  const std = rec(cells, "STD");
  assert.equal(std.decision.dataQualityStatus, "conflicted");
  assert.equal(std.decision.suggestedBar, 100);
});

test("a decision taken after the last rate observation suppresses a new proposal until the PMS reflects it", () => {
  const cells = generateRoomTypeRecommendations(input({
    decisions: [{ room_type_id: STD.id, stay_date: "2026-03-12", decision_at: "2026-03-10T07:00:00Z", recommendation_status: "accepted" }],
  }), cfg());
  const std = cells.find((c) => c.roomType.code === "STD")!;
  assert.equal(std.status, "skipped");
  assert.equal((std as { reason: string }).reason, "decision_awaiting_rate_update");
  assert.equal(rec(cells, "SUI").status, "recommendation");
});

test("a strong, covered signal raises the price within guardrails and the explanation shows why", () => {
  const snap = (at: string, rooms: number) => ({ room_type_id: STD.id, stay_date: "2026-03-12", snapshot_at: at, source_status: "imported", rooms_otb: rooms });
  const cells = generateRoomTypeRecommendations(input({
    reservationSnapshots: [snap("2026-03-03T07:00:00Z", 16), snap("2026-03-07T07:00:00Z", 20), snap("2026-03-09T07:00:00Z", 24), snap("2026-03-10T07:00:00Z", 28)],
    eventImpacts: [{ final_rm_score: 90, start_date: "2026-03-11", end_date: "2026-03-13" }, { final_rm_score: 60, start_date: "2026-03-12", end_date: "2026-03-12" }],
  }), cfg());
  const std = rec(cells, "STD");
  assert.equal(std.decision.sufficient, true);
  assert.ok(std.decision.suggestedBar > 100 && std.decision.suggestedBar <= 115);
  const contributions = Object.values(std.signals).reduce((s, sig) => s + (sig.contributionPoints ?? 0), 0);
  assert.ok(Math.abs(contributions - std.decision.rawScore!) < 0.05, "contributions add up to the raw score");
  // v3.5 : le score effectif est ramené vers 50 au prorata de la couverture (90 % ici).
  assert.ok(Math.abs(std.decision.score! - (50 + (std.decision.rawScore! - 50) * 0.9)) < 0.02);
  assert.equal(std.signals.event.detail.concurrentEvents, 2);
  assert.match(std.explanation, /hausse proposée/);
  assert.match(std.explanation, /Validation humaine obligatoire/);
  assert.ok(std.reasons.some((r) => r.startsWith("Occupation 93.3 % à J-2")));
});

test("with a pace curve, pickup is judged against the pickup the curve already expects", () => {
  const snap = (at: string, rooms: number) => ({ room_type_id: STD.id, stay_date: "2026-03-12", snapshot_at: at, source_status: "imported", rooms_otb: rooms });
  // Courbe : 70 % à J-2, 40 % à J-9 → pickup attendu sur 7 jours = 30 % du parc = 9 chambres.
  const curve = { occupancy_pace_curve: [{ lead_days: 2, expected_occupancy_pct: 70 }, { lead_days: 9, expected_occupancy_pct: 40 }] };
  const rows = [snap("2026-03-03T07:00:00Z", 12), snap("2026-03-07T07:00:00Z", 16), snap("2026-03-09T07:00:00Z", 19), snap("2026-03-10T07:00:00Z", 21)];
  const cells = generateRoomTypeRecommendations(input({ reservationSnapshots: rows }), cfg(curve));
  const std = rec(cells, "STD");
  assert.equal(std.pickups["7d"], 9);
  assert.equal(std.signals.pickup.detail.neutral, "pace_curve");
  assert.equal((std.signals.pickup.detail.pickupScores as Record<string, number>)["7d"], 50, "pickup exactly on curve is neutral");
  const legacy = rec(generateRoomTypeRecommendations(input({ reservationSnapshots: rows }), cfg()), "STD");
  assert.equal((legacy.signals.pickup.detail.pickupScores as Record<string, number>)["7d"], 100, "without a curve, the same pickup saturates upward");
});

test("pace curve is interpolated and never extrapolated beyond its last point", async () => {
  const { expectedOccupancy } = await import("../../supabase/functions/revenue-api/_shared/pricingEngine");
  const curve = [{ leadDays: 0, expectedOccupancyPct: 90 }, { leadDays: 10, expectedOccupancyPct: 50 }];
  assert.equal(expectedOccupancy(curve, 5), 70);
  assert.equal(expectedOccupancy(curve, 11), null);
});
