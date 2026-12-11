import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildWatchDates, compsetGapOf, freshness, hotelPickup7d, summarizeCompsetPressure, summarizeDecisions,
  type CockpitRecommendation,
} from "./cockpit";
import { describeSignals, humanizeEngineText, strategyLabel, qualityLabel } from "./engineLabels";

const today = "2026-12-11";
const rec = (over: Partial<CockpitRecommendation> & { stay_date: string }): CockpitRecommendation => ({
  id: Math.random().toString(36).slice(2),
  room_type_id: "std", current_bar: 100, suggested_bar: 100, delta_amount: 0, delta_pct: 0,
  demand_level: "normal", occupancy_pct: 50, confidence_score: 80, data_quality_status: "valid",
  recommendation_status: "pending", strategy_code: "PRICING_V2_NORMAL", currency: "EUR", evidence: null,
  ...over,
});
const withSignals = (pickup: number | null, net7d: number | null, level: "room_type" | "hotel", median?: number, reference?: number) => ({
  signals: {
    pickup: { value: pickup, weight: 25, contributionPoints: null, missingReason: pickup === null ? "no_fresh_pickup" : null, detail: { level, pickups: { "7d": net7d } } },
    compset: median === undefined ? { value: null, weight: 15, missingReason: "no_reference_room_type_rate", contributionPoints: null }
      : { value: 60, weight: 15, missingReason: null, contributionPoints: 9, detail: { median, referenceRate: reference } },
    event: { value: null, weight: 0, missingReason: "no_validated_event", contributionPoints: null },
  },
});

test("decisions: only future pending rows count; blocked rows are separated; priorities favour urgent large moves", () => {
  const rows = [
    rec({ stay_date: "2026-12-10", delta_amount: 20, delta_pct: 20 }),                       // past: ignored
    rec({ stay_date: "2026-12-12", delta_amount: 5, delta_pct: 5 }),                         // urgent ×3 = 15
    rec({ stay_date: "2027-01-05", delta_amount: 12, delta_pct: 12 }),                       // far ×1 = 12
    rec({ stay_date: "2026-12-13", delta_amount: 0, delta_pct: 0 }),                         // hold: not a priority
    rec({ stay_date: "2026-12-14", data_quality_status: "conflicted", strategy_code: "HOLD_DATA_CONFLICT" }),
    rec({ stay_date: "2026-12-15", recommendation_status: "accepted", delta_amount: 9, delta_pct: 9 }),
  ];
  const s = summarizeDecisions(rows, today);
  assert.equal(s.pending, 4);
  assert.equal(s.actionable, 3);
  assert.equal(s.blocked, 1);
  assert.equal(s.conflicted, 1);
  assert.deepEqual(s.priorities.map((r) => r.stay_date), ["2026-12-12", "2027-01-05"]);
  assert.equal(s.ups, 2);
});

test("compset gap is median vs reference rate measured by the engine, null when either is missing", () => {
  assert.equal(compsetGapOf(rec({ stay_date: today, evidence: withSignals(50, 1, "room_type", 115, 100) })), 15);
  assert.equal(compsetGapOf(rec({ stay_date: today, evidence: withSignals(50, 1, "room_type") })), null);
  assert.equal(compsetGapOf(rec({ stay_date: today, evidence: null })), null);
});

test("hotel pickup: hotel-level value counted once, room-type values summed only when all known", () => {
  assert.equal(hotelPickup7d([
    rec({ stay_date: today, evidence: withSignals(60, 4, "hotel") }),
    rec({ stay_date: today, room_type_id: "sup", evidence: withSignals(60, 4, "hotel") }),
  ]), 4);
  assert.equal(hotelPickup7d([
    rec({ stay_date: today, evidence: withSignals(60, 3, "room_type") }),
    rec({ stay_date: today, room_type_id: "sup", evidence: withSignals(60, 2, "room_type") }),
  ]), 5);
  assert.equal(hotelPickup7d([
    rec({ stay_date: today, evidence: withSignals(60, 3, "room_type") }),
    rec({ stay_date: today, room_type_id: "sup", evidence: withSignals(null, null, "room_type") }),
  ]), null, "an unknown room type makes the hotel total unknown, not partial");
});

test("watch dates: flags follow the documented rules and dates without signal are omitted", () => {
  const dates = buildWatchDates({
    today,
    recommendations: [
      rec({ stay_date: "2026-12-12", demand_level: "exceptionnel", evidence: withSignals(85, 6, "room_type", 130, 100) }),
      rec({ stay_date: "2026-12-13", demand_level: "normal", evidence: withSignals(50, 1, "room_type", 102, 100) }),
      rec({ stay_date: "2026-12-14", demand_level: "faible", evidence: withSignals(10, 0, "room_type", 85, 100) }),
      rec({ stay_date: "2027-02-01", demand_level: "faible" }),                               // beyond horizon
      rec({ stay_date: "2026-12-20", demand_level: "faible", recommendation_status: "expired" }), // not current
    ],
    dailyOtb: [{ stayDate: "2026-12-12", roomNightsOtb: 38, roomRevenueNet: 6000, occupancyPct: 95 }],
    events: [{ id: "e", title: "Salon fictif", startDate: "2026-12-12", endDate: "2026-12-12", score: 80 }],
  });
  assert.deepEqual(dates.map((d) => d.date), ["2026-12-12", "2026-12-14"]);
  assert.deepEqual(dates[0].flags.map((f) => f.kind), ["high_demand", "pickup_above", "compset_higher", "event"]);
  assert.equal(dates[0].occupancyPct, 95);
  assert.deepEqual(dates[1].flags.map((f) => f.kind), ["low_demand", "pickup_below", "compset_lower"]);
  assert.equal(dates[1].occupancyPct, null, "no OTB row: occupancy unknown, never 0");
});

test("compset pressure counts each night once", () => {
  const p = summarizeCompsetPressure([
    rec({ stay_date: "2026-12-12", evidence: withSignals(50, 0, "room_type", 120, 100) }),
    rec({ stay_date: "2026-12-12", room_type_id: "sup", evidence: withSignals(50, 0, "room_type", 120, 100) }),
    rec({ stay_date: "2026-12-13", evidence: withSignals(50, 0, "room_type", 80, 100) }),
  ], today);
  assert.deepEqual(p, { nightsMeasured: 2, nightsHigher: 1, nightsLower: 1, medianGapPct: 0 });
});

test("freshness", () => {
  assert.deepEqual(freshness(null, "2026-12-11T12:00:00Z"), { status: "missing", ageHours: null });
  assert.deepEqual(freshness("2026-12-11T10:00:00Z", "2026-12-11T12:00:00Z"), { status: "fresh", ageHours: 2 });
  assert.equal(freshness("2026-12-08T10:00:00Z", "2026-12-11T12:00:00Z").status, "stale");
});

test("engine labels: codes become hotelier wording, unknown codes stay visible", () => {
  assert.equal(strategyLabel("HOLD_INSUFFICIENT_DATA"), "Maintien : données insuffisantes");
  assert.equal(qualityLabel("conflicted"), "Données contradictoires");
  assert.match(strategyLabel("NEW_ENGINE_CODE"), /NEW_ENGINE_CODE/);
  assert.equal(
    humanizeEngineText("MAINTENIR : couverture 40 %. Manquent : Pickup (no_fresh_pickup)."),
    "Maintien : couverture 40 %. Manquent : Pickup (aucune photo de carnet assez récente pour mesurer le pickup).",
  );
  const s = describeSignals(withSignals(null, null, "room_type", 110, 100));
  assert.deepEqual(s.used.map((u) => u.key), ["compset"]);
  assert.deepEqual(s.missing.map((m) => m.key), ["pickup"], "zero-weight signals are not listed");
});
