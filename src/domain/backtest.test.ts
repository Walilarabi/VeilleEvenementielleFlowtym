import { test } from "node:test";
import assert from "node:assert/strict";
import { buildSyntheticDataset, runBacktest, type BacktestPlan } from "./backtest";
import { ENGINE_VERSION, parsePricingConfig } from "../../supabase/functions/revenue-api/_shared/pricingEngine";

// Jeu SYNTHÉTIQUE uniquement : vérifie la mécanique du harnais, pas la performance réelle du moteur.
const parsed = parsePricingConfig({
  base_rate_plan_code: "BAR",
  weights: { occupancy: 35, pickup: 25, event: 15, compset: 10, market_demand: 15 },
  thresholds: { normal: 40, high: 65, exceptional: 85 },
  rate_adjustments_pct: { low: -5, normal: 0, high: 6, exceptional: 12 },
  max_observation_age_hours: 48, max_inventory_age_hours: 48, max_pickup_snapshot_age_hours: 36,
  pickup_window_weights: { "24h": 1, "3d": 2, "7d": 2 },
  pickup_scale_pct_of_capacity: { "24h": 5, "3d": 10, "7d": 20 },
  minimum_sources: 2, minimum_weight_coverage_pct: 50,
  compset_los: 1, compset_pos: 1, minimum_compset_hotels: 3, compset_gap_scale_pct: 20,
  compset_room_type: "standard", compset_rate_plan: "bar", compset_channel: "brand",
  market_demand_source_channel: "brand", market_demand_los: 1, market_demand_guests: 2,
  occupancy_pace_curve: [
    { lead_days: 3, expected_occupancy_pct: 55 }, { lead_days: 7, expected_occupancy_pct: 45 },
    { lead_days: 14, expected_occupancy_pct: 33 }, { lead_days: 30, expected_occupancy_pct: 18 },
  ],
}, { floor: 60, ceiling: 400, maxChangePct: 15 });
if (!parsed.ok) throw new Error(parsed.error);
const config = parsed.config;
const plan: BacktestPlan = {
  asOfs: ["2027-04-01T09:00:00Z", "2027-04-08T09:00:00Z", "2027-04-15T09:00:00Z", "2027-04-22T09:00:00Z"],
  horizonDays: 21, highOccupancyPct: 85, lowOccupancyPct: 55,
};

test("synthetic dataset is labelled as such and is deterministic", () => {
  const a = buildSyntheticDataset({ seed: 7 });
  const b = buildSyntheticDataset({ seed: 7 });
  assert.equal(a.kind, "synthetic");
  assert.match(a.label, /SYNTHÉTIQUE/);
  assert.ok(a.reservationSnapshots.every((r) => r.source_status === "simulation"));
  assert.deepEqual(a.actuals, b.actuals);
});

test("backtest never lets the engine see the future: truncating data after asOf changes nothing", () => {
  const full = buildSyntheticDataset();
  const asOf = plan.asOfs[1];
  const cut = (t: string) => t <= asOf;
  const truncated = {
    ...full,
    rateObservations: full.rateObservations.filter((r) => cut(r.snapshot_at)),
    reservationSnapshots: full.reservationSnapshots.filter((r) => cut(r.snapshot_at)),
    competitorRates: full.competitorRates.filter((r) => cut(r.observed_at)),
    marketObservations: full.marketObservations.filter((r) => cut(r.observed_at)),
  };
  const single = { ...plan, asOfs: [asOf] };
  const a = runBacktest(full, config, single, ENGINE_VERSION).detail;
  const b = runBacktest(truncated, config, single, ENGINE_VERSION).detail;
  assert.deepEqual(a, b);
});

test("backtest report counts directional hits and states what it does not measure", () => {
  const report = runBacktest(buildSyntheticDataset(), config, plan, ENGINE_VERSION);
  assert.equal(report.cells, 4 * 21 * 2);
  assert.equal(report.dataset.kind, "synthetic");
  assert.ok(report.raise.count + report.cut.count > 0, "the engine must take positions on synthetic data");
  assert.ok(report.raise.hits <= report.raise.count && report.cut.hits <= report.cut.count);
  assert.ok(report.notMeasured.some((s) => s.includes("Gain de revenu")));
});
