/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * FLOWTYM RMS — SERVICE CENTRALISÉ DE GESTION & HISTORISATION DES DISPONIBILITÉS
 * - Source de vérité persistée dans Supabase (`daily_inventory_states` + `daily_inventory_history`)
 * - Modification manuelle jour par jour des chambres disponibles à la vente (0 .. totalRooms)
 * - Calcul automatique du Pickup signé (baisse de dispo = +, hausse de dispo = -)
 * - Calcul automatique du Lead Time exact (date de séjour - date de modification en jours)
 * - Calcul automatique des horizons Pickup (J-1, J-3, J-7, J-14, J-30, cumulé)
 * - Protection stricte contre la double comptabilisation lors des synchronisations D-EDGE
 */

import { Hotel } from '../types';
import { getHotelRMSConfig } from './rmsSettingsService';
import { getOperationalRecordForDate } from './operationalDataRepository';
import { isSupabaseConfigured } from './supabaseClient';
import {
  DailyInventoryHistorySupabaseRow,
  DailyInventoryStateSupabaseRow,
  InventoryChangeSource,
  fetchDailyInventoryFromSupabase,
  upsertDailyInventoryAvailabilityToSupabase,
} from './supabaseDataService';

export type { InventoryChangeSource };
export type InventoryStorageMode = 'supabase' | 'local_fallback';

export type LeadTimeMajorityBucket =
  | '0-3j'
  | '4-7j'
  | '8-14j'
  | '15-30j'
  | '31-60j'
  | '61-90j'
  | '>90j';

export interface LeadTimeDistributionStats {
  bucket0to3: number;
  bucket4to7: number;
  bucket8to14: number;
  bucket15to30: number;
  bucket31to60: number;
  bucket61to90: number;
  bucketOver90: number;
}

export interface DailyInventoryState {
  hotelId: string;
  stayDate: string;
  totalRooms: number;
  availableRooms: number;
  previousAvailableRooms: number | null;
  roomsSold: number;
  occupancyPercent: number;
  lastPickupDelta: number;
  pickup1d: number;
  pickup3d: number;
  pickup7d: number;
  pickup14d: number;
  pickup30d: number;
  pickupCumulative: number;
  leadTimeDaysAvg: number | null;
  leadTimeDaysMedian: number | null;
  leadTimeMajorityBucket: LeadTimeMajorityBucket | null;
  leadTimeDistribution: LeadTimeDistributionStats;
  lastSource: InventoryChangeSource;
  lastManualEditAt: string | null;
  lastDedgeSyncedAvailable: number | null;
  lastDedgeSyncAt: string | null;
  updatedBy: string;
  updatedAt: string;
}

export interface DailyInventoryHistoryEntry {
  id: string;
  hotelId: string;
  stayDate: string;
  previousAvailable: number;
  newAvailable: number;
  pickupDelta: number;
  totalRooms: number;
  roomsSoldAfter: number;
  occupancyAfter: number;
  leadTimeDays: number;
  source: InventoryChangeSource;
  actorEmail: string;
  note?: string;
  externalSyncId?: string;
  createdAt: string;
}

export interface PickupHorizonBreakdownRow {
  horizonKey: '1d' | '3d' | '7d' | '14d' | '30d' | '60d' | '90d';
  label: string;
  days: number;
  netPickupRooms: number;
  avgOtbRooms: number;
  occupancySharePct: number;
  eventsCount: number;
  avgLeadTimeDays: number | null;
}

export interface HotelPickupHorizonSummary {
  hasRealHistory: boolean;
  totalTrackedDates: number;
  totalHistoryEvents: number;
  pickup1d: number;
  pickup3d: number;
  pickup7d: number;
  pickup14d: number;
  pickup30d: number;
  avgLeadTimeDays: number | null;
  bookingVelocityPerDay: number;
  rows: PickupHorizonBreakdownRow[];
}

const stateCache = new Map<string, Map<string, DailyInventoryState>>();
const historyCache = new Map<string, DailyInventoryHistoryEntry[]>();
const hydratedHotels = new Set<string>();
const hydrationStatusByHotel = new Map<
  string,
  {
    ok: boolean;
    error?: string;
    tableMissing?: boolean;
    storageMode?: InventoryStorageMode;
    fallbackPendingCount?: number;
    syncedAt?: string;
  }
>();
const inFlightSaveKeys = new Set<string>();
const recentlyCommittedMs = new Map<string, number>();
let inventoryMutationSeq = 0;

const FALLBACK_STATES_KEY_PREFIX = 'flowtym_inv_fallback_states_v1_';
const FALLBACK_HISTORY_KEY_PREFIX = 'flowtym_inv_fallback_history_v1_';

interface FallbackInventoryBucket {
  states: Record<string, DailyInventoryStateSupabaseRow>;
  history: DailyInventoryHistorySupabaseRow[];
}

// Fallback mémoire pour l'environnement Node/Vitest (où localStorage est absent)
const nodeFallbackStore = new Map<string, FallbackInventoryBucket>();

function hasLocalStorage(): boolean {
  try {
    return typeof localStorage !== 'undefined' && typeof localStorage.getItem === 'function';
  } catch {
    return false;
  }
}

function readLocalFallbackBucket(hotelId: string): FallbackInventoryBucket {
  if (hasLocalStorage()) {
    try {
      const rawStates = localStorage.getItem(`${FALLBACK_STATES_KEY_PREFIX}${hotelId}`);
      const rawHist = localStorage.getItem(`${FALLBACK_HISTORY_KEY_PREFIX}${hotelId}`);
      const parsedStates = rawStates ? JSON.parse(rawStates) : {};
      const parsedHist = rawHist ? JSON.parse(rawHist) : [];
      return {
        states: parsedStates && typeof parsedStates === 'object' ? parsedStates : {},
        history: Array.isArray(parsedHist) ? parsedHist : [],
      };
    } catch {
      return { states: {}, history: [] };
    }
  }
  const existing = nodeFallbackStore.get(hotelId);
  if (!existing) return { states: {}, history: [] };
  return {
    states: { ...existing.states },
    history: [...existing.history],
  };
}

function writeLocalFallbackBucket(hotelId: string, bucket: FallbackInventoryBucket): void {
  const cappedHistory = bucket.history.slice(0, 4000);
  if (hasLocalStorage()) {
    try {
      if (Object.keys(bucket.states).length === 0 && cappedHistory.length === 0) {
        localStorage.removeItem(`${FALLBACK_STATES_KEY_PREFIX}${hotelId}`);
        localStorage.removeItem(`${FALLBACK_HISTORY_KEY_PREFIX}${hotelId}`);
      } else {
        localStorage.setItem(`${FALLBACK_STATES_KEY_PREFIX}${hotelId}`, JSON.stringify(bucket.states));
        localStorage.setItem(`${FALLBACK_HISTORY_KEY_PREFIX}${hotelId}`, JSON.stringify(cappedHistory));
      }
      return;
    } catch {
      // ignore quota/private-mode errors and fall through to memory backup
    }
  }
  if (Object.keys(bucket.states).length === 0 && cappedHistory.length === 0) {
    nodeFallbackStore.delete(hotelId);
  } else {
    nodeFallbackStore.set(hotelId, {
      states: { ...bucket.states },
      history: [...cappedHistory],
    });
  }
}

// Mémoire des hôtels ayant eu au moins une écriture de secours serveur durant la session
const hotelsWithServerFallback = new Set<string>();

async function fetchServerFallbackBucket(hotelId: string): Promise<FallbackInventoryBucket> {
  if (typeof window === 'undefined' || typeof fetch !== 'function') {
    return { states: {}, history: [] };
  }
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? window.setTimeout(() => controller.abort(), 800) : null;
  try {
    const resp = await fetch(`/api/inventory-availability/${encodeURIComponent(hotelId)}`, {
      method: 'GET',
      signal: controller?.signal,
    });
    if (!resp.ok) return { states: {}, history: [] };
    const data = await resp.json();
    const statesRecord: Record<string, DailyInventoryStateSupabaseRow> = {};
    if (Array.isArray(data?.states)) {
      for (const s of data.states) {
        if (s?.stay_date) statesRecord[String(s.stay_date)] = s;
      }
    }
    const historyArr: DailyInventoryHistorySupabaseRow[] = Array.isArray(data?.history)
      ? data.history
      : [];
    if (Object.keys(statesRecord).length > 0 || historyArr.length > 0) {
      hotelsWithServerFallback.add(hotelId);
    }
    return { states: statesRecord, history: historyArr };
  } catch {
    return { states: {}, history: [] };
  } finally {
    if (timer !== null) window.clearTimeout(timer);
  }
}

function mergeFallbackBuckets(
  localBucket: FallbackInventoryBucket,
  serverBucket: FallbackInventoryBucket
): FallbackInventoryBucket {
  const mergedStates: Record<string, DailyInventoryStateSupabaseRow> = { ...serverBucket.states };
  for (const [stayDate, localState] of Object.entries(localBucket.states)) {
    const srvState = mergedStates[stayDate];
    if (!srvState) {
      mergedStates[stayDate] = localState;
    } else {
      const localTs = Date.parse(localState.updated_at || '') || 0;
      const srvTs = Date.parse(srvState.updated_at || '') || 0;
      if (localTs >= srvTs) {
        mergedStates[stayDate] = localState;
      }
    }
  }

  const seenHistKeys = new Set<string>();
  const mergedHistory: DailyInventoryHistorySupabaseRow[] = [];
  for (const h of [...localBucket.history, ...serverBucket.history]) {
    const dedupeKey = h.id || `${h.stay_date}::${h.created_at}::${h.new_available}`;
    if (seenHistKeys.has(dedupeKey)) continue;
    seenHistKeys.add(dedupeKey);
    mergedHistory.push(h);
  }
  mergedHistory.sort((a, b) => Date.parse(b.created_at || '') - Date.parse(a.created_at || ''));
  return { states: mergedStates, history: mergedHistory };
}

async function persistFallbackRecord(params: {
  hotelId: string;
  state: DailyInventoryStateSupabaseRow;
  historyEntry?: DailyInventoryHistorySupabaseRow;
}): Promise<void> {
  const { hotelId, state, historyEntry } = params;
  const bucket = readLocalFallbackBucket(hotelId);
  bucket.states[state.stay_date] = { ...state };
  if (historyEntry) {
    bucket.history = [historyEntry, ...bucket.history];
  }
  writeLocalFallbackBucket(hotelId, bucket);
  hotelsWithServerFallback.add(hotelId);

  if (typeof window !== 'undefined' && typeof fetch === 'function') {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? window.setTimeout(() => controller.abort(), 600) : null;
    try {
      await fetch('/api/inventory-availability/upsert', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ hotelId, state, historyEntry }),
        keepalive: true,
        signal: controller?.signal,
      });
    } catch {
      // localStorage déjà écrit : aucune perte de donnée si le serveur redémarre
    } finally {
      if (timer !== null) window.clearTimeout(timer);
    }
  }
}

async function clearFallbackDates(hotelId: string, stayDates?: string[]): Promise<void> {
  const bucket = readLocalFallbackBucket(hotelId);
  let hadLocalMatch = false;

  if (!stayDates || stayDates.length === 0) {
    hadLocalMatch = Object.keys(bucket.states).length > 0 || bucket.history.length > 0;
    if (hadLocalMatch) {
      writeLocalFallbackBucket(hotelId, { states: {}, history: [] });
    }
  } else {
    const dateSet = new Set(stayDates);
    for (const d of dateSet) {
      if (bucket.states[d]) {
        delete bucket.states[d];
        hadLocalMatch = true;
      }
    }
    const prevLen = bucket.history.length;
    bucket.history = bucket.history.filter((h) => !dateSet.has(h.stay_date));
    if (bucket.history.length !== prevLen) {
      hadLocalMatch = true;
    }
    if (hadLocalMatch) {
      writeLocalFallbackBucket(hotelId, bucket);
    }
  }

  // Ne jamais déclencher d'appel réseau bloquant s'il n'y avait aucune donnée de secours à purger
  const needsServerClear = hadLocalMatch || hotelsWithServerFallback.has(hotelId);
  if (!needsServerClear) {
    return;
  }
  if (!stayDates || stayDates.length === 0 || Object.keys(bucket.states).length === 0) {
    hotelsWithServerFallback.delete(hotelId);
  }

  if (typeof window !== 'undefined' && typeof fetch === 'function') {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? window.setTimeout(() => controller.abort(), 400) : null;
    try {
      await fetch('/api/inventory-availability/clear', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ hotelId, stayDates }),
        keepalive: true,
        signal: controller?.signal,
      });
    } catch {
      // ignore network cleanup errors
    } finally {
      if (timer !== null) window.clearTimeout(timer);
    }
  }
}

export function clearInventoryFallbackStore(hotelId?: string): void {
  if (hotelId) {
    hotelsWithServerFallback.delete(hotelId);
    writeLocalFallbackBucket(hotelId, { states: {}, history: [] });
    return;
  }
  hotelsWithServerFallback.clear();
  nodeFallbackStore.clear();
  if (hasLocalStorage()) {
    try {
      const toRemove: string[] = [];
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (
          key &&
          (key.startsWith(FALLBACK_STATES_KEY_PREFIX) || key.startsWith(FALLBACK_HISTORY_KEY_PREFIX))
        ) {
          toRemove.push(key);
        }
      }
      toRemove.forEach((k) => localStorage.removeItem(k));
    } catch {
      // ignore
    }
  }
}

export function resetInventoryAvailabilityCache(hotelId?: string): void {
  if (hotelId) {
    stateCache.delete(hotelId);
    historyCache.delete(hotelId);
    hydratedHotels.delete(hotelId);
    hydrationStatusByHotel.delete(hotelId);
    for (const k of Array.from(inFlightSaveKeys)) {
      if (k.startsWith(`${hotelId}::`)) inFlightSaveKeys.delete(k);
    }
    for (const k of Array.from(recentlyCommittedMs.keys())) {
      if (k.startsWith(`${hotelId}::`)) recentlyCommittedMs.delete(k);
    }
  } else {
    stateCache.clear();
    historyCache.clear();
    hydratedHotels.clear();
    hydrationStatusByHotel.clear();
    inFlightSaveKeys.clear();
    recentlyCommittedMs.clear();
  }
  inventoryMutationSeq += 1;
}

function getHotelStateMap(hotelId: string): Map<string, DailyInventoryState> {
  let map = stateCache.get(hotelId);
  if (!map) {
    map = new Map<string, DailyInventoryState>();
    stateCache.set(hotelId, map);
  }
  return map;
}

function getHotelHistoryList(hotelId: string): DailyInventoryHistoryEntry[] {
  let list = historyCache.get(hotelId);
  if (!list) {
    list = [];
    historyCache.set(hotelId, list);
  }
  return list;
}

function parseDateUtcMs(dateStr: string): number {
  const [y, m, d] = dateStr.split('-').map((n) => parseInt(n, 10));
  if (!y || !m || !d) return Date.now();
  return Date.UTC(y, m - 1, d);
}

/**
 * Calcule le Lead Time exact en jours entre la date de modification (UTC date) et la date de séjour.
 */
export function computeLeadTimeDays(stayDate: string, modifiedAtIso: string = new Date().toISOString()): number {
  const stayMs = parseDateUtcMs(stayDate);
  const modDate = new Date(modifiedAtIso);
  const modDayUtcMs = Number.isNaN(modDate.getTime())
    ? Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), new Date().getUTCDate())
    : Date.UTC(modDate.getUTCFullYear(), modDate.getUTCMonth(), modDate.getUTCDate());
  return Math.max(0, Math.round((stayMs - modDayUtcMs) / 86400000));
}

export function classifyLeadTimeBucket(days: number): LeadTimeMajorityBucket {
  if (days <= 3) return '0-3j';
  if (days <= 7) return '4-7j';
  if (days <= 14) return '8-14j';
  if (days <= 30) return '15-30j';
  if (days <= 60) return '31-60j';
  if (days <= 90) return '61-90j';
  return '>90j';
}

export function computeLeadTimeStatsFromHistory(
  entries: DailyInventoryHistoryEntry[]
): {
  avg: number | null;
  median: number | null;
  majorityBucket: LeadTimeMajorityBucket | null;
  distribution: LeadTimeDistributionStats;
} {
  const dist: LeadTimeDistributionStats = {
    bucket0to3: 0,
    bucket4to7: 0,
    bucket8to14: 0,
    bucket15to30: 0,
    bucket31to60: 0,
    bucket61to90: 0,
    bucketOver90: 0,
  };

  if (entries.length === 0) {
    return { avg: null, median: null, majorityBucket: null, distribution: dist };
  }

  // Privilégier les événements de prise de réservation (pickupDelta > 0) pondérés par le volume
  const positiveSamples: number[] = [];
  for (const e of entries) {
    const lt = Math.max(0, Math.round(e.leadTimeDays));
    if (e.pickupDelta > 0) {
      const weight = Math.min(200, Math.max(1, e.pickupDelta));
      for (let i = 0; i < weight; i++) positiveSamples.push(lt);
    }
  }

  const samples =
    positiveSamples.length > 0
      ? positiveSamples
      : entries.map((e) => Math.max(0, Math.round(e.leadTimeDays)));

  const sorted = [...samples].sort((a, b) => a - b);
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  const avg = Math.round((sum / sorted.length) * 10) / 10;
  const mid = Math.floor(sorted.length / 2);
  const median =
    sorted.length % 2 !== 0
      ? sorted[mid]
      : Math.round(((sorted[mid - 1] + sorted[mid]) / 2) * 10) / 10;

  const bucketCounts: Record<LeadTimeMajorityBucket, number> = {
    '0-3j': 0,
    '4-7j': 0,
    '8-14j': 0,
    '15-30j': 0,
    '31-60j': 0,
    '61-90j': 0,
    '>90j': 0,
  };

  for (const lt of sorted) {
    const b = classifyLeadTimeBucket(lt);
    bucketCounts[b] += 1;
  }

  const total = sorted.length;
  dist.bucket0to3 = Math.round((bucketCounts['0-3j'] / total) * 100);
  dist.bucket4to7 = Math.round((bucketCounts['4-7j'] / total) * 100);
  dist.bucket8to14 = Math.round((bucketCounts['8-14j'] / total) * 100);
  dist.bucket15to30 = Math.round((bucketCounts['15-30j'] / total) * 100);
  dist.bucket31to60 = Math.round((bucketCounts['31-60j'] / total) * 100);
  dist.bucket61to90 = Math.round((bucketCounts['61-90j'] / total) * 100);
  dist.bucketOver90 = Math.round((bucketCounts['>90j'] / total) * 100);

  let majorityBucket: LeadTimeMajorityBucket = '0-3j';
  let bestCount = -1;
  (Object.keys(bucketCounts) as LeadTimeMajorityBucket[]).forEach((b) => {
    if (bucketCounts[b] > bestCount) {
      bestCount = bucketCounts[b];
      majorityBucket = b;
    }
  });

  return { avg, median, majorityBucket, distribution: dist };
}

/**
 * Calcule le Pickup sur N jours glissants (J-1, J-3, J-7, J-14, J-30) et cumulé
 * à partir de l'historique horodaté immuable pour une date de séjour.
 */
export function computePickupHorizonsFromHistory(
  currentAvailable: number,
  chronologicalEntries: DailyInventoryHistoryEntry[],
  referenceNowMs: number = Date.now()
): {
  pickup1d: number;
  pickup3d: number;
  pickup7d: number;
  pickup14d: number;
  pickup30d: number;
  pickupCumulative: number;
} {
  if (chronologicalEntries.length === 0) {
    return {
      pickup1d: 0,
      pickup3d: 0,
      pickup7d: 0,
      pickup14d: 0,
      pickup30d: 0,
      pickupCumulative: 0,
    };
  }

  const sorted = [...chronologicalEntries]
    .reverse()
    .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));

  const calcHorizon = (days: number): number => {
    const cutoffMs = referenceNowMs - days * 86400000;
    let baselineBeforeCutoff: number | null = null;
    for (const entry of sorted) {
      const ts = Date.parse(entry.createdAt);
      if (ts <= cutoffMs) {
        baselineBeforeCutoff = entry.newAvailable;
      } else {
        if (baselineBeforeCutoff === null) {
          baselineBeforeCutoff = entry.previousAvailable;
        }
        break;
      }
    }
    if (baselineBeforeCutoff === null) return 0;
    return baselineBeforeCutoff - currentAvailable;
  };

  return {
    pickup1d: calcHorizon(1),
    pickup3d: calcHorizon(3),
    pickup7d: calcHorizon(7),
    pickup14d: calcHorizon(14),
    pickup30d: calcHorizon(30),
    pickupCumulative: sorted[0].previousAvailable - currentAvailable,
  };
}

function resolveHotelCapacitySafe(hotel: Hotel): number {
  const cfg = getHotelRMSConfig(hotel);
  const typoSum = cfg.roomTypologies?.reduce((s, t) => s + (Number(t.totalRooms) || 0), 0) || 0;
  if (typoSum > 0) return typoSum;
  return Math.max(1, hotel.roomCount || 45);
}

function buildStateFromRows(
  row: DailyInventoryStateSupabaseRow,
  entriesForDate: DailyInventoryHistoryEntry[]
): DailyInventoryState {
  const lt = computeLeadTimeStatsFromHistory(entriesForDate);
  const computedHorizons =
    entriesForDate.length > 0
      ? computePickupHorizonsFromHistory(row.available_rooms, entriesForDate)
      : {
          pickup1d: row.pickup_1d,
          pickup3d: row.pickup_3d,
          pickup7d: row.pickup_7d,
          pickup14d: row.pickup_14d,
          pickup30d: row.pickup_30d,
          pickupCumulative: row.pickup_cumulative,
        };

  return {
    hotelId: row.external_hotel_id,
    stayDate: row.stay_date,
    totalRooms: row.total_rooms,
    availableRooms: row.available_rooms,
    previousAvailableRooms: row.previous_available_rooms,
    roomsSold: row.rooms_sold,
    occupancyPercent: row.occupancy_percent,
    lastPickupDelta: row.last_pickup_delta,
    pickup1d: computedHorizons.pickup1d,
    pickup3d: computedHorizons.pickup3d,
    pickup7d: computedHorizons.pickup7d,
    pickup14d: computedHorizons.pickup14d,
    pickup30d: computedHorizons.pickup30d,
    pickupCumulative: computedHorizons.pickupCumulative,
    leadTimeDaysAvg: lt.avg ?? row.lead_time_days_avg,
    leadTimeDaysMedian: lt.median,
    leadTimeMajorityBucket: lt.majorityBucket,
    leadTimeDistribution: lt.distribution,
    lastSource: row.last_source,
    lastManualEditAt: row.last_manual_edit_at,
    lastDedgeSyncedAvailable: row.last_dedge_synced_available,
    lastDedgeSyncAt: row.last_dedge_sync_at,
    updatedBy: row.updated_by,
    updatedAt: row.updated_at || new Date().toISOString(),
  };
}

function emitInventoryUpdateEvent(hotelId: string, reason: string): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(
    new CustomEvent('flowtym:rms-data-updated', {
      detail: {
        hotelId,
        domain: 'inventory',
        reason,
        timestamp: new Date().toISOString(),
      },
    })
  );
}

function applyHydratedRowsToCache(params: {
  hotelId: string;
  reqStartedMs: number;
  states: DailyInventoryStateSupabaseRow[];
  history: DailyInventoryHistorySupabaseRow[];
  storageMode: InventoryStorageMode;
  tableMissing?: boolean;
  error?: string;
  fallbackPendingCount?: number;
  emitReason: string;
}): { count: number } {
  const {
    hotelId,
    reqStartedMs,
    states,
    history,
    storageMode,
    tableMissing,
    error,
    fallbackPendingCount = 0,
    emitReason,
  } = params;

  const remoteHistoryEntries: DailyInventoryHistoryEntry[] = history.map((h) => ({
    id: h.id || `hist-${h.stay_date}-${h.created_at}`,
    hotelId: h.external_hotel_id,
    stayDate: h.stay_date,
    previousAvailable: h.previous_available,
    newAvailable: h.new_available,
    pickupDelta: h.pickup_delta,
    totalRooms: h.total_rooms,
    roomsSoldAfter: h.rooms_sold_after,
    occupancyAfter: h.occupancy_after,
    leadTimeDays: h.lead_time_days,
    source: h.source,
    actorEmail: h.actor_email,
    note: h.note || undefined,
    externalSyncId: h.external_sync_id || undefined,
    createdAt: h.created_at || new Date().toISOString(),
  }));

  const prevStateMap = getHotelStateMap(hotelId);
  const prevHistoryList = getHotelHistoryList(hotelId);

  const histByDate = new Map<string, DailyInventoryHistoryEntry[]>();
  for (const entry of remoteHistoryEntries) {
    const arr = histByDate.get(entry.stayDate) || [];
    arr.push(entry);
    histByDate.set(entry.stayDate, arr);
  }

  const nextStateMap = new Map<string, DailyInventoryState>();
  const protectedDates = new Set<string>();

  for (const row of states) {
    const lockKey = `${hotelId}::${row.stay_date}`;
    const localState = prevStateMap.get(row.stay_date);
    const lastCommit = recentlyCommittedMs.get(lockKey) ?? 0;
    const isProtected =
      inFlightSaveKeys.has(lockKey) ||
      lastCommit >= reqStartedMs ||
      (Date.now() - lastCommit < 2500 && localState !== undefined);

    if (isProtected && localState) {
      nextStateMap.set(row.stay_date, localState);
      protectedDates.add(row.stay_date);
      continue;
    }

    if (localState && row.updated_at && Date.parse(localState.updatedAt) > Date.parse(row.updated_at)) {
      nextStateMap.set(row.stay_date, localState);
      protectedDates.add(row.stay_date);
      continue;
    }

    const entriesForDate = histByDate.get(row.stay_date) || [];
    nextStateMap.set(row.stay_date, buildStateFromRows(row, entriesForDate));
  }

  // Conserver les dates locales fraîchement validées qui ne seraient pas encore visibles dans le snapshot
  prevStateMap.forEach((localState, dateStr) => {
    if (!nextStateMap.has(dateStr)) {
      const lockKey = `${hotelId}::${dateStr}`;
      const lastCommit = recentlyCommittedMs.get(lockKey) ?? 0;
      if (inFlightSaveKeys.has(lockKey) || lastCommit >= reqStartedMs || Date.now() - lastCommit < 2500) {
        nextStateMap.set(dateStr, localState);
        protectedDates.add(dateStr);
      }
    }
  });

  // Fusionner l'historique en préservant les dates protégées si une sauvegarde vient juste de se terminer
  const mergedHistoryMap = new Map<string, DailyInventoryHistoryEntry>();
  for (const entry of remoteHistoryEntries) {
    if (protectedDates.has(entry.stayDate)) continue;
    mergedHistoryMap.set(entry.id, entry);
  }
  if (protectedDates.size > 0) {
    for (const entry of prevHistoryList) {
      if (protectedDates.has(entry.stayDate)) {
        mergedHistoryMap.set(entry.id, entry);
      }
    }
  }
  const mergedHistory = Array.from(mergedHistoryMap.values()).sort(
    (a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)
  );

  historyCache.set(hotelId, mergedHistory);
  stateCache.set(hotelId, nextStateMap);
  hydratedHotels.add(hotelId);
  inventoryMutationSeq += 1;
  hydrationStatusByHotel.set(hotelId, {
    ok: true,
    error,
    tableMissing,
    storageMode,
    fallbackPendingCount,
    syncedAt: new Date().toISOString(),
  });

  if (nextStateMap.size > 0 || mergedHistory.length > 0) {
    emitInventoryUpdateEvent(
      hotelId,
      `${emitReason} (${nextStateMap.size} dates, ${mergedHistory.length} historiques)`
    );
  }
  return { count: nextStateMap.size };
}

async function flushFallbackBucketToSupabase(
  hotelId: string,
  supabaseStates: DailyInventoryStateSupabaseRow[],
  supabaseHistory: DailyInventoryHistorySupabaseRow[]
): Promise<{ syncedCount: number; allSynced: boolean }> {
  const localBucket = readLocalFallbackBucket(hotelId);
  const serverBucket = await fetchServerFallbackBucket(hotelId);
  const mergedFallback = mergeFallbackBuckets(localBucket, serverBucket);

  const pendingDates = Array.from(
    new Set([
      ...Object.keys(mergedFallback.states),
      ...mergedFallback.history.map((h) => h.stay_date),
    ])
  );
  if (pendingDates.length === 0) {
    return { syncedCount: 0, allSynced: true };
  }

  const remoteHistFingerprints = new Set(
    supabaseHistory.map((h) => `${h.stay_date}::${h.created_at}::${h.new_available}`)
  );
  const remoteStatesByDate = new Map(supabaseStates.map((s) => [s.stay_date, s]));

  const syncedDates: string[] = [];
  let syncedCount = 0;

  for (const stayDate of pendingDates) {
    const fbState = mergedFallback.states[stayDate];
    const fbEntries = mergedFallback.history
      .filter((h) => h.stay_date === stayDate)
      .filter((h) => !remoteHistFingerprints.has(`${h.stay_date}::${h.created_at}::${h.new_available}`))
      .sort((a, b) => Date.parse(a.created_at || '') - Date.parse(b.created_at || ''));

    let dateOk = true;

    if (fbEntries.length > 0) {
      for (let i = 0; i < fbEntries.length; i++) {
        const entry = fbEntries[i];
        const isLast = i === fbEntries.length - 1;
        const stepState: DailyInventoryStateSupabaseRow =
          isLast && fbState
            ? fbState
            : {
                external_hotel_id: hotelId,
                stay_date: stayDate,
                total_rooms: entry.total_rooms,
                available_rooms: entry.new_available,
                previous_available_rooms: entry.previous_available,
                rooms_sold: entry.rooms_sold_after,
                occupancy_percent: entry.occupancy_after,
                last_pickup_delta: entry.pickup_delta,
                pickup_1d: fbState?.pickup_1d ?? entry.pickup_delta,
                pickup_3d: fbState?.pickup_3d ?? entry.pickup_delta,
                pickup_7d: fbState?.pickup_7d ?? entry.pickup_delta,
                pickup_14d: fbState?.pickup_14d ?? entry.pickup_delta,
                pickup_30d: fbState?.pickup_30d ?? entry.pickup_delta,
                pickup_cumulative: fbState?.pickup_cumulative ?? entry.pickup_delta,
                lead_time_days_avg: fbState?.lead_time_days_avg ?? entry.lead_time_days,
                last_source: entry.source,
                last_manual_edit_at: entry.source === 'manual' ? entry.created_at || null : null,
                last_dedge_synced_available: fbState?.last_dedge_synced_available ?? null,
                last_dedge_sync_at: fbState?.last_dedge_sync_at ?? null,
                updated_by: entry.actor_email,
                updated_at: entry.created_at || new Date().toISOString(),
              };

        const { id: _ignoredId, ...historyWithoutId } = entry;
        const upRes = await upsertDailyInventoryAvailabilityToSupabase({
          state: stepState,
          historyEntry: historyWithoutId,
        });
        if (!upRes.ok) {
          dateOk = false;
          break;
        }
        syncedCount += 1;
      }
    } else if (fbState) {
      const remoteState = remoteStatesByDate.get(stayDate);
      const fbTs = Date.parse(fbState.updated_at || '') || 0;
      const remoteTs = Date.parse(remoteState?.updated_at || '') || 0;
      if (!remoteState || fbTs > remoteTs) {
        const upRes = await upsertDailyInventoryAvailabilityToSupabase({ state: fbState });
        if (!upRes.ok) {
          dateOk = false;
        } else {
          syncedCount += 1;
        }
      }
    }

    if (dateOk) {
      syncedDates.push(stayDate);
    }
  }

  if (syncedDates.length > 0) {
    await clearFallbackDates(hotelId, syncedDates);
  }

  return { syncedCount, allSynced: syncedDates.length === pendingDates.length };
}

/**
 * Hydrate l'ensemble des disponibilités et de l'historique d'un hôtel depuis Supabase,
 * avec bascule persistante automatique (localStorage + API serveur) si Migration 09 est absente.
 */
export async function hydrateInventoryAvailabilityFromSupabase(
  hotelId: string
): Promise<{
  ok: boolean;
  count: number;
  error?: string;
  tableMissing?: boolean;
  storageMode?: InventoryStorageMode;
}> {
  const reqStartedMs = Date.now();
  let res = await fetchDailyInventoryFromSupabase(hotelId);

  if (res.ok) {
    // Si des saisies locales en attente existent, les pousser automatiquement vers Supabase maintenant que les tables existent
    const flushRes = await flushFallbackBucketToSupabase(hotelId, res.states, res.history);
    if (flushRes.syncedCount > 0) {
      const refreshed = await fetchDailyInventoryFromSupabase(hotelId);
      if (refreshed.ok) {
        res = refreshed;
      }
    }

    const { count } = applyHydratedRowsToCache({
      hotelId,
      reqStartedMs,
      states: res.states,
      history: res.history,
      storageMode: 'supabase',
      tableMissing: false,
      fallbackPendingCount: 0,
      emitReason: 'Hydratation Supabase',
    });
    return { ok: true, count, tableMissing: false, storageMode: 'supabase' };
  }

  // Si les tables Migration 09 ne sont pas encore créées ou si Supabase n'est pas configuré :
  // Charger la persistance de secours (localStorage + serveur Express) sans jamais bloquer l'application.
  if (res.tableMissing || !isSupabaseConfigured()) {
    const localBucket = readLocalFallbackBucket(hotelId);
    const serverBucket = await fetchServerFallbackBucket(hotelId);
    const mergedFallback = mergeFallbackBuckets(localBucket, serverBucket);
    const fallbackStates = Object.values(mergedFallback.states);

    const { count } = applyHydratedRowsToCache({
      hotelId,
      reqStartedMs,
      states: fallbackStates,
      history: mergedFallback.history,
      storageMode: 'local_fallback',
      tableMissing: Boolean(res.tableMissing),
      error: res.error,
      fallbackPendingCount: fallbackStates.length,
      emitReason: 'Hydratation persistance locale & serveur',
    });
    return {
      ok: true,
      count,
      error: res.error,
      tableMissing: Boolean(res.tableMissing),
      storageMode: 'local_fallback',
    };
  }

  hydrationStatusByHotel.set(hotelId, {
    ok: false,
    error: res.error,
    tableMissing: false,
    storageMode: 'supabase',
  });
  return { ok: false, count: 0, error: res.error, tableMissing: false };
}

/**
 * Vérifie si les tables Supabase Migration 09 sont disponibles et synchronise automatiquement
 * toutes les saisies locales en attente vers Supabase.
 */
export async function syncPendingInventoryFallbackToSupabase(hotelId: string): Promise<{
  ok: boolean;
  syncedCount: number;
  count: number;
  tableMissing?: boolean;
  error?: string;
}> {
  const checkRes = await fetchDailyInventoryFromSupabase(hotelId);
  if (!checkRes.ok) {
    return {
      ok: false,
      syncedCount: 0,
      count: getHotelStateMap(hotelId).size,
      tableMissing: Boolean(checkRes.tableMissing),
      error: checkRes.error,
    };
  }

  const flushRes = await flushFallbackBucketToSupabase(hotelId, checkRes.states, checkRes.history);
  const hydrated = await hydrateInventoryAvailabilityFromSupabase(hotelId);
  return {
    ok: hydrated.ok && !hydrated.tableMissing,
    syncedCount: flushRes.syncedCount,
    count: hydrated.count,
    tableMissing: hydrated.tableMissing,
    error: hydrated.error,
  };
}

export function getInventoryHydrationStatus(hotelId: string) {
  return hydrationStatusByHotel.get(hotelId) || { ok: hydratedHotels.has(hotelId) };
}

export function getDailyInventoryStateMap(hotelId: string): Map<string, DailyInventoryState> {
  return getHotelStateMap(hotelId);
}

export function getDailyInventoryState(hotelId: string, stayDate: string): DailyInventoryState | null {
  return getHotelStateMap(hotelId).get(stayDate) ?? null;
}

export function getDailyInventoryHistoryForDate(
  hotelId: string,
  stayDate: string
): DailyInventoryHistoryEntry[] {
  return getHotelHistoryList(hotelId)
    .filter((e) => e.stayDate === stayDate)
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
}

export function getAllInventoryHistory(hotelId: string): DailyInventoryHistoryEntry[] {
  return [...getHotelHistoryList(hotelId)].sort(
    (a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)
  );
}

export function getInventoryDataSignature(hotelId: string): string {
  const map = getHotelStateMap(hotelId);
  const hist = getHotelHistoryList(hotelId);
  if (map.size === 0 && hist.length === 0) return `inv:empty:${inventoryMutationSeq}`;
  let latest = '';
  let availChecksum = 0;
  map.forEach((s) => {
    if (s.updatedAt > latest) latest = s.updatedAt;
    availChecksum += s.availableRooms;
  });
  return `inv:${map.size}:${hist.length}:${availChecksum}:${latest}:${inventoryMutationSeq}`;
}

/**
 * Détermine la disponibilité initiale de référence avant une modification si aucune entrée
 * manuelle n'existe encore en base pour cette date.
 */
export function resolveBaselineAvailableRooms(
  hotel: Hotel,
  stayDate: string,
  fallbackRemainingRooms?: number
): { baselineAvailable: number; totalRooms: number } {
  const totalRooms = resolveHotelCapacitySafe(hotel);
  const existingState = getDailyInventoryState(hotel.id, stayDate);
  if (existingState) {
    return {
      baselineAvailable: Math.min(totalRooms, Math.max(0, existingState.availableRooms)),
      totalRooms: existingState.totalRooms > 0 ? existingState.totalRooms : totalRooms,
    };
  }
  const op = getOperationalRecordForDate(hotel.id, stayDate);
  if (op) {
    const cap = op.totalRooms && op.totalRooms > 0 ? op.totalRooms : totalRooms;
    if (op.remainingRooms !== null && Number.isFinite(op.remainingRooms)) {
      return { baselineAvailable: Math.min(cap, Math.max(0, Math.round(op.remainingRooms))), totalRooms: cap };
    }
    if (op.roomsSoldOtb !== null && Number.isFinite(op.roomsSoldOtb)) {
      return { baselineAvailable: Math.max(0, cap - Math.round(op.roomsSoldOtb)), totalRooms: cap };
    }
    if (op.occupancyPercent !== null && Number.isFinite(op.occupancyPercent)) {
      const sold = Math.round((cap * op.occupancyPercent) / 100);
      return { baselineAvailable: Math.max(0, cap - sold), totalRooms: cap };
    }
  }
  if (typeof fallbackRemainingRooms === 'number' && Number.isFinite(fallbackRemainingRooms)) {
    return {
      baselineAvailable: Math.min(totalRooms, Math.max(0, Math.round(fallbackRemainingRooms))),
      totalRooms,
    };
  }
  return { baselineAvailable: totalRooms, totalRooms };
}

export interface UpdateAvailabilityOutcome {
  success: boolean;
  skipped?: boolean;
  skipReason?: string;
  inFlight?: boolean;
  error?: string;
  tableMissing?: boolean;
  storageMode?: InventoryStorageMode;
  state?: DailyInventoryState;
  historyEntry?: DailyInventoryHistoryEntry;
}

/**
 * Modifie manuellement le nombre de chambres disponibles à la vente pour une date,
 * calcule automatiquement Pickup, Lead Time et Taux d'Occupation, et persiste dans Supabase.
 */
export async function updateManualAvailableRooms(params: {
  hotel: Hotel;
  stayDate: string;
  newAvailableRooms: number;
  currentVisibleAvailableRooms?: number;
  actorEmail: string;
  note?: string;
}): Promise<UpdateAvailabilityOutcome> {
  const { hotel, stayDate, actorEmail, note } = params;

  if (!/^\d{4}-\d{2}-\d{2}$/.test(stayDate)) {
    return {
      success: false,
      error: 'Date de séjour invalide (format attendu AAAA-MM-JJ).',
    };
  }

  if (
    typeof params.newAvailableRooms !== 'number' ||
    !Number.isFinite(params.newAvailableRooms) ||
    !Number.isInteger(params.newAvailableRooms)
  ) {
    return {
      success: false,
      error: 'Veuillez saisir un nombre entier valide de chambres disponibles.',
    };
  }

  const lockKey = `${hotel.id}::${stayDate}`;
  if (inFlightSaveKeys.has(lockKey)) {
    return {
      success: false,
      inFlight: true,
      error: 'Un enregistrement est déjà en cours pour cette date.',
    };
  }

  inFlightSaveKeys.add(lockKey);
  try {
    const nowIso = new Date().toISOString();

    // S'assurer que l'état Supabase courant est bien chargé si pas encore hydraté
    if (!hydratedHotels.has(hotel.id)) {
      await hydrateInventoryAvailabilityFromSupabase(hotel.id);
    }

    const existingState = getDailyInventoryState(hotel.id, stayDate);
    const { baselineAvailable, totalRooms } = resolveBaselineAvailableRooms(
      hotel,
      stayDate,
      params.currentVisibleAvailableRooms
    );

    if (params.newAvailableRooms < 0 || params.newAvailableRooms > totalRooms) {
      return {
        success: false,
        error: `La valeur doit être comprise entre 0 et ${totalRooms} chambres.`,
      };
    }

    const validatedNewAvailable = params.newAvailableRooms;
    const previousAvailable = existingState ? existingState.availableRooms : baselineAvailable;

    if (existingState && validatedNewAvailable === previousAvailable) {
      return {
        success: true,
        skipped: true,
        skipReason: `Aucune variation (${validatedNewAvailable} ch. inchangées · Pickup 0).`,
        state: existingState,
      };
    }

    // Règle métier stricte : Pickup = Ancienne valeur - Nouvelle valeur (+ si baisse dispo, - si hausse dispo)
    const pickupDelta = previousAvailable - validatedNewAvailable;
    const roomsSoldAfter = Math.max(0, totalRooms - validatedNewAvailable);
    const occupancyAfter = Math.round(((roomsSoldAfter / totalRooms) * 100) * 100) / 100;
    const leadTimeDays = computeLeadTimeDays(stayDate, nowIso);

    const existingEntries = getDailyInventoryHistoryForDate(hotel.id, stayDate);
    const latestExistingMs = existingEntries.reduce((maxMs, e) => {
      const t = Date.parse(e.createdAt);
      return Number.isFinite(t) && t > maxMs ? t : maxMs;
    }, existingState?.updatedAt ? Date.parse(existingState.updatedAt) || 0 : 0);
    const monotonicMs = Math.max(Date.now(), latestExistingMs + 1);
    const monotonicIso = new Date(monotonicMs).toISOString();

    const draftHistoryEntry: DailyInventoryHistoryEntry = {
      id: `temp-${monotonicMs}`,
      hotelId: hotel.id,
      stayDate,
      previousAvailable,
      newAvailable: validatedNewAvailable,
      pickupDelta,
      totalRooms,
      roomsSoldAfter,
      occupancyAfter,
      leadTimeDays,
      source: 'manual',
      actorEmail: actorEmail || 'utilisateur@flowtym.com',
      note: note?.trim() || undefined,
      createdAt: monotonicIso,
    };

    const nextEntriesForDate = [draftHistoryEntry, ...existingEntries];
    const horizons = computePickupHorizonsFromHistory(validatedNewAvailable, nextEntriesForDate, monotonicMs);
    const ltStats = computeLeadTimeStatsFromHistory(nextEntriesForDate);

    const statePayload: DailyInventoryStateSupabaseRow = {
      external_hotel_id: hotel.id,
      stay_date: stayDate,
      total_rooms: totalRooms,
      available_rooms: validatedNewAvailable,
      previous_available_rooms: previousAvailable,
      rooms_sold: roomsSoldAfter,
      occupancy_percent: occupancyAfter,
      last_pickup_delta: pickupDelta,
      pickup_1d: horizons.pickup1d,
      pickup_3d: horizons.pickup3d,
      pickup_7d: horizons.pickup7d,
      pickup_14d: horizons.pickup14d,
      pickup_30d: horizons.pickup30d,
      pickup_cumulative: horizons.pickupCumulative,
      lead_time_days_avg: ltStats.avg ?? leadTimeDays,
      last_source: 'manual',
      last_manual_edit_at: monotonicIso,
      last_dedge_synced_available: existingState?.lastDedgeSyncedAvailable ?? null,
      last_dedge_sync_at: existingState?.lastDedgeSyncAt ?? null,
      updated_by: actorEmail || 'utilisateur@flowtym.com',
      updated_at: monotonicIso,
    };

    const historyPayload: Omit<DailyInventoryHistorySupabaseRow, 'id'> = {
      external_hotel_id: hotel.id,
      stay_date: stayDate,
      previous_available: previousAvailable,
      new_available: validatedNewAvailable,
      pickup_delta: pickupDelta,
      total_rooms: totalRooms,
      rooms_sold_after: roomsSoldAfter,
      occupancy_after: occupancyAfter,
      lead_time_days: leadTimeDays,
      source: 'manual',
      actor_email: actorEmail || 'utilisateur@flowtym.com',
      note: note?.trim() || null,
      created_at: monotonicIso,
    };

    // Persistance Supabase en priorité ; bascule automatique vers persistance locale + serveur si Migration 09 absente
    const persistRes = await upsertDailyInventoryAvailabilityToSupabase({
      state: statePayload,
      historyEntry: historyPayload,
    });

    const useFallback = !persistRes.ok && (Boolean(persistRes.tableMissing) || !isSupabaseConfigured());
    if (!persistRes.ok && !useFallback) {
      return {
        success: false,
        error: persistRes.error || 'Échec de la sauvegarde dans Supabase.',
        tableMissing: false,
      };
    }

    const committedId = useFallback
      ? `fb-${monotonicMs}-${Math.random().toString(36).slice(2, 7)}`
      : persistRes.historyId || `sb-${Date.now()}`;

    if (useFallback) {
      await persistFallbackRecord({
        hotelId: hotel.id,
        state: statePayload,
        historyEntry: { ...historyPayload, id: committedId },
      });
    } else {
      await clearFallbackDates(hotel.id, [stayDate]);
    }

    const storageMode: InventoryStorageMode = useFallback ? 'local_fallback' : 'supabase';
    const committedEntry: DailyInventoryHistoryEntry = {
      ...draftHistoryEntry,
      id: committedId,
    };
    const nextAllHist = [committedEntry, ...getHotelHistoryList(hotel.id)];
    historyCache.set(hotel.id, nextAllHist);

    const committedState = buildStateFromRows(
      statePayload,
      nextAllHist.filter((e) => e.stayDate === stayDate)
    );
    getHotelStateMap(hotel.id).set(stayDate, committedState);
    hydratedHotels.add(hotel.id);
    recentlyCommittedMs.set(lockKey, Date.now());
    inventoryMutationSeq += 1;

    hydrationStatusByHotel.set(hotel.id, {
      ok: true,
      storageMode,
      tableMissing: Boolean(persistRes.tableMissing),
      error: persistRes.error,
      fallbackPendingCount: useFallback ? Object.keys(readLocalFallbackBucket(hotel.id).states).length : 0,
      syncedAt: new Date().toISOString(),
    });

    emitInventoryUpdateEvent(
      hotel.id,
      `Disponibilité ${stayDate} modifiée (${previousAvailable} → ${validatedNewAvailable} ch., Pickup ${pickupDelta >= 0 ? `+${pickupDelta}` : pickupDelta})`
    );

    return {
      success: true,
      storageMode,
      tableMissing: Boolean(persistRes.tableMissing),
      state: committedState,
      historyEntry: committedEntry,
    };
  } finally {
    inFlightSaveKeys.delete(lockKey);
  }
}

/**
 * Réconcilie une synchronisation entrante D-EDGE CRS ou import Excel sans jamais provoquer
 * de double comptabilisation du Pickup après une modification manuelle.
 */
export async function reconcileExternalDEdgeAvailability(params: {
  hotel: Hotel;
  stayDate: string;
  incomingAvailable: number;
  source: 'dedge_sync' | 'excel_import';
  externalTimestampIso?: string;
  externalSyncId?: string;
  actorEmail?: string;
  note?: string;
}): Promise<UpdateAvailabilityOutcome> {
  const { hotel, stayDate, source, externalTimestampIso, externalSyncId } = params;
  const nowIso = new Date().toISOString();

  if (!hydratedHotels.has(hotel.id)) {
    await hydrateInventoryAvailabilityFromSupabase(hotel.id);
  }

  const existingHistory = getDailyInventoryHistoryForDate(hotel.id, stayDate);
  // 1. Idempotence par externalSyncId
  if (externalSyncId && existingHistory.some((h) => h.externalSyncId === externalSyncId)) {
    return {
      success: true,
      skipped: true,
      skipReason: 'Événement D-EDGE déjà synchronisé (idempotence garantie).',
      state: getDailyInventoryState(hotel.id, stayDate) || undefined,
    };
  }

  const existingState = getDailyInventoryState(hotel.id, stayDate);
  const totalRooms = existingState?.totalRooms || resolveHotelCapacitySafe(hotel);
  const incomingClamped = Math.min(totalRooms, Math.max(0, Math.round(params.incomingAvailable)));

  // 2. Protection contre un flux D-EDGE plus ancien que la dernière édition manuelle
  if (existingState?.lastManualEditAt && externalTimestampIso) {
    const manualMs = Date.parse(existingState.lastManualEditAt);
    const extMs = Date.parse(externalTimestampIso);
    if (!Number.isNaN(manualMs) && !Number.isNaN(extMs) && extMs <= manualMs) {
      return {
        success: true,
        skipped: true,
        skipReason: 'Flux D-EDGE antérieur à la dernière modification manuelle : ignoré sans double comptage.',
        state: existingState,
      };
    }
  }

  // 3. Protection anti-double comptage si D-EDGE renvoie encore la valeur d'avant notre édition manuelle
  if (
    existingState &&
    existingState.lastSource === 'manual' &&
    existingState.lastDedgeSyncedAvailable !== null &&
    existingState.lastDedgeSyncedAvailable === incomingClamped
  ) {
    return {
      success: true,
      skipped: true,
      skipReason: 'Valeur D-EDGE identique au dernier état connu avant modification manuelle : aucun double comptage.',
      state: existingState,
    };
  }

  // 4. Si la disponibilité entrante correspond exactement à la valeur déjà enregistrée -> delta = 0
  if (existingState && existingState.availableRooms === incomingClamped) {
    const refreshedState: DailyInventoryStateSupabaseRow = {
      external_hotel_id: hotel.id,
      stay_date: stayDate,
      total_rooms: totalRooms,
      available_rooms: existingState.availableRooms,
      previous_available_rooms: existingState.previousAvailableRooms,
      rooms_sold: existingState.roomsSold,
      occupancy_percent: existingState.occupancyPercent,
      last_pickup_delta: 0,
      pickup_1d: existingState.pickup1d,
      pickup_3d: existingState.pickup3d,
      pickup_7d: existingState.pickup7d,
      pickup_14d: existingState.pickup14d,
      pickup_30d: existingState.pickup30d,
      pickup_cumulative: existingState.pickupCumulative,
      lead_time_days_avg: existingState.leadTimeDaysAvg,
      last_source: existingState.lastSource,
      last_manual_edit_at: existingState.lastManualEditAt,
      last_dedge_synced_available: incomingClamped,
      last_dedge_sync_at: nowIso,
      updated_by: existingState.updatedBy,
      updated_at: nowIso,
    };
    const persistRes = await upsertDailyInventoryAvailabilityToSupabase({ state: refreshedState });
    if (persistRes.ok) {
      const built = buildStateFromRows(refreshedState, existingHistory);
      getHotelStateMap(hotel.id).set(stayDate, built);
    }
    return {
      success: persistRes.ok,
      skipped: true,
      skipReason: 'Disponibilité déjà alignée : Pickup = 0 (zéro double comptabilisation).',
      error: persistRes.error,
      state: existingState,
    };
  }

  // 5. Delta net uniquement par rapport à la disponibilité actuelle en base
  const { baselineAvailable } = resolveBaselineAvailableRooms(hotel, stayDate);
  const previousAvailable = existingState ? existingState.availableRooms : baselineAvailable;
  const pickupDelta = previousAvailable - incomingClamped;
  const roomsSoldAfter = Math.max(0, totalRooms - incomingClamped);
  const occupancyAfter = Math.round(((roomsSoldAfter / totalRooms) * 100) * 100) / 100;
  const leadTimeDays = computeLeadTimeDays(stayDate, nowIso);
  const actor = params.actorEmail || (source === 'dedge_sync' ? 'dedge-crs@sync' : 'import-excel@flowtym');

  const draftEntry: DailyInventoryHistoryEntry = {
    id: `temp-ext-${Date.now()}`,
    hotelId: hotel.id,
    stayDate,
    previousAvailable,
    newAvailable: incomingClamped,
    pickupDelta,
    totalRooms,
    roomsSoldAfter,
    occupancyAfter,
    leadTimeDays,
    source,
    actorEmail: actor,
    note: params.note || `Réconciliation ${source === 'dedge_sync' ? 'D-EDGE CRS' : 'Import Excel'}`,
    externalSyncId,
    createdAt: nowIso,
  };

  const nextEntries = [draftEntry, ...existingHistory];
  const horizons = computePickupHorizonsFromHistory(incomingClamped, nextEntries, Date.parse(nowIso));
  const ltStats = computeLeadTimeStatsFromHistory(nextEntries);

  const statePayload: DailyInventoryStateSupabaseRow = {
    external_hotel_id: hotel.id,
    stay_date: stayDate,
    total_rooms: totalRooms,
    available_rooms: incomingClamped,
    previous_available_rooms: previousAvailable,
    rooms_sold: roomsSoldAfter,
    occupancy_percent: occupancyAfter,
    last_pickup_delta: pickupDelta,
    pickup_1d: horizons.pickup1d,
    pickup_3d: horizons.pickup3d,
    pickup_7d: horizons.pickup7d,
    pickup_14d: horizons.pickup14d,
    pickup_30d: horizons.pickup30d,
    pickup_cumulative: horizons.pickupCumulative,
    lead_time_days_avg: ltStats.avg ?? leadTimeDays,
    last_source: source,
    last_manual_edit_at: existingState?.lastManualEditAt ?? null,
    last_dedge_synced_available: incomingClamped,
    last_dedge_sync_at: nowIso,
    updated_by: actor,
    updated_at: nowIso,
  };

  const historyPayload: Omit<DailyInventoryHistorySupabaseRow, 'id'> = {
    external_hotel_id: hotel.id,
    stay_date: stayDate,
    previous_available: previousAvailable,
    new_available: incomingClamped,
    pickup_delta: pickupDelta,
    total_rooms: totalRooms,
    rooms_sold_after: roomsSoldAfter,
    occupancy_after: occupancyAfter,
    lead_time_days: leadTimeDays,
    source,
    actor_email: actor,
    note: draftEntry.note || null,
    external_sync_id: externalSyncId || null,
    created_at: nowIso,
  };

  const persistRes = await upsertDailyInventoryAvailabilityToSupabase({
    state: statePayload,
    historyEntry: historyPayload,
  });

  const useFallback = !persistRes.ok && (Boolean(persistRes.tableMissing) || !isSupabaseConfigured());
  if (!persistRes.ok && !useFallback) {
    return {
      success: false,
      error: persistRes.error,
      tableMissing: false,
    };
  }

  const committedId = useFallback
    ? `fb-ext-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
    : persistRes.historyId || `sb-ext-${Date.now()}`;

  if (useFallback) {
    await persistFallbackRecord({
      hotelId: hotel.id,
      state: statePayload,
      historyEntry: { ...historyPayload, id: committedId },
    });
  } else {
    await clearFallbackDates(hotel.id, [stayDate]);
  }

  const storageMode: InventoryStorageMode = useFallback ? 'local_fallback' : 'supabase';
  const committedEntry: DailyInventoryHistoryEntry = {
    ...draftEntry,
    id: committedId,
  };
  const nextAllHist = [committedEntry, ...getHotelHistoryList(hotel.id)];
  historyCache.set(hotel.id, nextAllHist);

  const committedState = buildStateFromRows(
    statePayload,
    nextAllHist.filter((e) => e.stayDate === stayDate)
  );
  getHotelStateMap(hotel.id).set(stayDate, committedState);
  hydratedHotels.add(hotel.id);
  recentlyCommittedMs.set(`${hotel.id}::${stayDate}`, Date.now());
  inventoryMutationSeq += 1;

  emitInventoryUpdateEvent(hotel.id, `Sync ${source} réconciliée pour le ${stayDate}`);

  return {
    success: true,
    storageMode,
    tableMissing: Boolean(persistRes.tableMissing),
    state: committedState,
    historyEntry: committedEntry,
  };
}

/**
 * Synthèse globale des horizons Pickup (J-1, J-3, J-7, J-14, J-30, J-60, J-90) et Lead Time
 * pour alimenter Rapports, Prévisions et Dashboard RM sans données fictives.
 */
export function getHotelPickupHorizonSummary(
  hotelId: string,
  capacityFallback: number = 45
): HotelPickupHorizonSummary {
  const states = Array.from(getHotelStateMap(hotelId).values());
  const history = getHotelHistoryList(hotelId);

  const totalSoldCurrent = states.reduce((s, st) => s + st.roomsSold, 0);
  const totalCapCurrent = states.reduce((s, st) => s + st.totalRooms, 0) || capacityFallback;

  const pickup1d = states.reduce((s, st) => s + st.pickup1d, 0);
  const pickup3d = states.reduce((s, st) => s + st.pickup3d, 0);
  const pickup7d = states.reduce((s, st) => s + st.pickup7d, 0);
  const pickup14d = states.reduce((s, st) => s + st.pickup14d, 0);
  const pickup30d = states.reduce((s, st) => s + st.pickup30d, 0);

  const ltStats = computeLeadTimeStatsFromHistory(history);

  const horizonDefs: Array<{ key: PickupHorizonBreakdownRow['horizonKey']; label: string; days: number }> = [
    { key: '90d', label: 'J-90 (3 mois)', days: 90 },
    { key: '60d', label: 'J-60 (2 mois)', days: 60 },
    { key: '30d', label: 'J-30 (1 mois)', days: 30 },
    { key: '14d', label: 'J-14 (2 semaines)', days: 14 },
    { key: '7d', label: 'J-7 (1 semaine)', days: 7 },
    { key: '3d', label: 'J-3 (Dernière minute)', days: 3 },
    { key: '1d', label: 'J-1 (Veille)', days: 1 },
  ];

  const nowMs = Date.now();
  const rows: PickupHorizonBreakdownRow[] = horizonDefs.map((def) => {
    const cutoffMs = nowMs - def.days * 86400000;
    const eventsInWindow = history.filter((h) => Date.parse(h.createdAt) >= cutoffMs);
    const netPickup = eventsInWindow.reduce((s, h) => s + h.pickupDelta, 0);
    const winLt = computeLeadTimeStatsFromHistory(eventsInWindow);
    return {
      horizonKey: def.key,
      label: def.label,
      days: def.days,
      netPickupRooms: netPickup,
      avgOtbRooms: totalSoldCurrent,
      occupancySharePct:
        totalCapCurrent > 0 ? Math.round((totalSoldCurrent / totalCapCurrent) * 1000) / 10 : 0,
      eventsCount: eventsInWindow.length,
      avgLeadTimeDays: winLt.avg,
    };
  });

  const window30Events = history.filter((h) => Date.parse(h.createdAt) >= nowMs - 30 * 86400000);
  const uniqueModDays = new Set(window30Events.map((h) => h.createdAt.slice(0, 10))).size || 1;
  const bookingVelocityPerDay = Math.round((Math.abs(pickup30d) / Math.max(1, uniqueModDays)) * 10) / 10;

  return {
    hasRealHistory: history.length > 0 || states.length > 0,
    totalTrackedDates: states.length,
    totalHistoryEvents: history.length,
    pickup1d,
    pickup3d,
    pickup7d,
    pickup14d,
    pickup30d,
    avgLeadTimeDays: ltStats.avg,
    bookingVelocityPerDay,
    rows,
  };
}
