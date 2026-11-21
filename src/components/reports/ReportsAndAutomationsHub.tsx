import React, { useState, useMemo, useEffect } from 'react';
import {
  Download,
  AlertTriangle,
  Clock,
  Sparkles,
  Check,
} from 'lucide-react';
import { EventItem, Hotel } from '../../types';
import { downloadGenericCsv, getCategoryLabel } from '../../utils/helpers';
import { addDaysIso, getTodayIsoDate } from '../../utils/eventFilterUtils';
import {
  getAllCentralizedCompetitiveSummaries,
  getCompetitiveIntelligenceInsights,
  RateEvolutionMetric,
} from '../../services/competitiveRateRepository';
import {
  buildUnifiedHotelPerformance,
  computeOccupancyPct,
  computeRevPAR,
  subscribeRMSUpdates,
} from '../../services/rmsMetricsEngine';
import {
  getDailyInventoryStateMap,
  getHotelPickupHorizonSummary,
  getAllInventoryHistory,
} from '../../services/inventoryAvailabilityService';
import { getOperationalRecordMap } from '../../services/operationalDataRepository';
import {
  getRateIntelligenceRecords,
  getDecisionAuditLog,
  DailyRateIntelligence,
} from '../../services/rateIntelligenceService';
import { getHotelRMSConfig } from '../../services/rmsSettingsService';
import { useAuth } from '../../contexts/AuthContext';

interface ReportsAndAutomationsHubProps {
  hotel?: Hotel;
  events?: EventItem[];
  onShowToast: (msg: string) => void;
  onNavigateToDecisionCenter?: () => void;
}

type ReportType =
  | 'daily'
  | 'weekly'
  | 'monthly'
  | 'pickup'
  | 'competitors'
  | 'events'
  | 'channel'
  | 'decisions';

export const ReportsAndAutomationsHub: React.FC<ReportsAndAutomationsHubProps> = ({
  hotel,
  events = [],
  onShowToast,
  onNavigateToDecisionCenter,
}) => {
  const { user } = useAuth();
  const [selectedReport, setSelectedReport] = useState<ReportType>('daily');
  const todayStr = React.useMemo(() => getTodayIsoDate(), []);
  const [periodStartDate, setPeriodStartDate] = useState<string>(() => getTodayIsoDate());
  const [rmsVersion, setRmsVersion] = useState(0);

  const hotelName = hotel?.name || 'Folkestone Chartrons (3★)';
  const totalRooms = Math.max(1, hotel?.roomCount || 44);
  const baseADR = hotel?.baseADR || 124;

  const activeHotelObj = useMemo<Hotel>(
    () =>
      hotel || {
        id: 'hotel-opera',
        name: hotelName,
        group: 'Flowtym',
        city: 'Paris',
        country: 'France',
        address: '',
        lat: 48.8722,
        lng: 2.3245,
        stars: 4,
        roomCount: totalRooms,
        segment: 'Boutique',
        baseADR,
      },
    [hotel, hotelName, totalRooms, baseADR]
  );

  useEffect(() => {
    return subscribeRMSUpdates((payload) => {
      if (!payload.hotelId || payload.hotelId === activeHotelObj.id) {
        setRmsVersion((v) => v + 1);
      }
    });
  }, [activeHotelObj.id]);

  const rmsConfig = useMemo(
    () => getHotelRMSConfig(activeHotelObj),
    [activeHotelObj, rmsVersion]
  );

  const unifiedPerf = useMemo(
    () => buildUnifiedHotelPerformance(activeHotelObj, events, 30),
    [activeHotelObj, events, rmsVersion]
  );

  const invMap = useMemo(
    () => getDailyInventoryStateMap(activeHotelObj.id),
    [activeHotelObj.id, rmsVersion]
  );

  const invHistory = useMemo(
    () => getAllInventoryHistory(activeHotelObj.id),
    [activeHotelObj.id, rmsVersion]
  );

  const pickupHorizonSummary = useMemo(
    () => getHotelPickupHorizonSummary(activeHotelObj.id, totalRooms),
    [activeHotelObj.id, totalRooms, rmsVersion]
  );

  const opMap = useMemo(
    () => getOperationalRecordMap(activeHotelObj.id),
    [activeHotelObj.id, rmsVersion]
  );

  const rateRecords = useMemo(
    () => getRateIntelligenceRecords(activeHotelObj, events),
    [activeHotelObj, events, rmsVersion]
  );

  const rateRecordMap = useMemo(() => {
    const map = new Map<string, DailyRateIntelligence>();
    rateRecords.forEach((r) => map.set(r.dateStr, r));
    return map;
  }, [rateRecords]);

  const auditLog = useMemo(
    () => getDecisionAuditLog().filter((d) => d.hotelId === activeHotelObj.id),
    [activeHotelObj.id, rmsVersion]
  );

  const compSummaries = useMemo(
    () => getAllCentralizedCompetitiveSummaries(activeHotelObj.id),
    [activeHotelObj.id, rmsVersion]
  );

  const compInsights = useMemo(
    () => getCompetitiveIntelligenceInsights(activeHotelObj, () => unifiedPerf.avgAdrEur || baseADR),
    [activeHotelObj, unifiedPerf.avgAdrEur, baseADR, rmsVersion]
  );

  const liveCompetitorBenchmark = useMemo(() => {
    if (!compInsights.hasRealData || compSummaries.length === 0) {
      return {
        hasRealData: false,
        ourAdrEur: unifiedPerf.avgAdrEur || baseADR,
        ourOccPct: unifiedPerf.avgOccupancyPct,
        marketMedianEur: null as number | null,
        ari: null as number | null,
        gapVsMedianEur: null as number | null,
        rows: [] as Array<{
          name: string;
          stars: number;
          roomType: string;
          ratePlan: string;
          bookingConditions: string;
          avgRateEur: number | null;
          latestRateEur: number | null;
          gapVsHotelEur: number | null;
          ari: number | null;
          delta1d: RateEvolutionMetric | null;
          delta7d: RateEvolutionMetric | null;
          delta30d: RateEvolutionMetric | null;
          soldOutDays: number;
          datesCovered: number;
          lastObservedAt: string;
          fileName: string;
        }>,
      };
    }

    const ourAdrEur = Math.round((unifiedPerf.avgAdrEur || baseADR) * 10) / 10;
    const validMedians = compSummaries
      .map((s) => s.medianEur)
      .filter((v): v is number => typeof v === 'number' && v > 0);
    const marketMedianEur = validMedians.length
      ? Math.round((validMedians.reduce((a, b) => a + b, 0) / validMedians.length) * 10) / 10
      : null;

    const mapComp = new Map<
      string,
      {
        stars: number;
        roomType: string;
        ratePlan: string;
        bookingConditions: string;
        rates: number[];
        latestRateEur: number | null;
        latestDate: string;
        delta1d: RateEvolutionMetric | null;
        delta7d: RateEvolutionMetric | null;
        delta30d: RateEvolutionMetric | null;
        soldOutDays: number;
        datesCovered: number;
        lastObservedAt: string;
        fileName: string;
      }
    >();

    for (const day of compSummaries) {
      for (const c of day.competitors) {
        const entry = mapComp.get(c.competitorName) || {
          stars: c.stars,
          roomType: c.roomType,
          ratePlan: c.ratePlan,
          bookingConditions: c.bookingConditions,
          rates: [],
          latestRateEur: null,
          latestDate: '',
          delta1d: null,
          delta7d: null,
          delta30d: null,
          soldOutDays: 0,
          datesCovered: 0,
          lastObservedAt: c.observedAt,
          fileName: c.fileName,
        };
        entry.datesCovered++;
        if (c.isSoldOut) entry.soldOutDays++;
        if (c.rateEur !== null && c.rateEur > 0) entry.rates.push(c.rateEur);
        if (!entry.latestDate || day.dateStr >= entry.latestDate) {
          entry.latestDate = day.dateStr;
          entry.latestRateEur = c.rateEur;
          entry.roomType = c.roomType;
          entry.ratePlan = c.ratePlan;
          entry.bookingConditions = c.bookingConditions;
          entry.lastObservedAt = c.observedAt;
          entry.fileName = c.fileName;
          entry.delta1d = c.evolutions['1d'];
          entry.delta7d = c.evolutions['7d'];
          entry.delta30d = c.evolutions['30d'];
        }
        mapComp.set(c.competitorName, entry);
      }
    }

    const rows = Array.from(mapComp.entries())
      .map(([name, v]) => {
        const avgRateEur = v.rates.length
          ? Math.round((v.rates.reduce((a, b) => a + b, 0) / v.rates.length) * 10) / 10
          : null;
        const refRate = avgRateEur ?? v.latestRateEur;
        const gapVsHotelEur = refRate !== null ? Math.round((refRate - ourAdrEur) * 10) / 10 : null;
        const ari = refRate !== null && ourAdrEur > 0 ? Math.round((refRate / ourAdrEur) * 1000) / 10 : null;
        return {
          name,
          stars: v.stars,
          roomType: v.roomType,
          ratePlan: v.ratePlan,
          bookingConditions: v.bookingConditions,
          avgRateEur,
          latestRateEur: v.latestRateEur,
          gapVsHotelEur,
          ari,
          delta1d: v.delta1d,
          delta7d: v.delta7d,
          delta30d: v.delta30d,
          soldOutDays: v.soldOutDays,
          datesCovered: v.datesCovered,
          lastObservedAt: v.lastObservedAt,
          fileName: v.fileName,
        };
      })
      .sort((a, b) => (b.avgRateEur ?? -1) - (a.avgRateEur ?? -1));

    const ari = marketMedianEur && marketMedianEur > 0 ? Math.round((ourAdrEur / marketMedianEur) * 1000) / 10 : null;
    const gapVsMedianEur = marketMedianEur !== null ? Math.round((marketMedianEur - ourAdrEur) * 10) / 10 : null;

    return {
      hasRealData: true,
      ourAdrEur,
      ourOccPct: unifiedPerf.avgOccupancyPct,
      marketMedianEur,
      ari,
      gapVsMedianEur,
      rows,
    };
  }, [compInsights.hasRealData, compSummaries, unifiedPerf.avgAdrEur, unifiedPerf.avgOccupancyPct, baseADR]);

  const formatFrShort = (iso: string) =>
    new Date(`${iso}T00:00:00`).toLocaleDateString('fr-FR', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
    });

  const formatWeekdayFr = (iso: string) => {
    const raw = new Date(`${iso}T00:00:00`).toLocaleDateString('fr-FR', { weekday: 'long' });
    return raw.charAt(0).toUpperCase() + raw.slice(1);
  };

  const periodDates = React.useMemo(() => {
    const startObj = new Date(`${periodStartDate}T00:00:00`);
    const y = startObj.getFullYear();
    const m = startObj.getMonth();
    const monthDays = new Date(y, m + 1, 0).getDate();
    const monthStartIso = `${y}-${String(m + 1).padStart(2, '0')}-01`;
    const monthEndIso = `${y}-${String(m + 1).padStart(2, '0')}-${String(monthDays).padStart(2, '0')}`;
    const monthLabelRaw = startObj.toLocaleDateString('fr-FR', { month: 'long', year: 'numeric' });
    const monthLabel = monthLabelRaw.charAt(0).toUpperCase() + monthLabelRaw.slice(1);

    return {
      todayIso: periodStartDate,
      weekEndIso: addDaysIso(periodStartDate, 6),
      horizon60EndIso: addDaysIso(periodStartDate, 60),
      monthStartIso,
      monthEndIso,
      monthDays,
      monthLabel,
      year: y,
      days7: Array.from({ length: 7 }, (_, i) => addDaysIso(periodStartDate, i)),
    };
  }, [periodStartDate]);

  const weeklyRows = React.useMemo(() => {
    return periodDates.days7.map((dateIso) => {
      const inv = invMap.get(dateIso);
      const op = opMap.get(dateIso);
      const rateRec = rateRecordMap.get(dateIso);
      const matchingEvents = events
        .filter((ev) => ev.category !== 'vacances_scolaires' && dateIso >= ev.startDate && dateIso <= (ev.endDate || ev.startDate))
        .sort((a, b) => b.scoreBreakdown.finalRMScore - a.scoreBreakdown.finalRMScore);

      const hasInv = Boolean(inv || op || rateRec?.hasInternalPmsData);
      const dispo = inv
        ? inv.availableRooms
        : op?.remainingRooms !== null && op?.remainingRooms !== undefined
        ? op.remainingRooms
        : op?.roomsSoldOtb !== null && op?.roomsSoldOtb !== undefined
        ? Math.max(0, totalRooms - op.roomsSoldOtb)
        : rateRec?.hasInternalPmsData
        ? rateRec.remainingRooms
        : null;

      const sold = inv
        ? inv.roomsSold
        : op?.roomsSoldOtb !== null && op?.roomsSoldOtb !== undefined
        ? op.roomsSoldOtb
        : dispo !== null
        ? Math.max(0, totalRooms - dispo)
        : null;

      const occNum =
        inv
          ? inv.occupancyPercent
          : op?.occupancyPercent !== null && op?.occupancyPercent !== undefined
          ? op.occupancyPercent
          : sold !== null
          ? computeOccupancyPct(sold, totalRooms)
          : null;

      const adrNum =
        op?.adrNetEur !== null && op?.adrNetEur !== undefined && op.adrNetEur > 0
          ? Math.round(op.adrNetEur * 100) / 100
          : rateRec?.hasRealBarRate && rateRec.currentBarEur > 0
          ? rateRec.currentBarEur
          : rateRec?.lighthouse?.hasRealCentralizedData && rateRec.suggestedBarEur > 0
          ? rateRec.suggestedBarEur
          : null;

      const revparNum =
        occNum !== null && adrNum !== null ? computeRevPAR(adrNum, occNum) : null;

      const caNum =
        op?.netAccommodationRevenue !== null && op?.netAccommodationRevenue !== undefined && op.netAccommodationRevenue > 0
          ? Math.round(op.netAccommodationRevenue)
          : sold !== null && adrNum !== null
          ? Math.round(sold * adrNum)
          : null;

      const pickup1d = inv ? inv.pickup1d : op?.pickup1d ?? (rateRec?.hasInternalPmsData ? rateRec.pickup24h : null);
      const leadTimeDays = inv?.leadTimeDaysAvg ?? op?.leadTimeDaysAvg ?? rateRec?.leadTimeDaysAvg ?? null;
      const basePrice = rateRec?.hasRealBarRate ? rateRec.currentBarEur : null;
      const suggestedPrice =
        rateRec && (rateRec.hasRealBarRate || rateRec.lighthouse?.hasRealCentralizedData)
          ? rateRec.suggestedBarEur
          : null;
      const sugDeltaNum =
        basePrice !== null && suggestedPrice !== null ? Math.round(suggestedPrice - basePrice) : null;
      const pctStr =
        basePrice && sugDeltaNum !== null
          ? `${sugDeltaNum >= 0 ? '+' : ''}${Math.round((sugDeltaNum / basePrice) * 1000) / 10}%`
          : 'N/D';

      const cancel = op?.cancellationsCount ?? 0;

      return {
        date: dateIso,
        day: formatWeekdayFr(dateIso),
        hasInv,
        dispo,
        sold,
        occNum,
        occ: occNum !== null ? `${occNum.toFixed(1).replace('.', ',')} %` : 'N/D',
        adrNum,
        adr: adrNum !== null ? `${adrNum.toFixed(2).replace('.', ',')} €` : 'N/D',
        revparNum,
        revpar: revparNum !== null ? `${revparNum.toFixed(2).replace('.', ',')} €` : 'N/D',
        caNum,
        ca: caNum !== null ? `${caNum.toLocaleString('fr-FR')} €` : 'N/D',
        pickup1d,
        leadTimeDays,
        event: matchingEvents[0]?.title || rateRec?.eventTitle || '—',
        yield:
          rateRec && (rateRec.hasRealBarRate || rateRec.lighthouse?.hasRealCentralizedData || hasInv)
            ? rateRec.rmRecommendation.strategyLabel
            : 'En attente de données',
        basePrice,
        suggestedPrice,
        sugDelta: sugDeltaNum !== null ? `${sugDeltaNum >= 0 ? '+' : ''}${sugDeltaNum} €` : 'N/D',
        pct: pctStr,
        tension: rateRec?.lighthouse?.pressureScore ? `${rateRec.lighthouse.pressureScore}%` : 'N/D',
        score: matchingEvents[0]?.scoreBreakdown.finalRMScore ?? rateRec?.rmScore ?? null,
        action:
          rateRec?.rmRecommendation?.epistemologicalExplanation?.recommandationAction ||
          (matchingEvents[0]?.hotelImpacts?.[activeHotelObj.id]?.recommendedAction) ||
          'En attente de relevés',
        cancel,
        lastModifiedAt: inv?.lastManualEditAt || inv?.updatedAt || null,
        lastModifiedBy: inv?.updatedBy || null,
      };
    });
  }, [periodDates.days7, invMap, opMap, rateRecordMap, events, totalRooms, activeHotelObj.id]);

  // Daily situation & typology breakdown for periodStartDate
  const dailySituation = React.useMemo(() => {
    const dayRow = weeklyRows[0];
    const dayInv = invMap.get(periodStartDate);
    const dayRateRec = rateRecordMap.get(periodStartDate);
    const dayHistory = invHistory.filter((h) => h.stayDate === periodStartDate);

    let typologies: Array<{
      name: string;
      capacity: number;
      sold: number | null;
      available: number | null;
      occPct: number | null;
      adrEur: number | null;
      revparEur: number | null;
      statusLabel: string;
      statusTone: 'rose' | 'amber' | 'emerald' | 'slate';
    }> = [];

    if (dayRateRec?.roomCategories?.length && (dayRow?.hasInv || dayRateRec.hasRealBarRate)) {
      typologies = dayRateRec.roomCategories.map((rc) => {
        const cap = Math.max(1, rc.totalRooms);
        const avail = dayRow?.hasInv ? Math.min(cap, Math.max(0, rc.availableRooms)) : null;
        const sold = avail !== null ? Math.max(0, cap - avail) : null;
        const occPct = sold !== null ? computeOccupancyPct(sold, cap) : null;
        const adrEur = rc.currentBarEur > 0 ? rc.currentBarEur : rc.adrNetEur > 0 ? rc.adrNetEur : null;
        const revparEur = occPct !== null && adrEur !== null ? computeRevPAR(adrEur, occPct) : null;
        let statusLabel = 'En attente';
        let statusTone: 'rose' | 'amber' | 'emerald' | 'slate' = 'slate';
        if (avail !== null) {
          if (avail === 0) {
            statusLabel = 'Complet (Fermé)';
            statusTone = 'rose';
          } else if (avail <= 2) {
            statusLabel = 'Dernière(s) ch.';
            statusTone = 'amber';
          } else {
            statusLabel = 'Ouverte à la vente';
            statusTone = 'emerald';
          }
        }
        return {
          name: rc.name,
          capacity: cap,
          sold,
          available: avail,
          occPct,
          adrEur,
          revparEur,
          statusLabel,
          statusTone,
        };
      });
    } else if (rmsConfig.roomTypologies?.length && dayRow?.dispo !== null && dayRow?.dispo !== undefined) {
      const cfgTotal = Math.max(
        1,
        rmsConfig.roomTypologies.reduce((s, t) => s + (t.totalRooms || 0), 0)
      );
      let remainingToDistribute = dayRow.dispo;
      typologies = rmsConfig.roomTypologies.map((t, idx) => {
        const cap = Math.max(1, t.totalRooms || 1);
        const shareAvail =
          idx === rmsConfig.roomTypologies.length - 1
            ? Math.min(cap, Math.max(0, remainingToDistribute))
            : Math.min(cap, Math.max(0, Math.round((dayRow.dispo! * cap) / cfgTotal)));
        remainingToDistribute = Math.max(0, remainingToDistribute - shareAvail);
        const sold = Math.max(0, cap - shareAvail);
        const occPct = computeOccupancyPct(sold, cap);
        const adrEur = dayRow.adrNum !== null ? Math.max(0, Math.round(dayRow.adrNum + (t.baseOffsetEur || 0))) : null;
        const revparEur = adrEur !== null ? computeRevPAR(adrEur, occPct) : null;
        return {
          name: t.name,
          capacity: cap,
          sold,
          available: shareAvail,
          occPct,
          adrEur,
          revparEur,
          statusLabel:
            shareAvail === 0
              ? 'Complet (Fermé)'
              : shareAvail <= 2
              ? 'Dernière(s) ch.'
              : 'Ouverte à la vente',
          statusTone: shareAvail === 0 ? 'rose' : shareAvail <= 2 ? 'amber' : 'emerald',
        };
      });
    }

    return {
      dayRow,
      dayInv,
      dayRateRec,
      dayHistory,
      typologies,
    };
  }, [weeklyRows, invMap, rateRecordMap, invHistory, periodStartDate, rmsConfig.roomTypologies]);

  const territorialEventsRows = React.useMemo(() => {
    return events
      .filter((ev) => ev.category !== 'vacances_scolaires')
      .sort((a, b) => b.scoreBreakdown.finalRMScore - a.scoreBreakdown.finalRMScore)
      .map((ev) => {
        const hotelImp = ev.hotelImpacts?.[activeHotelObj.id];
        const distNum = hotelImp?.distanceKm ?? 0;
        const boostPct = hotelImp?.estimatedADRBoostPercent ?? 0;
        const actionStr = hotelImp?.recommendedAction || 'Suivi tarifaire standard';
        return {
          title: ev.title,
          cat: getCategoryLabel(ev.category),
          start: ev.startDate,
          end: ev.endDate || ev.startDate,
          venue: ev.venueName || ev.city,
          paxNum: ev.expectedAttendance || 0,
          pax: ev.expectedAttendance ? `${ev.expectedAttendance.toLocaleString('fr-FR')} pax` : 'N/D',
          distNum,
          dist: distNum > 0 ? `${distNum.toFixed(1)} km` : 'Proximité',
          score: ev.scoreBreakdown.finalRMScore,
          boost: `+${boostPct} %`,
          csvBoost: `+${boostPct}%`,
          action: actionStr,
          csvAction: actionStr,
        };
      });
  }, [events, activeHotelObj.id]);

  const decisionsAuditRows = React.useMemo(() => {
    return auditLog.map((d) => {
      const delta = d.finalRateEur - d.originalRateEur;
      return {
        id: d.id,
        date: d.dateStr,
        cat: 'BAR / Standard',
        oldNum: d.originalRateEur,
        sugNum: d.suggestedRateEur,
        valNum: d.finalRateEur,
        oldP: `${d.originalRateEur} €`,
        sugP: `${d.suggestedRateEur} €`,
        valP: `${d.finalRateEur} €`,
        delta: `${delta >= 0 ? '+' : ''}${delta} €`,
        reason: d.reasonText,
        user: d.userEmail,
        status: d.action === 'accept' ? 'Appliquée' : d.action === 'modify' ? 'Modifiée' : 'Refusée',
      };
    });
  }, [auditLog]);

  // Real channel mix from unifiedPerf (empty if 0 real room-nights sold)
  const channelPerformanceData = React.useMemo(() => {
    if (!unifiedPerf.channelMix || unifiedPerf.channelMix.length === 0) return [];
    return unifiedPerf.channelMix.map((c) => ({
      canal: c.channel,
      segment: 'Consolidé',
      chambres: c.roomNights,
      ca: c.revenueEur,
      part: c.sharePercent,
      annulations: 0,
      commissionRate: c.commissionPct,
      netRevenue: c.netRevenueEur,
    }));
  }, [unifiedPerf.channelMix]);

  // 2. Gestion des Exports CSV réels
  const handleExportCsv = (type: string) => {
    if (type === 'production') {
      const headers = [
        'Date',
        'Jour',
        'Chambres disponibles',
        'Chambres vendues',
        'Taux Occupation %',
        'Pickup 24h',
        'Lead Time (jours)',
        'ADR HT (€)',
        'RevPAR HT (€)',
        'CA Hébergement HT (€)',
        'Annulations',
      ];
      const rows = weeklyRows.map((r) => [
        r.date,
        r.day,
        r.dispo ?? 'N/D',
        r.sold ?? 'N/D',
        r.occNum ?? 'N/D',
        r.pickup1d ?? 'N/D',
        r.leadTimeDays ?? 'N/D',
        r.adrNum ?? 'N/D',
        r.revparNum ?? 'N/D',
        r.caNum ?? 'N/D',
        r.cancel,
      ]);
      const fileName = `production_flowtym_${activeHotelObj.id}_${periodDates.year}.csv`;
      downloadGenericCsv(fileName, headers, rows);
      onShowToast(`Export CSV téléchargé : ${fileName}`);
    } else if (type === 'decisions') {
      const headers = [
        'ID Décision',
        'Date séjour',
        'Catégorie',
        'Tarif initial (€)',
        'Tarif suggéré (€)',
        'Tarif validé (€)',
        'Variation (€)',
        'Statut',
        'Motif Revenue Management',
        'Opérateur',
      ];
      const rows = decisionsAuditRows.map((d) => [
        d.id,
        d.date,
        d.cat,
        d.oldNum,
        d.sugNum,
        d.valNum,
        d.delta,
        d.status,
        d.reason,
        d.user,
      ]);
      downloadGenericCsv('decisions_tarifaires_audit.csv', headers, rows);
      onShowToast('Export CSV téléchargé : decisions_tarifaires_audit.csv');
    } else if (type === 'tarifs') {
      const headers = [
        'Date',
        'Jour',
        'Prix public (€)',
        'Prix suggéré Flowtym (€)',
        'Écart (€)',
        'Écart (%)',
        'TO Prévisionnel %',
        'Tension Marché %',
        'Score RM (0-100)',
        'Action Yield conseillée',
      ];
      const rows = weeklyRows.map((r) => [
        r.date,
        r.day,
        r.basePrice ?? 'N/D',
        r.suggestedPrice ?? 'N/D',
        r.sugDelta,
        r.pct,
        r.occNum ?? 'N/D',
        r.tension,
        r.score ?? 'N/D',
        r.action,
      ]);
      downloadGenericCsv('tarifs_recommandes_flowtym.csv', headers, rows);
      onShowToast('Export CSV téléchargé : tarifs_recommandes_flowtym.csv');
    } else if (type === 'evenements') {
      const headers = [
        'Titre événement',
        'Catégorie',
        'Date début',
        'Date fin',
        'Lieu / Venue',
        'Affluence estimée (pax)',
        'Distance hôtel (km)',
        'Score RM (0-100)',
        'Impact RevPAR estimé',
        'Action RM préconisée',
      ];
      const rows = territorialEventsRows.map((ev) => [
        ev.title,
        ev.cat,
        ev.start,
        ev.end,
        ev.venue,
        ev.paxNum,
        ev.distNum,
        ev.score,
        ev.csvBoost,
        ev.csvAction,
      ]);
      downloadGenericCsv('evenements_impact_territoire.csv', headers, rows);
      onShowToast('Export CSV téléchargé : evenements_impact_territoire.csv');
    } else if (type === 'competitors') {
      const headers = [
        'Concurrent',
        'Chambre',
        'Plan tarifaire',
        'Conditions',
        'Tarif moyen (€)',
        'Dernier tarif relevé (€)',
        'Écart vs Hôtel (€)',
        'ARI',
        'Évolution J-1 (€)',
        'Évolution J-7 (€)',
        'Évolution J-30 (€)',
        'Jours complets',
        'Dates suivies',
        'Source fichier',
        'Dernier relevé',
      ];
      const rows = liveCompetitorBenchmark.rows.map((r) => [
        r.name,
        r.roomType,
        r.ratePlan,
        r.bookingConditions,
        r.avgRateEur ?? 'N/D',
        r.latestRateEur ?? 'N/D',
        r.gapVsHotelEur ?? 'N/D',
        r.ari ?? 'N/D',
        r.delta1d?.deltaEur ?? 'N/D',
        r.delta7d?.deltaEur ?? 'N/D',
        r.delta30d?.deltaEur ?? 'N/D',
        r.soldOutDays,
        r.datesCovered,
        r.fileName,
        r.lastObservedAt,
      ]);
      downloadGenericCsv('benchmark_concurrentiel_centralise.csv', headers, rows);
      onShowToast('Export CSV téléchargé : benchmark_concurrentiel_centralise.csv');
    }
  };

  // Aggregations for reportMeta KPIs (100% real data, N/D when missing)
  const weeklyAgg = React.useMemo(() => {
    const withOcc = weeklyRows.filter((r) => r.occNum !== null);
    const withAdr = weeklyRows.filter((r) => r.adrNum !== null);
    const withRevpar = weeklyRows.filter((r) => r.revparNum !== null);
    const totalSold = weeklyRows.reduce((s, r) => s + (r.sold || 0), 0);
    const totalCa = weeklyRows.reduce((s, r) => s + (r.caNum || 0), 0);
    const totalPickup = weeklyRows.reduce((s, r) => s + (r.pickup1d || 0), 0);
    return {
      hasOcc: withOcc.length > 0,
      avgOcc: withOcc.length > 0 ? Math.round((withOcc.reduce((s, r) => s + (r.occNum || 0), 0) / withOcc.length) * 10) / 10 : null,
      avgAdr: withAdr.length > 0 ? Math.round((withAdr.reduce((s, r) => s + (r.adrNum || 0), 0) / withAdr.length) * 100) / 100 : null,
      avgRevpar: withRevpar.length > 0 ? Math.round((withRevpar.reduce((s, r) => s + (r.revparNum || 0), 0) / withRevpar.length) * 100) / 100 : null,
      totalSold,
      totalCa,
      totalPickup,
      datesCount: withOcc.length,
    };
  }, [weeklyRows]);

  const directSharePct = React.useMemo(() => {
    if (channelPerformanceData.length === 0) return null;
    const direct = channelPerformanceData
      .filter((c) => c.canal.toLowerCase().includes('direct'))
      .reduce((s, c) => s + c.part, 0);
    return Math.round(direct * 10) / 10;
  }, [channelPerformanceData]);

  const otaSharePct = React.useMemo(() => {
    if (channelPerformanceData.length === 0) return null;
    const ota = channelPerformanceData
      .filter((c) => c.commissionRate >= 10)
      .reduce((s, c) => s + c.part, 0);
    return Math.round(ota * 10) / 10;
  }, [channelPerformanceData]);

  const totalCommissionsEur = React.useMemo(() => {
    if (channelPerformanceData.length === 0) return null;
    return channelPerformanceData.reduce((s, c) => s + Math.round(c.ca * (c.commissionRate / 100)), 0);
  }, [channelPerformanceData]);

  const pendingRecsCount = React.useMemo(
    () =>
      rateRecords.filter(
        (r) => r.status === 'pending' && (r.hasRealBarRate || r.lighthouse?.hasRealCentralizedData || r.hasInternalPmsData)
      ).length,
    [rateRecords]
  );

  // Données et configuration par sous-rapport sélectionné
  const reportMeta = {
    daily: {
      title: 'Rapport quotidien',
      period: `${periodStartDate === todayStr ? "Aujourd'hui" : 'Date sélectionnée'} : ${formatFrShort(periodStartDate)} — ${hotelName}`,
      desc: 'Synthèse en direct de la journée, du remplissage, du pickup des dernières 24h et des arbitrages tarifaires.',
      badge: dailySituation.dayRow?.hasInv ? 'DONNÉES RÉELLES' : 'EN ATTENTE DE DONNÉES',
      badgeColor: dailySituation.dayRow?.hasInv
        ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/70'
        : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700',
      kpis: [
        {
          label: 'OCCUPATION',
          value: dailySituation.dayRow?.occ ?? 'N/D',
          sub:
            dailySituation.dayRow?.sold !== null && dailySituation.dayRow?.sold !== undefined
              ? `${dailySituation.dayRow.sold} vendues · ${dailySituation.dayRow.dispo} dispo / ${totalRooms}`
              : `Capacité : ${totalRooms} chambres`,
          color: 'slate',
          badge: dailySituation.dayRow?.hasInv ? 'OBSERVÉ' : 'N/D',
        },
        {
          label: 'ADR / BAR',
          value: dailySituation.dayRow?.adr ?? 'N/D',
          sub: 'Tarif moyen / BAR enregistré',
          color: 'slate',
          badge: dailySituation.dayRow?.adrNum !== null ? 'RÉEL' : 'N/D',
        },
        {
          label: 'REVPAR',
          value: dailySituation.dayRow?.revpar ?? 'N/D',
          sub: 'ADR × Taux d’occupation',
          color: 'slate',
          badge: dailySituation.dayRow?.revparNum !== null ? 'CALCULÉ' : 'N/D',
        },
        {
          label: 'PICKUP 24H & LEAD TIME',
          value:
            dailySituation.dayRow?.pickup1d !== null && dailySituation.dayRow?.pickup1d !== undefined
              ? `${dailySituation.dayRow.pickup1d > 0 ? '+' : ''}${dailySituation.dayRow.pickup1d} ch.`
              : 'N/D',
          sub:
            dailySituation.dayRow?.leadTimeDays !== null && dailySituation.dayRow?.leadTimeDays !== undefined
              ? `Lead Time moyen : J-${dailySituation.dayRow.leadTimeDays}`
              : 'Lead Time : N/D',
          color: 'emerald',
          badge: dailySituation.dayRow?.hasInv ? 'SUIVI ACTIF' : 'EN ATTENTE',
        },
      ],
    },
    weekly: {
      title: 'Rapport hebdomadaire',
      period: `Horizon 7 jours : ${formatFrShort(periodDates.todayIso)} → ${formatFrShort(periodDates.weekEndIso)} — ${hotelName}`,
      desc: 'Vision consolidée des 7 jours sélectionnés : rythme de montée en charge (pickup), disponibilités et événements.',
      badge: '7 JOURS',
      badgeColor: 'bg-violet-50 dark:bg-violet-950/40 text-violet-800 dark:text-violet-300 border-violet-200 dark:border-violet-800/70',
      kpis: [
        {
          label: 'OCCUPATION MOYENNE',
          value: weeklyAgg.avgOcc !== null ? `${weeklyAgg.avgOcc.toFixed(1).replace('.', ',')} %` : 'N/D',
          sub: weeklyAgg.hasOcc
            ? `${weeklyAgg.totalSold} ch. vendues sur ${weeklyAgg.datesCount} date(s) alimentée(s)`
            : `Aucune donnée sur la semaine (${totalRooms * 7} ch.-nuits)`,
          color: 'slate',
          badge: weeklyAgg.hasOcc ? 'CALCULÉ' : 'N/D',
        },
        {
          label: 'ADR MOYEN',
          value: weeklyAgg.avgAdr !== null ? `${weeklyAgg.avgAdr.toFixed(2).replace('.', ',')} €` : 'N/D',
          sub: 'Moyenne des tarifs réels de la période',
          color: 'slate',
          badge: weeklyAgg.avgAdr !== null ? 'CALCULÉ' : 'N/D',
        },
        {
          label: 'REVPAR MOYEN',
          value: weeklyAgg.avgRevpar !== null ? `${weeklyAgg.avgRevpar.toFixed(2).replace('.', ',')} €` : 'N/D',
          sub: 'Performance moyenne sur les dates renseignées',
          color: 'slate',
          badge: weeklyAgg.avgRevpar !== null ? 'CALCULÉ' : 'N/D',
        },
        {
          label: 'CA HÉBERGEMENT SEMAINE',
          value: weeklyAgg.totalCa > 0 ? `${weeklyAgg.totalCa.toLocaleString('fr-FR')} €` : 'N/D',
          sub: `Pickup cumulé 24h : ${weeklyAgg.totalPickup > 0 ? `+${weeklyAgg.totalPickup}` : weeklyAgg.totalPickup} ch.`,
          color: 'emerald',
          badge: weeklyAgg.totalCa > 0 ? 'CONSOLIDÉ' : 'EN ATTENTE',
        },
      ],
    },
    monthly: {
      title: 'Rapport mensuel',
      period: `Horizon 30 jours (${periodDates.monthLabel}) — ${hotelName}`,
      desc: 'Bilan consolidé sur 30 jours : taux d\'occupation, ADR moyen, mix de distribution et disponibilités réelles.',
      badge: 'HORIZON 30J',
      badgeColor: 'bg-blue-50 dark:bg-blue-950/40 text-blue-800 dark:text-blue-300 border-blue-200 dark:border-blue-800/70',
      kpis: [
        {
          label: 'OCCUPATION MOYENNE',
          value: unifiedPerf.hasRealInventoryData ? `${unifiedPerf.avgOccupancyPct} %` : 'N/D',
          sub: unifiedPerf.hasRealInventoryData
            ? `${unifiedPerf.totalRoomsSold} ch. vendues · capacité ${totalRooms} ch./j`
            : 'Aucune donnée d’inventaire enregistrée',
          color: 'slate',
          badge: unifiedPerf.hasRealInventoryData ? 'CONSOLIDÉ' : 'N/D',
        },
        {
          label: 'ADR MOYEN',
          value: unifiedPerf.avgAdrEur > 0 ? `${unifiedPerf.avgAdrEur.toFixed(2).replace('.', ',')} €` : 'N/D',
          sub: unifiedPerf.avgOccupancyN1Pct !== null ? `Occ. N-1 : ${unifiedPerf.avgOccupancyN1Pct}%` : 'Historique N-1 non importé',
          color: 'slate',
          badge: unifiedPerf.avgAdrEur > 0 ? 'CALCULÉ' : 'N/D',
        },
        {
          label: 'REVPAR MOYEN',
          value: unifiedPerf.avgRevparEur > 0 ? `${unifiedPerf.avgRevparEur.toFixed(2).replace('.', ',')} €` : 'N/D',
          sub: 'Revenu par chambre disponible',
          color: 'slate',
          badge: unifiedPerf.avgRevparEur > 0 ? 'CALCULÉ' : 'N/D',
        },
        {
          label: 'CA HÉBERGEMENT PROJETÉ',
          value: unifiedPerf.totalProjectedRevenueEur > 0 ? `${unifiedPerf.totalProjectedRevenueEur.toLocaleString('fr-FR')} €` : 'N/D',
          sub: `${unifiedPerf.highDemandDaysCount} jour(s) à forte demande`,
          color: 'emerald',
          badge: unifiedPerf.totalProjectedRevenueEur > 0 ? 'CALCULÉ' : 'EN ATTENTE',
        },
      ],
    },
    pickup: {
      title: 'Analyse du pickup & Lead Time',
      period: `Historique réel des variations d'inventaire (J-1 à J-90) — ${hotelName}`,
      desc: 'Mesure exacte des variations de chambres disponibles à la vente et du délai d’anticipation (Lead Time) calculés depuis Supabase.',
      badge: pickupHorizonSummary.hasRealHistory ? 'HISTORIQUE SUPABASE' : 'EN ATTENTE DE MOUVEMENTS',
      badgeColor: pickupHorizonSummary.hasRealHistory
        ? 'bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 border-amber-200 dark:border-amber-800/70'
        : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700',
      kpis: [
        {
          label: 'PICKUP NET 24H (J-1)',
          value: pickupHorizonSummary.hasRealHistory
            ? `${pickupHorizonSummary.pickup1d > 0 ? '+' : ''}${pickupHorizonSummary.pickup1d} ch.`
            : 'N/D',
          sub: `J-3 : ${pickupHorizonSummary.pickup3d > 0 ? '+' : ''}${pickupHorizonSummary.pickup3d} ch. · J-7 : ${pickupHorizonSummary.pickup7d > 0 ? '+' : ''}${pickupHorizonSummary.pickup7d} ch.`,
          color: 'slate',
          badge: pickupHorizonSummary.hasRealHistory ? 'MESURÉ' : 'N/D',
        },
        {
          label: 'PICKUP NET 30 JOURS',
          value: pickupHorizonSummary.hasRealHistory
            ? `${pickupHorizonSummary.pickup30d > 0 ? '+' : ''}${pickupHorizonSummary.pickup30d} ch.`
            : 'N/D',
          sub: `${pickupHorizonSummary.totalHistoryEvents} mouvement(s) d’inventaire journalisés`,
          color: 'slate',
          badge: pickupHorizonSummary.hasRealHistory ? 'HISTORISÉ' : 'N/D',
        },
        {
          label: 'LEAD TIME MOYEN',
          value: pickupHorizonSummary.avgLeadTimeDays !== null ? `J-${pickupHorizonSummary.avgLeadTimeDays}` : 'N/D',
          sub: 'Écart moyen entre date de modification et séjour',
          color: 'slate',
          badge: pickupHorizonSummary.avgLeadTimeDays !== null ? 'OBSERVÉ' : 'N/D',
        },
        {
          label: 'VÉLOCITÉ / DATES SUIVIES',
          value: pickupHorizonSummary.hasRealHistory ? `${pickupHorizonSummary.bookingVelocityPerDay} ch./j` : '0',
          sub: `${pickupHorizonSummary.totalTrackedDates} date(s) avec inventaire actif`,
          color: 'emerald',
          badge: 'TEMPS RÉEL',
        },
      ],
    },
    competitors: {
      title: 'Analyse des concurrents (CompSet Centralisé)',
      period: liveCompetitorBenchmark.hasRealData
        ? `Source : ${compInsights.lastFileName || 'Base centralisée'} (${compInsights.competitorsTracked.length} concurrents, ${compInsights.totalSnapshots} relevés) — ${hotelName}`
        : `Aucun fichier concurrentiel importé — ${hotelName}`,
      desc: 'Benchmark historisé des tarifs publics, écarts vs notre hôtel, indice ARI et évolutions multi-horizons (J-1, J-3, J-7, J-14, J-30).',
      badge: liveCompetitorBenchmark.hasRealData ? 'BASE CENTRALISÉE' : 'EN ATTENTE D’IMPORT',
      badgeColor: liveCompetitorBenchmark.hasRealData
        ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/70'
        : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700',
      kpis: [
        {
          label: 'MÉDIANE MARCHÉ COMPSET',
          value: liveCompetitorBenchmark.marketMedianEur !== null ? `${liveCompetitorBenchmark.marketMedianEur} €` : 'N/D',
          sub: liveCompetitorBenchmark.hasRealData
            ? `${compInsights.totalDatesCovered} dates suivies · ${compInsights.competitorsTracked.length} concurrents`
            : 'Importez un relevé Lighthouse/OTA dans Sources',
          color: 'slate',
          badge: liveCompetitorBenchmark.hasRealData ? 'MESURÉ' : 'MANQUANT',
        },
        {
          label: 'INDICE TARIFAIRE (ARI)',
          value: liveCompetitorBenchmark.ari !== null ? `${liveCompetitorBenchmark.ari}` : 'N/D',
          sub: `Notre ADR : ${liveCompetitorBenchmark.ourAdrEur > 0 ? `${liveCompetitorBenchmark.ourAdrEur} €` : 'N/D'} vs Médiane ${liveCompetitorBenchmark.marketMedianEur ?? 'N/D'} €`,
          color: 'slate',
          badge: liveCompetitorBenchmark.ari !== null ? 'CALCULÉ' : 'N/D',
        },
        {
          label: 'MOUVEMENTS DÉTECTÉS',
          value: liveCompetitorBenchmark.hasRealData
            ? `${compInsights.competitorsRaising.length} ↑ / ${compInsights.competitorsLowering.length} ↓`
            : '0',
          sub: `${compInsights.highPressurePeriods.length} période(s) à forte pression concurrentielle`,
          color: 'slate',
          badge: 'J-1 À J-30',
        },
        {
          label: 'ÉCART MÉDIAN COMPSET',
          value:
            liveCompetitorBenchmark.gapVsMedianEur !== null
              ? `${liveCompetitorBenchmark.gapVsMedianEur > 0 ? '+' : ''}${liveCompetitorBenchmark.gapVsMedianEur} €`
              : 'N/D',
          sub: `${compInsights.repricingOpportunities.length} opportunité(s) de repositionnement`,
          color: 'emerald',
          badge: liveCompetitorBenchmark.hasRealData ? 'OPPORTUNITÉ' : 'EN ATTENTE',
        },
      ],
    },
    events: {
      title: 'Analyse des événements territoriaux',
      period: `Événements géolocalisés autour de l'hôtel (${territorialEventsRows.length} recensés) — ${hotelName}`,
      desc: 'Détection des pôles d\'attraction générateurs de flux (salons, congrès, concerts) et calcul de l’impact tarifaire.',
      badge: 'INTELLIGENCE TERRITOIRE',
      badgeColor: 'bg-rose-50 dark:bg-rose-950/40 text-rose-800 dark:text-rose-300 border-rose-200 dark:border-rose-800/70',
      kpis: [
        {
          label: 'ÉVÉNEMENTS GÉOLOCALISÉS',
          value: `${territorialEventsRows.length}`,
          sub: 'Dans le bassin de chalandise actif',
          color: 'slate',
          badge: 'GÉOLOCALISÉS',
        },
        {
          label: 'ÉVÉNEMENTS MAJEURS (≥ 70)',
          value: `${territorialEventsRows.filter((e) => e.score >= 70).length}`,
          sub: 'Forte compression attendue',
          color: 'slate',
          badge: 'ALERTES',
        },
        {
          label: 'BOOST ADR MOYEN',
          value:
            territorialEventsRows.length > 0
              ? `+${Math.round(
                  territorialEventsRows.reduce((s, e) => s + parseFloat(e.csvBoost), 0) /
                    territorialEventsRows.length
                )} %`
              : 'N/D',
          sub: 'Moyenne des surcotes suggérées',
          color: 'slate',
          badge: 'CALCULÉ',
        },
        {
          label: 'JOURS FORTE DEMANDE (30J)',
          value: `${unifiedPerf.highDemandDaysCount} j.`,
          sub: 'Dates combinant tension événementielle et marché',
          color: 'emerald',
          badge: 'ACTIF',
        },
      ],
    },
    channel: {
      title: 'Performance par canal de distribution',
      period: `Mix de distribution observé — ${hotelName}`,
      desc: 'Décomposition du chiffre d\'affaires par canal, part de vente directe et poids des commissions intermédiaires.',
      badge: channelPerformanceData.length > 0 ? 'MIX CALCULÉ' : 'EN ATTENTE DE DONNÉES',
      badgeColor: 'bg-teal-50 dark:bg-teal-950/40 text-teal-800 dark:text-teal-300 border-teal-200 dark:border-teal-800/70',
      kpis: [
        {
          label: 'PART CANAL DIRECT',
          value: directSharePct !== null ? `${directSharePct} %` : 'N/D',
          sub: 'Site web direct & réservations directes',
          color: 'slate',
          badge: directSharePct !== null ? 'MESURÉ' : 'N/D',
        },
        {
          label: 'PART DES OTA',
          value: otaSharePct !== null ? `${otaSharePct} %` : 'N/D',
          sub: 'Canaux commissionnés (Booking, Expedia, GDS)',
          color: 'slate',
          badge: otaSharePct !== null ? 'MESURÉ' : 'N/D',
        },
        {
          label: 'COMMISSIONS ESTIMÉES',
          value: totalCommissionsEur !== null ? `${totalCommissionsEur.toLocaleString('fr-FR')} €` : 'N/D',
          sub: 'Coût d’intermédiation calculé sur le CA réel',
          color: 'slate',
          badge: totalCommissionsEur !== null ? 'CALCULÉ' : 'N/D',
        },
        {
          label: 'CHAMBRES-NUITS VENDUES',
          value: unifiedPerf.totalRoomsSold > 0 ? `${unifiedPerf.totalRoomsSold}` : '0',
          sub: `Horizon 30j · Lead Time ${pickupHorizonSummary.avgLeadTimeDays !== null ? `J-${pickupHorizonSummary.avgLeadTimeDays}` : 'N/D'}`,
          color: 'emerald',
          badge: unifiedPerf.totalRoomsSold > 0 ? 'OTB' : 'EN ATTENTE',
        },
      ],
    },
    decisions: {
      title: 'Historique des décisions tarifaires',
      period: `Journal d'audit réel des arbitrages humains — ${hotelName}`,
      desc: 'Historique immuable des recommandations validées, modifiées ou refusées depuis Pricing Intelligent.',
      badge: 'AUDIT TRAIL',
      badgeColor: 'bg-purple-50 dark:bg-purple-950/40 text-purple-800 dark:text-purple-300 border-purple-200 dark:border-purple-800/70',
      kpis: [
        {
          label: 'DÉCISIONS JOURNALISÉES',
          value: `${decisionsAuditRows.length}`,
          sub: 'Actions enregistrées pour cet établissement',
          color: 'slate',
          badge: 'AUDIT',
        },
        {
          label: 'RECOMMANDATIONS EN ATTENTE',
          value: `${pendingRecsCount}`,
          sub: 'À arbitrer dans Pricing Intelligent',
          color: 'slate',
          badge: 'À ARBITRER',
        },
        {
          label: 'TAUX D\'ACCEPTATION / MODIF',
          value:
            decisionsAuditRows.length > 0
              ? `${Math.round(
                  (decisionsAuditRows.filter((d) => d.status !== 'Refusée').length / decisionsAuditRows.length) * 100
                )} %`
              : 'N/D',
          sub: 'Part des décisions appliquées ou ajustées',
          color: 'slate',
          badge: decisionsAuditRows.length > 0 ? 'MESURÉ' : 'N/D',
        },
        {
          label: 'MODIFICATIONS D’INVENTAIRE',
          value: `${invHistory.length}`,
          sub: 'Changements manuels / D-EDGE historisés',
          color: 'emerald',
          badge: 'SUPABASE',
        },
      ],
    },
  };

  const currentMeta = reportMeta[selectedReport];

  return (
    <div className="space-y-6 w-full pb-16">
      {/* 1. Yellow Warning Banner */}
      <div className="bg-amber-50/90 dark:bg-slate-900 border border-amber-200/90 dark:border-amber-800/60 rounded-2xl p-4 text-xs text-amber-900 dark:text-amber-200 flex items-center gap-3 shadow-2xs">
        <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
        <div className="leading-relaxed">
          Toutes les données de ce rapport sont calculées en direct à partir des inventaires, réservations et données réelles en base. Les boutons d&apos;export CSV déclenchent des téléchargements réels de fichiers exploitables.
        </div>
      </div>

      {/* 2. Header and CSV Export Buttons */}
      <div className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200/90 dark:border-slate-800 p-6 sm:p-8 shadow-2xs space-y-6">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="space-y-1">
            <span className="text-[11px] font-black uppercase tracking-wider text-violet-700 dark:text-violet-300">
              REPORTS & AUTOMATIONS
            </span>
            <h1 className="text-2xl sm:text-3xl font-extrabold text-slate-900 dark:text-slate-100 tracking-tight">
              Rapports d&apos;activité Revenue Management
            </h1>
            <p className="text-xs sm:text-sm text-slate-500 dark:text-slate-400 w-full leading-relaxed">
              Tableaux de bord opérationnels et analytiques pour la direction générale et les Revenue Managers. Les exports CSV sont 100 % opérationnels et téléchargeables instantanément.
            </p>
          </div>

          {/* Action buttons top-right (Date selector + Real CSV downloads) */}
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <div className="flex items-center gap-1.5 bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-800 px-2.5 py-1.5 rounded-xl text-xs">
              <span className="font-semibold text-slate-500 dark:text-slate-400">Dès :</span>
              <input
                type="date"
                value={periodStartDate}
                onChange={(e) => e.target.value && setPeriodStartDate(e.target.value)}
                className="bg-transparent font-bold text-slate-800 dark:text-slate-200 focus:outline-none cursor-pointer"
                aria-label="Date de début des rapports"
              />
              {periodStartDate !== todayStr && (
                <button
                  type="button"
                  onClick={() => setPeriodStartDate(todayStr)}
                  className="text-[11px] font-bold text-violet-700 dark:text-violet-300 hover:underline cursor-pointer"
                >
                  Aujourd&apos;hui
                </button>
              )}
            </div>
            <button
              type="button"
              onClick={() => handleExportCsv('production')}
              className="px-3.5 py-2 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800/80 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-800 text-xs font-semibold rounded-xl shadow-2xs transition-colors cursor-pointer flex items-center gap-1.5"
              title="Télécharger l'historique complet de production en CSV"
            >
              <Download className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400" />
              <span>Production (CSV)</span>
            </button>
            <button
              type="button"
              onClick={() => handleExportCsv('decisions')}
              className="px-3.5 py-2 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800/80 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-800 text-xs font-semibold rounded-xl shadow-2xs transition-colors cursor-pointer flex items-center gap-1.5"
              title="Télécharger le journal d'audit des décisions en CSV"
            >
              <Download className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400" />
              <span>Décisions (CSV)</span>
            </button>
            <button
              type="button"
              onClick={() => handleExportCsv('tarifs')}
              className="px-3.5 py-2 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800/80 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-800 text-xs font-semibold rounded-xl shadow-2xs transition-colors cursor-pointer flex items-center gap-1.5"
              title="Télécharger les tarifs recommandés en CSV"
            >
              <Download className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400" />
              <span>Tarifs (CSV)</span>
            </button>
            <button
              type="button"
              onClick={() => handleExportCsv('evenements')}
              className="px-3.5 py-2 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800/80 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-800 text-xs font-semibold rounded-xl shadow-2xs transition-colors cursor-pointer flex items-center gap-1.5"
              title="Télécharger l'analyse des événements territoriaux en CSV"
            >
              <Download className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400" />
              <span>Événements (CSV)</span>
            </button>
          </div>
        </div>

        {/* 3. Eight Sub-Report Grid */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5 pt-2">
          {/* 1. Rapport quotidien */}
          <div
            onClick={() => setSelectedReport('daily')}
            className={`p-4 rounded-2xl border transition-all cursor-pointer ${
              selectedReport === 'daily'
                ? 'border-violet-600 dark:border-violet-500/70 bg-violet-50/50 dark:bg-violet-950/35 ring-2 ring-violet-200 dark:ring-violet-500/25 shadow-xs'
                : 'border-slate-200/80 dark:border-slate-800/80 bg-white dark:bg-slate-900 hover:border-slate-300 dark:hover:border-slate-700'
            }`}
          >
            <div className="font-bold text-slate-900 dark:text-slate-100 text-sm flex items-center justify-between">
              <span>Rapport quotidien</span>
              {selectedReport === 'daily' && <span className="w-2 h-2 rounded-full bg-violet-600" />}
            </div>
            <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-1 leading-snug">
              Synthèse de la journée, des alertes et des décisions à prendre.
            </div>
          </div>

          {/* 2. Rapport hebdomadaire */}
          <div
            onClick={() => setSelectedReport('weekly')}
            className={`p-4 rounded-2xl border transition-all cursor-pointer ${
              selectedReport === 'weekly'
                ? 'border-violet-600 dark:border-violet-500/70 bg-violet-50/50 dark:bg-violet-950/35 ring-2 ring-violet-200 dark:ring-violet-500/25 shadow-xs'
                : 'border-slate-200/80 dark:border-slate-800/80 bg-white dark:bg-slate-900 hover:border-slate-300 dark:hover:border-slate-700'
            }`}
          >
            <div className="font-bold text-slate-900 dark:text-slate-100 text-sm flex items-center justify-between">
              <span>Rapport hebdomadaire</span>
              {selectedReport === 'weekly' && <span className="w-2 h-2 rounded-full bg-violet-600" />}
            </div>
            <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-1 leading-snug">
              Pickup, positionnement marché et événements des 7 prochains jours.
            </div>
          </div>

          {/* 3. Rapport mensuel */}
          <div
            onClick={() => setSelectedReport('monthly')}
            className={`p-4 rounded-2xl border transition-all cursor-pointer ${
              selectedReport === 'monthly'
                ? 'border-violet-600 dark:border-violet-500/70 bg-violet-50/50 dark:bg-violet-950/35 ring-2 ring-violet-200 dark:ring-violet-500/25 shadow-xs'
                : 'border-slate-200/80 dark:border-slate-800/80 bg-white dark:bg-slate-900 hover:border-slate-300 dark:hover:border-slate-700'
            }`}
          >
            <div className="font-bold text-slate-900 dark:text-slate-100 text-sm flex items-center justify-between">
              <span>Rapport mensuel</span>
              {selectedReport === 'monthly' && <span className="w-2 h-2 rounded-full bg-violet-600" />}
            </div>
            <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-1 leading-snug">
              Performance du mois : occupation, ADR, RevPAR, mix de production.
            </div>
          </div>

          {/* 4. Analyse du pickup */}
          <div
            onClick={() => setSelectedReport('pickup')}
            className={`p-4 rounded-2xl border transition-all cursor-pointer ${
              selectedReport === 'pickup'
                ? 'border-violet-600 dark:border-violet-500/70 bg-violet-50/50 dark:bg-violet-950/35 ring-2 ring-violet-200 dark:ring-violet-500/25 shadow-xs'
                : 'border-slate-200/80 dark:border-slate-800/80 bg-white dark:bg-slate-900 hover:border-slate-300 dark:hover:border-slate-700'
            }`}
          >
            <div className="font-bold text-slate-900 dark:text-slate-100 text-sm flex items-center justify-between">
              <span>Analyse du pickup</span>
              {selectedReport === 'pickup' && <span className="w-2 h-2 rounded-full bg-violet-600" />}
            </div>
            <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-1 leading-snug">
              Mouvement du portefeuille de réservations par horizon.
            </div>
          </div>

          {/* 5. Analyse des concurrents */}
          <div
            onClick={() => setSelectedReport('competitors')}
            className={`p-4 rounded-2xl border transition-all cursor-pointer ${
              selectedReport === 'competitors'
                ? 'border-violet-600 dark:border-violet-500/70 bg-violet-50/50 dark:bg-violet-950/35 ring-2 ring-violet-200 dark:ring-violet-500/25 shadow-xs'
                : 'border-slate-200/80 dark:border-slate-800/80 bg-white dark:bg-slate-900 hover:border-slate-300 dark:hover:border-slate-700'
            }`}
          >
            <div className="font-bold text-slate-900 dark:text-slate-100 text-sm flex items-center justify-between">
              <span>Analyse des concurrents</span>
              {selectedReport === 'competitors' && <span className="w-2 h-2 rounded-full bg-violet-600" />}
            </div>
            <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-1 leading-snug">
              Positionnement tarifaire et évolutions du CompSet.
            </div>
          </div>

          {/* 6. Analyse des événements */}
          <div
            onClick={() => setSelectedReport('events')}
            className={`p-4 rounded-2xl border transition-all cursor-pointer ${
              selectedReport === 'events'
                ? 'border-violet-600 dark:border-violet-500/70 bg-violet-50/50 dark:bg-violet-950/35 ring-2 ring-violet-200 dark:ring-violet-500/25 shadow-xs'
                : 'border-slate-200/80 dark:border-slate-800/80 bg-white dark:bg-slate-900 hover:border-slate-300 dark:hover:border-slate-700'
            }`}
          >
            <div className="font-bold text-slate-900 dark:text-slate-100 text-sm flex items-center justify-between">
              <span>Analyse des événements</span>
              {selectedReport === 'events' && <span className="w-2 h-2 rounded-full bg-violet-600" />}
            </div>
            <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-1 leading-snug">
              Événements à impact et dates sensibles.
            </div>
          </div>

          {/* 7. Performance par canal */}
          <div
            onClick={() => setSelectedReport('channel')}
            className={`p-4 rounded-2xl border transition-all cursor-pointer ${
              selectedReport === 'channel'
                ? 'border-violet-600 dark:border-violet-500/70 bg-violet-50/50 dark:bg-violet-950/35 ring-2 ring-violet-200 dark:ring-violet-500/25 shadow-xs'
                : 'border-slate-200/80 dark:border-slate-800/80 bg-white dark:bg-slate-900 hover:border-slate-300 dark:hover:border-slate-700'
            }`}
          >
            <div className="font-bold text-slate-900 dark:text-slate-100 text-sm flex items-center justify-between">
              <span>Performance par canal</span>
              {selectedReport === 'channel' && <span className="w-2 h-2 rounded-full bg-violet-600" />}
            </div>
            <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-1 leading-snug">
              Production, commissions et revenu net par canal.
            </div>
          </div>

          {/* 8. Historique des décisions */}
          <div
            onClick={() => setSelectedReport('decisions')}
            className={`p-4 rounded-2xl border transition-all cursor-pointer ${
              selectedReport === 'decisions'
                ? 'border-violet-600 dark:border-violet-500/70 bg-violet-50/50 dark:bg-violet-950/35 ring-2 ring-violet-200 dark:ring-violet-500/25 shadow-xs'
                : 'border-slate-200/80 dark:border-slate-800/80 bg-white dark:bg-slate-900 hover:border-slate-300 dark:hover:border-slate-700'
            }`}
          >
            <div className="font-bold text-slate-900 dark:text-slate-100 text-sm flex items-center justify-between">
              <span>Historique des décisions</span>
              {selectedReport === 'decisions' && <span className="w-2 h-2 rounded-full bg-violet-600" />}
            </div>
            <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-1 leading-snug">
              Décisions tarifaires validées, refusées et appliquées.
            </div>
          </div>
        </div>
      </div>

      {/* 4. Active Report Dynamic View */}
      <div className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200/90 dark:border-slate-800 p-6 sm:p-8 shadow-2xs space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-slate-100 dark:border-slate-800/80 pb-4">
          <div className="space-y-1">
            <h2 className="text-2xl font-bold text-slate-900 dark:text-slate-100">
              {currentMeta.title}
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {currentMeta.period}
            </p>
            <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed w-full pt-0.5">
              {currentMeta.desc}
            </p>
          </div>

          <div>
            <span className={`inline-flex items-center gap-1.5 px-3 py-1 border text-xs font-bold rounded-full ${currentMeta.badgeColor}`}>
              <span className="w-1.5 h-1.5 rounded-full bg-current" />
              <span>{currentMeta.badge}</span>
            </span>
          </div>
        </div>

        {/* 4 Dynamic KPI Cards tailored to the selected sub-report */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {currentMeta.kpis.map((kpi, idx) => (
            <div
              key={idx}
              className={`rounded-2xl p-5 flex flex-col justify-between space-y-3 border ${
                kpi.color === 'emerald'
                  ? 'bg-emerald-50/40 dark:bg-emerald-950/30 border-emerald-200/70'
                  : 'bg-slate-50/60 dark:bg-slate-800/50 border-slate-200/80 dark:border-slate-800/80'
              }`}
            >
              <div>
                <div className={`text-[10px] font-bold uppercase tracking-wider ${kpi.color === 'emerald' ? 'text-emerald-800 dark:text-emerald-300' : 'text-slate-500 dark:text-slate-400'}`}>
                  {kpi.label}
                </div>
                <div className="text-3xl font-black text-slate-900 dark:text-slate-100 tracking-tight mt-1">
                  {kpi.value}
                </div>
                <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  {kpi.sub}
                </div>
              </div>
              <div>
                <span className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-bold ${
                  kpi.color === 'emerald'
                    ? 'bg-emerald-100 dark:bg-emerald-900/40 text-emerald-800 dark:text-emerald-300'
                    : 'bg-slate-200/80 dark:bg-slate-800 text-slate-700 dark:text-slate-300'
                }`}>
                  <span className="w-1.5 h-1.5 rounded-full bg-current" />
                  {kpi.badge}
                </span>
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* 5. Sub-Report Specific Tables and Content Sections */}

      {/* SUB-VIEW 1: RAPPORT QUOTIDIEN — Typologies de chambres & Flux du jour */}
      {selectedReport === 'daily' && (
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 w-full">
          <div className="xl:col-span-8 bg-white dark:bg-slate-900 rounded-3xl border border-slate-200/90 dark:border-slate-800 shadow-2xs overflow-hidden">
            <div className="p-6 border-b border-slate-100 dark:border-slate-800/80 flex items-center justify-between gap-3">
              <div>
                <h3 className="text-lg font-bold text-slate-900 dark:text-slate-100">
                  Situation par typologie de chambre — {periodStartDate === todayStr ? "Aujourd'hui" : 'Journée'} ({formatFrShort(periodStartDate)})
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Détail synchronisé avec les disponibilités saisies dans Pricing Intelligent, le Planning Tarifaire et les imports D-EDGE.
                </p>
              </div>
              <span className="text-xs font-bold px-2.5 py-1 rounded-lg bg-violet-50 dark:bg-violet-950/40 text-violet-700 dark:text-violet-300 border border-violet-200 dark:border-violet-800/70 tabular-nums shrink-0">
                {dailySituation.dayRow?.sold !== null && dailySituation.dayRow?.sold !== undefined
                  ? `${dailySituation.dayRow.sold} / ${totalRooms} vendues (${dailySituation.dayRow.occ})`
                  : `${totalRooms} ch. · N/D`}
              </span>
            </div>

            {dailySituation.typologies.length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-500 dark:text-slate-400 space-y-2">
                <p className="font-semibold text-slate-700 dark:text-slate-200">
                  Aucune donnée d&apos;inventaire ou de tarif enregistrée pour le {formatFrShort(periodStartDate)}.
                </p>
                <p>
                  Saisissez manuellement les chambres disponibles à la vente dans Pricing Intelligent ou importez un fichier D-EDGE / PMS dans Sources.
                </p>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs border-collapse">
                  <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800 text-[10px] uppercase font-bold text-slate-500 dark:text-slate-400 tracking-wider">
                    <tr>
                      <th className="py-3 px-4">TYPOLOGIE</th>
                      <th className="py-3 px-3">CAPACITÉ</th>
                      <th className="py-3 px-3">VENDUES</th>
                      <th className="py-3 px-3">DISPO</th>
                      <th className="py-3 px-3">OCC. %</th>
                      <th className="py-3 px-3">ADR / BAR (€)</th>
                      <th className="py-3 px-3">REVPAR (€)</th>
                      <th className="py-3 px-4 text-right">STATUT VENTE</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                    {dailySituation.typologies.map((row) => (
                      <tr key={row.name} className="hover:bg-slate-50/60 dark:hover:bg-slate-800/60">
                        <td className="py-3.5 px-4 font-bold text-slate-900 dark:text-slate-100">{row.name}</td>
                        <td className="py-3.5 px-3 font-semibold text-slate-600 dark:text-slate-400 tabular-nums">{row.capacity}</td>
                        <td className="py-3.5 px-3 font-bold text-slate-900 dark:text-slate-100 tabular-nums">
                          {row.sold !== null ? row.sold : 'N/D'}
                        </td>
                        <td
                          className={`py-3.5 px-3 font-bold tabular-nums ${
                            row.available === 0
                              ? 'text-rose-600 dark:text-rose-400'
                              : row.available !== null
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : 'text-slate-400'
                          }`}
                        >
                          {row.available !== null ? row.available : 'N/D'}
                        </td>
                        <td className="py-3.5 px-3 font-bold text-slate-800 dark:text-slate-200 tabular-nums">
                          {row.occPct !== null ? `${row.occPct.toFixed(1).replace('.', ',')} %` : 'N/D'}
                        </td>
                        <td className="py-3.5 px-3 font-semibold text-slate-800 dark:text-slate-200 tabular-nums">
                          {row.adrEur !== null ? `${row.adrEur.toFixed(2).replace('.', ',')} €` : 'N/D'}
                        </td>
                        <td className="py-3.5 px-3 font-semibold text-slate-800 dark:text-slate-200 tabular-nums">
                          {row.revparEur !== null ? `${row.revparEur.toFixed(2).replace('.', ',')} €` : 'N/D'}
                        </td>
                        <td className="py-3.5 px-4 text-right">
                          <span
                            className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold ${
                              row.statusTone === 'rose'
                                ? 'bg-rose-100 dark:bg-rose-900/40 text-rose-800 dark:text-rose-300'
                                : row.statusTone === 'amber'
                                ? 'bg-amber-100 dark:bg-amber-900/40 text-amber-800 dark:text-amber-300'
                                : row.statusTone === 'emerald'
                                ? 'bg-emerald-100 dark:bg-emerald-900/40 text-emerald-800 dark:text-emerald-300'
                                : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                            }`}
                          >
                            {row.statusLabel}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <div className="xl:col-span-4 space-y-6">
            <div className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200/90 dark:border-slate-800 p-6 shadow-2xs space-y-4">
              <h3 className="text-base font-bold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                <Clock className="w-4 h-4 text-violet-600 dark:text-violet-400" />
                <span>Dynamique d&apos;inventaire & Pickup du jour</span>
              </h3>
              <div className="space-y-3 text-xs">
                <div className="flex items-center justify-between p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-100 dark:border-slate-800/80">
                  <span className="text-slate-600 dark:text-slate-400">Chambres disponibles :</span>
                  <span className="font-extrabold text-slate-900 dark:text-slate-100 tabular-nums">
                    {dailySituation.dayRow?.dispo !== null && dailySituation.dayRow?.dispo !== undefined
                      ? `${dailySituation.dayRow.dispo} / ${totalRooms} ch.`
                      : 'N/D'}
                  </span>
                </div>
                <div className="flex items-center justify-between p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-100 dark:border-slate-800/80">
                  <span className="text-slate-600 dark:text-slate-400">Chambres vendues (OTB) :</span>
                  <span className="font-extrabold text-slate-900 dark:text-slate-100 tabular-nums">
                    {dailySituation.dayRow?.sold !== null && dailySituation.dayRow?.sold !== undefined
                      ? `${dailySituation.dayRow.sold} chambres`
                      : 'N/D'}
                  </span>
                </div>
                <div className="flex items-center justify-between p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-100 dark:border-slate-800/80">
                  <span className="text-slate-600 dark:text-slate-400">Lead Time moyen constaté :</span>
                  <span className="font-extrabold text-slate-900 dark:text-slate-100 tabular-nums">
                    {dailySituation.dayRow?.leadTimeDays !== null && dailySituation.dayRow?.leadTimeDays !== undefined
                      ? `J-${dailySituation.dayRow.leadTimeDays}`
                      : 'N/D'}
                  </span>
                </div>
                <div className="flex items-center justify-between p-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-100 dark:border-emerald-900/60 text-emerald-900 dark:text-emerald-200">
                  <span className="font-semibold">Pickup net dernières 24h :</span>
                  <span className="font-black text-emerald-800 dark:text-emerald-300 tabular-nums">
                    {dailySituation.dayRow?.pickup1d !== null && dailySituation.dayRow?.pickup1d !== undefined
                      ? `${dailySituation.dayRow.pickup1d > 0 ? '+' : ''}${dailySituation.dayRow.pickup1d} ch.`
                      : 'N/D'}
                  </span>
                </div>
              </div>
              {dailySituation.dayInv && (
                <div className="text-[11px] text-slate-500 dark:text-slate-400 pt-1">
                  Dernière mise à jour ({dailySituation.dayInv.lastSource}) par{' '}
                  <span className="font-semibold text-slate-700 dark:text-slate-300">
                    {dailySituation.dayInv.updatedBy}
                  </span>
                </div>
              )}
            </div>

            <div className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200/90 dark:border-slate-800 p-6 shadow-2xs space-y-3">
              <h3 className="text-base font-bold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                <Sparkles className="w-4 h-4 text-violet-600 dark:text-violet-400" />
                <span>Consignes Yield du jour</span>
              </h3>
              <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                {dailySituation.dayRow?.action || 'En attente de données tarifaires ou d’inventaire pour formuler une consigne.'}
              </p>
            </div>
          </div>
        </div>
      )}

      {/* SUB-VIEW 2: RAPPORT HEBDOMADAIRE — Tableau 7 jours */}
      {selectedReport === 'weekly' && (
        <div className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200/90 dark:border-slate-800 shadow-2xs overflow-hidden w-full">
          <div className="p-6 border-b border-slate-100 dark:border-slate-800/80 flex items-center justify-between">
            <div>
              <h3 className="text-lg font-bold text-slate-900 dark:text-slate-100">
                Planning des 7 jours ({formatFrShort(periodDates.todayIso)} → {formatFrShort(periodDates.weekEndIso)})
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Suivi au jour le jour des disponibilités réelles, du remplissage, du tarif moyen, du RevPAR et des événements moteurs.
              </p>
            </div>
            <button
              onClick={() => handleExportCsv('tarifs')}
              className="px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800/80 text-xs font-bold text-slate-700 dark:text-slate-300 flex items-center gap-1.5 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400" />
              <span>Exporter 7 jours</span>
            </button>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs border-collapse">
              <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800 text-[10px] uppercase font-bold text-slate-500 dark:text-slate-400 tracking-wider">
                <tr>
                  <th className="py-3 px-4">DATE</th>
                  <th className="py-3 px-3">JOUR</th>
                  <th className="py-3 px-3">DISPO</th>
                  <th className="py-3 px-3">VENDUES</th>
                  <th className="py-3 px-3">OCC. %</th>
                  <th className="py-3 px-3">ADR (€)</th>
                  <th className="py-3 px-3">REVPAR (€)</th>
                  <th className="py-3 px-3">CA (€)</th>
                  <th className="py-3 px-4">ÉVÉNEMENT PRINCIPAL</th>
                  <th className="py-3 px-4 text-right">CONSIGNE YIELD</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                {weeklyRows.map((row) => (
                  <tr key={row.date} className="hover:bg-slate-50/60 dark:hover:bg-slate-800/60">
                    <td className="py-3 px-4 font-mono font-semibold text-slate-900 dark:text-slate-100">{row.date}</td>
                    <td className="py-3 px-3 text-slate-700 dark:text-slate-300 font-medium">{row.day}</td>
                    <td className="py-3 px-3 text-slate-500 dark:text-slate-400 tabular-nums">{row.dispo ?? 'N/D'}</td>
                    <td className="py-3 px-3 font-bold text-slate-900 dark:text-slate-100 tabular-nums">{row.sold ?? 'N/D'}</td>
                    <td className="py-3 px-3 font-black text-violet-700 dark:text-violet-300 tabular-nums">{row.occ}</td>
                    <td className="py-3 px-3 font-semibold text-slate-800 dark:text-slate-200 tabular-nums">{row.adr}</td>
                    <td className="py-3 px-3 font-semibold text-slate-800 dark:text-slate-200 tabular-nums">{row.revpar}</td>
                    <td className="py-3 px-3 font-bold text-emerald-700 dark:text-emerald-300 tabular-nums">{row.ca}</td>
                    <td className="py-3 px-4 text-slate-600 dark:text-slate-400 truncate max-w-xs">{row.event}</td>
                    <td className="py-3 px-4 text-right">
                      <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-violet-100 dark:bg-violet-900/40 text-violet-800 dark:text-violet-300">
                        {row.yield}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* SUB-VIEW 4: ANALYSE DU PICKUP — Tableau par Horizon J-1 à J-90 */}
      {selectedReport === 'pickup' && (
        <div className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200/90 dark:border-slate-800 shadow-2xs overflow-hidden w-full">
          <div className="p-6 border-b border-slate-100 dark:border-slate-800/80 flex items-center justify-between gap-3">
            <div>
              <h3 className="text-lg font-bold text-slate-900 dark:text-slate-100">
                Vitesse d&apos;absorption, Pickup par horizon et Lead Time
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Calculé exclusivement à partir des modifications d&apos;inventaire manuelles et synchronisations D-EDGE persistées en base Supabase.
              </p>
            </div>
            <span className="text-xs font-bold px-3 py-1 bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-800/70 rounded-xl tabular-nums shrink-0">
              {pickupHorizonSummary.hasRealHistory
                ? `Pickup 30j : ${pickupHorizonSummary.pickup30d > 0 ? `+${pickupHorizonSummary.pickup30d}` : pickupHorizonSummary.pickup30d} ch.`
                : 'Aucun mouvement historisé'}
            </span>
          </div>

          {!pickupHorizonSummary.hasRealHistory ? (
            <div className="p-8 text-center text-xs text-slate-500 dark:text-slate-400 space-y-2">
              <p className="font-semibold text-slate-700 dark:text-slate-200">
                Aucun historique de Pickup ou de Lead Time disponible pour {hotelName}.
              </p>
              <p>
                Modifiez les chambres disponibles dans Pricing Intelligent ou importez un fichier D-EDGE pour déclencher l&apos;historisation des variations J-1 à J-90.
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs border-collapse">
                <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800 text-[10px] uppercase font-bold text-slate-500 dark:text-slate-400 tracking-wider">
                  <tr>
                    <th className="py-3 px-4">HORIZON</th>
                    <th className="py-3 px-3">OTB MOYEN (CH.)</th>
                    <th className="py-3 px-3">TAUX OCC. MOYEN (%)</th>
                    <th className="py-3 px-3">PICKUP NET</th>
                    <th className="py-3 px-3">LEAD TIME MOYEN</th>
                    <th className="py-3 px-3">RELEVÉS / MODIFS</th>
                    <th className="py-3 px-4 text-right">DYNAMIQUE</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                  {pickupHorizonSummary.rows.map((row) => (
                    <tr key={row.horizonKey} className="hover:bg-slate-50/60 dark:hover:bg-slate-800/60">
                      <td className="py-3.5 px-4 font-bold text-slate-900 dark:text-slate-100">{row.label}</td>
                      <td className="py-3.5 px-3 font-black text-slate-900 dark:text-slate-100 tabular-nums">{row.avgOtbRooms} ch.</td>
                      <td className="py-3.5 px-3 font-semibold text-violet-700 dark:text-violet-300 tabular-nums">{row.occupancySharePct} %</td>
                      <td
                        className={`py-3.5 px-3 font-bold tabular-nums ${
                          row.netPickupRooms > 0
                            ? 'text-emerald-700 dark:text-emerald-300'
                            : row.netPickupRooms < 0
                            ? 'text-rose-700 dark:text-rose-300'
                            : 'text-slate-600 dark:text-slate-400'
                        }`}
                      >
                        {row.netPickupRooms > 0 ? `+${row.netPickupRooms}` : row.netPickupRooms} ch.
                      </td>
                      <td className="py-3.5 px-3 font-semibold text-slate-800 dark:text-slate-200 tabular-nums">
                        {row.avgLeadTimeDays !== null ? `J-${row.avgLeadTimeDays}` : 'N/D'}
                      </td>
                      <td className="py-3.5 px-3 font-semibold text-slate-600 dark:text-slate-400 tabular-nums">
                        {row.eventsCount}
                      </td>
                      <td className="py-3.5 px-4 text-right">
                        <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-200">
                          {row.netPickupRooms > 0
                            ? 'Montée en charge (baisse stock)'
                            : row.netPickupRooms < 0
                            ? 'Ouverture / remise en vente'
                            : 'Stable sur la période'}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* SUB-VIEW 5: ANALYSE DES CONCURRENTS — Base Centralisée */}
      {selectedReport === 'competitors' && (
        <div className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200/90 dark:border-slate-800 shadow-2xs overflow-hidden w-full">
          <div className="p-6 border-b border-slate-100 dark:border-slate-800/80 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-lg font-bold text-slate-900 dark:text-slate-100">
                Veille tarifaire & Évolutions multi-horizons — Base Concurrentielle Centralisée
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                {liveCompetitorBenchmark.hasRealData
                  ? `Source active : ${compInsights.lastFileName || 'Relevé centralisé'} · ${compInsights.totalSnapshots} relevés historisés (${compInsights.totalBatches} import(s))`
                  : 'Aucun relevé importé. Importez un fichier Lighthouse / OTA dans Sources pour alimenter ce rapport sans valeurs fictives.'}
              </p>
            </div>
            <div className="flex items-center gap-2">
              <span className="text-xs font-bold px-3 py-1 bg-indigo-50 dark:bg-indigo-950/40 text-indigo-800 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800/70 rounded-xl tabular-nums">
                Médiane CompSet :{' '}
                {liveCompetitorBenchmark.marketMedianEur !== null
                  ? `${liveCompetitorBenchmark.marketMedianEur} €`
                  : 'N/D'}
              </span>
              {liveCompetitorBenchmark.hasRealData && (
                <button
                  type="button"
                  onClick={() => handleExportCsv('competitors')}
                  className="px-3 py-1.5 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-200 rounded-xl text-xs font-bold transition-colors cursor-pointer flex items-center gap-1.5 whitespace-nowrap shrink-0"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Benchmark (CSV)</span>
                </button>
              )}
            </div>
          </div>

          {!liveCompetitorBenchmark.hasRealData ? (
            <div className="p-8 text-center text-xs text-slate-500 dark:text-slate-400 space-y-2">
              <p className="font-semibold text-slate-700 dark:text-slate-200">
                Aucune donnée concurrentielle disponible pour {hotelName}.
              </p>
              <p>
                Importez vos relevés tarifaires (Lighthouse / OTA) pour calculer l&apos;ARI, les écarts marché et les évolutions J-1 / J-3 / J-7 / J-14 / J-30.
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs border-collapse">
                <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800 text-[10px] uppercase font-bold text-slate-500 dark:text-slate-400 tracking-wider">
                  <tr>
                    <th className="py-3 px-4">ÉTABLISSEMENT</th>
                    <th className="py-3 px-3">CHAMBRE & PLAN</th>
                    <th className="py-3 px-3">TARIF MOY. / DERNIER (€)</th>
                    <th className="py-3 px-3">ÉCART VS HÔTEL</th>
                    <th className="py-3 px-3">ARI</th>
                    <th className="py-3 px-3">ÉVOL. J-1 / J-7 / J-30</th>
                    <th className="py-3 px-4 text-right">SATURATION / SOURCE</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                  <tr className="bg-violet-50/40 dark:bg-violet-950/30 font-bold">
                    <td className="py-3.5 px-4 text-violet-950 dark:text-violet-100 flex items-center gap-1.5">
                      <span className="w-2 h-2 rounded-full bg-violet-600" />
                      <span>{hotelName} (Notre Hôtel)</span>
                    </td>
                    <td className="py-3.5 px-3 text-violet-900 dark:text-violet-200">Tarif de référence RM</td>
                    <td className="py-3.5 px-3 text-violet-950 dark:text-violet-100 text-sm tabular-nums">
                      {liveCompetitorBenchmark.ourAdrEur} €
                    </td>
                    <td className="py-3.5 px-3 text-violet-900 dark:text-violet-200">Référence (0 €)</td>
                    <td className="py-3.5 px-3 text-violet-950 dark:text-violet-100 tabular-nums">100,0</td>
                    <td className="py-3.5 px-3 text-violet-900 dark:text-violet-200">—</td>
                    <td className="py-3.5 px-4 text-right">
                      <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-violet-200 dark:bg-violet-900/50 text-violet-900 dark:text-violet-200 tabular-nums">
                        {liveCompetitorBenchmark.ourOccPct}% OTB
                      </span>
                    </td>
                  </tr>
                  {liveCompetitorBenchmark.rows.map((comp) => {
                    const fmtDelta = (m: RateEvolutionMetric | null) => {
                      if (!m || m.deltaEur === null) return 'N/D';
                      return `${m.deltaEur > 0 ? '+' : ''}${m.deltaEur}€`;
                    };
                    return (
                      <tr key={comp.name} className="hover:bg-slate-50/60 dark:hover:bg-slate-800/60">
                        <td className="py-3.5 px-4 font-semibold text-slate-900 dark:text-slate-100">
                          {comp.name}
                          <span className="ml-1.5 text-[10px] text-slate-400">{comp.stars}★</span>
                        </td>
                        <td className="py-3.5 px-3 text-slate-600 dark:text-slate-400">
                          <div>{comp.roomType} · {comp.ratePlan}</div>
                          <div className="text-[10px] text-slate-400">{comp.bookingConditions}</div>
                        </td>
                        <td className="py-3.5 px-3 font-bold text-slate-900 dark:text-slate-100 tabular-nums">
                          {comp.avgRateEur !== null ? `${comp.avgRateEur} €` : 'N/D'}
                          {comp.latestRateEur !== null && (
                            <span className="text-[10px] text-slate-400 font-normal ml-1">
                              (dern. {comp.latestRateEur}€)
                            </span>
                          )}
                        </td>
                        <td
                          className={`py-3.5 px-3 font-semibold tabular-nums ${
                            comp.gapVsHotelEur === null
                              ? 'text-slate-400'
                              : comp.gapVsHotelEur >= 0
                              ? 'text-emerald-700 dark:text-emerald-300'
                              : 'text-rose-700 dark:text-rose-300'
                          }`}
                        >
                          {comp.gapVsHotelEur !== null
                            ? `${comp.gapVsHotelEur > 0 ? '+' : ''}${comp.gapVsHotelEur} €`
                            : 'N/D'}
                        </td>
                        <td className="py-3.5 px-3 font-semibold text-slate-700 dark:text-slate-300 tabular-nums">
                          {comp.ari !== null ? comp.ari : 'N/D'}
                        </td>
                        <td className="py-3.5 px-3 text-[11px] font-medium text-slate-700 dark:text-slate-300 tabular-nums">
                          J-1: {fmtDelta(comp.delta1d)} · J-7: {fmtDelta(comp.delta7d)} · J-30: {fmtDelta(comp.delta30d)}
                        </td>
                        <td className="py-3.5 px-4 text-right">
                          <span
                            className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold tabular-nums ${
                              comp.soldOutDays > 0
                                ? 'bg-amber-100 dark:bg-amber-900/40 text-amber-800 dark:text-amber-300'
                                : 'bg-emerald-100 dark:bg-emerald-900/40 text-emerald-800 dark:text-emerald-300'
                            }`}
                          >
                            {comp.soldOutDays > 0
                              ? `${comp.soldOutDays}/${comp.datesCovered}j complet(s)`
                              : `Disponible (${comp.datesCovered}j)`}
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* SUB-VIEW 6: ANALYSE DES ÉVÉNEMENTS — Impact territorial */}
      {selectedReport === 'events' && (
        <div className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200/90 dark:border-slate-800 shadow-2xs overflow-hidden w-full">
          <div className="p-6 border-b border-slate-100 dark:border-slate-800/80 flex items-center justify-between">
            <div>
              <h3 className="text-lg font-bold text-slate-900 dark:text-slate-100">
                Cartographie des événements moteurs & impact territorial
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Événements géolocalisés autour de {hotelName} avec distance calculée et action recommandée.
              </p>
            </div>
            <button
              onClick={() => handleExportCsv('evenements')}
              className="px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800/80 text-xs font-bold text-slate-700 dark:text-slate-300 flex items-center gap-1.5 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400" />
              <span>Exporter Événements</span>
            </button>
          </div>

          {territorialEventsRows.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-500 dark:text-slate-400">
              Aucun événement territorial géolocalisé pour {hotelName}.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs border-collapse">
                <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800 text-[10px] uppercase font-bold text-slate-500 dark:text-slate-400 tracking-wider">
                  <tr>
                    <th className="py-3 px-4">ÉVÉNEMENT</th>
                    <th className="py-3 px-3">CATÉGORIE</th>
                    <th className="py-3 px-3">DATES</th>
                    <th className="py-3 px-3">AFFLUENCE</th>
                    <th className="py-3 px-3">DISTANCE HÔTEL</th>
                    <th className="py-3 px-3">SCORE RM (0-100)</th>
                    <th className="py-3 px-3">BOOST ADR CONSEILLÉ</th>
                    <th className="py-3 px-4 text-right">RECOMMANDATION RESTRICTION</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                  {territorialEventsRows.map((ev, idx) => (
                    <tr key={idx} className="hover:bg-slate-50/60 dark:hover:bg-slate-800/60">
                      <td className="py-3.5 px-4 font-bold text-slate-900 dark:text-slate-100">{ev.title}</td>
                      <td className="py-3.5 px-3 text-slate-600 dark:text-slate-400">{ev.cat}</td>
                      <td className="py-3.5 px-3 font-mono text-slate-700 dark:text-slate-300 tabular-nums">
                        {ev.start === ev.end
                          ? formatFrShort(ev.start)
                          : `${formatFrShort(ev.start)} → ${formatFrShort(ev.end)}`}
                      </td>
                      <td className="py-3.5 px-3 font-semibold text-slate-800 dark:text-slate-200 tabular-nums">{ev.pax}</td>
                      <td className="py-3.5 px-3 text-slate-600 dark:text-slate-400 tabular-nums">{ev.dist}</td>
                      <td className="py-3.5 px-3 font-black text-rose-600 dark:text-rose-400 tabular-nums">{ev.score}/100</td>
                      <td className="py-3.5 px-3 font-bold text-emerald-700 dark:text-emerald-300 tabular-nums">{ev.boost}</td>
                      <td className="py-3.5 px-4 text-right">
                        <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-violet-100 dark:bg-violet-900/40 text-violet-800 dark:text-violet-300">
                          {ev.action}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* SUB-VIEW 7: PERFORMANCE PAR CANAL & HISTORIQUE */}
      {(selectedReport === 'channel' || selectedReport === 'monthly') && (
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 w-full">
          {/* Left Column: Performance par canal et par segment (8 cols on XL) */}
          <div className="xl:col-span-8 bg-white dark:bg-slate-900 rounded-3xl border border-slate-200/90 dark:border-slate-800 shadow-2xs overflow-hidden flex flex-col justify-between">
            <div>
              <div className="p-6 border-b border-slate-100 dark:border-slate-800/80 flex items-center justify-between">
                <div>
                  <h2 className="text-xl font-bold text-slate-900 dark:text-slate-100">
                    Performance par canal de distribution
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    Mix calculé à partir des chambres-nuits vendues et du chiffre d&apos;affaires réel enregistré.
                  </p>
                </div>
                <button
                  onClick={() => handleExportCsv('production')}
                  className="px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800/80 text-xs font-bold text-slate-700 dark:text-slate-300 flex items-center gap-1.5 cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400" />
                  <span>Exporter Production</span>
                </button>
              </div>

              {channelPerformanceData.length === 0 ? (
                <div className="p-8 text-center text-xs text-slate-500 dark:text-slate-400 space-y-2">
                  <p className="font-semibold text-slate-700 dark:text-slate-200">
                    Aucune ventilation par canal disponible pour {hotelName}.
                  </p>
                  <p>
                    Importez un fichier D-EDGE / PMS Réservations ou saisissez vos disponibilités et tarifs pour activer l&apos;analyse de distribution.
                  </p>
                </div>
              ) : (
                <div className="overflow-x-auto max-h-[620px] overflow-y-auto">
                  <table className="w-full text-left text-xs border-collapse">
                    <thead className="bg-slate-50 dark:bg-slate-800/60 sticky top-0 border-b border-slate-200 dark:border-slate-800 text-[10px] uppercase font-bold text-slate-500 dark:text-slate-400 tracking-wider z-10">
                      <tr>
                        <th className="py-3 px-4">CANAL</th>
                        <th className="py-3 px-3">COMMISSION</th>
                        <th className="py-3 px-3">CHAMBRES-NUITS</th>
                        <th className="py-3 px-3">CHIFFRE D&apos;AFFAIRES</th>
                        <th className="py-3 px-4 min-w-[140px]">PART</th>
                        <th className="py-3 px-3 text-right">REVENU NET</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                      {channelPerformanceData.map((row, idx) => (
                        <tr key={idx} className="hover:bg-slate-50/60 dark:hover:bg-slate-800/60 transition-colors">
                          <td className="py-3 px-4 font-semibold text-slate-900 dark:text-slate-100">
                            {row.canal}
                          </td>
                          <td className="py-3 px-3 text-slate-600 dark:text-slate-400 tabular-nums">
                            {row.commissionRate}%
                          </td>
                          <td className="py-3 px-3 font-semibold text-slate-800 dark:text-slate-200 tabular-nums">
                            {row.chambres}
                          </td>
                          <td className="py-3 px-3 font-semibold text-slate-800 dark:text-slate-200 tabular-nums">
                            {row.ca.toLocaleString('fr-FR')} €
                          </td>
                          <td className="py-3 px-4">
                            <div className="space-y-1">
                              <div className="flex items-center gap-1.5 text-[11px] font-medium text-slate-700 dark:text-slate-300 tabular-nums">
                                <span className="w-1.5 h-1.5 rounded-full bg-violet-600" />
                                <span>{row.part.toFixed(1)}%</span>
                              </div>
                              <div className="w-full bg-slate-100 dark:bg-slate-800 rounded-full h-1 overflow-hidden">
                                <div
                                  className="bg-violet-600 h-1 rounded-full"
                                  style={{ width: `${Math.min(100, row.part)}%` }}
                                />
                              </div>
                            </div>
                          </td>
                          <td className="py-3 px-3 text-right font-semibold text-emerald-700 dark:text-emerald-300 tabular-nums">
                            {row.netRevenue.toLocaleString('fr-FR')} €
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            {/* 3 Bottom Summary Metrics */}
            <div className="p-4 bg-slate-50/70 dark:bg-slate-800/50 border-t border-slate-100 dark:border-slate-800/80 grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800/80 rounded-2xl p-4">
                <div className="text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  LEAD TIME MOYEN
                </div>
                <div className="text-xl font-black text-slate-900 dark:text-slate-100 mt-1 tabular-nums">
                  {pickupHorizonSummary.avgLeadTimeDays !== null
                    ? `J-${pickupHorizonSummary.avgLeadTimeDays}`
                    : 'N/D'}
                </div>
              </div>

              <div className="bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800/80 rounded-2xl p-4">
                <div className="text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  PICKUP NET 30 JOURS
                </div>
                <div className="text-xl font-black text-slate-900 dark:text-slate-100 mt-1 tabular-nums">
                  {pickupHorizonSummary.hasRealHistory
                    ? `${pickupHorizonSummary.pickup30d > 0 ? `+${pickupHorizonSummary.pickup30d}` : pickupHorizonSummary.pickup30d} ch.`
                    : 'N/D'}
                </div>
              </div>

              <div className="bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800/80 rounded-2xl p-4">
                <div className="text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  CHAMBRES-NUITS VENDUES
                </div>
                <div className="text-xl font-black text-slate-900 dark:text-slate-100 mt-1 tabular-nums">
                  {unifiedPerf.totalRoomsSold}
                </div>
              </div>
            </div>
          </div>

          {/* Right Column: Historique des décisions & Automatisations (4 cols on XL) */}
          <div className="xl:col-span-4 space-y-6">
            <div className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200/90 dark:border-slate-800 p-6 sm:p-7 shadow-2xs space-y-6">
              <div>
                <h2 className="text-xl font-bold text-slate-900 dark:text-slate-100">
                  Centre de Décision Revenue Management
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Arbitrez et validez les recommandations tarifaires du moteur.
                </p>
              </div>

              <div className="py-8 px-4 text-center space-y-4">
                <div className="w-12 h-12 rounded-full bg-violet-50 dark:bg-violet-950/40 text-violet-600 dark:text-violet-400 flex items-center justify-center mx-auto">
                  <Sparkles className="w-6 h-6 text-violet-600 dark:text-violet-400" />
                </div>

                <div className="space-y-1">
                  <h3 className="font-bold text-slate-900 dark:text-slate-100 text-sm tabular-nums">
                    {pendingRecsCount} recommandation(s) en attente d&apos;arbitrage
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400 max-w-sm mx-auto leading-relaxed">
                    Validez ou personnalisez les tarifs suggérés sur les dates à fort enjeu pour appliquer immédiatement les consignes.
                  </p>
                </div>

                <div>
                  <button
                    type="button"
                    onClick={onNavigateToDecisionCenter}
                    className="px-5 py-2.5 bg-violet-600 hover:bg-violet-700 active:scale-98 text-white rounded-xl text-xs font-bold transition-all shadow-sm cursor-pointer"
                  >
                    Ouvrir le centre de décision
                  </button>
                </div>
              </div>
            </div>

            <div className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200/90 dark:border-slate-800 p-6 sm:p-7 shadow-2xs space-y-4">
              <h2 className="text-base font-bold text-slate-900 dark:text-slate-100">
                Traçabilité & Exports CSV
              </h2>
              <div className="space-y-3 text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                <p>
                  Toutes les variations manuelles d&apos;inventaire, les calculs de Pickup / Lead Time et les imports concurrentiels sont persistés en base et synchronisés dans tous les rapports.
                </p>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* SUB-VIEW 8: HISTORIQUE DES DÉCISIONS TARIFAIRES */}
      {selectedReport === 'decisions' && (
        <div className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200/90 dark:border-slate-800 shadow-2xs overflow-hidden w-full">
          <div className="p-6 border-b border-slate-100 dark:border-slate-800/80 flex items-center justify-between">
            <div>
              <h3 className="text-lg font-bold text-slate-900 dark:text-slate-100">
                Journal d&apos;audit des décisions tarifaires appliquées
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Traçabilité intégrale des validations humaines : date de séjour, tarifs avant/après, motif et utilisateur.
              </p>
            </div>
            <button
              onClick={() => handleExportCsv('decisions')}
              className="px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800/80 text-xs font-bold text-slate-700 dark:text-slate-300 flex items-center gap-1.5 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400" />
              <span>Exporter Journal (CSV)</span>
            </button>
          </div>

          {decisionsAuditRows.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-500 dark:text-slate-400 space-y-2">
              <p className="font-semibold text-slate-700 dark:text-slate-200">
                Aucune décision tarifaire enregistrée pour {hotelName}.
              </p>
              <p>
                Acceptez, modifiez ou refusez une recommandation dans Pricing Intelligent pour alimenter ce journal d&apos;audit.
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs border-collapse">
                <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800 text-[10px] uppercase font-bold text-slate-500 dark:text-slate-400 tracking-wider">
                  <tr>
                    <th className="py-3 px-4">RÉFÉRENCE</th>
                    <th className="py-3 px-3">DATE SÉJOUR</th>
                    <th className="py-3 px-3">CATÉGORIE</th>
                    <th className="py-3 px-3">ANCIEN TARIF</th>
                    <th className="py-3 px-3">TARIF SUGGÉRÉ</th>
                    <th className="py-3 px-3">TARIF VALIDÉ</th>
                    <th className="py-3 px-3">ÉCART</th>
                    <th className="py-3 px-4">MOTIF JUSTIFICATIF</th>
                    <th className="py-3 px-3">VALIDÉ PAR</th>
                    <th className="py-3 px-4 text-right">STATUT</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                  {decisionsAuditRows.map((dec) => (
                    <tr key={dec.id} className="hover:bg-slate-50/60 dark:hover:bg-slate-800/60">
                      <td className="py-3.5 px-4 font-mono font-bold text-slate-900 dark:text-slate-100">{dec.id}</td>
                      <td className="py-3.5 px-3 font-semibold text-slate-800 dark:text-slate-200">{dec.date}</td>
                      <td className="py-3.5 px-3 text-slate-700 dark:text-slate-300">{dec.cat}</td>
                      <td className="py-3.5 px-3 text-slate-500 dark:text-slate-400 line-through tabular-nums">{dec.oldP}</td>
                      <td className="py-3.5 px-3 text-slate-700 dark:text-slate-300 font-medium tabular-nums">{dec.sugP}</td>
                      <td className="py-3.5 px-3 font-black text-slate-900 dark:text-slate-100 tabular-nums">{dec.valP}</td>
                      <td className="py-3.5 px-3 font-bold text-emerald-700 dark:text-emerald-300 tabular-nums">{dec.delta}</td>
                      <td className="py-3.5 px-4 text-slate-600 dark:text-slate-400 max-w-xs">{dec.reason}</td>
                      <td className="py-3.5 px-3 text-slate-700 dark:text-slate-300">{dec.user}</td>
                      <td className="py-3.5 px-4 text-right">
                        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 dark:bg-emerald-900/40 text-emerald-800 dark:text-emerald-300">
                          <Check className="w-3 h-3 text-emerald-600 dark:text-emerald-400" />
                          {dec.status}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Global Bottom Status Footnote */}
      <div className="pt-4 border-t border-slate-200/60 dark:border-slate-800/70 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-[11px] text-slate-500 dark:text-slate-400">
        <div className="flex items-center gap-3">
          <span className="font-bold text-slate-700 dark:text-slate-300">FLOWTYM REVENUE</span>
          <span>Session active : {user?.email || 'WaliLarabi@gmail.com'}</span>
          <span className="text-slate-400">{hotelName}</span>
        </div>
        <div className="text-slate-400">
          Toute valeur affichée provient des fichiers importés ou des disponibilités saisies en base Supabase.
        </div>
      </div>
    </div>
  );
};
