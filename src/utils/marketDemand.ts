import { EventItem, Hotel } from '../types';
import { getCentralizedCompetitiveSummaryForDate } from '../services/competitiveRateRepository';
import { getImportedLighthouseRecordMap } from '../services/lighthouseAnalysisEngine';

export type MarketDemandLevel = 'forte' | 'moyenne' | 'faible';

export interface DayMarketInfo {
  dateStr: string; // YYYY-MM-DD
  dayNumber: number;
  dayOfWeek: number; // 0 = Mon, 6 = Sun
  month: number; // 0-indexed
  year: number;
  demandLevel: MarketDemandLevel;
  intensity: number; // 0-100%
  lighthouseDemandPct?: number | null;
  demandSource?: 'lighthouse' | 'events_model';
  projectedOccupancy: number; // e.g. 42 to 98%
  activeEvents: EventItem[];
  eventCount: number;
  maxRMScore: number;
  totalAttendance: number;
  adrAdvice: string;
  minStayAdvice: string;
  yieldStrategy: string;
  hasWatchlist: boolean;
  topEventsTitles: string[];
  compsetMedianEur?: number | null;
  compsetSoldOutCount?: number;
  compsetPressureScore?: number;
  compsetHikesCount1d?: number;
  compsetDropsCount1d?: number;
  hasRealCompsetData?: boolean;
}

/**
 * Format date to YYYY-MM-DD in local time
 */
export function formatDateKey(year: number, month: number, day: number): string {
  const y = String(year);
  const m = String(month + 1).padStart(2, '0');
  const d = String(day).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export interface GeographicFilterOptions {
  strictness?: 'strict' | 'expanded';
}

/**
 * Filtre géographique intelligent :
 * Vérifie si un événement a une pertinence géographique réelle et un impact potentiel
 * tangible sur la demande de l'établissement hôtelier sélectionné.
 *
 * Élimine le bruit hors-bassin (ex: salons à Lyon, Nice ou Cannes pour un hôtel parisien)
 * tout en conservant les pôles majeurs d'attraction de l'agglomération et de sa couronne
 * (ex: Villepinte, Saint-Denis/Stade de France, Nanterre/Défense Arena, Le Bourget, Versailles).
 */
export function isEventGeographicallyRelevant(
  event: EventItem,
  hotel?: Hotel | null,
  options?: GeographicFilterOptions
): boolean {
  // Si aucun hôtel spécifique n'est sélectionné, l'événement est pertinent
  if (!hotel) return true;

  const hotelCityNorm = (hotel.city || '').trim().toLowerCase();
  const eventCityNorm = (event.city || '').trim().toLowerCase();
  const venueNorm = (event.venueName || '').trim().toLowerCase();
  const titleNorm = (event.title || '').trim().toLowerCase();
  const subtitleNorm = (event.subtitle || '').trim().toLowerCase();

  // 1. Si une évaluation d'impact direct existe pour cet hôtel dans l'événement
  const directImpact = event.hotelImpacts?.[hotel.id];
  if (directImpact) {
    if (directImpact.distanceKm <= 40 || directImpact.directDemandShare > 0) {
      return true;
    }
    if (directImpact.distanceKm > 60) {
      return false;
    }
  }

  // 2. Périmètre spécifique pour les hôtels parisiens (Grand Hôtel Opéra, Le Marais, etc.)
  if (hotelCityNorm === 'paris') {
    // Villes distantes à exclure formellement pour un établissement parisien
    const distantCities = [
      'lyon',
      'marseille',
      'nice',
      'cannes',
      'bordeaux',
      'toulouse',
      'lille',
      'nantes',
      'strasbourg',
      'montpellier',
      'rennes',
      'monaco',
    ];

    const isExplicitlyDistant = distantCities.some(
      (c) => eventCityNorm === c || (eventCityNorm.includes(c) && !eventCityNorm.includes('paris'))
    );

    if (isExplicitlyDistant) {
      return false;
    }

    // Mots-clés représentatifs du bassin francilien & Grand Paris générateurs de flux
    const idfKeywords = [
      'paris',
      'île-de-france',
      'ile-de-france',
      'idf',
      'nanterre',
      'saint-denis',
      'villepinte',
      'le bourget',
      'bourget',
      'versailles',
      'la défense',
      'la defense',
      'bercy',
      'accor arena',
      'porte de versailles',
      'grand palais',
      'roland-garros',
      'roland garros',
      'stade de france',
      'chessy',
      'marne-la-vallée',
      'marne la vallee',
      'disneyland',
      'roissy',
      'aeroville',
      'boulogne-billancourt',
      'issy-les-moulineaux',
      'créteil',
      'neuilly',
      'levallois',
      'rungis',
    ];

    const isMatchIDF = idfKeywords.some(
      (kw) =>
        eventCityNorm.includes(kw) ||
        venueNorm.includes(kw) ||
        titleNorm.includes(kw) ||
        subtitleNorm.includes(kw)
    );

    return isMatchIDF;
  }

  // 3. Périmètre spécifique pour les hôtels lyonnais (Bellecour Plaza, etc.)
  if (hotelCityNorm === 'lyon') {
    const distantCities = [
      'paris',
      'nice',
      'cannes',
      'marseille',
      'bordeaux',
      'lille',
      'toulouse',
      'nantes',
      'strasbourg',
      'monaco',
    ];

    const isExplicitlyDistant = distantCities.some(
      (c) => eventCityNorm === c || (eventCityNorm.includes(c) && !eventCityNorm.includes('lyon'))
    );

    if (isExplicitlyDistant) {
      return false;
    }

    const lyonKeywords = [
      'lyon',
      'chassieu',
      'villeurbanne',
      'décines',
      'decines',
      'saint-priest',
      'vénissieux',
      'venissieux',
      'eurexpo',
      'halle tony garnier',
      'groupama stadium',
      'ldlc arena',
      'cité internationale',
      'presqu’île',
      'bellecour',
    ];

    return lyonKeywords.some(
      (kw) =>
        eventCityNorm.includes(kw) ||
        venueNorm.includes(kw) ||
        titleNorm.includes(kw) ||
        subtitleNorm.includes(kw)
    );
  }

  // 4. Périmètre spécifique pour la Côte d'Azur (Nice Promenade Palace, Cannes, etc.)
  if (hotelCityNorm === 'nice' || hotelCityNorm === 'cannes') {
    const distantCities = ['paris', 'lyon', 'bordeaux', 'lille', 'toulouse', 'nantes', 'strasbourg'];
    const isExplicitlyDistant = distantCities.some(
      (c) =>
        eventCityNorm === c ||
        (eventCityNorm.includes(c) && !eventCityNorm.includes('nice') && !eventCityNorm.includes('cannes'))
    );

    if (isExplicitlyDistant) {
      return false;
    }

    const rivieraKeywords = [
      'nice',
      'cannes',
      'monaco',
      'antibes',
      'juan-les-pins',
      'cagnes',
      'palais des festivals',
      'acropolis',
      'allianz riviera',
      'nikaïa',
      'grimaldi forum',
      'croisette',
      'promenade des anglais',
    ];

    return rivieraKeywords.some(
      (kw) =>
        eventCityNorm.includes(kw) ||
        venueNorm.includes(kw) ||
        titleNorm.includes(kw) ||
        subtitleNorm.includes(kw)
    );
  }

  // 5. Règle générale pour toute autre ville : correspondance de la commune ou présence du nom
  return (
    eventCityNorm.includes(hotelCityNorm) ||
    hotelCityNorm.includes(eventCityNorm) ||
    venueNorm.includes(hotelCityNorm)
  );
}

/**
 * Métadonnées descriptives du périmètre de captation géographique pour l'affichage RM
 */
export function getHotelCatchmentDescription(hotel?: Hotel | null): {
  zoneName: string;
  scopeRadius: string;
  keyHubs: string;
} {
  if (!hotel) {
    return {
      zoneName: 'Multi-destinations',
      scopeRadius: 'Tous établissements du groupe',
      keyHubs: 'Paris, Île-de-France, Lyon, Côte d’Azur',
    };
  }

  const city = hotel.city.toLowerCase();
  if (city === 'paris') {
    return {
      zoneName: 'Île-de-France & Grand Paris',
      scopeRadius: 'Bassin métropolitain pertinent (~35 km)',
      keyHubs: 'Paris Expo Porte de Versailles, Paris Nord Villepinte, Stade de France, La Défense Arena, Le Bourget, Grand Palais',
    };
  }
  if (city === 'lyon') {
    return {
      zoneName: 'Métropole de Lyon & Bassin Rhodanien',
      scopeRadius: 'Bassin métropolitain pertinent (~30 km)',
      keyHubs: 'Eurexpo Lyon (Chassieu), Halle Tony Garnier, Groupama Stadium (Décines), Cité Internationale',
    };
  }
  if (city === 'nice' || city === 'cannes') {
    return {
      zoneName: 'Côte d’Azur & Riviera Corridor',
      scopeRadius: 'Bassin azuréen pertinent (~40 km)',
      keyHubs: 'Palais des Festivals Cannes, Nice Acropolis / Allianz Riviera, Grimaldi Forum Monaco, Antibes',
    };
  }

  return {
    zoneName: `Bassin métropolitain de ${hotel.city}`,
    scopeRadius: 'Rayon de captation ~30 km',
    keyHubs: hotel.city,
  };
}

/**
 * Calculate demand for a single date
 */
export function calculateDateDemand(
  year: number,
  month: number, // 0-indexed
  day: number,
  events: EventItem[],
  selectedHotel?: Hotel
): DayMarketInfo {
  const dateStr = formatDateKey(year, month, day);
  const dateObj = new Date(year, month, day);
  // French week: 0 = Mon, 6 = Sun
  const jsDay = dateObj.getDay();
  const dayOfWeek = jsDay === 0 ? 6 : jsDay - 1;

  // Filter pool by geographic relevance to selected hotel (if specified)
  const pool = selectedHotel
    ? events.filter((e) => isEventGeographicallyRelevant(e, selectedHotel))
    : events;

  // Find all active events covering this date
  const activeEvents = pool.filter((e) => {
    return e.startDate <= dateStr && e.endDate >= dateStr;
  });

  const eventCount = activeEvents.length;
  const maxRMScore = activeEvents.length > 0
    ? Math.max(...activeEvents.map((e) => e.scoreBreakdown?.finalRMScore ?? 50))
    : 0;
  const totalAttendance = activeEvents.reduce(
    (sum, e) => sum + (e.expectedAttendance || 0),
    0
  );
  const hasWatchlist = activeEvents.some((e) => e.isWatchlist || e.isFavorite);

  // Compute raw intensity index (0 - 100)
  // Factors:
  // 1. Event count (weight: 18 pts per event)
  // 2. Maximum RM score (weight: 0.45 of max score)
  // 3. Attendance compression (weight: up to 25 pts)
  // 4. Weekend baseline demand for leisure cities like Paris (+6 pts on Fri/Sat)
  let rawIntensity = 0;
  if (eventCount > 0) {
    const eventCountScore = Math.min(eventCount * 16, 40);
    const scoreComponent = maxRMScore * 0.45;
    const attendanceComponent =
      totalAttendance >= 120000 ? 25 :
      totalAttendance >= 60000 ? 18 :
      totalAttendance >= 25000 ? 12 :
      totalAttendance >= 8000 ? 6 : 2;

    rawIntensity = eventCountScore + scoreComponent + attendanceComponent;
  } else {
    // Baseline organic hotel demand without major recorded events
    // Business travel mid-week (Tue-Thu) or leisure weekends (Fri-Sat)
    rawIntensity = (dayOfWeek === 1 || dayOfWeek === 2 || dayOfWeek === 4 || dayOfWeek === 5) ? 22 : 14;
  }

  // Specific calibration for known historical dates (like late October & November 2026)
  if (dateStr === '2026-10-31' || dateStr === '2026-11-01' || dateStr === '2026-11-02') {
    rawIntensity = Math.max(rawIntensity, 85);
  }

  // Intégration des signaux concurrentiels réels du dépôt centralisé et du fichier Lighthouse
  const centralDay = selectedHotel ? getCentralizedCompetitiveSummaryForDate(selectedHotel.id, dateStr) : null;
  const lhDay = selectedHotel ? getImportedLighthouseRecordMap(selectedHotel.id).get(dateStr) : undefined;
  const realLighthouseDemand =
    lhDay?.demandIndexFromFile !== undefined && lhDay?.demandIndexFromFile !== null
      ? lhDay.demandIndexFromFile
      : centralDay?.demandIndex !== undefined && centralDay?.demandIndex !== null
      ? centralDay.demandIndex
      : lhDay?.demandIndex !== undefined && lhDay?.demandIndex !== null
      ? lhDay.demandIndex
      : null;

  const hasExactLighthouseDemand =
    typeof realLighthouseDemand === 'number' && Number.isFinite(realLighthouseDemand);

  // Règle métier stricte : lorsque Lighthouse fournit la demande marché (%),
  // la valeur exacte du fichier source est conservée telle quelle (ex: 18 % -> 18),
  // jamais écrasée par un score de pression compset, un plancher week-end ou un minimum à 12.
  const intensity = hasExactLighthouseDemand
    ? Math.min(100, Math.max(0, Math.round(realLighthouseDemand * 10) / 10))
    : Math.min(100, Math.max(12, Math.round(rawIntensity)));

  // Categorize demand level
  let demandLevel: MarketDemandLevel = 'faible';
  if (hasExactLighthouseDemand) {
    if (intensity >= 70) {
      demandLevel = 'forte';
    } else if (intensity >= 40) {
      demandLevel = 'moyenne';
    } else {
      demandLevel = 'faible';
    }
  } else if (
    intensity >= 68 ||
    maxRMScore >= 82 ||
    (eventCount >= 2 && totalAttendance >= 80000) ||
    (centralDay?.hasRealData && (centralDay.pressureLevel === 'critique' || centralDay.soldOutCount >= 3))
  ) {
    demandLevel = 'forte';
  } else if (
    intensity >= 36 ||
    eventCount >= 1 ||
    maxRMScore >= 55 ||
    (centralDay?.hasRealData && centralDay.pressureScore >= 35)
  ) {
    demandLevel = 'moyenne';
  } else {
    demandLevel = 'faible';
  }

  // Taux d'occupation prévisionnel (%)
  let projectedOccupancy = 45;
  if (demandLevel === 'forte') {
    // 86% to 98%
    projectedOccupancy = Math.min(98, 86 + Math.round((intensity - 68) * 0.38));
  } else if (demandLevel === 'moyenne') {
    // 66% to 85%
    projectedOccupancy = Math.min(85, 66 + Math.round((intensity - 36) * 0.6));
  } else {
    // 35% to 64%
    projectedOccupancy = Math.min(64, 35 + Math.round(intensity * 0.7));
  }

  // Specific hotel base ADR adjustment
  let adrAdvice = '+15% ADR';
  let minStayAdvice = '2 nuits min';
  let yieldStrategy = 'Pilotage dynamique';

  if (demandLevel === 'forte') {
    adrAdvice = '+25% à +45% ADR';
    minStayAdvice = '3 nuits minimum';
    yieldStrategy =
      'Fermeture des tarifs promos et OTA remisées. Règle CTA (Closed to Arrival) active le vendredi. Priorité aux séjours 3 nuits et clients directs.';
  } else if (demandLevel === 'moyenne') {
    adrAdvice = '+10% à +20% ADR';
    minStayAdvice = '2 nuits recommandé';
    yieldStrategy =
      'Surveillance resserée du pickup à J-14. Maintien de la grille BAR standard sans remises agressives. Sécuriser les contingents séminaires/groupes.';
  } else {
    adrAdvice = 'Tarif d’appel / Base BAR';
    minStayAdvice = 'Libre (1 nuit)';
    yieldStrategy =
      'Ouvrir tous les canaux de distribution (OTA, GDS, Corporate). Proposer forfaits petit-déjeuner inclus, packages weekend & annulation flexible à J-1.';
  }

  if (centralDay?.hasRealData && centralDay.medianEur !== null) {
    yieldStrategy = `${yieldStrategy} • Marché centralisé : médiane ${centralDay.medianEur} € (${centralDay.soldOutCount}/${centralDay.totalCompetitorsCount} complet(s), ${centralDay.hikesCount1d} hausse(s) J-1).`;
  }

  const topEventsTitles = activeEvents.slice(0, 3).map((e) => e.title);

  return {
    dateStr,
    dayNumber: day,
    dayOfWeek,
    month,
    year,
    demandLevel,
    intensity,
    lighthouseDemandPct: hasExactLighthouseDemand ? intensity : null,
    demandSource: hasExactLighthouseDemand ? 'lighthouse' : 'events_model',
    projectedOccupancy,
    activeEvents,
    eventCount,
    maxRMScore,
    totalAttendance,
    adrAdvice,
    minStayAdvice,
    yieldStrategy,
    hasWatchlist,
    topEventsTitles,
    compsetMedianEur: centralDay?.hasRealData ? centralDay.medianEur : null,
    compsetSoldOutCount: centralDay?.hasRealData ? centralDay.soldOutCount : undefined,
    compsetPressureScore: centralDay?.hasRealData ? centralDay.pressureScore : undefined,
    compsetHikesCount1d: centralDay?.hasRealData ? centralDay.hikesCount1d : undefined,
    compsetDropsCount1d: centralDay?.hasRealData ? centralDay.dropsCount1d : undefined,
    hasRealCompsetData: Boolean(centralDay?.hasRealData),
  };
}

/**
 * Month grid with leading blanks matching French week (Mon = 0, Sun = 6)
 */
export interface MonthGridData {
  year: number;
  month: number;
  monthName: string;
  totalDays: number;
  leadingEmptyDays: number;
  days: DayMarketInfo[];
  stats: {
    forteCount: number;
    moyenneCount: number;
    faibleCount: number;
    avgOccupancy: number;
    peakDate?: DayMarketInfo;
  };
}

const MONTH_NAMES_FR = [
  'janvier',
  'février',
  'mars',
  'avril',
  'mai',
  'juin',
  'juillet',
  'août',
  'septembre',
  'octobre',
  'novembre',
  'décembre',
];

export function getMonthMarketGrid(
  year: number,
  month: number, // 0-indexed
  events: EventItem[],
  selectedHotel?: Hotel
): MonthGridData {
  const monthName = `${MONTH_NAMES_FR[month]} ${year}`;
  const totalDays = new Date(year, month + 1, 0).getDate();

  // First day of month day-of-week (French: Mon = 0 ... Sun = 6)
  const firstDayObj = new Date(year, month, 1);
  const jsFirstDay = firstDayObj.getDay();
  const leadingEmptyDays = jsFirstDay === 0 ? 6 : jsFirstDay - 1;

  const days: DayMarketInfo[] = [];
  let forteCount = 0;
  let moyenneCount = 0;
  let faibleCount = 0;
  let sumOccupancy = 0;
  let peakDate: DayMarketInfo | undefined;

  for (let d = 1; d <= totalDays; d++) {
    const dayInfo = calculateDateDemand(year, month, d, events, selectedHotel);
    days.push(dayInfo);

    if (dayInfo.demandLevel === 'forte') forteCount++;
    else if (dayInfo.demandLevel === 'moyenne') moyenneCount++;
    else faibleCount++;

    sumOccupancy += dayInfo.projectedOccupancy;

    if (!peakDate || dayInfo.intensity > peakDate.intensity) {
      peakDate = dayInfo;
    }
  }

  const avgOccupancy = totalDays > 0 ? Math.round(sumOccupancy / totalDays) : 0;

  return {
    year,
    month,
    monthName,
    totalDays,
    leadingEmptyDays,
    days,
    stats: {
      forteCount,
      moyenneCount,
      faibleCount,
      avgOccupancy,
      peakDate,
    },
  };
}
