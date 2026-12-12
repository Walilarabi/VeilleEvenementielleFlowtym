export type RoomTypeSignalKey = "occupancy" | "pickup" | "event" | "compset" | "market_demand";
export type DemandBucket = "low" | "normal" | "high" | "exceptional";
export type RecommendationQuality = "valid" | "degraded" | "insufficient" | "conflicted";

export interface RoomTypeRecommendationConfig {
  weights: Record<RoomTypeSignalKey, number>;
  thresholds: { normal: number; high: number; exceptional: number };
  rateAdjustmentsPct: Record<DemandBucket, number>;
  floor: number;
  ceiling: number;
  maxChangePct: number;
  minimumSources: number;
  minimumWeightCoveragePct: number;
  /**
   * v3.5 : `minimumSources` compte des FAMILLES de sources indépendantes. Occupation et pickup
   * viennent du même carnet : ils ne forment qu'une famille. Défaut false (rétrocompatible) ;
   * le moteur pricing_v3_5 l'active.
   */
  countIndependentFamilies?: boolean;
  /**
   * v3.5 : "coverage" ramène l'écart du score à la neutralité au prorata de la couverture
   * effective (score effectif = 50 + (score − 50) × couverture). Sans cela, une source qui
   * disparaît renormalise les poids et peut rendre la proposition PLUS forte. Défaut "none".
   */
  scoreShrinkage?: "none" | "coverage";
}

export interface RoomTypeRecommendationInput {
  currentBar: number;
  signals: Record<RoomTypeSignalKey, number | null>;
  inventoryReservationConflict?: boolean;
  /**
   * Fiabilité de chaque signal (0 à 1, défaut 1) : multiplie son poids dans la couverture.
   * Ex. carnet gonflé de réservations fantômes : fiabilité = carnet attendu / carnet brut.
   */
  signalReliability?: Partial<Record<RoomTypeSignalKey, number>>;
  /** Signaux pris dans le score mais qui ne comptent pas comme source indépendante (absence d'événement constatée). */
  nonInformativeSignals?: RoomTypeSignalKey[];
  /**
   * Tarif de référence de la variation journalière (tarif observé il y a 24 h). La variation
   * maximale s'applique aussi par rapport à lui : deux calculs dans la journée ne cumulent pas
   * deux variations maximales. Ne force jamais un mouvement de retour.
   */
  dailyReferenceBar?: number | null;
}

/** Familles de sources indépendantes (occupation et pickup = même carnet). */
export const SIGNAL_FAMILY: Record<RoomTypeSignalKey, string> = {
  occupancy: "carnet", pickup: "carnet", event: "event", compset: "compset", market_demand: "market_demand",
};

export interface RoomTypeRecommendationResult {
  /** Score effectif (après prise en compte de la couverture si activée) : c'est lui qui fixe le palier. */
  score: number | null;
  /** Score avant réduction par la couverture (moyenne pondérée des signaux disponibles). */
  rawScore: number | null;
  /** Familles de sources indépendantes réellement observées. */
  independentFamilies: string[];
  /** La variation journalière cumulée (par rapport au tarif d'il y a 24 h) a rogné la proposition. */
  dailyCapApplied: boolean;
  demandIndex: number | null;
  bucket: DemandBucket | null;
  demandLevel: "faible" | "normal" | "eleve" | "exceptionnel" | null;
  confidenceScore: number;
  coveredWeight: number;
  totalWeight: number;
  availableSignals: RoomTypeSignalKey[];
  sufficient: boolean;
  requestedPct: number;
  suggestedBar: number;
  deltaAmount: number;
  deltaPct: number;
  dataQualityStatus: RecommendationQuality;
  strategyCode: string;
}

const SIGNAL_KEYS: RoomTypeSignalKey[] = ["occupancy", "pickup", "event", "compset", "market_demand"];

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function roundMoney(value: number): number {
  return Math.round(value * 100) / 100;
}

export function buildRoomTypeRecommendation(
  input: RoomTypeRecommendationInput,
  config: RoomTypeRecommendationConfig,
): RoomTypeRecommendationResult {
  const { currentBar } = input;
  if (!Number.isFinite(currentBar) || currentBar <= 0) {
    throw new Error("currentBar must be a positive finite number");
  }
  if (!Number.isFinite(config.floor) || !Number.isFinite(config.ceiling) ||
      config.floor <= 0 || config.ceiling < config.floor ||
      currentBar < config.floor || currentBar > config.ceiling) {
    throw new Error("Current BAR and configured floor/ceiling are inconsistent");
  }
  if (!Number.isFinite(config.maxChangePct) || config.maxChangePct <= 0 || config.maxChangePct > 100 ||
      !Number.isInteger(config.minimumSources) || config.minimumSources < 1 ||
      config.minimumSources > SIGNAL_KEYS.length ||
      !Number.isFinite(config.minimumWeightCoveragePct) ||
      config.minimumWeightCoveragePct < 0 || config.minimumWeightCoveragePct > 100) {
    throw new Error("Invalid recommendation guardrails");
  }
  const { normal, high, exceptional } = config.thresholds;
  if (![normal, high, exceptional].every(Number.isFinite) ||
      normal < 0 || normal >= high || high >= exceptional || exceptional > 100) {
    throw new Error("Invalid demand thresholds");
  }
  if (!SIGNAL_KEYS.every((key) => Number.isFinite(config.weights[key]) && config.weights[key] >= 0) ||
      !SIGNAL_KEYS.some((key) => config.weights[key] > 0)) {
    throw new Error("Invalid or empty signal weights");
  }
  if (!(["low", "normal", "high", "exceptional"] as DemandBucket[]).every((key) =>
    Number.isFinite(config.rateAdjustmentsPct[key]))) {
    throw new Error("Invalid rate adjustment configuration");
  }

  const totalWeight = SIGNAL_KEYS.reduce((sum, key) => sum + config.weights[key], 0);
  const availableSignals = SIGNAL_KEYS.filter((key) => {
    const value = input.signals[key];
    return config.weights[key] > 0 && value !== null && Number.isFinite(value) && value >= 0 && value <= 100;
  });
  const coveredWeight = availableSignals.reduce((sum, key) => sum + config.weights[key], 0);
  const reliability = (key: RoomTypeSignalKey) => {
    const r = input.signalReliability?.[key];
    return r === undefined || !Number.isFinite(r) ? 1 : clamp(r, 0, 1);
  };
  const effectiveCoveredWeight = availableSignals.reduce((sum, key) => sum + config.weights[key] * reliability(key), 0);
  const confidenceScore = totalWeight > 0 ? Math.round(100 * effectiveCoveredWeight / totalWeight) : 0;
  const rawScore = coveredWeight > 0
    ? availableSignals.reduce((sum, key) => sum + config.weights[key] * Number(input.signals[key]), 0) / coveredWeight
    : null;
  const score = rawScore !== null && config.scoreShrinkage === "coverage" && totalWeight > 0
    ? 50 + (rawScore - 50) * (effectiveCoveredWeight / totalWeight)
    : rawScore;
  const nonInformative = new Set(input.nonInformativeSignals ?? []);
  const independentFamilies = [...new Set(availableSignals.filter((k) => !nonInformative.has(k)).map((k) => SIGNAL_FAMILY[k]))];
  const sourceCount = config.countIndependentFamilies ? independentFamilies.length : availableSignals.length;

  let bucket: DemandBucket | null = null;
  if (score !== null) {
    bucket = score >= exceptional ? "exceptional" : score >= high ? "high" : score >= normal ? "normal" : "low";
  }
  const conflict = input.inventoryReservationConflict === true;
  const sufficient = !conflict && score !== null &&
    sourceCount >= config.minimumSources &&
    confidenceScore >= config.minimumWeightCoveragePct;
  const requestedPct = sufficient && bucket ? config.rateAdjustmentsPct[bucket] : 0;
  const maxDelta = currentBar * config.maxChangePct / 100;
  const lower = Math.max(config.floor, currentBar - maxDelta);
  let upper = Math.min(config.ceiling, currentBar + maxDelta);
  let dailyLower = lower;
  const ref = input.dailyReferenceBar;
  if (ref !== null && ref !== undefined && Number.isFinite(ref) && ref > 0) {
    // Ne restreint que l'éloignement du tarif d'il y a 24 h ; ne crée jamais de mouvement.
    upper = Math.min(upper, Math.max(currentBar, ref * (1 + config.maxChangePct / 100)));
    dailyLower = Math.max(lower, Math.min(currentBar, ref * (1 - config.maxChangePct / 100)));
  }
  const target = currentBar * (1 + requestedPct / 100);
  const suggestedBar = roundMoney(clamp(target, dailyLower, upper));
  const withoutDaily = roundMoney(clamp(target, lower, Math.min(config.ceiling, currentBar + maxDelta)));
  const dailyCapApplied = suggestedBar !== withoutDaily;
  const deltaAmount = roundMoney(suggestedBar - currentBar);
  const deltaPct = roundMoney(deltaAmount / currentBar * 100);
  const demandLevel = bucket === null ? null : ({
    low: "faible",
    normal: "normal",
    high: "eleve",
    exceptional: "exceptionnel",
  } as const)[bucket];
  const dataQualityStatus: RecommendationQuality = conflict
    ? "conflicted"
    : sufficient
      ? "valid"
      : availableSignals.length > 0
        ? "degraded"
        : "insufficient";
  const strategyCode = sufficient && bucket
    ? `PRICING_V2_${bucket.toUpperCase()}`
    : conflict
      ? "HOLD_DATA_CONFLICT"
      : "HOLD_INSUFFICIENT_DATA";

  return {
    score: score === null ? null : Math.round(score * 100) / 100,
    rawScore: rawScore === null ? null : Math.round(rawScore * 100) / 100,
    independentFamilies,
    dailyCapApplied,
    demandIndex: score === null ? null : Math.round(score),
    bucket,
    demandLevel,
    confidenceScore,
    coveredWeight,
    totalWeight,
    availableSignals,
    sufficient,
    requestedPct,
    suggestedBar,
    deltaAmount,
    deltaPct,
    dataQualityStatus,
    strategyCode,
  };
}
