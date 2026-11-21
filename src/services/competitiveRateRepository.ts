import { Hotel } from '../types';

export type EvolutionHorizon = '1d' | '3d' | '7d' | '14d' | '30d';
export type HorizonDays = 1 | 3 | 7 | 14 | 30;
export type EvolutionDirection = 'hausse' | 'baisse' | 'stabilite' | 'donnee_manquante' | 'indisponible';
export type CompetitiveAvailabilityStatus = 'disponible' | 'epuise' | 'los2' | '1pax' | 'non_disponible';

export interface RateEvolutionMetric {
  horizon: EvolutionHorizon;
  horizonDays: HorizonDays;
  label: string;
  previousRateEur: number | null;
  currentRateEur: number | null;
  deltaEur: number | null;
  deltaPct: number | null;
  direction: EvolutionDirection;
  comparisonSource: 'snapshot_historique' | 'onglet_fichier' | 'aucun';
  previousObservedAt: string | null;
  previousStatusLabel?: string | null;
  previousWasUnavailable?: boolean;
}

export interface ExplicitEvolutionMetaEntry {
  delta: number | null;
  previousRateEur?: number | null;
  previousStatusLabel?: string | null;
  previousWasUnavailable?: boolean;
}

export interface CompetitiveRateSnapshot {
  id: string;
  batchId: string;
  hotelId: string;
  competitorName: string;
  isReferenceHotel: boolean;
  stars?: number;
  stayDate: string; // YYYY-MM-DD
  roomType: string;
  ratePlan: string;
  bookingConditions: string;
  cancellationPolicy: string;
  breakfastIncluded: boolean | null;
  losNights: number;
  occupancyGuests: number;
  pos: string;
  currency: string;
  rateEur: number | null;
  status: CompetitiveAvailabilityStatus;
  statusLabel: string;
  isSoldOut: boolean;
  explicitDeltas?: Partial<Record<EvolutionHorizon, number | null>>;
  explicitEvolutionMeta?: Partial<Record<EvolutionHorizon, ExplicitEvolutionMetaEntry>>;
  parserVersion?: number;
  demandIndex?: number | null;
  lighthouseMedianEur?: number | null;
  sourceProvider: string;
  fileName: string;
  observedAt: string; // ISO
  seriesKey: string;
}

export interface CompetitiveBatchRecord {
  batchId: string;
  hotelId: string;
  fileName: string;
  sourceProvider: string;
  observedAt: string;
  importedAt: string;
  snapshotsCount: number;
  datesCount: number;
  competitorsCount: number;
  dateRange: string;
  roomTypes: string[];
  ratePlans: string[];
  bookingConditions: string[];
  horizonsDetected: EvolutionHorizon[];
}

export interface EnrichedCompetitorObservation {
  competitorName: string;
  stars: number;
  rateEur: number | null;
  status: CompetitiveAvailabilityStatus;
  statusLabel: string;
  isSoldOut: boolean;
  roomType: string;
  ratePlan: string;
  bookingConditions: string;
  cancellationPolicy: string;
  breakfastIncluded: boolean | null;
  losNights: number;
  occupancyGuests: number;
  pos: string;
  observedAt: string;
  fileName: string;
  sourceProvider: string;
  evolutions: Record<EvolutionHorizon, RateEvolutionMetric>;
  hasSignificantVariation: boolean;
  significantHorizon: EvolutionHorizon | null;
}

export interface SignificantVariationItem {
  dateStr: string;
  competitorName: string;
  horizon: EvolutionHorizon;
  horizonLabel: string;
  previousRateEur: number | null;
  currentRateEur: number;
  deltaEur: number;
  deltaPct: number | null;
  direction: 'hausse' | 'baisse';
  roomType: string;
  ratePlan: string;
  bookingConditions: string;
  observedAt: string;
  fileName: string;
}

export interface CentralizedDayMarketSummary {
  dateStr: string;
  hotelId: string;
  hasRealData: boolean;
  lastObservedAt: string | null;
  sourceFileName: string | null;
  sourceProvider: string | null;
  roomType: string;
  ratePlan: string;
  bookingConditions: string;
  demandIndex: number | null;
  lighthouseMedianEur?: number | null;
  referenceHotelName?: string | null;
  referenceHotelRateEur: number | null;
  referenceHotelStatus: CompetitiveAvailabilityStatus;
  referenceHotelStatusLabel?: string | null;
  referenceEvolutions: Record<EvolutionHorizon, RateEvolutionMetric> | null;
  competitors: EnrichedCompetitorObservation[];
  availableCount: number;
  soldOutCount: number;
  totalCompetitorsCount: number;
  medianEur: number | null;
  averageEur: number | null;
  minEur: number | null;
  minCompetitorName: string | null;
  maxEur: number | null;
  maxCompetitorName: string | null;
  pressureScore: number;
  pressureLevel: 'faible' | 'moderee' | 'elevee' | 'critique';
  hikesCount1d: number;
  dropsCount1d: number;
  stableCount1d: number;
  hikesCount7d: number;
  dropsCount7d: number;
  significantMovements: SignificantVariationItem[];
}

export interface CompetitorTrendSummary {
  competitorName: string;
  datesCount: number;
  avgDelta1dEur: number | null;
  avgDelta7dEur: number | null;
  maxDeltaEur: number;
  maxDeltaPct: number | null;
  maxDeltaHorizon: EvolutionHorizon;
  maxDeltaDate?: string;
  previousRateEur?: number | null;
  currentRateEur?: number | null;
}

export interface HighPressurePeriodItem {
  dateStr: string;
  pressureScore: number;
  pressureLevel: 'faible' | 'moderee' | 'elevee' | 'critique';
  soldOutCount: number;
  totalCompetitors: number;
  medianEur: number | null;
  hikesCount7d: number;
}

export interface RepricingOpportunityItem {
  dateStr: string;
  ourRateEur: number;
  marketMedianEur: number;
  gapVsMedianEur: number;
  gapPct: number;
  recommendedAction: string;
  reason: string;
  priority: 'haute' | 'moyenne';
  soldOutCount: number;
  hikesCount: number;
}

export interface CompetitiveIntelligenceInsights {
  hotelId: string;
  hasRealData: boolean;
  totalSnapshots: number;
  totalBatches: number;
  totalDatesCovered: number;
  competitorsTracked: string[];
  roomTypesTracked: string[];
  ratePlansTracked: string[];
  lastObservedAt: string | null;
  lastFileName: string | null;
  activeHorizon: EvolutionHorizon;
  horizonsCoverage: Record<EvolutionHorizon, { availableCount: number; totalCount: number }>;
  competitorsRaising: CompetitorTrendSummary[];
  competitorsLowering: CompetitorTrendSummary[];
  significantVariations: SignificantVariationItem[];
  highPressurePeriods: HighPressurePeriodItem[];
  repricingOpportunities: RepricingOpportunityItem[];
}

export const MIN_PLAUSIBLE_HOTEL_RATE_EUR = 20;

export function isPlausibleCommercialRate(rateEur: number | null | undefined): rateEur is number {
  return (
    typeof rateEur === 'number' &&
    Number.isFinite(rateEur) &&
    Math.round(rateEur) >= MIN_PLAUSIBLE_HOTEL_RATE_EUR
  );
}

export function computeRateVariationMetric(
  previousRateEur: number | null,
  newRateEur: number | null
): { deltaEur: number | null; deltaPct: number | null } {
  if (!isPlausibleCommercialRate(previousRateEur) || !isPlausibleCommercialRate(newRateEur)) {
    return { deltaEur: null, deltaPct: null };
  }
  const ref = Math.round(previousRateEur);
  const curr = Math.round(newRateEur);
  const deltaEur = curr - ref;
  const deltaPct = Math.round(((deltaEur / ref) * 100) * 10) / 10;
  return { deltaEur, deltaPct };
}

const SNAPSHOTS_KEY_PREFIX = 'flowtym_comp_rate_history_v1_';
const BATCHES_KEY_PREFIX = 'flowtym_comp_rate_batches_v1_';
const MAX_SNAPSHOTS_PER_HOTEL = 12000;
const MAX_BATCHES_PER_HOTEL = 50;

const repoMemoryStore = new Map<string, string>();
const daySummaryCache = new Map<string, Map<string, CentralizedDayMarketSummary>>();

export const HORIZON_DEFINITIONS: Array<{
  horizon: EvolutionHorizon;
  days: HorizonDays;
  shortLabel: string;
  label: string;
  minHoursPrior: number;
  maxHoursPrior: number;
}> = [
  { horizon: '1d', days: 1, shortLabel: 'J-1', label: 'Vs veille (J-1)', minHoursPrior: 10, maxHoursPrior: 48 },
  { horizon: '3d', days: 3, shortLabel: 'J-3', label: 'Vs 3 jours (J-3)', minHoursPrior: 48, maxHoursPrior: 108 },
  { horizon: '7d', days: 7, shortLabel: 'J-7', label: 'Vs 7 jours (J-7)', minHoursPrior: 108, maxHoursPrior: 240 },
  { horizon: '14d', days: 14, shortLabel: 'J-14', label: 'Vs 14 jours (J-14)', minHoursPrior: 240, maxHoursPrior: 456 },
  { horizon: '30d', days: 30, shortLabel: 'J-30', label: 'Vs 30 jours (J-30)', minHoursPrior: 528, maxHoursPrior: 960 },
];

function repoGet(key: string): string | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const val = window.localStorage.getItem(key);
      if (val !== null) return val;
    }
  } catch {
    // ignore storage errors
  }
  return repoMemoryStore.get(key) ?? null;
}

function repoSet(key: string, value: string): void {
  repoMemoryStore.set(key, value);
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(key, value);
    }
  } catch {
    // Quota exceeded: fallback to compact memory / trimmed history
  }
}

function repoRemove(key: string): void {
  repoMemoryStore.delete(key);
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.removeItem(key);
    }
  } catch {
    // ignore
  }
}

export function normalizeSeriesToken(value: string | undefined | null, fallback: string): string {
  const cleaned = (value || fallback)
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned || fallback.toLowerCase();
}

export function buildSeriesKey(params: {
  competitorName: string;
  stayDate: string;
  roomType?: string;
  ratePlan?: string;
  bookingConditions?: string;
}): string {
  return [
    normalizeSeriesToken(params.competitorName, 'concurrent'),
    params.stayDate.trim(),
    normalizeSeriesToken(params.roomType, 'classique'),
    normalizeSeriesToken(params.ratePlan, 'bar'),
    normalizeSeriesToken(params.bookingConditions, 'standard'),
  ].join('|');
}

function safeMedian(values: number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 0) {
    return Math.round((sorted[mid - 1] + sorted[mid]) / 2);
  }
  return Math.round(sorted[mid]);
}

function emitRepositoryUpdate(hotelId: string, meta?: Record<string, unknown>): void {
  daySummaryCache.delete(hotelId);
  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent('flowtym:rms-data-updated', {
        detail: {
          hotelId,
          domain: 'compset',
          secondaryDomain: 'lighthouse',
          timestamp: new Date().toISOString(),
          ...meta,
        },
      })
    );
  }
}

export function getCompetitiveSnapshots(hotelId: string = 'hotel-opera'): CompetitiveRateSnapshot[] {
  try {
    const raw = repoGet(`${SNAPSHOTS_KEY_PREFIX}${hotelId}`);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function getCompetitiveBatches(hotelId: string = 'hotel-opera'): CompetitiveBatchRecord[] {
  try {
    const raw = repoGet(`${BATCHES_KEY_PREFIX}${hotelId}`);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveCompetitiveSnapshots(hotelId: string, snapshots: CompetitiveRateSnapshot[]): void {
  // Conserver les relevés les plus récents en priorité tout en préservant l'historique multi-dates
  const sorted = [...snapshots].sort((a, b) => b.observedAt.localeCompare(a.observedAt));
  const bounded = sorted.slice(0, MAX_SNAPSHOTS_PER_HOTEL);
  repoSet(`${SNAPSHOTS_KEY_PREFIX}${hotelId}`, JSON.stringify(bounded));
  daySummaryCache.delete(hotelId);
}

function saveCompetitiveBatches(hotelId: string, batches: CompetitiveBatchRecord[]): void {
  const sorted = [...batches].sort((a, b) => b.observedAt.localeCompare(a.observedAt));
  repoSet(`${BATCHES_KEY_PREFIX}${hotelId}`, JSON.stringify(sorted.slice(0, MAX_BATCHES_PER_HOTEL)));
}

/**
 * Calcule les évolutions J-1 / J-3 / J-7 / J-14 / J-30 à conditions équivalentes
 * (même seriesKey : hôtel concurrent + date de séjour + type de chambre + plan tarifaire + conditions).
 * Ne jamais interpréter une absence de relevé comme une baisse tarifaire ou une indisponibilité.
 */
export function computeRateEvolutionsForSnapshot(
  current: CompetitiveRateSnapshot,
  seriesHistory: CompetitiveRateSnapshot[]
): Record<EvolutionHorizon, RateEvolutionMetric> {
  const currentMs = new Date(current.observedAt).getTime();
  const currentRate =
    current.status === 'disponible' && isPlausibleCommercialRate(current.rateEur)
      ? Math.round(current.rateEur)
      : null;

  const isLegacyUnversioned = !current.parserVersion || current.parserVersion < 2;
  const result = {} as Record<EvolutionHorizon, RateEvolutionMetric>;

  for (const def of HORIZON_DEFINITIONS) {
    // 1. Rechercher le relevé historique le plus proche de J-N (dans la fenêtre tolérée),
    // sans sauter un relevé antérieur épuisé/restreint qui se trouvait plus proche de J-N.
    const targetMs = currentMs - def.days * 86_400_000;
    let bestPrior: CompetitiveRateSnapshot | null = null;
    let bestDistanceMs = Number.POSITIVE_INFINITY;

    for (const candidate of seriesHistory) {
      if (candidate.id === current.id) continue;
      if (candidate.seriesKey !== current.seriesKey) continue;
      const candMs = new Date(candidate.observedAt).getTime();
      if (!Number.isFinite(candMs) || candMs >= currentMs) continue;
      const hoursPrior = (currentMs - candMs) / 3_600_000;
      if (hoursPrior < def.minHoursPrior || hoursPrior > def.maxHoursPrior) continue;

      const distance = Math.abs(candMs - targetMs);
      if (distance < bestDistanceMs) {
        bestDistanceMs = distance;
        bestPrior = candidate;
      }
    }

    if (bestPrior) {
      const priorIsUnavailableStatus =
        bestPrior.status === 'epuise' ||
        bestPrior.status === 'non_disponible' ||
        bestPrior.status === 'los2' ||
        bestPrior.status === '1pax';
      const priorHasValidRate =
        bestPrior.status === 'disponible' && isPlausibleCommercialRate(bestPrior.rateEur);

      if (!priorHasValidRate) {
        result[def.horizon] = {
          horizon: def.horizon,
          horizonDays: def.days,
          label: def.label,
          previousRateEur: null,
          currentRateEur: currentRate !== null ? Math.round(currentRate) : null,
          deltaEur: null,
          deltaPct: null,
          direction:
            priorIsUnavailableStatus ||
            current.status === 'epuise' ||
            current.status === 'non_disponible' ||
            current.status === 'los2' ||
            current.status === '1pax'
              ? 'indisponible'
              : 'donnee_manquante',
          comparisonSource: 'snapshot_historique',
          previousObservedAt: bestPrior.observedAt,
          previousStatusLabel: priorIsUnavailableStatus ? (bestPrior.statusLabel || null) : null,
          previousWasUnavailable: priorIsUnavailableStatus,
        };
        continue;
      }

      const prevRate = Math.round(bestPrior.rateEur as number);
      if (currentRate === null) {
        result[def.horizon] = {
          horizon: def.horizon,
          horizonDays: def.days,
          label: def.label,
          previousRateEur: prevRate,
          currentRateEur: null,
          deltaEur: null,
          deltaPct: null,
          direction:
            current.status === 'epuise' || current.status === 'non_disponible' || current.status === 'los2' || current.status === '1pax'
              ? 'indisponible'
              : 'donnee_manquante',
          comparisonSource: 'snapshot_historique',
          previousObservedAt: bestPrior.observedAt,
          previousStatusLabel: `${prevRate} €`,
          previousWasUnavailable: false,
        };
        continue;
      }

      const currRounded = Math.round(currentRate);
      const deltaEur = currRounded - prevRate;
      const deltaPct = prevRate > 0 ? Math.round((deltaEur / prevRate) * 1000) / 10 : null;
      const direction: EvolutionDirection =
        deltaEur > 0 ? 'hausse' : deltaEur < 0 ? 'baisse' : 'stabilite';

      result[def.horizon] = {
        horizon: def.horizon,
        horizonDays: def.days,
        label: def.label,
        previousRateEur: prevRate,
        currentRateEur: currRounded,
        deltaEur,
        deltaPct,
        direction,
        comparisonSource: 'snapshot_historique',
        previousObservedAt: bestPrior.observedAt,
        previousStatusLabel: `${prevRate} €`,
        previousWasUnavailable: false,
      };
      continue;
    }

    // 2. Repli strict sur les métadonnées & deltas explicites présents dans le fichier source (onglets vs. Hier, vs. 3j, vs. 7j, vs. 14j, vs. 30j)
    const explicitMeta = current.explicitEvolutionMeta?.[def.horizon];
    const rawExplicitDelta =
      explicitMeta?.delta !== undefined ? explicitMeta.delta : current.explicitDeltas?.[def.horizon];

    if (explicitMeta?.previousWasUnavailable) {
      result[def.horizon] = {
        horizon: def.horizon,
        horizonDays: def.days,
        label: def.label,
        previousRateEur: null,
        currentRateEur: currentRate !== null ? Math.round(currentRate) : null,
        deltaEur: null,
        deltaPct: null,
        direction: 'indisponible',
        comparisonSource: 'onglet_fichier',
        previousObservedAt: null,
        previousStatusLabel: explicitMeta.previousStatusLabel ?? null,
        previousWasUnavailable: true,
      };
      continue;
    }

    if (currentRate === null) {
      const prevNumericFromBracket = isPlausibleCommercialRate(explicitMeta?.previousRateEur)
        ? Math.round(explicitMeta!.previousRateEur as number)
        : null;
      result[def.horizon] = {
        horizon: def.horizon,
        horizonDays: def.days,
        label: def.label,
        previousRateEur: prevNumericFromBracket,
        currentRateEur: null,
        deltaEur: null,
        deltaPct: null,
        direction:
          current.status === 'epuise' || current.status === 'non_disponible' || current.status === 'los2' || current.status === '1pax'
            ? 'indisponible'
            : 'donnee_manquante',
        comparisonSource:
          prevNumericFromBracket !== null || explicitMeta?.previousWasUnavailable || Boolean(explicitMeta?.previousStatusLabel)
            ? 'onglet_fichier'
            : 'aucun',
        previousObservedAt: null,
        previousStatusLabel:
          explicitMeta?.previousStatusLabel ?? (prevNumericFromBracket !== null ? `${prevNumericFromBracket} €` : null),
        previousWasUnavailable: false,
      };
      continue;
    }

    if (typeof rawExplicitDelta === 'number' && Number.isFinite(rawExplicitDelta)) {
      const currRounded = Math.round(currentRate);
      const hasRawExplicitPrev =
        typeof explicitMeta?.previousRateEur === 'number' && Number.isFinite(explicitMeta.previousRateEur);
      const explicitPrev = isPlausibleCommercialRate(explicitMeta?.previousRateEur)
        ? Math.round(explicitMeta!.previousRateEur as number)
        : null;
      const rawPrevRate = explicitPrev ?? currRounded - Math.round(rawExplicitDelta);

      // Protection anti-corruption : rejeter les tarifs de référence <= 0, < MIN_PLAUSIBLE_HOTEL_RATE_EUR (ex: 1€ / 1 pax), ou anciens relevés v1 corrompus
      if (
        !isPlausibleCommercialRate(currRounded) ||
        (hasRawExplicitPrev && explicitPrev === null) ||
        !isPlausibleCommercialRate(rawPrevRate) ||
        (isLegacyUnversioned && Math.round(rawExplicitDelta) === currRounded && Math.round(rawExplicitDelta) > 30)
      ) {
        result[def.horizon] = {
          horizon: def.horizon,
          horizonDays: def.days,
          label: def.label,
          previousRateEur: null,
          currentRateEur: isPlausibleCommercialRate(currRounded) ? currRounded : null,
          deltaEur: null,
          deltaPct: null,
          direction: 'donnee_manquante',
          comparisonSource: 'aucun',
          previousObservedAt: null,
        };
        continue;
      }

      const { deltaEur, deltaPct } = computeRateVariationMetric(rawPrevRate, currRounded);
      if (deltaEur === null) {
        result[def.horizon] = {
          horizon: def.horizon,
          horizonDays: def.days,
          label: def.label,
          previousRateEur: null,
          currentRateEur: currRounded,
          deltaEur: null,
          deltaPct: null,
          direction: 'donnee_manquante',
          comparisonSource: 'aucun',
          previousObservedAt: null,
        };
        continue;
      }
      const direction: EvolutionDirection =
        deltaEur > 0 ? 'hausse' : deltaEur < 0 ? 'baisse' : 'stabilite';

      result[def.horizon] = {
        horizon: def.horizon,
        horizonDays: def.days,
        label: def.label,
        previousRateEur: rawPrevRate,
        currentRateEur: currRounded,
        deltaEur,
        deltaPct,
        direction,
        comparisonSource: 'onglet_fichier',
        previousObservedAt: null,
        previousStatusLabel: explicitMeta?.previousStatusLabel ?? `${rawPrevRate} €`,
        previousWasUnavailable: false,
      };
      continue;
    }

    // 3. Donnée historique manquante -> ne jamais simuler ou interpréter comme une baisse
    result[def.horizon] = {
      horizon: def.horizon,
      horizonDays: def.days,
      label: def.label,
      previousRateEur: null,
      currentRateEur: Math.round(currentRate),
      deltaEur: null,
      deltaPct: null,
      direction: 'donnee_manquante',
      comparisonSource: 'aucun',
      previousObservedAt: null,
    };
  }

  return result;
}

/**
 * Enregistre un lot de relevés sans écraser les relevés antérieurs (append-only par horodatage).
 */
export function ingestCompetitiveSnapshots(
  hotelId: string,
  newSnapshots: Array<Omit<CompetitiveRateSnapshot, 'seriesKey'>>,
  batchMeta?: {
    batchId: string;
    fileName: string;
    sourceProvider: string;
    observedAt: string;
    dateRange: string;
    horizonsDetected?: EvolutionHorizon[];
  },
  options?: { silent?: boolean }
): {
  insertedCount: number;
  totalSnapshots: number;
  batchRecord: CompetitiveBatchRecord | null;
} {
  if (!newSnapshots.length) {
    return { insertedCount: 0, totalSnapshots: getCompetitiveSnapshots(hotelId).length, batchRecord: null };
  }

  const existing = getCompetitiveSnapshots(hotelId);
  const byDedupKey = new Map<string, CompetitiveRateSnapshot>();

  for (const snap of existing) {
    const sk = snap.seriesKey || buildSeriesKey(snap);
    const dedup = `${sk}|${snap.observedAt}`;
    byDedupKey.set(dedup, { ...snap, seriesKey: sk });
  }

  let insertedCount = 0;
  const datesSet = new Set<string>();
  const competitorsSet = new Set<string>();
  const roomTypesSet = new Set<string>();
  const ratePlansSet = new Set<string>();
  const conditionsSet = new Set<string>();
  const horizonsDetectedSet = new Set<EvolutionHorizon>(batchMeta?.horizonsDetected || []);

  for (const rawSnap of newSnapshots) {
    const sk = buildSeriesKey(rawSnap);
    const normalized: CompetitiveRateSnapshot = {
      ...rawSnap,
      hotelId,
      seriesKey: sk,
    };
    const dedup = `${sk}|${normalized.observedAt}`;
    if (!byDedupKey.has(dedup)) {
      insertedCount++;
    }
    byDedupKey.set(dedup, normalized);

    datesSet.add(normalized.stayDate);
    if (!normalized.isReferenceHotel) {
      competitorsSet.add(normalized.competitorName);
    }
    roomTypesSet.add(normalized.roomType);
    ratePlansSet.add(normalized.ratePlan);
    conditionsSet.add(normalized.bookingConditions);

    if (normalized.explicitDeltas) {
      (Object.keys(normalized.explicitDeltas) as EvolutionHorizon[]).forEach((h) => {
        if (typeof normalized.explicitDeltas?.[h] === 'number') {
          horizonsDetectedSet.add(h);
        }
      });
    }
  }

  const merged = Array.from(byDedupKey.values());
  saveCompetitiveSnapshots(hotelId, merged);

  let batchRecord: CompetitiveBatchRecord | null = null;
  if (batchMeta) {
    batchRecord = {
      batchId: batchMeta.batchId,
      hotelId,
      fileName: batchMeta.fileName,
      sourceProvider: batchMeta.sourceProvider,
      observedAt: batchMeta.observedAt,
      importedAt: new Date().toISOString(),
      snapshotsCount: newSnapshots.length,
      datesCount: datesSet.size,
      competitorsCount: competitorsSet.size,
      dateRange: batchMeta.dateRange,
      roomTypes: Array.from(roomTypesSet),
      ratePlans: Array.from(ratePlansSet),
      bookingConditions: Array.from(conditionsSet),
      horizonsDetected: Array.from(horizonsDetectedSet),
    };
    const existingBatches = getCompetitiveBatches(hotelId).filter((b) => b.batchId !== batchRecord!.batchId);
    saveCompetitiveBatches(hotelId, [batchRecord, ...existingBatches]);
  }

  if (!options?.silent) {
    emitRepositoryUpdate(hotelId, {
      fileName: batchMeta?.fileName,
      insertedCount,
      totalSnapshots: merged.length,
    });
  } else {
    daySummaryCache.delete(hotelId);
  }

  return {
    insertedCount,
    totalSnapshots: merged.length,
    batchRecord,
  };
}

/**
 * Construit le cache complet des synthèses journalières à partir de l'historique centralisé.
 */
function buildHotelSummaryIndex(hotelId: string): Map<string, CentralizedDayMarketSummary> {
  const cached = daySummaryCache.get(hotelId);
  if (cached) return cached;

  const snapshots = getCompetitiveSnapshots(hotelId);
  const index = new Map<string, CentralizedDayMarketSummary>();
  if (!snapshots.length) {
    daySummaryCache.set(hotelId, index);
    return index;
  }

  // Regrouper par stayDate et par seriesKey pour conserver l'historique de chaque série
  const byStayDate = new Map<string, CompetitiveRateSnapshot[]>();
  const bySeries = new Map<string, CompetitiveRateSnapshot[]>();

  for (const snap of snapshots) {
    if (!byStayDate.has(snap.stayDate)) byStayDate.set(snap.stayDate, []);
    byStayDate.get(snap.stayDate)!.push(snap);

    const sk = snap.seriesKey || buildSeriesKey(snap);
    if (!bySeries.has(sk)) bySeries.set(sk, []);
    bySeries.get(sk)!.push(snap);
  }

  byStayDate.forEach((daySnaps, dateStr) => {
    // Pour chaque concurrent + conditions (seriesKey), sélectionner le relevé le plus récent
    const latestBySeries = new Map<string, CompetitiveRateSnapshot>();
    let lastObservedAt: string | null = null;
    let sourceFileName: string | null = null;
    let sourceProvider: string | null = null;
    let demandIndex: number | null = null;
    let lighthouseMedianEur: number | null = null;

    const sortedDaySnaps = [...daySnaps].sort((a, b) => b.observedAt.localeCompare(a.observedAt));
    for (const s of sortedDaySnaps) {
      if (!lastObservedAt) {
        lastObservedAt = s.observedAt;
        sourceFileName = s.fileName;
        sourceProvider = s.sourceProvider;
      }
      if (demandIndex === null && typeof s.demandIndex === 'number' && Number.isFinite(s.demandIndex)) {
        demandIndex = s.demandIndex;
      }
      if (
        lighthouseMedianEur === null &&
        typeof s.lighthouseMedianEur === 'number' &&
        Number.isFinite(s.lighthouseMedianEur) &&
        s.lighthouseMedianEur > 0
      ) {
        lighthouseMedianEur = Math.round(s.lighthouseMedianEur);
      }
      const sk = s.seriesKey || buildSeriesKey(s);
      if (!latestBySeries.has(sk)) {
        latestBySeries.set(sk, s);
      }
    }

    let referenceSnap: CompetitiveRateSnapshot | null = null;
    const competitorLatestList: CompetitiveRateSnapshot[] = [];

    // Si un concurrent a plusieurs plans/chambres à la même date, conserver chaque série distincte
    latestBySeries.forEach((snap) => {
      if (snap.isReferenceHotel) {
        if (!referenceSnap || snap.observedAt > referenceSnap.observedAt) {
          referenceSnap = snap;
        }
      } else {
        competitorLatestList.push(snap);
      }
    });

    const enrichedCompetitors: EnrichedCompetitorObservation[] = competitorLatestList.map((snap) => {
      const history = bySeries.get(snap.seriesKey) || [snap];
      const evolutions = computeRateEvolutionsForSnapshot(snap, history);
      const validSnapRate =
        snap.status === 'disponible' && isPlausibleCommercialRate(snap.rateEur)
          ? Math.round(snap.rateEur)
          : null;
      const sanitizedStatus: CompetitiveAvailabilityStatus =
        snap.status === 'disponible' && validSnapRate === null ? 'non_disponible' : snap.status;

      let sigHorizon: EvolutionHorizon | null = null;
      let maxAbsPct = 0;
      for (const h of ['1d', '3d', '7d', '14d', '30d'] as EvolutionHorizon[]) {
        const metric = evolutions[h];
        if (
          metric &&
          metric.deltaEur !== null &&
          isPlausibleCommercialRate(metric.previousRateEur) &&
          isPlausibleCommercialRate(metric.currentRateEur)
        ) {
          const absEur = Math.abs(metric.deltaEur);
          const absPct = metric.deltaPct !== null ? Math.abs(metric.deltaPct) : 0;
          if ((absEur >= 15 || absPct >= 8) && absPct >= maxAbsPct) {
            maxAbsPct = absPct;
            sigHorizon = h;
          }
        }
      }

      return {
        competitorName: snap.competitorName,
        stars: snap.stars ?? 4,
        rateEur: validSnapRate,
        status: sanitizedStatus,
        statusLabel:
          sanitizedStatus === 'disponible' && validSnapRate !== null
            ? `${validSnapRate} €`
            : snap.statusLabel || 'N/D',
        isSoldOut: snap.isSoldOut || sanitizedStatus === 'epuise' || sanitizedStatus === 'non_disponible',
        roomType: snap.roomType,
        ratePlan: snap.ratePlan,
        bookingConditions: snap.bookingConditions,
        cancellationPolicy: snap.cancellationPolicy,
        breakfastIncluded: snap.breakfastIncluded,
        losNights: snap.losNights,
        occupancyGuests: snap.occupancyGuests,
        pos: snap.pos,
        observedAt: snap.observedAt,
        fileName: snap.fileName,
        sourceProvider: snap.sourceProvider,
        evolutions,
        hasSignificantVariation: sigHorizon !== null,
        significantHorizon: sigHorizon,
      };
    });

    const availableRates = enrichedCompetitors
      .filter((c) => c.status === 'disponible' && isPlausibleCommercialRate(c.rateEur))
      .map((c) => c.rateEur as number);

    const medianEur = safeMedian(availableRates);
    const averageEur =
      availableRates.length > 0
        ? Math.round(availableRates.reduce((acc, v) => acc + v, 0) / availableRates.length)
        : null;

    let minEur: number | null = null;
    let minCompetitorName: string | null = null;
    let maxEur: number | null = null;
    let maxCompetitorName: string | null = null;
    for (const c of enrichedCompetitors) {
      if (c.status === 'disponible' && isPlausibleCommercialRate(c.rateEur)) {
        if (minEur === null || c.rateEur < minEur) {
          minEur = c.rateEur;
          minCompetitorName = c.competitorName;
        }
        if (maxEur === null || c.rateEur > maxEur) {
          maxEur = c.rateEur;
          maxCompetitorName = c.competitorName;
        }
      }
    }

    const soldOutCount = enrichedCompetitors.filter((c) => c.isSoldOut).length;
    const totalCompetitorsCount = enrichedCompetitors.length;

    const hikesCount1d = enrichedCompetitors.filter((c) => c.evolutions['1d'].direction === 'hausse').length;
    const dropsCount1d = enrichedCompetitors.filter((c) => c.evolutions['1d'].direction === 'baisse').length;
    const stableCount1d = enrichedCompetitors.filter((c) => c.evolutions['1d'].direction === 'stabilite').length;
    const hikesCount7d = enrichedCompetitors.filter((c) => c.evolutions['7d'].direction === 'hausse').length;
    const dropsCount7d = enrichedCompetitors.filter((c) => c.evolutions['7d'].direction === 'baisse').length;

    const soldOutRatio = totalCompetitorsCount > 0 ? soldOutCount / totalCompetitorsCount : 0;
    const hikeRatio = totalCompetitorsCount > 0 ? Math.max(hikesCount1d, hikesCount7d) / totalCompetitorsCount : 0;
    const rawDemandBoost = demandIndex !== null ? Math.max(0, demandIndex - 50) * 0.45 : 0;
    const pressureScore = Math.min(
      100,
      Math.round(soldOutRatio * 62 + hikeRatio * 28 + rawDemandBoost)
    );
    const pressureLevel: CentralizedDayMarketSummary['pressureLevel'] =
      pressureScore >= 75 ? 'critique' : pressureScore >= 52 ? 'elevee' : pressureScore >= 28 ? 'moderee' : 'faible';

    const significantMovements: SignificantVariationItem[] = [];
    for (const c of enrichedCompetitors) {
      if (c.hasSignificantVariation && c.significantHorizon && c.rateEur !== null) {
        const m = c.evolutions[c.significantHorizon];
        if (m.deltaEur !== null && (m.direction === 'hausse' || m.direction === 'baisse')) {
          significantMovements.push({
            dateStr,
            competitorName: c.competitorName,
            horizon: c.significantHorizon,
            horizonLabel: m.label,
            previousRateEur: m.previousRateEur,
            currentRateEur: c.rateEur,
            deltaEur: m.deltaEur,
            deltaPct: m.deltaPct,
            direction: m.direction,
            roomType: c.roomType,
            ratePlan: c.ratePlan,
            bookingConditions: c.bookingConditions,
            observedAt: c.observedAt,
            fileName: c.fileName,
          });
        }
      }
    }

    const refEvolutions = referenceSnap
      ? computeRateEvolutionsForSnapshot(
          referenceSnap,
          bySeries.get((referenceSnap as CompetitiveRateSnapshot).seriesKey) || [referenceSnap]
        )
      : null;

    const primaryComp = enrichedCompetitors[0];

    const refSnapTyped = referenceSnap as CompetitiveRateSnapshot | null;
    const validRefRate =
      refSnapTyped &&
      refSnapTyped.status === 'disponible' &&
      isPlausibleCommercialRate(refSnapTyped.rateEur)
        ? Math.round(refSnapTyped.rateEur)
        : null;

    index.set(dateStr, {
      dateStr,
      hotelId,
      hasRealData: enrichedCompetitors.length > 0,
      lastObservedAt,
      sourceFileName,
      sourceProvider,
      roomType: primaryComp?.roomType || refSnapTyped?.roomType || 'Classique',
      ratePlan: primaryComp?.ratePlan || refSnapTyped?.ratePlan || 'BAR',
      bookingConditions: primaryComp?.bookingConditions || refSnapTyped?.bookingConditions || 'Standard',
      demandIndex,
      lighthouseMedianEur,
      referenceHotelName: refSnapTyped?.competitorName ?? null,
      referenceHotelRateEur: validRefRate,
      referenceHotelStatus: refSnapTyped ? refSnapTyped.status : 'non_disponible',
      referenceHotelStatusLabel: refSnapTyped?.statusLabel ?? null,
      referenceEvolutions: refEvolutions,
      competitors: enrichedCompetitors,
      availableCount: availableRates.length,
      soldOutCount,
      totalCompetitorsCount,
      medianEur,
      averageEur,
      minEur,
      minCompetitorName,
      maxEur,
      maxCompetitorName,
      pressureScore,
      pressureLevel,
      hikesCount1d,
      dropsCount1d,
      stableCount1d,
      hikesCount7d,
      dropsCount7d,
      significantMovements,
    });
  });

  daySummaryCache.set(hotelId, index);
  return index;
}

export function getCentralizedCompetitiveSummaryForDate(
  hotelId: string,
  dateStr: string
): CentralizedDayMarketSummary | null {
  const index = buildHotelSummaryIndex(hotelId);
  return index.get(dateStr) || null;
}

export function getAllCentralizedCompetitiveSummaries(
  hotelId: string = 'hotel-opera'
): CentralizedDayMarketSummary[] {
  const index = buildHotelSummaryIndex(hotelId);
  return Array.from(index.values()).sort((a, b) => a.dateStr.localeCompare(b.dateStr));
}

export function getCompetitiveSnapshotHistoryForSeries(
  hotelId: string,
  stayDate: string,
  competitorName?: string
): CompetitiveRateSnapshot[] {
  const all = getCompetitiveSnapshots(hotelId);
  return all
    .filter((s) => s.stayDate === stayDate && (!competitorName || s.competitorName === competitorName))
    .sort((a, b) => b.observedAt.localeCompare(a.observedAt));
}

/**
 * Calcule l'intelligence concurrentielle transversale pour le Pricing Intelligent et les tableaux de bord.
 */
export function getCompetitiveIntelligenceInsights(
  hotel: Hotel,
  ourRateLookup?: (dateStr: string) => number | null,
  options?: {
    horizon?: EvolutionHorizon;
    startDate?: string;
    endDate?: string;
  }
): CompetitiveIntelligenceInsights {
  const hotelId = hotel.id;
  const snapshots = getCompetitiveSnapshots(hotelId);
  const batches = getCompetitiveBatches(hotelId);
  const allSummaries = getAllCentralizedCompetitiveSummaries(hotelId);
  const summaries =
    options?.startDate || options?.endDate
      ? allSummaries.filter(
          (s) =>
            (!options.startDate || s.dateStr >= options.startDate) &&
            (!options.endDate || s.dateStr <= options.endDate)
        )
      : allSummaries;

  const activeHorizon: EvolutionHorizon = options?.horizon || '1d';

  const competitorsSet = new Set<string>();
  const roomTypesSet = new Set<string>();
  const ratePlansSet = new Set<string>();

  const horizonsCoverage: Record<EvolutionHorizon, { availableCount: number; totalCount: number }> = {
    '1d': { availableCount: 0, totalCount: 0 },
    '3d': { availableCount: 0, totalCount: 0 },
    '7d': { availableCount: 0, totalCount: 0 },
    '14d': { availableCount: 0, totalCount: 0 },
    '30d': { availableCount: 0, totalCount: 0 },
  };

  interface TrendAccumulator {
    dates: Set<string>;
    d1: number[];
    d7: number[];
    extremeDeltaEur: number;
    extremeDeltaPct: number | null;
    extremeHorizon: EvolutionHorizon;
    extremeDate: string;
    previousRateEur: number | null;
    currentRateEur: number | null;
  }

  const raisingAcc = new Map<string, TrendAccumulator>();
  const loweringAcc = new Map<string, TrendAccumulator>();

  const significantVariations: SignificantVariationItem[] = [];
  const highPressurePeriods: HighPressurePeriodItem[] = [];
  const repricingOpportunities: RepricingOpportunityItem[] = [];

  // Déterminer quel horizon analyser pour les cartes Hausse / Baisse
  // Si options.horizon est fourni, on se cale strictement sur cet horizon (cohérence UI garantie),
  // sinon on vérifie d'abord les variations sur l'horizon demandé/1d.
  const targetHorizonsToCheck: EvolutionHorizon[] = options?.horizon
    ? [options.horizon]
    : ['1d', '3d', '7d', '14d', '30d'];

  for (const day of summaries) {
    for (const c of day.competitors) {
      competitorsSet.add(c.competitorName);
      roomTypesSet.add(c.roomType);
      ratePlansSet.add(c.ratePlan);

      for (const h of ['1d', '3d', '7d', '14d', '30d'] as EvolutionHorizon[]) {
        const m = c.evolutions[h];
        horizonsCoverage[h].totalCount++;
        if (
          m.direction !== 'donnee_manquante' &&
          m.direction !== 'indisponible' &&
          m.deltaEur !== null &&
          m.previousRateEur !== null &&
          m.previousRateEur > 0 &&
          m.currentRateEur !== null &&
          m.currentRateEur > 0
        ) {
          horizonsCoverage[h].availableCount++;
        }
      }

      // Ignorer tout relevé dont le tarif actuel est absent, < MIN_PLAUSIBLE_HOTEL_RATE_EUR ou non disponible
      if (c.status !== 'disponible' || !isPlausibleCommercialRate(c.rateEur)) {
        continue;
      }

      const d1 = c.evolutions['1d'].deltaEur;
      const d7 = c.evolutions['7d'].deltaEur;

      let chosenMetric: RateEvolutionMetric | null = null;
      if (options?.horizon) {
        const m = c.evolutions[options.horizon];
        if (
          m &&
          isPlausibleCommercialRate(m.previousRateEur) &&
          isPlausibleCommercialRate(m.currentRateEur)
        ) {
          const exact = computeRateVariationMetric(m.previousRateEur, m.currentRateEur);
          if (exact.deltaEur !== null && exact.deltaEur !== 0) {
            chosenMetric = { ...m, deltaEur: exact.deltaEur, deltaPct: exact.deltaPct };
          }
        }
      } else {
        for (const h of targetHorizonsToCheck) {
          const candidate = c.evolutions[h];
          if (
            candidate &&
            isPlausibleCommercialRate(candidate.previousRateEur) &&
            isPlausibleCommercialRate(candidate.currentRateEur)
          ) {
            const exact = computeRateVariationMetric(candidate.previousRateEur, candidate.currentRateEur);
            if (exact.deltaEur !== null && exact.deltaEur !== 0) {
              if (!chosenMetric || Math.abs(exact.deltaEur) > Math.abs(chosenMetric.deltaEur || 0)) {
                chosenMetric = { ...candidate, deltaEur: exact.deltaEur, deltaPct: exact.deltaPct };
              }
            }
          }
        }
      }

      if (chosenMetric && chosenMetric.deltaEur !== null) {
        const exactDelta = chosenMetric.deltaEur;
        const exactPct = chosenMetric.deltaPct;
        const refEur = chosenMetric.previousRateEur;
        const currEur = chosenMetric.currentRateEur;

        if (exactDelta > 0) {
          const entry: TrendAccumulator = raisingAcc.get(c.competitorName) || {
            dates: new Set<string>(),
            d1: [],
            d7: [],
            extremeDeltaEur: 0,
            extremeDeltaPct: null,
            extremeHorizon: chosenMetric.horizon,
            extremeDate: day.dateStr,
            previousRateEur: refEur,
            currentRateEur: currEur,
          };
          entry.dates.add(day.dateStr);
          if (d1 !== null) entry.d1.push(d1);
          if (d7 !== null) entry.d7.push(d7);
          if (exactDelta > entry.extremeDeltaEur) {
            entry.extremeDeltaEur = exactDelta;
            entry.extremeDeltaPct = exactPct;
            entry.extremeHorizon = chosenMetric.horizon;
            entry.extremeDate = day.dateStr;
            entry.previousRateEur = refEur;
            entry.currentRateEur = currEur;
          }
          raisingAcc.set(c.competitorName, entry);
        } else if (exactDelta < 0) {
          const entry: TrendAccumulator = loweringAcc.get(c.competitorName) || {
            dates: new Set<string>(),
            d1: [],
            d7: [],
            extremeDeltaEur: 0,
            extremeDeltaPct: null,
            extremeHorizon: chosenMetric.horizon,
            extremeDate: day.dateStr,
            previousRateEur: refEur,
            currentRateEur: currEur,
          };
          entry.dates.add(day.dateStr);
          if (d1 !== null) entry.d1.push(d1);
          if (d7 !== null) entry.d7.push(d7);
          if (exactDelta < entry.extremeDeltaEur) {
            entry.extremeDeltaEur = exactDelta;
            entry.extremeDeltaPct = exactPct;
            entry.extremeHorizon = chosenMetric.horizon;
            entry.extremeDate = day.dateStr;
            entry.previousRateEur = refEur;
            entry.currentRateEur = currEur;
          }
          loweringAcc.set(c.competitorName, entry);
        }
      }
    }

    significantVariations.push(...day.significantMovements);

    if (day.pressureScore >= 45 || day.soldOutCount >= 2 || day.hikesCount7d >= 2 || day.hikesCount1d >= 2) {
      highPressurePeriods.push({
        dateStr: day.dateStr,
        pressureScore: day.pressureScore,
        pressureLevel: day.pressureLevel,
        soldOutCount: day.soldOutCount,
        totalCompetitors: day.totalCompetitorsCount,
        medianEur: day.medianEur,
        hikesCount7d: day.hikesCount7d,
      });
    }

    // Opportunités de repositionnement : interdire strictement toute valeur < MIN_PLAUSIBLE_HOTEL_RATE_EUR / manquante / LOS2 / Épuisé
    const lookedUpRate = ourRateLookup ? ourRateLookup(day.dateStr) : undefined;
    const rawOurRate =
      lookedUpRate !== undefined
        ? lookedUpRate
        : day.referenceHotelStatus === 'disponible' && isPlausibleCommercialRate(day.referenceHotelRateEur)
        ? day.referenceHotelRateEur
        : null;

    if (
      isPlausibleCommercialRate(rawOurRate) &&
      isPlausibleCommercialRate(day.medianEur)
    ) {
      const ourRate = Math.round(rawOurRate);
      const marketMedianEur = Math.round(day.medianEur);
      const gap = marketMedianEur - ourRate;
      const gapPct = Math.round(((gap / ourRate) * 100) * 10) / 10;
      const hikes = Math.max(day.hikesCount1d, day.hikesCount7d);
      if (gap >= 12 || (gap >= 6 && (day.soldOutCount >= 1 || hikes >= 2))) {
        repricingOpportunities.push({
          dateStr: day.dateStr,
          ourRateEur: ourRate,
          marketMedianEur,
          gapVsMedianEur: gap,
          gapPct,
          recommendedAction: `Revaloriser de +${Math.min(Math.round(gap * 0.65), 45)} € vers ${Math.round(ourRate + gap * 0.65)} €`,
          reason: `${day.soldOutCount} concurrent(s) épuisé(s), ${hikes} en hausse, médiane marché à ${marketMedianEur} €`,
          priority: gap >= 20 || day.soldOutCount >= 2 ? 'haute' : 'moyenne',
          soldOutCount: day.soldOutCount,
          hikesCount: hikes,
        });
      }
    }
  }

  const avg = (arr: number[]) =>
    arr.length ? Math.round((arr.reduce((a, b) => a + b, 0) / arr.length) * 10) / 10 : null;

  const competitorsRaising: CompetitorTrendSummary[] = Array.from(raisingAcc.entries())
    .map(([competitorName, v]) => ({
      competitorName,
      datesCount: v.dates.size,
      avgDelta1dEur: avg(v.d1),
      avgDelta7dEur: avg(v.d7),
      maxDeltaEur: v.extremeDeltaEur,
      maxDeltaPct: v.extremeDeltaPct,
      maxDeltaHorizon: v.extremeHorizon,
      maxDeltaDate: v.extremeDate,
      previousRateEur: v.previousRateEur,
      currentRateEur: v.currentRateEur,
    }))
    .sort((a, b) => b.maxDeltaEur - a.maxDeltaEur);

  const competitorsLowering: CompetitorTrendSummary[] = Array.from(loweringAcc.entries())
    .map(([competitorName, v]) => ({
      competitorName,
      datesCount: v.dates.size,
      avgDelta1dEur: avg(v.d1),
      avgDelta7dEur: avg(v.d7),
      maxDeltaEur: v.extremeDeltaEur,
      maxDeltaPct: v.extremeDeltaPct,
      maxDeltaHorizon: v.extremeHorizon,
      maxDeltaDate: v.extremeDate,
      previousRateEur: v.previousRateEur,
      currentRateEur: v.currentRateEur,
    }))
    .sort((a, b) => a.maxDeltaEur - b.maxDeltaEur);

  significantVariations.sort((a, b) => Math.abs(b.deltaEur) - Math.abs(a.deltaEur));
  highPressurePeriods.sort((a, b) => b.pressureScore - a.pressureScore);
  repricingOpportunities.sort((a, b) => b.gapVsMedianEur - a.gapVsMedianEur);

  const latestBatch = batches[0] || null;
  const lastObservedAt =
    latestBatch?.observedAt ||
    (snapshots.length > 0 ? [...snapshots].sort((a, b) => b.observedAt.localeCompare(a.observedAt))[0].observedAt : null);

  return {
    hotelId,
    hasRealData: summaries.length > 0,
    totalSnapshots: snapshots.length,
    totalBatches: batches.length,
    totalDatesCovered: summaries.length,
    competitorsTracked: Array.from(competitorsSet),
    roomTypesTracked: Array.from(roomTypesSet),
    ratePlansTracked: Array.from(ratePlansSet),
    lastObservedAt,
    lastFileName: latestBatch?.fileName || summaries[0]?.sourceFileName || null,
    activeHorizon,
    horizonsCoverage,
    competitorsRaising,
    competitorsLowering,
    significantVariations: significantVariations.slice(0, 40),
    highPressurePeriods: highPressurePeriods.slice(0, 20),
    repricingOpportunities: repricingOpportunities.slice(0, 20),
  };
}

export function clearCentralizedCompetitiveRepository(hotelId: string): void {
  repoRemove(`${SNAPSHOTS_KEY_PREFIX}${hotelId}`);
  repoRemove(`${BATCHES_KEY_PREFIX}${hotelId}`);
  daySummaryCache.delete(hotelId);
  emitRepositoryUpdate(hotelId, { cleared: true });
}
