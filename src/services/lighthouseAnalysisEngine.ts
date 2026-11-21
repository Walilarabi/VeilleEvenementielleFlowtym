/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 * 
 * FLOWTYM RMS — MOTEUR D'INTÉGRATION ET D'ANALYSE LIGHTHOUSE RATE INSIGHT
 * Analyse de la demande marché, veille tarifaire concurrentielle et évolutions des prix
 * Conforme aux 5 onglets de l'export Lighthouse :
 * 1. Aperçu
 * 2. Tarifs
 * 3. vs. Hier
 * 4. vs. 3 jours
 * 5. vs. 7 jours
 *
 * Hôtel de référence : Grand Hôtel Folkestone Opéra (4★)
 * Source : Booking.com · Devise : EUR · LOS : 1 nuit · 2 guests · Primary Compset
 */

import * as XLSX from 'xlsx';
import { Hotel } from '../types';
import { getTodayIsoDate } from '../utils/eventFilterUtils';
import { CompetitorProfileConfig, buildDefaultCompSetForHotel, getHotelRMSConfig } from './rmsSettingsService';
import {
  CompetitiveRateSnapshot,
  EvolutionHorizon,
  ExplicitEvolutionMetaEntry,
  RateEvolutionMetric,
  MIN_PLAUSIBLE_HOTEL_RATE_EUR,
  isPlausibleCommercialRate,
  ingestCompetitiveSnapshots,
  clearCentralizedCompetitiveRepository,
  getAllCentralizedCompetitiveSummaries,
  getCompetitiveBatches,
} from './competitiveRateRepository';

export type MarketDemandLevelCategory = 'faible' | 'moderee' | 'forte' | 'tres_forte';

export interface MarketDemandThresholds {
  faibleMax: number;    // < 40
  modereeMax: number;   // 40 - 69
  forteMax: number;     // 70 - 84
  tresForteMin: number; // >= 85
}

export const DEFAULT_DEMAND_THRESHOLDS: MarketDemandThresholds = {
  faibleMax: 39,
  modereeMax: 69,
  forteMax: 84,
  tresForteMin: 85,
};

export type HotelAvailabilityStatus = 'disponible' | 'epuise' | 'los2' | '1pax' | 'non_disponible';

export interface CompetitorRateRecord {
  id: string;
  name: string;
  stars: number;
  rate: number | null; // null if sold-out or unavailable (NEVER 0)
  status: HotelAvailabilityStatus;
  statusLabel: string;
  gapVsFolkestoneEur: number | null;
  evolution1d: number | null; // vs. Hier
  evolution3d: number | null; // vs. 3 jours
  evolution7d: number | null; // vs. 7 jours
  evolution14d?: number | null; // vs. 14 jours
  evolution30d?: number | null; // vs. 30 jours
  explicitEvolutionMeta?: Partial<Record<EvolutionHorizon, ExplicitEvolutionMetaEntry>>;
  evolutions?: Record<EvolutionHorizon, RateEvolutionMetric>;
  roomType?: string;
  ratePlan?: string;
  bookingConditions?: string;
  cancellationPolicy?: string;
  breakfastIncluded?: boolean | null;
  losNights?: number;
  occupancyGuests?: number;
  observedAt?: string;
}

export interface FolkestoneRateRecord {
  name: string;
  rate: number | null;
  status: HotelAvailabilityStatus;
  statusLabel: string;
  evolution1d: number | null;
  evolution3d: number | null;
  evolution7d: number | null;
  evolution14d?: number | null;
  evolution30d?: number | null;
  explicitEvolutionMeta?: Partial<Record<EvolutionHorizon, ExplicitEvolutionMetaEntry>>;
  evolutions?: Record<EvolutionHorizon, RateEvolutionMetric>;
  gapVsLighthouseMedianEur: number | null;
  gapVsLighthouseMedianPct: number | null;
  gapVsFlowtymMedianEur: number | null;
  gapVsFlowtymMedianPct: number | null;
  rank: number | null;
  totalAvailable: number;
  positioning: 'en_dessous' | 'aligne' | 'au_dessus' | 'non_disponible';
  positioningLabel: string;
}

export interface LighthouseAIRecoveryAlert {
  id: string;
  caseType: 'CAS_1' | 'CAS_2' | 'CAS_3' | 'CAS_4' | 'CAS_5';
  title: string;
  dateStr: string;
  triggerData: string;
  constat: string;
  recommandation: string;
  priority: 'haute' | 'moyenne' | 'critique';
  suggestedActionRate?: number;
}

export interface LighthouseDailyItem {
  id: string;
  dateStr: string; // YYYY-MM-DD
  dayOfWeek: string; // e.g. "Lundi", "Mardi"
  isWeekend: boolean;

  // A. Demande du marché (Aperçu + Tarifs)
  demandIndex: number; // 0-100 (Indice Lighthouse de demande, PAS un taux d'occupation)
  demandIndexFromFile?: number | null; // Valeur brute exacte issue du fichier (null si absente du fichier)
  demandLevel: MarketDemandLevelCategory;
  demandEvolution1d: number | null; // vs hier
  demandEvolution3d: number | null; // vs J-3
  demandEvolution7d: number | null; // vs J-7

  // B. Médianes du marché
  lighthouseMedianEur: number; // Médiane officielle fournie par Lighthouse (Aperçu)
  flowtymMedianEur: number;    // Médiane recalculée Flowtym (exclut Folkestone, indispos et non-numériques)
  medianGapEur: number;        // flowtymMedianEur - lighthouseMedianEur
  medianGapPct: number;

  // C. Mon Hôtel : Folkestone Opéra (Hôtel de référence)
  folkestone: FolkestoneRateRecord;

  // D. Tarif de chaque hôtel concurrent (Onglet Tarifs)
  competitors: CompetitorRateRecord[];

  // Indicateurs synthétiques du compset pour cette date
  compsetAverage: number;
  minCompRate: number | null;
  minCompHotelName: string | null;
  maxCompRate: number | null;
  maxCompHotelName: string | null;
  totalAvailableHotels: number;
  totalSoldOutHotels: number;

  // Dynamique concurrentielle
  increasedCount1d: number;
  decreasedCount1d: number;
  stableCount1d: number;
  increasedCount7d: number;
  decreasedCount7d: number;
  increasedCount14d?: number;
  decreasedCount14d?: number;
  increasedCount30d?: number;
  decreasedCount30d?: number;
  maxIncrease7d: { hotelName: string; amount: number } | null;
  maxDecrease7d: { hotelName: string; amount: number } | null;

  // Traçabilité du relevé centralisé
  observedAt?: string;
  sourceFileName?: string;
  sourceProvider?: string;
  roomType?: string;
  ratePlan?: string;
  bookingConditions?: string;

  // Alertes & Recommandations IA
  aiAlerts: LighthouseAIRecoveryAlert[];
}

export interface LighthouseExtractionMetadata {
  id: string;
  fileName: string;
  extractedAt: string;
  observedAtIso?: string;
  sourceChannel: string; // "Booking.com"
  currency: string; // "EUR"
  los: string; // "1 nuit"
  occupancy: string; // "2 personnes"
  roomType?: string;
  ratePlan?: string;
  bookingConditions?: string;
  horizonsDetected?: EvolutionHorizon[];
  compsetName: string; // "Primary Compset"
  referenceHotel: string; // "Folkestone Opéra"
  dateRange: string;
  totalDatesCount: number;
  isCustomUpload: boolean;
}

export interface LighthouseExtractionDataset {
  metadata: LighthouseExtractionMetadata;
  records: LighthouseDailyItem[];
}

export const FOLKESTONE_PRIMARY_COMPSET_NAMES = buildDefaultCompSetForHotel({
  id: 'hotel-opera',
  city: 'Paris',
  baseADR: 260,
})
  .slice(0, 10)
  .map((c) => c.name);

/**
 * Calcul qualitatif du niveau de demande selon les seuils configurables Flowtym
 */
export function getDemandLevelFromIndex(
  index: number,
  thresholds: MarketDemandThresholds = DEFAULT_DEMAND_THRESHOLDS
): MarketDemandLevelCategory {
  if (index >= thresholds.tresForteMin) return 'tres_forte';
  if (index >= thresholds.forteMax - 14) return 'forte';
  if (index >= thresholds.modereeMax - 29) return 'moderee';
  return 'faible';
}

/**
 * Couleurs associées aux niveaux de demande Flowtym
 */
export function getDemandColor(level: MarketDemandLevelCategory): {
  bg: string;
  text: string;
  border: string;
  dot: string;
} {
  switch (level) {
    case 'faible':
      return {
        bg: 'bg-emerald-50 dark:bg-emerald-950/50',
        text: 'text-emerald-700 dark:text-emerald-300',
        border: 'border-emerald-200 dark:border-emerald-800/70',
        dot: 'bg-emerald-500',
      };
    case 'moderee':
      return {
        bg: 'bg-amber-50 dark:bg-amber-950/50',
        text: 'text-amber-700 dark:text-amber-300',
        border: 'border-amber-200 dark:border-amber-800/70',
        dot: 'bg-amber-500',
      };
    case 'forte':
      return {
        bg: 'bg-orange-50 dark:bg-orange-950/50',
        text: 'text-orange-700 dark:text-orange-300',
        border: 'border-orange-200 dark:border-orange-800/70',
        dot: 'bg-orange-500',
      };
    case 'tres_forte':
      return {
        bg: 'bg-rose-50 dark:bg-rose-950/50',
        text: 'text-rose-700 dark:text-rose-300',
        border: 'border-rose-200 dark:border-rose-800/70',
        dot: 'bg-rose-500',
      };
  }
}

/**
 * Calcul strict de la médiane recalculée par Flowtym :
 * - Exclut Folkestone Opéra
 * - Exclut les hôtels indisponibles / épuisés
 * - Exclut les valeurs non numériques
 * - Utilise uniquement les tarifs comparables disponibles
 */
export function calculateFlowtymMedian(competitors: CompetitorRateRecord[]): number {
  const validRates = competitors
    .filter((c) => c.status === 'disponible' && typeof c.rate === 'number' && c.rate > 0)
    .map((c) => c.rate as number);

  if (validRates.length === 0) return 0;

  validRates.sort((a, b) => a - b);
  const mid = Math.floor(validRates.length / 2);

  if (validRates.length % 2 !== 0) {
    return validRates[mid];
  } else {
    return Math.round((validRates[mid - 1] + validRates[mid]) / 2);
  }
}

/**
 * Générateur de recommandations IA selon les 5 cas définis par les règles de Revenue Management
 */
export function generateLighthouseAIAlerts(
  dateStr: string,
  demandIndex: number,
  demandLevel: MarketDemandLevelCategory,
  folkestoneRate: number | null,
  folkestoneStatus: HotelAvailabilityStatus,
  lighthouseMedian: number,
  flowtymMedian: number,
  competitors: CompetitorRateRecord[],
  increasedCount1d: number,
  decreasedCount1d: number,
  soldOutCount: number
): LighthouseAIRecoveryAlert[] {
  const alerts: LighthouseAIRecoveryAlert[] = [];

  if (folkestoneStatus !== 'disponible' || !folkestoneRate) {
    return alerts;
  }

  const effectiveMedian = flowtymMedian > 0 ? flowtymMedian : lighthouseMedian;
  const gapVsMedianEur = folkestoneRate - effectiveMedian;
  const gapVsMedianPct = effectiveMedian > 0 ? (gapVsMedianEur / effectiveMedian) * 100 : 0;

  // CAS 1 : Demande forte et concurrents qui augmentent leurs tarifs
  if ((demandLevel === 'forte' || demandLevel === 'tres_forte') && increasedCount1d >= 2) {
    const suggestedRate = Math.max(folkestoneRate + 25, effectiveMedian);
    alerts.push({
      id: `ai-cas1-${dateStr}`,
      caseType: 'CAS_1',
      title: 'Forte traction marché & hausse tarifaire compset',
      dateStr,
      triggerData: `Demande marché ${demandIndex}% (${demandLevel.toUpperCase()}) · ${increasedCount1d} concurrents en hausse sur 24h`,
      constat: `La demande du marché s'accélère vigoureusement et au moins ${increasedCount1d} établissements du compset ont relevé leurs prix. Votre tarif actuel (${folkestoneRate}€) risque d'être capté trop rapidement.`,
      recommandation: `Étudier une augmentation tarifaire de +${suggestedRate - folkestoneRate}€ pour porter le tarif BAR à ${suggestedRate}€ et imposer un Min Stay 2 nuits.`,
      priority: demandLevel === 'tres_forte' ? 'critique' : 'haute',
      suggestedActionRate: suggestedRate,
    });
  }

  // CAS 2 : Demande faible et concurrents qui diminuent leurs tarifs
  if (demandLevel === 'faible' && decreasedCount1d >= 2) {
    const suggestedRate = Math.max(180, Math.min(folkestoneRate - 15, effectiveMedian));
    alerts.push({
      id: `ai-cas2-${dateStr}`,
      caseType: 'CAS_2',
      title: 'Ralentissement de la demande & baisse compset',
      dateStr,
      triggerData: `Demande faible (${demandIndex}%) · ${decreasedCount1d} concurrents en baisse tarifaire`,
      constat: `Le compset applique des remises tarifaires face à un essoufflement de la demande. Risque avéré de perte de compétitivité et de décrochage sur le canal Booking.com.`,
      recommandation: `Ajuster tactiquement le BAR à ${suggestedRate}€ (${suggestedRate - folkestoneRate}€) pour stimuler le volume et préserver votre part de marché.`,
      priority: 'moyenne',
      suggestedActionRate: suggestedRate,
    });
  }

  // CAS 3 : Folkestone Opéra significativement moins cher que la médiane
  if (gapVsMedianPct <= -8) {
    const suggestedRate = Math.round(effectiveMedian - 5);
    alerts.push({
      id: `ai-cas3-${dateStr}`,
      caseType: 'CAS_3',
      title: 'Sous-valorisation tarifaire détectée',
      dateStr,
      triggerData: `Folkestone à ${folkestoneRate}€ vs Médiane compset à ${effectiveMedian}€ (écart de ${gapVsMedianEur}€, soit ${gapVsMedianPct.toFixed(1)}%)`,
      constat: `Votre établissement se positionne nettement en dessous de la médiane recalculée du compset direct (${effectiveMedian}€). Risque de manque à gagner (RevPAR sous-optimal).`,
      recommandation: `Revaloriser le tarif vers ${suggestedRate}€ (+${suggestedRate - folkestoneRate}€) pour capter la prime de marché tout en restant attractif.`,
      priority: gapVsMedianPct <= -15 ? 'critique' : 'haute',
      suggestedActionRate: suggestedRate,
    });
  }

  // CAS 4 : Folkestone Opéra significativement plus cher que la médiane
  if (gapVsMedianPct >= 12 && demandLevel !== 'tres_forte') {
    alerts.push({
      id: `ai-cas4-${dateStr}`,
      caseType: 'CAS_4',
      title: 'Sur-tarification vs. Médiane du compset',
      dateStr,
      triggerData: `Folkestone à ${folkestoneRate}€ vs Médiane à ${effectiveMedian}€ (+${gapVsMedianEur}€ / +${gapVsMedianPct.toFixed(1)}%) avec demande ${demandLevel}`,
      constat: `Votre tarif dépasse la médiane compset de +${gapVsMedianPct.toFixed(1)}% alors que la pression de marché n'est pas exceptionnelle. Risque de ralentissement brutal du pickup.`,
      recommandation: `Vérifier si le taux d'occupation On The Books justifie cette prime ou réaligner à ${effectiveMedian + 10}€ pour sécuriser les réservations.`,
      priority: 'moyenne',
      suggestedActionRate: effectiveMedian + 10,
    });
  }

  // CAS 5 : Plusieurs concurrents affichent "Épuisé"
  if (soldOutCount >= 2) {
    const suggestedRate = folkestoneRate + 45;
    alerts.push({
      id: `ai-cas5-${dateStr}`,
      caseType: 'CAS_5',
      title: 'Tension sur l’offre : multiples concurrents complets',
      dateStr,
      triggerData: `${soldOutCount} hôtels concurrents complets ("Épuisé") sur la date`,
      constat: `Forte compression de l'offre d'hébergement dans le quartier Opéra (${soldOutCount} concurrents sold out). L'élasticité-prix devient très faible.`,
      recommandation: `Action immédiate : Augmenter le tarif BAR de +45€ (${suggestedRate}€), fermer les tarifs remisés non annulables et imposer un Min Stay 2 ou 3 nuits.`,
      priority: 'critique',
      suggestedActionRate: suggestedRate,
    });
  }

  return alerts;
}

/**
 * Création du jeu de données déterministe et réaliste pour l'établissement actif
 * Couvre 60 dates consécutives (du 10 novembre 2026 au 8 janvier 2027) avec panel jusqu'à 10 concurrents
 */
export function createDefaultLighthouseDataset(
  hotel?: Hotel,
  compSetOverride?: CompetitorProfileConfig[]
): LighthouseExtractionDataset {
  const records: LighthouseDailyItem[] = [];
  const todayStr = getTodayIsoDate();
  const baseDate = new Date(`${todayStr}T12:00:00Z`);
  const totalDays = 60;
  const frenchDays = ['Dimanche', 'Lundi', 'Mardi', 'Mercredi', 'Jeudi', 'Vendredi', 'Samedi'];

  const hotelName = hotel?.name || 'Grand Hôtel Folkestone Opéra';
  const hotelBaseAdr = hotel?.baseADR || 260;
  const activeSpecs =
    compSetOverride && compSetOverride.length > 0
      ? compSetOverride.filter((c) => c.isActive).slice(0, 10)
      : hotel
      ? getHotelRMSConfig(hotel).compSet.filter((c) => c.isActive).slice(0, 10)
      : buildDefaultCompSetForHotel({ id: 'hotel-opera', city: 'Paris', baseADR: 260 }).slice(0, 10);

  for (let i = 0; i < totalDays; i++) {
    const curDate = new Date(baseDate);
    curDate.setUTCDate(baseDate.getUTCDate() + i);
    const dateStr = curDate.toISOString().split('T')[0];
    const dayOfWeek = frenchDays[curDate.getUTCDay()];
    const isWeekend = curDate.getUTCDay() === 5 || curDate.getUTCDay() === 6;

    // Simulation déterministe basée sur les événements saisonniers et locaux
    let demandIndex = 58;
    if (dateStr >= '2026-11-12' && dateStr <= '2026-11-15') {
      demandIndex = 88;
    } else if (dateStr >= '2026-11-23' && dateStr <= '2026-11-26') {
      demandIndex = 95;
    } else if (dateStr >= '2026-12-05' && dateStr <= '2026-12-13') {
      demandIndex = 79;
    } else if (dateStr >= '2026-12-26' && dateStr <= '2027-01-01') {
      demandIndex = dateStr === '2026-12-31' ? 99 : 91;
    } else if (isWeekend) {
      demandIndex = 74;
    } else {
      demandIndex = 54 + ((i * 7) % 20);
    }

    const demandLevel = getDemandLevelFromIndex(demandIndex);

    const demandEvolution1d = demandIndex >= 85 ? +4 : demandIndex <= 45 ? -3 : ((i % 5) - 2);
    const demandEvolution3d = Math.round(demandEvolution1d * 2.2);
    const demandEvolution7d = Math.round(demandEvolution1d * 3.5);

    const demandMultiplier = demandIndex >= 90 ? 1.42 : demandIndex >= 80 ? 1.25 : demandIndex >= 70 ? 1.13 : 1.0;
    const weekendAdd = isWeekend ? Math.round(hotelBaseAdr * 0.09) : 0;

    const isMajorPeak = demandIndex >= 88;

    // Tarif de l'hôtel de référence
    const folkestoneRateVal = Math.round((hotelBaseAdr * 0.92 * demandMultiplier + weekendAdd) / 5) * 5;
    const folkestoneStatus: HotelAvailabilityStatus = 'disponible';
    const folkestoneStatusLabel = `${folkestoneRateVal} €`;

    const folkEvolution1d = isMajorPeak ? +15 : i % 4 === 0 ? -10 : 0;
    const folkEvolution3d = isMajorPeak ? +25 : folkEvolution1d * 2;
    const folkEvolution7d = isMajorPeak ? +50 : folkEvolution1d * 3;

    // Concurrents (jusqu'à 10) avec null strict sur épuisé / non disponible
    const competitors: CompetitorRateRecord[] = activeSpecs.map((cs, idx) => {
      const hash = (i * 7 + idx * 11) % 23;
      const isSoldOut =
        isMajorPeak
          ? dateStr === '2026-12-31' || dateStr === '2026-11-25'
            ? idx % 3 === 0
            : idx === 0 || idx === 3 || (idx === 7 && hash % 2 === 0)
          : demandIndex >= 78 && idx === i % Math.max(1, activeSpecs.length);

      const isUnavailable = !isSoldOut && hash === 21 && idx >= 6;
      const isLOS2 = !isSoldOut && !isUnavailable && isWeekend && idx % 5 === 1;
      const is1Pax = !isSoldOut && !isUnavailable && !isLOS2 && idx % 6 === 4 && i % 9 === 0;

      let status: HotelAvailabilityStatus = 'disponible';
      let statusLabel = '';
      let rate: number | null = null;

      if (isSoldOut) {
        status = 'epuise';
        statusLabel = 'Épuisé';
      } else if (isUnavailable) {
        status = 'non_disponible';
        statusLabel = 'Indisponible';
      } else if (isLOS2) {
        status = 'los2';
        statusLabel = 'LOS2';
        rate = Math.round((cs.baseRateEur * demandMultiplier + weekendAdd) / 5) * 5;
      } else if (is1Pax) {
        status = '1pax';
        statusLabel = '1 pax';
        rate = Math.round((cs.baseRateEur * demandMultiplier - 15) / 5) * 5;
      } else {
        status = 'disponible';
        rate = Math.round((cs.baseRateEur * demandMultiplier + weekendAdd + ((idx % 4) - 1) * 5) / 5) * 5;
        statusLabel = `${rate} €`;
      }

      const evo1d =
        rate === null
          ? null
          : isMajorPeak
          ? +20
          : (idx + i) % 5 === 0
          ? -15
          : idx % 2 === 0
          ? +10
          : 0;
      const evo3d = evo1d !== null ? Math.round(evo1d * 1.8) : null;
      const evo7d = evo1d !== null ? Math.round(evo1d * 3.2) : null;

      const gapVsFolkestoneEur = rate !== null ? rate - folkestoneRateVal : null;

      return {
        id: cs.id || `comp-${idx}`,
        name: cs.name,
        stars: cs.stars,
        rate,
        status,
        statusLabel,
        gapVsFolkestoneEur,
        evolution1d: evo1d,
        evolution3d: evo3d,
        evolution7d: evo7d,
      };
    });

    const availableCompRates = competitors
      .filter((c) => c.status === 'disponible' && c.rate !== null && c.rate > 0)
      .map((c) => c.rate as number);

    const compsetAverage =
      availableCompRates.length > 0
        ? Math.round(availableCompRates.reduce((a, b) => a + b, 0) / availableCompRates.length)
        : 0;

    const minCompRate = availableCompRates.length > 0 ? Math.min(...availableCompRates) : null;
    const minCompHotel = competitors.find((c) => c.rate === minCompRate);
    const minCompHotelName = minCompHotel ? minCompHotel.name : null;

    const maxCompRate = availableCompRates.length > 0 ? Math.max(...availableCompRates) : null;
    const maxCompHotel = competitors.find((c) => c.rate === maxCompRate);
    const maxCompHotelName = maxCompHotel ? maxCompHotel.name : null;

    // 1. Médiane recalculée Flowtym (stricte)
    const flowtymMedianEur = calculateFlowtymMedian(competitors);

    // 2. Médiane Lighthouse officielle (fournie dans l'onglet Aperçu)
    // Parfois légèrement différente car Lighthouse inclut l'hôtel de référence ou d'autres filtres
    const lighthouseMedianEur =
      flowtymMedianEur > 0 ? Math.round((flowtymMedianEur + (i % 3 === 0 ? 5 : i % 4 === 0 ? -5 : 0)) / 5) * 5 : 290;

    const medianGapEur = flowtymMedianEur - lighthouseMedianEur;
    const medianGapPct = lighthouseMedianEur > 0 ? Math.round((medianGapEur / lighthouseMedianEur) * 1000) / 10 : 0;

    // Classement et Positionnement Folkestone
    const allAvailableRates = [folkestoneRateVal, ...availableCompRates].sort((a, b) => a - b);
    const folkRank = allAvailableRates.indexOf(folkestoneRateVal) + 1;
    const totalAvailableHotels = allAvailableRates.length;

    let folkPositioning: 'en_dessous' | 'aligne' | 'au_dessus' = 'aligne';
    let folkPositioningLabel = 'Aligné sur le marché';

    const gapVsLhMedianEur = folkestoneRateVal - lighthouseMedianEur;
    const gapVsLhMedianPct = lighthouseMedianEur > 0 ? (gapVsLhMedianEur / lighthouseMedianEur) * 100 : 0;

    const gapVsFtMedianEur = folkestoneRateVal - flowtymMedianEur;
    const gapVsFtMedianPct = flowtymMedianEur > 0 ? (gapVsFtMedianEur / flowtymMedianEur) * 100 : 0;

    if (gapVsLhMedianPct <= -8 || folkRank === 1) {
      folkPositioning = 'en_dessous';
      folkPositioningLabel = folkRank === 1 ? '1er moins cher (En dessous)' : 'En dessous du marché';
    } else if (gapVsLhMedianPct >= 8 || folkRank === totalAvailableHotels) {
      folkPositioning = 'au_dessus';
      folkPositioningLabel = folkRank === totalAvailableHotels ? 'Le plus cher (Au-dessus)' : 'Au-dessus du marché';
    }

    const folkestone: FolkestoneRateRecord = {
      name: 'Folkestone Opéra',
      rate: folkestoneRateVal,
      status: folkestoneStatus,
      statusLabel: folkestoneStatusLabel,
      evolution1d: folkEvolution1d,
      evolution3d: folkEvolution3d,
      evolution7d: folkEvolution7d,
      gapVsLighthouseMedianEur: gapVsLhMedianEur,
      gapVsLighthouseMedianPct: Math.round(gapVsLhMedianPct * 10) / 10,
      gapVsFlowtymMedianEur: gapVsFtMedianEur,
      gapVsFlowtymMedianPct: Math.round(gapVsFtMedianPct * 10) / 10,
      rank: folkRank,
      totalAvailable: totalAvailableHotels,
      positioning: folkPositioning,
      positioningLabel: folkPositioningLabel,
    };

    // Dynamique concurrentielle
    const increasedCount1d = competitors.filter((c) => c.evolution1d !== null && c.evolution1d > 0).length;
    const decreasedCount1d = competitors.filter((c) => c.evolution1d !== null && c.evolution1d < 0).length;
    const stableCount1d = competitors.filter((c) => c.evolution1d === 0).length;

    const increasedCount7d = competitors.filter((c) => c.evolution7d !== null && c.evolution7d > 0).length;
    const decreasedCount7d = competitors.filter((c) => c.evolution7d !== null && c.evolution7d < 0).length;

    // Plus forte hausse / baisse sur 7j
    let maxIncrease7d: { hotelName: string; amount: number } | null = null;
    let maxDecrease7d: { hotelName: string; amount: number } | null = null;

    competitors.forEach((c) => {
      if (c.evolution7d !== null) {
        if (c.evolution7d > 0 && (!maxIncrease7d || c.evolution7d > maxIncrease7d.amount)) {
          maxIncrease7d = { hotelName: c.name, amount: c.evolution7d };
        }
        if (c.evolution7d < 0 && (!maxDecrease7d || c.evolution7d < maxDecrease7d.amount)) {
          maxDecrease7d = { hotelName: c.name, amount: c.evolution7d };
        }
      }
    });

    const soldOutCount = competitors.filter((c) => c.status === 'epuise' || c.status === 'non_disponible').length;

    // Recommandations IA (CAS 1 à 5)
    const aiAlerts = generateLighthouseAIAlerts(
      dateStr,
      demandIndex,
      demandLevel,
      folkestoneRateVal,
      folkestoneStatus,
      lighthouseMedianEur,
      flowtymMedianEur,
      competitors,
      increasedCount1d,
      decreasedCount1d,
      soldOutCount
    );

    records.push({
      id: `lh-${dateStr}`,
      dateStr,
      dayOfWeek,
      isWeekend,
      demandIndex,
      demandLevel,
      demandEvolution1d,
      demandEvolution3d,
      demandEvolution7d,
      lighthouseMedianEur,
      flowtymMedianEur,
      medianGapEur,
      medianGapPct,
      folkestone: {
        ...folkestone,
        name: hotelName,
      },
      competitors,
      compsetAverage,
      minCompRate,
      minCompHotelName,
      maxCompRate,
      maxCompHotelName,
      totalAvailableHotels,
      totalSoldOutHotels: soldOutCount,
      increasedCount1d,
      decreasedCount1d,
      stableCount1d,
      increasedCount7d,
      decreasedCount7d,
      maxIncrease7d,
      maxDecrease7d,
      aiAlerts,
    });
  }

  const slug = hotelName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  return {
    metadata: {
      id: `ext-default-lh-${hotel?.id || 'opera'}`,
      fileName: `${slug}_bookingdotcom_lowest_los1_2guests.xlsx`,
      extractedAt: '12/11/2026 à 08:30 (Heure de Paris)',
      sourceChannel: 'Booking.com',
      currency: 'EUR',
      los: '1 nuit',
      occupancy: '2 personnes',
      compsetName: `Primary Compset (${activeSpecs.length} concurrents)`,
      referenceHotel: hotelName,
      dateRange: '10/11/2026 — 08/01/2027',
      totalDatesCount: records.length,
      isCustomUpload: false,
    },
    records,
  };
}

/**
 * Générateur officiel du fichier Excel réel à 5 onglets :
 * `folkestone-opéra_bookingdotcom_lowest_los1_2guests.xlsx`
 * Permet au Revenue Manager de télécharger l'export conforme à la spécification Lighthouse
 */
export function exportLighthouseWorkbookToXLSX(
  dataset: LighthouseExtractionDataset = createDefaultLighthouseDataset()
): Uint8Array {
  const wb = XLSX.utils.book_new();
  const refName = dataset.metadata.referenceHotel || 'Folkestone Opéra';
  const compNames =
    dataset.records[0]?.competitors?.length > 0
      ? dataset.records[0].competitors.map((c) => c.name)
      : FOLKESTONE_PRIMARY_COMPSET_NAMES;

  // 1. Onglet Aperçu
  const apercuHeaders = [
    'Date',
    'Demande du marché',
    'Tarif le plus bas, médiane du compset',
    refName,
    'Minimum du compset',
    'Maximum du compset',
    'Moyenne du compset',
    'Hôtels disponibles',
    'Hôtels complets',
  ];

  const apercuRows = dataset.records.map((r) => [
    r.dateStr,
    r.demandIndex,
    r.lighthouseMedianEur,
    r.folkestone.rate ?? r.folkestone.statusLabel,
    r.minCompRate ?? 'N/D',
    r.maxCompRate ?? 'N/D',
    r.compsetAverage,
    r.totalAvailableHotels,
    r.totalSoldOutHotels,
  ]);

  const wsApercu = XLSX.utils.aoa_to_sheet([apercuHeaders, ...apercuRows]);
  XLSX.utils.book_append_sheet(wb, wsApercu, 'Aperçu');

  // 2. Onglet Tarifs
  const tarifsHeaders = [
    'Date',
    'Demande du marché',
    refName,
    ...compNames,
  ];

  const tarifsRows = dataset.records.map((r) => {
    return [
      r.dateStr,
      r.demandIndex,
      r.folkestone.rate ?? r.folkestone.statusLabel,
      ...r.competitors.map((c) => (c.status === 'disponible' ? c.rate : c.statusLabel)),
    ];
  });

  const wsTarifs = XLSX.utils.aoa_to_sheet([tarifsHeaders, ...tarifsRows]);
  XLSX.utils.book_append_sheet(wb, wsTarifs, 'Tarifs');

  // 3. Onglet vs. Hier
  const vsHierHeaders = [
    'Date',
    'Demande vs. Hier',
    refName,
    ...compNames,
  ];

  const vsHierRows = dataset.records.map((r) => [
    r.dateStr,
    r.demandEvolution1d !== null ? (r.demandEvolution1d > 0 ? `+${r.demandEvolution1d}` : `${r.demandEvolution1d}`) : '',
    r.folkestone.evolution1d !== null
      ? (r.folkestone.evolution1d > 0 ? `+${r.folkestone.evolution1d}` : `${r.folkestone.evolution1d}`)
      : '',
    ...r.competitors.map((c) =>
      c.evolution1d !== null ? (c.evolution1d > 0 ? `+${c.evolution1d}` : `${c.evolution1d}`) : ''
    ),
  ]);

  const wsVsHier = XLSX.utils.aoa_to_sheet([vsHierHeaders, ...vsHierRows]);
  XLSX.utils.book_append_sheet(wb, wsVsHier, 'vs. Hier');

  // 4. Onglet vs. 3 jours
  const vs3jHeaders = [
    'Date',
    'Demande vs. 3j',
    refName,
    ...compNames,
  ];

  const vs3jRows = dataset.records.map((r) => [
    r.dateStr,
    r.demandEvolution3d !== null ? (r.demandEvolution3d > 0 ? `+${r.demandEvolution3d}` : `${r.demandEvolution3d}`) : '',
    r.folkestone.evolution3d !== null
      ? (r.folkestone.evolution3d > 0 ? `+${r.folkestone.evolution3d}` : `${r.folkestone.evolution3d}`)
      : '',
    ...r.competitors.map((c) =>
      c.evolution3d !== null ? (c.evolution3d > 0 ? `+${c.evolution3d}` : `${c.evolution3d}`) : ''
    ),
  ]);

  const wsVs3j = XLSX.utils.aoa_to_sheet([vs3jHeaders, ...vs3jRows]);
  XLSX.utils.book_append_sheet(wb, wsVs3j, 'vs. 3 jours');

  // 5. Onglet vs. 7 jours
  const vs7jHeaders = [
    'Date',
    'Demande vs. 7j',
    refName,
    ...compNames,
  ];

  const vs7jRows = dataset.records.map((r) => [
    r.dateStr,
    r.demandEvolution7d !== null ? (r.demandEvolution7d > 0 ? `+${r.demandEvolution7d}` : `${r.demandEvolution7d}`) : '',
    r.folkestone.evolution7d !== null
      ? (r.folkestone.evolution7d > 0 ? `+${r.folkestone.evolution7d}` : `${r.folkestone.evolution7d}`)
      : '',
    ...r.competitors.map((c) =>
      c.evolution7d !== null ? (c.evolution7d > 0 ? `+${c.evolution7d}` : `${c.evolution7d}`) : ''
    ),
  ]);

  const wsVs7j = XLSX.utils.aoa_to_sheet([vs7jHeaders, ...vs7jRows]);
  XLSX.utils.book_append_sheet(wb, wsVs7j, 'vs. 7 jours');

  const out = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
  return new Uint8Array(out);
}

const LH_IMPORTED_STORAGE_PREFIX = 'flowtym_lighthouse_imported_v1_';
const lhMemoryStore = new Map<string, string>();

function lhStorageGet(key: string): string | null {
  const mem = lhMemoryStore.get(key);
  if (mem !== undefined) return mem;
  try {
    if (typeof localStorage !== 'undefined') return localStorage.getItem(key);
  } catch {
    // ignore
  }
  return null;
}

function lhStorageSet(key: string, val: string): boolean {
  lhMemoryStore.set(key, val);
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(key, val);
      return true;
    }
  } catch {
    // Quota dépassé sur localStorage : lhMemoryStore reste la source complète en session
  }
  return false;
}

function lhStorageRemove(key: string): void {
  try {
    if (typeof localStorage !== 'undefined') localStorage.removeItem(key);
  } catch {
    // ignore
  }
  lhMemoryStore.delete(key);
}

function buildCompactDatasetForStorage(ds: LighthouseExtractionDataset): LighthouseExtractionDataset {
  return {
    ...ds,
    records: ds.records.map((rec) => ({
      ...rec,
      folkestone: {
        ...rec.folkestone,
        evolutions: undefined,
      },
      competitors: rec.competitors.map((comp) => ({
        ...comp,
        evolutions: undefined,
        explicitEvolutionMeta: undefined,
      })),
    })),
  };
}

/**
 * Reconstruit un jeu de données complet Lighthouse à partir du référentiel centralisé
 * (`competitiveRateRepository` / Supabase `competitive_rate_snapshots`).
 * Utilisé notamment après rechargement/hydratation Supabase ou si le stockage local `lh_imported` a atteint son quota.
 */
export function buildLighthouseDatasetFromCentralRepository(
  hotel?: Hotel,
  thresholds: MarketDemandThresholds = DEFAULT_DEMAND_THRESHOLDS
): LighthouseExtractionDataset | null {
  const hotelId = hotel?.id || 'hotel-opera';
  const summaries = getAllCentralizedCompetitiveSummaries(hotelId);
  if (summaries.length === 0) return null;

  const batches = getCompetitiveBatches(hotelId);
  const latestBatch = batches[0] || null;
  const frenchDays = ['Dimanche', 'Lundi', 'Mardi', 'Mercredi', 'Jeudi', 'Vendredi', 'Samedi'];

  // Collecter l'ordre stable de tous les concurrents réels observés dans le référentiel
  const competitorMetaByName = new Map<string, { name: string; stars: number }>();
  for (const s of summaries) {
    for (const c of s.competitors) {
      const key = c.competitorName.toLowerCase();
      if (!competitorMetaByName.has(key)) {
        competitorMetaByName.set(key, {
          name: c.competitorName,
          stars: c.stars || 4,
        });
      }
    }
  }
  const orderedCompMetas = Array.from(competitorMetaByName.values());

  const refHotelName =
    summaries.find((s) => s.referenceHotelName)?.referenceHotelName ||
    hotel?.name ||
    'Hôtel de Référence';

  const demandValuesList = summaries
    .map((s) => s.demandIndex)
    .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
  const summaryDemandByDate = new Map(summaries.map((s) => [s.dateStr, s.demandIndex]));

  const records: LighthouseDailyItem[] = summaries.map((s) => {
    const dt = new Date(`${s.dateStr}T12:00:00Z`);
    const dayOfWeek = frenchDays[dt.getUTCDay()];
    const isWeekend = dt.getUTCDay() === 5 || dt.getUTCDay() === 6;

    const byCompKey = new Map(
      s.competitors.map((c) => [c.competitorName.toLowerCase(), c])
    );

    const folkRate =
      s.referenceHotelStatus === 'disponible' && isPlausibleCommercialRate(s.referenceHotelRateEur)
        ? Math.round(s.referenceHotelRateEur)
        : null;
    const folkStatus: HotelAvailabilityStatus =
      s.referenceHotelStatus === 'disponible' && folkRate === null
        ? 'non_disponible'
        : s.referenceHotelStatus;
    const folkStatusLabel =
      folkStatus === 'disponible' && folkRate !== null
        ? `${folkRate} €`
        : s.referenceHotelStatusLabel ||
          (folkStatus === 'epuise'
            ? 'Épuisé'
            : folkStatus === 'los2'
            ? 'LOS2'
            : folkStatus === '1pax'
            ? '1 pax'
            : 'N/D');

    const competitors: CompetitorRateRecord[] = orderedCompMetas.map((meta, idx) => {
      const found = byCompKey.get(meta.name.toLowerCase());
      if (!found) {
        return {
          id: `comp-central-${idx}`,
          name: meta.name,
          stars: meta.stars,
          rate: null,
          status: 'non_disponible',
          statusLabel: 'N/D',
          gapVsFolkestoneEur: null,
          evolution1d: null,
          evolution3d: null,
          evolution7d: null,
          evolution14d: null,
          evolution30d: null,
        };
      }

      const compRate =
        found.status === 'disponible' && isPlausibleCommercialRate(found.rateEur)
          ? Math.round(found.rateEur)
          : null;
      const compStatus: HotelAvailabilityStatus =
        found.status === 'disponible' && compRate === null ? 'non_disponible' : found.status;
      const compLabel =
        compStatus === 'disponible' && compRate !== null
          ? `${compRate} €`
          : found.statusLabel || 'N/D';

      return {
        id: `comp-central-${idx}`,
        name: found.competitorName,
        stars: found.stars ?? meta.stars,
        rate: compRate,
        status: compStatus,
        statusLabel: compLabel,
        gapVsFolkestoneEur: compRate !== null && folkRate !== null ? compRate - folkRate : null,
        evolution1d: found.evolutions['1d']?.deltaEur ?? null,
        evolution3d: found.evolutions['3d']?.deltaEur ?? null,
        evolution7d: found.evolutions['7d']?.deltaEur ?? null,
        evolution14d: found.evolutions['14d']?.deltaEur ?? null,
        evolution30d: found.evolutions['30d']?.deltaEur ?? null,
        evolutions: found.evolutions,
        roomType: found.roomType,
        ratePlan: found.ratePlan,
        bookingConditions: found.bookingConditions,
        cancellationPolicy: found.cancellationPolicy,
        breakfastIncluded: found.breakfastIncluded,
        losNights: found.losNights,
        occupancyGuests: found.occupancyGuests,
        observedAt: found.observedAt,
      };
    });

    const flowtymMedianEur = calculateFlowtymMedian(competitors);
    const lighthouseMedianEur =
      typeof s.lighthouseMedianEur === 'number' && s.lighthouseMedianEur > 0
        ? Math.round(s.lighthouseMedianEur)
        : flowtymMedianEur;
    const medianGapEur = flowtymMedianEur - lighthouseMedianEur;
    const medianGapPct =
      lighthouseMedianEur > 0 ? Math.round((medianGapEur / lighthouseMedianEur) * 1000) / 10 : 0;

    const availableCompRates = competitors
      .filter((c) => c.status === 'disponible' && isPlausibleCommercialRate(c.rate))
      .map((c) => c.rate as number);

    const compsetAverage =
      availableCompRates.length > 0
        ? Math.round(availableCompRates.reduce((a, b) => a + b, 0) / availableCompRates.length)
        : 0;

    const minCompRate = availableCompRates.length > 0 ? Math.min(...availableCompRates) : null;
    const minCompHotelName =
      minCompRate !== null ? competitors.find((c) => c.rate === minCompRate)?.name || null : null;
    const maxCompRate = availableCompRates.length > 0 ? Math.max(...availableCompRates) : null;
    const maxCompHotelName =
      maxCompRate !== null ? competitors.find((c) => c.rate === maxCompRate)?.name || null : null;

    const allAvailableRates =
      folkRate !== null
        ? [folkRate, ...availableCompRates].sort((a, b) => a - b)
        : [...availableCompRates].sort((a, b) => a - b);
    const folkRank = folkRate !== null ? allAvailableRates.indexOf(folkRate) + 1 : null;
    const totalAvailableHotels = allAvailableRates.length;

    const baselineMedian = lighthouseMedianEur > 0 ? lighthouseMedianEur : flowtymMedianEur;
    let folkPositioning: 'en_dessous' | 'aligne' | 'au_dessus' | 'non_disponible' = 'non_disponible';
    let folkPositioningLabel = 'Non disponible';
    if (folkRate !== null && baselineMedian > 0) {
      const gapPct = ((folkRate - baselineMedian) / baselineMedian) * 100;
      if (gapPct <= -8 || folkRank === 1) {
        folkPositioning = 'en_dessous';
        folkPositioningLabel = folkRank === 1 ? '1er moins cher (En dessous)' : 'En dessous du marché';
      } else if (gapPct >= 8 || folkRank === totalAvailableHotels) {
        folkPositioning = 'au_dessus';
        folkPositioningLabel = folkRank === totalAvailableHotels ? 'Le plus cher (Au-dessus)' : 'Au-dessus du marché';
      } else {
        folkPositioning = 'aligne';
        folkPositioningLabel = 'Aligné sur le marché';
      }
    }

    const soldOutCount = competitors.filter((c) => c.status === 'epuise' || c.status === 'non_disponible').length;
    const demandIndex =
      typeof s.demandIndex === 'number' && Number.isFinite(s.demandIndex) ? s.demandIndex : 0;
    const demandLevel = getDemandLevelFromIndex(demandIndex, thresholds);

    // Variation de demande vs date précédente présente dans le fichier si disponible
    const prevDate1d = new Date(dt.getTime() - 86_400_000).toISOString().split('T')[0];
    const prevDem1d = summaryDemandByDate.get(prevDate1d);
    const demandEvolution1d =
      s.demandIndex !== null && prevDem1d !== null && prevDem1d !== undefined
        ? Math.round((s.demandIndex - prevDem1d) * 10) / 10
        : null;

    const increasedCount1d = competitors.filter((c) => c.evolution1d !== null && c.evolution1d > 0).length;
    const decreasedCount1d = competitors.filter((c) => c.evolution1d !== null && c.evolution1d < 0).length;
    const stableCount1d = competitors.filter((c) => c.evolution1d === 0).length;
    const increasedCount7d = competitors.filter((c) => c.evolution7d !== null && c.evolution7d > 0).length;
    const decreasedCount7d = competitors.filter((c) => c.evolution7d !== null && c.evolution7d < 0).length;
    const increasedCount14d = competitors.filter((c) => (c.evolution14d ?? null) !== null && (c.evolution14d as number) > 0).length;
    const decreasedCount14d = competitors.filter((c) => (c.evolution14d ?? null) !== null && (c.evolution14d as number) < 0).length;
    const increasedCount30d = competitors.filter((c) => (c.evolution30d ?? null) !== null && (c.evolution30d as number) > 0).length;
    const decreasedCount30d = competitors.filter((c) => (c.evolution30d ?? null) !== null && (c.evolution30d as number) < 0).length;

    let maxIncrease7d: { hotelName: string; amount: number } | null = null;
    let maxDecrease7d: { hotelName: string; amount: number } | null = null;
    competitors.forEach((c) => {
      if (c.evolution7d !== null) {
        if (c.evolution7d > 0 && (!maxIncrease7d || c.evolution7d > maxIncrease7d.amount)) {
          maxIncrease7d = { hotelName: c.name, amount: c.evolution7d };
        }
        if (c.evolution7d < 0 && (!maxDecrease7d || c.evolution7d < maxDecrease7d.amount)) {
          maxDecrease7d = { hotelName: c.name, amount: c.evolution7d };
        }
      }
    });

    const refEvos = s.referenceEvolutions;

    const aiAlerts = generateLighthouseAIAlerts(
      s.dateStr,
      demandIndex,
      demandLevel,
      folkRate,
      folkStatus,
      lighthouseMedianEur,
      flowtymMedianEur,
      competitors,
      increasedCount1d,
      decreasedCount1d,
      soldOutCount
    );

    return {
      id: `lh-central-${s.dateStr}`,
      dateStr: s.dateStr,
      dayOfWeek,
      isWeekend,
      demandIndex,
      demandIndexFromFile: demandValuesList.length > 0 ? s.demandIndex : null,
      demandLevel,
      demandEvolution1d,
      demandEvolution3d: null,
      demandEvolution7d: null,
      lighthouseMedianEur,
      flowtymMedianEur,
      medianGapEur,
      medianGapPct,
      folkestone: {
        name: refHotelName,
        rate: folkRate,
        status: folkStatus,
        statusLabel: folkStatusLabel,
        evolution1d: refEvos?.['1d']?.deltaEur ?? null,
        evolution3d: refEvos?.['3d']?.deltaEur ?? null,
        evolution7d: refEvos?.['7d']?.deltaEur ?? null,
        evolution14d: refEvos?.['14d']?.deltaEur ?? null,
        evolution30d: refEvos?.['30d']?.deltaEur ?? null,
        evolutions: refEvos ?? undefined,
        gapVsLighthouseMedianEur: folkRate !== null && lighthouseMedianEur > 0 ? folkRate - lighthouseMedianEur : null,
        gapVsLighthouseMedianPct:
          folkRate !== null && lighthouseMedianEur > 0
            ? Math.round(((folkRate - lighthouseMedianEur) / lighthouseMedianEur) * 1000) / 10
            : null,
        gapVsFlowtymMedianEur: folkRate !== null && flowtymMedianEur > 0 ? folkRate - flowtymMedianEur : null,
        gapVsFlowtymMedianPct:
          folkRate !== null && flowtymMedianEur > 0
            ? Math.round(((folkRate - flowtymMedianEur) / flowtymMedianEur) * 1000) / 10
            : null,
        rank: folkRank,
        totalAvailable: totalAvailableHotels,
        positioning: folkPositioning,
        positioningLabel: folkPositioningLabel,
      },
      competitors,
      compsetAverage,
      minCompRate,
      minCompHotelName,
      maxCompRate,
      maxCompHotelName,
      totalAvailableHotels,
      totalSoldOutHotels: soldOutCount,
      increasedCount1d,
      decreasedCount1d,
      stableCount1d,
      increasedCount7d,
      decreasedCount7d,
      increasedCount14d,
      decreasedCount14d,
      increasedCount30d,
      decreasedCount30d,
      maxIncrease7d,
      maxDecrease7d,
      observedAt: s.lastObservedAt || undefined,
      sourceFileName: s.sourceFileName || latestBatch?.fileName || 'Base centralisée',
      sourceProvider: s.sourceProvider || 'lighthouse',
      roomType: s.roomType,
      ratePlan: s.ratePlan,
      bookingConditions: s.bookingConditions,
      aiAlerts,
    };
  });

  const fmtFr = (iso: string) => {
    const [y, m, d] = iso.split('-');
    return `${d}/${m}/${y}`;
  };
  const firstCompSample = summaries[0]?.competitors[0];
  const obsIso = latestBatch?.observedAt || summaries[0]?.lastObservedAt || new Date().toISOString();
  const obsDateObj = new Date(obsIso);
  const extractedAt = !isNaN(obsDateObj.getTime())
    ? `${obsDateObj.toLocaleDateString('fr-FR', { timeZone: 'UTC' })} à ${obsDateObj.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit', timeZone: 'UTC' })}`
    : obsIso;

  return {
    metadata: {
      id: latestBatch?.batchId || `central-${hotelId}-${records[0]?.dateStr || 'active'}`,
      fileName: latestBatch?.fileName || summaries[0]?.sourceFileName || 'Relevés Lighthouse centralisés',
      extractedAt,
      observedAtIso: obsIso,
      sourceChannel: firstCompSample?.pos || 'Booking.com',
      currency: 'EUR',
      los: `${firstCompSample?.losNights ?? 1} nuit${(firstCompSample?.losNights ?? 1) > 1 ? 's' : ''}`,
      occupancy: `${firstCompSample?.occupancyGuests ?? 2} personne${(firstCompSample?.occupancyGuests ?? 2) > 1 ? 's' : ''}`,
      roomType: summaries[0]?.roomType || 'Classique',
      ratePlan: summaries[0]?.ratePlan || 'BAR',
      bookingConditions: summaries[0]?.bookingConditions || 'Standard',
      horizonsDetected: latestBatch?.horizonsDetected || ['1d', '3d', '7d'],
      compsetName: `Import réel (${orderedCompMetas.length} concurrents)`,
      referenceHotel: refHotelName,
      dateRange: `${fmtFr(records[0].dateStr)} — ${fmtFr(records[records.length - 1].dateStr)}`,
      totalDatesCount: records.length,
      isCustomUpload: true,
    },
    records,
  };
}

export function getImportedLighthouseDatasets(hotelId: string = 'hotel-opera'): LighthouseExtractionDataset[] {
  try {
    const raw = lhStorageGet(`${LH_IMPORTED_STORAGE_PREFIX}${hotelId}`);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((d) => d?.metadata?.isCustomUpload !== false) : [];
  } catch {
    return [];
  }
}

/**
 * Résout exclusivement les jeux de données RÉELS actifs pour l'établissement (import local ou base centralisée/Supabase).
 * Ne retourne JAMAIS de données de démonstration fictives.
 */
export function resolveActiveLighthouseDatasets(
  hotel?: Hotel,
  thresholds: MarketDemandThresholds = DEFAULT_DEMAND_THRESHOLDS
): { active: LighthouseExtractionDataset | null; history: LighthouseExtractionDataset[] } {
  const hotelId = hotel?.id || 'hotel-opera';
  const imported = getImportedLighthouseDatasets(hotelId);
  const centralDataset = buildLighthouseDatasetFromCentralRepository(hotel, thresholds);

  if (!centralDataset) {
    return {
      active: imported.length > 0 ? imported[0] : null,
      history: imported,
    };
  }

  const latestImported = imported[0];
  const sameFileAndCoverage =
    latestImported &&
    latestImported.metadata.fileName === centralDataset.metadata.fileName &&
    latestImported.records.length >= centralDataset.records.length;

  if (sameFileAndCoverage) {
    // Recalculer demandLevel avec les seuils courants tout en gardant les séries enrichies par le référentiel central
    const adjustedRecords = latestImported.records.map((rec) => ({
      ...rec,
      demandLevel: getDemandLevelFromIndex(rec.demandIndex, thresholds),
    }));
    const updatedActive: LighthouseExtractionDataset = {
      ...latestImported,
      records: adjustedRecords,
    };
    const mergedHistory = [updatedActive, ...imported.slice(1)];
    return { active: updatedActive, history: mergedHistory };
  }

  const filteredExisting = imported.filter(
    (d) => d.metadata.id !== centralDataset.metadata.id && d.metadata.fileName !== centralDataset.metadata.fileName
  );
  return {
    active: centralDataset,
    history: [centralDataset, ...filteredExisting],
  };
}

export function getActiveImportedLighthouseDataset(hotelId: string = 'hotel-opera'): LighthouseExtractionDataset | null {
  const list = getImportedLighthouseDatasets(hotelId);
  if (list.length > 0) return list[0];
  return buildLighthouseDatasetFromCentralRepository({
    id: hotelId,
    name: '',
    group: '',
    city: '',
    country: '',
    address: '',
    lat: 0,
    lng: 0,
    stars: 4,
    roomCount: 45,
    segment: 'Boutique',
    baseADR: 200,
  });
}

export function getImportedLighthouseRecordMap(hotelId: string = 'hotel-opera'): Map<string, LighthouseDailyItem> {
  const active = getActiveImportedLighthouseDataset(hotelId);
  const map = new Map<string, LighthouseDailyItem>();
  if (!active || !Array.isArray(active.records)) return map;
  for (const rec of active.records) {
    if (rec?.dateStr) {
      map.set(rec.dateStr, rec);
    }
  }
  return map;
}

function parseLosNumber(losText?: string): number {
  if (!losText) return 1;
  const m = String(losText).match(/\d+/);
  return m ? Math.max(1, parseInt(m[0], 10)) : 1;
}

function parseOccupancyNumber(occText?: string): number {
  if (!occText) return 2;
  const m = String(occText).match(/\d+/);
  return m ? Math.max(1, parseInt(m[0], 10)) : 2;
}

export function saveImportedLighthouseDataset(
  hotelId: string,
  dataset: LighthouseExtractionDataset
): void {
  const observedAt = dataset.metadata.observedAtIso || new Date().toISOString();
  const losNights = parseLosNumber(dataset.metadata.los);
  const occupancyGuests = parseOccupancyNumber(dataset.metadata.occupancy);
  const defaultRoomType = dataset.metadata.roomType || 'Classique';
  const defaultRatePlan = dataset.metadata.ratePlan || 'BAR';
  const defaultConditions = dataset.metadata.bookingConditions || `Standard · ${losNights} nuit${losNights > 1 ? 's' : ''} · ${occupancyGuests} pers.`;
  const batchId = dataset.metadata.id;

  const snapshotsToIngest: Array<Omit<CompetitiveRateSnapshot, 'seriesKey'>> = [];

  for (const rec of dataset.records) {
    if (!rec.dateStr) continue;
    const recObservedAt = rec.observedAt || observedAt;

    if (rec.folkestone && (rec.folkestone.rate !== null || rec.folkestone.status !== 'non_disponible')) {
      snapshotsToIngest.push({
        id: `${batchId}::ref::${rec.dateStr}`,
        batchId,
        hotelId,
        competitorName: rec.folkestone.name,
        isReferenceHotel: true,
        rateEur: rec.folkestone.rate,
        status: rec.folkestone.status,
        statusLabel: rec.folkestone.statusLabel,
        isSoldOut: rec.folkestone.status === 'epuise' || rec.folkestone.status === 'non_disponible',
        stayDate: rec.dateStr,
        roomType: rec.roomType || defaultRoomType,
        ratePlan: rec.ratePlan || defaultRatePlan,
        bookingConditions: rec.bookingConditions || defaultConditions,
        cancellationPolicy: 'Non précisé',
        breakfastIncluded: null,
        losNights,
        occupancyGuests,
        pos: dataset.metadata.sourceChannel || 'Booking.com',
        currency: dataset.metadata.currency || 'EUR',
        explicitDeltas: {
          '1d': rec.folkestone.evolution1d,
          '3d': rec.folkestone.evolution3d,
          '7d': rec.folkestone.evolution7d,
          '14d': rec.folkestone.evolution14d ?? null,
          '30d': rec.folkestone.evolution30d ?? null,
        },
        explicitEvolutionMeta: rec.folkestone.explicitEvolutionMeta,
        parserVersion: 2,
        demandIndex: rec.demandIndexFromFile ?? rec.demandIndex,
        lighthouseMedianEur: rec.lighthouseMedianEur,
        sourceProvider: rec.sourceProvider || 'lighthouse',
        fileName: dataset.metadata.fileName,
        observedAt: recObservedAt,
      });
    }

    for (const comp of rec.competitors) {
      const compName = (comp.name || '').trim();
      if (!compName) continue;
      snapshotsToIngest.push({
        id: `${batchId}::${compName}::${rec.dateStr}::${comp.roomType || defaultRoomType}::${comp.ratePlan || defaultRatePlan}`,
        batchId,
        hotelId,
        competitorName: compName,
        isReferenceHotel: false,
        stars: comp.stars,
        stayDate: rec.dateStr,
        roomType: comp.roomType || rec.roomType || defaultRoomType,
        ratePlan: comp.ratePlan || rec.ratePlan || defaultRatePlan,
        bookingConditions: comp.bookingConditions || rec.bookingConditions || defaultConditions,
        cancellationPolicy: comp.cancellationPolicy || 'Non précisé',
        breakfastIncluded: comp.breakfastIncluded ?? null,
        losNights: comp.losNights ?? losNights,
        occupancyGuests: comp.occupancyGuests ?? occupancyGuests,
        pos: dataset.metadata.sourceChannel || 'Booking.com',
        currency: dataset.metadata.currency || 'EUR',
        rateEur: comp.rate,
        status: comp.status,
        statusLabel: comp.statusLabel,
        isSoldOut: comp.status === 'epuise' || comp.status === 'non_disponible',
        explicitDeltas: {
          '1d': comp.evolution1d,
          '3d': comp.evolution3d,
          '7d': comp.evolution7d,
          '14d': comp.evolution14d ?? null,
          '30d': comp.evolution30d ?? null,
        },
        explicitEvolutionMeta: comp.explicitEvolutionMeta,
        parserVersion: 2,
        demandIndex: rec.demandIndexFromFile ?? rec.demandIndex,
        lighthouseMedianEur: rec.lighthouseMedianEur,
        sourceProvider: rec.sourceProvider || 'lighthouse',
        fileName: dataset.metadata.fileName,
        observedAt: comp.observedAt || recObservedAt,
      });
    }
  }

  // 1. Centralisation & historisation append-only (sans émettre avant l'enregistrement complet)
  ingestCompetitiveSnapshots(
    hotelId,
    snapshotsToIngest,
    {
      batchId,
      fileName: dataset.metadata.fileName,
      sourceProvider: 'lighthouse',
      observedAt,
      dateRange: dataset.metadata.dateRange,
      horizonsDetected: dataset.metadata.horizonsDetected,
    },
    { silent: true }
  );

  // 2. Enrichir le dataset actif avec les comparaisons J-1 / J-3 / J-7 / J-14 / J-30 calculées sur l'historique réel
  const summaries = getAllCentralizedCompetitiveSummaries(hotelId);
  const summaryMap = new Map(summaries.map((s) => [s.dateStr, s]));

  const enrichedRecords: LighthouseDailyItem[] = dataset.records.map((rec) => {
    const daySummary = summaryMap.get(rec.dateStr);
    if (!daySummary) return rec;

    const enrichedComps: CompetitorRateRecord[] = rec.competitors.map((comp) => {
      const match = daySummary.competitors.find(
        (c) => c.competitorName.toLowerCase() === comp.name.toLowerCase()
      );
      if (!match) return comp;
      return {
        ...comp,
        evolution1d:
          match.evolutions['1d'].comparisonSource !== 'aucun' ? match.evolutions['1d'].deltaEur : comp.evolution1d,
        evolution3d:
          match.evolutions['3d'].comparisonSource !== 'aucun' ? match.evolutions['3d'].deltaEur : comp.evolution3d,
        evolution7d:
          match.evolutions['7d'].comparisonSource !== 'aucun' ? match.evolutions['7d'].deltaEur : comp.evolution7d,
        evolution14d:
          match.evolutions['14d'].comparisonSource !== 'aucun'
            ? match.evolutions['14d'].deltaEur
            : comp.evolution14d ?? null,
        evolution30d:
          match.evolutions['30d'].comparisonSource !== 'aucun'
            ? match.evolutions['30d'].deltaEur
            : comp.evolution30d ?? null,
        evolutions: match.evolutions,
        roomType: match.roomType,
        ratePlan: match.ratePlan,
        bookingConditions: match.bookingConditions,
        cancellationPolicy: match.cancellationPolicy,
        breakfastIncluded: match.breakfastIncluded,
        losNights: match.losNights,
        occupancyGuests: match.occupancyGuests,
        observedAt: match.observedAt,
      };
    });

    const increasedCount1d = enrichedComps.filter((c) => c.evolution1d !== null && c.evolution1d > 0).length;
    const decreasedCount1d = enrichedComps.filter((c) => c.evolution1d !== null && c.evolution1d < 0).length;
    const stableCount1d = enrichedComps.filter((c) => c.evolution1d === 0).length;
    const increasedCount7d = enrichedComps.filter((c) => c.evolution7d !== null && c.evolution7d > 0).length;
    const decreasedCount7d = enrichedComps.filter((c) => c.evolution7d !== null && c.evolution7d < 0).length;
    const increasedCount14d = enrichedComps.filter((c) => (c.evolution14d ?? null) !== null && (c.evolution14d as number) > 0).length;
    const decreasedCount14d = enrichedComps.filter((c) => (c.evolution14d ?? null) !== null && (c.evolution14d as number) < 0).length;
    const increasedCount30d = enrichedComps.filter((c) => (c.evolution30d ?? null) !== null && (c.evolution30d as number) > 0).length;
    const decreasedCount30d = enrichedComps.filter((c) => (c.evolution30d ?? null) !== null && (c.evolution30d as number) < 0).length;

    return {
      ...rec,
      observedAt: daySummary.lastObservedAt || observedAt,
      sourceFileName: dataset.metadata.fileName,
      sourceProvider: 'lighthouse',
      roomType: daySummary.roomType,
      ratePlan: daySummary.ratePlan,
      bookingConditions: daySummary.bookingConditions,
      folkestone: daySummary.referenceEvolutions
        ? {
            ...rec.folkestone,
            evolution1d:
              daySummary.referenceEvolutions['1d'].comparisonSource !== 'aucun'
                ? daySummary.referenceEvolutions['1d'].deltaEur
                : rec.folkestone.evolution1d,
            evolution3d:
              daySummary.referenceEvolutions['3d'].comparisonSource !== 'aucun'
                ? daySummary.referenceEvolutions['3d'].deltaEur
                : rec.folkestone.evolution3d,
            evolution7d:
              daySummary.referenceEvolutions['7d'].comparisonSource !== 'aucun'
                ? daySummary.referenceEvolutions['7d'].deltaEur
                : rec.folkestone.evolution7d,
            evolution14d:
              daySummary.referenceEvolutions['14d'].comparisonSource !== 'aucun'
                ? daySummary.referenceEvolutions['14d'].deltaEur
                : rec.folkestone.evolution14d ?? null,
            evolution30d:
              daySummary.referenceEvolutions['30d'].comparisonSource !== 'aucun'
                ? daySummary.referenceEvolutions['30d'].deltaEur
                : rec.folkestone.evolution30d ?? null,
            evolutions: daySummary.referenceEvolutions,
          }
        : rec.folkestone,
      competitors: enrichedComps,
      increasedCount1d,
      decreasedCount1d,
      stableCount1d,
      increasedCount7d,
      decreasedCount7d,
      increasedCount14d,
      decreasedCount14d,
      increasedCount30d,
      decreasedCount30d,
    };
  });

  const enrichedDataset: LighthouseExtractionDataset = {
    ...dataset,
    records: enrichedRecords,
  };

  const existing = getImportedLighthouseDatasets(hotelId).filter(
    (d) => d.metadata.id !== enrichedDataset.metadata.id
  );
  const fullNext = [enrichedDataset, ...existing].slice(0, 4);
  const key = `${LH_IMPORTED_STORAGE_PREFIX}${hotelId}`;
  // Toujours conserver la version complète en mémoire session ; compacter pour localStorage si nécessaire (quota 5 Mo)
  lhMemoryStore.set(key, JSON.stringify(fullNext));
  try {
    if (typeof localStorage !== 'undefined') {
      const compactTwo = fullNext.slice(0, 2).map(buildCompactDatasetForStorage);
      try {
        localStorage.setItem(key, JSON.stringify(compactTwo));
      } catch {
        const compactOne = [buildCompactDatasetForStorage(enrichedDataset)];
        try {
          localStorage.setItem(key, JSON.stringify(compactOne));
        } catch {
          // Si même 1 dataset compact dépasse le quota localStorage, buildLighthouseDatasetFromCentralRepository
          // reconstruira dynamiquement depuis le référentiel centralisé / Supabase.
        }
      }
    }
  } catch {
    // ignore
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent('flowtym:rms-data-updated', {
        detail: {
          hotelId,
          domain: 'lighthouse',
          secondaryDomain: 'compset',
          fileName: enrichedDataset.metadata.fileName,
          timestamp: new Date().toISOString(),
        },
      })
    );
  }
}

export function clearImportedLighthouseDatasets(hotelId: string): void {
  lhStorageRemove(`${LH_IMPORTED_STORAGE_PREFIX}${hotelId}`);
  clearCentralizedCompetitiveRepository(hotelId);
  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent('flowtym:rms-data-updated', {
        detail: { hotelId, domain: 'lighthouse', cleared: true, timestamp: new Date().toISOString() },
      })
    );
  }
}

/**
 * Analyseur robuste d'un fichier Excel ou CSV Lighthouse (.xlsx, .xls, .csv) déposé par l'utilisateur.
 * Supporte le format officiel Lighthouse (Aperçu / Tarifs / vs. Hier / vs. 3 jours / vs. 7 jours / vs. 14 jours / vs. 30 jours)
 * ainsi que les exports tabulaires ligne-par-ligne avec type de chambre, plan tarifaire, conditions et date de relevé.
 */
export function parseLighthouseExcelFile(
  buffer: ArrayBuffer,
  fileName: string,
  hotel?: Hotel
): LighthouseExtractionDataset {
  let wb: XLSX.WorkBook;
  if (fileName.toLowerCase().endsWith('.csv')) {
    const text = new TextDecoder('utf-8').decode(new Uint8Array(buffer));
    const firstLine = text.split(/\r?\n/)[0] || '';
    const semi = (firstLine.match(/;/g) || []).length;
    const comma = (firstLine.match(/,/g) || []).length;
    const tab = (firstLine.match(/\t/g) || []).length;
    const delimiter = semi >= comma && semi >= tab ? ';' : tab >= comma && tab >= semi ? '\t' : ',';
    wb = XLSX.read(text, { type: 'string', FS: delimiter, cellDates: true });
  } else {
    wb = XLSX.read(buffer, { type: 'array', cellDates: true });
  }

  const normalizeHotelLookupKey = (s: string) =>
    s
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[’'`]/g, "'")
      .replace(/\s+/g, ' ')
      .trim();

  const normalizeText = (s: string) =>
    s
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]/g, '');

  const parseDemandValue = (raw: any): number | null => {
    if (raw === null || raw === undefined || raw === '') return null;
    if (typeof raw === 'number' && !isNaN(raw)) {
      const clamped = Math.min(100, Math.max(0, raw));
      return Math.round(clamped * 10) / 10;
    }
    const rawStr = String(raw).trim();
    if (!rawStr || rawStr === '-' || rawStr === '—' || /^n\/?[ad]$/i.test(rawStr)) return null;
    const cleaned = rawStr.replace(/[%\s\u00a0\u202f]/g, '').replace(',', '.');
    const num = parseFloat(cleaned);
    if (!Number.isFinite(num) || isNaN(num)) return null;
    // Conserver la demande marché (%) telle quelle depuis Lighthouse (sans division ni multiplication par 100)
    const clamped = Math.min(100, Math.max(0, num));
    return Math.round(clamped * 10) / 10;
  };

  const sheets = wb.SheetNames;
  const findSheet = (keywords: string[]) => {
    return sheets.find((s) => {
      const norm = normalizeText(s);
      return keywords.some((k) => norm.includes(normalizeText(k)));
    });
  };

  const apercuName = findSheet(['apercu', 'overview']);
  const explicitTarifsName = findSheet(['tarifs', 'rates', 'prices']);
  const tarifsName = explicitTarifsName || sheets.find((s) => s !== apercuName) || sheets[0];
  const vsHierName = findSheet(['vshier', 'hier', 'yesterday', 'vs1j', '1d', 'j1']);
  const vs3jName = findSheet(['vs3jours', 'vs3j', '3jours', '3j', '3days']);
  const vs7jName = findSheet(['vs7jours', 'vs7j', '7jours', '7j', '7days']);
  const vs14jName = findSheet(['vs14jours', 'vs14j', '14jours', '14j', '14days']);
  const vs30jName = findSheet(['vs30jours', 'vs30j', '30jours', '30j', '30days']);

  const wsApercu = apercuName ? wb.Sheets[apercuName] : undefined;
  const wsTarifs = wb.Sheets[tarifsName];
  const wsVsHier = vsHierName ? wb.Sheets[vsHierName] : undefined;
  const wsVs3j = vs3jName ? wb.Sheets[vs3jName] : undefined;
  const wsVs7j = vs7jName ? wb.Sheets[vs7jName] : undefined;
  const wsVs14j = vs14jName ? wb.Sheets[vs14jName] : undefined;
  const wsVs30j = vs30jName ? wb.Sheets[vs30jName] : undefined;

  const rawTarifs: any[][] = XLSX.utils.sheet_to_json(wsTarifs, { header: 1, defval: '' });
  const rawTarifsDisplay: any[][] = XLSX.utils.sheet_to_json(wsTarifs, { header: 1, defval: '', raw: false });
  const rawApercu: any[][] = wsApercu ? XLSX.utils.sheet_to_json(wsApercu, { header: 1, defval: '' }) : [];
  const rawApercuDisplay: any[][] = wsApercu ? XLSX.utils.sheet_to_json(wsApercu, { header: 1, defval: '', raw: false }) : [];
  const rawVsHier: any[][] = wsVsHier ? XLSX.utils.sheet_to_json(wsVsHier, { header: 1, defval: '', raw: false }) : [];
  const rawVs3j: any[][] = wsVs3j ? XLSX.utils.sheet_to_json(wsVs3j, { header: 1, defval: '', raw: false }) : [];
  const rawVs7j: any[][] = wsVs7j ? XLSX.utils.sheet_to_json(wsVs7j, { header: 1, defval: '', raw: false }) : [];
  const rawVs14j: any[][] = wsVs14j ? XLSX.utils.sheet_to_json(wsVs14j, { header: 1, defval: '', raw: false }) : [];
  const rawVs30j: any[][] = wsVs30j ? XLSX.utils.sheet_to_json(wsVs30j, { header: 1, defval: '', raw: false }) : [];

  // Trouver la véritable ligne d'en-têtes (certaines extractions Lighthouse ont des lignes de méta avant l'en-tête)
  let headerRowIndex = rawTarifs.findIndex(
    (r) => Array.isArray(r) && r.some((cell) => /^(?:date|stay\s*date|s[ée]jour)$/i.test(String(cell || '').trim()) || /date\s*de\s*s[ée]jour/i.test(String(cell || '')))
  );
  if (headerRowIndex < 0) {
    headerRowIndex = rawTarifs.findIndex(
      (r) => Array.isArray(r) && r.some((cell) => /date|stay\s*date|sejour/i.test(String(cell || '')))
    );
  }
  if (headerRowIndex < 0) headerRowIndex = 0;

  if (rawTarifs.length <= headerRowIndex + 1) {
    throw new Error("Le fichier ne contient pas de données exploitables dans l'onglet des tarifs.");
  }

  // Extraction des métadonnées globales depuis les lignes d'en-tête Lighthouse (si présentes)
  let detectedChannel = 'Booking.com';
  let detectedCurrency = 'EUR';
  let detectedLos = '1 nuit';
  let detectedOccupancy = '2 personnes';
  let detectedRoomType = 'Classique';
  let detectedRatePlan = 'BAR';
  let detectedConditions = 'Standard';
  let detectedObservedAtIso = new Date().toISOString();

  // Inférer l'année probable des données pour les dates "Mis à jour: DD/MM HH:MM"
  let inferredDataYear = new Date().getFullYear();
  const fileYearMatch = fileName.match(/\b(20\d{2})\b/);
  if (fileYearMatch) {
    inferredDataYear = parseInt(fileYearMatch[1], 10);
  } else {
    for (let r = headerRowIndex + 1; r < Math.min(rawTarifs.length, headerRowIndex + 10); r++) {
      const candidateDate = parseExcelDate(rawTarifs[r]?.[0] ?? rawTarifs[r]?.[1]);
      if (candidateDate) {
        inferredDataYear = parseInt(candidateDate.slice(0, 4), 10);
        break;
      }
    }
  }

  const metaSearchRows = [
    ...rawTarifsDisplay.slice(0, headerRowIndex),
    ...rawApercuDisplay.slice(0, 8),
    ...rawVsHier.slice(0, 6),
    ...rawVs3j.slice(0, 6),
    ...rawVs7j.slice(0, 6),
  ];
  let explicitObservedFromMeta = false;
  for (const r of metaSearchRows) {
    if (!Array.isArray(r)) continue;
    const joined = r.map((c) => String(c ?? '').trim()).filter(Boolean).join(' · ');
    if (!joined) continue;
    if (/expedia/i.test(joined)) detectedChannel = 'Expedia';
    else if (/booking/i.test(joined)) detectedChannel = 'Booking.com';
    if (/USD|\$/i.test(joined)) detectedCurrency = 'USD';
    else if (/GBP|£/i.test(joined)) detectedCurrency = 'GBP';
    const losMatch = joined.match(/(?:los\s*|[:\s])(\d+)\s*(?:nuit|night)?/i) || joined.match(/(\d+)\s*(?:nuit|night|los)/i);
    if (/los\s*\d+/i.test(joined)) {
      const mLos = joined.match(/los\s*(\d+)/i);
      if (mLos) detectedLos = `${mLos[1]} nuit${Number(mLos[1]) > 1 ? 's' : ''}`;
    } else if (losMatch) {
      detectedLos = `${losMatch[1]} nuit${Number(losMatch[1]) > 1 ? 's' : ''}`;
    }
    const occMatch = joined.match(/(?:clients?|guests?|pax|occupants?)[:\s·]*(\d+)/i) || joined.match(/(\d+)\s*(?:guest|pers|personne|pax|adult)/i);
    if (occMatch) detectedOccupancy = `${occMatch[1]} personne${Number(occMatch[1]) > 1 ? 's' : ''}`;
    if (/non[\s-]*remboursable|non[\s-]*refundable|nrf/i.test(joined)) {
      detectedConditions = 'Non remboursable';
    } else if (/flexible|annulation\s*gratuite|free\s*cancel/i.test(joined)) {
      detectedConditions = 'Flexible';
    }
    const obsIsoMatch = joined.match(/(\d{4}-\d{2}-\d{2})(?:[T\s](\d{2}:\d{2}(?::\d{2})?))?/);
    if (obsIsoMatch && /extract|relev|observ|scrap|date|mis\s*[àa]\s*jour/i.test(joined)) {
      const timePart = obsIsoMatch[2] ? (obsIsoMatch[2].length === 5 ? `${obsIsoMatch[2]}:00` : obsIsoMatch[2]) : '09:00:00';
      const cand = new Date(`${obsIsoMatch[1]}T${timePart}Z`);
      if (!isNaN(cand.getTime())) {
        detectedObservedAtIso = cand.toISOString();
        explicitObservedFromMeta = true;
      }
    }
    if (!explicitObservedFromMeta) {
      const majMatch = joined.match(/mis\s*[àa]\s*jour[\s:·]*(\d{1,2})[\/.-](\d{1,2})(?:[\/.-](\d{2,4}))?(?:[\s·]+(\d{1,2})[:h](\d{2}))?/i);
      if (majMatch) {
        const dd = majMatch[1].padStart(2, '0');
        const mm = majMatch[2].padStart(2, '0');
        let yy = majMatch[3] ? parseInt(majMatch[3], 10) : inferredDataYear;
        if (yy < 100) yy += 2000;
        const hh = (majMatch[4] || '12').padStart(2, '0');
        const mi = (majMatch[5] || '00').padStart(2, '0');
        const cand = new Date(`${yy}-${mm}-${dd}T${hh}:${mi}:00Z`);
        if (!isNaN(cand.getTime())) {
          detectedObservedAtIso = cand.toISOString();
          explicitObservedFromMeta = true;
        }
      }
    }
  }

  // Détecter éventuelle date de relevé dans le nom du fichier (ex: lighthouse_2026-11-10.xlsx)
  const fileDateMatch = fileName.match(/(\d{4}-\d{2}-\d{2})/);
  if (fileDateMatch) {
    const parsedFileDate = new Date(`${fileDateMatch[1]}T09:00:00Z`);
    if (!isNaN(parsedFileDate.getTime())) {
      detectedObservedAtIso = parsedFileDate.toISOString();
    }
  }

  const headerRow = rawTarifs[headerRowIndex].map((h: any) => String(h ?? '').trim());
  const dateColIdx = headerRow.findIndex((h) => /date|stay\s*date|sejour/i.test(h) && !/relev|observ|scrap|extract/i.test(h));
  const demandColIdx = headerRow.findIndex((h) => /demande|demand/i.test(h));

  // Détection du format long (Date | Concurrent | Tarif | Disponibilité | Chambre | Plan | Conditions | Date relevé)
  const longCompetitorColIdx = headerRow.findIndex((h) =>
    /^(concurrent|competitor|hotel|etablissement|property|comp)$/i.test(h.trim())
  );
  const longRateColIdx = headerRow.findIndex((h) =>
    /(tarif|rate|price|prix|bar)/i.test(h) && !/demande|median|plan/i.test(h)
  );
  const isLongFormat =
    longCompetitorColIdx >= 0 &&
    longRateColIdx >= 0 &&
    headerRow.filter((h) => h.length > 0).length <= 16;

  const refHotelName = hotel?.name || 'Grand Hôtel Folkestone Opéra';
  const refHotelClean = refHotelName.replace(/\([^)]*\)/g, '');
  const refHotelNorm = normalizeText(refHotelClean);
  const genericHotelTokens = new Set([
    'hotel', 'grand', 'opera', 'paris', 'lyon', 'nice', 'lille', 'marseille',
    'saint', 'maison', 'villa', 'royal', 'palace', 'boutique', 'resort', 'suites',
    'center', 'centre', 'residence', 'collection',
  ]);
  const refHotelDistinctiveTokens = refHotelClean
    .split(/\s+/)
    .map((t) => normalizeText(t))
    .filter((t) => t.length >= 4 && !genericHotelTokens.has(t));

  const isReferenceHotelHeader = (colName: string): boolean => {
    const norm = normalizeText(colName);
    if (!norm) return false;
    if (
      norm.includes('folkestone') ||
      norm.includes('monhotel') ||
      norm.includes('notrehotel') ||
      norm.includes('votrehotel') ||
      norm.includes('myhotel') ||
      norm === 'monbar' ||
      norm === 'tarifactuel' ||
      norm === 'baractuel' ||
      norm.includes('notreetablissement') ||
      norm.includes('referencehotel')
    ) {
      return true;
    }
    if (refHotelNorm.length >= 6 && (norm.includes(refHotelNorm) || refHotelNorm.includes(norm))) {
      return true;
    }
    if (refHotelDistinctiveTokens.length > 0 && refHotelDistinctiveTokens.some((tok) => norm.includes(tok))) {
      return true;
    }
    return false;
  };

  const folkestoneColIdx = isLongFormat
    ? -1
    : headerRow.findIndex((h) => isReferenceHotelHeader(h));

  // Ignorer les colonnes techniques non-concurrentes
  const ignoredNormHeaders = new Set([
    'dayofweek',
    'jour',
    'medianedumarket',
    'medianeducompset',
    'medianemarche',
    'compsetmedian',
    'moyenneducompset',
    'minimumducompset',
    'maximumducompset',
    'hotelsdisponibles',
    'hotelscomplets',
    'typedechambre',
    'roomtype',
    'plantarifaire',
    'rateplan',
    'conditions',
    'annulation',
    'datedureleve',
    'observedat',
    'evenement',
    'event',
    'score',
    'tauxdoccupation',
    'occupation',
    'occupancy',
    'stock',
    'disponibilite',
    'availability',
    'adr',
    'revpar',
    'pickup',
    'minstay',
    'stopsell',
    'devise',
    'currency',
    'remarque',
    'remarques',
    'note',
    'notes',
    'source',
    'canal',
    'chambrestotal',
    'chambresvendues',
    'stockrestant',
  ]);

  const competitorCols: { name: string; idx: number }[] = [];
  if (!isLongFormat) {
    headerRow.forEach((colName, idx) => {
      const norm = normalizeText(colName);
      if (
        idx !== dateColIdx &&
        idx !== demandColIdx &&
        idx !== folkestoneColIdx &&
        colName.length > 0 &&
        !ignoredNormHeaders.has(norm)
      ) {
        competitorCols.push({ name: colName, idx });
      }
    });
  }

  // Mapper Aperçu par Date (NE JAMAIS forcer 55 par défaut si la colonne demande est absente ou vide)
  const apercuMap = new Map<string, { demand: number | null; medianLh: number }>();
  if (rawApercu.length > 1) {
    let apHeaderIdx = rawApercu.findIndex(
      (r) => Array.isArray(r) && r.some((cell) => /date/i.test(String(cell || '')))
    );
    if (apHeaderIdx < 0) apHeaderIdx = 0;
    const apHeaders = rawApercu[apHeaderIdx].map((h: any) => String(h ?? '').trim());
    const apDateIdx = apHeaders.findIndex((h) => /date/i.test(h));
    const apDemandIdx = apHeaders.findIndex((h) => /demande|demand/i.test(h));
    const apMedianIdx = apHeaders.findIndex((h) => /m[ée]diane|median/i.test(h));

    for (let r = apHeaderIdx + 1; r < rawApercu.length; r++) {
      const row = rawApercu[r];
      const dispRow = rawApercuDisplay[r] || row;
      const d = parseExcelDate(row[apDateIdx >= 0 ? apDateIdx : 0]);
      if (d) {
        const dem = apDemandIdx >= 0 ? parseDemandValue(dispRow[apDemandIdx] ?? row[apDemandIdx]) : null;
        const med = apMedianIdx >= 0 ? parseFloat(String(row[apMedianIdx]).replace(',', '.')) || 0 : 0;
        apercuMap.set(d, { demand: dem, medianLh: med });
      }
    }
  }

  interface ParsedEvoSheetResult {
    evoMetaMap: Map<string, ExplicitEvolutionMetaEntry>;
    demandByDate: Map<string, number>;
    demandDeltaByDate: Map<string, number | null>;
    currentRatesByKey: Map<string, { rate: number | null; status: HotelAvailabilityStatus; label: string }>;
    hasData: boolean;
  }

  const parseSignedNumericDelta = (raw: string): number | null => {
    const trimmed = String(raw || '').trim();
    if (!trimmed) return null;
    if (/^\[.*\]$/.test(trimmed)) return null;
    const cleaned = trimmed
      .replace(/[€eur%\s\u00a0\u202f]/gi, '')
      .replace(',', '.');
    if (!/^[+-]?\d+(?:\.\d+)?$/.test(cleaned)) return null;
    const num = parseFloat(cleaned);
    return Number.isFinite(num) ? Math.round(num) : null;
  };

  /**
   * Analyse un onglet d'évolution (vs. Hier, vs. 3 jours, vs. 7 jours, vs. 14 jours, vs. 30 jours).
   * Supporte nativement :
   * 1) Le format officiel Lighthouse à en-têtes fusionnés 2 colonnes :
   *    - Sous-colonne 1 (cIdx) = valeur actuelle (ex: 18%, 191, Épuisé, 1 pax seulement, LOS2)
   *    - Sous-colonne 2 (cIdx+1) = variation signée (-29, +22, -7%), état antérieur entre crochets ([799], [Épuisé], [260]), ou cellule vide (= 0 si valeur actuelle disponible)
   * 2) Le format simple 1 colonne (export Flowtym ou tableau direct Date | Demande vs. X | Hôtels...).
   */
  const mapEvoSheet = (ws: XLSX.WorkSheet | undefined, rows: any[][]): ParsedEvoSheetResult => {
    const evoMetaMap = new Map<string, ExplicitEvolutionMetaEntry>();
    const demandByDate = new Map<string, number>();
    const demandDeltaByDate = new Map<string, number | null>();
    const currentRatesByKey = new Map<string, { rate: number | null; status: HotelAvailabilityStatus; label: string }>();

    if (!rows || rows.length < 2) {
      return { evoMetaMap, demandByDate, demandDeltaByDate, currentRatesByKey, hasData: false };
    }

    let hIdx = rows.findIndex(
      (r) =>
        Array.isArray(r) &&
        r.some((cell) => /^(?:date|stay\s*date|s[ée]jour)$/i.test(String(cell || '').trim()))
    );
    if (hIdx < 0) {
      hIdx = rows.findIndex((r) => Array.isArray(r) && r.some((cell) => /date/i.test(String(cell || ''))));
    }
    if (hIdx < 0) hIdx = 0;

    const hd = (rows[hIdx] || []).map((h: any) => String(h ?? '').trim());
    const dIdx = hd.findIndex((h) => /date/i.test(h));
    if (dIdx < 0) {
      return { evoMetaMap, demandByDate, demandDeltaByDate, currentRatesByKey, hasData: false };
    }

    // Détection stricte du format Lighthouse à 2 colonnes par métrique
    const merges = (ws?.['!merges'] || []) as Array<{ s: { r: number; c: number }; e: { r: number; c: number } }>;
    const hasMergedMetricHeader = merges.some(
      (mg) => mg.s.r <= hIdx && mg.e.r >= hIdx && mg.s.c > dIdx && mg.e.c >= mg.s.c + 1
    );

    let pairedHeaderEmptyFollowers = 0;
    let totalMetricHeaders = 0;
    for (let cIdx = dIdx + 1; cIdx < hd.length; cIdx++) {
      const colName = hd[cIdx];
      if (!colName) continue;
      totalMetricHeaders++;
      if (cIdx + 1 < hd.length && hd[cIdx + 1] === '') {
        pairedHeaderEmptyFollowers++;
      }
    }
    const isPairedSheet =
      hasMergedMetricHeader || (totalMetricHeaders >= 2 && pairedHeaderEmptyFollowers >= Math.floor(totalMetricHeaders / 2));

    let hasData = false;

    for (let r = hIdx + 1; r < rows.length; r++) {
      const row = rows[r] || [];
      const d = parseExcelDate(row[dIdx]);
      if (!d) continue;

      if (isPairedSheet) {
        for (let cIdx = dIdx + 1; cIdx < hd.length; cIdx++) {
          const colName = hd[cIdx];
          if (!colName) continue;

          const currRaw = row[cIdx];
          const deltaRaw = row[cIdx + 1];
          const deltaStr = String(deltaRaw ?? '').trim();

          if (/demande|demand/i.test(colName)) {
            const currDem = parseDemandValue(currRaw);
            if (currDem !== null) {
              demandByDate.set(d, currDem);
            }
            const parsedDemDelta = parseSignedNumericDelta(deltaStr);
            if (parsedDemDelta !== null) {
              demandDeltaByDate.set(d, parsedDemDelta);
              hasData = true;
            } else if (deltaStr === '' && currDem !== null) {
              demandDeltaByDate.set(d, 0);
            }
            continue;
          }

          const hotelKey = normalizeHotelLookupKey(colName);
          const currInfo = parseRateCell(currRaw);
          if (currInfo.status !== 'non_disponible' || currRaw !== '') {
            currentRatesByKey.set(`${d}|${hotelKey}`, currInfo);
          }

          const bracketMatch = deltaStr.match(/^\[(.+)\]$/);
          if (bracketMatch) {
            const inner = bracketMatch[1].trim();
            const innerInfo = parseRateCell(inner);

            if (innerInfo.status === 'disponible' && isPlausibleCommercialRate(innerInfo.rate)) {
              const prevRate = innerInfo.rate;
              const delta =
                currInfo.status === 'disponible' && isPlausibleCommercialRate(currInfo.rate)
                  ? currInfo.rate - prevRate
                  : null;
              evoMetaMap.set(`${d}|${hotelKey}`, {
                delta,
                previousRateEur: prevRate,
                previousStatusLabel: `${prevRate} €`,
                previousWasUnavailable: false,
              });
            } else {
              evoMetaMap.set(`${d}|${hotelKey}`, {
                delta: null,
                previousRateEur: null,
                previousStatusLabel: innerInfo.label || inner,
                previousWasUnavailable: innerInfo.status !== 'disponible',
              });
            }
            hasData = true;
          } else {
            const parsedDelta = parseSignedNumericDelta(deltaStr);
            if (parsedDelta !== null) {
              const candidatePrev =
                currInfo.status === 'disponible' && isPlausibleCommercialRate(currInfo.rate)
                  ? currInfo.rate - parsedDelta
                  : null;
              const hasPlausiblePrev = candidatePrev !== null && isPlausibleCommercialRate(candidatePrev);
              evoMetaMap.set(`${d}|${hotelKey}`, {
                delta: hasPlausiblePrev ? parsedDelta : null,
                previousRateEur: hasPlausiblePrev ? candidatePrev : null,
                previousStatusLabel: hasPlausiblePrev ? `${candidatePrev} €` : null,
                previousWasUnavailable: false,
              });
              hasData = true;
            } else if (deltaStr === '' && currInfo.status === 'disponible' && isPlausibleCommercialRate(currInfo.rate)) {
              // Dans les onglets vs.* de Lighthouse, une sous-colonne vide en face d'un tarif actif signifie 0 € de variation
              evoMetaMap.set(`${d}|${hotelKey}`, {
                delta: 0,
                previousRateEur: currInfo.rate,
                previousStatusLabel: `${currInfo.rate} €`,
                previousWasUnavailable: false,
              });
              hasData = true;
            } else if (currInfo.status !== 'disponible') {
              evoMetaMap.set(`${d}|${hotelKey}`, {
                delta: null,
                previousRateEur: null,
                previousStatusLabel: null,
                previousWasUnavailable: false,
              });
              if (currRaw !== '') hasData = true;
            }
          }
        }
      } else {
        // Format historique 1 colonne par métrique (ex: export Flowtym ou CSV)
        for (let cIdx = 0; cIdx < hd.length; cIdx++) {
          if (cIdx === dIdx) continue;
          const colName = hd[cIdx];
          if (!colName) continue;
          const cellStr = String(row[cIdx] ?? '').trim();

          if (/demande|demand/i.test(colName)) {
            const parsedDemDelta = parseSignedNumericDelta(cellStr);
            if (parsedDemDelta !== null) {
              demandDeltaByDate.set(d, parsedDemDelta);
              hasData = true;
            }
            continue;
          }

          const hotelKey = normalizeHotelLookupKey(colName);
          const bracketMatch = cellStr.match(/^\[(.+)\]$/);
          if (bracketMatch) {
            const inner = bracketMatch[1].trim();
            const innerInfo = parseRateCell(inner);
            if (innerInfo.status === 'disponible' && isPlausibleCommercialRate(innerInfo.rate)) {
              evoMetaMap.set(`${d}|${hotelKey}`, {
                delta: null,
                previousRateEur: innerInfo.rate,
                previousStatusLabel: `${innerInfo.rate} €`,
                previousWasUnavailable: false,
              });
            } else {
              evoMetaMap.set(`${d}|${hotelKey}`, {
                delta: null,
                previousRateEur: null,
                previousStatusLabel: innerInfo.label || inner,
                previousWasUnavailable: innerInfo.status !== 'disponible',
              });
            }
            hasData = true;
          } else {
            const parsedDelta = parseSignedNumericDelta(cellStr);
            if (parsedDelta !== null) {
              evoMetaMap.set(`${d}|${hotelKey}`, {
                delta: parsedDelta,
                previousRateEur: null,
                previousStatusLabel: null,
                previousWasUnavailable: false,
              });
              hasData = true;
            }
          }
        }
      }
    }

    return { evoMetaMap, demandByDate, demandDeltaByDate, currentRatesByKey, hasData };
  };

  const evoHierRes = mapEvoSheet(wsVsHier, rawVsHier);
  const evo3jRes = mapEvoSheet(wsVs3j, rawVs3j);
  const evo7jRes = mapEvoSheet(wsVs7j, rawVs7j);
  const evo14jRes = mapEvoSheet(wsVs14j, rawVs14j);
  const evo30jRes = mapEvoSheet(wsVs30j, rawVs30j);

  const horizonsDetected: EvolutionHorizon[] = [];
  if (evoHierRes.hasData) horizonsDetected.push('1d');
  if (evo3jRes.hasData) horizonsDetected.push('3d');
  if (evo7jRes.hasData) horizonsDetected.push('7d');
  if (evo14jRes.hasData) horizonsDetected.push('14d');
  if (evo30jRes.hasData) horizonsDetected.push('30d');

  const lookupHotelEvo = (
    res: ParsedEvoSheetResult,
    dateStr: string,
    candidateNames: string[]
  ): ExplicitEvolutionMetaEntry | undefined => {
    for (const candidate of candidateNames) {
      if (!candidate) continue;
      const entry = res.evoMetaMap.get(`${dateStr}|${normalizeHotelLookupKey(candidate)}`);
      if (entry) return entry;
    }
    return undefined;
  };

  const frenchDays = ['Dimanche', 'Lundi', 'Mardi', 'Mercredi', 'Jeudi', 'Vendredi', 'Samedi'];
  const records: LighthouseDailyItem[] = [];

  interface LongRowInfo {
    rateRaw: any;
    statusRaw: any;
    stars?: number;
    roomType?: string;
    ratePlan?: string;
    bookingConditions?: string;
    cancellationPolicy?: string;
    breakfastIncluded?: boolean | null;
    losNights?: number;
    occupancyGuests?: number;
    observedAt?: string;
  }

  // Si format long, on regroupe d'abord les lignes par dateStr
  const groupedLongRows = new Map<string, Map<string, LongRowInfo>>();
  const groupedLongDemand = new Map<string, any>();
  if (isLongFormat) {
    const statusColIdx = headerRow.findIndex((h) => /(dispo|statut|status|availability|avail)/i.test(h));
    const starsColIdx = headerRow.findIndex((h) => /(etoile|star)/i.test(h));
    const roomColIdx = headerRow.findIndex((h) => /(chambre|room\s*type|typologie|categorie)/i.test(h));
    const planColIdx = headerRow.findIndex((h) => /(plan\s*tarifaire|rate\s*plan|plan|tarif\s*code)/i.test(h));
    const condColIdx = headerRow.findIndex((h) => /(condition|annulation|cancellation|policy|flex)/i.test(h));
    const bfastColIdx = headerRow.findIndex((h) => /(petit[\s-]*dej|breakfast|meal|pdj)/i.test(h));
    const losColIdx = headerRow.findIndex((h) => /(los|duree|nuits|nights)/i.test(h));
    const occColIdx = headerRow.findIndex((h) => /(occ|pax|personne|guest)/i.test(h) && !/taux/i.test(h));
    const obsColIdx = headerRow.findIndex((h) => /(relev|observ|scrap|horodatage|timestamp)/i.test(h));

    for (let r = headerRowIndex + 1; r < rawTarifs.length; r++) {
      const row = rawTarifs[r];
      const dispRow = rawTarifsDisplay[r] || row;
      const d = parseExcelDate(row[dateColIdx >= 0 ? dateColIdx : 0]);
      const compName = String(row[longCompetitorColIdx] ?? '').trim();
      if (!d || !compName) continue;
      if (!groupedLongRows.has(d)) groupedLongRows.set(d, new Map());
      if (demandColIdx >= 0 && row[demandColIdx] !== '' && row[demandColIdx] !== undefined && !groupedLongDemand.has(d)) {
        groupedLongDemand.set(d, dispRow[demandColIdx] ?? row[demandColIdx]);
      }
      const starsParsed = starsColIdx >= 0 ? parseInt(String(row[starsColIdx] ?? ''), 10) : NaN;
      const roomVal = roomColIdx >= 0 ? String(row[roomColIdx] ?? '').trim() : '';
      const planVal = planColIdx >= 0 ? String(row[planColIdx] ?? '').trim() : '';
      const condVal = condColIdx >= 0 ? String(row[condColIdx] ?? '').trim() : '';
      const bfastVal = bfastColIdx >= 0 ? String(row[bfastColIdx] ?? '').trim().toLowerCase() : '';
      const losVal = losColIdx >= 0 ? parseInt(String(row[losColIdx] ?? ''), 10) : NaN;
      const occVal = occColIdx >= 0 ? parseInt(String(row[occColIdx] ?? ''), 10) : NaN;
      let rowObsIso: string | undefined;
      if (obsColIdx >= 0 && row[obsColIdx]) {
        const rawObs = row[obsColIdx];
        if (rawObs instanceof Date && !isNaN(rawObs.getTime())) {
          rowObsIso = rawObs.toISOString();
        } else {
          const parsedObsDate = parseExcelDate(rawObs);
          if (parsedObsDate) {
            const tm = String(rawObs).match(/(\d{2}:\d{2}(?::\d{2})?)/);
            rowObsIso = new Date(`${parsedObsDate}T${tm ? (tm[1].length === 5 ? `${tm[1]}:00` : tm[1]) : '09:00:00'}Z`).toISOString();
          }
        }
      }

      const breakfastIncluded =
        bfastVal === ''
          ? null
          : /oui|yes|inclus|incl|true|1|bb/i.test(bfastVal)
          ? true
          : /non|no|excl|false|0|ro/i.test(bfastVal)
          ? false
          : null;

      if (roomVal) detectedRoomType = roomVal;
      if (planVal) detectedRatePlan = planVal;
      if (condVal) detectedConditions = condVal;

      groupedLongRows.get(d)!.set(compName, {
        rateRaw: row[longRateColIdx],
        statusRaw: statusColIdx >= 0 ? row[statusColIdx] : '',
        stars: !isNaN(starsParsed) ? Math.min(5, Math.max(1, starsParsed)) : 4,
        roomType: roomVal || undefined,
        ratePlan: planVal || undefined,
        bookingConditions: condVal || undefined,
        cancellationPolicy: condVal || undefined,
        breakfastIncluded,
        losNights: !isNaN(losVal) && losVal > 0 ? losVal : undefined,
        occupancyGuests: !isNaN(occVal) && occVal > 0 ? occVal : undefined,
        observedAt: rowObsIso,
      });
    }
  }

  const buildDayRecord = (
    dateStr: string,
    demandRawVal: any,
    folkRawVal: any,
    compEntries: Array<{
      name: string;
      rawVal: any;
      stars?: number;
      roomType?: string;
      ratePlan?: string;
      bookingConditions?: string;
      cancellationPolicy?: string;
      breakfastIncluded?: boolean | null;
      losNights?: number;
      occupancyGuests?: number;
      observedAt?: string;
    }>
  ) => {
    const dt = new Date(`${dateStr}T12:00:00Z`);
    const dayOfWeek = frenchDays[dt.getUTCDay()];
    const isWeekend = dt.getUTCDay() === 5 || dt.getUTCDay() === 6;

    const apInfo = apercuMap.get(dateStr);
    const parsedDemand = parseDemandValue(demandRawVal);
    const evoTabDemand =
      evoHierRes.demandByDate.get(dateStr) ??
      evo3jRes.demandByDate.get(dateStr) ??
      evo7jRes.demandByDate.get(dateStr) ??
      null;
    const fileDemand = parsedDemand !== null ? parsedDemand : (apInfo?.demand ?? evoTabDemand);

    const demandEvolution1d = evoHierRes.demandDeltaByDate.get(dateStr) ?? null;
    const demandEvolution3d = evo3jRes.demandDeltaByDate.get(dateStr) ?? null;
    const demandEvolution7d = evo7jRes.demandDeltaByDate.get(dateStr) ?? null;

    // Ne JAMAIS inventer un tarif de l'hôtel de référence si la colonne n'est pas fournie dans l'import
    const folkCell = parseRateCell(folkRawVal);
    const folkFromVs =
      evoHierRes.currentRatesByKey.get(`${dateStr}|${normalizeHotelLookupKey(refHotelName)}`) ||
      evoHierRes.currentRatesByKey.get(`${dateStr}|folkestone opera`) ||
      evoHierRes.currentRatesByKey.get(`${dateStr}|folkestone`);
    const effectiveFolkCell =
      folkCell.status !== 'non_disponible' || folkRawVal !== '' ? folkCell : (folkFromVs ?? folkCell);

    const folkRate = effectiveFolkCell.rate;
    const folkStatus: HotelAvailabilityStatus = effectiveFolkCell.status;
    const folkLabel = effectiveFolkCell.label;

    const refCandidates = [refHotelName, 'Folkestone Opéra', 'Folkestone Opera', 'Folkestone'];
    const folkMeta1d = lookupHotelEvo(evoHierRes, dateStr, refCandidates);
    const folkMeta3d = lookupHotelEvo(evo3jRes, dateStr, refCandidates);
    const folkMeta7d = lookupHotelEvo(evo7jRes, dateStr, refCandidates);
    const folkMeta14d = lookupHotelEvo(evo14jRes, dateStr, refCandidates);
    const folkMeta30d = lookupHotelEvo(evo30jRes, dateStr, refCandidates);

    const folkExplicitMeta: Partial<Record<EvolutionHorizon, ExplicitEvolutionMetaEntry>> = {};
    if (folkMeta1d) folkExplicitMeta['1d'] = folkMeta1d;
    if (folkMeta3d) folkExplicitMeta['3d'] = folkMeta3d;
    if (folkMeta7d) folkExplicitMeta['7d'] = folkMeta7d;
    if (folkMeta14d) folkExplicitMeta['14d'] = folkMeta14d;
    if (folkMeta30d) folkExplicitMeta['30d'] = folkMeta30d;

    const competitors: CompetitorRateRecord[] = compEntries.map((entry, idx) => {
      let { rate, status, label } = parseRateCell(entry.rawVal);
      if (status === 'non_disponible' && (entry.rawVal === '' || entry.rawVal === undefined)) {
        const fromVs = evoHierRes.currentRatesByKey.get(`${dateStr}|${normalizeHotelLookupKey(entry.name)}`);
        if (fromVs) {
          rate = fromVs.rate;
          status = fromVs.status;
          label = fromVs.label;
        }
      }

      const meta1d = lookupHotelEvo(evoHierRes, dateStr, [entry.name]);
      const meta3d = lookupHotelEvo(evo3jRes, dateStr, [entry.name]);
      const meta7d = lookupHotelEvo(evo7jRes, dateStr, [entry.name]);
      const meta14d = lookupHotelEvo(evo14jRes, dateStr, [entry.name]);
      const meta30d = lookupHotelEvo(evo30jRes, dateStr, [entry.name]);

      const explicitEvolutionMeta: Partial<Record<EvolutionHorizon, ExplicitEvolutionMetaEntry>> = {};
      if (meta1d) explicitEvolutionMeta['1d'] = meta1d;
      if (meta3d) explicitEvolutionMeta['3d'] = meta3d;
      if (meta7d) explicitEvolutionMeta['7d'] = meta7d;
      if (meta14d) explicitEvolutionMeta['14d'] = meta14d;
      if (meta30d) explicitEvolutionMeta['30d'] = meta30d;

      const gapVsFolkestoneEur = rate !== null && folkRate !== null ? rate - folkRate : null;

      return {
        id: `comp-upload-${idx}`,
        name: entry.name,
        stars: entry.stars ?? 4,
        rate,
        status,
        statusLabel: label,
        gapVsFolkestoneEur,
        evolution1d: meta1d?.delta ?? null,
        evolution3d: meta3d?.delta ?? null,
        evolution7d: meta7d?.delta ?? null,
        evolution14d: meta14d?.delta ?? null,
        evolution30d: meta30d?.delta ?? null,
        explicitEvolutionMeta,
        roomType: entry.roomType || detectedRoomType,
        ratePlan: entry.ratePlan || detectedRatePlan,
        bookingConditions: entry.bookingConditions || detectedConditions,
        cancellationPolicy: entry.cancellationPolicy || 'Non précisé',
        breakfastIncluded: entry.breakfastIncluded ?? null,
        losNights: entry.losNights ?? parseLosNumber(detectedLos),
        occupancyGuests: entry.occupancyGuests ?? parseOccupancyNumber(detectedOccupancy),
        observedAt: entry.observedAt || detectedObservedAtIso,
      };
    });

    const soldOutCount = competitors.filter((c) => c.status === 'epuise' || c.status === 'non_disponible').length;
    const soldOutRatio = competitors.length > 0 ? soldOutCount / competitors.length : 0;
    const demandIndex =
      fileDemand !== null
        ? fileDemand
        : Math.min(95, Math.max(25, Math.round((isWeekend ? 62 : 46) + soldOutRatio * 40)));
    const demandLevel = getDemandLevelFromIndex(demandIndex);

    const flowtymMedianEur = calculateFlowtymMedian(competitors);
    const lighthouseMedianEur = apInfo && apInfo.medianLh > 0 ? Math.round(apInfo.medianLh) : flowtymMedianEur;
    const medianGapEur = flowtymMedianEur - lighthouseMedianEur;
    const medianGapPct = lighthouseMedianEur > 0 ? Math.round((medianGapEur / lighthouseMedianEur) * 1000) / 10 : 0;

    const availableCompRates = competitors
      .filter((c) => c.status === 'disponible' && c.rate !== null && c.rate > 0)
      .map((c) => c.rate as number);

    const compsetAverage =
      availableCompRates.length > 0
        ? Math.round(availableCompRates.reduce((a, b) => a + b, 0) / availableCompRates.length)
        : 0;

    const minCompRate = availableCompRates.length > 0 ? Math.min(...availableCompRates) : null;
    const minCompHotel = competitors.find((c) => c.rate === minCompRate);
    const minCompHotelName = minCompHotel ? minCompHotel.name : null;

    const maxCompRate = availableCompRates.length > 0 ? Math.max(...availableCompRates) : null;
    const maxCompHotel = competitors.find((c) => c.rate === maxCompRate);
    const maxCompHotelName = maxCompHotel ? maxCompHotel.name : null;

    const allAvailableRates =
      folkRate !== null
        ? [folkRate, ...availableCompRates].sort((a, b) => a - b)
        : [...availableCompRates].sort((a, b) => a - b);
    const folkRank = folkRate !== null ? allAvailableRates.indexOf(folkRate) + 1 : null;
    const totalAvailableHotels = allAvailableRates.length;

    let folkPositioning: 'en_dessous' | 'aligne' | 'au_dessus' | 'non_disponible' = 'non_disponible';
    let folkPositioningLabel = 'Non disponible';

    if (folkRate !== null && lighthouseMedianEur > 0) {
      const gapPct = ((folkRate - lighthouseMedianEur) / lighthouseMedianEur) * 100;
      if (gapPct <= -8 || folkRank === 1) {
        folkPositioning = 'en_dessous';
        folkPositioningLabel = folkRank === 1 ? '1er moins cher (En dessous)' : 'En dessous du marché';
      } else if (gapPct >= 8 || folkRank === totalAvailableHotels) {
        folkPositioning = 'au_dessus';
        folkPositioningLabel = folkRank === totalAvailableHotels ? 'Le plus cher (Au-dessus)' : 'Au-dessus du marché';
      } else {
        folkPositioning = 'aligne';
        folkPositioningLabel = 'Aligné sur le marché';
      }
    }

    const folkestone: FolkestoneRateRecord = {
      name: refHotelName,
      rate: folkRate,
      status: folkStatus,
      statusLabel: folkLabel,
      evolution1d: folkMeta1d?.delta ?? null,
      evolution3d: folkMeta3d?.delta ?? null,
      evolution7d: folkMeta7d?.delta ?? null,
      evolution14d: folkMeta14d?.delta ?? null,
      evolution30d: folkMeta30d?.delta ?? null,
      explicitEvolutionMeta: folkExplicitMeta,
      gapVsLighthouseMedianEur: folkRate !== null ? folkRate - lighthouseMedianEur : null,
      gapVsLighthouseMedianPct:
        folkRate !== null && lighthouseMedianEur > 0
          ? Math.round(((folkRate - lighthouseMedianEur) / lighthouseMedianEur) * 1000) / 10
          : null,
      gapVsFlowtymMedianEur: folkRate !== null ? folkRate - flowtymMedianEur : null,
      gapVsFlowtymMedianPct:
        folkRate !== null && flowtymMedianEur > 0
          ? Math.round(((folkRate - flowtymMedianEur) / flowtymMedianEur) * 1000) / 10
          : null,
      rank: folkRank,
      totalAvailable: totalAvailableHotels,
      positioning: folkPositioning,
      positioningLabel: folkPositioningLabel,
    };

    const increasedCount1d = competitors.filter((c) => c.evolution1d !== null && c.evolution1d > 0).length;
    const decreasedCount1d = competitors.filter((c) => c.evolution1d !== null && c.evolution1d < 0).length;
    const stableCount1d = competitors.filter((c) => c.evolution1d === 0).length;
    const increasedCount7d = competitors.filter((c) => c.evolution7d !== null && c.evolution7d > 0).length;
    const decreasedCount7d = competitors.filter((c) => c.evolution7d !== null && c.evolution7d < 0).length;
    const increasedCount14d = competitors.filter((c) => (c.evolution14d ?? null) !== null && (c.evolution14d as number) > 0).length;
    const decreasedCount14d = competitors.filter((c) => (c.evolution14d ?? null) !== null && (c.evolution14d as number) < 0).length;
    const increasedCount30d = competitors.filter((c) => (c.evolution30d ?? null) !== null && (c.evolution30d as number) > 0).length;
    const decreasedCount30d = competitors.filter((c) => (c.evolution30d ?? null) !== null && (c.evolution30d as number) < 0).length;

    let maxIncrease7d: { hotelName: string; amount: number } | null = null;
    let maxDecrease7d: { hotelName: string; amount: number } | null = null;
    competitors.forEach((c) => {
      if (c.evolution7d !== null) {
        if (c.evolution7d > 0 && (!maxIncrease7d || c.evolution7d > maxIncrease7d.amount)) {
          maxIncrease7d = { hotelName: c.name, amount: c.evolution7d };
        }
        if (c.evolution7d < 0 && (!maxDecrease7d || c.evolution7d < maxDecrease7d.amount)) {
          maxDecrease7d = { hotelName: c.name, amount: c.evolution7d };
        }
      }
    });

    const aiAlerts = generateLighthouseAIAlerts(
      dateStr,
      demandIndex,
      demandLevel,
      folkRate,
      folkStatus,
      lighthouseMedianEur,
      flowtymMedianEur,
      competitors,
      increasedCount1d,
      decreasedCount1d,
      soldOutCount
    );

    records.push({
      id: `lh-import-${dateStr}`,
      dateStr,
      dayOfWeek,
      isWeekend,
      demandIndex,
      demandIndexFromFile: fileDemand,
      demandLevel,
      demandEvolution1d,
      demandEvolution3d,
      demandEvolution7d,
      lighthouseMedianEur,
      flowtymMedianEur,
      medianGapEur,
      medianGapPct,
      folkestone,
      competitors,
      compsetAverage,
      minCompRate,
      minCompHotelName,
      maxCompRate,
      maxCompHotelName,
      totalAvailableHotels,
      totalSoldOutHotels: soldOutCount,
      increasedCount1d,
      decreasedCount1d,
      stableCount1d,
      increasedCount7d,
      decreasedCount7d,
      increasedCount14d,
      decreasedCount14d,
      increasedCount30d,
      decreasedCount30d,
      maxIncrease7d,
      maxDecrease7d,
      observedAt: compEntries.find((e) => e.observedAt)?.observedAt || detectedObservedAtIso,
      sourceFileName: fileName,
      sourceProvider: 'lighthouse',
      roomType: compEntries.find((e) => e.roomType)?.roomType || detectedRoomType,
      ratePlan: compEntries.find((e) => e.ratePlan)?.ratePlan || detectedRatePlan,
      bookingConditions: compEntries.find((e) => e.bookingConditions)?.bookingConditions || detectedConditions,
      aiAlerts,
    });
  };

  if (isLongFormat) {
    groupedLongRows.forEach((compMap, dateStr) => {
      let folkVal: any = '';
      const compEntries: Array<{
        name: string;
        rawVal: any;
        stars?: number;
        roomType?: string;
        ratePlan?: string;
        bookingConditions?: string;
        cancellationPolicy?: string;
        breakfastIncluded?: boolean | null;
        losNights?: number;
        occupancyGuests?: number;
        observedAt?: string;
      }> = [];
      compMap.forEach((info, compName) => {
        if (isReferenceHotelHeader(compName)) {
          folkVal = /complet|epuis|sold/i.test(String(info.statusRaw)) ? 'Épuisé' : info.rateRaw;
        } else {
          const combinedVal = /complet|epuis|sold/i.test(String(info.statusRaw)) ? 'Épuisé' : info.rateRaw;
          compEntries.push({
            name: compName,
            rawVal: combinedVal,
            stars: info.stars,
            roomType: info.roomType,
            ratePlan: info.ratePlan,
            bookingConditions: info.bookingConditions,
            cancellationPolicy: info.cancellationPolicy,
            breakfastIncluded: info.breakfastIncluded,
            losNights: info.losNights,
            occupancyGuests: info.occupancyGuests,
            observedAt: info.observedAt,
          });
        }
      });
      buildDayRecord(dateStr, groupedLongDemand.get(dateStr) ?? '', folkVal, compEntries);
    });
  } else {
    for (let r = headerRowIndex + 1; r < rawTarifs.length; r++) {
      const row = rawTarifs[r];
      const dispRow = rawTarifsDisplay[r] || row;
      const dateStr = parseExcelDate(row[dateColIdx >= 0 ? dateColIdx : 0]);
      if (!dateStr) continue;
      const demandRaw = demandColIdx >= 0 ? (dispRow[demandColIdx] ?? row[demandColIdx]) : '';
      const folkRaw = folkestoneColIdx >= 0 ? row[folkestoneColIdx] : '';
      const compEntries = competitorCols.map((c) => ({
        name: c.name,
        rawVal: row[c.idx],
      }));
      buildDayRecord(dateStr, demandRaw, folkRaw, compEntries);
    }
  }

  if (records.length === 0) {
    throw new Error('Aucune date valide ou ligne tarifaire détectée dans ce fichier Lighthouse.');
  }

  records.sort((a, b) => a.dateStr.localeCompare(b.dateStr));
  const fmtFr = (iso: string) => {
    const [y, m, d] = iso.split('-');
    return `${d}/${m}/${y}`;
  };

  const obsDateObj = new Date(detectedObservedAtIso);
  const extractedAtLabel = `${obsDateObj.toLocaleDateString('fr-FR', { timeZone: 'UTC' })} à ${obsDateObj.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit', timeZone: 'UTC' })}`;

  return {
    metadata: {
      id: `ext-upload-${Date.now()}`,
      fileName,
      extractedAt: extractedAtLabel,
      observedAtIso: detectedObservedAtIso,
      sourceChannel: detectedChannel,
      currency: detectedCurrency,
      los: detectedLos,
      occupancy: detectedOccupancy,
      roomType: detectedRoomType,
      ratePlan: detectedRatePlan,
      bookingConditions: detectedConditions,
      horizonsDetected,
      compsetName: `Import réel (${records[0]?.competitors.length || 0} concurrents)`,
      referenceHotel: refHotelName,
      dateRange: `${fmtFr(records[0].dateStr)} — ${fmtFr(records[records.length - 1].dateStr)}`,
      totalDatesCount: records.length,
      isCustomUpload: true,
    },
    records,
  };
}

function parseRateCell(val: any): { rate: number | null; status: HotelAvailabilityStatus; label: string } {
  if (val === null || val === undefined || val === '') {
    return { rate: null, status: 'non_disponible', label: 'N/D' };
  }

  if (typeof val === 'number' && !isNaN(val) && val > 0) {
    const rounded = Math.round(val);
    if (rounded < MIN_PLAUSIBLE_HOTEL_RATE_EUR) {
      return { rate: null, status: 'non_disponible', label: String(val) };
    }
    return { rate: rounded, status: 'disponible', label: `${rounded} €` };
  }

  const rawTrimmed = String(val).trim();
  const str = rawTrimmed.toLowerCase();

  if (
    str === '-' ||
    str === 'n/a' ||
    str === 'n/d' ||
    str === 'na' ||
    str === 'indisponible' ||
    str === 'unavailable' ||
    str.includes('no availability')
  ) {
    return { rate: null, status: 'non_disponible', label: 'N/D' };
  }

  if (str.includes('epuis') || str.includes('épuis') || str.includes('complet') || str.includes('sold')) {
    return { rate: null, status: 'epuise', label: 'Épuisé' };
  }
  if (/\blos\s*\d*/i.test(str) || str.includes('2 nuits') || str.includes('min stay') || /\bmin\s*\d+\s*nuit/i.test(str)) {
    const withoutLos = str
      .replace(/los\s*\d*/gi, '')
      .replace(/\d+\s*nuits?/gi, '')
      .replace(/min\s*stay/gi, '')
      .replace(/[^0-9.,]/g, '')
      .replace(',', '.');
    const num = parseFloat(withoutLos);
    return {
      rate: !isNaN(num) && Math.round(num) >= MIN_PLAUSIBLE_HOTEL_RATE_EUR ? Math.round(num) : null,
      status: 'los2',
      label: rawTrimmed.toUpperCase().includes('LOS') ? rawTrimmed : 'LOS2',
    };
  }
  if (/1\s*(?:pax|pers|personne|guest|adult|chambre|p\b)/i.test(str) || str === 'seulement') {
    const withoutPax = str
      .replace(/1\s*(?:pax|pers|personne|guest|adult|chambre|p\b)(?:\s*seulement)?/gi, '')
      .replace(/seulement/gi, '')
      .replace(/[^0-9.,]/g, '')
      .replace(',', '.');
    const num = parseFloat(withoutPax);
    return {
      rate: !isNaN(num) && Math.round(num) >= MIN_PLAUSIBLE_HOTEL_RATE_EUR ? Math.round(num) : null,
      status: '1pax',
      label: str.includes('seulement') ? '1 pax seulement' : '1 pax',
    };
  }

  // Extraction numérique robuste (ex: "1 250,50 €", "€345", "345 EUR")
  const cleaned = str
    .replace(/€/g, '')
    .replace(/eur/gi, '')
    .replace(/[\s\u00a0\u202f]/g, '')
    .replace(',', '.');
  const num = parseFloat(cleaned);

  if (!isNaN(num) && num > 0) {
    const rounded = Math.round(num);
    if (rounded < MIN_PLAUSIBLE_HOTEL_RATE_EUR) {
      return { rate: null, status: 'non_disponible', label: rawTrimmed || 'N/D' };
    }
    return { rate: rounded, status: 'disponible', label: `${rounded} €` };
  }

  return { rate: null, status: 'non_disponible', label: rawTrimmed || 'N/D' };
}

function parseExcelDate(val: any): string | null {
  if (val === null || val === undefined || val === '') return null;
  if (val instanceof Date && !isNaN(val.getTime())) {
    // Ajouter +60s pour neutraliser les arrondis à 23:59:59 lors de la conversion des dates Excel par SheetJS
    const safe = new Date(val.getTime() + 60_000);
    const y = safe.getFullYear();
    const m = String(safe.getMonth() + 1).padStart(2, '0');
    const d = String(safe.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  const rawStr = String(val).trim();
  // Retirer un éventuel préfixe de jour de semaine (ex: "Ven 20/11/2026", "Sam 21/11/2026", "Fri 20/11/2026")
  const str = rawStr
    .replace(
      /^(?:lundi|lun|mardi|mar|mercredi|mer|jeudi|jeu|vendredi|ven|samedi|sam|dimanche|dim|monday|mon|tuesday|tue|wednesday|wed|thursday|thu|friday|fri|saturday|sat|sunday|sun)\.?\s+/i,
      ''
    )
    .trim();

  if (/^\d{4}-\d{2}-\d{2}$/.test(str)) return str;

  // YYYY/MM/DD
  const ymd = str.match(/^(\d{4})[\/\.-](\d{1,2})[\/\.-](\d{1,2})$/);
  if (ymd) {
    return `${ymd[1]}-${ymd[2].padStart(2, '0')}-${ymd[3].padStart(2, '0')}`;
  }

  // DD/MM/YYYY ou DD/MM/YY
  const m = str.match(/^(\d{1,2})[\/\.-](\d{1,2})[\/\.-](\d{2,4})$/);
  if (m) {
    const d = m[1].padStart(2, '0');
    const mo = m[2].padStart(2, '0');
    let y = m[3];
    if (y.length === 2) {
      y = Number(y) < 70 ? `20${y}` : `19${y}`;
    }
    return `${y}-${mo}-${d}`;
  }

  // Format texte FR/EN (ex: "18 nov. 2026" ou "18 novembre 2026")
  const monthsMap: Record<string, string> = {
    jan: '01', janv: '01', janvier: '01', january: '01',
    feb: '02', fev: '02', fevr: '02', fevrier: '02', february: '02',
    mar: '03', mars: '03', march: '03',
    apr: '04', avr: '04', avril: '04', april: '04',
    may: '05', mai: '05',
    jun: '06', juin: '06', june: '06',
    jul: '07', juil: '07', juillet: '07', july: '07',
    aug: '08', aout: '08', august: '08',
    sep: '09', sept: '09', septembre: '09', september: '09',
    oct: '10', octobre: '10', october: '10',
    nov: '11', novembre: '11', november: '11',
    dec: '12', decembre: '12', december: '12',
  };
  const normDateTxt = str
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\./g, '');
  const txtMatch = normDateTxt.match(/(\d{1,2})\s+([a-z]+)\s+(\d{4})/);
  if (txtMatch && monthsMap[txtMatch[2]]) {
    return `${txtMatch[3]}-${monthsMap[txtMatch[2]]}-${txtMatch[1].padStart(2, '0')}`;
  }

  // Serial Excel number (1900 epoch = 25569) avec ancrage à midi UTC pour éviter tout décalage
  const num = Number(val);
  if (!isNaN(num) && num > 30000 && num < 70000) {
    const parsed = new Date(Math.round((num - 25569) * 86400 * 1000 + 12 * 3600 * 1000));
    if (!isNaN(parsed.getTime())) {
      const y = parsed.getUTCFullYear();
      const mo = String(parsed.getUTCMonth() + 1).padStart(2, '0');
      const d = String(parsed.getUTCDate()).padStart(2, '0');
      return `${y}-${mo}-${d}`;
    }
  }

  return null;
}
