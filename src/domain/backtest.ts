/**
 * FLOWTYM RMS — harnais de backtest du moteur de recommandation.
 *
 * Principe : rejouer `generateRoomTypeRecommendations` à des instants passés
 * (`asOf`) avec TOUTES les observations, le moteur ne lisant que celles
 * antérieures à `asOf`, puis comparer ses propositions à ce qui s'est
 * réellement passé (occupation finale de chaque nuitée × typologie).
 *
 * Ce backtest est en boucle ouverte : les tarifs proposés n'ont pas été
 * appliqués, donc le réalisé ne dépend pas d'eux. Il mesure la PERTINENCE
 * DIRECTIONNELLE (le moteur monte-t-il les prix sur les nuitées qui ont fini
 * pleines, les baisse-t-il sur celles qui ont fini vides ?), la couverture et
 * la stabilité. Il ne mesure PAS le gain de revenu : cela exige une élasticité
 * prix calibrée ou un test A/B, absents à ce jour.
 *
 * Documentation : docs/RECOMMENDATION_ENGINE.md §7.
 */
import {
  generateRoomTypeRecommendations,
  type CompetitorRateRow, type EngineInput, type EventImpactRow, type InventorySnapshotRow,
  type MarketObservationRow, type PricingConfig, type RateObservationRow, type RatePlanRow,
  type ReservationSnapshotRow, type RoomTypeRow,
} from "../../supabase/functions/revenue-api/_shared/pricingEngine.ts";
import { calculateOccupancyPct } from "./revenueMetrics.ts";

export interface ActualRow { room_type_id: string; stay_date: string; rooms_sold: number; room_revenue: number | null }

export interface BacktestDataset {
  /** "synthetic" : généré, jamais présenté comme réel. "real_export" : export PMS/channel manager d'un hôtel. */
  kind: "synthetic" | "real_export";
  label: string;
  currency: string;
  hotelRoomCount: number;
  roomTypes: RoomTypeRow[];
  ratePlan: RatePlanRow;
  sourceStatus: string;
  rateObservations: RateObservationRow[];
  inventorySnapshots: InventorySnapshotRow[];
  reservationSnapshots: ReservationSnapshotRow[];
  competitorRates: CompetitorRateRow[];
  marketObservations: MarketObservationRow[];
  eventImpacts: EventImpactRow[];
  actuals: ActualRow[];
}

export interface BacktestPlan {
  asOfs: string[];
  horizonDays: number;
  /** Une hausse est jugée pertinente si l'occupation finale atteint ce seuil. */
  highOccupancyPct: number;
  /** Une baisse est jugée pertinente si l'occupation finale reste sous ce seuil. */
  lowOccupancyPct: number;
}

export interface BacktestCell {
  asOf: string;
  stayDate: string;
  roomTypeCode: string;
  status: "recommendation" | "skipped";
  action: "raise" | "cut" | "hold" | "skipped";
  sufficient: boolean;
  quality: string | null;
  deltaPct: number;
  finalOccupancyPct: number | null;
}

export interface DirectionalStat { count: number; hits: number; hitRatePct: number | null }

export interface BacktestReport {
  dataset: { kind: BacktestDataset["kind"]; label: string };
  engineVersion: string;
  plan: BacktestPlan;
  cells: number;
  skipped: number;
  holdsForInsufficientData: number;
  conflicts: number;
  coveragePct: number | null;
  raise: DirectionalStat;
  cut: DirectionalStat;
  /** Nuitées finies au-dessus du seuil haut pour lesquelles le moteur a baissé ou maintenu faute de données. */
  missedHighDemand: number;
  /** Hausses proposées sur des nuitées finies sous le seuil bas. */
  raisesOnLowDemand: number;
  meanAbsDeltaPct: number | null;
  /** Changements de sens de la recommandation pour une même cellule entre deux dates de calcul successives. */
  directionFlips: number;
  notMeasured: string[];
  detail: BacktestCell[];
}

const DAY_MS = 86_400_000;

function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

function stat(count: number, hits: number): DirectionalStat {
  return { count, hits, hitRatePct: count ? Math.round(hits / count * 1000) / 10 : null };
}

export function runBacktest(dataset: BacktestDataset, config: PricingConfig, plan: BacktestPlan, engineVersion: string): BacktestReport {
  const actualByCell = new Map(dataset.actuals.map((a) => [`${a.room_type_id}|${a.stay_date}`, a]));
  const capacity = new Map(dataset.roomTypes.map((rt) => [rt.id, rt.rooms_count ?? null]));
  const detail: BacktestCell[] = [];

  for (const asOf of plan.asOfs) {
    const firstDate = addDays(asOf.slice(0, 10), 1);
    const dates = Array.from({ length: plan.horizonDays }, (_, i) => addDays(firstDate, i));
    const input: EngineInput = {
      asOf,
      dates,
      currency: dataset.currency,
      hotelRoomCount: dataset.hotelRoomCount,
      roomTypes: dataset.roomTypes,
      ratePlan: dataset.ratePlan,
      rateObservations: dataset.rateObservations,
      inventorySnapshots: dataset.inventorySnapshots,
      reservationSnapshots: dataset.reservationSnapshots,
      competitorRates: dataset.competitorRates,
      marketObservations: dataset.marketObservations,
      eventImpacts: dataset.eventImpacts,
      allowedSourceStatuses: [dataset.sourceStatus],
      // Volontairement absent : les réalisés (actuals) ne sont jamais transmis au moteur.
    };
    for (const cell of generateRoomTypeRecommendations(input, config)) {
      const actual = actualByCell.get(`${cell.roomType.id}|${cell.stayDate}`);
      const cap = capacity.get(cell.roomType.id) ?? null;
      const finalOccupancyPct = actual && cap ? calculateOccupancyPct(actual.rooms_sold, cap) : null;
      if (cell.status === "skipped") {
        detail.push({ asOf, stayDate: cell.stayDate, roomTypeCode: cell.roomType.code, status: "skipped", action: "skipped", sufficient: false, quality: null, deltaPct: 0, finalOccupancyPct });
        continue;
      }
      const d = cell.decision;
      const action = !d.sufficient || d.deltaPct === 0 ? "hold" : d.deltaPct > 0 ? "raise" : "cut";
      detail.push({ asOf, stayDate: cell.stayDate, roomTypeCode: cell.roomType.code, status: "recommendation", action, sufficient: d.sufficient, quality: d.dataQualityStatus, deltaPct: d.deltaPct, finalOccupancyPct });
    }
  }

  const recs = detail.filter((c) => c.status === "recommendation");
  const scored = recs.filter((c) => c.finalOccupancyPct !== null);
  const raises = scored.filter((c) => c.action === "raise");
  const cuts = scored.filter((c) => c.action === "cut");
  const sufficient = recs.filter((c) => c.sufficient);

  let directionFlips = 0;
  const byCell = new Map<string, BacktestCell[]>();
  for (const c of recs) {
    const key = `${c.roomTypeCode}|${c.stayDate}`;
    byCell.set(key, [...(byCell.get(key) ?? []), c]);
  }
  for (const list of byCell.values()) {
    const signs = list.sort((a, b) => a.asOf.localeCompare(b.asOf)).map((c) => Math.sign(c.deltaPct)).filter((s) => s !== 0);
    for (let i = 1; i < signs.length; i++) if (signs[i] !== signs[i - 1]) directionFlips++;
  }

  return {
    dataset: { kind: dataset.kind, label: dataset.label },
    engineVersion,
    plan,
    cells: detail.length,
    skipped: detail.length - recs.length,
    holdsForInsufficientData: recs.filter((c) => !c.sufficient).length,
    conflicts: recs.filter((c) => c.quality === "conflicted").length,
    coveragePct: recs.length ? Math.round(sufficient.length / recs.length * 1000) / 10 : null,
    raise: stat(raises.length, raises.filter((c) => c.finalOccupancyPct! >= plan.highOccupancyPct).length),
    cut: stat(cuts.length, cuts.filter((c) => c.finalOccupancyPct! < plan.lowOccupancyPct).length),
    missedHighDemand: scored.filter((c) => c.finalOccupancyPct! >= plan.highOccupancyPct && c.action !== "raise").length,
    raisesOnLowDemand: raises.filter((c) => c.finalOccupancyPct! < plan.lowOccupancyPct).length,
    meanAbsDeltaPct: sufficient.length ? Math.round(sufficient.reduce((s, c) => s + Math.abs(c.deltaPct), 0) / sufficient.length * 100) / 100 : null,
    directionFlips,
    notMeasured: [
      "Gain de revenu (RevPAR) : backtest en boucle ouverte, les tarifs proposés n'ont pas été appliqués ; exige une élasticité calibrée ou un test A/B.",
      "Effet de la concurrence et de la demande marché si le jeu de données n'en contient pas.",
    ],
    detail,
  };
}

// ---------------------------------------------------------------------------
// Jeu synthétique déterministe
// ---------------------------------------------------------------------------

/** Générateur pseudo-aléatoire déterministe (mulberry32) : même graine, mêmes données. */
function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Hôtel fictif de 40 chambres (30 standard, 10 supérieures). Toutes les lignes
 * portent `source_status = "simulation"` et le libellé « SYNTHÉTIQUE » : le
 * moteur de production les ignore. La demande finale de chaque nuitée est
 * tirée d'un profil semaine/week-end + événements ; le carnet monte selon une
 * courbe exponentielle du délai. Sert à vérifier la mécanique, pas à valider
 * le moteur sur le marché réel.
 */
export function buildSyntheticDataset(options: { seed?: number; firstStayDate?: string; days?: number } = {}): BacktestDataset {
  const rand = prng(options.seed ?? 42);
  const firstStay = options.firstStayDate ?? "2027-03-01";
  const days = options.days ?? 120;
  const status = "simulation";
  const roomTypes: RoomTypeRow[] = [
    { id: "syn-std", code: "STD", name: "Standard (synthétique)", rooms_count: 30 },
    { id: "syn-sup", code: "SUP", name: "Supérieure (synthétique)", rooms_count: 10 },
  ];
  const baseRate: Record<string, number> = { "syn-std": 120, "syn-sup": 170 };
  const ratePlan: RatePlanRow = { id: "syn-bar", code: "BAR", name: "BAR (synthétique)" };
  const rateObservations: RateObservationRow[] = [];
  const reservationSnapshots: ReservationSnapshotRow[] = [];
  const competitorRates: CompetitorRateRow[] = [];
  const marketObservations: MarketObservationRow[] = [];
  const eventImpacts: EventImpactRow[] = [];
  const actuals: ActualRow[] = [];

  for (let d = 0; d < days; d++) {
    const stayDate = addDays(firstStay, d);
    const weekday = new Date(`${stayDate}T00:00:00Z`).getUTCDay();
    const isEvent = d % 23 === 11 || d % 37 === 20;
    let demand = (weekday === 5 || weekday === 6 ? 0.82 : weekday === 0 ? 0.45 : 0.62) + (rand() - 0.5) * 0.3;
    if (isEvent) {
      demand += 0.35;
      eventImpacts.push({ final_rm_score: 80 + Math.round(rand() * 15), start_date: stayDate, end_date: stayDate });
    }
    demand = Math.max(0.15, Math.min(1.1, demand));

    for (const rt of roomTypes) {
      const cap = rt.rooms_count as number;
      const finalRooms = Math.min(cap, Math.round(cap * demand * (rt.id === "syn-sup" ? 0.9 + rand() * 0.2 : 1)));
      actuals.push({ room_type_id: rt.id, stay_date: stayDate, rooms_sold: finalRooms, room_revenue: finalRooms * baseRate[rt.id] });
      // Photos quotidiennes du carnet de J-60 à J-1, capturées à 06:00 UTC.
      for (let lead = 60; lead >= 1; lead--) {
        const capture = addDays(stayDate, -lead);
        const share = Math.exp(-lead / 22);
        const rooms = Math.min(finalRooms, Math.round(finalRooms * share));
        reservationSnapshots.push({
          room_type_id: rt.id, stay_date: stayDate, snapshot_at: `${capture}T06:00:00Z`, source_status: status,
          rooms_otb: rooms, booked_revenue: rooms * baseRate[rt.id],
        });
        if (lead % 2 === 0 || lead <= 3) {
          rateObservations.push({
            room_type_id: rt.id, stay_date: stayDate, snapshot_at: `${capture}T06:30:00Z`,
            rate_amount: baseRate[rt.id], availability_status: "available", source_status: status,
          });
        }
      }
    }
    for (let lead = 30; lead >= 1; lead -= 1) {
      const capture = addDays(stayDate, -lead);
      for (let c = 1; c <= 5; c++) {
        competitorRates.push({
          stay_date: stayDate, competitor_id: `syn-comp-${c}`, observed_at: `${capture}T05:00:00Z`, source_status: status,
          rate_amount: Math.round(115 * (0.85 + demand * 0.35) + (rand() - 0.5) * 12),
        });
      }
      marketObservations.push({
        stay_date: stayDate, observed_at: `${capture}T05:00:00Z`, source_status: status,
        demand_index: Math.round(Math.max(0, Math.min(100, demand * 85 + (rand() - 0.5) * 20))),
        market_median_rate: Math.round(115 * (0.85 + demand * 0.35)),
      });
    }
  }

  return {
    kind: "synthetic",
    label: "SYNTHÉTIQUE — hôtel fictif 40 chambres, données générées (graine " + (options.seed ?? 42) + ")",
    currency: "EUR",
    hotelRoomCount: 40,
    roomTypes,
    ratePlan,
    sourceStatus: status,
    rateObservations,
    inventorySnapshots: [],
    reservationSnapshots,
    competitorRates,
    marketObservations,
    eventImpacts,
    actuals,
  };
}
