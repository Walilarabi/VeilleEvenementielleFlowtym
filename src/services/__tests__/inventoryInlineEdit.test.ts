import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { Hotel } from '../../types';

// État simulé de la base Supabase en mémoire (tables daily_inventory_states, daily_inventory_history, hotels)
const mockDb = vi.hoisted(() => ({
  configured: true,
  hotels: new Map<string, { id: string; external_id: string }>(),
  states: new Map<string, any>(),
  history: [] as any[],
  writeOpsLog: [] as string[],
  nextHistorySeq: 1,
  stateUpsertError: null as { message: string; code?: string } | null,
  historyInsertError: null as { message: string; code?: string } | null,
  fetchError: null as { message: string; code?: string } | null,
  stateUpsertDelayMs: 0,
  staleFetchStatesOverride: null as any[] | null,
  reset() {
    this.configured = true;
    this.hotels.clear();
    this.states.clear();
    this.history = [];
    this.writeOpsLog = [];
    this.nextHistorySeq = 1;
    this.stateUpsertError = null;
    this.historyInsertError = null;
    this.fetchError = null;
    this.stateUpsertDelayMs = 0;
    this.staleFetchStatesOverride = null;
  },
}));

vi.mock('../supabaseClient', () => {
  const buildQuery = (table: string) => {
    const filters: Record<string, any> = {};
    let limitCount: number | null = null;
    let orderCol: string | null = null;
    let orderAsc = true;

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
        if (table === 'daily_inventory_states') {
          const key = `${filters.external_hotel_id}::${filters.stay_date}`;
          const row = mockDb.states.get(key) ?? null;
          return { data: row ? { ...row } : null, error: null };
        }
        return { data: null, error: null };
      },
      upsert: async (payload: any) => {
        if (table === 'daily_inventory_states') {
          if (mockDb.stateUpsertDelayMs > 0) {
            await new Promise((r) => setTimeout(r, mockDb.stateUpsertDelayMs));
          }
          if (mockDb.stateUpsertError) {
            return { data: null, error: mockDb.stateUpsertError };
          }
          mockDb.writeOpsLog.push(`upsert_state:${payload.stay_date}:${payload.available_rooms}`);
          const key = `${payload.external_hotel_id}::${payload.stay_date}`;
          mockDb.states.set(key, { ...payload });
          return { data: { ...payload }, error: null };
        }
        return { data: payload, error: null };
      },
      insert: (payload: any) => ({
        select: () => ({
          single: async () => {
            if (table === 'daily_inventory_history') {
              if (mockDb.historyInsertError) {
                return { data: null, error: mockDb.historyInsertError };
              }
              mockDb.writeOpsLog.push(
                `insert_history:${payload.stay_date}:${payload.previous_available}->${payload.new_available}`
              );
              const row = {
                ...payload,
                id: `hist-${mockDb.nextHistorySeq++}`,
              };
              mockDb.history.push(row);
              return { data: { id: row.id }, error: null };
            }
            return { data: { id: 'mock-id' }, error: null };
          },
        }),
      }),
      delete: () => {
        const delFilters: Record<string, any> = {};
        const delApi: any = {
          eq: (col: string, val: any) => {
            delFilters[col] = val;
            if (table === 'daily_inventory_states' && delFilters.external_hotel_id && delFilters.stay_date) {
              mockDb.writeOpsLog.push(`rollback_delete_state:${delFilters.stay_date}`);
              mockDb.states.delete(`${delFilters.external_hotel_id}::${delFilters.stay_date}`);
            }
            return Promise.resolve({ error: null });
          },
        };
        return delApi;
      },
      then: (resolve: (val: any) => void) => {
        if (mockDb.fetchError) {
          resolve({ data: null, error: mockDb.fetchError });
          return;
        }
        if (table === 'daily_inventory_states') {
          let rows =
            mockDb.staleFetchStatesOverride !== null
              ? [...mockDb.staleFetchStatesOverride]
              : Array.from(mockDb.states.values()).filter((r) =>
                  filters.external_hotel_id ? r.external_hotel_id === filters.external_hotel_id : true
                );
          if (orderCol) {
            rows.sort((a, b) =>
              orderAsc
                ? String(a[orderCol!]).localeCompare(String(b[orderCol!]))
                : String(b[orderCol!]).localeCompare(String(a[orderCol!]))
            );
          }
          resolve({ data: rows, error: null });
          return;
        }
        if (table === 'daily_inventory_history') {
          let rows = mockDb.history.filter((r) =>
            filters.external_hotel_id ? r.external_hotel_id === filters.external_hotel_id : true
          );
          if (orderCol) {
            rows = [...rows].sort((a, b) =>
              orderAsc
                ? String(a[orderCol!]).localeCompare(String(b[orderCol!]))
                : String(b[orderCol!]).localeCompare(String(a[orderCol!]))
            );
          }
          if (limitCount !== null) {
            rows = rows.slice(0, limitCount);
          }
          resolve({ data: rows, error: null });
          return;
        }
        resolve({ data: [], error: null });
      },
    };
    return api;
  };

  return {
    DEFAULT_SUPABASE_URL: 'https://mock.supabase.co',
    FLOWTYM_CORE_TABLES: [],
    isSupabaseConfigured: () => mockDb.configured,
    getSupabaseClient: () =>
      mockDb.configured
        ? {
            from: (table: string) => buildQuery(table),
            channel: () => ({
              on: function () {
                return this;
              },
              subscribe: () => ({}),
            }),
            removeChannel: () => {},
          }
        : null,
    getSupabaseCredentials: () => ({ url: 'https://mock.supabase.co', anonKey: 'mock-key' }),
    saveSupabaseCredentials: () => {},
    testSupabaseConnection: async () => ({ success: true, message: 'OK' }),
  };
});

import {
  clearInventoryFallbackStore,
  computeLeadTimeDays,
  computePickupHorizonsFromHistory,
  getAllInventoryHistory,
  getDailyInventoryHistoryForDate,
  getDailyInventoryState,
  getHotelPickupHorizonSummary,
  getInventoryDataSignature,
  hydrateInventoryAvailabilityFromSupabase,
  resetInventoryAvailabilityCache,
  syncPendingInventoryFallbackToSupabase,
  updateManualAvailableRooms,
} from '../inventoryAvailabilityService';
import {
  getRateIntelligenceRecords,
  recalculateHotelRateIntelligence,
} from '../rateIntelligenceService';
import {
  getRatePlanningCells,
  syncInventoryAvailabilityToPlanning,
} from '../ratePlanningSyncService';
import { buildUnifiedHotelPerformance } from '../rmsMetricsEngine';

const TEST_HOTEL: Hotel = {
  id: 'hotel-folkestone-test',
  name: 'Folkestone Opéra Test',
  group: 'Flowtym Hospitality',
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

function addDaysFromToday(days: number): string {
  const now = new Date();
  const utc = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + days));
  return utc.toISOString().slice(0, 10);
}

describe('Saisie manuelle inline des disponibilités & calcul Pickup / Lead Time / Propagation RMS', () => {
  beforeEach(() => {
    mockDb.reset();
    mockDb.hotels.set(TEST_HOTEL.id, {
      id: 'uuid-hotel-folkestone-test',
      external_id: TEST_HOTEL.id,
    });
    resetInventoryAvailabilityCache();
    clearInventoryFallbackStore();
  });

  it('persiste daily_inventory_states AVANT daily_inventory_history et calcule strictement Pickup = Ancien - Nouveau', async () => {
    const stayDate = addDaysFromToday(10);

    // 1. Disponibilité initiale : 15 -> 12 => Pickup = +3
    const res1 = await updateManualAvailableRooms({
      hotel: TEST_HOTEL,
      stayDate,
      newAvailableRooms: 12,
      currentVisibleAvailableRooms: 15,
      actorEmail: 'rm@flowtym.com',
    });

    expect(res1.success).toBe(true);
    expect(res1.skipped).toBeUndefined();
    expect(res1.state?.availableRooms).toBe(12);
    expect(res1.state?.previousAvailableRooms).toBe(15);
    expect(res1.state?.lastPickupDelta).toBe(3);
    expect(res1.state?.roomsSold).toBe(33); // 45 - 12
    expect(res1.state?.occupancyPercent).toBe(73.33); // 33 / 45 * 100 = 73.33
    expect(res1.historyEntry?.pickupDelta).toBe(3);
    expect(res1.historyEntry?.leadTimeDays).toBe(computeLeadTimeDays(stayDate));

    // Vérifier l'ordre strict d'écriture DB (état avant historique pour éviter toute race Realtime)
    expect(mockDb.writeOpsLog).toEqual([
      `upsert_state:${stayDate}:12`,
      `insert_history:${stayDate}:15->12`,
    ]);
    expect(mockDb.states.get(`${TEST_HOTEL.id}::${stayDate}`)?.available_rooms).toBe(12);
    expect(mockDb.history).toHaveLength(1);
  });

  it('couvre exactement tous les cas Pickup (+3, +5, -4, +5, 0) sur saisies consécutives et conserve la mémoire des valeurs précédentes', async () => {
    const d1 = addDaysFromToday(5);
    const d2 = addDaysFromToday(6);
    const d3 = addDaysFromToday(7);

    // Cas A : 15 -> 12 => +3
    const rA = await updateManualAvailableRooms({
      hotel: TEST_HOTEL,
      stayDate: d1,
      newAvailableRooms: 12,
      currentVisibleAvailableRooms: 15,
      actorEmail: 'rm@flowtym.com',
    });
    expect(rA.historyEntry?.pickupDelta).toBe(3);

    // Cas A2 (saisie identique) : 12 -> 12 => 0 (skipped, zéro doublon d'historique)
    const rSame = await updateManualAvailableRooms({
      hotel: TEST_HOTEL,
      stayDate: d1,
      newAvailableRooms: 12,
      actorEmail: 'rm@flowtym.com',
    });
    expect(rSame.success).toBe(true);
    expect(rSame.skipped).toBe(true);
    expect(mockDb.history.filter((h) => h.stay_date === d1)).toHaveLength(1);

    // Cas B : 20 -> 15 => +5, puis baisse supplémentaire 15 -> 10 => +5, puis remise en vente 10 -> 14 => -4
    const rB1 = await updateManualAvailableRooms({
      hotel: TEST_HOTEL,
      stayDate: d2,
      newAvailableRooms: 15,
      currentVisibleAvailableRooms: 20,
      actorEmail: 'rm@flowtym.com',
    });
    expect(rB1.historyEntry?.pickupDelta).toBe(5);
    expect(rB1.state?.lastPickupDelta).toBe(5);

    const rB2 = await updateManualAvailableRooms({
      hotel: TEST_HOTEL,
      stayDate: d2,
      newAvailableRooms: 10,
      actorEmail: 'rm@flowtym.com',
    });
    expect(rB2.historyEntry?.previousAvailable).toBe(15);
    expect(rB2.historyEntry?.pickupDelta).toBe(5);
    expect(rB2.state?.lastPickupDelta).toBe(5);
    expect(rB2.state?.pickupCumulative).toBe(10); // 20 - 10
    expect(rB2.state?.pickup1d).toBe(10);

    const rB3 = await updateManualAvailableRooms({
      hotel: TEST_HOTEL,
      stayDate: d2,
      newAvailableRooms: 14,
      actorEmail: 'rm@flowtym.com',
    });
    expect(rB3.historyEntry?.previousAvailable).toBe(10);
    expect(rB3.historyEntry?.pickupDelta).toBe(-4); // 10 - 14 = -4
    expect(rB3.state?.lastPickupDelta).toBe(-4);
    expect(rB3.state?.pickupCumulative).toBe(6); // 20 - 14 = +6 net
    expect(rB3.state?.roomsSold).toBe(31); // 45 - 14

    // Cas C : 25 -> 20 => +5
    const rC = await updateManualAvailableRooms({
      hotel: TEST_HOTEL,
      stayDate: d3,
      newAvailableRooms: 20,
      currentVisibleAvailableRooms: 25,
      actorEmail: 'rm@flowtym.com',
    });
    expect(rC.historyEntry?.pickupDelta).toBe(5);

    // Vérifier la conservation complète et immuable de l'historique pour d2
    const d2History = getDailyInventoryHistoryForDate(TEST_HOTEL.id, d2);
    expect(d2History).toHaveLength(3);
    expect(d2History.map((h) => `${h.previousAvailable}->${h.newAvailable}:${h.pickupDelta}`)).toEqual([
      '10->14:-4',
      '15->10:5',
      '20->15:5',
    ]);
  });

  it('calcule correctement les horizons Pickup (J-1, J-3, J-7, J-14, J-30) à partir de l’historique horodaté', () => {
    const nowMs = Date.UTC(2026, 10, 20, 12, 0, 0);
    const isoDaysAgo = (daysAgo: number) => new Date(nowMs - daysAgo * 86400000).toISOString();

    const entries = [
      // Il y a 20 jours : 35 -> 30 (+5)
      {
        id: 'e1',
        hotelId: TEST_HOTEL.id,
        stayDate: '2026-12-01',
        previousAvailable: 35,
        newAvailable: 30,
        pickupDelta: 5,
        totalRooms: 45,
        roomsSoldAfter: 15,
        occupancyAfter: 33.33,
        leadTimeDays: 31,
        source: 'manual' as const,
        actorEmail: 'rm@flowtym.com',
        createdAt: isoDaysAgo(20),
      },
      // Il y a 5 jours : 30 -> 22 (+8)
      {
        id: 'e2',
        hotelId: TEST_HOTEL.id,
        stayDate: '2026-12-01',
        previousAvailable: 30,
        newAvailable: 22,
        pickupDelta: 8,
        totalRooms: 45,
        roomsSoldAfter: 23,
        occupancyAfter: 51.11,
        leadTimeDays: 16,
        source: 'manual' as const,
        actorEmail: 'rm@flowtym.com',
        createdAt: isoDaysAgo(5),
      },
      // Il y a 2 heures : 22 -> 18 (+4)
      {
        id: 'e3',
        hotelId: TEST_HOTEL.id,
        stayDate: '2026-12-01',
        previousAvailable: 22,
        newAvailable: 18,
        pickupDelta: 4,
        totalRooms: 45,
        roomsSoldAfter: 27,
        occupancyAfter: 60,
        leadTimeDays: 11,
        source: 'manual' as const,
        actorEmail: 'rm@flowtym.com',
        createdAt: new Date(nowMs - 2 * 3600000).toISOString(),
      },
    ];

    const h = computePickupHorizonsFromHistory(18, entries, nowMs);
    expect(h.pickup1d).toBe(4); // vs baseline 22
    expect(h.pickup3d).toBe(4); // vs baseline 22
    expect(h.pickup7d).toBe(12); // vs baseline 30 (e2 + e3 = 8 + 4)
    expect(h.pickup14d).toBe(12); // vs baseline 30
    expect(h.pickup30d).toBe(17); // vs baseline 35 (5 + 8 + 4)
    expect(h.pickupCumulative).toBe(17); // 35 - 18
  });

  it('rehydrate exactement les données, le Pickup, le Lead Time et l’occupation après un rechargement de page', async () => {
    const stayDate = addDaysFromToday(14);

    await updateManualAvailableRooms({
      hotel: TEST_HOTEL,
      stayDate,
      newAvailableRooms: 20,
      currentVisibleAvailableRooms: 25,
      actorEmail: 'rm@flowtym.com',
    });
    await updateManualAvailableRooms({
      hotel: TEST_HOTEL,
      stayDate,
      newAvailableRooms: 16,
      actorEmail: 'rm@flowtym.com',
    });

    const sigBeforeReload = getInventoryDataSignature(TEST_HOTEL.id);

    // Simuler un rechargement complet du navigateur (purge cache mémoire local)
    resetInventoryAvailabilityCache(TEST_HOTEL.id);
    expect(getDailyInventoryState(TEST_HOTEL.id, stayDate)).toBeNull();
    expect(getAllInventoryHistory(TEST_HOTEL.id)).toHaveLength(0);

    // Réhydratation depuis Supabase
    const hydrated = await hydrateInventoryAvailabilityFromSupabase(TEST_HOTEL.id);
    expect(hydrated.ok).toBe(true);
    expect(hydrated.count).toBe(1);

    const reloadedState = getDailyInventoryState(TEST_HOTEL.id, stayDate);
    expect(reloadedState).not.toBeNull();
    expect(reloadedState?.availableRooms).toBe(16);
    expect(reloadedState?.roomsSold).toBe(29);
    expect(reloadedState?.occupancyPercent).toBe(64.44);
    expect(reloadedState?.lastPickupDelta).toBe(4);
    expect(reloadedState?.pickupCumulative).toBe(9);
    expect(reloadedState?.leadTimeDaysAvg).toBe(14);
    expect(getDailyInventoryHistoryForDate(TEST_HOTEL.id, stayDate)).toHaveLength(2);
    expect(getInventoryDataSignature(TEST_HOTEL.id)).not.toBe(sigBeforeReload);
  });

  it('rejette les valeurs invalides, gère les erreurs réseau Supabase avec retry et rollback transactionnel sur erreur d’historique', async () => {
    const stayDate = addDaysFromToday(8);

    // 1. Validation stricte des saisies invalides
    const badDate = await updateManualAvailableRooms({
      hotel: TEST_HOTEL,
      stayDate: '2026/11/20',
      newAvailableRooms: 10,
      actorEmail: 'rm@flowtym.com',
    });
    expect(badDate.success).toBe(false);

    const badFloat = await updateManualAvailableRooms({
      hotel: TEST_HOTEL,
      stayDate,
      newAvailableRooms: 12.5,
      actorEmail: 'rm@flowtym.com',
    });
    expect(badFloat.success).toBe(false);

    const negative = await updateManualAvailableRooms({
      hotel: TEST_HOTEL,
      stayDate,
      newAvailableRooms: -1,
      actorEmail: 'rm@flowtym.com',
    });
    expect(negative.success).toBe(false);

    const overCapacity = await updateManualAvailableRooms({
      hotel: TEST_HOTEL,
      stayDate,
      newAvailableRooms: 46,
      actorEmail: 'rm@flowtym.com',
    });
    expect(overCapacity.success).toBe(false);
    expect(mockDb.states.size).toBe(0);

    // 2. Véritable erreur Supabase (ex: RLS refusée 42501) : ne doit JAMAIS marquer la donnée comme enregistrée
    mockDb.stateUpsertError = {
      message: 'new row violates row-level security policy for table "daily_inventory_states"',
      code: '42501',
    };
    const failRls = await updateManualAvailableRooms({
      hotel: TEST_HOTEL,
      stayDate,
      newAvailableRooms: 12,
      currentVisibleAvailableRooms: 15,
      actorEmail: 'rm@flowtym.com',
    });
    expect(failRls.success).toBe(false);
    expect(failRls.tableMissing).toBe(false);
    expect(getDailyInventoryState(TEST_HOTEL.id, stayDate)).toBeNull();

    // 3. Nouvel essai immédiat après résolution de l’erreur : réussit avec Pickup intact (+3)
    mockDb.stateUpsertError = null;
    const retryOk = await updateManualAvailableRooms({
      hotel: TEST_HOTEL,
      stayDate,
      newAvailableRooms: 12,
      currentVisibleAvailableRooms: 15,
      actorEmail: 'rm@flowtym.com',
    });
    expect(retryOk.success).toBe(true);
    expect(retryOk.storageMode).toBe('supabase');
    expect(retryOk.state?.availableRooms).toBe(12);
    expect(retryOk.historyEntry?.pickupDelta).toBe(3);

    // 4. Échec sur l’insertion d’historique : rollback best-effort de daily_inventory_states vers 12
    mockDb.historyInsertError = { message: 'Simulated RLS failure on daily_inventory_history' };
    const failHist = await updateManualAvailableRooms({
      hotel: TEST_HOTEL,
      stayDate,
      newAvailableRooms: 9,
      actorEmail: 'rm@flowtym.com',
    });
    expect(failHist.success).toBe(false);
    // La base et le cache restent cohérents à 12 chambres
    expect(mockDb.states.get(`${TEST_HOTEL.id}::${stayDate}`)?.available_rooms).toBe(12);
    expect(getDailyInventoryState(TEST_HOTEL.id, stayDate)?.availableRooms).toBe(12);
  });

  it('bascule sans blocage en persistance locale si Migration 09 est absente (PGRST205), survit au rechargement et synchronise automatiquement vers Supabase dès que les tables existent', async () => {
    const stayDate = addDaysFromToday(1); // ex. 2026-11-21

    // Simuler l'erreur exacte de la capture utilisateur : PGRST205 schema cache
    const pgrst205Error = {
      message: "Could not find the table 'public.daily_inventory_states' in the schema cache",
      code: 'PGRST205',
    };
    mockDb.fetchError = pgrst205Error;
    mockDb.stateUpsertError = pgrst205Error;

    // 1. Hydratation initiale ne bloque pas
    const initHydrate = await hydrateInventoryAvailabilityFromSupabase(TEST_HOTEL.id);
    expect(initHydrate.ok).toBe(true);
    expect(initHydrate.tableMissing).toBe(true);
    expect(initHydrate.storageMode).toBe('local_fallback');

    // 2. Saisie directe de 22 chambres disponibles (baseline 45 -> 22 => Pickup +23) puis 18 (22 -> 18 => Pickup +4)
    const save1 = await updateManualAvailableRooms({
      hotel: TEST_HOTEL,
      stayDate,
      newAvailableRooms: 22,
      actorEmail: 'WaliLarabi@gmail.com',
    });
    expect(save1.success).toBe(true);
    expect(save1.storageMode).toBe('local_fallback');
    expect(save1.tableMissing).toBe(true);
    expect(save1.state?.availableRooms).toBe(22);
    expect(save1.state?.roomsSold).toBe(23);
    expect(save1.state?.lastPickupDelta).toBe(23);

    const save2 = await updateManualAvailableRooms({
      hotel: TEST_HOTEL,
      stayDate,
      newAvailableRooms: 18,
      actorEmail: 'WaliLarabi@gmail.com',
    });
    expect(save2.success).toBe(true);
    expect(save2.storageMode).toBe('local_fallback');
    expect(save2.state?.availableRooms).toBe(18);
    expect(save2.state?.roomsSold).toBe(27);
    expect(save2.state?.occupancyPercent).toBe(60);
    expect(save2.state?.lastPickupDelta).toBe(4);
    expect(save2.state?.pickupCumulative).toBe(27);

    // 3. Rechargement simulé tant que Migration 09 est toujours absente : données restaurées
    resetInventoryAvailabilityCache(TEST_HOTEL.id);
    const reloadedFallback = await hydrateInventoryAvailabilityFromSupabase(TEST_HOTEL.id);
    expect(reloadedFallback.ok).toBe(true);
    expect(reloadedFallback.storageMode).toBe('local_fallback');
    expect(getDailyInventoryState(TEST_HOTEL.id, stayDate)?.availableRooms).toBe(18);
    expect(getDailyInventoryHistoryForDate(TEST_HOTEL.id, stayDate)).toHaveLength(2);

    // 4. L'utilisateur exécute enfin Migration 09 dans Supabase -> clic sur "Vérifier & Synchroniser"
    mockDb.fetchError = null;
    mockDb.stateUpsertError = null;
    const syncRes = await syncPendingInventoryFallbackToSupabase(TEST_HOTEL.id);
    expect(syncRes.ok).toBe(true);
    expect(syncRes.tableMissing).toBe(false);
    expect(syncRes.syncedCount).toBe(2);

    // Les deux tables Supabase contiennent désormais l'état final (18 ch.) et tout l'historique chronologique (2 entrées)
    expect(mockDb.states.get(`${TEST_HOTEL.id}::${stayDate}`)?.available_rooms).toBe(18);
    expect(mockDb.history).toHaveLength(2);
    expect(mockDb.history.map((h) => `${h.previous_available}->${h.new_available}`)).toEqual([
      '45->22',
      '22->18',
    ]);
  });

  it('bloque les doubles soumissions concurrentes sur la même date et empêche le rollback Realtime sur snapshot périmé', async () => {
    const stayDate = addDaysFromToday(12);
    mockDb.stateUpsertDelayMs = 40;

    // Lancer 2 sauvegardes simultanées pour la même date (ex. double Enter / Blur+Enter)
    const p1 = updateManualAvailableRooms({
      hotel: TEST_HOTEL,
      stayDate,
      newAvailableRooms: 18,
      currentVisibleAvailableRooms: 25,
      actorEmail: 'rm@flowtym.com',
    });
    // Laisser hydrate initial terminer si besoin puis vérifier in-flight
    await new Promise((r) => setTimeout(r, 5));
    const p2 = updateManualAvailableRooms({
      hotel: TEST_HOTEL,
      stayDate,
      newAvailableRooms: 10,
      currentVisibleAvailableRooms: 25,
      actorEmail: 'rm@flowtym.com',
    });

    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1.success).toBe(true);
    expect(r2.success).toBe(false);
    expect(r2.inFlight).toBe(true);
    expect(getDailyInventoryState(TEST_HOTEL.id, stayDate)?.availableRooms).toBe(18);
    expect(mockDb.history).toHaveLength(1);

    // Simuler une réponse d’hydratation périmée (ex: Realtime lisant un ancien état = 25) dans les 2.5s post-commit
    mockDb.stateUpsertDelayMs = 0;
    mockDb.staleFetchStatesOverride = [
      {
        external_hotel_id: TEST_HOTEL.id,
        stay_date: stayDate,
        total_rooms: 45,
        available_rooms: 25,
        previous_available_rooms: null,
        rooms_sold: 20,
        occupancy_percent: 44.44,
        last_pickup_delta: 0,
        pickup_1d: 0,
        pickup_3d: 0,
        pickup_7d: 0,
        pickup_14d: 0,
        pickup_30d: 0,
        pickup_cumulative: 0,
        lead_time_days_avg: null,
        last_source: 'manual',
        last_manual_edit_at: null,
        updated_by: 'stale',
        updated_at: new Date(Date.now() - 60000).toISOString(),
      },
    ];
    await hydrateInventoryAvailabilityFromSupabase(TEST_HOTEL.id);
    // La garde anti-rollback conserve impérativement la valeur locale validée (18 ch.)
    expect(getDailyInventoryState(TEST_HOTEL.id, stayDate)?.availableRooms).toBe(18);
  });

  it('propage immédiatement la modification aux modules Pricing Intelligent, Planning Tarifaire, Performance Unifiée et Rapports', async () => {
    const stayDate = addDaysFromToday(4);

    // 1. Créer une première disponibilité réelle pour cette date (35 -> 30, +5 pickup)
    const initRes = await updateManualAvailableRooms({
      hotel: TEST_HOTEL,
      stayDate,
      newAvailableRooms: 30,
      currentVisibleAvailableRooms: 35,
      actorEmail: 'rm@flowtym.com',
    });
    expect(initRes.success).toBe(true);

    // Pré-initialiser le planning tarifaire avec des données réelles existantes
    const initialCells = getRatePlanningCells(TEST_HOTEL);
    expect(initialCells.length).toBeGreaterThan(0);

    // 2. Modifier manuellement la disponibilité : 30 -> 9 chambres disponibles (+21 pickup, cumulé +26, 80% TO)
    const editRes = await updateManualAvailableRooms({
      hotel: TEST_HOTEL,
      stayDate,
      newAvailableRooms: 9,
      actorEmail: 'rm@flowtym.com',
    });
    expect(editRes.success).toBe(true);

    // Propager vers le Planning Tarifaire (comme le fait commitInlineAvailability)
    await syncInventoryAvailabilityToPlanning(
      TEST_HOTEL,
      stayDate,
      editRes.state!.availableRooms,
      editRes.state!.totalRooms
    );

    // 1. Pricing Intelligent (recalculateHotelRateIntelligence & getRateIntelligenceRecords)
    const intelRecords = recalculateHotelRateIntelligence(TEST_HOTEL, [], false);
    const dayIntel = intelRecords.find((r) => r.dateStr === stayDate);
    expect(dayIntel).toBeDefined();
    expect(dayIntel?.hasInternalPmsData).toBe(true);
    expect(dayIntel?.remainingRooms).toBe(9);
    expect(dayIntel?.roomsSoldOtb).toBe(36); // 45 - 9
    expect(dayIntel?.occupancyPercent).toBe(80); // 36 / 45
    expect(dayIntel?.lastPickupDelta).toBe(21);
    expect(dayIntel?.pickup24h).toBe(26); // 35 -> 9 = +26
    expect(dayIntel?.leadTimeDaysAvg).toBe(4);
    expect(dayIntel?.inventoryHistoryCount).toBe(2);

    // 2. Planning Tarifaire : la somme des disponibilités par catégorie sur stayDate doit refléter 9
    const updatedCells = getRatePlanningCells(TEST_HOTEL);
    const cellsForDate = updatedCells.filter((c) => c.stayDate === stayDate);
    const byRoomType = new Map<string, number>();
    cellsForDate.forEach((c) => byRoomType.set(c.roomTypeCode, c.inventoryAvailable));
    const totalAllocatedInPlanning = Array.from(byRoomType.values()).reduce((a, b) => a + b, 0);
    expect(totalAllocatedInPlanning).toBe(9);

    // 3. Moteur central unifié (Flowboard / Rapports)
    const unified = buildUnifiedHotelPerformance(TEST_HOTEL, [], 30);
    const perfRow = unified.dailyRows.find((r) => r.dateStr === stayDate);
    expect(perfRow).toBeDefined();
    expect(perfRow?.hasRealInventoryData).toBe(true);
    expect(perfRow?.roomsAvailable).toBe(9);
    expect(perfRow?.roomsSold).toBe(36);
    expect(perfRow?.occupancyPct).toBe(80);
    expect(perfRow?.pickup24h).toBe(26);
    expect(perfRow?.leadTimeDaysAvg).toBe(4);

    // 4. Synthèse Pickup & Lead Time (Rapports & Prévisions)
    const pickupSummary = getHotelPickupHorizonSummary(TEST_HOTEL.id, TEST_HOTEL.roomCount);
    expect(pickupSummary.hasRealHistory).toBe(true);
    expect(pickupSummary.pickup1d).toBe(26);
    expect(pickupSummary.pickup7d).toBe(26);
    expect(pickupSummary.avgLeadTimeDays).toBe(4);
  });
});
