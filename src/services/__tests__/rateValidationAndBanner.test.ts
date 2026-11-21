// @vitest-environment happy-dom
/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { Hotel } from '../../types';

// État simulé de la base Supabase en mémoire (rate_calendar_cells, rate_recommendations_ledger, rate_cell_audit_history, rate_sync_operations, hotels)
const mockDb = vi.hoisted(() => ({
  configured: true,
  hotels: new Map<string, { id: string; external_id: string }>(),
  cells: new Map<string, any>(),
  ledger: new Map<string, any>(),
  history: new Map<string, any>(),
  operations: new Map<string, any>(),
  cellsUpsertError: null as { message: string; code?: string } | null,
  ledgerUpsertError: null as { message: string; code?: string } | null,
  reset() {
    this.configured = true;
    this.hotels.clear();
    this.cells.clear();
    this.ledger.clear();
    this.history.clear();
    this.operations.clear();
    this.cellsUpsertError = null;
    this.ledgerUpsertError = null;
  },
}));

vi.mock('../supabaseClient', () => {
  const buildQuery = (table: string) => {
    const filters: Record<string, any> = {};
    let limitCount: number | null = null;
    let orderCol: string | null = null;
    let orderAsc = true;

    const executeSelect = async () => {
      let rows: any[] = [];
      if (table === 'rate_calendar_cells') {
        rows = Array.from(mockDb.cells.values());
      } else if (table === 'rate_recommendations_ledger') {
        rows = Array.from(mockDb.ledger.values());
      } else if (table === 'rate_cell_audit_history') {
        rows = Array.from(mockDb.history.values());
      } else if (table === 'rate_sync_operations') {
        rows = Array.from(mockDb.operations.values());
      } else if (table === 'hotels') {
        rows = Array.from(mockDb.hotels.values());
      }

      if (filters.external_hotel_id !== undefined) {
        rows = rows.filter((r) => r.external_hotel_id === filters.external_hotel_id);
      }
      if (filters.external_id !== undefined) {
        rows = rows.filter((r) => r.external_id === filters.external_id);
      }
      if (orderCol) {
        const col = orderCol;
        rows.sort((a, b) => {
          const av = String(a[col] ?? '');
          const bv = String(b[col] ?? '');
          return orderAsc ? av.localeCompare(bv) : bv.localeCompare(av);
        });
      }
      if (limitCount !== null) {
        rows = rows.slice(0, limitCount);
      }
      return { data: rows.map((r) => ({ ...r })), error: null };
    };

    const api: any = {
      select: () => api,
      eq: (col: string, val: any) => {
        filters[col] = val;
        return api;
      },
      order: (col: string, opts?: { ascending?: boolean }) => {
        orderCol = col;
        orderAsc = opts?.ascending !== false;
        return api;
      },
      limit: (n: number) => {
        limitCount = n;
        return api;
      },
      maybeSingle: async () => {
        if (table === 'hotels') {
          const found = mockDb.hotels.get(filters.external_id) ?? null;
          return { data: found, error: null };
        }
        const res = await executeSelect();
        return { data: res.data[0] ?? null, error: null };
      },
      then: (resolve: (val: any) => void, reject?: (err: any) => void) => {
        return executeSelect().then(resolve, reject);
      },
      upsert: async (payload: any) => {
        const rows = Array.isArray(payload) ? payload : [payload];
        if (table === 'rate_calendar_cells') {
          if (mockDb.cellsUpsertError) {
            return { data: null, error: mockDb.cellsUpsertError };
          }
          for (const row of rows) {
            mockDb.cells.set(row.cell_key, { ...row });
          }
          return { data: rows, error: null };
        }
        if (table === 'rate_recommendations_ledger') {
          if (mockDb.ledgerUpsertError) {
            return { data: null, error: mockDb.ledgerUpsertError };
          }
          for (const row of rows) {
            mockDb.ledger.set(row.recommendation_id, { ...row });
          }
          return { data: rows, error: null };
        }
        if (table === 'rate_cell_audit_history') {
          for (const row of rows) {
            mockDb.history.set(row.id, { ...row });
          }
          return { data: rows, error: null };
        }
        if (table === 'rate_sync_operations') {
          for (const row of rows) {
            mockDb.operations.set(row.id, { ...row });
          }
          return { data: rows, error: null };
        }
        return { data: rows, error: null };
      },
      insert: async (payload: any) => {
        const rows = Array.isArray(payload) ? payload : [payload];
        if (table === 'rate_cell_audit_history') {
          for (const row of rows) {
            mockDb.history.set(row.id, { ...row });
          }
        }
        return { data: rows, error: null };
      },
    };
    return api;
  };

  return {
    isSupabaseConfigured: () => mockDb.configured,
    getSupabaseClient: () => ({
      from: (table: string) => buildQuery(table),
    }),
    getSupabaseCredentials: () => ({ url: 'https://test.supabase.co', anonKey: 'test-key' }),
  };
});

import {
  clearCentralizedCompetitiveRepository,
  computeRateEvolutionsForSnapshot,
  computeRateVariationMetric,
  getCompetitiveIntelligenceInsights,
  ingestCompetitiveSnapshots,
  CompetitiveRateSnapshot,
} from '../competitiveRateRepository';
import {
  getRateIntelligenceRecords,
  recalculateHotelRateIntelligence,
} from '../rateIntelligenceService';
import {
  validateRateSuggestionUnified,
  getRatePlanningCells,
  hydrateRatePlanningState,
  rejectRecommendationInPlanning,
  buildCellKey,
} from '../ratePlanningSyncService';
import { getHotelTariffConfig } from '../tariffConfigurationService';

const HOTEL_OPERA: Hotel = {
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
  baseADR: 220,
};

const HOTEL_B: Hotel = {
  id: 'hotel-rivoli',
  name: 'Hôtel Rivoli Boutique',
  group: 'Flowtym Hospitality Group',
  city: 'Paris',
  country: 'France',
  address: '10 Rue de Rivoli, 75004 Paris',
  lat: 48.856,
  lng: 2.352,
  stars: 4,
  roomCount: 38,
  segment: 'Boutique',
  baseADR: 195,
};

function seedCompetitiveSnapshot(
  hotel: Hotel,
  rows: Array<{
    stayDate: string;
    ourRate: number | null;
    ourStatus?: 'disponible' | 'los2' | 'epuise' | 'non_disponible';
    compRate: number;
    compHike1d?: number;
    compDrop3d?: number;
  }>
) {
  const snapshots: CompetitiveRateSnapshot[] = [];
  for (const r of rows) {
    if (r.ourRate !== null || r.ourStatus) {
      const ourStatus = r.ourStatus || 'disponible';
      snapshots.push({
        id: `snap-self-${hotel.id}-${r.stayDate}`,
        batchId: 'batch-1',
        hotelId: hotel.id,
        competitorName: hotel.name,
        isReferenceHotel: true,
        stayDate: r.stayDate,
        roomType: 'Standard',
        ratePlan: 'BAR',
        bookingConditions: 'Annulation gratuite',
        cancellationPolicy: 'Flexible',
        breakfastIncluded: false,
        losNights: 1,
        occupancyGuests: 2,
        pos: 'FR',
        currency: 'EUR',
        rateEur: r.ourRate,
        status: ourStatus,
        statusLabel: ourStatus === 'los2' ? 'LOS2' : ourStatus === 'epuise' ? 'Épuisé' : 'Disponible',
        isSoldOut: ourStatus === 'epuise',
        parserVersion: 2,
        demandIndex: 55,
        sourceProvider: 'Lighthouse',
        fileName: 'folkestone-test.xlsx',
        observedAt: '2026-11-20T12:00:00Z',
        seriesKey: `${hotel.id}::${hotel.name}::${r.stayDate}::Standard::BAR::Annulation gratuite`,
      });
    }

    const explicitMeta: CompetitiveRateSnapshot['explicitEvolutionMeta'] = {};
    if (r.compHike1d !== undefined) {
      explicitMeta['1d'] = {
        delta: r.compHike1d,
        previousRateEur: r.compRate - r.compHike1d,
        previousWasUnavailable: false,
      };
    }
    if (r.compDrop3d !== undefined) {
      explicitMeta['3d'] = {
        delta: r.compDrop3d,
        previousRateEur: r.compRate - r.compDrop3d,
        previousWasUnavailable: false,
      };
    }

    snapshots.push({
      id: `snap-comp1-${hotel.id}-${r.stayDate}`,
      batchId: 'batch-1',
      hotelId: hotel.id,
      competitorName: 'Hôtel Madeleine Haussmann',
      isReferenceHotel: false,
      stayDate: r.stayDate,
      roomType: 'Standard',
      ratePlan: 'BAR',
      bookingConditions: 'Annulation gratuite',
      cancellationPolicy: 'Flexible',
      breakfastIncluded: false,
      losNights: 1,
      occupancyGuests: 2,
      pos: 'FR',
      currency: 'EUR',
      rateEur: r.compRate,
      status: 'disponible',
      statusLabel: `${r.compRate} €`,
      isSoldOut: false,
      parserVersion: 2,
      explicitDeltas: {
        ...(r.compHike1d !== undefined ? { '1d': r.compHike1d } : {}),
        ...(r.compDrop3d !== undefined ? { '3d': r.compDrop3d } : {}),
      },
      explicitEvolutionMeta: explicitMeta,
      demandIndex: 55,
      sourceProvider: 'Lighthouse',
      fileName: 'folkestone-test.xlsx',
      observedAt: '2026-11-20T12:00:00Z',
      seriesKey: `${hotel.id}::Hôtel Madeleine Haussmann::${r.stayDate}::Standard::BAR::Annulation gratuite`,
    });
  }

  ingestCompetitiveSnapshots(hotel.id, snapshots, {
    batchId: 'batch-1',
    fileName: 'folkestone-test.xlsx',
    sourceProvider: 'Lighthouse',
    observedAt: '2026-11-20T12:00:00Z',
    dateRange: `${rows[0]?.stayDate || '2026-12-20'} → ${rows[rows.length - 1]?.stayDate || '2026-12-31'}`,
  });
}

describe('Validation tarifaire unifiée, persistance Supabase et calculs Veille Concurrentielle', () => {
  beforeEach(() => {
    localStorage.clear();
    mockDb.reset();
    clearCentralizedCompetitiveRepository(HOTEL_OPERA.id);
    clearCentralizedCompetitiveRepository(HOTEL_B.id);
    mockDb.hotels.set('hotel-opera', { id: 'uuid-opera', external_id: 'hotel-opera' });
    mockDb.hotels.set('hotel-rivoli', { id: 'uuid-rivoli', external_id: 'hotel-rivoli' });
  });

  it('1. Valide une suggestion depuis Pricing Intelligent -> persiste en base, synchronise le Planning Tarifaire et survit au rechargement complet', async () => {
    const stayDate = '2026-12-20';
    seedCompetitiveSnapshot(HOTEL_OPERA, [
      { stayDate, ourRate: 185, compRate: 225, compHike1d: 20 },
    ]);

    const recordsBefore = recalculateHotelRateIntelligence(HOTEL_OPERA, [], false);
    const targetRec = recordsBefore.find((r) => r.dateStr === stayDate)!;
    expect(targetRec).toBeDefined();
    expect(targetRec.status).toBe('pending');
    const expectedRate = targetRec.suggestedBarEur;

    const validation = await validateRateSuggestionUnified({
      hotel: HOTEL_OPERA,
      stayDate,
      action: 'accept',
      recordId: targetRec.id,
      customRateEur: expectedRate,
      minStay: targetRec.suggestedMinStay,
      actor: 'rm@folkestone.fr',
    });

    expect(validation.ok).toBe(true);
    expect(validation.dbPersisted).toBe(true);
    expect(validation.appliedRateEur).toBe(expectedRate);
    expect(validation.status).toBe('applied');

    // Vérifier en base Supabase simulée (cellules + ledger + audit)
    const refKey = buildCellKey(HOTEL_OPERA.id, 'classique', 'BAR', stayDate);
    expect(mockDb.cells.get(refKey)?.current_rate_eur).toBe(expectedRate);
    expect(mockDb.cells.get(refKey)?.recommendation_json?.status).toBe('accepted');
    expect(mockDb.ledger.size).toBeGreaterThan(0);
    const ledgerRow = Array.from(mockDb.ledger.values()).find((l) => l.stay_date === stayDate);
    expect(ledgerRow?.status).toBe('accepted');
    expect(ledgerRow?.applied_rate_eur).toBe(expectedRate);
    expect(mockDb.history.size).toBeGreaterThan(0);

    // Vérifier mise à jour immédiate dans Planning Tarifaire
    const planningCells = getRatePlanningCells(HOTEL_OPERA);
    const barCell = planningCells.find((c) => c.cellKey === refKey)!;
    expect(barCell.currentRateEur).toBe(expectedRate);
    expect(barCell.recommendation?.status).toBe('accepted');

    // Simuler un rechargement / reconnexion complet : vider localStorage et réhydrater depuis Supabase
    localStorage.clear();
    seedCompetitiveSnapshot(HOTEL_OPERA, [
      { stayDate, ourRate: 185, compRate: 225, compHike1d: 20 },
    ]);
    await hydrateRatePlanningState(HOTEL_OPERA);
    const reloadedCells = getRatePlanningCells(HOTEL_OPERA);
    const reloadedBar = reloadedCells.find((c) => c.cellKey === refKey)!;
    expect(reloadedBar.currentRateEur).toBe(expectedRate);
    expect(reloadedBar.recommendation?.status).toBe('accepted');

    const reloadedRi = getRateIntelligenceRecords(HOTEL_OPERA, []);
    const reloadedRec = reloadedRi.find((r) => r.dateStr === stayDate)!;
    expect(reloadedRec.status).toBe('applied');
    expect(reloadedRec.appliedRateEur).toBe(expectedRate);
  });

  it('2. Valide et refuse depuis le Planning Tarifaire -> persiste en base, met à jour Pricing Intelligent et survit au rechargement', async () => {
    const stayAccept = '2026-12-21';
    const stayReject = '2026-12-22';
    seedCompetitiveSnapshot(HOTEL_OPERA, [
      { stayDate: stayAccept, ourRate: 190, compRate: 230 },
      { stayDate: stayReject, ourRate: 185, compRate: 245 },
    ]);
    recalculateHotelRateIntelligence(HOTEL_OPERA, [], false);

    // Accepter depuis Planning Tarifaire
    const acceptCellKey = buildCellKey(HOTEL_OPERA.id, 'classique', 'BAR', stayAccept);
    const acceptRes = await validateRateSuggestionUnified({
      hotel: HOTEL_OPERA,
      stayDate: stayAccept,
      action: 'accept',
      cellKey: acceptCellKey,
      roomTypeCode: 'classique',
      ratePlanCode: 'BAR',
      actor: 'rm@folkestone.fr',
    });
    expect(acceptRes.ok).toBe(true);
    expect(acceptRes.dbPersisted).toBe(true);
    expect(getRateIntelligenceRecords(HOTEL_OPERA).find((r) => r.dateStr === stayAccept)?.status).toBe('applied');

    // Refuser depuis Planning Tarifaire
    const rejectCellKey = buildCellKey(HOTEL_OPERA.id, 'classique', 'BAR', stayReject);
    const rejRes = await rejectRecommendationInPlanning(HOTEL_OPERA, rejectCellKey, 'Maintien grille', 'rm@folkestone.fr');
    expect(rejRes.ok).toBe(true);
    expect(rejRes.dbPersisted).toBe(true);
    expect(mockDb.cells.get(rejectCellKey)?.recommendation_json?.status).toBe('rejected');

    // Rechargement complet
    localStorage.clear();
    await hydrateRatePlanningState(HOTEL_OPERA);
    const afterReload = getRatePlanningCells(HOTEL_OPERA);
    expect(afterReload.find((c) => c.cellKey === acceptCellKey)?.recommendation?.status).toBe('accepted');
    expect(afterReload.find((c) => c.cellKey === rejectCellKey)?.recommendation?.status).toBe('rejected');
  });

  it('3. Calculs Veille Concurrentielle exacts et rejet strict des tarifs 0€ / indisponibles (cas 31/12/2026 LOS2)', () => {
    // Formules exactes demandées
    const hike = computeRateVariationMetric(180, 210);
    expect(hike).toEqual({
      deltaEur: 30,
      deltaPct: 16.7,
    });

    const drop = computeRateVariationMetric(220, 195);
    expect(drop).toEqual({
      deltaEur: -25,
      deltaPct: -11.4,
    });

    // Référence 0€ ou négative -> strictement invalide / indisponible
    expect(computeRateVariationMetric(0, 388)).toEqual({ deltaEur: null, deltaPct: null });
    expect(computeRateVariationMetric(-1, 388)).toEqual({ deltaEur: null, deltaPct: null });
    expect(computeRateVariationMetric(200, 0)).toEqual({ deltaEur: null, deltaPct: null });

    const currentSnap: CompetitiveRateSnapshot = {
      id: 'snap-cur-0',
      batchId: 'batch-1',
      hotelId: 'hotel-opera',
      competitorName: 'Hôtel Chavanel',
      isReferenceHotel: false,
      stayDate: '2026-12-31',
      roomType: 'Standard',
      ratePlan: 'BAR',
      bookingConditions: 'Annulation gratuite',
      cancellationPolicy: 'Flexible',
      breakfastIncluded: false,
      losNights: 1,
      occupancyGuests: 2,
      pos: 'FR',
      currency: 'EUR',
      rateEur: 388,
      status: 'disponible',
      statusLabel: '388 €',
      isSoldOut: false,
      parserVersion: 2,
      explicitDeltas: { '1d': 388 },
      explicitEvolutionMeta: { '1d': { delta: 388, previousRateEur: 0, previousWasUnavailable: false } },
      sourceProvider: 'Lighthouse',
      fileName: 'test.xlsx',
      observedAt: '2026-11-20T12:00:00Z',
      seriesKey: 'hotel-opera::Hôtel Chavanel::2026-12-31::Standard::BAR::Annulation gratuite',
    };
    const priorZeroSnap: CompetitiveRateSnapshot = {
      ...currentSnap,
      id: 'snap-prev-0',
      rateEur: 0,
      status: 'los2',
      statusLabel: 'LOS2',
      explicitDeltas: undefined,
      explicitEvolutionMeta: undefined,
      observedAt: '2026-11-19T12:00:00Z',
    };
    const zeroGuardEvo = computeRateEvolutionsForSnapshot(currentSnap, [priorZeroSnap]);
    expect(zeroGuardEvo['1d'].direction).toBe('indisponible');
    expect(zeroGuardEvo['1d'].deltaEur).toBeNull();

    // Scénario 31/12/2026 avec notre tarif à 0€ / LOS2 indisponible vs 20/12/2026 tarif réel 180€
    seedCompetitiveSnapshot(HOTEL_OPERA, [
      { stayDate: '2026-12-31', ourRate: null, ourStatus: 'los2', compRate: 388, compHike1d: 30 },
      { stayDate: '2026-12-20', ourRate: 180, ourStatus: 'disponible', compRate: 210, compHike1d: 30, compDrop3d: -25 },
    ]);

    const insights1d = getCompetitiveIntelligenceInsights(
      HOTEL_OPERA,
      (d) => (d === '2026-12-31' ? 0 : d === '2026-12-20' ? 180 : null),
      { horizon: '1d' }
    );

    // 31/12/2026 (0€ / LOS2) ne doit JAMAIS générer une fausse opportunité "0€ vs 388€ +388€"
    expect(insights1d.repricingOpportunities.some((o) => o.dateStr === '2026-12-31')).toBe(false);
    const opp20 = insights1d.repricingOpportunities.find((o) => o.dateStr === '2026-12-20');
    expect(opp20).toBeDefined();
    expect(opp20!.ourRateEur).toBe(180);
    expect(opp20!.marketMedianEur).toBe(210);
    expect(opp20!.gapVsMedianEur).toBe(30);
    expect(opp20!.gapPct).toBe(16.7);

    // Scope strict par horizon : sur J-1, hausse = +30€ (+16.7%), baisse vide ; sur J-3, baisse = -25€ (-10.6% sur 235->210)
    expect(insights1d.competitorsRaising[0]).toMatchObject({
      competitorName: 'Hôtel Madeleine Haussmann',
      maxDeltaDate: '2026-12-20',
      maxDeltaEur: 30,
      maxDeltaPct: 16.7,
      previousRateEur: 180,
      currentRateEur: 210,
    });
    expect(insights1d.competitorsLowering).toHaveLength(0);

    const insights3d = getCompetitiveIntelligenceInsights(
      HOTEL_OPERA,
      () => 180,
      { horizon: '3d' }
    );
    expect(insights3d.competitorsRaising).toHaveLength(0);
    expect(insights3d.competitorsLowering[0]).toMatchObject({
      competitorName: 'Hôtel Madeleine Haussmann',
      maxDeltaDate: '2026-12-20',
      maxDeltaEur: -25,
      previousRateEur: 235,
      currentRateEur: 210,
    });
  });

  it('4. Isole strictement les hôtels, catégories de chambres et plans tarifaires lors des validations', async () => {
    const stayDate = '2026-12-23';
    seedCompetitiveSnapshot(HOTEL_OPERA, [{ stayDate, ourRate: 200, compRate: 240 }]);
    seedCompetitiveSnapshot(HOTEL_B, [{ stayDate, ourRate: 175, compRate: 200 }]);

    recalculateHotelRateIntelligence(HOTEL_OPERA, [], false);
    recalculateHotelRateIntelligence(HOTEL_B, [], false);

    const cfgOpera = getHotelTariffConfig(HOTEL_OPERA);
    const secondCat = cfgOpera.roomCategories.find((c) => c.code !== 'classique' && c.isActive)!;
    expect(secondCat).toBeDefined();

    // Valider une modification uniquement sur la 2e catégorie (ex: supérieure) de HOTEL_OPERA
    const secKey = buildCellKey(HOTEL_OPERA.id, secondCat.code, 'BAR', stayDate);
    const res = await validateRateSuggestionUnified({
      hotel: HOTEL_OPERA,
      stayDate,
      action: 'modify',
      cellKey: secKey,
      roomTypeCode: secondCat.code,
      ratePlanCode: 'BAR',
      customRateEur: 277,
      actor: 'rm@folkestone.fr',
    });

    expect(res.ok).toBe(true);

    // La cellule supérieure/BAR est à 277€, mais classique/BAR d'Opéra et l'hôtel B restent intacts
    const operaCells = getRatePlanningCells(HOTEL_OPERA);
    expect(operaCells.find((c) => c.cellKey === secKey)?.currentRateEur).toBe(277);
    const operaClassiqueBar = operaCells.find(
      (c) => c.cellKey === buildCellKey(HOTEL_OPERA.id, 'classique', 'BAR', stayDate)
    )!;
    expect(operaClassiqueBar.currentRateEur).not.toBe(277);
    expect(operaClassiqueBar.recommendation?.status).toBe('pending');

    // Hotel Rivoli totalement isolé (aucune fuite de cellule ou de base)
    const rivoliBar = getRatePlanningCells(HOTEL_B).find(
      (c) => c.stayDate === stayDate && c.roomTypeCode === 'classique' && c.ratePlanCode === 'BAR'
    );
    expect(rivoliBar?.currentRateEur).not.toBe(277);
    expect(
      Array.from(mockDb.cells.values()).some((c) => c.external_hotel_id === 'hotel-rivoli')
    ).toBe(false);
  });

  it('5. En cas d’échec Supabase, effectue un rollback complet, conserve le statut pending et refuse toute fausse confirmation', async () => {
    const stayDate = '2026-12-24';
    seedCompetitiveSnapshot(HOTEL_OPERA, [{ stayDate, ourRate: 195, compRate: 235 }]);
    const beforeRi = recalculateHotelRateIntelligence(HOTEL_OPERA, [], false);
    const rec = beforeRi.find((r) => r.dateStr === stayDate)!;
    const cellKey = buildCellKey(HOTEL_OPERA.id, 'classique', 'BAR', stayDate);
    const initialRate = getRatePlanningCells(HOTEL_OPERA).find((c) => c.cellKey === cellKey)!.currentRateEur;

    // Simuler une erreur Postgres/RLS lors de l'upsert Supabase
    mockDb.cellsUpsertError = { message: 'new row violates row-level security policy', code: '42501' };

    const failRes = await validateRateSuggestionUnified({
      hotel: HOTEL_OPERA,
      stayDate,
      action: 'accept',
      recordId: rec.id,
      customRateEur: rec.suggestedBarEur,
      actor: 'rm@folkestone.fr',
    });

    expect(failRes.ok).toBe(false);
    expect(failRes.dbPersisted).toBe(false);
    expect(failRes.dbError).toContain('row-level security');
    expect(failRes.status).toBe('pending');

    // Aucun changement résiduel en localStorage ni en base après rollback
    const cellAfter = getRatePlanningCells(HOTEL_OPERA).find((c) => c.cellKey === cellKey)!;
    expect(cellAfter.currentRateEur).toBe(initialRate);
    expect(cellAfter.recommendation?.status).toBe('pending');
    expect(mockDb.cells.has(cellKey)).toBe(false);

    const riAfter = getRateIntelligenceRecords(HOTEL_OPERA).find((r) => r.dateStr === stayDate)!;
    expect(riAfter.status).toBe('pending');
  });
});
