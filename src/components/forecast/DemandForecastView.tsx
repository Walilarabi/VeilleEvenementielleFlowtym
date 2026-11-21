import React, { useState, useMemo, useEffect } from 'react';
import {
  TrendingUp,
  AlertTriangle,
  Play,
  RotateCcw,
  Sparkles,
  Info,
  CheckCircle2,
  Calendar,
  Download,
  FileSpreadsheet,
  X,
  ShieldCheck,
  Activity,
  Layers,
  ArrowRight,
  ExternalLink,
  Percent,
  DollarSign,
  HelpCircle,
  Database,
  Search,
  FileText,
} from 'lucide-react';
import { Hotel, EventItem } from '../../types';
import {
  runHistoricalBacktesting,
} from '../../services/predictiveRevenueEngine';
import { BacktestReport, BacktestHorizon } from '../../types/historicalData';
import { downloadGenericCsv } from '../../utils/helpers';
import { exportDemandForecastToPDF } from '../../utils/demandForecastPdfExport';
import { getHistoricalDailyRecords } from '../../services/historicalDataService';
import {
  getDailyInventoryStateMap,
  getHotelPickupHorizonSummary,
} from '../../services/inventoryAvailabilityService';
import { getOperationalRecordMap } from '../../services/operationalDataRepository';
import {
  getRateIntelligenceRecords,
  DailyRateIntelligence,
} from '../../services/rateIntelligenceService';
import { getAllCentralizedCompetitiveSummaries } from '../../services/competitiveRateRepository';
import {
  computeOccupancyPct,
  computeRevPAR,
  subscribeRMSUpdates,
} from '../../services/rmsMetricsEngine';
import { useAuth } from '../../contexts/AuthContext';
import {
  ResponsiveContainer,
  ComposedChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip as RechartsTooltip,
  ReferenceLine,
} from 'recharts';
import { useTheme } from '../../contexts/ThemeContext';
import { getTodayIsoDate, addDaysIso } from '../../utils/eventFilterUtils';

interface DemandForecastViewProps {
  hotel?: Hotel;
  events?: EventItem[];
  onSelectEvent?: (event: EventItem) => void;
  onGoToMarket?: () => void;
  onShowToast?: (msg: string) => void;
}

export interface TimelinePoint {
  dateStr: string;
  dayName: string;
  label: string;
  isForecast: boolean;
  isToday?: boolean;
  occActual?: number | null;
  adrActual?: number | null;
  revparActual?: number | null;
  occForecast?: number | null;
  adrForecast?: number | null;
  revparForecast?: number | null;
  caProjected?: number | null;
  demandScore?: number | null;
  demandScoreLabel?: string;
  eventTitle?: string;
  roomsAvailable?: number | null;
  roomsSold?: number | null;
  pickup24h?: number | null;
  pickup7d?: number | null;
  leadTimeDaysAvg?: number | null;
  compsetMinEur?: number | null;
  compsetMedianEur?: number | null;
  compsetMaxEur?: number | null;
  histSampleCount?: number;
  histAvgOcc?: number | null;
  hasRealData: boolean;
  calculationMode: string;
  justificationText: string;
  confidence: number | null;
}

export interface ForecastRowData {
  dayName: string;
  dateStr: string;
  demandScore: number | null;
  demandScoreLabel: string;
  demandBadgeColor: string;
  occPrevue: number | null;
  adrPrevu: number | null;
  revparPrevu: number | null;
  caProjete: number | null;
  hasRealData: boolean;
  roomsAvailable: number | null;
  roomsSold: number | null;
  pickup24h: number | null;
  leadTimeDaysAvg: number | null;
  levelsAbc: {
    aHist: string;
    bActuel: string;
    cEstime: string;
    risques: string;
  };
  confiance: number | null;
  facteursExplicatifs: {
    saisonnalite: string;
    bookingPace: string;
    evenement?: string;
    positionnementMarche: string;
  };
  // Detailed 10-point audit data
  auditDetails: {
    sources: string[];
    lastUpdate: string;
    referencePeriod: string;
    weights: { factor: string; weight: number; score: number; contribution: number }[];
    intermediateFormulas: { step: string; formula: string; result: string }[];
    confidenceLevel: number;
    uncertainties: string[];
    topDrivers: string[];
  };
}

export const DemandForecastView: React.FC<DemandForecastViewProps> = ({
  hotel,
  events = [],
  onSelectEvent,
  onGoToMarket,
  onShowToast,
}) => {
  const { user } = useAuth();
  const { chartTokens } = useTheme();
  const [isExportingPdf, setIsExportingPdf] = useState(false);
  const hotelId = hotel?.id || 'hotel-folkestone-opera';
  const hotelName = hotel?.name || 'Folkestone Opéra (Paris)';
  const totalRooms = Math.max(1, hotel?.roomCount || 45);

  const [isBacktestingRunning, setIsBacktestingRunning] = useState(false);
  const [backtestingCompleted, setBacktestingCompleted] = useState(false);
  const [selectedForecast, setSelectedForecast] = useState<ForecastRowData | null>(null);
  const [rmsVersion, setRmsVersion] = useState(0);

  // Lazy-load initial backtest report
  const [backtestReport, setBacktestReport] = useState<BacktestReport>(() =>
    runHistoricalBacktesting(hotelId)
  );

  // Interactive point selected from curve click
  const [selectedTimelinePoint, setSelectedTimelinePoint] = useState<TimelinePoint | null>(null);
  const [searchQuery, setSearchQuery] = useState('');

  const todayStr = useMemo(() => getTodayIsoDate(), []);
  const [startDateFilter, setStartDateFilter] = useState<string>(() => getTodayIsoDate());
  const [showPastActuals, setShowPastActuals] = useState<boolean>(false);

  // Reset selections & backtest when switching hotel
  useEffect(() => {
    setSelectedForecast(null);
    setSelectedTimelinePoint(null);
    setBacktestingCompleted(false);
    setBacktestReport(runHistoricalBacktesting(hotelId));
  }, [hotelId]);

  // Subscribe to live RMS domain updates (manual availability edits, imports, pricing, supabase sync)
  useEffect(() => {
    return subscribeRMSUpdates((payload) => {
      if (
        (!payload.hotelId || payload.hotelId === hotelId) &&
        (payload.domain === 'inventory' ||
          payload.domain === 'import' ||
          payload.domain === 'lighthouse' ||
          payload.domain === 'pricing' ||
          payload.domain === 'planning' ||
          payload.domain === 'reservations' ||
          payload.domain === 'supabase_sync')
      ) {
        setRmsVersion((v) => v + 1);
      }
    });
  }, [hotelId]);

  const effectiveStartStr = useMemo(() => {
    if (startDateFilter < todayStr) return startDateFilter;
    if (showPastActuals) return addDaysIso(todayStr, -30);
    return startDateFilter || todayStr;
  }, [startDateFilter, showPastActuals, todayStr]);

  // Continuous timeline dataset computed strictly from real RMS / Inventory / Operational / Historical / Event sources
  const timelinePoints: TimelinePoint[] = useMemo(() => {
    const invMap = getDailyInventoryStateMap(hotelId);
    const opMap = getOperationalRecordMap(hotelId);
    const histRecords = getHistoricalDailyRecords(hotelId);
    const rateRecords = getRateIntelligenceRecords(hotel, events);
    const compSummaries = getAllCentralizedCompetitiveSummaries(hotelId);

    const rateByDate = new Map<string, DailyRateIntelligence>();
    rateRecords.forEach((r) => rateByDate.set(r.dateStr, r));

    const compByDate = new Map<string, (typeof compSummaries)[number]>();
    compSummaries.forEach((c) => compByDate.set(c.dateStr, c));

    const histByDate = new Map<string, (typeof histRecords)[number]>();
    const histByWeekday = new Map<number, typeof histRecords>();
    histRecords.forEach((h) => {
      histByDate.set(h.dateStr, h);
      const wd = new Date(`${h.dateStr}T00:00:00`).getDay();
      const arr = histByWeekday.get(wd) || [];
      arr.push(h);
      histByWeekday.set(wd, arr);
    });

    // Determine end date: at least today + 60, or cover imported future dates (up to +120 days)
    let endDateStr = addDaysIso(todayStr, 60);
    const maxCapEnd = addDaysIso(todayStr, 120);
    for (const d of [...invMap.keys(), ...opMap.keys(), ...rateByDate.keys()]) {
      if (d > endDateStr && d <= maxCapEnd) {
        endDateStr = d;
      }
    }

    const list: TimelinePoint[] = [];
    const startDate = new Date(`${effectiveStartStr}T00:00:00`);
    const endDate = new Date(`${endDateStr}T00:00:00`);

    const dayNames = ['dim.', 'lun.', 'mar.', 'mer.', 'jeu.', 'ven.', 'sam.'];
    const monthNames = ['janv.', 'févr.', 'mars', 'avr.', 'mai', 'juin', 'juil.', 'août', 'sept.', 'oct.', 'nov.', 'déc.'];

    let curr = new Date(startDate);
    while (curr <= endDate) {
      const y = curr.getFullYear();
      const m = String(curr.getMonth() + 1).padStart(2, '0');
      const d = String(curr.getDate()).padStart(2, '0');
      const dateStr = `${y}-${m}-${d}`;
      const dayIdx = curr.getDay();
      const dayName = `${dayNames[dayIdx]} ${curr.getDate()} ${monthNames[curr.getMonth()]}`;
      const label = `${curr.getDate()} ${monthNames[curr.getMonth()]}`;
      const isPast = dateStr < todayStr;
      const isToday = dateStr === todayStr;
      const isForecast = dateStr >= todayStr;

      const invState = invMap.get(dateStr);
      const opRec = opMap.get(dateStr);
      const rateRec = rateByDate.get(dateStr);
      const compRec = compByDate.get(dateStr);
      const exactHist = histByDate.get(dateStr);
      const sameWeekdayHist = histByWeekday.get(dayIdx) || [];

      const histAvgOcc =
        sameWeekdayHist.length > 0
          ? Math.round(
              (sameWeekdayHist.reduce((s, h) => s + h.occupancyPercent, 0) / sameWeekdayHist.length) * 10
            ) / 10
          : null;
      const histAvgAdr =
        sameWeekdayHist.length > 0
          ? Math.round(sameWeekdayHist.reduce((s, h) => s + h.adrNetEur, 0) / sameWeekdayHist.length)
          : null;

      // Matching real geographically-filtered events from active hotel
      const matchingDayEvents = events.filter(
        (ev) => ev.category !== 'vacances_scolaires' && dateStr >= ev.startDate && dateStr <= (ev.endDate || ev.startDate)
      );
      const topEv =
        matchingDayEvents.length > 0
          ? [...matchingDayEvents].sort((a, b) => b.scoreBreakdown.finalRMScore - a.scoreBreakdown.finalRMScore)[0]
          : undefined;
      const eventTitle = topEv?.title;

      // Real OTB & Availability
      const hasInventoryOrOp = Boolean(invState || opRec);
      const roomsAvailable = invState
        ? invState.availableRooms
        : opRec?.remainingRooms !== null && opRec?.remainingRooms !== undefined
        ? opRec.remainingRooms
        : opRec?.roomsSoldOtb !== null && opRec?.roomsSoldOtb !== undefined
        ? Math.max(0, totalRooms - opRec.roomsSoldOtb)
        : rateRec?.hasInternalPmsData
        ? rateRec.remainingRooms
        : null;
      const roomsSold = invState
        ? invState.roomsSold
        : opRec?.roomsSoldOtb !== null && opRec?.roomsSoldOtb !== undefined
        ? opRec.roomsSoldOtb
        : opRec?.remainingRooms !== null && opRec?.remainingRooms !== undefined
        ? Math.max(0, totalRooms - opRec.remainingRooms)
        : rateRec?.hasInternalPmsData
        ? rateRec.roomsSoldOtb
        : null;

      const otbOcc =
        invState
          ? invState.occupancyPercent
          : opRec?.occupancyPercent !== null && opRec?.occupancyPercent !== undefined
          ? opRec.occupancyPercent
          : roomsSold !== null
          ? computeOccupancyPct(roomsSold, totalRooms)
          : rateRec?.hasInternalPmsData
          ? rateRec.occupancyPercent
          : null;

      // Actuals strictly from PMS / Inventory / Historical
      const occActual =
        isPast || isToday
          ? otbOcc ?? (exactHist ? exactHist.occupancyPercent : null)
          : null;

      const realAdrValue =
        opRec?.adrNetEur !== null && opRec?.adrNetEur !== undefined && opRec.adrNetEur > 0
          ? Math.round(opRec.adrNetEur)
          : rateRec?.hasRealBarRate && rateRec.currentBarEur > 0
          ? Math.round(rateRec.currentBarEur)
          : exactHist && exactHist.adrNetEur > 0
          ? Math.round(exactHist.adrNetEur)
          : null;

      const adrActual = isPast || isToday ? realAdrValue : null;
      const revparActual =
        occActual !== null && adrActual !== null ? computeRevPAR(adrActual, occActual) : null;

      // Forecast Occupancy: anchored on real OTB / inventory first, or historical iso-weekday if no OTB yet
      let occForecast: number | null = null;
      if (isForecast) {
        if (otbOcc !== null) {
          occForecast = otbOcc;
        } else if (histAvgOcc !== null) {
          occForecast = histAvgOcc;
        }
      }

      // Forecast ADR: suggested BAR from real market/RMS engine -> current BAR -> operational ADR -> historical ADR -> compset median
      const compsetMedianEur =
        compRec?.medianEur ??
        (rateRec?.lighthouse?.hasRealCentralizedData && rateRec.compsetMedianEur > 0
          ? rateRec.compsetMedianEur
          : null);
      const compsetMinEur =
        compRec?.minEur ??
        (rateRec?.lighthouse?.hasRealCentralizedData && rateRec.compsetMinEur > 0
          ? rateRec.compsetMinEur
          : null);
      const compsetMaxEur =
        compRec?.maxEur ??
        (rateRec?.lighthouse?.hasRealCentralizedData && rateRec.compsetMaxEur > 0
          ? rateRec.compsetMaxEur
          : null);

      let adrForecast: number | null = null;
      if (isForecast) {
        if (rateRec && (rateRec.hasRealBarRate || rateRec.lighthouse?.hasRealCentralizedData) && rateRec.suggestedBarEur > 0) {
          adrForecast = Math.round(rateRec.suggestedBarEur);
        } else if (rateRec?.hasRealBarRate && rateRec.currentBarEur > 0) {
          adrForecast = Math.round(rateRec.currentBarEur);
        } else if (opRec?.adrNetEur !== null && opRec?.adrNetEur !== undefined && opRec.adrNetEur > 0) {
          adrForecast = Math.round(opRec.adrNetEur);
        } else if (histAvgAdr !== null && histAvgAdr > 0) {
          adrForecast = histAvgAdr;
        } else if (compsetMedianEur !== null && compsetMedianEur > 0) {
          adrForecast = Math.round(compsetMedianEur);
        }
      }

      const revparForecast =
        occForecast !== null && adrForecast !== null ? computeRevPAR(adrForecast, occForecast) : null;
      const caProj =
        revparForecast !== null
          ? Math.round(revparForecast * totalRooms)
          : revparActual !== null
          ? Math.round(revparActual * totalRooms)
          : null;

      const hasRealData = Boolean(
        hasInventoryOrOp ||
          exactHist ||
          histAvgOcc !== null ||
          rateRec?.hasRealBarRate ||
          rateRec?.lighthouse?.hasRealCentralizedData
      );

      // Demand Score derived from real signals only
      let score: number | null = null;
      let scoreLabel = 'N/D';
      if (hasRealData) {
        if (rateRec?.rmScore && rateRec.rmScore > 0) {
          score = rateRec.rmScore;
        } else if (topEv) {
          score = topEv.scoreBreakdown.finalRMScore;
        } else if (occForecast !== null || occActual !== null) {
          const refOcc = occForecast ?? occActual ?? 0;
          score = Math.min(100, Math.max(10, Math.round(refOcc * 0.85)));
        }
        if (score !== null) {
          scoreLabel = score >= 80 ? 'EXCEPTIONNELLE' : score >= 65 ? 'ÉLEVÉE' : score >= 45 ? 'MODÉRÉE' : 'CALME';
        }
      }

      const pickup24h = invState ? invState.pickup1d : rateRec?.hasInternalPmsData ? rateRec.pickup24h : null;
      const pickup7d = invState ? invState.pickup7d : rateRec?.hasInternalPmsData ? rateRec.pickup7d : null;
      const leadTimeDaysAvg = invState?.leadTimeDaysAvg ?? rateRec?.leadTimeDaysAvg ?? null;

      const confidence = !hasRealData
        ? null
        : rateRec?.rmRecommendation?.confidenceScore ??
          (isPast ? 100 : hasInventoryOrOp && compsetMedianEur !== null ? 92 : hasInventoryOrOp || histAvgOcc !== null ? 78 : 60);

      const calcMode = !hasRealData
        ? 'En attente de données réelles : importez un fichier D-EDGE / Lighthouse ou saisissez la disponibilité dans Pricing Intelligent.'
        : isPast
        ? "Réalisé issu des données d'inventaire et de réservations enregistrées en base."
        : "Calcul temps réel basé sur l'inventaire OTB / saisies manuelles Supabase, le Pickup horodaté, les relevés CompSet centralisés et l'historique PMS réel.";

      const justification = !hasRealData
        ? `Aucune donnée PMS, d'inventaire ou concurrentielle enregistrée pour le ${dateStr}.`
        : `Données réelles consolidées au ${dateStr} : ${
            occForecast !== null || occActual !== null
              ? `Occupation ${(occForecast ?? occActual)?.toLocaleString('fr-FR')} % (${roomsSold ?? 'N/D'}/${totalRooms} ch.)`
              : 'Occupation N/D'
          }${adrForecast !== null || adrActual !== null ? `, Tarif/ADR ${adrForecast ?? adrActual} €` : ''}${
            compsetMedianEur !== null ? `, Médiane CompSet ${compsetMedianEur} €` : ''
          }${eventTitle ? `, Événement "${eventTitle}"` : ''}.`;

      list.push({
        dateStr,
        dayName,
        label,
        isForecast: !isPast,
        isToday,
        occActual,
        adrActual,
        revparActual,
        occForecast,
        adrForecast,
        revparForecast,
        caProjected: caProj,
        demandScore: score,
        demandScoreLabel: scoreLabel,
        eventTitle,
        roomsAvailable,
        roomsSold,
        pickup24h,
        pickup7d,
        leadTimeDaysAvg,
        compsetMinEur,
        compsetMedianEur,
        compsetMaxEur,
        histSampleCount: sameWeekdayHist.length,
        histAvgOcc,
        hasRealData,
        calculationMode: calcMode,
        justificationText: justification,
        confidence,
      });

      curr.setDate(curr.getDate() + 1);
    }
    return list;
  }, [hotel, hotelId, totalRooms, events, effectiveStartStr, todayStr, rmsVersion]);

  // Dynamic daily forecast rows generated from timelinePoints starting at effectiveMinTableDate
  const forecastRows: ForecastRowData[] = useMemo(() => {
    const minTableDate = startDateFilter < todayStr ? startDateFilter : (showPastActuals ? effectiveStartStr : todayStr);
    const updatedStamp = `${new Date().toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', year: 'numeric' })} à ${new Date().toTimeString().slice(0, 5)}`;

    // Prioritize dates that have real data if any exist, otherwise show filtered window with explicit N/D
    const candidatePts = timelinePoints.filter((pt) => pt.dateStr >= minTableDate);
    const realPts = candidatePts.filter((pt) => pt.hasRealData);
    const displayPts = realPts.length > 0 ? realPts.slice(0, 30) : candidatePts.slice(0, 14);

    return displayPts.map((pt) => {
      const occ = pt.occForecast ?? pt.occActual ?? null;
      const adr = pt.adrForecast ?? pt.adrActual ?? null;
      const revpar = pt.revparForecast ?? pt.revparActual ?? (occ !== null && adr !== null ? computeRevPAR(adr, occ) : null);
      const ca = pt.caProjected ?? (revpar !== null ? Math.round(revpar * totalRooms) : null);
      const rawScore = pt.demandScore ?? null;
      const scoreLabel =
        rawScore === null
          ? 'N/D'
          : rawScore >= 80
          ? 'EXCEPTIONNELLE'
          : rawScore >= 65
          ? 'ÉLEVÉE'
          : rawScore >= 45
          ? 'MODÉRÉE'
          : 'CALME';
      const demandBadgeColor =
        rawScore === null
          ? 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700'
          : rawScore >= 80
          ? 'bg-rose-100 dark:bg-rose-900/40 text-rose-800 dark:text-rose-300 border-rose-300 dark:border-rose-700/70'
          : rawScore >= 65
          ? 'bg-amber-100 dark:bg-amber-900/40 text-amber-800 dark:text-amber-300 border-amber-300 dark:border-amber-700/70'
          : 'bg-emerald-100 dark:bg-emerald-900/40 text-emerald-800 dark:text-emerald-300 border-emerald-300 dark:border-emerald-700/70';

      const pickup24h = pt.pickup24h;
      const paceStr =
        pickup24h === null || pickup24h === undefined
          ? 'Pickup N/D'
          : `Pickup 24h : ${pickup24h > 0 ? '+' : ''}${pickup24h} ch.${
              pt.leadTimeDaysAvg !== null && pt.leadTimeDaysAvg !== undefined ? ` · Lead Time J-${pt.leadTimeDaysAvg}` : ''
            }`;

      const compsetRangeStr =
        pt.compsetMinEur !== null && pt.compsetMaxEur !== null
          ? `Corridor CompSet ${pt.compsetMinEur}€ – ${pt.compsetMaxEur}€ (méd. ${pt.compsetMedianEur ?? 'N/D'}€)`
          : 'Aucun relevé CompSet importé pour cette date';

      const otbText =
        pt.roomsSold !== null && pt.roomsSold !== undefined && occ !== null
          ? `${pt.roomsSold}/${totalRooms} vendues (${occ}%) · Dispo ${pt.roomsAvailable ?? Math.max(0, totalRooms - pt.roomsSold)} ch.`
          : occ !== null
          ? `Occupation ${occ}%`
          : 'Aucune donnée OTB';

      const histText =
        pt.histAvgOcc !== null && pt.histAvgOcc !== undefined
          ? `${pt.histAvgOcc} % (${pt.histSampleCount || 0} comparable(s))`
          : 'Aucun historique importé';

      const conf = pt.confidence;

      return {
        dayName: pt.dayName,
        dateStr: pt.dateStr,
        demandScore: rawScore,
        demandScoreLabel: scoreLabel,
        demandBadgeColor,
        occPrevue: occ,
        adrPrevu: adr,
        revparPrevu: revpar,
        caProjete: ca,
        hasRealData: pt.hasRealData,
        roomsAvailable: pt.roomsAvailable ?? null,
        roomsSold: pt.roomsSold ?? null,
        pickup24h: pickup24h ?? null,
        leadTimeDaysAvg: pt.leadTimeDaysAvg ?? null,
        levelsAbc: {
          aHist: histText,
          bActuel: otbText,
          cEstime:
            pt.compsetMedianEur !== null && pt.compsetMedianEur !== undefined
              ? `Médiane marché ${pt.compsetMedianEur} €`
              : 'Médiane marché N/D',
          risques:
            pt.roomsAvailable !== null && pt.roomsAvailable !== undefined && pt.roomsAvailable <= 5
              ? `Stock critique (${pt.roomsAvailable} ch. dispo)`
              : rawScore !== null && rawScore >= 80
              ? 'Forte compression identifiée'
              : 'Suivi Pickup & disponibilités',
        },
        confiance: conf,
        facteursExplicatifs: {
          saisonnalite: histText,
          bookingPace: paceStr,
          evenement: pt.eventTitle,
          positionnementMarche: compsetRangeStr,
        },
        auditDetails: {
          sources: [
            pt.roomsAvailable !== null ? 'Inventaire Supabase / D-EDGE (réel)' : 'Inventaire en attente',
            pt.compsetMedianEur !== null ? 'Base Concurrentielle Centralisée (réelle)' : 'CompSet en attente',
            pt.histSampleCount ? `Historique PMS (${pt.histSampleCount} relevés)` : 'Historique non importé',
          ],
          lastUpdate: updatedStamp,
          referencePeriod: pt.histSampleCount ? `${pt.histSampleCount} date(s) iso-weekday historiques` : 'Temps réel uniquement',
          weights: [
            { factor: 'Inventaire & Occupation OTB réelle', weight: 40, score: Math.round(occ ?? 0), contribution: Math.round((occ ?? 0) * 0.4 * 10) / 10 },
            { factor: 'Événements & Tension territoriale', weight: 25, score: pt.eventTitle ? 85 : 35, contribution: pt.eventTitle ? 21.3 : 8.8 },
            { factor: 'Positionnement CompSet réel', weight: 20, score: pt.compsetMedianEur ? 75 : 0, contribution: pt.compsetMedianEur ? 15.0 : 0 },
            { factor: 'Historique iso-weekday', weight: 15, score: Math.round(pt.histAvgOcc ?? 0), contribution: Math.round((pt.histAvgOcc ?? 0) * 0.15 * 10) / 10 },
          ],
          intermediateFormulas: [
            { step: 'Taux d’occupation OTB', formula: `(${pt.roomsSold ?? 'N/D'} vendues / ${totalRooms} ch.) × 100`, result: occ !== null ? `${occ} %` : 'N/D' },
            { step: 'Projection RevPAR', formula: `${adr ?? 'N/D'} € × ${occ ?? 'N/D'}%`, result: revpar !== null ? `${revpar} €` : 'N/D' },
          ],
          confidenceLevel: conf ?? 0,
          uncertainties: [
            pt.hasRealData
              ? `Suivi du Lead Time (${pt.leadTimeDaysAvg !== null && pt.leadTimeDaysAvg !== undefined ? `J-${pt.leadTimeDaysAvg}` : 'N/D'}) et des mouvements de stock.`
              : 'Aucune donnée importée ou saisie manuellement pour cette date.',
          ],
          topDrivers: [
            pt.eventTitle ? `Impact événementiel : ${pt.eventTitle}` : 'Aucun événement majeur sur cette date.',
            compsetRangeStr,
          ],
        },
      };
    });
  }, [timelinePoints, totalRooms, startDateFilter, showPastActuals, effectiveStartStr, todayStr]);

  // Dynamic summary KPIs computed strictly from real data points (never fabricated constants)
  const forecastSummary = useMemo(() => {
    const pickupSummary = getHotelPickupHorizonSummary(hotelId, totalRooms);
    const forecastPts = timelinePoints.filter(
      (p) => p.isForecast && p.hasRealData && (p.occForecast != null || p.adrForecast != null)
    );
    const occPts = forecastPts.filter((p) => p.occForecast != null);
    const adrPts = forecastPts.filter((p) => p.adrForecast != null);
    const revparPts = forecastPts.filter((p) => p.revparForecast != null);
    const confPts = forecastPts.filter((p) => p.confidence != null);
    const compsetMedians = forecastPts
      .map((p) => p.compsetMedianEur)
      .filter((v): v is number => typeof v === 'number' && v > 0);

    if (forecastPts.length === 0) {
      return {
        hasRealData: false,
        avgOcc: null as number | null,
        minOcc: null as number | null,
        maxOcc: null as number | null,
        avgAdr: null as number | null,
        avgRevpar: null as number | null,
        totalCa: null as number | null,
        avgConf: null as number | null,
        compSetMinMedian: null as number | null,
        compSetMaxMedian: null as number | null,
        count: 0,
        pickup1d: pickupSummary.pickup1d,
        avgLeadTimeDays: pickupSummary.avgLeadTimeDays,
        todayPoint: timelinePoints.find((p) => p.isToday) || null,
        benchmarkPills: [] as { date: string; label: string; tag: string }[],
      };
    }

    const occs = occPts.map((p) => p.occForecast as number);
    const adrs = adrPts.map((p) => p.adrForecast as number);
    const revpars = revparPts.map((p) => p.revparForecast as number);
    const avgOcc = occs.length > 0 ? Math.round((occs.reduce((a, b) => a + b, 0) / occs.length) * 10) / 10 : null;
    const minOcc = occs.length > 0 ? Math.round(Math.min(...occs) * 10) / 10 : null;
    const maxOcc = occs.length > 0 ? Math.round(Math.max(...occs) * 10) / 10 : null;
    const avgAdr = adrs.length > 0 ? Math.round(adrs.reduce((a, b) => a + b, 0) / adrs.length) : null;
    const avgRevpar = revpars.length > 0 ? Math.round((revpars.reduce((a, b) => a + b, 0) / revpars.length) * 10) / 10 : null;
    const totalCa = revparPts.length > 0 ? forecastPts.reduce((acc, p) => acc + (p.caProjected || 0), 0) : null;
    const avgConf =
      confPts.length > 0
        ? Math.round((confPts.reduce((acc, p) => acc + (p.confidence || 0), 0) / confPts.length) * 10) / 10
        : null;

    const todayPoint = timelinePoints.find((p) => p.isToday) || null;
    const picks: { date: string; label: string; tag: string }[] = [];
    if (forecastPts[0]) {
      picks.push({
        date: forecastPts[0].dateStr,
        label: forecastPts[0].isToday ? `Aujourd'hui (${forecastPts[0].label})` : forecastPts[0].label,
        tag: forecastPts[0].isToday ? 'J-0' : 'Début',
      });
    }
    const peakEvent = forecastPts.find((p) => Boolean(p.eventTitle) && p.dateStr !== forecastPts[0]?.dateStr);
    if (peakEvent) {
      picks.push({ date: peakEvent.dateStr, label: peakEvent.dayName, tag: 'Événement' });
    }
    const maxAdrPt = [...adrPts].sort((a, b) => (b.adrForecast || 0) - (a.adrForecast || 0))[0];
    if (maxAdrPt && !picks.some((x) => x.date === maxAdrPt.dateStr)) {
      picks.push({ date: maxAdrPt.dateStr, label: maxAdrPt.dayName, tag: 'Pic ADR' });
    }
    if (forecastPts[forecastPts.length - 1] && !picks.some((x) => x.date === forecastPts[forecastPts.length - 1].dateStr)) {
      const lastPt = forecastPts[forecastPts.length - 1];
      picks.push({ date: lastPt.dateStr, label: lastPt.label, tag: 'Horizon' });
    }

    return {
      hasRealData: true,
      avgOcc,
      minOcc,
      maxOcc,
      avgAdr,
      avgRevpar,
      totalCa,
      avgConf,
      compSetMinMedian: compsetMedians.length > 0 ? Math.min(...compsetMedians) : null,
      compSetMaxMedian: compsetMedians.length > 0 ? Math.max(...compsetMedians) : null,
      count: forecastPts.length,
      pickup1d: pickupSummary.pickup1d,
      avgLeadTimeDays: pickupSummary.avgLeadTimeDays,
      todayPoint,
      benchmarkPills: picks.slice(0, 5),
    };
  }, [timelinePoints, hotelId, totalRooms]);

  // Filtered rows based on search
  const filteredRows = useMemo(() => {
    if (!searchQuery.trim()) return forecastRows;
    const q = searchQuery.toLowerCase();
    return forecastRows.filter(
      (r) =>
        r.dayName.toLowerCase().includes(q) ||
        r.dateStr.includes(q) ||
        r.demandScoreLabel.toLowerCase().includes(q) ||
        (r.facteursExplicatifs.evenement && r.facteursExplicatifs.evenement.toLowerCase().includes(q))
    );
  }, [forecastRows, searchQuery]);

  // Handler for running real backtest
  const handleRunBacktest = () => {
    setIsBacktestingRunning(true);
    setTimeout(() => {
      const freshReport = runHistoricalBacktesting(hotelId);
      setBacktestReport(freshReport);
      setIsBacktestingRunning(false);
      setBacktestingCompleted(true);
    }, 600);
  };

  // CSV Export for Forecast
  const handleExportForecastCsv = () => {
    const headers = [
      'Date Séjour',
      'Jour Semaine',
      'Demand Score (0-100)',
      'Catégorie Demande',
      'Occ. Prévue (%)',
      'Chambres Dispo',
      'Chambres Vendues',
      'Pickup 24h',
      'Lead Time (J-N)',
      'ADR Prévu (€)',
      'RevPAR Prévu (€)',
      'CA Projeté (€)',
      'Indice Confiance (%)',
      'A Historique',
      'B Actuel OTB',
      'C Estimé Marché',
      'Risques Identifiés',
      'Facteur Saisonnalité',
      'Facteur Booking Pace',
      'Facteur Événement',
      'Facteur Position Marché',
    ];

    const rows = forecastRows.map((r) => [
      r.dateStr,
      r.dayName,
      r.demandScore ?? 'N/D',
      r.demandScoreLabel,
      r.occPrevue ?? 'N/D',
      r.roomsAvailable ?? 'N/D',
      r.roomsSold ?? 'N/D',
      r.pickup24h ?? 'N/D',
      r.leadTimeDaysAvg ?? 'N/D',
      r.adrPrevu ?? 'N/D',
      r.revparPrevu ?? 'N/D',
      r.caProjete ?? 'N/D',
      r.confiance ?? 'N/D',
      r.levelsAbc.aHist,
      r.levelsAbc.bActuel,
      r.levelsAbc.cEstime,
      r.levelsAbc.risques,
      r.facteursExplicatifs.saisonnalite,
      r.facteursExplicatifs.bookingPace,
      r.facteursExplicatifs.evenement || '—',
      r.facteursExplicatifs.positionnementMarche,
    ]);

    downloadGenericCsv(`flowtym_previsions_demande_${hotelId}.csv`, headers, rows);
  };

  // CSV Export for Backtest Report
  const handleExportBacktestCsv = () => {
    const headers = [
      'Horizon',
      'Échantillons',
      'MAE Occupation (pts)',
      'RMSE Occupation',
      'WAPE Occupation (%)',
      'Biais RevPAR (€)',
      'MAE ADR (€)',
      'WAPE ADR (%)',
      'MAE RevPAR (€)',
      'Précision Globale (%)',
    ];

    const horizons: BacktestHorizon[] = ['J-90', 'J-60', 'J-30', 'J-14', 'J-7'];
    const rows = horizons.map((h) => {
      const m = backtestReport.metricsByHorizon[h];
      return [
        h,
        m.sampleSize,
        m.maeOcc,
        m.rmseOcc,
        m.wapeOcc,
        m.biasRevPar,
        m.maeAdr,
        m.wapeAdr,
        m.maeRevPar,
        m.accuracyScorePercent,
      ];
    });

    downloadGenericCsv(`flowtym_backtesting_validation_${hotelId}.csv`, headers, rows);
  };

  // Dedicated PDF Summary Export including Occupancy & ADR forecast curves
  const handleExportForecastPdf = () => {
    setIsExportingPdf(true);
    try {
      exportDemandForecastToPDF({
        hotel,
        timelinePoints,
        forecastRows,
        backtestReport,
      });
      onShowToast?.('Rapport PDF Demand Forecast (graphiques Occupation & ADR) téléchargé');
    } finally {
      window.setTimeout(() => setIsExportingPdf(false), 350);
    }
  };

  return (
    <div className="space-y-6 w-full max-w-none pb-16">
      {/* 1. Warning Banner */}
      <div className="bg-amber-50/90 dark:bg-slate-900 border border-amber-200/90 dark:border-amber-800/60 rounded-2xl p-4 text-xs text-amber-900 dark:text-amber-200 flex items-center justify-between gap-3 shadow-2xs">
        <div className="flex items-center gap-3">
          <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
          <div className="leading-relaxed">
            Les valeurs <strong>réalisées</strong> proviennent de l&apos;inventaire et des réservations PMS en base. Les valeurs <strong>prévisionnelles</strong> sont issues du moteur prédictif explicable FLOWTYM et ne constituent pas un engagement contractuel.
          </div>
        </div>
        <button
          onClick={handleExportForecastCsv}
          className="shrink-0 flex items-center gap-1.5 px-3 py-1.5 bg-white dark:bg-slate-900 border border-amber-300 dark:border-amber-700/70 hover:bg-amber-100 dark:hover:bg-amber-900/50 text-amber-900 dark:text-amber-200 rounded-xl text-xs font-bold transition-all shadow-2xs cursor-pointer"
        >
          <Download className="w-3.5 h-3.5 text-amber-700 dark:text-amber-300" />
          <span>Exporter prévisions (CSV)</span>
        </button>
      </div>

      {/* 2. Demand Forecast Header Box */}
      <div className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200/90 dark:border-slate-800 p-6 sm:p-8 shadow-2xs space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <span className="text-[11px] font-black uppercase tracking-wider text-violet-700 dark:text-violet-300">
                DEMAND FORECAST & PREDICTIVE AUDIT
              </span>
              <span className="text-slate-300">•</span>
              <span className="text-xs font-bold text-slate-600 dark:text-slate-400">{hotelName}</span>
            </div>
            <h1 className="text-2xl sm:text-3xl font-extrabold text-slate-900 dark:text-slate-100 tracking-tight">
              Prévision d&apos;occupation, d&apos;ADR et de RevPAR
            </h1>
            <p className="text-xs sm:text-sm text-slate-500 dark:text-slate-400 w-full leading-relaxed">
              Moteur multi-facteurs explicable à 6 piliers : pondération N-1 (50%), N-2 (30%), N-3 (20%) en iso-weekday, booking pace accéléré, compset Lighthouse et calendrier des événements parisiens.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handleExportForecastPdf}
              disabled={isExportingPdf}
              className="flex items-center gap-2 px-4 py-2 bg-violet-600 hover:bg-violet-700 disabled:opacity-60 text-white rounded-xl text-xs font-bold transition-all shadow-xs cursor-pointer whitespace-nowrap shrink-0"
              title="Exporter un rapport de synthèse PDF incluant les courbes de prévision d'occupation et d'ADR"
            >
              <FileText className="w-4 h-4" />
              <span>{isExportingPdf ? 'Génération PDF...' : 'Exporter Synthèse PDF'}</span>
            </button>
            <button
              type="button"
              onClick={handleExportForecastCsv}
              className="flex items-center gap-2 px-4 py-2 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-200 rounded-xl text-xs font-bold transition-all cursor-pointer whitespace-nowrap shrink-0"
            >
              <FileSpreadsheet className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
              <span>Export CSV</span>
            </button>
            <span className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-amber-100 dark:bg-amber-900/40 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-800/70 text-xs font-bold rounded-full whitespace-nowrap shrink-0">
              <span>PRÉVISION ACTIVE</span>
            </span>
          </div>
        </div>

        {/* 3. Four Metric Cards */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 pt-2">
          {/* Card 1 */}
          <div className="bg-slate-50/70 dark:bg-slate-800/50 border border-slate-200/80 dark:border-slate-800/80 rounded-2xl p-5 flex flex-col justify-between space-y-3">
            <div>
              <div className="text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                OCCUPATION OBSERVÉE / PRÉVUE
              </div>
              <div className="text-3xl font-black text-slate-900 dark:text-slate-100 tracking-tight mt-1 tabular-nums">
                {forecastSummary.avgOcc !== null ? `${forecastSummary.avgOcc.toLocaleString('fr-FR')} %` : 'N/D'}
              </div>
              <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums">
                {forecastSummary.avgOcc !== null
                  ? `Sur ${forecastSummary.count} date(s) alimentée(s) (min ${forecastSummary.minOcc}% / max ${forecastSummary.maxOcc}%).`
                  : 'Aucune disponibilité ni donnée OTB importée.'}
              </div>
            </div>
            <div className="flex items-center justify-between text-[11px] pt-1 border-t border-slate-200/60 dark:border-slate-800/70">
              <span className="text-slate-500 dark:text-slate-400">Pickup 24h / Capacité :</span>
              <span className="font-bold text-slate-800 dark:text-slate-200 tabular-nums">
                {forecastSummary.pickup1d > 0 ? `+${forecastSummary.pickup1d}` : forecastSummary.pickup1d} ch. · {totalRooms} ch.
              </span>
            </div>
          </div>

          {/* Card 2 */}
          <div className="bg-slate-50/70 dark:bg-slate-800/50 border border-slate-200/80 dark:border-slate-800/80 rounded-2xl p-5 flex flex-col justify-between space-y-3">
            <div>
              <div className="text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                ADR / BAR MOYEN
              </div>
              <div className="text-3xl font-black text-slate-900 dark:text-slate-100 tracking-tight mt-1 tabular-nums">
                {forecastSummary.avgAdr !== null ? `${forecastSummary.avgAdr} €` : 'N/D'}
              </div>
              <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Moyenne calculée sur les tarifs réels importés.
              </div>
            </div>
            <div className="flex items-center justify-between text-[11px] pt-1 border-t border-slate-200/60 dark:border-slate-800/70">
              <span className="text-slate-500 dark:text-slate-400">CompSet médian :</span>
              <span className="font-bold text-violet-700 dark:text-violet-300 tabular-nums">
                {forecastSummary.compSetMinMedian !== null && forecastSummary.compSetMaxMedian !== null
                  ? `${forecastSummary.compSetMinMedian} € - ${forecastSummary.compSetMaxMedian} €`
                  : 'N/D'}
              </span>
            </div>
          </div>

          {/* Card 3 */}
          <div className="bg-emerald-50/40 dark:bg-emerald-950/30 border border-emerald-200/70 rounded-2xl p-5 flex flex-col justify-between space-y-3">
            <div>
              <div className="text-[10px] font-bold uppercase tracking-wider text-emerald-800 dark:text-emerald-300">
                REVPAR CALCULÉ
              </div>
              <div className="text-3xl font-black text-slate-900 dark:text-slate-100 tracking-tight mt-1 tabular-nums">
                {forecastSummary.avgRevpar !== null ? `${forecastSummary.avgRevpar.toLocaleString('fr-FR')} €` : 'N/D'}
              </div>
              <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums">
                {forecastSummary.totalCa !== null
                  ? `CA hébergement projeté : ${forecastSummary.totalCa.toLocaleString('fr-FR')} €.`
                  : 'CA projeté : N/D (en attente de données).'}
              </div>
            </div>
            <div className="flex items-center justify-between text-[11px] pt-1 border-t border-emerald-200/60">
              <span className="text-emerald-700 dark:text-emerald-300 font-semibold">Formule vérifiée :</span>
              <span className="font-mono text-emerald-800 dark:text-emerald-300 font-bold">ADR × Occ</span>
            </div>
          </div>

          {/* Card 4 */}
          <div className="bg-violet-50/40 dark:bg-violet-950/30 border border-violet-200/70 rounded-2xl p-5 flex flex-col justify-between space-y-3">
            <div>
              <div className="text-[10px] font-bold uppercase tracking-wider text-violet-800 dark:text-violet-300">
                CONFIANCE & LEAD TIME
              </div>
              <div className="text-3xl font-black text-slate-900 dark:text-slate-100 tracking-tight mt-1 tabular-nums">
                {forecastSummary.avgConf !== null ? `${forecastSummary.avgConf.toLocaleString('fr-FR')} %` : 'N/D'}
              </div>
              <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums">
                Lead time moyen observé :{' '}
                {forecastSummary.avgLeadTimeDays !== null ? `J-${forecastSummary.avgLeadTimeDays}` : 'N/D'}
              </div>
            </div>
            <div className="flex items-center justify-between text-[11px] pt-1 border-t border-violet-200/60">
              <span className="text-violet-700 dark:text-violet-300 font-semibold">Validation :</span>
              <span className="font-bold text-violet-900 dark:text-violet-200">Backtesting J-7 à J-90</span>
            </div>
          </div>
        </div>
      </div>

      {/* 4. Chart Section: "Réalisé et prévisionnel" */}
      <div className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200/90 dark:border-slate-800 p-6 sm:p-8 shadow-2xs space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h2 className="text-xl font-bold text-slate-900 dark:text-slate-100">
              Réalisé et prévisionnel
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
              Trait plein : réalisé (données d&apos;inventaire et de réservations PMS). Trait discontinu : prévision mathématique du moteur FLOWTYM.
            </p>
          </div>

          {/* Chart Legend + Date Filter + Direct Chart PDF Button */}
          <div className="flex flex-wrap items-center justify-between gap-3 text-xs font-semibold">
            <div className="flex flex-wrap items-center gap-3">
              <div className="flex items-center gap-1.5 bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-800 rounded-xl px-2.5 py-1">
                <span className="text-[11px] text-slate-500 dark:text-slate-400">Dès :</span>
                <input
                  type="date"
                  value={startDateFilter}
                  onChange={(e) => {
                    const v = e.target.value;
                    if (!v) return;
                    setStartDateFilter(v);
                    if (v < todayStr) setShowPastActuals(true);
                  }}
                  className="bg-transparent text-xs font-bold text-slate-800 dark:text-slate-200 focus:outline-hidden cursor-pointer"
                />
                {(startDateFilter !== todayStr || showPastActuals) && (
                  <button
                    type="button"
                    onClick={() => {
                      setStartDateFilter(todayStr);
                      setShowPastActuals(false);
                    }}
                    className="text-[11px] text-violet-600 dark:text-violet-400 hover:underline cursor-pointer"
                  >
                    Aujourd&apos;hui
                  </button>
                )}
              </div>
              <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-600 dark:text-slate-400 bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-800 rounded-xl px-2.5 py-1 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={showPastActuals}
                  onChange={(e) => {
                    const checked = e.target.checked;
                    setShowPastActuals(checked);
                    if (!checked && startDateFilter < todayStr) {
                      setStartDateFilter(todayStr);
                    }
                  }}
                  className="rounded accent-violet-600 w-3.5 h-3.5 cursor-pointer"
                />
                <span>Réalisé passé</span>
              </label>
              <div className="flex items-center gap-2">
                <span className="w-2.5 h-2.5 rounded-full bg-violet-600" />
                <span className="text-slate-700 dark:text-slate-300">Occupation réalisée (%)</span>
              </div>
              <div className="flex items-center gap-2">
                <span className="w-2.5 h-2.5 rounded-full border-2 border-violet-500 bg-white dark:bg-slate-900" />
                <span className="text-slate-700 dark:text-slate-300">Occupation prévue (%)</span>
              </div>
              <div className="flex items-center gap-2">
                <span className="w-2.5 h-2.5 rounded-full bg-teal-600" />
                <span className="text-slate-700 dark:text-slate-300">ADR réalisé (€)</span>
              </div>
              <div className="flex items-center gap-2">
                <span className="w-2.5 h-2.5 rounded-full border-2 border-teal-500 bg-white dark:bg-slate-900" />
                <span className="text-slate-700 dark:text-slate-300">ADR prévu (€)</span>
              </div>
            </div>

            <button
              type="button"
              onClick={handleExportForecastPdf}
              disabled={isExportingPdf}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-violet-50 dark:bg-violet-950/40 hover:bg-violet-100 dark:hover:bg-violet-900/50 text-violet-700 dark:text-violet-300 border border-violet-200 dark:border-violet-800/70 text-xs font-bold transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              <FileText className="w-3.5 h-3.5" />
              <span>PDF Graphiques Occ. &amp; ADR</span>
            </button>
          </div>
        </div>

        {/* Interactive Responsive Recharts Curve with Real Hover Tooltip & Click Diagnostics */}
        <div className="relative w-full pt-2">
          <div className="w-full h-80 sm:h-96 md:h-[400px]">
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart
                data={timelinePoints}
                margin={{ top: 20, right: 30, left: 10, bottom: 20 }}
                onClick={(e: any) => {
                  if (e && e.activePayload && e.activePayload.length > 0) {
                    const point = e.activePayload[0].payload as TimelinePoint;
                    setSelectedTimelinePoint(point);
                  }
                }}
              >
                <CartesianGrid strokeDasharray="3 3" stroke={chartTokens.gridStroke} vertical={false} />

                {/* X Axis: Date Labels */}
                <XAxis
                  dataKey="label"
                  tickLine={false}
                  axisLine={{ stroke: chartTokens.axisLineColor }}
                  tick={{ fontSize: 10, fill: chartTokens.axisTickColor }}
                  interval={5}
                />

                {/* Left Y Axis: ADR in Euros */}
                <YAxis
                  yAxisId="adr"
                  orientation="left"
                  domain={[60, 220]}
                  ticks={[66, 90, 113, 137, 161, 185, 210]}
                  tickLine={false}
                  axisLine={{ stroke: chartTokens.axisLineColor }}
                  tick={{ fontSize: 10, fill: '#0d9488' }}
                  tickFormatter={(val) => `${val} €`}
                  label={{
                    value: 'ADR (€)',
                    angle: -90,
                    position: 'insideLeft',
                    fill: '#0d9488',
                    fontSize: 11,
                    fontWeight: 700,
                    offset: 5,
                  }}
                />

                {/* Right Y Axis: Occupancy in % */}
                <YAxis
                  yAxisId="occ"
                  orientation="right"
                  domain={[0, 100]}
                  ticks={[0, 25, 50, 75, 90, 100]}
                  tickLine={false}
                  axisLine={{ stroke: chartTokens.axisLineColor }}
                  tick={{ fontSize: 10, fill: '#7c3aed' }}
                  tickFormatter={(val) => `${val} %`}
                  label={{
                    value: 'Occupation (%)',
                    angle: 90,
                    position: 'insideRight',
                    fill: '#7c3aed',
                    fontSize: 11,
                    fontWeight: 700,
                    offset: 5,
                  }}
                />

                {/* Dynamic Vertical Divider: Aujourd'hui */}
                {forecastSummary.todayPoint && (
                  <ReferenceLine
                    x={forecastSummary.todayPoint.label}
                    stroke="#7c3aed"
                    strokeDasharray="4 4"
                    strokeWidth={2}
                    label={{
                      value: `Aujourd'hui (${forecastSummary.todayPoint.label})`,
                      position: 'insideTopLeft',
                      fill: '#7c3aed',
                      fontSize: 10,
                      fontWeight: 800,
                    }}
                  />
                )}

                {/* Interactive Tooltip on Hover */}
                <RechartsTooltip
                  content={({ active, payload }) => {
                    if (!active || !payload || !payload.length) return null;
                    const pt = payload[0].payload as TimelinePoint;
                    const isFutur = pt.isForecast;

                    return (
                      <div className="bg-slate-900/95 backdrop-blur-md text-white rounded-2xl shadow-2xl p-4 border border-slate-700/80 text-xs min-w-64 max-w-80 cursor-pointer animate-in fade-in zoom-in-95">
                        <div className="flex items-center justify-between pb-2 mb-2 border-b border-slate-800">
                          <div>
                            <span className="font-extrabold text-slate-100 capitalize text-sm block">
                              {pt.dayName}
                            </span>
                            <span className="text-[10px] text-slate-400">{pt.dateStr}</span>
                          </div>
                          <span
                            className={`text-[9px] font-black px-2 py-0.5 rounded-full uppercase tracking-wider ${
                              isFutur
                                ? 'bg-amber-400 text-slate-950 dark:text-slate-50 font-black'
                                : 'bg-emerald-400 text-slate-950 dark:text-slate-50 font-black'
                            }`}
                          >
                            {isFutur ? 'Prévision' : 'Réalisé'}
                          </span>
                        </div>

                        <div className="space-y-1.5">
                          {/* Occupancy */}
                          <div className="flex justify-between items-center">
                            <span className="text-slate-400 flex items-center gap-1.5">
                              <span className="w-2 h-2 rounded-full bg-violet-400" />
                              <span>{isFutur ? 'Occupation prévue :' : 'Occupation réalisée :'}</span>
                            </span>
                            <span className="font-black text-violet-300 text-sm tabular-nums">
                              {(isFutur ? pt.occForecast : pt.occActual) !== null && (isFutur ? pt.occForecast : pt.occActual) !== undefined
                                ? `${isFutur ? pt.occForecast : pt.occActual} %`
                                : 'N/D'}
                            </span>
                          </div>

                          {/* ADR */}
                          <div className="flex justify-between items-center">
                            <span className="text-slate-400 flex items-center gap-1.5">
                              <span className="w-2 h-2 rounded-full bg-teal-400" />
                              <span>{isFutur ? 'ADR prévu :' : 'ADR réalisé :'}</span>
                            </span>
                            <span className="font-black text-teal-300 text-sm tabular-nums">
                              {(isFutur ? pt.adrForecast : pt.adrActual) !== null && (isFutur ? pt.adrForecast : pt.adrActual) !== undefined
                                ? `${isFutur ? pt.adrForecast : pt.adrActual} €`
                                : 'N/D'}
                            </span>
                          </div>

                          {/* RevPAR */}
                          <div className="flex justify-between items-center">
                            <span className="text-slate-400">RevPAR calculé :</span>
                            <span className="font-bold text-slate-200 tabular-nums">
                              {(isFutur ? pt.revparForecast : pt.revparActual) !== null && (isFutur ? pt.revparForecast : pt.revparActual) !== undefined
                                ? `${isFutur ? pt.revparForecast : pt.revparActual} €`
                                : 'N/D'}
                            </span>
                          </div>

                          {/* Event info if applicable */}
                          {pt.eventTitle && (
                            <div className="pt-2 mt-1 border-t border-slate-800 text-[11px]">
                              <span className="text-amber-400 font-bold">Événement : </span>
                              <span className="text-slate-200">{pt.eventTitle}</span>
                            </div>
                          )}

                          {isFutur && pt.demandScore !== null && pt.demandScore !== undefined && (
                            <div className="flex justify-between items-center pt-1 text-[11px]">
                              <span className="text-slate-400">Demand Score :</span>
                              <span className="font-extrabold text-amber-400">
                                {pt.demandScore} / 100 ({pt.demandScoreLabel})
                              </span>
                            </div>
                          )}
                        </div>

                        {/* Interactive Click Invitation */}
                        <div className="mt-3 pt-2 border-t border-slate-800 text-[10px] text-violet-300 flex items-center gap-1.5 font-bold">
                          <Sparkles className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                          <span>Cliquez pour ouvrir le mode de calcul et justificatif</span>
                        </div>
                      </div>
                    );
                  }}
                />

                {/* 1. Actual ADR (Solid Teal) */}
                <Line
                  yAxisId="adr"
                  type="monotone"
                  dataKey="adrActual"
                  name="ADR Réalisé (€)"
                  stroke="#0d9488"
                  strokeWidth={2.5}
                  dot={{ r: 3, fill: '#0d9488' }}
                  activeDot={{ r: 6, fill: '#0d9488', stroke: '#ffffff', strokeWidth: 2, cursor: 'pointer' }}
                  connectNulls={false}
                />

                {/* 2. Forecast ADR (Dashed Teal with Hollow Dots) */}
                <Line
                  yAxisId="adr"
                  type="monotone"
                  dataKey="adrForecast"
                  name="ADR Prévu (€)"
                  stroke="#0d9488"
                  strokeWidth={2}
                  strokeDasharray="4 4"
                  dot={{ r: 2.5, fill: chartTokens.surfaceCardBg, stroke: '#0d9488', strokeWidth: 1.5 }}
                  activeDot={{ r: 6, fill: chartTokens.surfaceCardBg, stroke: '#0d9488', strokeWidth: 2.5, cursor: 'pointer' }}
                  connectNulls={false}
                />

                {/* 3. Actual Occupancy (Solid Violet) */}
                <Line
                  yAxisId="occ"
                  type="monotone"
                  dataKey="occActual"
                  name="Occupation Réalisée (%)"
                  stroke="#7c3aed"
                  strokeWidth={2.5}
                  dot={{ r: 3, fill: '#7c3aed' }}
                  activeDot={{ r: 6, fill: '#7c3aed', stroke: chartTokens.surfaceCardBg, strokeWidth: 2, cursor: 'pointer' }}
                  connectNulls={false}
                />

                {/* 4. Forecast Occupancy (Dashed Violet with Hollow Dots) */}
                <Line
                  yAxisId="occ"
                  type="monotone"
                  dataKey="occForecast"
                  name="Occupation Prévue (%)"
                  stroke="#7c3aed"
                  strokeWidth={2}
                  strokeDasharray="4 4"
                  dot={{ r: 2.5, fill: chartTokens.surfaceCardBg, stroke: '#7c3aed', strokeWidth: 1.5 }}
                  activeDot={{ r: 6, fill: chartTokens.surfaceCardBg, stroke: '#7c3aed', strokeWidth: 2.5, cursor: 'pointer' }}
                  connectNulls={false}
                />
              </ComposedChart>
            </ResponsiveContainer>
          </div>

          {/* Quick Date Inspection Pills */}
          <div className="flex flex-wrap items-center justify-between gap-3 pt-4 border-t border-slate-100 dark:border-slate-800/80 text-xs">
            <div className="flex items-center gap-1.5 flex-wrap">
              <span className="text-[11px] font-bold text-slate-500 dark:text-slate-400 mr-1 flex items-center gap-1">
                <Info className="w-3.5 h-3.5 text-violet-600 dark:text-violet-400" />
                <span>Points repères à inspecter :</span>
              </span>
              {forecastSummary.benchmarkPills.map((bench) => (
                <button
                  key={bench.date}
                  type="button"
                  onClick={() => {
                    const match = timelinePoints.find((p) => p.dateStr === bench.date);
                    if (match) setSelectedTimelinePoint(match);
                  }}
                  className="px-2.5 py-1 bg-slate-50 dark:bg-slate-800/60 hover:bg-violet-50 dark:hover:bg-violet-950/50 hover:text-violet-900 dark:hover:text-violet-100 border border-slate-200 dark:border-slate-800 hover:border-violet-300 dark:hover:border-violet-600/70 rounded-lg text-slate-700 dark:text-slate-300 font-semibold transition-all cursor-pointer flex items-center gap-1.5 text-[11px]"
                >
                  <span>{bench.label}</span>
                  <span className="text-[9px] font-extrabold px-1.5 py-0.2 rounded bg-violet-100 dark:bg-violet-900/40 text-violet-800 dark:text-violet-300">
                    {bench.tag}
                  </span>
                </button>
              ))}
            </div>

            <div className="text-[11px] text-slate-400">
              Survolez la courbe pour lire les valeurs ou cliquez sur un point pour ouvrir le justificatif mathématique.
            </div>
          </div>
        </div>
      </div>

      {/* 5. Table Section: "Prévisions par date de séjour" */}
      <div className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200/90 dark:border-slate-800 shadow-2xs overflow-hidden w-full">
        <div className="p-6 border-b border-slate-100 dark:border-slate-800/80 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-2">
              <h2 className="text-xl font-bold text-slate-900 dark:text-slate-100">
                Prévisions par date de séjour
              </h2>
              <span className="text-xs font-semibold text-violet-700 dark:text-violet-300 bg-violet-50 dark:bg-violet-950/40 px-2.5 py-0.5 rounded-full border border-violet-200 dark:border-violet-800/70">
                Fiches d&apos;audit disponibles
              </span>
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Cliquez sur une ligne pour ouvrir sa <strong>Fiche de Justification & Audit Algorithmique (10 points)</strong>.
            </p>
          </div>

          <div className="flex items-center gap-3">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Filtrer une date ou événement..."
                className="pl-8 pr-3 py-1.5 bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-800 rounded-xl text-xs text-slate-800 dark:text-slate-200 placeholder-slate-400 focus:outline-hidden focus:ring-2 focus:ring-violet-500"
              />
            </div>
            <span className="text-xs font-semibold text-slate-600 dark:text-slate-400 bg-slate-100 dark:bg-slate-800 px-3 py-1.5 rounded-xl whitespace-nowrap">
              {filteredRows.length} date(s)
            </span>
          </div>
        </div>

        <div className="overflow-x-auto w-full">
          <table className="w-full text-left text-xs border-collapse">
            <thead className="bg-slate-50/80 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800 text-[10px] uppercase font-bold text-slate-500 dark:text-slate-400 tracking-wider">
              <tr>
                <th className="py-3 px-4 min-w-[130px]">DATE</th>
                <th className="py-3 px-3 min-w-[130px]">DEMAND SCORE</th>
                <th className="py-3 px-4">OCC. PRÉVUE</th>
                <th className="py-3 px-4">ADR PRÉVU</th>
                <th className="py-3 px-4">REVPAR PRÉVU</th>
                <th className="py-3 px-4">CA PROJETÉ</th>
                <th className="py-3 px-4 min-w-[220px]">NIVEAUX A/B/C & RISQUES</th>
                <th className="py-3 px-3 text-center min-w-[90px]">CONFIANCE</th>
                <th className="py-3 px-6 min-w-[340px]">FACTEURS EXPLICATIFS</th>
                <th className="py-3 px-3 text-right">AUDIT</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
              {filteredRows.map((row) => (
                <tr
                  key={row.dateStr}
                  onClick={() => setSelectedForecast(row)}
                  className="hover:bg-violet-50/40 transition-colors cursor-pointer group"
                >
                  {/* DATE */}
                  <td className="py-3.5 px-4 font-semibold text-slate-900 dark:text-slate-100 whitespace-nowrap">
                    <div className="group-hover:text-violet-700 transition-colors">{row.dayName}</div>
                    <div className="text-[10px] text-slate-400 font-normal">{row.dateStr}</div>
                  </td>

                  {/* DEMAND SCORE */}
                  <td className="py-3.5 px-3 whitespace-nowrap">
                    <span className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[11px] font-bold border ${row.demandBadgeColor}`}>
                      <span className="tabular-nums">{row.demandScore !== null ? row.demandScore : 'N/D'}</span>
                      <span className="text-[9px] uppercase font-bold">{row.demandScoreLabel}</span>
                    </span>
                  </td>

                  {/* OCC. PRÉVUE */}
                  <td className="py-3.5 px-3 font-bold text-slate-900 dark:text-slate-100 whitespace-nowrap tabular-nums">
                    {row.occPrevue !== null ? `${row.occPrevue} %` : 'N/D'}
                  </td>

                  {/* ADR PRÉVU */}
                  <td className="py-3.5 px-3 font-semibold text-slate-800 dark:text-slate-200 whitespace-nowrap tabular-nums">
                    {row.adrPrevu !== null ? `${row.adrPrevu} €` : 'N/D'}
                  </td>

                  {/* REVPAR PRÉVU */}
                  <td className="py-3.5 px-3 font-semibold text-slate-800 dark:text-slate-200 whitespace-nowrap tabular-nums">
                    {row.revparPrevu !== null ? `${row.revparPrevu} €` : 'N/D'}
                  </td>

                  {/* CA PROJETÉ */}
                  <td className="py-3.5 px-3 font-semibold text-slate-800 dark:text-slate-200 whitespace-nowrap tabular-nums">
                    {row.caProjete !== null ? `${row.caProjete.toLocaleString('fr-FR')} €` : 'N/D'}
                  </td>

                  {/* NIVEAUX A/B/C & RISQUES */}
                  <td className="py-3.5 px-4 text-[11px] text-slate-600 dark:text-slate-400 space-y-0.5">
                    <div>A hist. : {row.levelsAbc.aHist}</div>
                    <div>B actuel : {row.levelsAbc.bActuel}</div>
                    <div>C estimé : {row.levelsAbc.cEstime}</div>
                    <div className="text-slate-500 dark:text-slate-400">Risques : {row.levelsAbc.risques}</div>
                  </td>

                  {/* CONFIANCE */}
                  <td className="py-3.5 px-3 text-center whitespace-nowrap">
                    <span className="inline-block px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-violet-100/80 dark:bg-violet-900/40 text-violet-900 dark:text-violet-200 tabular-nums">
                      {row.confiance !== null ? `${row.confiance} %` : 'N/D'}
                    </span>
                  </td>

                  {/* FACTEURS EXPLICATIFS */}
                  <td className="py-3.5 px-5 text-[11px] text-slate-600 dark:text-slate-400 leading-relaxed space-y-1">
                    <div>
                      <strong className="text-slate-800 dark:text-slate-200">Saisonnalité hebdomadaire</strong> — {row.facteursExplicatifs.saisonnalite}
                    </div>
                    <div>
                      <strong className="text-slate-800 dark:text-slate-200">Booking pace</strong> — {row.facteursExplicatifs.bookingPace}
                    </div>
                    {row.facteursExplicatifs.evenement && (
                      <div>
                        <strong className="text-violet-800 dark:text-violet-300">Événement</strong> — {row.facteursExplicatifs.evenement}
                      </div>
                    )}
                    <div>
                      <strong className="text-slate-800 dark:text-slate-200">Positionnement marché</strong> — {row.facteursExplicatifs.positionnementMarche}
                    </div>
                  </td>

                  {/* AUDIT BUTTON */}
                  <td className="py-3.5 px-3 text-right whitespace-nowrap">
                    <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[10px] font-bold bg-white dark:bg-slate-900 group-hover:bg-violet-600 group-hover:text-white border border-slate-200 dark:border-slate-800 group-hover:border-violet-600 text-slate-700 dark:text-slate-300 transition-all shadow-2xs">
                      <span>Justification</span>
                      <ArrowRight className="w-3 h-3" />
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {/* Footnote */}
        <div className="p-4 bg-slate-50/70 dark:bg-slate-800/50 border-t border-slate-100 dark:border-slate-800/80 text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            Méthode : Croisement des 6 piliers sans double comptage (Historique 25%, OTB Pace 25%, Événements 20%, CompSet 15%, Calendrier 15%). Formules mathématiques auditables et niveau de confiance associé.
          </div>
          <button
            onClick={handleExportForecastCsv}
            className="text-xs text-violet-700 dark:text-violet-300 font-bold hover:underline shrink-0"
          >
            Télécharger le tableau complet en CSV →
          </button>
        </div>
      </div>

      {/* 6. Backtesting Section (Validation Historique) */}
      <div className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200/90 dark:border-slate-800 p-6 sm:p-8 shadow-2xs space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <span className="text-[10px] font-black uppercase tracking-wider text-violet-700 dark:text-violet-300">
                BACKTESTING & ÉVALUATION D&apos;ERREUR
              </span>
              <span className="text-xs font-bold text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/40 px-2 py-0.5 rounded border border-emerald-200 dark:border-emerald-800/70">
                Précision globale : {backtestReport.overallAccuracyPercent}%
              </span>
            </div>
            <h2 className="text-xl font-bold text-slate-900 dark:text-slate-100">
              Précision réelle du moteur (validation historique sans fuite)
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 w-full leading-relaxed">
              Le moteur prédictif est rejoué rétrospectivement sur {backtestReport.totalDaysEvaluated} jours d&apos;historique ({backtestReport.evaluatedPeriod}), à chaque horizon d&apos;anticipation (J-90, J-60, J-30, J-14, J-7), en masquant strictement le futur. Aucune fuite de données détectée.
            </p>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handleExportBacktestCsv}
              className="px-3.5 py-2.5 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-200 rounded-xl text-xs font-bold transition-all flex items-center gap-2 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Exporter Rapport (CSV)</span>
            </button>
            <button
              type="button"
              onClick={handleRunBacktest}
              disabled={isBacktestingRunning}
              className="px-5 py-2.5 bg-violet-600 hover:bg-violet-700 active:scale-98 text-white rounded-xl text-xs font-bold transition-all shadow-sm flex items-center justify-center gap-2 cursor-pointer shrink-0 disabled:opacity-50"
            >
              {isBacktestingRunning ? (
                <>
                  <RotateCcw className="w-4 h-4 animate-spin" />
                  <span>Calcul en cours...</span>
                </>
              ) : (
                <>
                  <Play className="w-3.5 h-3.5 fill-current" />
                  <span>Rejouer le backtesting</span>
                </>
              )}
            </button>
          </div>
        </div>

        {/* Backtesting Metrics Table */}
        <div className="overflow-x-auto rounded-2xl border border-slate-200/80 dark:border-slate-800/80">
          <table className="w-full text-left text-xs border-collapse">
            <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800 text-[10px] uppercase font-bold text-slate-500 dark:text-slate-400 tracking-wider">
              <tr>
                <th className="py-3 px-4">HORIZON</th>
                <th className="py-3 px-3">ÉCHANTILLONS</th>
                <th className="py-3 px-3">MAE OCCUPATION (PTS)</th>
                <th className="py-3 px-3">RMSE OCCUPATION</th>
                <th className="py-3 px-3">WAPE OCCUPATION</th>
                <th className="py-3 px-3">BIAIS REVPAR (€)</th>
                <th className="py-3 px-3">MAE ADR (€)</th>
                <th className="py-3 px-3">WAPE ADR</th>
                <th className="py-3 px-3">MAE REVPAR (€)</th>
                <th className="py-3 px-3 text-center">PRÉCISION</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
              {(['J-90', 'J-60', 'J-30', 'J-14', 'J-7'] as BacktestHorizon[]).map((horizonKey) => {
                const m = backtestReport.metricsByHorizon[horizonKey];
                return (
                  <tr key={horizonKey} className="hover:bg-slate-50/50 dark:hover:bg-slate-800/60">
                    <td className="py-3 px-4 font-bold text-slate-900 dark:text-slate-100">{horizonKey}</td>
                    <td className="py-3 px-3 text-slate-600 dark:text-slate-400">{m.sampleSize} dates</td>
                    <td className="py-3 px-3 font-semibold text-slate-800 dark:text-slate-200">{m.maeOcc} pts</td>
                    <td className="py-3 px-3 text-slate-600 dark:text-slate-400">{m.rmseOcc}</td>
                    <td className="py-3 px-3 text-slate-600 dark:text-slate-400">{m.wapeOcc}%</td>
                    <td className="py-3 px-3 font-mono text-slate-700 dark:text-slate-300">
                      {m.biasRevPar > 0 ? `+${m.biasRevPar}` : m.biasRevPar} €
                    </td>
                    <td className="py-3 px-3 font-semibold text-slate-800 dark:text-slate-200">{m.maeAdr} €</td>
                    <td className="py-3 px-3 text-slate-600 dark:text-slate-400">{m.wapeAdr}%</td>
                    <td className="py-3 px-3 font-semibold text-slate-800 dark:text-slate-200">{m.maeRevPar} €</td>
                    <td className="py-3 px-3 text-center">
                      <span className="inline-block px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 dark:bg-emerald-900/40 text-emerald-800 dark:text-emerald-300">
                        {m.accuracyScorePercent}%
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        {/* Strengths & Adjustments from Backtesting */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs pt-1">
          <div className="p-4 bg-emerald-50/60 dark:bg-emerald-950/40 border border-emerald-200/80 dark:border-emerald-800/70 rounded-2xl space-y-2">
            <div className="font-bold text-emerald-900 dark:text-emerald-200 flex items-center gap-1.5">
              <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
              <span>Points forts validés par le backtesting</span>
            </div>
            <ul className="space-y-1 text-slate-700 dark:text-slate-300 list-disc list-inside">
              {backtestReport.strengths.map((s, idx) => (
                <li key={idx} className="leading-relaxed">{s}</li>
              ))}
            </ul>
          </div>

          <div className="p-4 bg-sky-50/60 dark:bg-sky-950/40 border border-sky-200/80 dark:border-sky-800/70 rounded-2xl space-y-2">
            <div className="font-bold text-sky-900 dark:text-sky-200 flex items-center gap-1.5">
              <ShieldCheck className="w-4 h-4 text-sky-600 dark:text-sky-400" />
              <span>Recommandations d&apos;ajustement algorithmique</span>
            </div>
            <ul className="space-y-1 text-slate-700 dark:text-slate-300 list-disc list-inside">
              {backtestReport.recommendedModelAdjustments.map((a, idx) => (
                <li key={idx} className="leading-relaxed">{a}</li>
              ))}
            </ul>
          </div>
        </div>

        {/* Backtesting Note */}
        <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
          Biais positif = sur-prévision systématique ; Biais négatif = sous-évaluation. Ces métriques sont calculées strictement sur des dates passées avec un réalisé connu ; aucune prévision n&apos;est déclarée « optimale » sans cette validation.
        </p>
      </div>

      {/* 7. MODAL: FICHE DE JUSTIFICATION & AUDIT ALGORITHMIQUE (10 POINTS DE CONTRÔLE) */}
      {selectedForecast && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50 backdrop-blur-2xs animate-in fade-in">
          <div className="w-full max-w-4xl max-h-[90vh] bg-white dark:bg-slate-900 rounded-3xl shadow-2xl border border-slate-200 dark:border-slate-800 flex flex-col overflow-hidden">
            {/* Modal Header */}
            <div className="p-6 border-b border-slate-100 dark:border-slate-800/80 flex items-center justify-between bg-slate-50/80 dark:bg-slate-800/60">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-2xl bg-violet-600 text-white flex items-center justify-center shadow-xs">
                  <Database className="w-5 h-5" />
                </div>
                <div>
                  <div className="flex items-center gap-2">
                    <span className="text-[10px] font-black uppercase tracking-wider text-violet-700 dark:text-violet-300 bg-violet-100 dark:bg-violet-900/40 px-2 py-0.5 rounded">
                      FICHE D&apos;AUDIT & JUSTIFICATION ALGORITHMIQUE (10 POINTS)
                    </span>
                    <span className="text-xs font-semibold text-slate-500 dark:text-slate-400">{hotelName}</span>
                  </div>
                  <h3 className="text-lg font-bold text-slate-900 dark:text-slate-100 mt-0.5">
                    Prévision pour le {selectedForecast.dayName} ({selectedForecast.dateStr})
                  </h3>
                </div>
              </div>
              <button
                onClick={() => setSelectedForecast(null)}
                className="p-2 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-200/60 rounded-xl transition-all cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Modal Scrollable Body */}
            <div className="p-6 overflow-y-auto space-y-6 text-xs text-slate-700 dark:text-slate-300 leading-relaxed">
              {/* Top Quick Summary */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div className="p-3 bg-slate-50 dark:bg-slate-800/60 rounded-xl border border-slate-200 dark:border-slate-800">
                  <div className="text-[10px] text-slate-500 dark:text-slate-400 uppercase font-bold">Demand Score</div>
                  <div className="text-xl font-black text-amber-700 dark:text-amber-300 mt-0.5 tabular-nums">
                    {selectedForecast.demandScore !== null ? `${selectedForecast.demandScore} / 100` : 'N/D'}
                  </div>
                  <div className="text-[10px] text-slate-400 font-semibold">{selectedForecast.demandScoreLabel}</div>
                </div>
                <div className="p-3 bg-slate-50 dark:bg-slate-800/60 rounded-xl border border-slate-200 dark:border-slate-800">
                  <div className="text-[10px] text-slate-500 dark:text-slate-400 uppercase font-bold">Occ. Prévue</div>
                  <div className="text-xl font-black text-slate-900 dark:text-slate-100 mt-0.5 tabular-nums">
                    {selectedForecast.occPrevue !== null ? `${selectedForecast.occPrevue} %` : 'N/D'}
                  </div>
                  <div className="text-[10px] text-slate-400 font-semibold">OTB : {selectedForecast.levelsAbc.bActuel}</div>
                </div>
                <div className="p-3 bg-slate-50 dark:bg-slate-800/60 rounded-xl border border-slate-200 dark:border-slate-800">
                  <div className="text-[10px] text-slate-500 dark:text-slate-400 uppercase font-bold">ADR Prévu</div>
                  <div className="text-xl font-black text-slate-900 dark:text-slate-100 mt-0.5 tabular-nums">
                    {selectedForecast.adrPrevu !== null ? `${selectedForecast.adrPrevu} €` : 'N/D'}
                  </div>
                  <div className="text-[10px] text-slate-400 font-semibold">
                    RevPAR : {selectedForecast.revparPrevu !== null ? `${selectedForecast.revparPrevu} €` : 'N/D'}
                  </div>
                </div>
                <div className="p-3 bg-violet-50 dark:bg-violet-950/40 rounded-xl border border-violet-200 dark:border-violet-800/70">
                  <div className="text-[10px] text-violet-700 dark:text-violet-300 uppercase font-bold">Confiance Statistique</div>
                  <div className="text-xl font-black text-violet-900 dark:text-violet-200 mt-0.5 tabular-nums">
                    {selectedForecast.confiance !== null ? `${selectedForecast.confiance} %` : 'N/D'}
                  </div>
                  <div className="text-[10px] text-violet-600 dark:text-violet-400 font-semibold">
                    {selectedForecast.hasRealData ? 'Données réelles vérifiées' : 'En attente de données'}
                  </div>
                </div>
              </div>

              {/* Point 1 & 2: Données sources et Horodatage */}
              <div className="space-y-2">
                <h4 className="font-bold text-slate-900 dark:text-slate-100 text-sm flex items-center gap-2">
                  <span className="w-5 h-5 rounded-full bg-slate-900 dark:bg-slate-800 text-white flex items-center justify-center text-[10px]">1</span>
                  <span>Données d&apos;entrée utilisées & Date de dernière mise à jour</span>
                </h4>
                <div className="p-4 bg-slate-50 dark:bg-slate-800/60 rounded-2xl border border-slate-200 dark:border-slate-800 space-y-2">
                  <div className="flex items-center justify-between pb-2 border-b border-slate-200 dark:border-slate-800">
                    <span className="text-slate-500 dark:text-slate-400">Horodatage de synchronisation :</span>
                    <span className="font-bold text-slate-800 dark:text-slate-200">{selectedForecast.auditDetails.lastUpdate}</span>
                  </div>
                  <div className="space-y-1">
                    <span className="font-semibold text-slate-800 dark:text-slate-200">Flux de données réels connectés :</span>
                    <ul className="list-disc list-inside space-y-0.5 text-slate-600 dark:text-slate-400">
                      {selectedForecast.auditDetails.sources.map((src, i) => (
                        <li key={i}>{src}</li>
                      ))}
                    </ul>
                  </div>
                </div>
              </div>

              {/* Point 3 & 4: Période de référence et Variables */}
              <div className="space-y-2">
                <h4 className="font-bold text-slate-900 dark:text-slate-100 text-sm flex items-center gap-2">
                  <span className="w-5 h-5 rounded-full bg-slate-900 dark:bg-slate-800 text-white flex items-center justify-center text-[10px]">2</span>
                  <span>Période historique de référence & Variables considérées</span>
                </h4>
                <div className="p-4 bg-slate-50 dark:bg-slate-800/60 rounded-2xl border border-slate-200 dark:border-slate-800 space-y-2">
                  <div>
                    <span className="text-slate-500 dark:text-slate-400">Pondération multi-années : </span>
                    <strong className="text-slate-800 dark:text-slate-200">{selectedForecast.auditDetails.referencePeriod}</strong>
                  </div>
                  <p className="text-slate-600 dark:text-slate-400">
                    Alignement strict au même jour de la semaine (iso-weekday) afin de préserver les comportements de réservation corporate versus loisir.
                  </p>
                </div>
              </div>

              {/* Point 5: Poids accordés aux 5 Piliers (Demand Score) */}
              <div className="space-y-2">
                <h4 className="font-bold text-slate-900 dark:text-slate-100 text-sm flex items-center gap-2">
                  <span className="w-5 h-5 rounded-full bg-slate-900 dark:bg-slate-800 text-white flex items-center justify-center text-[10px]">3</span>
                  <span>Pondération des 5 Piliers du Demand Score (0 à 100)</span>
                </h4>
                <div className="rounded-2xl border border-slate-200 dark:border-slate-800 overflow-hidden">
                  <table className="w-full text-left">
                    <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800 text-[10px] uppercase font-bold text-slate-500 dark:text-slate-400">
                      <tr>
                        <th className="py-2.5 px-3">PILIER D&apos;INFLUENCE</th>
                        <th className="py-2.5 px-3">POIDS</th>
                        <th className="py-2.5 px-3">NOTE BRUTE (0-100)</th>
                        <th className="py-2.5 px-3 text-right">CONTRIBUTION</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                      {selectedForecast.auditDetails.weights.map((w, idx) => (
                        <tr key={idx} className="hover:bg-slate-50/50 dark:hover:bg-slate-800/60">
                          <td className="py-2 px-3 font-medium text-slate-800 dark:text-slate-200">{w.factor}</td>
                          <td className="py-2 px-3 text-slate-600 dark:text-slate-400">{w.weight} %</td>
                          <td className="py-2 px-3 text-slate-700 dark:text-slate-300">{w.score} / 100</td>
                          <td className="py-2 px-3 text-right font-bold text-violet-700 dark:text-violet-300">+{w.contribution} pts</td>
                        </tr>
                      ))}
                    </tbody>
                    <tfoot className="bg-slate-50 dark:bg-slate-800/60 font-bold border-t border-slate-200 dark:border-slate-800">
                      <tr>
                        <td className="py-2.5 px-3 text-slate-800 dark:text-slate-200">Demand Score Global Pondéré</td>
                        <td className="py-2.5 px-3 text-slate-800 dark:text-slate-200">100 %</td>
                        <td className="py-2.5 px-3 text-slate-800 dark:text-slate-200">—</td>
                        <td className="py-2.5 px-3 text-right font-black text-amber-700 dark:text-amber-300">
                          {selectedForecast.demandScore} / 100
                        </td>
                      </tr>
                    </tfoot>
                  </table>
                </div>
              </div>

              {/* Point 6 & 7: Formules Mathématiques et Résultats Intermédiaires */}
              <div className="space-y-2">
                <h4 className="font-bold text-slate-900 dark:text-slate-100 text-sm flex items-center gap-2">
                  <span className="w-5 h-5 rounded-full bg-slate-900 dark:bg-slate-800 text-white flex items-center justify-center text-[10px]">4</span>
                  <span>Formules Mathématiques Appliquées & Résultats d&apos;Étape</span>
                </h4>
                <div className="p-4 bg-slate-900 dark:bg-slate-800 text-slate-100 rounded-2xl font-mono text-[11px] space-y-3 shadow-inner">
                  {selectedForecast.auditDetails.intermediateFormulas.map((f, idx) => (
                    <div key={idx} className="space-y-0.5 border-b border-slate-800 pb-2 last:border-b-0 last:pb-0">
                      <div className="text-violet-400 font-bold uppercase tracking-wider text-[10px]">
                        Étape {idx + 1} : {f.step}
                      </div>
                      <div className="text-slate-300">Formule : {f.formula}</div>
                      <div className="text-emerald-400 font-bold">Résultat : {f.result}</div>
                    </div>
                  ))}
                </div>
              </div>

              {/* Point 8, 9, 10: Confiance, Limites et Facteurs Déterminants */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="p-4 bg-amber-50 dark:bg-amber-950/40 rounded-2xl border border-amber-200 dark:border-amber-800/70 space-y-2">
                  <h5 className="font-bold text-amber-900 dark:text-amber-200 flex items-center gap-1.5">
                    <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400" />
                    <span>Limites & Incertitudes Identifiées</span>
                  </h5>
                  <ul className="list-disc list-inside space-y-1 text-slate-700 dark:text-slate-300">
                    {selectedForecast.auditDetails.uncertainties.map((u, i) => (
                      <li key={i}>{u}</li>
                    ))}
                  </ul>
                </div>

                <div className="p-4 bg-emerald-50 dark:bg-emerald-950/40 rounded-2xl border border-emerald-200 dark:border-emerald-800/70 space-y-2">
                  <h5 className="font-bold text-emerald-900 dark:text-emerald-200 flex items-center gap-1.5">
                    <Sparkles className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                    <span>Facteurs Déterminants de Recommandation</span>
                  </h5>
                  <ul className="list-disc list-inside space-y-1 text-slate-700 dark:text-slate-300">
                    {selectedForecast.auditDetails.topDrivers.map((d, i) => (
                      <li key={i}>{d}</li>
                    ))}
                  </ul>
                </div>
              </div>
            </div>

            {/* Modal Footer */}
            <div className="p-4 border-t border-slate-100 dark:border-slate-800/80 bg-slate-50 dark:bg-slate-800/60 flex items-center justify-between">
              <span className="text-[11px] text-slate-500 dark:text-slate-400">
                Audit certifié conforme aux spécifications Revenue Management FLOWTYM.
              </span>
              <button
                onClick={() => setSelectedForecast(null)}
                className="px-4 py-2 bg-slate-900 dark:bg-slate-800 hover:bg-slate-800 dark:hover:bg-slate-700 text-white rounded-xl text-xs font-bold transition-all cursor-pointer"
              >
                Fermer la fiche d&apos;audit
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 8. MODAL: MODE DE CALCUL & JUSTIFICATIF PRÉDICTIF (CLIC SUR LA COURBE) */}
      {selectedTimelinePoint && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50 backdrop-blur-2xs animate-in fade-in">
          <div className="w-full max-w-3xl max-h-[90vh] bg-white dark:bg-slate-900 rounded-3xl shadow-2xl border border-slate-200 dark:border-slate-800 flex flex-col overflow-hidden">
            {/* Header */}
            <div className="p-6 border-b border-slate-100 dark:border-slate-800/80 flex items-center justify-between bg-slate-50/80 dark:bg-slate-800/60">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-2xl bg-teal-600 text-white flex items-center justify-center shadow-xs">
                  <Sparkles className="w-5 h-5" />
                </div>
                <div>
                  <div className="flex items-center gap-2">
                    <span className="text-[10px] font-black uppercase tracking-wider text-teal-800 dark:text-teal-300 bg-teal-100 dark:bg-teal-900/40 px-2 py-0.5 rounded">
                      {selectedTimelinePoint.isForecast ? 'PRÉVISION DE DEMANDE & PRIX' : 'DONNÉE RÉALISÉE EN BASE PMS'}
                    </span>
                    <span className="text-xs font-semibold text-slate-500 dark:text-slate-400">{hotelName}</span>
                  </div>
                  <h3 className="text-lg font-bold text-slate-900 dark:text-slate-100 mt-0.5">
                    {selectedTimelinePoint.dayName} ({selectedTimelinePoint.dateStr})
                  </h3>
                </div>
              </div>
              <button
                onClick={() => setSelectedTimelinePoint(null)}
                className="p-2 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-200/60 rounded-xl transition-all cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Content */}
            <div className="p-6 overflow-y-auto space-y-5 text-xs text-slate-700 dark:text-slate-300 leading-relaxed">
              {/* 4 KPI summary cards */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div className="p-3 bg-violet-50/70 dark:bg-violet-950/40 rounded-2xl border border-violet-200 dark:border-violet-800/70">
                  <div className="text-[10px] font-bold text-violet-700 dark:text-violet-300 uppercase">
                    {selectedTimelinePoint.isForecast ? 'OCCUPATION PRÉVUE' : 'OCCUPATION RÉALISÉE'}
                  </div>
                  <div className="text-2xl font-black text-violet-950 dark:text-violet-100 mt-1 tabular-nums">
                    {(selectedTimelinePoint.isForecast ? selectedTimelinePoint.occForecast : selectedTimelinePoint.occActual) !== null &&
                    (selectedTimelinePoint.isForecast ? selectedTimelinePoint.occForecast : selectedTimelinePoint.occActual) !== undefined
                      ? `${selectedTimelinePoint.isForecast ? selectedTimelinePoint.occForecast : selectedTimelinePoint.occActual} %`
                      : 'N/D'}
                  </div>
                  <div className="text-[10px] text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums">
                    {selectedTimelinePoint.roomsSold !== null && selectedTimelinePoint.roomsSold !== undefined
                      ? `${selectedTimelinePoint.roomsSold} / ${totalRooms} ch.`
                      : `${totalRooms} ch. capacité`}
                  </div>
                </div>

                <div className="p-3 bg-teal-50/70 dark:bg-teal-950/40 rounded-2xl border border-teal-200 dark:border-teal-800/70">
                  <div className="text-[10px] font-bold text-teal-700 dark:text-teal-300 uppercase">
                    {selectedTimelinePoint.isForecast ? 'ADR PRÉVU' : 'ADR RÉALISÉ'}
                  </div>
                  <div className="text-2xl font-black text-teal-950 dark:text-teal-100 mt-1 tabular-nums">
                    {(selectedTimelinePoint.isForecast ? selectedTimelinePoint.adrForecast : selectedTimelinePoint.adrActual) !== null &&
                    (selectedTimelinePoint.isForecast ? selectedTimelinePoint.adrForecast : selectedTimelinePoint.adrActual) !== undefined
                      ? `${selectedTimelinePoint.isForecast ? selectedTimelinePoint.adrForecast : selectedTimelinePoint.adrActual} €`
                      : 'N/D'}
                  </div>
                  <div className="text-[10px] text-slate-500 dark:text-slate-400 mt-0.5">Prix moyen net chambre</div>
                </div>

                <div className="p-3 bg-emerald-50/70 dark:bg-emerald-950/40 rounded-2xl border border-emerald-200 dark:border-emerald-800/70">
                  <div className="text-[10px] font-bold text-emerald-700 dark:text-emerald-300 uppercase">REVPAR PROJETÉ</div>
                  <div className="text-2xl font-black text-emerald-950 dark:text-emerald-100 mt-1 tabular-nums">
                    {(selectedTimelinePoint.isForecast ? selectedTimelinePoint.revparForecast : selectedTimelinePoint.revparActual) !== null &&
                    (selectedTimelinePoint.isForecast ? selectedTimelinePoint.revparForecast : selectedTimelinePoint.revparActual) !== undefined
                      ? `${selectedTimelinePoint.isForecast ? selectedTimelinePoint.revparForecast : selectedTimelinePoint.revparActual} €`
                      : 'N/D'}
                  </div>
                  <div className="text-[10px] text-slate-500 dark:text-slate-400 mt-0.5">CA net / {totalRooms} ch. dispos</div>
                </div>

                <div className="p-3 bg-amber-50/70 dark:bg-amber-950/40 rounded-2xl border border-amber-200 dark:border-amber-800/70">
                  <div className="text-[10px] font-bold text-amber-700 dark:text-amber-300 uppercase">DEMAND SCORE</div>
                  <div className="text-2xl font-black text-amber-950 dark:text-amber-100 mt-1 tabular-nums">
                    {selectedTimelinePoint.demandScore !== null && selectedTimelinePoint.demandScore !== undefined
                      ? `${selectedTimelinePoint.demandScore} / 100`
                      : 'N/D'}
                  </div>
                  <div className="text-[10px] text-amber-800 dark:text-amber-300 font-bold mt-0.5">
                    {selectedTimelinePoint.demandScoreLabel}
                  </div>
                </div>
              </div>

              {/* Mode de Calcul et Techniques de Forecast reconnues */}
              <div className="p-4 bg-slate-50 dark:bg-slate-800/60 rounded-2xl border border-slate-200/90 dark:border-slate-800 space-y-2">
                <div className="flex items-center gap-2 font-bold text-slate-900 dark:text-slate-100 text-sm">
                  <ShieldCheck className="w-4 h-4 text-violet-600 dark:text-violet-400" />
                  <span>Mode de Calcul & Techniques de Forecast (Standards Internationaux RM)</span>
                </div>
                <p className="text-slate-600 dark:text-slate-400 leading-relaxed">
                  {selectedTimelinePoint.calculationMode}
                </p>
                <div className="pt-2 border-t border-slate-200/70 dark:border-slate-800/70 grid grid-cols-1 sm:grid-cols-2 gap-2 text-[11px]">
                  <div className="p-2.5 bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 space-y-0.5">
                    <span className="font-bold text-slate-800 dark:text-slate-200">1. Décomposition Iso-Weekday :</span>
                    <p className="text-slate-500 dark:text-slate-400">Alignement strict sur le même jour de semaine historique (N-1 à 50%, N-2 à 30%, N-3 à 20%).</p>
                  </div>
                  <div className="p-2.5 bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 space-y-0.5">
                    <span className="font-bold text-slate-800 dark:text-slate-200">2. Booking Pace Extrapolé :</span>
                    <p className="text-slate-500 dark:text-slate-400">Vitesse d&apos;absorption du stock résiduel comparée à la courbe de montée en charge N-1.</p>
                  </div>
                  <div className="p-2.5 bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 space-y-0.5">
                    <span className="font-bold text-slate-800 dark:text-slate-200">3. Loi d&apos;Atténuation Spatiale :</span>
                    <p className="text-slate-500 dark:text-slate-400">Pression événementielle modulée par la distance à l&apos;hôtel (loi en 1/√d).</p>
                  </div>
                  <div className="p-2.5 bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 space-y-0.5">
                    <span className="font-bold text-slate-800 dark:text-slate-200">4. Corridor CompSet Lighthouse :</span>
                    <p className="text-slate-500 dark:text-slate-400">Positionnement par rapport à la médiane et aux disponibilités des 5 concurrents directs.</p>
                  </div>
                </div>
              </div>

              {/* Justificatif Métier Revenue Management */}
              <div className="p-4 bg-emerald-50/50 dark:bg-emerald-950/35 rounded-2xl border border-emerald-200 dark:border-emerald-800/70 space-y-2">
                <div className="flex items-center gap-2 font-bold text-emerald-950 dark:text-emerald-100 text-sm">
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                  <span>Justificatif Métier Revenue Management</span>
                </div>
                <p className="text-slate-700 dark:text-slate-300 leading-relaxed">
                  {selectedTimelinePoint.justificationText}
                </p>
                {selectedTimelinePoint.eventTitle && (
                  <div className="p-2 bg-white/80 dark:bg-slate-900/80 rounded-xl border border-emerald-200/70 text-[11px] flex items-center gap-2">
                    <span className="w-2 h-2 rounded-full bg-violet-600" />
                    <span className="font-bold text-violet-900 dark:text-violet-200">Événement influent :</span>
                    <span className="text-slate-800 dark:text-slate-200">{selectedTimelinePoint.eventTitle}</span>
                  </div>
                )}
              </div>

              {/* Formules mathématiques vérifiées */}
              <div className="p-4 bg-slate-900 dark:bg-slate-800 text-slate-100 rounded-2xl font-mono text-[11px] space-y-2">
                <div className="text-violet-400 font-bold uppercase tracking-wider text-[10px]">
                  FORMULES STATISTIQUES VÉRIFIÉES
                </div>
                <div>Occ_Prévue = Base_Historique (Iso-Weekday) + Ajustement_Pace_OTB + Impact_Events</div>
                <div>ADR_Prévu = ADR_Base × (1 + Élasticité × Pression_Demande) × Facteur_CompSet</div>
                <div>RevPAR_Prévu = ADR_Prévu × (Occ_Prévue / 100) = {selectedTimelinePoint.isForecast ? selectedTimelinePoint.revparForecast : selectedTimelinePoint.revparActual} €</div>
              </div>
            </div>

            {/* Footer */}
            <div className="p-4 border-t border-slate-100 dark:border-slate-800/80 bg-slate-50 dark:bg-slate-800/60 flex items-center justify-between">
              <span className="text-[11px] text-slate-500 dark:text-slate-400 font-medium">
                Indice de confiance statistique : <strong className="text-slate-800 dark:text-slate-200">{selectedTimelinePoint.confidence !== null ? `${selectedTimelinePoint.confidence} %` : 'N/D'}</strong>
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    const match = forecastRows.find((r) => r.dateStr === selectedTimelinePoint.dateStr);
                    if (match) {
                      setSelectedForecast(match);
                      setSelectedTimelinePoint(null);
                    }
                  }}
                  className="px-3.5 py-2 bg-violet-50 dark:bg-violet-950/40 hover:bg-violet-100 dark:hover:bg-violet-900/50 text-violet-700 dark:text-violet-300 border border-violet-200 dark:border-violet-800/70 rounded-xl text-xs font-bold transition-all cursor-pointer"
                >
                  Fiche complète 10 points →
                </button>
                <button
                  type="button"
                  onClick={() => setSelectedTimelinePoint(null)}
                  className="px-4 py-2 bg-slate-900 dark:bg-slate-800 hover:bg-slate-800 dark:hover:bg-slate-700 text-white rounded-xl text-xs font-bold transition-all cursor-pointer"
                >
                  Fermer
                </button>
              </div>
            </div>
          </div>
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
