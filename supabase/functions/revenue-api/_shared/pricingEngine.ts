/**
 * FLOWTYM RMS — moteur de recommandation tarifaire (pricing_v3_5_room_type).
 *
 * Fonction pure : elle ne lit ni la base ni l'horloge. L'Edge Function charge
 * les données, appelle `generateRoomTypeRecommendations` avec un instant
 * `asOf`, puis persiste le résultat. Le même code sert aux tests et au
 * harnais de backtest, qui rejoue le moteur à des instants passés.
 *
 * Granularité : une recommandation par nuitée × typologie, sur le plan
 * tarifaire de référence (BAR public). Les plans dérivés suivent le BAR via
 * les règles de `tariffRules.ts` ; le moteur ne les tarifie pas séparément.
 *
 * Règles invariantes :
 * - aucune donnée observée après `asOf` n'est utilisée ;
 * - une source absente, périmée ou incohérente vaut « inconnue », jamais 0 ;
 * - sans couverture suffisante, la recommandation est MAINTENIR ;
 * - la décision finale est toujours humaine (aucune publication automatique).
 *
 * Documentation : docs/RECOMMENDATION_ENGINE.md.
 */
import {
  buildRoomTypeRecommendation,
  type RoomTypeRecommendationResult,
  type RoomTypeSignalKey,
} from "./roomTypeRecommendationEngine.ts";
import { calculateLeadDays, calculateMedian, calculatePickupWindow, otbAsOf, type OtbSnapshot } from "./kpi.ts";
import { buildEventSignals, parseEventSignalConfig, type EventImpactInput, type EventSignalConfig } from "./eventSignal.ts";
import { calendarContextFor, type SchoolZone } from "./frenchCalendar.ts";

/** v3.2 : signal événementiel recalé (jamais baissier), fenêtre d'impact, exclusions datées, contexte calendaire. */
export const ENGINE_VERSION = "pricing_v3_5_room_type";
export const SIGNAL_KEYS: RoomTypeSignalKey[] = ["occupancy", "pickup", "event", "compset", "market_demand"];
export type PickupWindowKey = "24h" | "3d" | "7d";
const PICKUP_WINDOWS: PickupWindowKey[] = ["24h", "3d", "7d"];
const PICKUP_WINDOW_DAYS: Record<PickupWindowKey, number> = { "24h": 1, "3d": 3, "7d": 7 };
const HOUR_MS = 3_600_000;

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

export interface PacePoint {
  /** Délai (jours avant la nuitée) de ce point de la courbe ; interpolation linéaire entre deux points. */
  leadDays: number;
  /** Occupation attendue (%) à ce délai : hypothèse de l'hôtel tant qu'aucun historique ne la calibre. */
  expectedOccupancyPct: number;
}

export interface PricingConfig {
  baseRatePlanCode: string;
  weights: Record<RoomTypeSignalKey, number>;
  thresholds: { normal: number; high: number; exceptional: number };
  rateAdjustmentsPct: { low: number; normal: number; high: number; exceptional: number };
  floor: number;
  ceiling: number;
  maxChangePct: number;
  minimumSources: number;
  minimumWeightCoveragePct: number;
  maxObservationAgeHours: number;
  maxInventoryAgeHours: number;
  maxRateAgeHours: number;
  maxPickupSnapshotAgeHours: number;
  reconciliationToleranceRooms: number;
  occupancy: {
    paceCurve: PacePoint[] | null;
    paceScalePoints: number;
    rawMaxLeadDays: number;
    /** Sans carnet par typologie, utiliser le carnet de l'hôtel entier (signal étiqueté « niveau hôtel »). */
    hotelLevelFallback: boolean;
  };
  pickup: {
    windowWeights: Record<PickupWindowKey, number> | null;
    scalePctOfCapacity: Record<PickupWindowKey, number> | null;
    legacyScaleRooms: Record<PickupWindowKey, number> | null;
  };
  compset: {
    los: number;
    pos: number;
    minimumHotels: number;
    gapScalePct: number;
    roomType: string;
    ratePlan: string;
    channel: string;
    referenceRoomTypeCode: string | null;
  } | null;
  marketDemand: { sourceChannel: string; los: number; guests: number } | null;
  /** `pricing_v1.event_signal` (facultatif) : fenêtre d'impact, confiance minimale, absence neutre. */
  eventSignal: EventSignalConfig;
  /**
   * v3.5 — durcissement (docs/RECOMMENDATION_ENGINE.md §11). Tous ces réglages rendent le moteur
   * plus prudent par défaut ; chacun peut être désactivé explicitement.
   */
  hardening: {
    /** "families" (défaut) : `minimum_sources` compte des familles indépendantes (carnet, concurrence, marché, événements). */
    independentSources: "families" | "signals";
    /** "coverage" (défaut) : l'écart du score à 50 est réduit au prorata de la couverture effective. */
    scoreShrinkage: "coverage" | "none";
    /** true (défaut) : le carnet attendu, s'il est fourni, sert de garde-fou contre les réservations fantômes. */
    expectedOtbGuard: boolean;
    /** false (défaut) : pas de baisse quand le tarif est déjà sous la médiane concurrente et que le marché n'est pas faible. */
    allowCutBelowCompsetMedian: boolean;
  };
  /** Déclaration de calibration (`pricing_v1.calibration`) ; null = moteur non calibré (cas actuel). */
  calibration: { calibratedAt: string; protocolVersion: string; datasetLabel: string } | null;
  /** Origine déclarée de la courbe de montée en charge. */
  paceCurveSource: "hotel_assumption" | "calibrated_on_history" | "undeclared";
  /** Avertissements de paramétrage (non bloquants), recopiés dans chaque preuve. */
  configWarnings: string[];
}

export type ConfigParseResult = { ok: true; config: PricingConfig } | { ok: false; error: string };

type Json = Record<string, unknown>;

function num(value: unknown): number {
  return value === null || value === undefined || value === "" ? NaN : Number(value);
}

function str(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function windowRecord(value: unknown, predicate: (n: number) => boolean): Record<PickupWindowKey, number> | null {
  if (!value || typeof value !== "object") return null;
  const source = value as Json;
  const out = {} as Record<PickupWindowKey, number>;
  for (const key of PICKUP_WINDOWS) {
    const n = num(source[key]);
    if (!predicate(n)) return null;
    out[key] = n;
  }
  return out;
}

/**
 * Valide `hotel_parameters_profiles.demand_thresholds.pricing_v1` et les bornes
 * tarifaires. Toute incohérence bloque la génération : le moteur ne complète
 * jamais une configuration avec des valeurs par défaut inventées, sauf les
 * trois garde-fous documentés (tolérance de rapprochement 1 chambre, délai
 * maximal d'usage de l'occupation brute 7 jours, échelle de pace 20 points).
 */
export function parsePricingConfig(
  cfg: Json | null | undefined,
  bounds: { floor: number | null; ceiling: number | null; maxChangePct: number | null },
): ConfigParseResult {
  if (!cfg || typeof cfg !== "object" || !cfg.weights || !cfg.thresholds || !cfg.rate_adjustments_pct) {
    return { ok: false, error: "Le modèle pricing_v1 doit être configuré dans les paramètres de l'hôtel avant de générer des recommandations" };
  }
  const { floor, ceiling, maxChangePct } = bounds;
  if (floor === null || ceiling === null || maxChangePct === null || !(floor > 0) || ceiling < floor || !(maxChangePct > 0) || maxChangePct > 100) {
    return { ok: false, error: "Plancher, plafond et variation maximale doivent être configurés" };
  }
  const rawWeights = cfg.weights as Json;
  const weights = {} as Record<RoomTypeSignalKey, number>;
  for (const key of SIGNAL_KEYS) {
    const w = rawWeights[key] == null ? 0 : Number(rawWeights[key]);
    if (!Number.isFinite(w) || w < 0) return { ok: false, error: `Poids pricing_v1 invalide pour ${key}` };
    weights[key] = w;
  }
  const thresholdsRaw = cfg.thresholds as Json;
  const thresholds = { normal: num(thresholdsRaw.normal), high: num(thresholdsRaw.high), exceptional: num(thresholdsRaw.exceptional) };
  const adjRaw = cfg.rate_adjustments_pct as Json;
  const rateAdjustmentsPct = { low: num(adjRaw.low), normal: num(adjRaw.normal), high: num(adjRaw.high), exceptional: num(adjRaw.exceptional) };

  const pickupWeightsOk = weights.pickup === 0 || (() => {
    const ww = windowRecord(cfg.pickup_window_weights, (n) => Number.isFinite(n) && n >= 0);
    return ww !== null && PICKUP_WINDOWS.some((k) => ww[k] > 0);
  })();
  const scalePct = windowRecord(cfg.pickup_scale_pct_of_capacity, (n) => Number.isFinite(n) && n > 0);
  const legacyScale = windowRecord(cfg.pickup_scale_rooms, (n) => Number.isFinite(n) && n > 0);
  const pickupOk = weights.pickup === 0 || (pickupWeightsOk && (scalePct !== null || legacyScale !== null));

  let compset: PricingConfig["compset"] = null;
  if (weights.compset > 0) {
    const c = {
      los: num(cfg.compset_los), pos: num(cfg.compset_pos), minimumHotels: num(cfg.minimum_compset_hotels),
      gapScalePct: num(cfg.compset_gap_scale_pct), roomType: str(cfg.compset_room_type), ratePlan: str(cfg.compset_rate_plan),
      channel: str(cfg.compset_channel), referenceRoomTypeCode: str(cfg.compset_reference_room_type_code) || null,
    };
    if (!(Number.isInteger(c.los) && c.los > 0 && Number.isInteger(c.pos) && c.pos > 0 &&
          Number.isInteger(c.minimumHotels) && c.minimumHotels > 0 && c.gapScalePct > 0 &&
          c.roomType && c.ratePlan && c.channel)) {
      return { ok: false, error: "Configuration pricing_v1 invalide : dimensions de la source concurrentielle requises" };
    }
    compset = c;
  }
  let marketDemand: PricingConfig["marketDemand"] = null;
  if (weights.market_demand > 0) {
    const m = { sourceChannel: str(cfg.market_demand_source_channel), los: num(cfg.market_demand_los), guests: num(cfg.market_demand_guests) };
    if (!(m.sourceChannel && Number.isInteger(m.los) && m.los > 0 && Number.isInteger(m.guests) && m.guests > 0)) {
      return { ok: false, error: "Configuration pricing_v1 invalide : dimensions de la demande marché requises" };
    }
    marketDemand = m;
  }

  let paceCurve: PacePoint[] | null = null;
  if (cfg.occupancy_pace_curve != null) {
    if (!Array.isArray(cfg.occupancy_pace_curve) || cfg.occupancy_pace_curve.length === 0) {
      return { ok: false, error: "Courbe de montée en charge (occupancy_pace_curve) invalide" };
    }
    paceCurve = [];
    for (const point of cfg.occupancy_pace_curve as Json[]) {
      const p = { leadDays: num(point?.lead_days), expectedOccupancyPct: num(point?.expected_occupancy_pct) };
      if (!Number.isInteger(p.leadDays) || p.leadDays < 0 || !(p.expectedOccupancyPct >= 0 && p.expectedOccupancyPct <= 100)) {
        return { ok: false, error: "Point de courbe de montée en charge invalide" };
      }
      paceCurve.push(p);
    }
    paceCurve.sort((a, b) => a.leadDays - b.leadDays);
    if (new Set(paceCurve.map((p) => p.leadDays)).size !== paceCurve.length) {
      return { ok: false, error: "Courbe de montée en charge : deux points ont le même délai" };
    }
  }
  const paceScalePoints = cfg.occupancy_pace_scale_points == null ? 20 : num(cfg.occupancy_pace_scale_points);
  const rawMaxLeadDays = cfg.raw_occupancy_max_lead_days == null ? 7 : num(cfg.raw_occupancy_max_lead_days);
  if (cfg.occupancy_hotel_level_fallback != null && typeof cfg.occupancy_hotel_level_fallback !== "boolean") {
    return { ok: false, error: "occupancy_hotel_level_fallback doit valoir true ou false" };
  }
  const hotelLevelFallback = cfg.occupancy_hotel_level_fallback !== false;
  const eventSignalParse = parseEventSignalConfig(cfg.event_signal);
  if (!eventSignalParse.ok) return { ok: false, error: `Configuration pricing_v1 invalide : ${eventSignalParse.error}` };
  const tolerance = cfg.inventory_reservation_tolerance_rooms == null ? 1 : num(cfg.inventory_reservation_tolerance_rooms);
  const boolKey = (key: string, fallback: boolean): boolean | null =>
    cfg[key] == null ? fallback : typeof cfg[key] === "boolean" ? cfg[key] as boolean : null;
  const expectedOtbGuard = boolKey("expected_otb_guard", true);
  const allowCutBelowCompsetMedian = boolKey("allow_cut_below_compset_median", false);
  if (expectedOtbGuard === null || allowCutBelowCompsetMedian === null) {
    return { ok: false, error: "expected_otb_guard et allow_cut_below_compset_median doivent valoir true ou false" };
  }
  const independentSources = cfg.independent_sources_rule == null ? "families" : str(cfg.independent_sources_rule);
  const scoreShrinkage = cfg.score_shrinkage == null ? "coverage" : str(cfg.score_shrinkage);
  if ((independentSources !== "families" && independentSources !== "signals") || (scoreShrinkage !== "coverage" && scoreShrinkage !== "none")) {
    return { ok: false, error: "independent_sources_rule (families|signals) ou score_shrinkage (coverage|none) invalide" };
  }
  let calibration: PricingConfig["calibration"] = null;
  if (cfg.calibration != null) {
    const c = cfg.calibration as Json;
    const calibratedAt = str(c?.calibrated_at), protocolVersion = str(c?.protocol_version), datasetLabel = str(c?.dataset_label);
    if (!calibratedAt || !Number.isFinite(Date.parse(calibratedAt)) || !protocolVersion || !datasetLabel) {
      return { ok: false, error: "calibration : calibrated_at (date), protocol_version et dataset_label requis" };
    }
    calibration = { calibratedAt, protocolVersion, datasetLabel };
  }
  const paceSourceRaw = cfg.occupancy_pace_curve_source == null ? "undeclared" : str(cfg.occupancy_pace_curve_source);
  if (!["hotel_assumption", "calibrated_on_history", "undeclared"].includes(paceSourceRaw)) {
    return { ok: false, error: "occupancy_pace_curve_source : hotel_assumption ou calibrated_on_history" };
  }
  const maxInventoryAgeHours = num(cfg.max_inventory_age_hours);
  const maxRateAgeHours = cfg.max_rate_age_hours == null ? maxInventoryAgeHours : num(cfg.max_rate_age_hours);

  const config: PricingConfig = {
    baseRatePlanCode: str(cfg.base_rate_plan_code),
    weights,
    thresholds,
    rateAdjustmentsPct,
    floor, ceiling, maxChangePct,
    minimumSources: num(cfg.minimum_sources),
    minimumWeightCoveragePct: num(cfg.minimum_weight_coverage_pct),
    maxObservationAgeHours: num(cfg.max_observation_age_hours),
    maxInventoryAgeHours,
    maxRateAgeHours,
    maxPickupSnapshotAgeHours: num(cfg.max_pickup_snapshot_age_hours),
    reconciliationToleranceRooms: tolerance,
    occupancy: { paceCurve, paceScalePoints, rawMaxLeadDays, hotelLevelFallback },
    pickup: {
      windowWeights: windowRecord(cfg.pickup_window_weights, (n) => Number.isFinite(n) && n >= 0),
      scalePctOfCapacity: scalePct,
      legacyScaleRooms: legacyScale,
    },
    compset,
    marketDemand,
    eventSignal: eventSignalParse.config,
    hardening: {
      independentSources: independentSources as "families" | "signals",
      scoreShrinkage: scoreShrinkage as "coverage" | "none",
      expectedOtbGuard,
      allowCutBelowCompsetMedian,
    },
    calibration,
    paceCurveSource: paceSourceRaw as PricingConfig["paceCurveSource"],
    configWarnings: [],
  };

  const totalWeight = SIGNAL_KEYS.reduce((s, k) => s + weights[k], 0);
  const t = thresholds;
  const valid = totalWeight > 0 &&
    [t.normal, t.high, t.exceptional].every(Number.isFinite) && t.normal >= 0 && t.normal < t.high && t.high < t.exceptional && t.exceptional <= 100 &&
    Object.values(rateAdjustmentsPct).every(Number.isFinite) &&
    config.maxObservationAgeHours > 0 && maxInventoryAgeHours > 0 && maxRateAgeHours > 0 && config.maxPickupSnapshotAgeHours > 0 &&
    pickupOk &&
    Number.isInteger(config.minimumSources) && config.minimumSources >= 1 && config.minimumSources <= SIGNAL_KEYS.length &&
    config.minimumWeightCoveragePct >= 0 && config.minimumWeightCoveragePct <= 100 &&
    tolerance >= 0 && paceScalePoints > 0 && Number.isInteger(rawMaxLeadDays) && rawMaxLeadDays >= 0 &&
    config.baseRatePlanCode.length > 0;
  if (!valid) {
    return { ok: false, error: "Configuration pricing_v1 invalide : plan BAR public, weights, seuils, fraîcheur et dimensions des sources requis" };
  }
  config.configWarnings = configWarnings(config);
  return { ok: true, config };
}

/**
 * Avertissements de paramétrage non bloquants : incohérences qui ne rendent pas le calcul
 * impossible mais le rendent fragile (oscillation, paliers non monotones, signaux redondants).
 */
export function configWarnings(config: PricingConfig): string[] {
  const w: string[] = [];
  const a = config.rateAdjustmentsPct;
  if (!(a.low <= a.normal && a.normal <= a.high && a.high <= a.exceptional)) {
    w.push("rate_adjustments_pct non croissant (faible ≤ normal ≤ élevé ≤ exceptionnel) : une demande plus forte peut produire un tarif plus bas.");
  }
  if (a.normal !== 0) {
    w.push("rate_adjustments_pct.normal ≠ 0 : pas de zone neutre, le tarif bouge à chaque calcul même quand rien ne change (dérive cumulative).");
  }
  if (a.low > 0 || a.exceptional < 0 || a.high < 0) {
    w.push("rate_adjustments_pct : sens incohérent (hausse en demande faible ou baisse en demande forte).");
  }
  if (config.compset && config.weights.compset > 0) {
    // Écart de score produit par une variation maximale du tarif, via le seul signal concurrence
    // (le tarif du jour entre dans le calcul de l'écart) : s'il dépasse la zone neutre, le moteur
    // peut sauter d'un palier de baisse à un palier de hausse d'un calcul à l'autre.
    const total = SIGNAL_KEYS.reduce((s, k) => s + config.weights[k], 0);
    const swing = 50 * config.maxChangePct / config.compset.gapScalePct * config.weights.compset / total;
    const neutralBand = config.thresholds.high - config.thresholds.normal;
    if (swing >= neutralBand) {
      w.push(`Risque d'oscillation : une variation de ${config.maxChangePct} % déplace le score de jusqu'à ${round(swing, 1)} points par le seul signal concurrence, plus que la zone neutre (${round(neutralBand, 1)} points).`);
    }
  }
  if (config.weights.event > 0 && config.weights.market_demand > 0) {
    w.push("Événements et demande marché sont tous deux pondérés : l'indice de demande Lighthouse reflète déjà en partie les événements connus du marché (double comptage possible, non mesuré).");
  }
  if (config.paceCurveSource !== "calibrated_on_history" && config.occupancy.paceCurve) {
    w.push("Courbe de montée en charge non calibrée sur l'historique de l'hôtel : c'est une hypothèse.");
  }
  return w;
}

// ---------------------------------------------------------------------------
// Données d'entrée (colonnes de la base)
// ---------------------------------------------------------------------------

export interface RoomTypeRow { id: string; code: string; name: string; rooms_count: number | null }
export interface RatePlanRow { id: string; code: string; name: string }
export interface RateObservationRow {
  room_type_id: string | null; stay_date: string; snapshot_at: string;
  rate_amount: number | string | null; availability_status: string; source_status: string;
}
export interface InventorySnapshotRow {
  room_type_id: string | null; stay_date: string; snapshot_at: string;
  rooms_available: number | string | null; source_status: string;
}
export interface ReservationSnapshotRow {
  room_type_id: string | null; stay_date: string; snapshot_at: string; source_status: string;
  segment?: string | null; channel?: string | null;
  rooms_otb?: number | string | null; booked_revenue?: number | string | null;
  pickup_window_hours?: number | string | null; net_pickup_rooms?: number | string | null;
  new_rooms_booked?: number | string | null; cancelled_rooms?: number | string | null;
  lead_time_days?: number | string | null; booked_adr?: number | string | null; cancellation_count?: number | string | null;
  /** Outil d'origine (Topsys, D-EDGE…) et chemin de calcul (`reservation_events` = carnet reconstitué des réservations). */
  source_system?: string | null; origin?: string | null;
}
export interface CompetitorRateRow {
  stay_date: string; competitor_id: string | null; rate_amount: number | string | null;
  observed_at: string; source_status: string; source_system?: string | null;
}
export interface MarketObservationRow {
  stay_date: string; observed_at: string; source_status: string;
  demand_index?: number | string | null; market_median_rate?: number | string | null;
  [key: string]: unknown;
}
/** Impact événementiel validé, avec son identité et ses dates de validation (voir eventSignal.ts). */
export type EventImpactRow = EventImpactInput;
export interface DecisionRow { room_type_id: string | null; stay_date: string; decision_at: string | null; recommendation_status: string }

export interface EngineInput {
  asOf: string;
  dates: string[];
  currency: string;
  hotelRoomCount: number | null;
  roomTypes: RoomTypeRow[];
  ratePlan: RatePlanRow;
  rateObservations: RateObservationRow[];
  inventorySnapshots: InventorySnapshotRow[];
  reservationSnapshots: ReservationSnapshotRow[];
  competitorRates: CompetitorRateRow[];
  marketObservations: MarketObservationRow[];
  eventImpacts: EventImpactRow[];
  /** Dernière décision humaine sur un impact événementiel de l'hôtel (fraîcheur de la veille). */
  eventWatchReviewedAt?: string | null;
  /** Zone scolaire de l'hôtel (France) pour le contexte calendaire ; null = toutes zones affichées. */
  calendar?: { country: string | null; schoolZone: SchoolZone | null } | null;
  decisions?: DecisionRow[];
  /** Production : ["live","imported"]. Le backtest synthétique passe ["simulation"] explicitement. */
  allowedSourceStatuses: string[];
  /** Origine des données chargées (sources de réservations, exclusions…), recopiée dans chaque preuve. */
  provenance?: Record<string, unknown>;
  /** Fuseau de l'hôtel (ex. Europe/Paris) : le délai se compte en jours locaux. Absent = UTC (ancien comportement). */
  timeZone?: string | null;
  /**
   * Carnet attendu par nuit (expectedOnTheBooks.ts), niveau hôtel, sur une source donnée. Sert de
   * garde-fou : un carnet brut gonflé de réservations qui ne viendront pas ne doit ni pousser le
   * tarif à la hausse ni être lu comme une demande sûre (docs/RECOMMENDATION_ENGINE.md §11.2).
   */
  expectedOtb?: ExpectedOtbInput | null;
}

export interface ExpectedOtbInput {
  sourceSystem: string | null;
  perimeter: "reference" | "partial_source" | null;
  method: string;
  nights: Array<{
    stayDate: string; rawRoomsOtb: number; expectedRoomsOtb: number;
    standardDeviationRooms: number; roomsWithUnestimatedSlices: number;
  }>;
  warnings?: string[];
}

export type SkipReason =
  | "base_rate_observation_missing_or_unavailable"
  | "stale_base_rate_observation"
  | "current_rate_outside_configured_bounds"
  | "decision_awaiting_rate_update";

export interface SignalDetail {
  value: number | null;
  weight: number;
  contributionPoints: number | null;
  missingReason: string | null;
  detail: Record<string, unknown>;
}

export interface CellRecommendation {
  stayDate: string;
  roomType: RoomTypeRow;
  status: "recommendation";
  leadDays: number | null;
  currentBar: number;
  decision: RoomTypeRecommendationResult;
  occupancyPct: number | null;
  roomsRemaining: number | null;
  pickups: Record<PickupWindowKey, number | null>;
  compsetMedian: number | null;
  marketMedian: number | null;
  signals: Record<RoomTypeSignalKey, SignalDetail>;
  reasons: string[];
  explanation: string;
  evidence: Record<string, unknown>;
}

export interface CellSkipped {
  stayDate: string;
  roomType: RoomTypeRow;
  status: "skipped";
  reason: SkipReason;
}

export type CellResult = CellRecommendation | CellSkipped;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function toNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function ms(value: string | null | undefined): number | null {
  if (!value) return null;
  const t = Date.parse(value);
  return Number.isFinite(t) ? t : null;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function round(value: number, digits = 2): number {
  const f = 10 ** digits;
  return Math.round(value * f) / f;
}

function ageHours(asOfMs: number, observedAt: string): number | null {
  const t = ms(observedAt);
  return t === null ? null : (asOfMs - t) / HOUR_MS;
}

/** Dernière ligne observée au plus tard à `asOf` (jamais une ligne future). */
function latestKnown<T>(rows: T[], timeOf: (row: T) => string, asOfMs: number): T | null {
  let best: T | null = null;
  let bestMs = -Infinity;
  for (const row of rows) {
    const t = ms(timeOf(row));
    if (t === null || t > asOfMs) continue;
    // Égalité d'horodatage : départage stable, indépendant de l'ordre des lignes (avant v3.5,
    // la première ligne lue gagnait, et deux ordres de lecture donnaient deux résultats).
    if (t > bestMs || (t === bestMs && stableKey(row) > stableKey(best))) { best = row; bestMs = t; }
  }
  return best;
}

function stableKey(row: unknown): string {
  return row === null || row === undefined ? "" : JSON.stringify(row, Object.keys(row as object).sort());
}

function groupBy<T>(rows: T[], keyOf: (row: T) => string | null): Map<string, T[]> {
  const map = new Map<string, T[]>();
  for (const row of rows) {
    const key = keyOf(row);
    if (key === null) continue;
    const list = map.get(key);
    if (list) list.push(row); else map.set(key, [row]);
  }
  return map;
}

/**
 * Carnet total par photo horodatée. Les imports peuvent fournir une ligne
 * totale (segment et canal vides) ou une ventilation. Règle :
 * - si la photo contient une ligne totale, elle fait foi ;
 * - sinon, si toutes les lignes sont ventilées selon UNE seule dimension
 *   (segment seul ou canal seul), elles sont sommées ;
 * - sinon (ventilation croisée ou mixte), la photo est ambiguë et ignorée.
 * Avant ce correctif, le moteur prenait une ligne de segment au hasard comme
 * carnet total.
 */
export type TotalSnapshot = OtbSnapshot & {
  leadTimeDays: number | null; bookedAdr: number | null; cancellationCount: number | null;
  sourceSystem: string | null; origin: string;
};

export function reservationTotalsBySnapshot(rows: ReservationSnapshotRow[]): {
  snapshots: TotalSnapshot[];
  ambiguousSnapshots: number;
} {
  const otbRows = rows.filter((r) => r.pickup_window_hours == null);
  const bySnapshot = groupBy(otbRows, (r) => r.snapshot_at);
  const snapshots: TotalSnapshot[] = [];
  let ambiguousSnapshots = 0;
  for (const [snapshotAt, list] of bySnapshot) {
    const totals = list.filter((r) => !r.segment && !r.channel);
    // Deux lignes totales divergentes dans la même photo : donnée contradictoire, photo ignorée
    // (avant v3.5, la première lue faisait foi, selon l'ordre de lecture).
    if (totals.length > 1 && new Set(totals.map((r) => String(toNumber(r.rooms_otb)))).size > 1) { ambiguousSnapshots++; continue; }
    const total = totals[0];
    let rooms: number | null = null;
    let revenue: number | null = null;
    let leadTimeDays: number | null = null;
    let bookedAdr: number | null = null;
    let cancellationCount: number | null = null;
    if (total) {
      rooms = toNumber(total.rooms_otb);
      revenue = toNumber(total.booked_revenue);
      leadTimeDays = toNumber(total.lead_time_days);
      bookedAdr = toNumber(total.booked_adr);
      cancellationCount = toNumber(total.cancellation_count);
    } else {
      const bySegmentOnly = list.every((r) => !!r.segment && !r.channel);
      const byChannelOnly = list.every((r) => !r.segment && !!r.channel);
      const keys = list.map((r) => (bySegmentOnly ? r.segment : r.channel));
      if ((!bySegmentOnly && !byChannelOnly) || new Set(keys).size !== keys.length) {
        ambiguousSnapshots++;
        continue;
      }
      const roomsList = list.map((r) => toNumber(r.rooms_otb));
      if (roomsList.some((n) => n === null)) { ambiguousSnapshots++; continue; }
      rooms = (roomsList as number[]).reduce((s, n) => s + n, 0);
      const revenueList = list.map((r) => toNumber(r.booked_revenue));
      revenue = revenueList.every((n) => n !== null) ? (revenueList as number[]).reduce((s, n) => s + n, 0) : null;
      bookedAdr = revenue !== null && rooms > 0 ? revenue / rooms : null;
    }
    if (rooms === null || !Number.isInteger(rooms) || rooms < 0) { ambiguousSnapshots++; continue; }
    const sources = new Set(list.map((r) => r.source_system ?? null));
    snapshots.push({
      snapshotAt, roomsOtb: rooms, revenueOtb: revenue, leadTimeDays, bookedAdr, cancellationCount,
      sourceSystem: sources.size === 1 ? [...sources][0] : null,
      origin: list[0].origin ?? "reservation_snapshots",
    });
  }
  return { snapshots, ambiguousSnapshots };
}

/** Lignes de pickup pré-calculées par l'import (fenêtre 24/72/168 h), au niveau total uniquement. */
function precomputedPickup(rows: ReservationSnapshotRow[], window: PickupWindowKey, asOfMs: number, maxAgeHours: number): { value: number; snapshotAt: string } | null {
  const hours = PICKUP_WINDOW_DAYS[window] * 24;
  const candidates = rows.filter((r) => Number(r.pickup_window_hours) === hours && !r.segment && !r.channel);
  const latest = latestKnown(candidates, (r) => r.snapshot_at, asOfMs);
  if (!latest) return null;
  const age = ageHours(asOfMs, latest.snapshot_at);
  const value = toNumber(latest.net_pickup_rooms);
  if (age === null || age > maxAgeHours || value === null) return null;
  return { value, snapshotAt: latest.snapshot_at };
}

/**
 * Occupation attendue à un délai donné : interpolation linéaire entre les
 * points de la courbe ; valeur du premier point en deçà ; inconnue au-delà du
 * dernier point (le moteur n'extrapole pas).
 */
export function expectedOccupancy(curve: PacePoint[], leadDays: number): number | null {
  if (!curve.length || leadDays < 0) return null;
  if (leadDays <= curve[0].leadDays) return curve[0].expectedOccupancyPct;
  for (let i = 1; i < curve.length; i++) {
    const a = curve[i - 1], b = curve[i];
    if (leadDays <= b.leadDays) {
      return a.expectedOccupancyPct + (leadDays - a.leadDays) / (b.leadDays - a.leadDays) * (b.expectedOccupancyPct - a.expectedOccupancyPct);
    }
  }
  return null;
}

/** Date locale (AAAA-MM-JJ) d'un instant dans un fuseau ; null si le fuseau est inconnu. */
function localDateIn(instantMs: number, timeZone: string): string | null {
  try {
    const parts = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date(instantMs));
    const get = (t: string) => parts.find((p) => p.type === t)?.value;
    return `${get("year")}-${get("month")}-${get("day")}`;
  } catch {
    return null;
  }
}

/**
 * Délai en jours entre la date locale de l'hôtel à `asOf` et la nuitée. Avant v3.5, la date UTC
 * était utilisée : entre minuit et 1 h (2 h l'été) à Paris, le délai était faux d'un jour.
 */
export function leadDaysIn(asOf: string, stayDate: string, timeZone: string | null): number | null {
  if (!timeZone) return calculateLeadDays(asOf, stayDate);
  const asOfMs = ms(asOf);
  const local = asOfMs === null ? null : localDateIn(asOfMs, timeZone);
  if (local === null) return calculateLeadDays(asOf, stayDate);
  return Math.round((Date.parse(`${stayDate}T00:00:00Z`) - Date.parse(`${local}T00:00:00Z`)) / 86_400_000);
}

/**
 * Ce que le moteur sait et ne sait pas pour une cellule (v3.5) : déclaré dans la preuve et
 * affichable tel quel. `maturity` : "cold_start" tant qu'aucune calibration n'est déclarée.
 */
export function knowledgeStatement(config: PricingConfig, ctx: {
  leadDays: number | null;
  expNight: ExpectedOtbInput["nights"][number] | null;
  expectedOtb: ExpectedOtbInput | null;
  phantomGuard: Record<string, unknown> | null;
}): { maturity: "cold_start" | "partially_calibrated" | "calibrated"; unknowns: string[] } {
  const unknowns: string[] = [];
  if (!config.calibration) unknowns.push("Poids, seuils et amplitudes non calibrés sur l'historique de l'hôtel : paramétrage de départ.");
  unknowns.push("Élasticité prix inconnue : l'amplitude de la variation est bornée, pas optimisée ; aucun gain de chiffre d'affaires n'est estimé.");
  if (!config.occupancy.paceCurve) {
    unknowns.push(`Pas de courbe de montée en charge : l'occupation n'est interprétée qu'à J-${config.occupancy.rawMaxLeadDays} ou moins.`);
  } else if (config.paceCurveSource !== "calibrated_on_history") {
    unknowns.push("Courbe de montée en charge déclarée par l'hôtel, non mesurée sur son historique.");
  }
  if (!ctx.expectedOtb) {
    unknowns.push("Annulations futures non estimées : le carnet brut est lu tel quel.");
  } else if (!ctx.expNight) {
    unknowns.push("Carnet attendu indisponible pour cette nuit.");
  } else {
    if (ctx.expNight.roomsWithUnestimatedSlices > 0) unknowns.push(`${ctx.expNight.roomsWithUnestimatedSlices} chambre(s) traversent une tranche de délai sans taux d'annulation mesuré : carnet attendu en plafond.`);
    if (ctx.expectedOtb.perimeter === "partial_source") unknowns.push(`Carnet attendu calculé sur une source partielle (${ctx.expectedOtb.sourceSystem ?? "inconnue"}), pas sur tout l'hôtel.`);
    if (ctx.phantomGuard && ctx.phantomGuard.applied === false) unknowns.push("Carnet attendu calculé sur une autre source que le carnet lu : non appliqué.");
  }
  if (config.compset) unknowns.push("Concurrents complets (sans tarif) non comptés dans la médiane : la tension du marché peut être sous-estimée.");
  const maturity = config.calibration ? "calibrated" : config.paceCurveSource === "calibrated_on_history" ? "partially_calibrated" : "cold_start";
  return { maturity, unknowns };
}

const SIGNAL_LABELS: Record<RoomTypeSignalKey, string> = {
  occupancy: "Occupation", pickup: "Pickup", event: "Événements", compset: "Concurrence", market_demand: "Demande marché",
};

// ---------------------------------------------------------------------------
// Moteur
// ---------------------------------------------------------------------------

export function generateRoomTypeRecommendations(input: EngineInput, config: PricingConfig): CellResult[] {
  const asOfMs = ms(input.asOf);
  if (asOfMs === null) throw new Error("asOf must be an ISO timestamp");
  const allowed = new Set(input.allowedSourceStatuses);
  const isAllowed = (row: { source_status: string }) => allowed.has(row.source_status);
  const cellKey = (roomTypeId: string | null, stayDate: string) => roomTypeId ? `${roomTypeId}|${stayDate}` : null;

  const rateByCell = groupBy(input.rateObservations.filter((r) =>
    isAllowed(r) && r.availability_status === "available" && (toNumber(r.rate_amount) ?? 0) > 0), (r) => cellKey(r.room_type_id, r.stay_date));
  const inventoryByCell = groupBy(input.inventorySnapshots.filter(isAllowed), (r) => cellKey(r.room_type_id, r.stay_date));
  const reservationsByCell = groupBy(input.reservationSnapshots.filter(isAllowed), (r) => cellKey(r.room_type_id, r.stay_date));
  // Carnet de l'hôtel entier (lignes sans typologie) : sert de repli étiqueté « niveau hôtel ».
  const hotelSeries = new Map<string, { rows: ReservationSnapshotRow[]; snapshots: TotalSnapshot[]; latest: TotalSnapshot | null; ambiguousSnapshots: number }>();
  for (const [date, rows] of groupBy(input.reservationSnapshots.filter((r) => isAllowed(r) && !r.room_type_id), (r) => r.stay_date)) {
    const { snapshots, ambiguousSnapshots } = reservationTotalsBySnapshot(rows);
    hotelSeries.set(date, { rows, snapshots, latest: otbAsOf(snapshots, input.asOf, config.maxInventoryAgeHours) as TotalSnapshot | null, ambiguousSnapshots });
  }
  const decisionsByCell = groupBy((input.decisions ?? []).filter((d) => d.recommendation_status !== "pending" && d.decision_at),
    (d) => cellKey(d.room_type_id, d.stay_date));

  const roomCapacities = input.roomTypes.map((rt) => toNumber(rt.rooms_count));
  const allCapacitiesKnown = roomCapacities.every((n) => n !== null);
  const totalRoomTypeCapacity = roomCapacities.reduce<number>((s, n) => s + (n ?? 0), 0);
  const capacityMismatch = input.hotelRoomCount !== null && allCapacitiesKnown && totalRoomTypeCapacity !== input.hotelRoomCount;

  // Concurrence : dernier tarif connu et frais par concurrent et par date.
  const compByDate = new Map<string, Array<{ rate: number; sourceSystem: string | null }>>();
  if (config.compset) {
    const byDate = groupBy(input.competitorRates.filter(isAllowed), (r) => r.stay_date);
    for (const [date, rows] of byDate) {
      const byCompetitor = groupBy(rows, (r) => r.competitor_id);
      const rates: Array<{ rate: number; sourceSystem: string | null }> = [];
      for (const list of byCompetitor.values()) {
        const latest = latestKnown(list, (r) => r.observed_at, asOfMs);
        if (!latest) continue;
        const age = ageHours(asOfMs, latest.observed_at);
        const rate = toNumber(latest.rate_amount);
        if (age !== null && age <= config.maxObservationAgeHours && rate !== null && rate > 0) rates.push({ rate, sourceSystem: latest.source_system ?? null });
      }
      compByDate.set(date, rates);
    }
  }

  const marketByDate = new Map<string, MarketObservationRow>();
  for (const [date, rows] of groupBy(input.marketObservations.filter(isAllowed), (r) => r.stay_date)) {
    const latest = latestKnown(rows, (r) => r.observed_at, asOfMs);
    const age = latest ? ageHours(asOfMs, latest.observed_at) : null;
    if (latest && age !== null && age <= config.maxObservationAgeHours) marketByDate.set(date, latest);
  }

  const expectedByDate = new Map((input.expectedOtb?.nights ?? []).map((n) => [n.stayDate, n]));

  const eventSignals = buildEventSignals(input.eventImpacts, input.dates, input.asOf, config.eventSignal, input.eventWatchReviewedAt ?? null);
  const isFrance = (input.calendar?.country ?? "").toUpperCase() === "FR";

  // Première passe : tarif courant de chaque cellule (sert aussi de référence concurrentielle).
  const currentRate = new Map<string, { rate: number; snapshotAt: string } | null>();
  for (const roomType of input.roomTypes) {
    for (const date of input.dates) {
      const key = `${roomType.id}|${date}`;
      const latest = latestKnown(rateByCell.get(key) ?? [], (r) => r.snapshot_at, asOfMs);
      currentRate.set(key, latest ? { rate: toNumber(latest.rate_amount) as number, snapshotAt: latest.snapshot_at } : null);
    }
  }

  const results: CellResult[] = [];
  for (const roomType of input.roomTypes) {
    for (const stayDate of input.dates) {
      const key = `${roomType.id}|${stayDate}`;
      const rateObs = currentRate.get(key) ?? null;
      if (!rateObs) {
        results.push({ stayDate, roomType, status: "skipped", reason: "base_rate_observation_missing_or_unavailable" });
        continue;
      }
      const rateAge = ageHours(asOfMs, rateObs.snapshotAt);
      if (rateAge === null || rateAge > config.maxRateAgeHours) {
        results.push({ stayDate, roomType, status: "skipped", reason: "stale_base_rate_observation" });
        continue;
      }
      const current = rateObs.rate;
      if (current < config.floor || current > config.ceiling) {
        results.push({ stayDate, roomType, status: "skipped", reason: "current_rate_outside_configured_bounds" });
        continue;
      }
      const lastDecision = latestKnown(decisionsByCell.get(key) ?? [], (d) => d.decision_at as string, asOfMs);
      if (lastDecision && (ms(lastDecision.decision_at) ?? 0) > (ms(rateObs.snapshotAt) ?? 0)) {
        // Une décision a été prise après la dernière observation du tarif : tant que
        // le PMS n'a pas renvoyé le nouveau tarif, reproposer serait du bruit.
        results.push({ stayDate, roomType, status: "skipped", reason: "decision_awaiting_rate_update" });
        continue;
      }

      const leadDays = leadDaysIn(input.asOf, stayDate, input.timeZone ?? null);
      const roomCount = toNumber(roomType.rooms_count);

      // Inventaire PMS
      const inventory = latestKnown(inventoryByCell.get(key) ?? [], (r) => r.snapshot_at, asOfMs);
      const inventoryAge = inventory ? ageHours(asOfMs, inventory.snapshot_at) : null;
      const inventoryFresh = inventoryAge !== null && inventoryAge <= config.maxInventoryAgeHours;
      const roomsAvailablePms = inventoryFresh ? toNumber(inventory!.rooms_available) : null;

      // Carnet de la typologie
      const reservationRows = reservationsByCell.get(key) ?? [];
      const { snapshots: otbSnapshots, ambiguousSnapshots } = reservationTotalsBySnapshot(reservationRows);
      const latestOtb = otbAsOf(otbSnapshots, input.asOf, config.maxInventoryAgeHours) as TotalSnapshot | null;
      const roomsOtb = latestOtb?.roomsOtb ?? null;
      const remainingFromOtb = roomCount !== null && roomsOtb !== null ? roomCount - roomsOtb : null;

      // Carnet supérieur à la capacité : donnée impossible (constaté sur l'export D-EDGE réel du
      // 11/12/2026 : 207 chambres réservées une nuit pour un hôtel de 45). Avant ce garde-fou, le
      // signal d'occupation disparaissait en silence et le moteur proposait une BAISSE sur ces nuits.
      const hotelLevelForOtb = hotelSeries.get(stayDate) ?? null;
      const otbOverCapacity = (roomCount !== null && roomsOtb !== null && roomsOtb > roomCount) ||
        (input.hotelRoomCount !== null && input.hotelRoomCount > 0 && hotelLevelForOtb?.latest != null && hotelLevelForOtb.latest.roomsOtb > input.hotelRoomCount);
      const conflict = capacityMismatch || otbOverCapacity || (roomCount !== null && roomsAvailablePms !== null && remainingFromOtb !== null &&
        (roomsAvailablePms < 0 || roomsAvailablePms > roomCount ||
          Math.abs(roomsAvailablePms - remainingFromOtb) > config.reconciliationToleranceRooms));
      const occFromOtb = roomCount !== null && roomCount > 0 && roomsOtb !== null && roomsOtb <= roomCount ? roomsOtb / roomCount * 100 : null;
      const occFromPms = roomCount !== null && roomCount > 0 && roomsAvailablePms !== null && roomsAvailablePms >= 0 && roomsAvailablePms <= roomCount
        ? (roomCount - roomsAvailablePms) / roomCount * 100 : null;
      let occupancy = conflict ? null : occFromOtb ?? occFromPms;
      const roomsRemaining = conflict ? null : roomsAvailablePms ?? remainingFromOtb;

      // Repli « niveau hôtel » : sans carnet ni inventaire par typologie, le carnet de
      // l'hôtel entier (performance journalière, réservations sans typologie reconnue)
      // reste un signal de demande. Il est étiqueté comme tel, jamais présenté comme
      // l'occupation de la typologie.
      const hotelLevel = hotelSeries.get(stayDate) ?? null;
      let occupancyLevel: "room_type" | "hotel" | null = occupancy === null ? null : "room_type";
      let occupancySnapshot: TotalSnapshot | null = occFromOtb !== null ? latestOtb : null;
      if (occupancy === null && !conflict && config.occupancy.hotelLevelFallback && hotelLevel?.latest && input.hotelRoomCount) {
        const hotelOcc = hotelLevel.latest.roomsOtb <= input.hotelRoomCount ? hotelLevel.latest.roomsOtb / input.hotelRoomCount * 100 : null;
        if (hotelOcc !== null) { occupancy = hotelOcc; occupancyLevel = "hotel"; occupancySnapshot = hotelLevel.latest; }
      }
      const levelLabel = occupancyLevel === "hotel" ? " (hôtel entier, pas de carnet par typologie)" : "";

      const signals = {} as Record<RoomTypeSignalKey, SignalDetail>;
      for (const k of SIGNAL_KEYS) signals[k] = { value: null, weight: config.weights[k], contributionPoints: null, missingReason: null, detail: {} };
      const reasons: string[] = [];

      // Lecture d'une occupation (%) en signal, selon le délai : courbe de montée en charge, ou
      // occupation brute à court délai ; null si le moteur refuse de l'interpréter.
      const occupancyToSignal = (occ: number): number | null => {
        if (leadDays === null || leadDays < 0) return null;
        if (config.occupancy.paceCurve) {
          const e = expectedOccupancy(config.occupancy.paceCurve, leadDays);
          return e === null ? null : clamp(50 + 50 * (occ - e) / config.occupancy.paceScalePoints, 0, 100);
        }
        return leadDays <= config.occupancy.rawMaxLeadDays ? clamp(occ, 0, 100) : null;
      };

      // Signal occupation, rapporté au délai.
      if (occupancy === null) {
        signals.occupancy.missingReason = otbOverCapacity ? "otb_exceeds_capacity" : conflict ? "inventory_reservation_conflict" : "no_fresh_occupancy";
      } else if (leadDays === null || leadDays < 0) {
        signals.occupancy.missingReason = "stay_date_in_past";
      } else if (config.occupancy.paceCurve) {
        const expected = expectedOccupancy(config.occupancy.paceCurve, leadDays);
        if (expected === null) {
          signals.occupancy.missingReason = "lead_time_beyond_pace_curve";
        } else {
          signals.occupancy.value = clamp(50 + 50 * (occupancy - expected) / config.occupancy.paceScalePoints, 0, 100);
          signals.occupancy.detail = { mode: "pace", level: occupancyLevel, occupancyPct: round(occupancy), expectedOccupancyPct: round(expected), leadDays };
          reasons.push(`Occupation ${round(occupancy, 1)} % à J-${leadDays} pour ${round(expected, 1)} % attendus${levelLabel}`);
        }
      } else if (leadDays <= config.occupancy.rawMaxLeadDays) {
        signals.occupancy.value = clamp(occupancy, 0, 100);
        signals.occupancy.detail = { mode: "raw_short_lead", level: occupancyLevel, occupancyPct: round(occupancy), leadDays };
        reasons.push(`Occupation ${round(occupancy, 1)} % à J-${leadDays}${levelLabel}`);
      } else {
        // Une occupation brute de 30 % à J-60 n'est pas un signal de demande faible :
        // sans courbe de montée en charge, le moteur refuse de l'interpréter.
        signals.occupancy.missingReason = "occupancy_not_lead_time_adjusted";
        signals.occupancy.detail = { level: occupancyLevel, occupancyPct: round(occupancy), leadDays };
      }
      if (signals.occupancy.value !== null || occupancy !== null) {
        signals.occupancy.detail = {
          ...signals.occupancy.detail,
          source: occupancySnapshot
            ? { origin: occupancySnapshot.origin, sourceSystem: occupancySnapshot.sourceSystem, snapshotAt: occupancySnapshot.snapshotAt }
            : { origin: "inventory_snapshots", sourceSystem: null, snapshotAt: inventory?.snapshot_at ?? null },
        };
      }

      // Signal pickup : différence de photos horodatées, sinon lignes pré-calculées ;
      // au niveau de la typologie, sinon (repli) au niveau de l'hôtel.
      const computePickups = (snapshots: TotalSnapshot[], rows: ReservationSnapshotRow[], capacity: number | null, level: "room_type" | "hotel") => {
        const pickups: Record<PickupWindowKey, number | null> = { "24h": null, "3d": null, "7d": null };
        const pickupScores: Record<PickupWindowKey, number | null> = { "24h": null, "3d": null, "7d": null };
        const pickupSources: Record<PickupWindowKey, string | null> = { "24h": null, "3d": null, "7d": null };
        const expectedPickupPct: Record<PickupWindowKey, number | null> = { "24h": null, "3d": null, "7d": null };
        let scaleMode: string | null = null;
        let neutral: "pace_curve" | "zero_pickup" = "zero_pickup";
        for (const window of PICKUP_WINDOWS) {
          const fromSnapshots = calculatePickupWindow(snapshots, input.asOf, PICKUP_WINDOW_DAYS[window], config.maxPickupSnapshotAgeHours);
          if (fromSnapshots.netPickupRooms !== null) {
            pickups[window] = fromSnapshots.netPickupRooms;
            const ref = snapshots.find((s) => s.snapshotAt === fromSnapshots.currentSnapshotAt);
            pickupSources[window] = ref?.origin === "reservation_events" ? "reservation_events_snapshot_difference" : "otb_snapshot_difference";
          } else {
            const pre = precomputedPickup(rows, window, asOfMs, config.maxPickupSnapshotAgeHours);
            if (pre) { pickups[window] = pre.value; pickupSources[window] = "imported_window"; }
          }
          const value = pickups[window];
          if (value === null || capacity === null || capacity <= 0) continue;
          // Pickup attendu sur la fenêtre, déduit de la courbe de montée en charge :
          // sans lui, un pickup positif « normal » pousse mécaniquement les prix à la hausse.
          let expectedPct = 0;
          if (config.occupancy.paceCurve && leadDays !== null && leadDays >= 0) {
            const now = expectedOccupancy(config.occupancy.paceCurve, leadDays);
            const before = expectedOccupancy(config.occupancy.paceCurve, leadDays + PICKUP_WINDOW_DAYS[window]);
            if (now === null || before === null) continue;
            expectedPct = Math.max(0, now - before);
            expectedPickupPct[window] = round(expectedPct);
            neutral = "pace_curve";
          }
          if (config.pickup.scalePctOfCapacity) {
            pickupScores[window] = clamp(50 + 50 * (value / capacity * 100 - expectedPct) / config.pickup.scalePctOfCapacity[window], 0, 100);
            scaleMode = level === "hotel" ? "pct_of_hotel_capacity" : "pct_of_room_type_capacity";
          } else if (config.pickup.legacyScaleRooms) {
            // Ancienne échelle en chambres, pensée pour l'hôtel entier : ramenée à la part de la capacité considérée.
            const share = input.hotelRoomCount && input.hotelRoomCount > 0 ? capacity / input.hotelRoomCount : 1;
            const scale = config.pickup.legacyScaleRooms[window] * share;
            if (scale > 0) pickupScores[window] = clamp(50 + 50 * (value - expectedPct / 100 * capacity) / scale, 0, 100);
            scaleMode = level === "hotel" ? "legacy_rooms_hotel" : "legacy_rooms_scaled_to_room_type_share";
          }
        }
        return { pickups, pickupScores, pickupSources, expectedPickupPct, scaleMode, neutral };
      };
      let pickupLevel: "room_type" | "hotel" = "room_type";
      let pk = computePickups(otbSnapshots, reservationRows, roomCount, "room_type");
      const noRoomTypePickup = PICKUP_WINDOWS.every((w) => pk.pickups[w] === null);
      if (noRoomTypePickup && !conflict && config.occupancy.hotelLevelFallback && hotelLevel && input.hotelRoomCount) {
        const hotelPk = computePickups(hotelLevel.snapshots, hotelLevel.rows, input.hotelRoomCount, "hotel");
        if (PICKUP_WINDOWS.some((w) => hotelPk.pickups[w] !== null)) { pk = hotelPk; pickupLevel = "hotel"; }
      }
      const { pickups, pickupScores, pickupSources, expectedPickupPct } = pk;
      if (config.pickup.windowWeights) {
        const ww = config.pickup.windowWeights;
        const used = PICKUP_WINDOWS.filter((w) => pickupScores[w] !== null && ww[w] > 0);
        const wsum = used.reduce((s, w) => s + ww[w], 0);
        if (wsum > 0) {
          signals.pickup.value = used.reduce((s, w) => s + ww[w] * (pickupScores[w] as number), 0) / wsum;
          reasons.push(`Pickup net ${used.map((w) => `${w} ${pickups[w]! >= 0 ? "+" : ""}${pickups[w]}`).join(", ")} chambre(s)${pickupLevel === "hotel" ? " (hôtel entier)" : ""}`);
        }
      }
      if (signals.pickup.value === null && config.weights.pickup > 0) signals.pickup.missingReason = "no_fresh_pickup";
      signals.pickup.detail = {
        level: pickupLevel, pickups, pickupScores, pickupSources, scaleMode: pk.scaleMode, neutral: pk.neutral, expectedPickupPct,
        ambiguousSnapshots: ambiguousSnapshots + (pickupLevel === "hotel" ? hotelLevel?.ambiguousSnapshots ?? 0 : 0),
      };

      // Garde-fou « réservations fantômes » (v3.5) : le carnet attendu (probabilité que chaque
      // réservation aille jusqu'à l'arrivée) borne la lecture du carnet brut. Règle :
      // - le signal d'occupation retenu est la valeur, entre la lecture du carnet brut et celle du
      //   carnet attendu, la plus proche de la neutralité (50) : des réservations qui ne viendront
      //   pas ne peuvent pas justifier une hausse, et un modèle d'annulation encore biaisé ne peut
      //   pas justifier une baisse ;
      // - le pickup brut (qui compte les arrivées et annulations de ces réservations) est ramené
      //   vers 50 au prorata de la fiabilité ;
      // - leur poids dans la couverture est multiplié par la fiabilité = attendu / brut.
      // Ne s'applique que si le carnet attendu porte sur la même source que le carnet lu.
      const expNight = expectedByDate.get(stayDate) ?? null;
      const unguardedSignalValues = Object.fromEntries(SIGNAL_KEYS.map((k) => [k, signals[k].value])) as Record<RoomTypeSignalKey, number | null>;
      const carnetSource = occupancySnapshot?.sourceSystem ?? latestOtb?.sourceSystem ?? hotelLevel?.latest?.sourceSystem ?? null;
      const signalReliability: Partial<Record<RoomTypeSignalKey, number>> = {};
      let phantomGuard: Record<string, unknown> | null = null;
      if (config.hardening.expectedOtbGuard && expNight && input.expectedOtb) {
        const sameSource = !!input.expectedOtb.sourceSystem && !!carnetSource &&
          input.expectedOtb.sourceSystem.toLowerCase() === carnetSource.toLowerCase();
        if (!sameSource) {
          phantomGuard = { applied: false, reason: "expected_otb_other_source", expectedSource: input.expectedOtb.sourceSystem, carnetSource };
        } else if (expNight.rawRoomsOtb > 0) {
          const reliability = clamp(expNight.expectedRoomsOtb / expNight.rawRoomsOtb, 0, 1);
          const before = { occupancy: signals.occupancy.value, pickup: signals.pickup.value };
          if (signals.occupancy.value !== null && occupancy !== null) {
            const sigRaw = signals.occupancy.value;
            const sigExpected = occupancyToSignal(occupancy * reliability);
            if (sigExpected !== null) {
              const lo = Math.min(sigRaw, sigExpected), hi = Math.max(sigRaw, sigExpected);
              signals.occupancy.value = lo <= 50 && hi >= 50 ? 50 : hi < 50 ? hi : lo;
            }
            signalReliability.occupancy = reliability;
          }
          if (signals.pickup.value !== null) {
            signals.pickup.value = 50 + (signals.pickup.value - 50) * reliability;
            signalReliability.pickup = reliability;
          }
          phantomGuard = {
            applied: true, reliability: round(reliability, 3), rawRoomsOtb: expNight.rawRoomsOtb,
            expectedRoomsOtb: expNight.expectedRoomsOtb, standardDeviationRooms: expNight.standardDeviationRooms,
            roomsWithUnestimatedSlices: expNight.roomsWithUnestimatedSlices, perimeter: input.expectedOtb.perimeter,
            method: input.expectedOtb.method, signalsBefore: before,
            signalsAfter: { occupancy: signals.occupancy.value, pickup: signals.pickup.value },
          };
          if (reliability < 0.95) {
            reasons.push(`Carnet attendu ${round(expNight.expectedRoomsOtb, 1)} chambre(s) pour ${expNight.rawRoomsOtb} réservée(s) (fiabilité ${round(reliability * 100, 0)} %) : occupation et pickup lus avec prudence`);
          }
        }
      }

      // Événements : événement validé le plus fort couvrant la nuitée (voir eventSignal.ts).
      const eventNight = eventSignals.byDate.get(stayDate);
      if (eventNight && eventNight.value !== null) {
        signals.event.value = eventNight.value;
        signals.event.detail = eventNight.detail;
        if (eventNight.reason) reasons.push(eventNight.reason);
      } else if (config.weights.event > 0) {
        signals.event.missingReason = eventNight?.missingReason ?? "no_validated_event";
        if (eventNight?.detail && Object.keys(eventNight.detail).length) signals.event.detail = eventNight.detail;
      }

      // Concurrence : comparée au tarif de la typologie de référence, appliquée à toutes les typologies.
      let compsetMedian: number | null = null;
      let compsetGapPct: number | null = null;
      if (config.compset) {
        const compEntries = compByDate.get(stayDate) ?? [];
        const rates = compEntries.map((e) => e.rate);
        compsetMedian = rates.length >= config.compset.minimumHotels ? calculateMedian(rates) : null;
        let referenceRoomType: RoomTypeRow | null = null;
        let referenceRate: number | null = null;
        if (config.compset.referenceRoomTypeCode) {
          referenceRoomType = input.roomTypes.find((rt) => rt.code === config.compset!.referenceRoomTypeCode) ?? null;
          referenceRate = referenceRoomType ? currentRate.get(`${referenceRoomType.id}|${stayDate}`)?.rate ?? null : null;
        } else {
          for (const rt of input.roomTypes) {
            const r = currentRate.get(`${rt.id}|${stayDate}`)?.rate ?? null;
            if (r !== null && (referenceRate === null || r < referenceRate)) { referenceRate = r; referenceRoomType = rt; }
          }
        }
        if (compsetMedian === null) {
          signals.compset.missingReason = rates.length ? "not_enough_competitors" : "no_fresh_competitor_rates";
        } else if (referenceRate === null) {
          signals.compset.missingReason = "no_reference_room_type_rate";
        } else {
          const gapPct = (compsetMedian - referenceRate) / referenceRate * 100;
          compsetGapPct = gapPct;
          signals.compset.value = clamp(50 + 50 * gapPct / config.compset.gapScalePct, 0, 100);
          reasons.push(`Médiane concurrente ${round(compsetMedian)} ${input.currency} vs ${round(referenceRate)} ${input.currency} (${referenceRoomType?.code}), écart ${gapPct >= 0 ? "+" : ""}${round(gapPct, 1)} %`);
        }
        signals.compset.detail = {
          competitorCount: rates.length, median: compsetMedian,
          ratesBySource: compEntries.reduce<Record<string, number>>((acc, e) => { const k = e.sourceSystem ?? "lighthouse"; acc[k] = (acc[k] ?? 0) + 1; return acc; }, {}), referenceRoomTypeCode: referenceRoomType?.code ?? null,
          referenceRate, referenceMode: config.compset.referenceRoomTypeCode ? "configured" : "lowest_room_type_rate",
        };
      }

      // Demande marché
      const market = marketByDate.get(stayDate) ?? null;
      const marketIndex = toNumber(market?.demand_index);
      if (config.marketDemand) {
        if (marketIndex !== null) {
          signals.market_demand.value = clamp(marketIndex, 0, 100);
          reasons.push(`Indice de demande marché ${round(marketIndex, 0)}/100`);
        } else {
          signals.market_demand.missingReason = "no_fresh_market_demand";
        }
        signals.market_demand.detail = market ? { observedAt: market.observed_at, index: marketIndex, sourceSystem: (market.source_system as string | undefined) ?? "lighthouse" } : {};
      }

      // Tarif observé il y a 24 h : la variation maximale est journalière, pas par calcul.
      const dayAgo = latestKnown(rateByCell.get(key) ?? [], (r) => r.snapshot_at, asOfMs - 24 * HOUR_MS);
      const dailyReferenceBar = dayAgo ? toNumber(dayAgo.rate_amount) : null;
      const eventIsAbsenceOnly = (signals.event.detail as { method?: string })?.method === "absence_reviewed_watch";
      const decisionConfig = {
        weights: config.weights,
        thresholds: config.thresholds,
        rateAdjustmentsPct: config.rateAdjustmentsPct,
        floor: config.floor,
        ceiling: config.ceiling,
        maxChangePct: config.maxChangePct,
        minimumSources: config.minimumSources,
        minimumWeightCoveragePct: config.minimumWeightCoveragePct,
        countIndependentFamilies: config.hardening.independentSources === "families",
        scoreShrinkage: config.hardening.scoreShrinkage,
      };
      const decisionInput = {
        currentBar: current,
        inventoryReservationConflict: conflict,
        nonInformativeSignals: (eventIsAbsenceOnly ? ["event"] : []) as RoomTypeSignalKey[],
        dailyReferenceBar,
      };
      let decision = buildRoomTypeRecommendation({
        ...decisionInput,
        signals: Object.fromEntries(SIGNAL_KEYS.map((k) => [k, signals[k].value])) as Record<RoomTypeSignalKey, number | null>,
        signalReliability,
      }, decisionConfig);
      // Le garde-fou ne doit jamais rendre la proposition plus agressive que la lecture brute :
      // ramener le pickup vers 50 peut, par agrégation, faire basculer un maintien en baisse
      // (cas trouvé par le test P12). On retient donc, entre les deux décisions, la moins
      // éloignée du tarif actuel ; des sens opposés donnent un maintien.
      let phantomHeld = false;
      if (phantomGuard?.applied) {
        const unguarded = buildRoomTypeRecommendation({ ...decisionInput, signals: unguardedSignalValues }, decisionConfig);
        const g = decision.deltaAmount, u = unguarded.deltaAmount;
        if (g !== 0 && (u === 0 || Math.sign(g) !== Math.sign(u))) {
          phantomHeld = true;
          decision = { ...decision, sufficient: false, requestedPct: 0, suggestedBar: current, deltaAmount: 0, deltaPct: 0, strategyCode: "HOLD_PHANTOM_BOOKINGS" };
        } else if (Math.abs(u) < Math.abs(g)) {
          decision = { ...decision, requestedPct: unguarded.requestedPct, suggestedBar: unguarded.suggestedBar, deltaAmount: u, deltaPct: unguarded.deltaPct };
        }
        phantomGuard = { ...phantomGuard, unguardedSuggestedBar: unguarded.suggestedBar, heldOppositeDirection: phantomHeld };
      }

      // Pas de baisse « par réflexe » (v3.5) : occupation faible ne veut pas dire prix trop élevé.
      // Si le tarif de référence est déjà sous la médiane concurrente et qu'aucune source externe
      // ne montre un marché faible, une baisse n'est pas étayée : le problème est ailleurs
      // (visibilité, distribution, conditions, contenu). Maintien, arbitrage humain.
      let cutHeldBelowMarket = false;
      if (!config.hardening.allowCutBelowCompsetMedian && decision.deltaAmount < 0 && compsetGapPct !== null && compsetGapPct > 0) {
        const marketWeak = signals.market_demand.value !== null && signals.market_demand.value < config.thresholds.normal;
        if (!marketWeak) {
          cutHeldBelowMarket = true;
          decision = { ...decision, sufficient: false, requestedPct: 0, suggestedBar: current, deltaAmount: 0, deltaPct: 0, strategyCode: "HOLD_CUT_ALREADY_BELOW_MARKET" };
        }
      }
      for (const k of decision.availableSignals) {
        signals[k].contributionPoints = round(config.weights[k] * (signals[k].value as number) / decision.coveredWeight);
      }
      const missing = SIGNAL_KEYS.filter((k) => config.weights[k] > 0 && signals[k].value === null);

      let explanation: string;
      if (phantomHeld) {
        explanation = "MAINTENIR : lu avec le carnet attendu (réservations susceptibles d'être annulées retirées), le signal change de sens par rapport au carnet brut ;" +
          " la donnée ne permet pas de trancher. Arbitrage du revenue manager requis.";
      } else if (cutHeldBelowMarket) {
        explanation = `MAINTENIR : les signaux internes demanderaient une baisse, mais le tarif de référence est déjà ${round(compsetGapPct as number, 1)} % sous la médiane concurrente` +
          ` et aucune source externe ne montre un marché faible${signals.market_demand.value === null ? " (demande marché inconnue)" : ""}.` +
          " Rien ne prouve qu'une baisse remplirait l'hôtel : vérifier visibilité, distribution, conditions et restrictions avant de toucher au prix.";
      } else if (decision.sufficient) {
        const direction = decision.deltaAmount > 0 ? "hausse" : decision.deltaAmount < 0 ? "baisse" : "maintien";
        const capped = decision.requestedPct !== 0 && Math.abs(decision.deltaPct - decision.requestedPct) > 0.01;
        explanation = `${roomType.name} · ${input.ratePlan.code} : ${direction} proposée de ${round(current)} à ${decision.suggestedBar} ${input.currency}` +
          ` (${decision.deltaPct >= 0 ? "+" : ""}${decision.deltaPct} %). Score de demande ${decision.score}/100, niveau ${decision.demandLevel}` +
          `${capped ? `, variation paramétrée ${decision.requestedPct} % bornée par plancher, plafond ou variation maximale` : ""}.` +
          ` Couverture des sources ${decision.confidenceScore} %${missing.length ? ` (manquent : ${missing.map((k) => SIGNAL_LABELS[k]).join(", ")})` : ""}.` +
          " Validation humaine obligatoire.";
      } else if (capacityMismatch) {
        explanation = "MAINTENIR : la somme des capacités des typologies ne correspond pas à la capacité totale de l'hôtel ; aucune variation tarifaire autorisée.";
      } else if (otbOverCapacity) {
        explanation = "MAINTENIR : le carnet de réservations dépasse la capacité de l'hôtel ou de la typologie " +
          "(source partielle traitée comme complète, doublons ou réservations non honorées ?) ; aucune variation tarifaire autorisée tant que la donnée n'est pas corrigée.";
      } else if (conflict) {
        explanation = "MAINTENIR : divergence entre l'inventaire PMS et les chambres OTB du PMS réservation ; aucune variation tarifaire autorisée.";
      } else {
        const familyNote = config.hardening.independentSources === "families"
          ? `, ${decision.independentFamilies.length} famille(s) indépendante(s) (${decision.independentFamilies.join(", ") || "aucune"}) pour ${config.minimumSources} requise(s) ; occupation et pickup viennent du même carnet et comptent pour une`
          : "";
        explanation = `MAINTENIR : couverture des sources ${decision.confidenceScore} % (${decision.availableSignals.length} source(s) exploitable(s)${familyNote}),` +
          ` insuffisante pour justifier une variation.${missing.length ? ` Manquent : ${missing.map((k) => `${SIGNAL_LABELS[k]} (${signals[k].missingReason})`).join(", ")}.` : ""}`;
      }

      const evidence: Record<string, unknown> = {
        engineVersion: ENGINE_VERSION,
        asOf: input.asOf,
        leadDays,
        roomType: { id: roomType.id, code: roomType.code, name: roomType.name, roomsCount: roomCount },
        ratePlan: { id: input.ratePlan.id, code: input.ratePlan.code, name: input.ratePlan.name },
        derivedPlansFollowBaseRules: true,
        hotelRoomCount: input.hotelRoomCount,
        totalRoomTypeCapacity,
        allRoomTypeCountsConfigured: allCapacitiesKnown,
        roomTypeCapacityMismatch: capacityMismatch,
        currentRateObservationAt: rateObs.snapshotAt,
        inventorySnapshotAt: inventory?.snapshot_at ?? null,
        inventoryFresh,
        roomsAvailablePms,
        reservationSnapshotAt: latestOtb?.snapshotAt ?? null,
        reservationSnapshotOrigin: latestOtb ? { origin: latestOtb.origin, sourceSystem: latestOtb.sourceSystem } : null,
        occupancyLevel,
        dataProvenance: input.provenance ?? null,
        roomsOtb,
        remainingFromOtb,
        occupancyFromOtb: occFromOtb,
        occupancyFromPms: occFromPms,
        inventoryReservationConflict: conflict,
        otbExceedsCapacity: otbOverCapacity,
        reconciliationToleranceRooms: config.reconciliationToleranceRooms,
        leadTimeDays: latestOtb?.leadTimeDays ?? null,
        bookedAdr: latestOtb?.bookedAdr ?? null,
        bookedRevenue: latestOtb?.revenueOtb ?? null,
        cancellationCount: latestOtb?.cancellationCount ?? null,
        signals,
        weights: config.weights,
        coveredWeight: decision.coveredWeight,
        totalWeight: decision.totalWeight,
        confidenceIsSourceCoverage: true,
        requestedPct: decision.requestedPct,
        guardrails: { floor: config.floor, ceiling: config.ceiling, maxChangePct: config.maxChangePct, dailyReferenceBar, dailyCapApplied: decision.dailyCapApplied },
        rawScore: decision.rawScore,
        effectiveScore: decision.score,
        contributionsSumTo: "rawScore",
        independentFamilies: decision.independentFamilies,
        hardening: config.hardening,
        phantomGuard,
        phantomHeld,
        cutHeldBelowMarket,
        compsetGapPct: compsetGapPct === null ? null : round(compsetGapPct, 2),
        knowledge: knowledgeStatement(config, { leadDays, expNight, expectedOtb: input.expectedOtb ?? null, phantomGuard }),
        configWarnings: config.configWarnings,
        timeZone: input.timeZone ?? "UTC",
        reasons,
        market: market ?? null,
        eventSignalConfig: config.eventSignal,
        eventsExcluded: eventSignals.excluded.length ? eventSignals.excluded : undefined,
        // Contexte calendaire officiel : informatif, sans poids tant que son effet n'est pas mesuré sur l'historique de l'hôtel.
        calendarContext: isFrance ? { ...calendarContextFor(stayDate, input.calendar?.schoolZone ?? null), weight: 0 } : null,
      };

      results.push({
        stayDate,
        roomType,
        status: "recommendation",
        leadDays,
        currentBar: current,
        decision,
        occupancyPct: occupancy === null ? null : round(occupancy),
        roomsRemaining,
        pickups,
        compsetMedian,
        marketMedian: toNumber(market?.market_median_rate),
        signals,
        reasons,
        explanation,
        evidence,
      });
    }
  }
  return enforceRoomTypeOrder(results, input.currency);
}

/**
 * Garde-fou de hiérarchie entre typologies (v3.3).
 *
 * Pour une même nuit, l'ordre des tarifs actuels entre typologies (Standard < Supérieure
 * < Suite…) est la hiérarchie commerciale observée. Chaque typologie étant recommandée
 * avec ses propres signaux (occupation, pickup), deux propositions indépendantes pouvaient
 * inverser cet ordre (Standard relevée au-dessus d'une Supérieure baissée). Règle : une
 * proposition qui rendrait une typologie au moins aussi chère qu'une typologie
 * aujourd'hui plus chère (ou moins chère qu'une typologie aujourd'hui moins chère) est
 * retenue au tarif actuel, ainsi que la proposition en conflit, jusqu'à ce que plus aucune
 * inversion ne subsiste. Les tarifs actuels étant ordonnés, la boucle se termine toujours.
 * Les typologies à tarif actuel égal ne sont pas ordonnées entre elles. Aucun tarif n'est
 * recalculé : le moteur ne fabrique pas un compromis, il signale le conflit au revenue manager.
 */
function enforceRoomTypeOrder(results: CellResult[], currency: string): CellResult[] {
  const byDate = new Map<string, CellRecommendation[]>();
  for (const cell of results) {
    if (cell.status !== "recommendation") continue;
    const list = byDate.get(cell.stayDate);
    if (list) list.push(cell); else byDate.set(cell.stayDate, [cell]);
  }
  for (const cells of byDate.values()) {
    if (cells.length < 2) continue;
    for (let guard = 0; guard <= cells.length; guard++) {
      let changed = false;
      for (const a of cells) {
        for (const b of cells) {
          if (a.currentBar >= b.currentBar) continue; // a est aujourd'hui strictement moins chère que b
          if (a.decision.suggestedBar < b.decision.suggestedBar) continue;
          for (const [held, other] of [[a, b], [b, a]] as const) {
            if (held.decision.deltaAmount === 0) continue;
            const proposed = held.decision.suggestedBar;
            held.decision = {
              ...held.decision,
              sufficient: false,
              requestedPct: 0,
              suggestedBar: held.currentBar,
              deltaAmount: 0,
              deltaPct: 0,
              strategyCode: "HOLD_ROOM_TYPE_ORDER",
            };
            held.explanation = `MAINTENIR : la proposition ${held.roomType.name} de ${held.currentBar} à ${proposed} ${currency}` +
              ` inverserait la hiérarchie avec ${other.roomType.name} (actuel ${other.currentBar} ${currency},` +
              ` proposé ${other.decision.suggestedBar} ${currency}). Tarif maintenu, arbitrage du revenue manager requis.`;
            held.reasons = [...held.reasons, `Hiérarchie des typologies : conflit avec ${other.roomType.code}`];
            held.evidence = {
              ...held.evidence,
              roomTypeOrder: { heldBecauseOf: other.roomType.code, proposedBeforeGuard: proposed, rule: "current_rate_order_preserved" },
            };
            changed = true;
          }
        }
      }
      if (!changed) break;
    }
  }
  return results;
}
