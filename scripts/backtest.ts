/**
 * Backtest du moteur de recommandation.
 *
 *   npx tsx scripts/backtest.ts --synthetic
 *   npx tsx scripts/backtest.ts --dir ./backtest-data/mon-hotel --config ./backtest-data/mon-hotel/config.json
 *
 * Le dossier d'un export réel ne doit JAMAIS être commité (dépôt public) : `backtest-data/` est ignoré par git.
 * Format attendu (CSV séparé par des virgules, sans guillemets, en-tête obligatoire) :
 *   room_types.csv  code,name,rooms_count
 *   rates.csv       room_type_code,stay_date,snapshot_at,rate              (tarif BAR observé)
 *   otb.csv         room_type_code,stay_date,snapshot_at,rooms_otb,revenue_otb  (photos du carnet)
 *   actuals.csv     room_type_code,stay_date,rooms_sold,room_revenue       (réalisé)
 *   competitors.csv stay_date,competitor_id,observed_at,rate              (facultatif)
 *   events.csv      start_date,end_date,score                              (facultatif, événements validés)
 * config.json : { "pricing_v1": {...}, "bounds": {"floor":..,"ceiling":..,"maxChangePct":..},
 *                 "plan": {"asOfs":[...],"horizonDays":..,"highOccupancyPct":..,"lowOccupancyPct":..} }
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { buildSyntheticDataset, runBacktest, type BacktestDataset, type BacktestPlan } from "../src/domain/backtest.ts";
import { ENGINE_VERSION, parsePricingConfig } from "../supabase/functions/revenue-api/_shared/pricingEngine.ts";

function csv(path: string): Record<string, string>[] {
  if (!existsSync(path)) return [];
  const [header, ...lines] = readFileSync(path, "utf8").trim().split(/\r?\n/);
  const cols = header.split(",").map((c) => c.trim());
  return lines.filter(Boolean).map((line) => {
    const values = line.split(",");
    return Object.fromEntries(cols.map((c, i) => [c, (values[i] ?? "").trim()]));
  });
}

function loadExport(dir: string): BacktestDataset {
  const roomTypes = csv(join(dir, "room_types.csv")).map((r) => ({ id: `rt-${r.code}`, code: r.code, name: r.name, rooms_count: Number(r.rooms_count) }));
  if (!roomTypes.length) throw new Error("room_types.csv manquant ou vide");
  const id = (code: string) => `rt-${code}`;
  const status = "imported";
  return {
    kind: "real_export",
    label: `Export ${dir}`,
    currency: "EUR",
    hotelRoomCount: roomTypes.reduce((s, r) => s + r.rooms_count, 0),
    roomTypes,
    ratePlan: { id: "bar", code: "BAR", name: "BAR" },
    sourceStatus: status,
    rateObservations: csv(join(dir, "rates.csv")).map((r) => ({ room_type_id: id(r.room_type_code), stay_date: r.stay_date, snapshot_at: r.snapshot_at, rate_amount: Number(r.rate), availability_status: "available", source_status: status })),
    inventorySnapshots: [],
    reservationSnapshots: csv(join(dir, "otb.csv")).map((r) => ({ room_type_id: id(r.room_type_code), stay_date: r.stay_date, snapshot_at: r.snapshot_at, source_status: status, rooms_otb: Number(r.rooms_otb), booked_revenue: r.revenue_otb === "" ? null : Number(r.revenue_otb) })),
    competitorRates: csv(join(dir, "competitors.csv")).map((r) => ({ stay_date: r.stay_date, competitor_id: r.competitor_id, observed_at: r.observed_at, rate_amount: Number(r.rate), source_status: status })),
    marketObservations: [],
    eventImpacts: csv(join(dir, "events.csv")).map((r) => ({ start_date: r.start_date, end_date: r.end_date, final_rm_score: Number(r.score) })),
    actuals: csv(join(dir, "actuals.csv")).map((r) => ({ room_type_id: id(r.room_type_code), stay_date: r.stay_date, rooms_sold: Number(r.rooms_sold), room_revenue: r.room_revenue === "" ? null : Number(r.room_revenue) })),
  };
}

const SYNTHETIC_CONFIG = {
  pricing_v1: {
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
  },
  bounds: { floor: 60, ceiling: 400, maxChangePct: 15 },
  plan: {
    asOfs: ["2027-04-01T09:00:00Z", "2027-04-08T09:00:00Z", "2027-04-15T09:00:00Z", "2027-04-22T09:00:00Z", "2027-04-29T09:00:00Z", "2027-05-06T09:00:00Z"],
    horizonDays: 21, highOccupancyPct: 85, lowOccupancyPct: 55,
  } satisfies BacktestPlan,
};

const args = process.argv.slice(2);
const dirIndex = args.indexOf("--dir");
const cfgIndex = args.indexOf("--config");
const dataset = dirIndex >= 0 ? loadExport(args[dirIndex + 1]) : buildSyntheticDataset();
const settings = cfgIndex >= 0 ? JSON.parse(readFileSync(args[cfgIndex + 1], "utf8")) : SYNTHETIC_CONFIG;
if (dirIndex >= 0 && cfgIndex < 0) throw new Error("--config est obligatoire avec --dir : la configuration de l'hôtel n'est jamais devinée");
const parsed = parsePricingConfig(settings.pricing_v1, settings.bounds);
if (!parsed.ok) throw new Error(parsed.error);
const report = runBacktest(dataset, parsed.config, settings.plan, ENGINE_VERSION);
const { detail, ...summary } = report;
console.log(JSON.stringify(summary, null, 2));
if (args.includes("--detail")) console.log(JSON.stringify(detail, null, 2));
