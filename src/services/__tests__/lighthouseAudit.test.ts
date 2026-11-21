import { describe, it, expect, beforeEach } from 'vitest';
import * as XLSX from 'xlsx';
import {
  parseLighthouseExcelFile,
  saveImportedLighthouseDataset,
  clearImportedLighthouseDatasets,
  getImportedLighthouseRecordMap,
  buildLighthouseDatasetFromCentralRepository,
  resolveActiveLighthouseDatasets,
  DEFAULT_DEMAND_THRESHOLDS,
} from '../lighthouseAnalysisEngine';
import {
  clearCentralizedCompetitiveRepository,
  computeRateEvolutionsForSnapshot,
  getAllCentralizedCompetitiveSummaries,
  getCompetitiveIntelligenceInsights,
  ingestCompetitiveSnapshots,
  buildSeriesKey,
  CompetitiveRateSnapshot,
} from '../competitiveRateRepository';
import { calculateDateDemand } from '../../utils/marketDemand';
import { getRateIntelligenceRecords, recalculateHotelRateIntelligence } from '../rateIntelligenceService';
import { formatIsoDateFr, parseIsoDateMidday } from '../../utils/eventFilterUtils';
import type { EventItem, Hotel } from '../../types';

const TEST_HOTEL: Hotel = {
  id: 'hotel-opera',
  name: 'Folkestone Opéra',
  group: 'Flowtym Hospitality Group',
  city: 'Paris',
  country: 'France',
  address: '9 Rue Castellane, 75008 Paris',
  lat: 48.8722,
  lng: 2.3245,
  stars: 4,
  roomCount: 45,
  segment: 'Boutique',
  baseADR: 260,
};

const HOTELS_ORDER = [
  'Folkestone Opéra',
  'Hôtel Madeleine Haussmann',
  "Hôtel De L'Arcade",
  'Hôtel Cordelia Opéra-Madeleine',
  'Queen Mary Opera',
  "Hôtel du Triangle d'Or - Proche Madeleine",
  'Best Western Plus Hotel Sydney Opera',
  'Hôtel Opéra Opal',
  'Hôtel Royal Opéra',
  'Hôtel George Sand Opéra Paris',
  'Hôtel Chavanel',
];

function buildMergedTwoColEvoSheet(
  headersMetaText: string,
  evoModeLabel: string,
  rowsData: Array<{
    dayLabel: string;
    dateLabel: string;
    demandVal: string | number;
    demandNumericFmt?: boolean;
    demandDelta: string | number;
    hotels: Array<[string | number, string | number]>;
  }>
): XLSX.WorkSheet {
  const aoa: Array<Array<string | number | null>> = [];
  const merges: XLSX.Range[] = [];

  // Ligne 0: Titre + méta Mis à jour
  aoa.push([
    'Tarif le plus bas - Folkestone Opéra | LOS 1, Booking.com, EUR - Primary compset',
    '',
    'Mis à jour',
    headersMetaText,
    '',
    'Clients',
    2,
    '',
    'Changements de tarif',
    evoModeLabel,
  ]);
  // Ligne 1: vide
  aoa.push([]);

  // Ligne 2: En-têtes 2 colonnes par indicateur à partir de Demande du marché
  const headerRow: Array<string> = ['Jour', 'Date', 'Demande du marché', ''];
  merges.push({ s: { r: 2, c: 2 }, e: { r: 2, c: 3 } });

  let colIdx = 4;
  for (const hName of HOTELS_ORDER) {
    headerRow.push(hName, '');
    merges.push({ s: { r: 2, c: colIdx }, e: { r: 2, c: colIdx + 1 } });
    colIdx += 2;
  }
  aoa.push(headerRow);

  // Lignes de données
  for (const r of rowsData) {
    const row: Array<string | number | null> = [r.dayLabel, r.dateLabel, r.demandVal, r.demandDelta];
    for (const [curr, delta] of r.hotels) {
      row.push(curr, delta);
    }
    aoa.push(row);
  }

  const ws = XLSX.utils.aoa_to_sheet(aoa);
  ws['!merges'] = merges;

  // Format pourcentage numérique Excel sur certaines lignes si demandé
  rowsData.forEach((r, idx) => {
    if (r.demandNumericFmt && typeof r.demandVal === 'number') {
      const cellRef = XLSX.utils.encode_cell({ r: 3 + idx, c: 2 });
      ws[cellRef] = { t: 'n', v: r.demandVal, z: '0%' };
    }
  });

  return ws;
}

function createGroundTruthLighthouseWorkbook(options?: {
  includeTarifsSheet?: boolean;
  numericDemandPercent?: boolean;
}): ArrayBuffer {
  const wb = XLSX.utils.book_new();
  const includeTarifs = options?.includeTarifsSheet ?? true;
  const numericFmt = options?.numericDemandPercent ?? false;

  // Onglet Aperçu
  const apercu = XLSX.utils.aoa_to_sheet([
    ['Tarif le plus bas - Folkestone Opéra'],
    ['LOS 1, Booking.com, EUR - Primary compset'],
    ['Mis à jour', '20/11 12:50'],
    ['Clients', 2],
  ]);
  XLSX.utils.book_append_sheet(wb, apercu, 'Aperçu');

  // Onglet Tarifs (1 colonne par métrique)
  if (includeTarifs) {
    const tarifsRows: Array<Array<string | number>> = [
      ['Mis à jour', '20/11 12:50', 'LOS 1, Booking.com, EUR'],
      [],
      ['Jour', 'Date', 'Demande du marché', ...HOTELS_ORDER],
      [
        'Ven',
        '20/11/2026',
        numericFmt ? 0.18 : '18%',
        197,
        '1 pax seulement',
        176,
        191,
        183,
        140,
        180,
        127,
        'Épuisé',
        225,
        478,
      ],
      [
        'Sam',
        '21/11/2026',
        numericFmt ? 0.27 : '27%',
        197,
        281,
        176,
        '1 pax seulement',
        'Épuisé',
        '1 pax seulement',
        'Épuisé',
        184,
        'Épuisé',
        203,
        239,
      ],
      [
        'Sam',
        '28/11/2026',
        '39%',
        297,
        275,
        198,
        'LOS2',
        251,
        298,
        207,
        265,
        260,
        356,
        297,
      ],
    ];
    const wsTarifs = XLSX.utils.aoa_to_sheet(tarifsRows);
    if (numericFmt) {
      wsTarifs[XLSX.utils.encode_cell({ r: 3, c: 2 })] = { t: 'n', v: 0.18, z: '0%' };
      wsTarifs[XLSX.utils.encode_cell({ r: 4, c: 2 })] = { t: 'n', v: 0.27, z: '0%' };
    }
    XLSX.utils.book_append_sheet(wb, wsTarifs, 'Tarifs');
  }

  // Onglet vs. Hier (données exactes des captures Lighthouse)
  const wsHier = buildMergedTwoColEvoSheet('20/11 12:50', 'vs. hier', [
    {
      dayLabel: 'Ven',
      dateLabel: '20/11/2026',
      demandVal: numericFmt ? 0.18 : '18%',
      demandNumericFmt: numericFmt,
      demandDelta: '-7%',
      hotels: [
        [197, ''],
        ['1 pax seulement', '[799]'],
        [176, ''],
        [191, -29],
        [183, ''],
        [140, -16],
        [180, ''],
        [127, -57],
        ['Épuisé', ''],
        [225, 22],
        [478, -32],
      ],
    },
    {
      dayLabel: 'Sam',
      dateLabel: '21/11/2026',
      demandVal: numericFmt ? 0.27 : '27%',
      demandNumericFmt: numericFmt,
      demandDelta: '-10%',
      hotels: [
        [197, ''],
        [281, -280],
        [176, ''],
        ['1 pax seulement', '[229]'],
        ['Épuisé', ''],
        ['1 pax seulement', ''],
        ['Épuisé', '[180]'],
        [184, -6],
        ['Épuisé', ''],
        [203, ''],
        [239, -271],
      ],
    },
    {
      dayLabel: 'Sam',
      dateLabel: '28/11/2026',
      demandVal: '39%',
      demandDelta: '-9%',
      hotels: [
        [297, ''],
        [275, -368],
        [198, ''],
        ['LOS2', ''],
        [251, ''],
        [298, -34],
        [207, ''],
        [265, -63],
        [260, -23],
        [356, '[Épuisé]'],
        [297, -346],
      ],
    },
  ]);
  XLSX.utils.book_append_sheet(wb, wsHier, 'vs. Hier');

  // Onglet vs. 3 jours (données exactes des captures Lighthouse)
  const ws3j = buildMergedTwoColEvoSheet('20/11 12:50', 'vs. 3 jours', [
    {
      dayLabel: 'Ven',
      dateLabel: '20/11/2026',
      demandVal: numericFmt ? 0.18 : '18%',
      demandNumericFmt: numericFmt,
      demandDelta: '-12%',
      hotels: [
        [197, ''],
        ['1 pax seulement', '[450]'],
        [176, -46],
        [191, -38],
        [183, 13],
        [140, -57],
        [180, ''],
        [127, -52],
        ['Épuisé', '[283]'],
        [225, -8],
        [478, 153],
      ],
    },
    {
      dayLabel: 'Sam',
      dateLabel: '21/11/2026',
      demandVal: numericFmt ? 0.27 : '27%',
      demandNumericFmt: numericFmt,
      demandDelta: '-12%',
      hotels: [
        [197, ''],
        [281, -244],
        [176, ''],
        ['1 pax seulement', '[229]'],
        ['Épuisé', '[180]'],
        ['1 pax seulement', ''],
        ['Épuisé', ''],
        [184, -39],
        ['Épuisé', '[283]'],
        [203, -24],
        [239, -246],
      ],
    },
  ]);
  XLSX.utils.book_append_sheet(wb, ws3j, 'vs. 3 jours');

  // Onglet vs. 7 jours (données exactes des captures Lighthouse)
  const ws7j = buildMergedTwoColEvoSheet('20/11 12:50', 'vs. 7 jours', [
    {
      dayLabel: 'Ven',
      dateLabel: '20/11/2026',
      demandVal: numericFmt ? 0.18 : '18%',
      demandNumericFmt: numericFmt,
      demandDelta: '-16%',
      hotels: [
        [197, ''],
        ['1 pax seulement', '[270]'],
        [176, -46],
        [191, -89],
        [183, -12],
        [140, -57],
        [180, -18],
        [127, -98],
        ['Épuisé', '[260]'],
        [225, '[Épuisé]'],
        [478, 145],
      ],
    },
    {
      dayLabel: 'Sam',
      dateLabel: '21/11/2026',
      demandVal: numericFmt ? 0.27 : '27%',
      demandNumericFmt: numericFmt,
      demandDelta: '-12%',
      hotels: [
        [197, ''],
        [281, -229],
        [176, ''],
        ['1 pax seulement', '[229]'],
        ['Épuisé', '[195]'],
        ['1 pax seulement', ''],
        ['Épuisé', '[198]'],
        [184, -41],
        ['Épuisé', '[260]'],
        [203, '[Épuisé]'],
        [239, -206],
      ],
    },
  ]);
  XLSX.utils.book_append_sheet(wb, ws7j, 'vs. 7 jours');

  const out = XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;
  return out;
}

describe('Audit approfondi Lighthouse — Demande marché & Évolutions tarifaires concurrentielles', () => {
  beforeEach(() => {
    clearImportedLighthouseDatasets(TEST_HOTEL.id);
    clearCentralizedCompetitiveRepository(TEST_HOTEL.id);
    recalculateHotelRateIntelligence(TEST_HOTEL);
  });

  it('préserve strictement 18% le 20/11/2026 et 27% le 21/11/2026 dans tous les modules (string % et cellules numériques Excel)', () => {
    for (const numericPercent of [false, true]) {
      clearImportedLighthouseDatasets(TEST_HOTEL.id);
      clearCentralizedCompetitiveRepository(TEST_HOTEL.id);

      const buffer = createGroundTruthLighthouseWorkbook({
        includeTarifsSheet: true,
        numericDemandPercent: numericPercent,
      });
      const dataset = parseLighthouseExcelFile(buffer, 'Lighthouse_2026-11-20.xlsx', TEST_HOTEL);
      saveImportedLighthouseDataset(TEST_HOTEL.id, dataset);

      const nov20 = dataset.records.find((r) => r.dateStr === '2026-11-20');
      const nov21 = dataset.records.find((r) => r.dateStr === '2026-11-21');
      expect(nov20).toBeDefined();
      expect(nov21).toBeDefined();
      expect(nov20!.demandIndex).toBe(18);
      expect(nov20!.demandIndexFromFile).toBe(18);
      expect(nov20!.demandEvolution1d).toBe(-7);
      expect(nov20!.demandEvolution3d).toBe(-12);
      expect(nov20!.demandEvolution7d).toBe(-16);
      expect(nov21!.demandIndex).toBe(27);
      expect(nov21!.demandIndexFromFile).toBe(27);

      // Vérifie que la map Lighthouse conservée donne exactement 18%
      const lhMap = getImportedLighthouseRecordMap(TEST_HOTEL.id);
      expect(lhMap.get('2026-11-20')?.demandIndex).toBe(18);

      // Vérifie que le référentiel centralisé conserve exactement 18%
      const summaries = getAllCentralizedCompetitiveSummaries(TEST_HOTEL.id);
      const summaryNov20 = summaries.find((s) => s.dateStr === '2026-11-20');
      expect(summaryNov20?.demandIndex).toBe(18);

      // Vérifie que calculateDateDemand (Calendrier Marché) NE réécrit PAS 18% en 27%
      // même en présence d'un salon fictif à fort score RM le 20/11/2026
      const fakeHeavyEvents: EventItem[] = [
        {
          id: 'ev-heavy',
          title: 'Grand Salon Paris Expo',
          category: 'salons_foires',
          venueId: 'paris-expo',
          venueName: 'Porte de Versailles',
          city: 'Paris',
          country: 'France',
          startDate: '2026-11-20',
          endDate: '2026-11-21',
          expectedAttendance: 55000,
          internationalRatioPercent: 35,
          status: 'confirmed',
          impactLevel: 'critique',
          scoreBreakdown: {
            attendanceScore: 22,
            internationalScore: 16,
            saturationScore: 18,
            proximityScore: 16,
            compressionScore: 13,
            finalRMScore: 85,
            confidenceScore: 95,
          },
          sources: ['test'],
          evidences: [],
          hotelImpacts: {},
          isRecurring: true,
          createdAt: '2026-11-01',
          lastVerifiedAt: '2026-11-20',
        },
      ];
      const marketInfoNov20 = calculateDateDemand(2026, 10, 20, fakeHeavyEvents, TEST_HOTEL);
      expect(marketInfoNov20.dateStr).toBe('2026-11-20');
      expect(marketInfoNov20.intensity).toBe(18);
      expect(marketInfoNov20.lighthouseDemandPct).toBe(18);
      expect(marketInfoNov20.demandSource).toBe('lighthouse');

      // Vérifie que Pricing Intelligent affiche strictement 18% (et 27% le 21/11)
      const rmRecords = getRateIntelligenceRecords(TEST_HOTEL, fakeHeavyEvents);
      const rmNov20 = rmRecords.find((r) => r.dateStr === '2026-11-20');
      const rmNov21 = rmRecords.find((r) => r.dateStr === '2026-11-21');
      expect(rmNov20?.rmScore).toBe(18);
      expect(rmNov20?.hasRealDemand).toBe(true);
      expect(rmNov20?.demandLevel).toBe('faible');
      expect(rmNov21?.rmScore).toBe(27);
    }
  });

  it('extrait 18% de demande et les évolutions exactes même si le classeur ne contient pas l’onglet Tarifs (fallback vs. Hier col 1)', () => {
    const buffer = createGroundTruthLighthouseWorkbook({
      includeTarifsSheet: false,
      numericDemandPercent: true,
    });
    const dataset = parseLighthouseExcelFile(buffer, 'Lighthouse_HierOnly.xlsx', TEST_HOTEL);
    saveImportedLighthouseDataset(TEST_HOTEL.id, dataset);

    const nov20 = dataset.records.find((r) => r.dateStr === '2026-11-20');
    expect(nov20?.demandIndex).toBe(18);
    expect(nov20?.demandIndexFromFile).toBe(18);
    expect(nov20?.folkestone.rate).toBe(197);

    const cordelia = nov20?.competitors.find((c) => c.name === 'Hôtel Cordelia Opéra-Madeleine');
    expect(cordelia?.rate).toBe(191);
    expect(cordelia?.evolution1d).toBe(-29);
    expect(cordelia?.evolution3d).toBe(-38);
    expect(cordelia?.evolution7d).toBe(-89);
  });

  it('calcule exactement J-1, J-3, J-7 (précédent, actuel, écart €, écart %, sens, statuts [799]/[Épuisé]) pour tous les hôtels le 20/11/2026', () => {
    const buffer = createGroundTruthLighthouseWorkbook({ includeTarifsSheet: true });
    const dataset = parseLighthouseExcelFile(buffer, 'Lighthouse_Real_20Nov.xlsx', TEST_HOTEL);
    saveImportedLighthouseDataset(TEST_HOTEL.id, dataset);

    expect(dataset.metadata.observedAtIso?.startsWith('2026-11-20T12:50')).toBe(true);

    const summaryNov20 = getAllCentralizedCompetitiveSummaries(TEST_HOTEL.id).find(
      (s) => s.dateStr === '2026-11-20'
    );
    expect(summaryNov20).toBeDefined();
    expect(summaryNov20!.referenceHotelRateEur).toBe(197);

    const byName = new Map(summaryNov20!.competitors.map((c) => [c.competitorName, c]));

    // Hôtel Cordelia Opéra-Madeleine : 191 (-29 Hier -> 220, -38 3j -> 229, -89 7j -> 280)
    const cordelia = byName.get('Hôtel Cordelia Opéra-Madeleine')!;
    expect(cordelia.rateEur).toBe(191);
    expect(cordelia.evolutions['1d'].previousRateEur).toBe(220);
    expect(cordelia.evolutions['1d'].deltaEur).toBe(-29);
    expect(cordelia.evolutions['1d'].deltaPct).toBe(-13.2);
    expect(cordelia.evolutions['1d'].direction).toBe('baisse');
    expect(cordelia.evolutions['3d'].previousRateEur).toBe(229);
    expect(cordelia.evolutions['3d'].deltaEur).toBe(-38);
    expect(cordelia.evolutions['7d'].previousRateEur).toBe(280);
    expect(cordelia.evolutions['7d'].deltaEur).toBe(-89);

    // Hôtel Chavanel : 478 (-32 Hier -> 510, +153 3j -> 325, +145 7j -> 333)
    const chavanel = byName.get('Hôtel Chavanel')!;
    expect(chavanel.rateEur).toBe(478);
    expect(chavanel.evolutions['1d'].previousRateEur).toBe(510);
    expect(chavanel.evolutions['1d'].deltaEur).toBe(-32);
    expect(chavanel.evolutions['1d'].direction).toBe('baisse');
    expect(chavanel.evolutions['3d'].previousRateEur).toBe(325);
    expect(chavanel.evolutions['3d'].deltaEur).toBe(153);
    expect(chavanel.evolutions['3d'].deltaPct).toBe(47.1);
    expect(chavanel.evolutions['3d'].direction).toBe('hausse');
    expect(chavanel.evolutions['7d'].previousRateEur).toBe(333);
    expect(chavanel.evolutions['7d'].deltaEur).toBe(145);

    // Hôtel De L'Arcade : 176 (0 Hier -> 176, -46 3j -> 222, -46 7j -> 222)
    const arcade = byName.get("Hôtel De L'Arcade")!;
    expect(arcade.rateEur).toBe(176);
    expect(arcade.evolutions['1d'].previousRateEur).toBe(176);
    expect(arcade.evolutions['1d'].deltaEur).toBe(0);
    expect(arcade.evolutions['1d'].deltaPct).toBe(0);
    expect(arcade.evolutions['1d'].direction).toBe('stabilite');
    expect(arcade.evolutions['3d'].previousRateEur).toBe(222);
    expect(arcade.evolutions['3d'].deltaEur).toBe(-46);
    expect(arcade.evolutions['7d'].previousRateEur).toBe(222);
    expect(arcade.evolutions['7d'].deltaEur).toBe(-46);

    // Queen Mary Opera : 183 (0 Hier -> 183, +13 3j -> 170, -12 7j -> 195)
    const queenMary = byName.get('Queen Mary Opera')!;
    expect(queenMary.rateEur).toBe(183);
    expect(queenMary.evolutions['1d'].deltaEur).toBe(0);
    expect(queenMary.evolutions['1d'].direction).toBe('stabilite');
    expect(queenMary.evolutions['3d'].previousRateEur).toBe(170);
    expect(queenMary.evolutions['3d'].deltaEur).toBe(13);
    expect(queenMary.evolutions['3d'].direction).toBe('hausse');
    expect(queenMary.evolutions['7d'].previousRateEur).toBe(195);
    expect(queenMary.evolutions['7d'].deltaEur).toBe(-12);

    // Hôtel Opéra Opal : 127 (-57 Hier -> 184, -52 3j -> 179, -98 7j -> 225)
    const opal = byName.get('Hôtel Opéra Opal')!;
    expect(opal.rateEur).toBe(127);
    expect(opal.evolutions['1d'].previousRateEur).toBe(184);
    expect(opal.evolutions['1d'].deltaEur).toBe(-57);
    expect(opal.evolutions['3d'].previousRateEur).toBe(179);
    expect(opal.evolutions['7d'].previousRateEur).toBe(225);

    // Hôtel du Triangle d'Or : 140 (-16 Hier -> 156, -57 3j -> 197, -57 7j -> 197)
    const triangle = byName.get("Hôtel du Triangle d'Or - Proche Madeleine")!;
    expect(triangle.rateEur).toBe(140);
    expect(triangle.evolutions['1d'].previousRateEur).toBe(156);
    expect(triangle.evolutions['3d'].previousRateEur).toBe(197);
    expect(triangle.evolutions['7d'].previousRateEur).toBe(197);

    // Best Western Plus Hotel Sydney Opera : 180 (0 Hier, 0 3j, -18 7j -> 198)
    const sydney = byName.get('Best Western Plus Hotel Sydney Opera')!;
    expect(sydney.rateEur).toBe(180);
    expect(sydney.evolutions['1d'].deltaEur).toBe(0);
    expect(sydney.evolutions['3d'].deltaEur).toBe(0);
    expect(sydney.evolutions['7d'].previousRateEur).toBe(198);
    expect(sydney.evolutions['7d'].deltaEur).toBe(-18);

    // Hôtel Madeleine Haussmann : "1 pax seulement" (jamais 1 €!), [799] Hier, [450] 3j, [270] 7j
    const madeleine = byName.get('Hôtel Madeleine Haussmann')!;
    expect(madeleine.rateEur).toBeNull();
    expect(madeleine.status).toBe('1pax');
    expect(madeleine.evolutions['1d'].previousRateEur).toBe(799);
    expect(madeleine.evolutions['1d'].direction).toBe('indisponible');
    expect(madeleine.evolutions['3d'].previousRateEur).toBe(450);
    expect(madeleine.evolutions['7d'].previousRateEur).toBe(270);

    // Hôtel Royal Opéra : "Épuisé", Hier N/D, 3j [283], 7j [260]
    const royal = byName.get('Hôtel Royal Opéra')!;
    expect(royal.rateEur).toBeNull();
    expect(royal.status).toBe('epuise');
    expect(royal.evolutions['1d'].comparisonSource).toBe('aucun');
    expect(royal.evolutions['3d'].previousRateEur).toBe(283);
    expect(royal.evolutions['7d'].previousRateEur).toBe(260);

    // Hôtel George Sand Opéra Paris : 225 (+22 Hier -> 203, -8 3j -> 233, 7j [Épuisé])
    const georgeSand = byName.get('Hôtel George Sand Opéra Paris')!;
    expect(georgeSand.rateEur).toBe(225);
    expect(georgeSand.evolutions['1d'].previousRateEur).toBe(203);
    expect(georgeSand.evolutions['1d'].deltaEur).toBe(22);
    expect(georgeSand.evolutions['3d'].previousRateEur).toBe(233);
    expect(georgeSand.evolutions['3d'].deltaEur).toBe(-8);
    expect(georgeSand.evolutions['7d'].previousRateEur).toBeNull();
    expect(georgeSand.evolutions['7d'].previousWasUnavailable).toBe(true);
    expect(georgeSand.evolutions['7d'].previousStatusLabel).toBe('Épuisé');
    expect(georgeSand.evolutions['7d'].deltaEur).toBeNull();
    expect(georgeSand.evolutions['7d'].direction).toBe('indisponible');

    // Vérifie que "LOS2" le 28/11/2026 n'est jamais parsé comme un tarif de 2 €
    const nov28 = dataset.records.find((r) => r.dateStr === '2026-11-28');
    const cordelia28 = nov28?.competitors.find((c) => c.name === 'Hôtel Cordelia Opéra-Madeleine');
    expect(cordelia28?.rate).toBeNull();
    expect(cordelia28?.status).toBe('los2');
  });

  it('gère l’historisation multi-relevés J-1/J-3/J-7, isole les roomTypes/ratePlans et ne saute jamais un statut Épuisé intermédiaire', () => {
    const hotelId = 'hotel-test-history';
    clearCentralizedCompetitiveRepository(hotelId);

    const common = {
      hotelId,
      isReferenceHotel: false,
      stayDate: '2026-12-15',
      roomType: 'Classique',
      ratePlan: 'BAR',
      bookingConditions: 'Flexible',
      cancellationPolicy: 'Gratuite J-1',
      breakfastIncluded: false,
      losNights: 1,
      occupancyGuests: 2,
      pos: 'Booking.com',
      currency: 'EUR',
      demandIndex: 45,
      sourceProvider: 'Lighthouse',
      fileName: 'hist.xlsx',
      parserVersion: 2,
    };

    const snaps: Array<Omit<CompetitiveRateSnapshot, 'seriesKey'>> = [
      // T-7 (2026-11-13 12:00Z)
      {
        ...common,
        id: 's-t7-a',
        batchId: 'b-t7',
        observedAt: '2026-11-13T12:00:00Z',
        competitorName: 'Hôtel Test A',
        rateEur: 200,
        status: 'disponible',
        statusLabel: '200 €',
        isSoldOut: false,
      },
      // T-3 (2026-11-17 12:00Z)
      {
        ...common,
        id: 's-t3-a',
        batchId: 'b-t3',
        observedAt: '2026-11-17T12:00:00Z',
        competitorName: 'Hôtel Test A',
        rateEur: 210,
        status: 'disponible',
        statusLabel: '210 €',
        isSoldOut: false,
      },
      // T-2 (2026-11-18 12:00Z) — dispo pour Hôtel Test B (avant Épuisé à T-1)
      {
        ...common,
        id: 's-t2-b',
        batchId: 'b-t2',
        observedAt: '2026-11-18T12:00:00Z',
        competitorName: 'Hôtel Test B',
        rateEur: 210,
        status: 'disponible',
        statusLabel: '210 €',
        isSoldOut: false,
      },
      // T-1 (2026-11-19 12:00Z) — A à 220€, B Épuisé
      {
        ...common,
        id: 's-t1-a',
        batchId: 'b-t1',
        observedAt: '2026-11-19T12:00:00Z',
        competitorName: 'Hôtel Test A',
        rateEur: 220,
        status: 'disponible',
        statusLabel: '220 €',
        isSoldOut: false,
      },
      {
        ...common,
        id: 's-t1-b',
        batchId: 'b-t1',
        observedAt: '2026-11-19T12:00:00Z',
        competitorName: 'Hôtel Test B',
        rateEur: null,
        status: 'epuise',
        statusLabel: 'Épuisé',
        isSoldOut: true,
      },
      // Autre chambre Supérieure NRF pour Hôtel Test A (doit rester isolée !)
      {
        ...common,
        roomType: 'Supérieure',
        ratePlan: 'NRF',
        id: 's-t1-a-sup',
        batchId: 'b-t1',
        observedAt: '2026-11-19T12:00:00Z',
        competitorName: 'Hôtel Test A',
        rateEur: 350,
        status: 'disponible',
        statusLabel: '350 €',
        isSoldOut: false,
      },
      // T0 (2026-11-20 12:00Z) — A à 250€, B de nouveau dispo à 225€
      {
        ...common,
        id: 's-t0-a',
        batchId: 'b-t0',
        observedAt: '2026-11-20T12:00:00Z',
        competitorName: 'Hôtel Test A',
        rateEur: 250,
        status: 'disponible',
        statusLabel: '250 €',
        isSoldOut: false,
      },
      {
        ...common,
        id: 's-t0-b',
        batchId: 'b-t0',
        observedAt: '2026-11-20T12:00:00Z',
        competitorName: 'Hôtel Test B',
        rateEur: 225,
        status: 'disponible',
        statusLabel: '225 €',
        isSoldOut: false,
      },
    ];

    ingestCompetitiveSnapshots(hotelId, snaps);

    const summaries = getAllCentralizedCompetitiveSummaries(hotelId);
    const daySummary = summaries.find((s) => s.dateStr === '2026-12-15')!;
    const compA = daySummary.competitors.find((c) => c.competitorName === 'Hôtel Test A')!;
    const compB = daySummary.competitors.find((c) => c.competitorName === 'Hôtel Test B')!;

    // Hôtel Test A (Classique BAR) : 250 vs 220 (J-1), 210 (J-3), 200 (J-7) — jamais mélangé avec 350€ Supérieure NRF
    expect(compA.evolutions['1d'].previousRateEur).toBe(220);
    expect(compA.evolutions['1d'].deltaEur).toBe(30);
    expect(compA.evolutions['1d'].deltaPct).toBe(13.6);
    expect(compA.evolutions['3d'].previousRateEur).toBe(210);
    expect(compA.evolutions['3d'].deltaEur).toBe(40);
    expect(compA.evolutions['7d'].previousRateEur).toBe(200);
    expect(compA.evolutions['7d'].deltaEur).toBe(50);

    // Hôtel Test B : T-1 était Épuisé -> ne doit JAMAIS sauter à T-2 (210€) pour fabriquer +15€ !
    expect(compB.evolutions['1d'].previousRateEur).toBeNull();
    expect(compB.evolutions['1d'].previousWasUnavailable).toBe(true);
    expect(compB.evolutions['1d'].direction).toBe('indisponible');
    expect(compB.evolutions['1d'].deltaEur).toBeNull();
  });

  it('rejette les snapshots v1 corrompus (delta === rate actuel -> prevRate 0€) au lieu de fabriquer +19000%', () => {
    const sk = buildSeriesKey({
      competitorName: 'Hôtel Cordelia Opéra-Madeleine',
      stayDate: '2026-11-20',
    });
    const corruptV1Snap: CompetitiveRateSnapshot = {
      id: 'corrupt-1',
      batchId: 'b-old',
      hotelId: 'hotel-opera',
      competitorName: 'Hôtel Cordelia Opéra-Madeleine',
      isReferenceHotel: false,
      rateEur: 191,
      status: 'disponible',
      statusLabel: '191 €',
      isSoldOut: false,
      stayDate: '2026-11-20',
      roomType: 'Classique',
      ratePlan: 'BAR',
      bookingConditions: 'Standard',
      cancellationPolicy: 'Non précisé',
      breakfastIncluded: null,
      losNights: 1,
      occupancyGuests: 2,
      pos: 'Booking.com',
      currency: 'EUR',
      demandIndex: 18,
      explicitDeltas: { '1d': 191 }, // Ancien bug où sub-col 1 (191) était lu comme delta
      sourceProvider: 'Lighthouse',
      fileName: 'corrupt-v1.xlsx',
      observedAt: '2026-11-20T12:50:00Z',
      seriesKey: sk,
      // Pas de parserVersion (>= 2)
    };

    const evos = computeRateEvolutionsForSnapshot(corruptV1Snap, [corruptV1Snap]);
    expect(evos['1d'].deltaEur).toBeNull();
    expect(evos['1d'].deltaPct).toBeNull();
    expect(evos['1d'].comparisonSource).toBe('aucun');
  });

  it('respecte le fuseau UTC-08:00 lors du formatage des dates ISO sans décalage J-1', () => {
    const dt = parseIsoDateMidday('2026-11-20');
    expect(dt.toISOString().startsWith('2026-11-20')).toBe(true);

    const formatted = formatIsoDateFr('2026-11-20', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
    });
    expect(formatted).toBe('20/11/2026');
  });

  it('rejette les tarifs aberrants < 20€ (ex: 1€ -> 1150€, +114900%) dans le parseur Excel, les évolutions et les insights', () => {
    const wb = XLSX.utils.book_new();
    const vsHierAoA: any[][] = [
      ['Hôtel : Folkestone Opéra'],
      ['Compset : Paris Opéra'],
      ['Relevé le : 20/11/2026 13:50'],
      ['Jour', 'Date', 'Demande du marché', 'vs. Hier', 'Folkestone Opéra', '', 'Hotel Opéra Opal', '', 'Hôtel Chavanel', ''],
      ['', '', '', '', 'TARIF', 'vs. Hier', 'TARIF', 'vs. Hier', 'TARIF', 'vs. Hier'],
      // Cas aberrant 1 : sub-col tarif=1150, delta=+1149 (impliquerait 1€ la veille) + restriction '1 pax'
      ['Mer.', '29/09/2027', '42%', '0%', 1150, 1149, 1150, 1149, 280, 20],
      // Cas aberrant 2 : tarif direct = 1
      ['Jeu.', '30/09/2027', '45%', '+3%', 250, 0, 1, 0, 290, 10],
    ];
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(vsHierAoA), 'vs. Hier');

    const buf = XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;
    const parsed = parseLighthouseExcelFile(buf, 'anomaly-1eur.xlsx', TEST_HOTEL);

    const r1 = parsed.records.find((r) => r.dateStr === '2027-09-29')!;
    const opal1 = r1.competitors.find((c) => c.name === 'Hotel Opéra Opal')!;
    expect(opal1.evolution1d).toBeNull();
    expect(opal1.evolutions?.['1d']?.previousRateEur ?? null).toBeNull();
    expect(opal1.evolutions?.['1d']?.deltaPct ?? null).toBeNull();

    const r2 = parsed.records.find((r) => r.dateStr === '2027-09-30')!;
    const opal2 = r2.competitors.find((c) => c.name === 'Hotel Opéra Opal')!;
    expect(opal2.rate).toBeNull();
    expect(opal2.status).toBe('non_disponible');

    // Vérification directe côté repository (y compris snapshot historique prioritaire = 1€)
    ingestCompetitiveSnapshots('hotel-opera', [
      {
        id: 'opal-t1',
        batchId: 'b-t1',
        hotelId: 'hotel-opera',
        competitorName: 'Hotel Opéra Opal',
        isReferenceHotel: false,
        stars: 4,
        stayDate: '2027-09-29',
        roomType: 'Classique',
        ratePlan: 'BAR',
        bookingConditions: 'Standard',
        cancellationPolicy: 'Standard',
        breakfastIncluded: null,
        losNights: 1,
        occupancyGuests: 2,
        pos: 'Booking.com',
        currency: 'EUR',
        rateEur: 1,
        status: 'disponible',
        statusLabel: '1 €',
        isSoldOut: false,
        demandIndex: 42,
        sourceProvider: 'Lighthouse',
        fileName: 't1.xlsx',
        observedAt: '2026-11-19T13:50:00Z',
      },
      {
        id: 'opal-t0',
        batchId: 'b-t0',
        hotelId: 'hotel-opera',
        competitorName: 'Hotel Opéra Opal',
        isReferenceHotel: false,
        stars: 4,
        stayDate: '2027-09-29',
        roomType: 'Classique',
        ratePlan: 'BAR',
        bookingConditions: 'Standard',
        cancellationPolicy: 'Standard',
        breakfastIncluded: null,
        losNights: 1,
        occupancyGuests: 2,
        pos: 'Booking.com',
        currency: 'EUR',
        rateEur: 1150,
        status: 'disponible',
        statusLabel: '1150 €',
        isSoldOut: false,
        explicitDeltas: { '1d': 1149 },
        parserVersion: 2,
        demandIndex: 42,
        sourceProvider: 'Lighthouse',
        fileName: 't0.xlsx',
        observedAt: '2026-11-20T13:50:00Z',
      },
      {
        id: 'arcade-t0',
        batchId: 'b-t0',
        hotelId: 'hotel-opera',
        competitorName: "Hôtel De l'Arcade",
        isReferenceHotel: false,
        stars: 4,
        stayDate: '2027-12-03',
        roomType: 'Classique',
        ratePlan: 'BAR',
        bookingConditions: 'Standard',
        cancellationPolicy: 'Standard',
        breakfastIncluded: null,
        losNights: 1,
        occupancyGuests: 2,
        pos: 'Booking.com',
        currency: 'EUR',
        rateEur: 319,
        status: 'disponible',
        statusLabel: '319 €',
        isSoldOut: false,
        explicitDeltas: { '1d': 121 },
        explicitEvolutionMeta: { '1d': { delta: 121, previousRateEur: 198 } },
        parserVersion: 2,
        demandIndex: 55,
        sourceProvider: 'Lighthouse',
        fileName: 't0.xlsx',
        observedAt: '2026-11-20T13:50:00Z',
      },
    ]);

    const insights = getCompetitiveIntelligenceInsights(TEST_HOTEL, undefined, { horizon: '1d' });
    const opalRaise = insights.competitorsRaising.find((c) => c.competitorName === 'Hotel Opéra Opal');
    const arcadeRaise = insights.competitorsRaising.find((c) => c.competitorName === "Hôtel De l'Arcade");
    expect(opalRaise).toBeUndefined();
    expect(arcadeRaise?.maxDeltaEur).toBe(121);
    expect(arcadeRaise?.previousRateEur).toBe(198);
    expect(arcadeRaise?.currentRateEur).toBe(319);
  });

  it('reconstruit Analyse concurrentielle complète depuis competitiveRateRepository sans jamais injecter de données de démo', () => {
    clearImportedLighthouseDatasets('hotel-opera');
    clearCentralizedCompetitiveRepository('hotel-opera');

    // Aucun import localStorage ni repository -> zéro jeu de démo retourné
    const emptyResolved = resolveActiveLighthouseDatasets(TEST_HOTEL, DEFAULT_DEMAND_THRESHOLDS);
    expect(emptyResolved.active).toBeNull();
    expect(emptyResolved.history).toHaveLength(0);

    // Injection uniquement dans competitiveRateRepository (comme après hydratation Supabase)
    const d1 = '2027-05-15';
    ingestCompetitiveSnapshots('hotel-opera', [
      {
        id: 'rep-ref-1',
        batchId: 'batch-real-1',
        hotelId: 'hotel-opera',
        competitorName: 'Folkestone Opéra',
        isReferenceHotel: true,
        stars: 4,
        stayDate: d1,
        roomType: 'Classique',
        ratePlan: 'BAR',
        bookingConditions: 'Standard',
        cancellationPolicy: 'Flexible',
        breakfastIncluded: false,
        losNights: 1,
        occupancyGuests: 2,
        pos: 'Booking.com',
        currency: 'EUR',
        rateEur: 271,
        status: 'disponible',
        statusLabel: '271 €',
        isSoldOut: false,
        explicitDeltas: { '1d': 15, '7d': -10 },
        parserVersion: 2,
        demandIndex: 64,
        lighthouseMedianEur: 369,
        sourceProvider: 'Lighthouse',
        fileName: 'folkestone-opera-real.xlsx',
        observedAt: '2026-11-20T13:50:00Z',
      },
      {
        id: 'rep-c1-1',
        batchId: 'batch-real-1',
        hotelId: 'hotel-opera',
        competitorName: 'Hôtel Chavanel',
        isReferenceHotel: false,
        stars: 4,
        stayDate: d1,
        roomType: 'Classique',
        ratePlan: 'BAR',
        bookingConditions: 'Standard',
        cancellationPolicy: 'Flexible',
        breakfastIncluded: false,
        losNights: 1,
        occupancyGuests: 2,
        pos: 'Booking.com',
        currency: 'EUR',
        rateEur: 350,
        status: 'disponible',
        statusLabel: '350 €',
        isSoldOut: false,
        explicitDeltas: { '1d': 25 },
        parserVersion: 2,
        demandIndex: 64,
        lighthouseMedianEur: 369,
        sourceProvider: 'Lighthouse',
        fileName: 'folkestone-opera-real.xlsx',
        observedAt: '2026-11-20T13:50:00Z',
      },
      {
        id: 'rep-c2-1',
        batchId: 'batch-real-1',
        hotelId: 'hotel-opera',
        competitorName: "Hôtel De l'Arcade",
        isReferenceHotel: false,
        stars: 4,
        stayDate: d1,
        roomType: 'Classique',
        ratePlan: 'BAR',
        bookingConditions: 'Standard',
        cancellationPolicy: 'Flexible',
        breakfastIncluded: false,
        losNights: 1,
        occupancyGuests: 2,
        pos: 'Booking.com',
        currency: 'EUR',
        rateEur: 388,
        status: 'disponible',
        statusLabel: '388 €',
        isSoldOut: false,
        explicitDeltas: { '1d': -12 },
        parserVersion: 2,
        demandIndex: 64,
        lighthouseMedianEur: 369,
        sourceProvider: 'Lighthouse',
        fileName: 'folkestone-opera-real.xlsx',
        observedAt: '2026-11-20T13:50:00Z',
      },
    ]);

    const reconstructed = buildLighthouseDatasetFromCentralRepository(TEST_HOTEL, DEFAULT_DEMAND_THRESHOLDS);
    expect(reconstructed).not.toBeNull();
    expect(reconstructed!.metadata.isCustomUpload).toBe(true);
    expect(reconstructed!.metadata.fileName).toBe('folkestone-opera-real.xlsx');
    expect(reconstructed!.records).toHaveLength(1);

    const rec = reconstructed!.records[0];
    expect(rec.dateStr).toBe(d1);
    expect(rec.demandIndexFromFile).toBe(64);
    expect(rec.folkestone.rate).toBe(271);
    expect(rec.folkestone.rank).toBe(1);
    expect(rec.flowtymMedianEur).toBe(369);
    expect(rec.competitors.map((c) => c.name)).toContain('Hôtel Chavanel');

    const resolved = resolveActiveLighthouseDatasets(TEST_HOTEL, DEFAULT_DEMAND_THRESHOLDS);
    expect(resolved.active).not.toBeNull();
    expect(resolved.active!.metadata.isCustomUpload).toBe(true);
    expect(resolved.active!.metadata.fileName).toBe('folkestone-opera-real.xlsx');
  });
});

