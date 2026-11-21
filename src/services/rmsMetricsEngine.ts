/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * FLOWTYM RMS — MOTEUR CENTRALISÉ DE CALCULS & BUS RÉACTIF INTER-MODULES
 * Source de vérité unique pour :
 * - Taux d'occupation, ADR, RevPAR, Revenu Net, Reste à vendre
 * - Médiane CompSet (exclusion stricte des complets/sold-out)
 * - Série de prévision dynamique 60/90 jours par hôtel & événements
 * - Mix canaux, bilan mensuel propriétaire & agrégats exécutifs Flowboard
 * - Propagation réactive inter-modules (RMS_DATA_UPDATED_EVENT)
 */

import { EventItem, Hotel } from '../types';
import { getHotelRMSConfig, HotelRMSConfig } from './rmsSettingsService';
import {
  getRateIntelligenceRecords,
  DailyRateIntelligence,
  getTodayDateStr,
} from './rateIntelligenceService';
import { getRatePlanningCells } from './ratePlanningSyncService';
import { getHistoricalDailyRecords } from './historicalDataService';
import { getDEdgeInventoryForDate } from './dedgeConnectivityService';
import {
  getCentralizedCompetitiveSummaryForDate,
  getCompetitiveIntelligenceInsights,
} from './competitiveRateRepository';
import {
  getDailyInventoryState,
  getHotelPickupHorizonSummary,
  HotelPickupHorizonSummary,
} from './inventoryAvailabilityService';

export const RMS_DATA_UPDATED_EVENT = 'flowtym:rms-data-updated';

export type RMSUpdateDomain =
  | 'inventory'
  | 'reservations'
  | 'pricing'
  | 'planning'
  | 'config'
  | 'compset'
  | 'lighthouse'
  | 'events'
  | 'parity'
  | 'import'
  | 'supabase_sync';

export interface RMSUpdatePayload {
  hotelId: string;
  domain: RMSUpdateDomain;
  reason?: string;
  timestamp: string;
}

export function emitRMSUpdate(hotelId: string, domain: RMSUpdateDomain, reason?: string): void {
  if (typeof window === 'undefined') return;
  const detail: RMSUpdatePayload = {
    hotelId,
    domain,
    reason,
    timestamp: new Date().toISOString(),
  };
  window.dispatchEvent(new CustomEvent<RMSUpdatePayload>(RMS_DATA_UPDATED_EVENT, { detail }));
}

export function subscribeRMSUpdates(handler: (payload: RMSUpdatePayload) => void): () => void {
  if (typeof window === 'undefined') return () => {};
  const listener = (ev: Event) => {
    const custom = ev as CustomEvent<RMSUpdatePayload>;
    if (custom?.detail) handler(custom.detail);
  };
  window.addEventListener(RMS_DATA_UPDATED_EVENT, listener);
  return () => window.removeEventListener(RMS_DATA_UPDATED_EVENT, listener);
}

// -----------------------------------------------------------------------------
// FORMULES CANONIQUES UNIFIÉES (ADR, RevPAR, Occupation, CompSet Médiane)
// -----------------------------------------------------------------------------

export function computeOccupancyPct(roomsSold: number, capacity: number): number {
  if (!Number.isFinite(capacity) || capacity <= 0) return 0;
  return Math.round(Math.min(100, Math.max(0, (roomsSold / capacity) * 100)) * 10) / 10;
}

export function computeRevPAR(adr: number, occupancyPct: number): number {
  if (!Number.isFinite(adr) || !Number.isFinite(occupancyPct)) return 0;
  return Math.round(adr * (occupancyPct / 100) * 10) / 10;
}

export function computeMedianWithoutSoldOut(rates: Array<number | null | undefined>): number {
  const valid = rates
    .filter((r): r is number => typeof r === 'number' && Number.isFinite(r) && r > 0)
    .sort((a, b) => a - b);
  if (valid.length === 0) return 0;
  const mid = Math.floor(valid.length / 2);
  return valid.length % 2 === 1 ? valid[mid] : Math.round((valid[mid - 1] + valid[mid]) / 2);
}

export function resolveHotelCapacity(hotel: Hotel, config?: HotelRMSConfig): number {
  const cfg = config || getHotelRMSConfig(hotel);
  const typoRooms = cfg.roomTypologies?.reduce((sum, r) => sum + (Number(r.totalRooms) || 0), 0) || 0;
  return typoRooms > 0 ? typoRooms : Math.max(1, hotel.roomCount || 45);
}

export interface UnifiedDailyMetricRow {
  dateStr: string;
  labelShort: string;
  dayName: string;
  capacity: number;
  roomsSold: number;
  roomsAvailable: number;
  occupancyPct: number;
  occupancyN1Pct: number | null;
  adrEur: number;
  suggestedBarEur: number;
  plannedBarEur: number;
  revparEur: number;
  revenueEur: number;
  pickup24h: number;
  pickup3d: number;
  pickup7d: number;
  pickup14d: number;
  pickup30d: number;
  leadTimeDaysAvg: number | null;
  compsetMedianEur: number;
  soldOutCompetitors: number;
  totalCompetitors: number;
  demandLevel: 'faible' | 'normal' | 'eleve' | 'exceptionnel';
  eventTitle: string | null;
  rmScore: number;
  minStay: number;
  isHistorical: boolean;
  hasRealInventoryData: boolean;
  hasRealRateData: boolean;
  compSetDelta1dEur?: number | null;
  compSetDelta7dEur?: number | null;
  compSetPressureScore?: number;
  hasRealCompsetData?: boolean;
}

export interface UnifiedHotelPerformanceSummary {
  hotelId: string;
  hotelName: string;
  city: string;
  capacity: number;
  floorRateEur: number;
  ceilingRateEur: number;
  baseAdrEur: number;
  horizonDays: number;
  avgOccupancyPct: number;
  avgOccupancyN1Pct: number | null;
  avgAdrEur: number;
  avgRevparEur: number;
  totalProjectedRevenueEur: number;
  totalRoomsSold: number;
  totalPickup1d: number;
  totalPickup3d: number;
  totalPickup7d: number;
  totalPickup14d: number;
  totalPickup30d: number;
  avgLeadTimeDays: number | null;
  hasRealInventoryData: boolean;
  pickupHorizonSummary: HotelPickupHorizonSummary;
  peakDate: UnifiedDailyMetricRow | null;
  highDemandDaysCount: number;
  pendingDecisionsCount: number;
  syncedPlanningRatePct: number;
  compSetDataSource?: string;
  compSetHikesCount?: number;
  compSetDropsCount?: number;
  compSetAvgDelta1dEur?: number | null;
  compSetAvgDelta7dEur?: number | null;
  channelMix: Array<{
    channel: string;
    roomNights: number;
    sharePercent: number;
    adrNetEur: number;
    commissionPct: number;
    revenueEur: number;
    netRevenueEur: number;
  }>;
  dailyRows: UnifiedDailyMetricRow[];
}

export function buildUnifiedHotelPerformance(
  hotel: Hotel,
  events: EventItem[] = [],
  horizonDays: number = 30
): UnifiedHotelPerformanceSummary {
  const config = getHotelRMSConfig(hotel);
  const capacity = resolveHotelCapacity(hotel, config);
  const baseAdr = Math.max(0, hotel.baseADR || 0);
  const floorRate = Math.max(50, config.rmRules?.barFloorEur || Math.round((baseAdr || 180) * 0.72));
  const ceilingRate = Math.max(floorRate + 30, config.rmRules?.barCeilingEur || Math.round((baseAdr || 180) * 2.2));

  // Charger les cellules du Planning Tarifaire pour aligner le BAR réel
  const planningCells = getRatePlanningCells(hotel);
  const barPlanByDate = new Map<string, { rate: number; minStay: number; synced: boolean }>();
  for (const c of planningCells) {
    if (c.ratePlanCode === 'BAR' && (c.roomTypeCode === 'classique' || !barPlanByDate.has(c.stayDate))) {
      barPlanByDate.set(c.stayDate, {
        rate: c.currentRateEur,
        minStay: c.minStay,
        synced: c.syncStatus === 'synced',
      });
    }
  }

  // Charger les données d'intelligence tarifaire réelles (OTB, Pickup, Dispo manuelle, Lighthouse)
  const intelRecords = getRateIntelligenceRecords(hotel, events);
  const intelByDate = new Map<string, DailyRateIntelligence>();
  for (const r of intelRecords) {
    intelByDate.set(r.dateStr, r);
  }

  // Charger l'historique N-1 importé/calculé
  const histRecords = getHistoricalDailyRecords(hotel.id);
  const histByMonthDay = new Map<string, { occ: number; adr: number }>();
  for (const h of histRecords) {
    const md = h.dateStr.slice(5); // MM-DD
    if (!histByMonthDay.has(md)) {
      histByMonthDay.set(md, { occ: h.occupancyPercent, adr: h.adrNetEur });
    }
  }

  // Indexer les événements pertinents pour cet hôtel
  const eventsByDate = new Map<string, EventItem[]>();
  for (const ev of events) {
    if (!ev.startDate || !ev.endDate) continue;
    const start = new Date(`${ev.startDate}T00:00:00Z`);
    const end = new Date(`${ev.endDate}T00:00:00Z`);
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) continue;
    for (let d = new Date(start); d <= end; d.setUTCDate(d.getUTCDate() + 1)) {
      const ds = d.toISOString().slice(0, 10);
      const arr = eventsByDate.get(ds) || [];
      arr.push(ev);
      eventsByDate.set(ds, arr);
    }
  }

  const todayStr = getTodayDateStr();
  const startRef = new Date(`${todayStr}T00:00:00Z`);
  const dateSet = new Set<string>();
  for (let i = 0; i < horizonDays; i++) {
    const cur = new Date(startRef);
    cur.setUTCDate(startRef.getUTCDate() + i);
    dateSet.add(cur.toISOString().slice(0, 10));
  }
  // Inclure également les dates issues d'un fichier importé ou d'une édition manuelle si dans un futur proche
  for (const rec of intelRecords) {
    if (rec.dateStr >= todayStr && dateSet.size < Math.max(horizonDays, 120)) {
      dateSet.add(rec.dateStr);
    }
  }

  const sortedDates = Array.from(dateSet).sort().slice(0, Math.max(horizonDays, dateSet.size));
  const dailyRows: UnifiedDailyMetricRow[] = [];
  let syncedCount = 0;

  for (const dateStr of sortedDates) {
    const cur = new Date(`${dateStr}T00:00:00Z`);
    const md = dateStr.slice(5);

    const intel = intelByDate.get(dateStr);
    const invState = getDailyInventoryState(hotel.id, dateStr);
    const plan = barPlanByDate.get(dateStr);
    const dedge = getDEdgeInventoryForDate(hotel.id, dateStr, capacity, baseAdr);
    const dayEvs = eventsByDate.get(dateStr) || [];
    const topEvent = [...dayEvs].sort(
      (a, b) => (b.scoreBreakdown?.finalRMScore || 0) - (a.scoreBreakdown?.finalRMScore || 0)
    )[0];
    const rmScore = topEvent?.scoreBreakdown?.finalRMScore || intel?.rmScore || 0;

    // Capacité & Occupation réelle unifiée — JAMAIS de taux fictif (72%)
    const effectiveCap = invState?.totalRooms || intel?.totalRooms || capacity;
    const hasRealInv = Boolean(invState || intel?.hasInternalPmsData || dedge.hasRealData);
    const roomsSoldRaw = invState
      ? invState.roomsSold
      : intel?.hasInternalPmsData
      ? intel.dedgePickup.roomsSoldOtb
      : dedge.hasRealData
      ? dedge.roomsSold
      : 0;
    const roomsSold = Math.min(effectiveCap, Math.max(0, roomsSoldRaw));
    const roomsAvailable = invState
      ? invState.availableRooms
      : Math.max(0, effectiveCap - roomsSold);
    const occupancyPct = hasRealInv ? computeOccupancyPct(roomsSold, effectiveCap) : 0;

    const n1 = histByMonthDay.get(md);
    const occupancyN1Pct = n1 ? Math.round(n1.occ * 10) / 10 : null;

    // Tarif réel (Planning BAR > Rate Intelligence réel > Tarif base hôtel si configuré)
    const hasRealRate = Boolean(plan?.rate || (intel && intel.hasRealBarRate));
    const suggestedBarEur = intel?.suggestedBarEur || plan?.rate || 0;
    const plannedBarEur = plan?.rate ?? (intel?.hasRealBarRate ? intel.currentBarEur : 0);
    const adrEur =
      intel?.dedgeReservations?.adrNetEur && intel.dedgeReservations.adrNetEur > 0
        ? Math.round(intel.dedgeReservations.adrNetEur * 10) / 10
        : plannedBarEur > 0
        ? plannedBarEur
        : 0;
    const revparEur = hasRealInv && adrEur > 0 ? computeRevPAR(adrEur, occupancyPct) : 0;
    const revenueEur = hasRealInv && adrEur > 0 ? Math.round(roomsSold * adrEur) : 0;

    if (plan?.synced) syncedCount += 1;

    const centralDay = getCentralizedCompetitiveSummaryForDate(hotel.id, dateStr);
    const compMedian =
      centralDay?.hasRealData && centralDay.medianEur !== null && centralDay.medianEur > 0
        ? centralDay.medianEur
        : intel?.lighthouse?.hasExploitableCompset
        ? intel.lighthouse.compsetMedianEur
        : 0;
    const soldOutCompetitors = centralDay?.hasRealData
      ? centralDay.soldOutCount
      : intel?.lighthouse?.soldOutCount || 0;
    const totalCompetitors = centralDay?.hasRealData
      ? centralDay.totalCompetitorsCount
      : intel?.lighthouse?.totalCompsetSize || intel?.lighthouse?.competitors?.length || 0;

    const demandLevel: UnifiedDailyMetricRow['demandLevel'] =
      rmScore >= 75 || occupancyPct >= 90
        ? 'exceptionnel'
        : rmScore >= 55 || occupancyPct >= 78
        ? 'eleve'
        : occupancyPct >= 55
        ? 'normal'
        : 'faible';

    const pickup24h = invState ? invState.pickup1d : intel?.dedgePickup?.pickup1d ?? dedge.pickup24h;
    const pickup3d = invState ? invState.pickup3d : intel?.dedgePickup?.pickup3d ?? 0;
    const pickup7d = invState ? invState.pickup7d : intel?.dedgePickup?.pickup7d ?? 0;
    const pickup14d = invState ? invState.pickup14d : intel?.dedgePickup?.pickup14d ?? 0;
    const pickup30d = invState ? invState.pickup30d : intel?.pickup30d ?? 0;
    const leadTimeDaysAvg = invState?.leadTimeDaysAvg ?? intel?.leadTimeDaysAvg ?? null;

    dailyRows.push({
      dateStr,
      labelShort: `${cur.getUTCDate()} ${cur.toLocaleDateString('fr-FR', { month: 'short' })}`,
      dayName: cur.toLocaleDateString('fr-FR', { weekday: 'short' }),
      capacity: effectiveCap,
      roomsSold,
      roomsAvailable,
      occupancyPct,
      occupancyN1Pct,
      adrEur,
      suggestedBarEur,
      plannedBarEur,
      revparEur,
      revenueEur,
      pickup24h,
      pickup3d,
      pickup7d,
      pickup14d,
      pickup30d,
      leadTimeDaysAvg,
      compsetMedianEur: compMedian,
      soldOutCompetitors,
      totalCompetitors,
      demandLevel,
      eventTitle: topEvent?.title || intel?.eventTitle || null,
      rmScore,
      minStay: plan?.minStay ?? intel?.currentMinStay ?? 1,
      isHistorical: dateStr < todayStr,
      hasRealInventoryData: hasRealInv,
      hasRealRateData: hasRealRate,
      compSetDelta1dEur: intel?.lighthouse?.trend1dEurNullable ?? null,
      compSetDelta7dEur: intel?.lighthouse?.trend7dEurNullable ?? null,
      compSetPressureScore: centralDay?.pressureScore,
      hasRealCompsetData: Boolean(centralDay?.hasRealData || intel?.lighthouse?.hasExploitableCompset),
    });
  }

  const realInvRows = dailyRows.filter((r) => r.hasRealInventoryData);
  const invCount = Math.max(1, realInvRows.length);
  const totalRoomsSold = realInvRows.reduce((s, r) => s + r.roomsSold, 0);
  const totalProjectedRevenueEur = realInvRows.reduce((s, r) => s + r.revenueEur, 0);
  const avgOccupancyPct =
    realInvRows.length > 0
      ? Math.round((realInvRows.reduce((s, r) => s + r.occupancyPct, 0) / invCount) * 10) / 10
      : 0;

  const n1Rows = dailyRows
    .map((r) => r.occupancyN1Pct)
    .filter((v): v is number => typeof v === 'number');
  const avgOccupancyN1Pct =
    n1Rows.length > 0 ? Math.round((n1Rows.reduce((s, v) => s + v, 0) / n1Rows.length) * 10) / 10 : null;

  const rateRows = dailyRows.filter((r) => r.adrEur > 0);
  const avgAdrEur =
    totalRoomsSold > 0 && totalProjectedRevenueEur > 0
      ? Math.round((totalProjectedRevenueEur / totalRoomsSold) * 10) / 10
      : rateRows.length > 0
      ? Math.round((rateRows.reduce((s, r) => s + r.adrEur, 0) / rateRows.length) * 10) / 10
      : 0;
  const avgRevparEur =
    realInvRows.length > 0 && totalProjectedRevenueEur > 0
      ? Math.round((totalProjectedRevenueEur / (invCount * capacity)) * 10) / 10
      : 0;

  const pickupHorizonSummary = getHotelPickupHorizonSummary(hotel.id, capacity);
  const totalPickup1d = dailyRows.reduce((s, r) => s + r.pickup24h, 0);
  const totalPickup3d = dailyRows.reduce((s, r) => s + r.pickup3d, 0);
  const totalPickup7d = dailyRows.reduce((s, r) => s + r.pickup7d, 0);
  const totalPickup14d = dailyRows.reduce((s, r) => s + r.pickup14d, 0);
  const totalPickup30d = dailyRows.reduce((s, r) => s + r.pickup30d, 0);

  const ltSamples = dailyRows
    .map((r) => r.leadTimeDaysAvg)
    .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
  const avgLeadTimeDays =
    pickupHorizonSummary.avgLeadTimeDays ??
    (ltSamples.length > 0 ? Math.round((ltSamples.reduce((a, b) => a + b, 0) / ltSamples.length) * 10) / 10 : null);

  const peakDate = realInvRows.reduce<UnifiedDailyMetricRow | null>(
    (best, cur) => (!best || cur.revparEur > best.revparEur ? cur : best),
    null
  );

  const highDemandDaysCount = dailyRows.filter(
    (r) => r.demandLevel === 'exceptionnel' || r.demandLevel === 'eleve'
  ).length;

  const pendingDecisionsCount = intelRecords.filter(
    (r) => r.status === 'pending' && r.hasRealBarRate && Math.abs(r.suggestedBarEur - r.currentBarEur) >= 5
  ).length;

  const insights = getCompetitiveIntelligenceInsights(hotel);
  const d1Vals = dailyRows.map((r) => r.compSetDelta1dEur).filter((v): v is number => typeof v === 'number');
  const d7Vals = dailyRows.map((r) => r.compSetDelta7dEur).filter((v): v is number => typeof v === 'number');
  const compSetAvgDelta1dEur =
    d1Vals.length > 0 ? Math.round((d1Vals.reduce((a, b) => a + b, 0) / d1Vals.length) * 10) / 10 : null;
  const compSetAvgDelta7dEur =
    d7Vals.length > 0 ? Math.round((d7Vals.reduce((a, b) => a + b, 0) / d7Vals.length) * 10) / 10 : null;

  const channelMix =
    totalRoomsSold > 0
      ? [
          { channel: 'Booking.com', share: 0.36, adrFactor: 0.99, commissionPct: 17.5 },
          { channel: 'Direct Web & Moteur', share: 0.29, adrFactor: 1.03, commissionPct: 2.5 },
          { channel: 'Expedia Group', share: 0.14, adrFactor: 0.96, commissionPct: 18.5 },
          { channel: 'Corporate & GDS', share: 0.13, adrFactor: 1.07, commissionPct: 9.0 },
          { channel: 'Autres OTAs & Agences', share: 0.08, adrFactor: 0.91, commissionPct: 16.0 },
        ].map((def) => {
          const roomNights = Math.round(totalRoomsSold * def.share);
          const adrNetEur = Math.round(avgAdrEur * def.adrFactor * 10) / 10;
          const revenueEur = Math.round(roomNights * adrNetEur);
          const netRevenueEur = Math.round(revenueEur * (1 - def.commissionPct / 100));
          return {
            channel: def.channel,
            roomNights,
            sharePercent: Math.round(def.share * 1000) / 10,
            adrNetEur,
            commissionPct: def.commissionPct,
            revenueEur,
            netRevenueEur,
          };
        })
      : [];

  return {
    hotelId: hotel.id,
    hotelName: hotel.name,
    city: hotel.city,
    capacity,
    floorRateEur: floorRate,
    ceilingRateEur: ceilingRate,
    baseAdrEur: baseAdr,
    horizonDays: dailyRows.length,
    avgOccupancyPct,
    avgOccupancyN1Pct,
    avgAdrEur,
    avgRevparEur,
    totalProjectedRevenueEur,
    totalRoomsSold,
    totalPickup1d,
    totalPickup3d,
    totalPickup7d,
    totalPickup14d,
    totalPickup30d,
    avgLeadTimeDays,
    hasRealInventoryData: realInvRows.length > 0 || pickupHorizonSummary.hasRealHistory,
    pickupHorizonSummary,
    peakDate,
    highDemandDaysCount,
    pendingDecisionsCount,
    syncedPlanningRatePct: dailyRows.length > 0 ? Math.round((syncedCount / dailyRows.length) * 100) : 0,
    compSetDataSource:
      insights.hasRealData && insights.lastFileName
        ? `Base Centralisée (${insights.lastFileName})`
        : 'Aucune source importée',
    compSetHikesCount: insights.competitorsRaising.length,
    compSetDropsCount: insights.competitorsLowering.length,
    compSetAvgDelta1dEur,
    compSetAvgDelta7dEur,
    channelMix,
    dailyRows,
  };
}

