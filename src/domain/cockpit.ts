/**
 * FLOWTYM RMS — logique du cockpit (Flowboard).
 *
 * Le cockpit ne calcule aucun indicateur de performance lui-même : il agrège ce que
 * produisent déjà le référentiel KPI (`performance-summary`) et le moteur de
 * recommandation (`recommendations-v2`, preuves comprises). Ce module ne fait que
 * trier, filtrer et signaler, selon des règles explicites (`COCKPIT_RULES`)
 * affichées à l'utilisateur. Une donnée absente reste absente (null), jamais 0.
 */
import { calculateLeadDays, calculateMedian } from "./revenueMetrics";
import { proposalDirection, type DemandLevel } from "./engineLabels";

/** Règles d'alerte du cockpit. Affichées telles quelles dans l'écran. */
export const COCKPIT_RULES = {
  horizonDays: 30,
  /** Score pickup du moteur (50 = rythme attendu par la courbe de montée en charge). */
  pickupAboveScore: 80,
  pickupBelowScore: 20,
  /** Écart entre la médiane concurrente et notre tarif de référence. */
  compsetGapPct: 10,
  /** Une demande faible n'est un risque que si la date est proche. */
  lowDemandMaxLeadDays: 21,
  /** Au-delà, une source est signalée comme ancienne. */
  staleAfterHours: 48,
  /** Nombre de décisions prioritaires mises en avant. */
  priorityCount: 6,
} as const;

export interface CockpitRecommendation {
  id: string;
  stay_date: string;
  room_type_id: string | null;
  room_type_name?: string | null;
  room_type_code?: string | null;
  current_bar: number;
  suggested_bar: number;
  delta_amount: number;
  delta_pct: number;
  demand_level: string | null;
  occupancy_pct: number | null;
  confidence_score: number | null;
  data_quality_status: string;
  recommendation_status: string;
  strategy_code: string;
  currency: string;
  evidence: Record<string, any> | null;
  updated_at?: string | null;
}

export interface CockpitDailyOtb {
  stayDate: string;
  roomNightsOtb: number;
  roomRevenueNet: number | null;
  occupancyPct: number | null;
}

export interface CockpitEvent {
  id: string;
  title: string;
  startDate: string;
  endDate: string;
  score: number | null;
}

export type WatchFlagKind =
  | "high_demand" | "low_demand" | "pickup_above" | "pickup_below"
  | "compset_higher" | "compset_lower" | "event" | "data_blocked";

export interface WatchFlag {
  kind: WatchFlagKind;
  tone: "opportunity" | "risk" | "info";
  label: string;
}

export interface WatchDate {
  date: string;
  leadDays: number | null;
  occupancyPct: number | null;
  demandLevel: DemandLevel | null;
  compsetGapPct: number | null;
  pickup7d: number | null;
  pendingCount: number;
  flags: WatchFlag[];
  events: CockpitEvent[];
}

const DEMAND_RANK: Record<string, number> = { faible: 0, normal: 1, eleve: 2, exceptionnel: 3 };
const round1 = (n: number) => Math.round(n * 10) / 10;
const num = (v: unknown): number | null => {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

/** Score pickup du moteur et pickup net 7 jours, avec le niveau (typologie ou hôtel entier). */
export function pickupOf(row: CockpitRecommendation): { score: number | null; net7d: number | null; level: "room_type" | "hotel" | null } {
  const signal = row.evidence?.signals?.pickup;
  if (!signal) return { score: null, net7d: null, level: null };
  return {
    score: num(signal.value),
    net7d: num(signal.detail?.pickups?.["7d"]),
    level: signal.detail?.level === "hotel" ? "hotel" : signal.detail?.level === "room_type" ? "room_type" : null,
  };
}

/** Écart en % entre la médiane concurrente et notre tarif de référence, tel que mesuré par le moteur. */
export function compsetGapOf(row: CockpitRecommendation): number | null {
  const detail = row.evidence?.signals?.compset?.detail;
  const median = num(detail?.median);
  const reference = num(detail?.referenceRate);
  if (median === null || reference === null || reference <= 0) return null;
  return round1((median - reference) / reference * 100);
}

const isPendingFuture = (r: CockpitRecommendation, today: string) => r.recommendation_status === "pending" && r.stay_date >= today;

/**
 * Décisions en attente et priorités. Priorité = |variation proposée| pondérée par l'urgence
 * (×3 à 7 jours ou moins, ×2 à 14 jours ou moins). Seules les propositions validables
 * (sources suffisantes) et non nulles sont mises en avant.
 */
export function summarizeDecisions(rows: CockpitRecommendation[], today: string) {
  const pending = rows.filter((r) => isPendingFuture(r, today));
  const actionable = pending.filter((r) => r.data_quality_status === "valid");
  const blocked = pending.filter((r) => r.data_quality_status !== "valid");
  const conflicted = blocked.filter((r) => r.data_quality_status === "conflicted");
  const urgency = (r: CockpitRecommendation) => {
    const lead = calculateLeadDays(`${today}T12:00:00Z`, r.stay_date);
    return lead === null ? 1 : lead <= 7 ? 3 : lead <= 14 ? 2 : 1;
  };
  const priorities = actionable
    .filter((r) => proposalDirection(r.delta_amount) !== "hold")
    .map((r) => ({ row: r, priority: Math.abs(Number(r.delta_pct)) * urgency(r) }))
    .sort((a, b) => b.priority - a.priority || a.row.stay_date.localeCompare(b.row.stay_date))
    .slice(0, COCKPIT_RULES.priorityCount)
    .map((p) => p.row);
  const ups = actionable.filter((r) => proposalDirection(r.delta_amount) === "up").length;
  const downs = actionable.filter((r) => proposalDirection(r.delta_amount) === "down").length;
  const lastGeneratedAt = rows.reduce<string | null>((m, r) => (r.updated_at && (!m || r.updated_at > m) ? r.updated_at : m), null);
  return { pending: pending.length, actionable: actionable.length, blocked: blocked.length, conflicted: conflicted.length, ups, downs, priorities, lastGeneratedAt };
}

/**
 * Dates à surveiller sur l'horizon : une date apparaît si au moins une règle de
 * `COCKPIT_RULES` la signale. Tri chronologique : la priorisation des tarifs est faite
 * par `summarizeDecisions`, ici l'hôtelier lit son calendrier.
 */
export function buildWatchDates(input: {
  today: string;
  recommendations: CockpitRecommendation[];
  dailyOtb: CockpitDailyOtb[];
  events: CockpitEvent[];
  horizonDays?: number;
}): WatchDate[] {
  const horizon = input.horizonDays ?? COCKPIT_RULES.horizonDays;
  const end = addDaysIso(input.today, horizon - 1);
  const otbByDate = new Map(input.dailyOtb.map((d) => [d.stayDate, d]));
  const recsByDate = new Map<string, CockpitRecommendation[]>();
  for (const r of input.recommendations) {
    if (r.stay_date < input.today || r.stay_date > end) continue;
    // Les propositions remplacées ou décidées ne décrivent plus l'état courant ; seules les « en attente » comptent.
    if (r.recommendation_status !== "pending") continue;
    const list = recsByDate.get(r.stay_date) ?? [];
    list.push(r);
    recsByDate.set(r.stay_date, list);
  }
  const out: WatchDate[] = [];
  for (let date = input.today; date <= end; date = addDaysIso(date, 1)) {
    const recs = recsByDate.get(date) ?? [];
    const events = input.events.filter((e) => e.startDate <= date && e.endDate >= date);
    const leadDays = calculateLeadDays(`${input.today}T12:00:00Z`, date);
    const flags: WatchFlag[] = [];

    const levels = recs.filter((r) => r.data_quality_status === "valid" && r.demand_level).map((r) => r.demand_level as DemandLevel);
    const demandLevel = levels.length ? levels.reduce((a, b) => (DEMAND_RANK[b] > DEMAND_RANK[a] ? b : a)) : null;
    if (demandLevel === "eleve" || demandLevel === "exceptionnel") {
      flags.push({ kind: "high_demand", tone: "opportunity", label: demandLevel === "exceptionnel" ? "Demande exceptionnelle" : "Demande élevée" });
    } else if (demandLevel === "faible" && levels.every((l) => l === "faible") && leadDays !== null && leadDays <= COCKPIT_RULES.lowDemandMaxLeadDays) {
      flags.push({ kind: "low_demand", tone: "risk", label: `Demande faible à J-${leadDays}` });
    }

    const pickups = recs.map(pickupOf).filter((p) => p.score !== null);
    if (pickups.length) {
      const max = Math.max(...pickups.map((p) => p.score as number));
      const min = Math.min(...pickups.map((p) => p.score as number));
      if (max >= COCKPIT_RULES.pickupAboveScore) flags.push({ kind: "pickup_above", tone: "opportunity", label: "Pickup au-dessus du rythme attendu" });
      else if (min <= COCKPIT_RULES.pickupBelowScore) flags.push({ kind: "pickup_below", tone: "risk", label: "Pickup en dessous du rythme attendu" });
    }
    const pickup7d = hotelPickup7d(recs);

    const gaps = recs.map(compsetGapOf).filter((g): g is number => g !== null);
    const compsetGapPct = gaps.length ? gaps[0] : null; // signal commun à toutes les typologies (typologie de référence)
    if (compsetGapPct !== null && compsetGapPct >= COCKPIT_RULES.compsetGapPct) {
      flags.push({ kind: "compset_higher", tone: "opportunity", label: `Concurrence ${formatSigned(compsetGapPct)} % plus chère` });
    } else if (compsetGapPct !== null && compsetGapPct <= -COCKPIT_RULES.compsetGapPct) {
      flags.push({ kind: "compset_lower", tone: "risk", label: `Concurrence ${formatSigned(-compsetGapPct)} % moins chère` });
    }

    if (events.length) flags.push({ kind: "event", tone: "info", label: events.length > 1 ? `${events.length} événements` : events[0].title });
    if (recs.some((r) => r.data_quality_status !== "valid")) {
      flags.push({ kind: "data_blocked", tone: "risk", label: recs.some((r) => r.data_quality_status === "conflicted") ? "Données PMS contradictoires" : "Sources insuffisantes" });
    }
    if (!flags.length) continue;
    const otb = otbByDate.get(date);
    out.push({
      date, leadDays,
      occupancyPct: otb?.occupancyPct ?? null,
      demandLevel, compsetGapPct, pickup7d,
      pendingCount: recs.length,
      flags, events,
    });
  }
  return out;
}

/**
 * Pickup net 7 jours de l'hôtel pour une nuit : la valeur « hôtel entier » si le moteur
 * l'a utilisée (une seule fois), sinon la somme des typologies si toutes sont connues.
 */
export function hotelPickup7d(recs: CockpitRecommendation[]): number | null {
  const p = recs.map(pickupOf);
  const hotel = p.find((x) => x.level === "hotel" && x.net7d !== null);
  if (hotel) return hotel.net7d;
  const roomType = p.filter((x) => x.level === "room_type");
  if (!roomType.length || roomType.some((x) => x.net7d === null) || roomType.length !== recs.length) return null;
  return roomType.reduce((s, x) => s + (x.net7d as number), 0);
}

/** Pression concurrentielle sur l'horizon : nombre de nuits où la concurrence est nettement plus ou moins chère. */
export function summarizeCompsetPressure(recommendations: CockpitRecommendation[], today: string, horizonDays: number = COCKPIT_RULES.horizonDays) {
  const end = addDaysIso(today, horizonDays - 1);
  const byDate = new Map<string, number>();
  for (const r of recommendations) {
    if (r.recommendation_status !== "pending" || r.stay_date < today || r.stay_date > end || byDate.has(r.stay_date)) continue;
    const gap = compsetGapOf(r);
    if (gap !== null) byDate.set(r.stay_date, gap);
  }
  const gaps = [...byDate.values()];
  return {
    nightsMeasured: gaps.length,
    nightsHigher: gaps.filter((g) => g >= COCKPIT_RULES.compsetGapPct).length,
    nightsLower: gaps.filter((g) => g <= -COCKPIT_RULES.compsetGapPct).length,
    medianGapPct: gaps.length ? round1(calculateMedian(gaps) as number) : null,
  };
}

export type FreshnessStatus = "fresh" | "stale" | "missing";

export function freshness(at: string | null | undefined, nowIso: string, staleAfterHours: number = COCKPIT_RULES.staleAfterHours): { status: FreshnessStatus; ageHours: number | null } {
  if (!at) return { status: "missing", ageHours: null };
  const age = (Date.parse(nowIso) - Date.parse(at)) / 3_600_000;
  if (!Number.isFinite(age)) return { status: "missing", ageHours: null };
  return { status: age > staleAfterHours ? "stale" : "fresh", ageHours: Math.max(0, Math.round(age)) };
}

/** Dernier relevé de demande marché et de tarifs concurrents connu du moteur, d'après les preuves. */
export function latestMarketObservation(recommendations: CockpitRecommendation[]): string | null {
  let latest: string | null = null;
  for (const r of recommendations) {
    const at = r.evidence?.signals?.market_demand?.detail?.observedAt ?? r.evidence?.market?.observed_at ?? null;
    if (typeof at === "string" && (!latest || at > latest)) latest = at;
  }
  return latest;
}

export function addDaysIso(iso: string, days: number): string {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function formatSigned(n: number): string {
  return `${Math.round(n)}`;
}
