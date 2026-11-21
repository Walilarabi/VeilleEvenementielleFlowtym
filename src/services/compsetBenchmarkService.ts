/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { CompetitorHotel, Hotel, MarketCompressionAlert, StandardDemandLevel } from '../types';
import { INITIAL_HOTELS } from '../data/mockData';
import { getHotelRMSConfig } from './rmsSettingsService';
import { getImportedLighthouseRecordMap } from './lighthouseAnalysisEngine';
import { getCentralizedCompetitiveSummaryForDate } from './competitiveRateRepository';

export interface CompsetSnapshot {
  hotelId: string;
  hotelName: string;
  dateStr: string;
  myRate: number;
  compsetAverage: number;
  compsetMedian: number;
  rateSpreadVsCompset: number; // in € (myRate - compsetAverage)
  rateSpreadPercent: number; // in %
  soldOutCount: number;
  totalCompetitors: number;
  marketPosition: number; // rank, e.g. 2nd out of 6
  demandLevel: StandardDemandLevel;
  competitors: CompetitorHotel[];
  compressionAlert?: MarketCompressionAlert;
}

// Compset de référence fallback si aucun hôtel trouvé
export const FOLKESTONE_COMPSET_BASE: Omit<CompetitorHotel, 'currentRate' | 'isSoldOut' | 'rateTrend' | 'deltaPercent' | 'lastObservedAt'>[] = [
  {
    id: 'comp-stpetersbourg',
    name: 'Hôtel Saint-Pétersbourg Opéra & Spa',
    stars: 4,
    roomCount: 50,
    distanceMeters: 180,
    address: '35 Rue de Caumartin, 75009 Paris',
    lat: 48.8726,
    lng: 2.3282,
    isFullyComparable: true,
    baselineRate: 255,
    roomType: 'Chambre Classique Double',
    scrapedSource: 'Direct Web + Booking.com Engine',
  },
  {
    id: 'comp-charing-cross',
    name: 'Hôtel Charing Cross',
    stars: 4,
    roomCount: 52,
    distanceMeters: 290,
    address: '39 Rue Pasquier, 75008 Paris',
    lat: 48.8752,
    lng: 2.3237,
    isFullyComparable: true,
    baselineRate: 245,
    roomType: 'Chambre Supérieure',
    scrapedSource: 'SynXis / GDS Amadeus RateFeed',
  },
  {
    id: 'comp-astra-opera',
    name: 'Hôtel Astra Opéra (Astotel)',
    stars: 4,
    roomCount: 73,
    distanceMeters: 340,
    address: '29 Rue de Caumartin, 75009 Paris',
    lat: 48.8719,
    lng: 2.3281,
    isFullyComparable: true,
    baselineRate: 270,
    roomType: 'Chambre Confort',
    scrapedSource: 'Direct Brand Website',
  },
  {
    id: 'comp-indigo-opera',
    name: 'Hôtel Indigo Paris - Opéra (IHG)',
    stars: 4,
    roomCount: 57,
    distanceMeters: 450,
    address: '2 Rue Édouard VII, 75009 Paris',
    lat: 48.8713,
    lng: 2.3292,
    isFullyComparable: false,
    baselineRate: 295,
    roomType: 'Chambre Standard King',
    scrapedSource: 'IHG Central Reservation / Expedia API',
  },
  {
    id: 'comp-pulitzer',
    name: 'Hôtel Pulitzer Paris',
    stars: 4,
    roomCount: 44,
    distanceMeters: 620,
    address: '23 Rue du Faubourg Montmartre, 75009 Paris',
    lat: 48.8736,
    lng: 2.3422,
    isFullyComparable: true,
    baselineRate: 260,
    roomType: 'Chambre Double Cosy',
    scrapedSource: 'Booking.com Channel XML',
  },
];

function computeFallbackGeoOffset(
  baseLat: number,
  baseLng: number,
  distanceKm: number,
  index: number
): { lat: number; lng: number } {
  const radiusKm = Math.max(0.25, distanceKm || 0.6);
  const angleRad = ((index * 137.5) % 360) * (Math.PI / 180);
  const dLat = (radiusKm * Math.cos(angleRad)) / 111.32;
  const dLng = (radiusKm * Math.sin(angleRad)) / (111.32 * Math.max(0.2, Math.cos((baseLat * Math.PI) / 180)));
  return {
    lat: Number((baseLat + dLat).toFixed(6)),
    lng: Number((baseLng + dLng).toFixed(6)),
  };
}

/**
 * Calcule les prix du compset pour une date donnée en fonction des événements actifs
 * et du CompSet configuré pour l'établissement sélectionné.
 */
export function getCompsetForDate(
  hotelId: string,
  dateStr: string,
  myCurrentRate: number,
  activeEventsCount: number,
  maxRMScore: number,
  totalPax: number,
  hotelOverride?: Hotel
): CompsetSnapshot {
  const hotel = hotelOverride || INITIAL_HOTELS.find((h) => h.id === hotelId) || INITIAL_HOTELS[0];
  const rmsConfig = getHotelRMSConfig(hotel);
  const configuredCompset = rmsConfig.compSet.filter((c) => c.isActive);

  // Déterminer le facteur de compression du marché
  let compressionRatio = 1.0;
  let soldOutThreshold = 0.05; // 5% chance of sold out on normal day

  if (maxRMScore >= 80 || totalPax >= 100000) {
    compressionRatio = 1.35 + (maxRMScore - 80) * 0.015;
    soldOutThreshold = 0.55;
  } else if (maxRMScore >= 60 || activeEventsCount >= 2) {
    compressionRatio = 1.15 + (maxRMScore - 60) * 0.008;
    soldOutThreshold = 0.25;
  }

  // Pseudo-random déterministe basé sur la date et l'hôtel
  const dateHash = (dateStr + hotelId).split('').reduce((acc, ch) => acc * 31 + ch.charCodeAt(0), 7);

  const sourcePool =
    configuredCompset.length > 0
      ? configuredCompset.map((c, idx) => {
          const coords =
            typeof c.lat === 'number' && typeof c.lng === 'number'
              ? { lat: c.lat, lng: c.lng }
              : computeFallbackGeoOffset(hotel.lat, hotel.lng, c.distanceKm || 0.5, idx);
          return {
            id: c.id,
            name: c.name,
            stars: c.stars,
            roomCount: Math.max(25, Math.round(hotel.roomCount * 1.1)),
            distanceMeters: Math.round((c.distanceKm || 0.5) * 1000),
            address: c.address || c.city,
            lat: coords.lat,
            lng: coords.lng,
            isFullyComparable: c.isFullyComparable,
            baselineRate: c.baseRateEur || hotel.baseADR,
            roomType: c.defaultRoomType || 'Chambre Classique',
            scrapedSource: 'Lighthouse Rate Insight & OTA Feed',
          };
        })
      : FOLKESTONE_COMPSET_BASE;

  const centralDay = getCentralizedCompetitiveSummaryForDate(hotel.id, dateStr);
  const lhDay = getImportedLighthouseRecordMap(hotel.id).get(dateStr);
  let soldOutCount = 0;
  let competitors: CompetitorHotel[];

  if (centralDay && centralDay.hasRealData && centralDay.competitors.length > 0) {
    competitors = centralDay.competitors.slice(0, 12).map((cc, idx) => {
      const ccNorm = cc.competitorName.toLowerCase();
      const matched = sourcePool.find((sp) => {
        const spNorm = sp.name.toLowerCase();
        return spNorm === ccNorm || spNorm.includes(ccNorm) || ccNorm.includes(spNorm);
      });
      const fallbackCoords = computeFallbackGeoOffset(hotel.lat, hotel.lng, 0.45, idx);
      const isUnavailable = cc.status !== 'disponible' || cc.rateEur === null || cc.rateEur <= 0;
      if (isUnavailable) soldOutCount++;

      const baselineRate = matched?.baselineRate || hotel.baseADR || 250;
      const finalRate = !isUnavailable ? Math.round(cc.rateEur as number) : 0;
      const evoMetric =
        cc.evolutions['1d'].direction !== 'donnee_manquante' && cc.evolutions['1d'].direction !== 'indisponible'
          ? cc.evolutions['1d']
          : cc.evolutions['7d'].direction !== 'donnee_manquante' && cc.evolutions['7d'].direction !== 'indisponible'
          ? cc.evolutions['7d']
          : null;
      const deltaPercent = evoMetric?.deltaPct ?? 0;
      const rateTrend: 'up' | 'stable' | 'down' =
        evoMetric?.direction === 'hausse' ? 'up' : evoMetric?.direction === 'baisse' ? 'down' : 'stable';

      const obsLabel = cc.observedAt
        ? new Date(cc.observedAt).toLocaleString('fr-FR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })
        : 'Base centralisée';

      return {
        id: matched?.id || `central-comp-${idx}`,
        name: cc.competitorName,
        stars: matched?.stars ?? cc.stars ?? 4,
        roomCount: matched?.roomCount ?? Math.max(25, Math.round(hotel.roomCount * 1.1)),
        distanceMeters: matched?.distanceMeters ?? 450 + idx * 90,
        address: matched?.address || hotel.city,
        lat: matched?.lat ?? fallbackCoords.lat,
        lng: matched?.lng ?? fallbackCoords.lng,
        isFullyComparable: cc.status === 'disponible' ? (matched?.isFullyComparable ?? true) : false,
        baselineRate,
        roomType: `${cc.roomType} · ${cc.ratePlan}`,
        scrapedSource: `${cc.sourceProvider} (${cc.fileName})`,
        currentRate: finalRate,
        isSoldOut: isUnavailable,
        rateTrend,
        deltaPercent,
        lastObservedAt: obsLabel,
      };
    });
  } else if (lhDay && lhDay.competitors.length > 0) {
    competitors = lhDay.competitors.slice(0, 10).map((lc, idx) => {
      const lcNorm = lc.name.toLowerCase();
      const matched = sourcePool.find((sp) => {
        const spNorm = sp.name.toLowerCase();
        return spNorm === lcNorm || spNorm.includes(lcNorm) || lcNorm.includes(spNorm);
      });
      const fallbackCoords = computeFallbackGeoOffset(hotel.lat, hotel.lng, 0.45, idx);
      const isUnavailable = lc.status !== 'disponible' || lc.rate === null || lc.rate <= 0;
      if (isUnavailable) soldOutCount++;

      const baselineRate = matched?.baselineRate || hotel.baseADR || 250;
      const finalRate = !isUnavailable ? Math.round(lc.rate as number) : 0;
      const evoMetric1d = lc.evolutions?.['1d'];
      const evoMetric7d = lc.evolutions?.['7d'];
      const preferredDeltaEur =
        lc.evolution1d !== null && lc.evolution1d !== undefined
          ? lc.evolution1d
          : lc.evolution7d ?? null;
      const prevRateFromEvo =
        !isUnavailable && preferredDeltaEur !== null && finalRate - preferredDeltaEur > 0
          ? finalRate - preferredDeltaEur
          : null;
      const deltaPercent =
        evoMetric1d?.deltaPct ??
        evoMetric7d?.deltaPct ??
        (prevRateFromEvo !== null && preferredDeltaEur !== null
          ? Math.round((preferredDeltaEur / prevRateFromEvo) * 1000) / 10
          : 0);
      const rateTrend: 'up' | 'stable' | 'down' =
        preferredDeltaEur !== null
          ? preferredDeltaEur > 0
            ? 'up'
            : preferredDeltaEur < 0
            ? 'down'
            : 'stable'
          : 'stable';

      return {
        id: matched?.id || lc.id || `lh-comp-${idx}`,
        name: lc.name,
        stars: matched?.stars ?? lc.stars ?? 4,
        roomCount: matched?.roomCount ?? Math.max(25, Math.round(hotel.roomCount * 1.1)),
        distanceMeters: matched?.distanceMeters ?? 450 + idx * 90,
        address: matched?.address || hotel.city,
        lat: matched?.lat ?? fallbackCoords.lat,
        lng: matched?.lng ?? fallbackCoords.lng,
        isFullyComparable: lc.status === 'disponible' ? (matched?.isFullyComparable ?? true) : false,
        baselineRate,
        roomType: lc.roomType || matched?.roomType || 'Chambre Classique',
        scrapedSource: 'Import Lighthouse',
        currentRate: finalRate,
        isSoldOut: isUnavailable,
        rateTrend,
        deltaPercent,
        lastObservedAt: 'Import Lighthouse',
      };
    });
  } else {
    competitors = sourcePool.slice(0, 10).map((comp, idx) => {
      const itemSeed = Math.abs(dateHash + idx * 7919) % 1000 / 1000;
      const isSoldOut = itemSeed < soldOutThreshold;
      if (isSoldOut) soldOutCount++;

      const variationMultiplier = 0.96 + (Math.abs(dateHash * (idx + 1)) % 15) / 100;
      const finalRate = isSoldOut
        ? Math.round(comp.baselineRate * compressionRatio * 1.25)
        : Math.round(comp.baselineRate * compressionRatio * variationMultiplier);

      const deltaPercent = Math.round(((finalRate - comp.baselineRate) / comp.baselineRate) * 100);
      const rateTrend: 'up' | 'stable' | 'down' = deltaPercent > 5 ? 'up' : deltaPercent < -5 ? 'down' : 'stable';

      return {
        ...comp,
        currentRate: finalRate,
        isSoldOut,
        rateTrend,
        deltaPercent,
        lastObservedAt: 'Synchronisé',
      };
    });
  }

  const availableCompetitors = competitors.filter((c) => !c.isSoldOut && c.currentRate > 0);
  const compsetSum = availableCompetitors.reduce((sum, c) => sum + c.currentRate, 0);
  const compsetAverage =
    availableCompetitors.length > 0
      ? Math.round(compsetSum / availableCompetitors.length)
      : centralDay?.hasRealData
      ? 0
      : Math.round(myCurrentRate * 1.1);

  const sortedAvailableRates = availableCompetitors.map((c) => c.currentRate).sort((a, b) => a - b);
  const midIdx = Math.floor(sortedAvailableRates.length / 2);
  const compsetMedian =
    sortedAvailableRates.length === 0
      ? compsetAverage
      : sortedAvailableRates.length % 2 === 1
      ? sortedAvailableRates[midIdx]
      : Math.round((sortedAvailableRates[midIdx - 1] + sortedAvailableRates[midIdx]) / 2);

  const ratesSorted = [...availableCompetitors.map((c) => c.currentRate), myCurrentRate].sort((a, b) => b - a);
  const marketPosition = ratesSorted.indexOf(myCurrentRate) + 1;

  const realDemandPct = lhDay?.demandIndexFromFile ?? centralDay?.demandIndex ?? null;
  let demandLevel: StandardDemandLevel = 'normal';
  if (realDemandPct !== null && realDemandPct !== undefined) {
    if (realDemandPct >= 85) demandLevel = 'exceptionnel';
    else if (realDemandPct >= 65) demandLevel = 'eleve';
    else if (realDemandPct >= 40) demandLevel = 'normal';
    else demandLevel = 'faible';
  } else if (compressionRatio >= 1.3 || soldOutCount >= 2) {
    demandLevel = compressionRatio >= 1.4 ? 'exceptionnel' : 'eleve';
  } else if (compressionRatio <= 1.05 && activeEventsCount === 0) {
    demandLevel = 'faible';
  }

  let compressionAlert: MarketCompressionAlert | undefined;
  if (soldOutCount >= 2 || compressionRatio >= 1.25) {
    compressionAlert = {
      id: `comp-alert-${hotelId}-${dateStr}`,
      dateStr,
      compressionIndex: Math.min(10, Math.round(compressionRatio * 7)),
      demandLevel,
      primaryDrivers:
        totalPax > 50000
          ? ['Forte affluence événementielle', 'Resserrement de la disponibilité compset']
          : ['Tension sur le compset direct'],
      totalEstimatedPax: totalPax,
      soldOutRatioPercent: Math.round((soldOutCount / Math.max(1, competitors.length)) * 100),
      compsetAverageRate: compsetAverage,
      rateSpreadVsBaselinePercent: Math.round((compressionRatio - 1) * 100),
      isMultiEventOverlap: activeEventsCount > 1,
      recommendedAction:
        soldOutCount >= 2
          ? 'Fermer les canaux OTA remisés & appliquer Minimum Stay 2 ou 3 nuits'
          : 'Rehausser le BAR de +15% à +25%',
      suggestedMinStay: compressionRatio >= 1.3 ? 3 : 2,
      ctaRecommended: soldOutCount >= 3,
    };
  }

  return {
    hotelId: hotel.id,
    hotelName: hotel.name,
    dateStr,
    myRate: myCurrentRate,
    compsetAverage,
    compsetMedian,
    rateSpreadVsCompset: myCurrentRate - compsetAverage,
    rateSpreadPercent: Math.round(((myCurrentRate - compsetAverage) / Math.max(1, compsetAverage)) * 100),
    soldOutCount,
    totalCompetitors: competitors.length,
    marketPosition,
    demandLevel,
    competitors,
    compressionAlert,
  };
}
