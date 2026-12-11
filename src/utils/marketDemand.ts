import { EventItem, Hotel } from '../types';

export type MarketDemandLevel = 'forte' | 'moyenne' | 'faible';

export interface DayMarketInfo {
  dateStr: string; // YYYY-MM-DD
  dayNumber: number;
  dayOfWeek: number; // 0 = Mon, 6 = Sun
  month: number; // 0-indexed
  year: number;
  demandLevel: MarketDemandLevel;
  intensity: number; // 0-100%
  /** Remplissage de l'hôtel (prévision baseline sinon carnet) ; 0 si `occupancySource` est null. */
  projectedOccupancy: number;
  occupancySource: 'forecast' | 'otb' | null;
  otbOccupancyPct: number | null;
  /** Faux : ni carnet ni événement validé, la « tension » n'est pas mesurée. */
  dataAvailable: boolean;
  activeEvents: EventItem[];
  eventCount: number;
  maxRMScore: number;
  totalAttendance: number;
  adrAdvice: string;
  minStayAdvice: string;
  yieldStrategy: string;
  hasWatchlist: boolean;
  topEventsTitles: string[];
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
    if (directImpact.distanceKm <= 40 || (directImpact.directDemandShare ?? 0) > 0) {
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

/** Carnet de l'hôtel par nuitée (référentiel KPI serveur) et prévision baseline éventuelle. */
export interface HotelBookPoint { otbOccupancyPct: number | null; forecastOccupancyPct: number | null }
export type HotelBook = Map<string, HotelBookPoint>;

/** Seuils de lecture de la tension (affichés dans l'écran) : ce ne sont pas des seuils de prix. */
export const TENSION_THRESHOLDS = { forte: 80, moyenne: 55 } as const;

/**
 * Tension d'une nuitée = le plus fort de deux signaux mesurés :
 *  - le remplissage de l'hôtel (prévision baseline, elle-même jamais sous le carnet ; à défaut le carnet) ;
 *  - le score RM du plus fort événement validé couvrant la nuitée.
 * Les vacances scolaires sont des repères de calendrier : elles ne comptent pas dans la tension.
 *
 * Version précédente (retirée le 11/12/2026) : intensité inventée (18 points par événement,
 * forfaits de fréquentation, +6 le week-end, 85 forcé du 31/10 au 02/11/2026), « TO prévisionnel »
 * déduit des seuls événements (un hôtel rempli à 85 % voyait « faible demande ») et conseils
 * tarifaires figés (« +25 % à +45 % ADR, 3 nuits minimum »). Le conseil tarifaire vit dans
 * Décisions RM (moteur explicable), pas ici.
 */
export function calculateDateDemand(
  year: number,
  month: number, // 0-indexed
  day: number,
  events: EventItem[],
  selectedHotel?: Hotel,
  book?: HotelBook | null,
): DayMarketInfo {
  const dateStr = formatDateKey(year, month, day);
  const jsDay = new Date(year, month, day).getDay();
  const dayOfWeek = jsDay === 0 ? 6 : jsDay - 1;

  const pool = selectedHotel ? events.filter((e) => isEventGeographicallyRelevant(e, selectedHotel)) : events;
  const activeEvents = pool.filter((e) => e.startDate <= dateStr && e.endDate >= dateStr);
  const scoredEvents = activeEvents.filter((e) => e.category !== 'vacances_scolaires' && (e.scoreBreakdown?.finalRMScore ?? 0) > 0);
  const eventCount = scoredEvents.length;
  const maxRMScore = eventCount ? Math.max(...scoredEvents.map((e) => e.scoreBreakdown.finalRMScore)) : 0;
  const totalAttendance = scoredEvents.reduce((sum, e) => sum + (e.expectedAttendance || 0), 0);
  const hasWatchlist = activeEvents.some((e) => e.isWatchlist || e.isFavorite);

  const point = book?.get(dateStr) ?? null;
  const occupancy = point?.forecastOccupancyPct ?? point?.otbOccupancyPct ?? null;
  const occupancySource: DayMarketInfo['occupancySource'] = point?.forecastOccupancyPct != null ? 'forecast' : point?.otbOccupancyPct != null ? 'otb' : null;
  const intensity = Math.round(Math.max(occupancy ?? 0, maxRMScore));
  const dataAvailable = occupancy !== null || eventCount > 0;
  const demandLevel: MarketDemandLevel = intensity >= TENSION_THRESHOLDS.forte ? 'forte' : intensity >= TENSION_THRESHOLDS.moyenne ? 'moyenne' : 'faible';

  const drivers: string[] = [];
  if (occupancy !== null) drivers.push(`${occupancySource === 'forecast' ? 'Prévision' : 'Carnet'} ${Math.round(occupancy)} %${point?.otbOccupancyPct != null && occupancySource === 'forecast' ? ` (carnet ${Math.round(point.otbOccupancyPct)} %)` : ''}`);
  else drivers.push("Carnet de l'hôtel non disponible pour cette date");
  if (eventCount) drivers.push(`Événement validé le plus fort : score ${maxRMScore}/100`);

  return {
    dateStr,
    dayNumber: day,
    dayOfWeek,
    month,
    year,
    demandLevel,
    intensity,
    projectedOccupancy: occupancy === null ? 0 : Math.round(occupancy),
    occupancySource,
    otbOccupancyPct: point?.otbOccupancyPct ?? null,
    dataAvailable,
    activeEvents,
    eventCount,
    maxRMScore,
    totalAttendance,
    adrAdvice: 'Voir Décisions RM',
    minStayAdvice: '',
    yieldStrategy: `${drivers.join(' · ')}. Le prix recommandé, ses sources et sa contribution chiffrée sont dans Décisions RM.`,
    hasWatchlist,
    topEventsTitles: scoredEvents.slice(0, 3).map((e) => e.title),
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
    /** Moyenne sur les seules nuitées dont le remplissage est connu ; null sinon. */
    avgOccupancy: number | null;
    /** Nuitées sans carnet ni événement validé : tension non mesurée. */
    unknownCount: number;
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
  selectedHotel?: Hotel,
  book?: HotelBook | null,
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
  let unknownCount = 0;
  let sumOccupancy = 0;
  let occupancyDays = 0;
  let peakDate: DayMarketInfo | undefined;

  for (let d = 1; d <= totalDays; d++) {
    const dayInfo = calculateDateDemand(year, month, d, events, selectedHotel, book);
    days.push(dayInfo);

    if (!dayInfo.dataAvailable) unknownCount++;
    else if (dayInfo.demandLevel === 'forte') forteCount++;
    else if (dayInfo.demandLevel === 'moyenne') moyenneCount++;
    else faibleCount++;

    if (dayInfo.occupancySource) { sumOccupancy += dayInfo.projectedOccupancy; occupancyDays++; }

    if (!peakDate || dayInfo.intensity > peakDate.intensity) {
      peakDate = dayInfo;
    }
  }

  const avgOccupancy = occupancyDays > 0 ? Math.round(sumOccupancy / occupancyDays) : null;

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
      unknownCount,
      avgOccupancy,
      peakDate,
    },
  };
}
