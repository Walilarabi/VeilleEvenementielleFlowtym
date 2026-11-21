import React, { useState, useMemo, useEffect } from 'react';
import {
  TrendingUp,
  AlertTriangle,
  Zap,
  CheckCircle2,
  XCircle,
  MapPin,
  Calendar,
  Sparkles,
  ArrowRight,
  ShieldCheck,
  Building2,
  Clock,
  Eye,
  GraduationCap,
  Radar,
  SlidersHorizontal,
  BarChart3,
  LayoutDashboard,
} from 'lucide-react';
import { EventItem, EventSuggestion, Hotel } from '../../types';
import { formatEventDateRange, getCategoryLabel, getImpactColorClasses } from '../../utils/helpers';
import { getHotelRoomTypology } from '../../data/hotelRoomTypologies';
import { getTodayIsoDate, addDaysIso, getEffectiveEndDate } from '../../utils/eventFilterUtils';
import { D3RadarChart } from './D3RadarChart';
import { RevPARImpactView } from './RevPARImpactView';
import { getCompetitiveIntelligenceInsights } from '../../services/competitiveRateRepository';
import { buildUnifiedHotelPerformance } from '../../services/rmsMetricsEngine';

interface FlowboardViewProps {
  events: EventItem[];
  suggestions: EventSuggestion[];
  hotels: Hotel[];
  selectedHotelId: string;
  onSelectEvent: (event: EventItem) => void;
  onApproveSuggestion: (id: string) => void;
  onDismissSuggestion: (id: string) => void;
  onGoToExplorer: () => void;
  onGoToCalendar: () => void;
  onGoToSchoolHolidays?: () => void;
  onGoToOpportunities?: () => void;
}

export const FlowboardView: React.FC<FlowboardViewProps> = ({
  events,
  suggestions,
  hotels,
  selectedHotelId,
  onSelectEvent,
  onApproveSuggestion,
  onDismissSuggestion,
  onGoToExplorer,
  onGoToCalendar,
  onGoToSchoolHolidays,
  onGoToOpportunities,
}) => {
  const currentHotel = hotels.find((h) => h.id === selectedHotelId) || hotels[0];
  const typology = getHotelRoomTypology(currentHotel.id);

  const todayStr = useMemo(() => getTodayIsoDate(), []);
  const [rmsVersion, setRmsVersion] = useState(0);

  useEffect(() => {
    const onRmsUpdate = (e: Event) => {
      const detail = (e as CustomEvent<{ hotelId?: string }>).detail;
      if (!detail?.hotelId || detail.hotelId === currentHotel.id) {
        setRmsVersion((v) => v + 1);
      }
    };
    window.addEventListener('flowtym:rms-data-updated', onRmsUpdate);
    return () => window.removeEventListener('flowtym:rms-data-updated', onRmsUpdate);
  }, [currentHotel.id]);

  const compInsights = useMemo(
    () => getCompetitiveIntelligenceInsights(currentHotel),
    [currentHotel, rmsVersion]
  );

  const unifiedPerf = useMemo(
    () => buildUnifiedHotelPerformance(currentHotel, events, 30),
    [currentHotel, events, rmsVersion]
  );

  // Top priorities: score >= 70 & >= todayStr (aucun événement passé par défaut)
  const priorityEvents = useMemo(
    () =>
      [...events]
        .filter((e) => getEffectiveEndDate(e) >= todayStr && e.scoreBreakdown.finalRMScore >= 70)
        .sort((a, b) => b.scoreBreakdown.finalRMScore - a.scoreBreakdown.finalRMScore)
        .slice(0, 5),
    [events, todayStr]
  );

  const upcomingEventsPool = useMemo(
    () =>
      [...events]
        .filter((e) => getEffectiveEndDate(e) >= todayStr)
        .sort((a, b) => a.startDate.localeCompare(b.startDate)),
    [events, todayStr]
  );

  const horizonPeriodLabel = useMemo(() => {
    const startDt = new Date(`${todayStr}T00:00:00`);
    const endDt = new Date(`${addDaysIso(todayStr, 60)}T00:00:00`);
    const fmt = (dt: Date) =>
      dt.toLocaleDateString('fr-FR', { month: 'long', year: 'numeric' });
    const startLabel = fmt(startDt);
    const endLabel = fmt(endDt);
    return startLabel === endLabel ? startLabel : `${startLabel} — ${endLabel}`;
  }, [todayStr]);

  const formatShortDate = (iso: string) => {
    const dt = new Date(`${iso}T00:00:00`);
    return dt.toLocaleDateString('fr-FR', { day: '2-digit', month: 'short', year: 'numeric' });
  };

  const nextHolidayWindow = useMemo(
    () =>
      upcomingEventsPool.find((e) => e.category === 'vacances_scolaires') ||
      upcomingEventsPool[0],
    [upcomingEventsPool]
  );

  const realPickupAlerts = useMemo(() => {
    const withInv = unifiedPerf.dailyRows.filter((r) => r.hasRealInventoryData);
    return [...withInv]
      .sort((a, b) => {
        const diffAbs = Math.abs(b.pickup24h) - Math.abs(a.pickup24h);
        if (diffAbs !== 0) return diffAbs;
        return a.roomsAvailable - b.roomsAvailable;
      })
      .slice(0, 2);
  }, [unifiedPerf.dailyRows]);

  const cityEventCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const ev of events) {
      if (ev.category === 'vacances_scolaires') continue;
      const city = ev.city || currentHotel.city || 'Autre';
      counts.set(city, (counts.get(city) || 0) + 1);
    }
    return Array.from(counts.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5);
  }, [events, currentHotel.city]);

  const [activeSubView, setActiveSubView] = useState<'executive' | 'revpar_impact'>('executive');

  const [selectedRadarEventId, setSelectedRadarEventId] = useState<string>(
    priorityEvents[0]?.id || upcomingEventsPool[0]?.id || ''
  );

  const selectedRadarEvent =
    events.find((e) => e.id === selectedRadarEventId && getEffectiveEndDate(e) >= todayStr) ||
    priorityEvents[0] ||
    upcomingEventsPool[0] ||
    events[0];

  // Pending suggestions
  const pendingSuggestions = suggestions.filter((s) => s.status === 'pending');

  return (
    <div className="space-y-6">
      {/* Flowboard Sub-View Switcher Bar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl px-4 py-3">
        <div className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300 min-w-0">
          <Building2 className="w-4 h-4 text-violet-600 dark:text-violet-400 shrink-0" />
          <span className="font-bold text-slate-900 dark:text-slate-100 truncate">
            {currentHotel.name}
          </span>
          <span className="text-slate-300 dark:text-slate-600">·</span>
          <span className="truncate">{currentHotel.city}</span>
          <span className="text-slate-300 dark:text-slate-600 hidden sm:inline">·</span>
          <span className="hidden sm:inline tabular-nums">
            {currentHotel.roomCount} ch. · {priorityEvents.length} événements majeurs (&ge; 70)
          </span>
        </div>

        <div
          role="tablist"
          aria-label="Vues du dashboard Flowboard"
          className="inline-flex items-center bg-slate-100 dark:bg-slate-800 p-1 rounded-xl border border-slate-200 dark:border-slate-700 self-start sm:self-auto shrink-0"
        >
          <button
            role="tab"
            aria-selected={activeSubView === 'executive'}
            onClick={() => setActiveSubView('executive')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              activeSubView === 'executive'
                ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-2xs'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
            }`}
          >
            <LayoutDashboard className="w-3.5 h-3.5" />
            <span>Vue Exécutive</span>
          </button>
          <button
            role="tab"
            aria-selected={activeSubView === 'revpar_impact'}
            onClick={() => setActiveSubView('revpar_impact')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              activeSubView === 'revpar_impact'
                ? 'bg-violet-600 text-white shadow-2xs'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
            }`}
          >
            <BarChart3 className="w-3.5 h-3.5" />
            <span>RevPAR Impact</span>
          </button>
        </div>
      </div>

      {activeSubView === 'revpar_impact' ? (
        <RevPARImpactView
          events={events}
          hotel={currentHotel}
          onSelectEvent={onSelectEvent}
        />
      ) : (
        <>
          {/* Executive Welcome & Yield Advisory Banner */}
          <div className="bg-gradient-to-r from-violet-900 to-indigo-900 rounded-2xl p-6 text-white shadow-sm flex flex-col lg:flex-row lg:items-center justify-between gap-6">
            <div className="space-y-2">
              <div className="inline-flex items-center gap-2 bg-white/10 px-3 py-1 rounded-full text-xs font-semibold text-violet-200">
                <Sparkles className="w-3.5 h-3.5 text-amber-300" />
                <span className="capitalize">Synthèse Revenue Management · {horizonPeriodLabel}</span>
              </div>
              <h2 className="text-xl sm:text-2xl font-bold tracking-tight">
                Forte compression identifiée sur le marché ({currentHotel.city})
              </h2>
              <p className="text-xs sm:text-sm text-violet-200/90 max-w-2xl leading-relaxed">
                {priorityEvents.length >= 2 ? (
                  <>
                    Les échéances à fort impact <strong>{priorityEvents[0].title}</strong> ({formatShortDate(priorityEvents[0].startDate)}) et{' '}
                    <strong>{priorityEvents[1].title}</strong> ({formatShortDate(priorityEvents[1].startDate)}) requièrent un verrouillage rapide des tarifs de groupe et l&apos;application d&apos;un minimum stay adapté.
                  </>
                ) : (
                  <>
                    Suivi des pics de compression à partir d&apos;aujourd&apos;hui ({formatShortDate(todayStr)}) pour optimiser les tarifs BAR et les restrictions de durée de séjour.
                  </>
                )}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-3 shrink-0">
              <button
                onClick={() => setActiveSubView('revpar_impact')}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-bold bg-white dark:bg-slate-900 text-violet-950 dark:text-violet-100 hover:bg-violet-50 dark:hover:bg-violet-950/50 rounded-xl transition-all shadow-xs whitespace-nowrap shrink-0 cursor-pointer"
              >
                <BarChart3 className="w-3.5 h-3.5 text-violet-600 dark:text-violet-400" />
                <span>Analyse RevPAR Impact</span>
              </button>
              <button
                onClick={onGoToCalendar}
                className="px-4 py-2 text-xs font-bold bg-white/10 hover:bg-white/20 text-white rounded-xl border border-white/20 transition-all whitespace-nowrap shrink-0 cursor-pointer"
              >
                Ouvrir le calendrier d&apos;impact
              </button>
              <button
                onClick={onGoToExplorer}
                className="px-4 py-2 text-xs font-bold bg-white/10 hover:bg-white/20 text-white rounded-xl border border-white/20 transition-all whitespace-nowrap shrink-0 cursor-pointer"
              >
                Lancer une recherche ciblée
              </button>
            </div>
          </div>

      {/* School Holidays Executive Alert & Room Typology Insight */}
      <div className="bg-gradient-to-r from-indigo-50 dark:from-indigo-950/50 via-purple-50/60 dark:via-purple-950/30 to-white dark:to-slate-900 rounded-2xl border border-indigo-200/80 dark:border-indigo-800/70 p-5 shadow-2xs flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="flex items-start gap-3.5">
          <div className="w-10 h-10 rounded-xl bg-indigo-600 text-white flex items-center justify-center shrink-0 shadow-xs">
            <GraduationCap className="w-5 h-5" />
          </div>
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-bold text-indigo-950 dark:text-indigo-100">
                Veille Vacances Scolaires & Overlaps Multi-Pays {new Date(`${todayStr}T00:00:00`).getFullYear()}
              </span>
              <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-100 dark:bg-emerald-900/40 text-emerald-800 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800/70 tabular-nums">
                Score Impact: {nextHolidayWindow ? `${nextHolidayWindow.scoreBreakdown.finalRMScore}/100` : 'N/D'}
              </span>
              <span className="text-[10px] font-medium px-2 py-0.5 rounded-full bg-indigo-100/80 dark:bg-indigo-900/40 text-indigo-800 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800/70">
                {typology.familyCapacityPercentage}% capacité famille ({typology.familyCapacityRooms} ch. sur {typology.totalRooms})
              </span>
            </div>
            <p className="text-xs text-slate-700 dark:text-slate-300 leading-relaxed">
              <strong>{currentHotel.name} :</strong>{' '}
              {nextHolidayWindow
                ? `Prochaine fenêtre clé : ${nextHolidayWindow.title} (${formatEventDateRange(nextHolidayWindow.startDate, nextHolidayWindow.endDate)}). Protection recommandée des chambres familiales avec un minimum stay de 2 nuits.`
                : `Surveillance active des vacances scolaires à partir du ${formatShortDate(todayStr)} sur l’ensemble des zones européennes.`}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {onGoToSchoolHolidays && (
            <button
              onClick={onGoToSchoolHolidays}
              className="px-3.5 py-2 text-xs font-bold text-indigo-700 dark:text-indigo-300 hover:text-indigo-900 dark:hover:text-indigo-100 bg-white dark:bg-slate-900 hover:bg-indigo-50 dark:hover:bg-indigo-950/50 border border-indigo-300 dark:border-indigo-700/70 rounded-xl transition-all shadow-2xs flex items-center gap-1.5"
            >
              <GraduationCap className="w-3.5 h-3.5" />
              <span>Module Vacances (12 pays)</span>
            </button>
          )}
          {onGoToOpportunities && (
            <button
              onClick={onGoToOpportunities}
              className="px-3.5 py-2 text-xs font-bold text-violet-700 dark:text-violet-300 hover:text-violet-900 dark:hover:text-violet-100 bg-violet-100/60 dark:bg-violet-950/50 hover:bg-violet-200/70 dark:hover:bg-violet-900/60 border border-violet-200 dark:border-violet-800/70 rounded-xl transition-all shadow-2xs flex items-center gap-1.5"
            >
              <Zap className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
              <span>Centre de Décision RM</span>
            </button>
          )}
        </div>
      </div>

      {/* Real-time Market Signals: D-EDGE Pickup Acceleration & Lighthouse Compset Tension */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {/* D-EDGE & Manual Availability Pickup Alert */}
        <div className="bg-white dark:bg-slate-900 border border-indigo-200/90 dark:border-indigo-800/70 rounded-2xl p-4.5 shadow-2xs space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="w-8 h-8 rounded-xl bg-indigo-50 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-300 flex items-center justify-center shrink-0">
                <Clock className="w-4 h-4" />
              </span>
              <div>
                <h4 className="text-xs font-bold text-slate-900 dark:text-slate-100">Alertes Pickup, Stock & Lead Time</h4>
                <p className="text-[10px] text-slate-500 dark:text-slate-400 tabular-nums">
                  {unifiedPerf.hasRealInventoryData
                    ? `Pickup J-1 : ${unifiedPerf.totalPickup1d > 0 ? `+${unifiedPerf.totalPickup1d}` : unifiedPerf.totalPickup1d} ch. · J-7 : ${unifiedPerf.totalPickup7d > 0 ? `+${unifiedPerf.totalPickup7d}` : unifiedPerf.totalPickup7d} ch.${
                        unifiedPerf.avgLeadTimeDays !== null ? ` · Lead Time J-${unifiedPerf.avgLeadTimeDays}` : ''
                      }`
                    : 'Aucune disponibilité enregistrée pour cet hôtel'}
                </p>
              </div>
            </div>
            <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 dark:bg-amber-900/40 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-800/70 tabular-nums shrink-0">
              {unifiedPerf.hasRealInventoryData
                ? `${unifiedPerf.dailyRows.filter((r) => r.hasRealInventoryData).length} date(s) suivie(s)`
                : 'En attente de données'}
            </span>
          </div>

          {!unifiedPerf.hasRealInventoryData || realPickupAlerts.length === 0 ? (
            <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/70 dark:border-slate-800 text-xs text-slate-600 dark:text-slate-400 space-y-2">
              <p>
                Importez vos fichiers D-EDGE / PMS dans Sources ou saisissez manuellement vos chambres disponibles dans Pricing Intelligent pour suivre le Pickup, l&apos;occupation et le Lead Time.
              </p>
              {onGoToOpportunities && (
                <button
                  type="button"
                  onClick={onGoToOpportunities}
                  className="text-[11px] font-bold text-indigo-700 dark:text-indigo-300 hover:underline cursor-pointer inline-flex items-center gap-1"
                >
                  <span>Ouvrir le Pricing Intelligent</span>
                  <ArrowRight className="w-3 h-3" />
                </button>
              )}
            </div>
          ) : (
            <div className="space-y-2 text-xs">
              {realPickupAlerts.map((row) => {
                const pickupTone =
                  row.pickup24h > 0
                    ? 'text-emerald-700 dark:text-emerald-300'
                    : row.pickup24h < 0
                    ? 'text-rose-700 dark:text-rose-300'
                    : 'text-slate-700 dark:text-slate-300';
                const riskText =
                  row.roomsAvailable <= 5
                    ? 'Stock critique'
                    : row.pickup24h > 0
                    ? 'Accélération OTB'
                    : row.pickup24h < 0
                    ? 'Remise en vente'
                    : 'Stock stable';
                const riskColor =
                  row.roomsAvailable <= 5
                    ? 'text-rose-600 dark:text-rose-400'
                    : row.pickup24h > 0
                    ? 'text-amber-600 dark:text-amber-400'
                    : 'text-slate-500 dark:text-slate-400';

                return (
                  <div
                    key={row.dateStr}
                    className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/60 dark:border-slate-800/70 flex items-center justify-between gap-2"
                  >
                    <div className="min-w-0">
                      <span className="font-bold text-slate-900 dark:text-slate-100 truncate block">
                        {formatShortDate(row.dateStr)}
                        {row.eventTitle ? ` (${row.eventTitle})` : ''}
                      </span>
                      <div className="text-[10px] text-slate-500 dark:text-slate-400 tabular-nums">
                        Stock restant : {row.roomsAvailable} ch. (OTB {row.occupancyPct}%)
                        {row.leadTimeDaysAvg !== null ? ` · Lead Time J-${row.leadTimeDaysAvg}` : ''}
                      </div>
                    </div>
                    <div className="text-right shrink-0">
                      <span className={`font-bold tabular-nums ${pickupTone}`}>
                        {row.pickup24h > 0 ? `+${row.pickup24h}` : row.pickup24h} ch. (24h)
                      </span>
                      <div className={`text-[10px] font-semibold ${riskColor}`}>{riskText}</div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Lighthouse Compset Price Movements (Base Centralisée) */}
        <div className="bg-white dark:bg-slate-900 border border-violet-200/90 dark:border-violet-800/70 rounded-2xl p-4.5 shadow-2xs space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="w-8 h-8 rounded-xl bg-violet-50 dark:bg-violet-950/40 text-violet-700 dark:text-violet-300 flex items-center justify-center shrink-0">
                <TrendingUp className="w-4 h-4" />
              </span>
              <div>
                <h4 className="text-xs font-bold text-slate-900 dark:text-slate-100">
                  Veille Tarifaire Concurrentielle Centralisée
                </h4>
                <p className="text-[10px] text-slate-500 dark:text-slate-400">
                  {compInsights.hasRealData
                    ? `Source : ${compInsights.lastFileName || 'Base centralisée'} (${compInsights.totalSnapshots} relevés)`
                    : 'Aucun relevé tarifaire importé pour cet hôtel'}
                </p>
              </div>
            </div>
            <span
              className={`px-2 py-0.5 rounded-full text-[10px] font-bold border shrink-0 tabular-nums ${
                compInsights.hasRealData && compInsights.highPressurePeriods.length > 0
                  ? 'bg-rose-100 dark:bg-rose-900/40 text-rose-800 dark:text-rose-300 border-rose-200 dark:border-rose-800/70'
                  : compInsights.hasRealData
                  ? 'bg-emerald-100 dark:bg-emerald-900/40 text-emerald-800 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/70'
                  : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700'
              }`}
            >
              {compInsights.hasRealData
                ? compInsights.highPressurePeriods.length > 0
                  ? `${compInsights.highPressurePeriods.length} période(s) tension`
                  : `${compInsights.competitorsTracked.length} concurrents suivis`
                : 'En attente d’import'}
            </span>
          </div>

          {!compInsights.hasRealData ? (
            <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/70 dark:border-slate-800 text-xs text-slate-600 dark:text-slate-400 space-y-2">
              <p>
                Importez vos fichiers Lighthouse / OTA dans l&apos;onglet Sources pour alimenter le Pricing Intelligent, détecter les hausses/baisses J-1 à J-30 et calculer les écarts marché sans aucune donnée simulée.
              </p>
              {onGoToOpportunities && (
                <button
                  type="button"
                  onClick={onGoToOpportunities}
                  className="text-[11px] font-bold text-violet-700 dark:text-violet-300 hover:underline cursor-pointer inline-flex items-center gap-1"
                >
                  <span>Ouvrir le Pricing Intelligent</span>
                  <ArrowRight className="w-3 h-3" />
                </button>
              )}
            </div>
          ) : (
            <div className="space-y-2 text-xs">
              {compInsights.repricingOpportunities[0] ? (
                <div className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/60 dark:border-slate-800/70 flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <span className="font-bold text-slate-900 dark:text-slate-100">
                      Opportunité {compInsights.repricingOpportunities[0].dateStr.split('-').reverse().join('/')}
                    </span>
                    <div className="text-[10px] text-slate-500 dark:text-slate-400 truncate">
                      {compInsights.repricingOpportunities[0].recommendedAction} (Méd. {compInsights.repricingOpportunities[0].marketMedianEur}€)
                    </div>
                  </div>
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-violet-100 dark:bg-violet-900/40 text-violet-700 dark:text-violet-300 border border-violet-200 dark:border-violet-800/70 tabular-nums shrink-0">
                    +{compInsights.repricingOpportunities[0].gapVsMedianEur}€ écart
                  </span>
                </div>
              ) : (
                <div className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/60 dark:border-slate-800/70 flex items-center justify-between gap-2">
                  <div>
                    <span className="font-bold text-slate-900 dark:text-slate-100">
                      Positionnement tarifaire aligné
                    </span>
                    <div className="text-[10px] text-slate-500 dark:text-slate-400">
                      {compInsights.totalDatesCovered} dates suivies · {unifiedPerf.compSetDataSource || 'Base centralisée'}
                    </div>
                  </div>
                  <span className="text-xs font-bold text-emerald-700 dark:text-emerald-300 tabular-nums">
                    ADR moy. {unifiedPerf.avgAdrEur}€
                  </span>
                </div>
              )}

              {compInsights.competitorsRaising[0] ? (
                <div className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/60 dark:border-slate-800/70 flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <span className="font-bold text-slate-900 dark:text-slate-100 truncate block">
                      {compInsights.competitorsRaising[0].competitorName}
                    </span>
                    <div className="text-[10px] text-slate-500 dark:text-slate-400">
                      Hausse détectée sur {compInsights.competitorsRaising[0].datesCount} date(s) ({compInsights.competitorsRaising[0].maxDeltaHorizon})
                    </div>
                  </div>
                  <span className="text-xs font-bold text-emerald-700 dark:text-emerald-300 tabular-nums shrink-0">
                    +{compInsights.competitorsRaising[0].maxDeltaEur}€
                  </span>
                </div>
              ) : compInsights.competitorsLowering[0] ? (
                <div className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/60 dark:border-slate-800/70 flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <span className="font-bold text-slate-900 dark:text-slate-100 truncate block">
                      {compInsights.competitorsLowering[0].competitorName}
                    </span>
                    <div className="text-[10px] text-slate-500 dark:text-slate-400">
                      Baisse relevée sur {compInsights.competitorsLowering[0].datesCount} date(s) ({compInsights.competitorsLowering[0].maxDeltaHorizon})
                    </div>
                  </div>
                  <span className="text-xs font-bold text-rose-700 dark:text-rose-300 tabular-nums shrink-0">
                    {compInsights.competitorsLowering[0].maxDeltaEur}€
                  </span>
                </div>
              ) : (
                <div className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/60 dark:border-slate-800/70 flex items-center justify-between gap-2">
                  <div>
                    <span className="font-bold text-slate-900 dark:text-slate-100">
                      {compInsights.highPressurePeriods[0]
                        ? `Pic de pression le ${compInsights.highPressurePeriods[0].dateStr.split('-').reverse().join('/')}`
                        : 'Variations concurrentielles stables'}
                    </span>
                    <div className="text-[10px] text-slate-500 dark:text-slate-400">
                      {compInsights.highPressurePeriods[0]
                        ? `${compInsights.highPressurePeriods[0].soldOutCount} complet(s) · Médiane ${compInsights.highPressurePeriods[0].medianEur ?? 'N/D'}€`
                        : 'Aucun mouvement tarifaire majeur sur les relevés actuels'}
                    </div>
                  </div>
                  <span className="text-xs font-bold text-slate-900 dark:text-slate-100 tabular-nums">
                    {compInsights.highPressurePeriods[0] ? `Score ${compInsights.highPressurePeriods[0].pressureScore}` : `${compInsights.totalDatesCovered} j.`}
                  </span>
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* D3 Radar Chart: Répartition des scores d'impact par catégorie */}
      <div className="bg-gradient-to-br from-slate-50 dark:from-slate-900 via-white dark:via-slate-900 to-violet-50/30 dark:to-violet-950/30 rounded-2xl border border-violet-200/90 dark:border-violet-800/70 p-5 shadow-xs space-y-4">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-violet-600 text-white flex items-center justify-center shrink-0 shadow-xs shadow-violet-200">
              <Radar className="w-5 h-5 text-white" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h3 className="text-sm sm:text-base font-bold text-slate-900 dark:text-slate-100 tracking-tight">
                  Cartographie Radar D3 — Répartition des Scores d'Impact RM
                </h3>
                <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-violet-100 dark:bg-violet-900/40 text-violet-800 dark:text-violet-300 border border-violet-200 dark:border-violet-800/70">
                  D3.js Interactif
                </span>
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Visualisation multi-axes des composantes d'impact (Attractivité, Saturation, International, Proximité, Pickup, ADR)
              </p>
            </div>
          </div>

          {/* Event Quick Dropdown Selector */}
          <div className="flex items-center gap-2">
            <span className="text-xs text-slate-600 dark:text-slate-400 font-semibold hidden sm:inline">Événement :</span>
            <select
              value={selectedRadarEventId}
              onChange={(e) => setSelectedRadarEventId(e.target.value)}
              className="bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-100 text-xs font-bold rounded-xl px-3 py-2 focus:outline-none focus:ring-2 focus:ring-violet-500 shadow-2xs max-w-[280px] sm:max-w-xs truncate cursor-pointer"
            >
              <optgroup label="Top Priorités RM">
                {priorityEvents.map((ev) => (
                  <option key={ev.id} value={ev.id}>
                    {ev.title} (Score: {ev.scoreBreakdown.finalRMScore})
                  </option>
                ))}
              </optgroup>
              <optgroup label="Tous les événements">
                {events.map((ev) => (
                  <option key={ev.id} value={ev.id}>
                    {ev.title} · {ev.startDate}
                  </option>
                ))}
              </optgroup>
            </select>
          </div>
        </div>

        {/* Quick pills for instant switching between Top Priorities */}
        <div className="flex items-center gap-2 overflow-x-auto pb-1 text-xs">
          <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider shrink-0 flex items-center gap-1">
            <SlidersHorizontal className="w-3 h-3 text-slate-400" />
            <span>Sélection rapide :</span>
          </span>
          {priorityEvents.slice(0, 5).map((ev) => {
            const isSelected = ev.id === selectedRadarEventId;
            return (
              <button
                key={ev.id}
                onClick={() => setSelectedRadarEventId(ev.id)}
                className={`px-3 py-1.5 rounded-xl text-xs font-bold shrink-0 transition-all cursor-pointer flex items-center gap-1.5 ${
                  isSelected
                    ? 'bg-violet-600 text-white shadow-xs ring-2 ring-violet-400'
                    : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-800 hover:bg-slate-100 dark:hover:bg-slate-800'
                }`}
              >
                <span>{ev.title.split('—')[0].split('-')[0].trim()}</span>
                <span className={`px-1.5 py-0.2 rounded text-[10px] font-black ${
                  isSelected ? 'bg-white/20 text-white' : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400'
                }`}>
                  {ev.scoreBreakdown.finalRMScore}
                </span>
              </button>
            );
          })}
        </div>

        {/* D3 Radar Chart Component */}
        <D3RadarChart
          event={selectedRadarEvent}
          hotel={currentHotel}
        />
      </div>

      {/* Grid: 2 Columns (Top RM Priorities & Suggestions to Validate) */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Left Column: Top RM Priorities (2/3 width on desktop) */}
        <div className="lg:col-span-2 space-y-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <TrendingUp className="w-4 h-4 text-violet-600 dark:text-violet-400" />
              <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                Top Priorités Revenue Management (Scores RM &ge; 70)
              </h3>
            </div>
            <span className="text-xs text-slate-500 dark:text-slate-400 font-medium">
              Calculé pour: <strong className="text-slate-800 dark:text-slate-200">{currentHotel.name}</strong>
            </span>
          </div>

          <div className="space-y-3">
            {priorityEvents.map((ev) => {
              const impact = getImpactColorClasses(ev.impactLevel);
              const hotelImp = ev.hotelImpacts[currentHotel.id];
              const isSelectedForRadar = ev.id === selectedRadarEventId;

              return (
                <div
                  key={ev.id}
                  onClick={() => {
                    setSelectedRadarEventId(ev.id);
                    onSelectEvent(ev);
                  }}
                  className={`bg-white dark:bg-slate-900 rounded-2xl border p-4 transition-all cursor-pointer space-y-3 ${
                    isSelectedForRadar
                      ? 'border-violet-500 ring-2 ring-violet-400/40 shadow-xs bg-violet-50/10 dark:bg-violet-950/25'
                      : 'border-slate-200/90 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700 hover:shadow-xs'
                  }`}
                >
                  <div className="flex items-start justify-between gap-4">
                    <div>
                      <div className="flex items-center gap-2 flex-wrap">
                        <span
                          className={`text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full ${impact.badgeBg}`}
                        >
                          {ev.impactLevel}
                        </span>
                        <span className="text-xs text-slate-400 font-medium">
                          {getCategoryLabel(ev.category)}
                        </span>
                        <span className="text-slate-300">·</span>
                        <span className="text-xs text-slate-500 dark:text-slate-400 font-medium tabular-nums">
                          {formatEventDateRange(ev.startDate, ev.endDate)}
                        </span>
                        {isSelectedForRadar && (
                          <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-violet-100 dark:bg-violet-900/40 text-violet-700 dark:text-violet-300 border border-violet-200 dark:border-violet-800/70 flex items-center gap-1">
                            <Radar className="w-3 h-3" />
                            <span>Affiché sur le Radar D3</span>
                          </span>
                        )}
                      </div>
                      <h4 className="text-sm font-bold text-slate-900 dark:text-slate-100 mt-1">
                        {ev.title}
                      </h4>
                      <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                        {ev.venueName} · {ev.city} ({ev.expectedAttendance.toLocaleString('fr-FR')} pax attendus)
                      </p>
                    </div>

                    <div className="text-right shrink-0">
                      <div className="text-2xl font-black text-slate-900 dark:text-slate-100 tabular-nums">
                        {ev.scoreBreakdown.finalRMScore}
                      </div>
                      <div className="text-[10px] font-bold text-slate-400 uppercase">
                        Score RM
                      </div>
                    </div>
                  </div>

                  {hotelImp && (
                    <div className="bg-slate-50 dark:bg-slate-800/60 rounded-xl p-2.5 text-xs text-slate-700 dark:text-slate-300 flex items-center justify-between border border-slate-200/60 dark:border-slate-800/70">
                      <div className="flex items-center gap-2 truncate pr-2">
                        <Zap className="w-3.5 h-3.5 text-amber-500 shrink-0" />
                        <span className="truncate font-medium">{hotelImp.recommendedAction}</span>
                      </div>
                      <span className="text-emerald-700 dark:text-emerald-300 font-bold shrink-0 tabular-nums">
                        ADR +{hotelImp.estimatedADRBoostPercent}%
                      </span>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>

        {/* Right Column: Suggestions Queue & Validation (1/3 width) */}
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-violet-600 dark:text-violet-400" />
              <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                Suggestions à Valider ({pendingSuggestions.length})
              </h3>
            </div>
            <span className="text-[11px] text-slate-400">Détection auto</span>
          </div>

          <div className="space-y-3">
            {pendingSuggestions.length === 0 ? (
              <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/90 dark:border-slate-800 p-6 text-center text-xs text-slate-500 dark:text-slate-400">
                Toutes les suggestions ont été traitées.
              </div>
            ) : (
              pendingSuggestions.map((sug) => (
                <div
                  key={sug.id}
                  className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/90 dark:border-slate-800 p-4 shadow-2xs space-y-3"
                >
                  <div>
                    <div className="flex items-center justify-between text-[11px] font-semibold text-violet-600 dark:text-violet-400 mb-1">
                      <span>{getCategoryLabel(sug.category)}</span>
                      <span className="text-emerald-600 dark:text-emerald-400 font-bold tabular-nums">
                        Confiance: {sug.confidence}%
                      </span>
                    </div>
                    <h5 className="text-xs font-bold text-slate-900 dark:text-slate-100 leading-snug">
                      {sug.eventTitle}
                    </h5>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-1 flex items-center gap-1.5">
                      <Calendar className="w-3 h-3 text-slate-400" />
                      <span>{sug.suggestedDates.start} au {sug.suggestedDates.end}</span>
                    </div>
                    <p className="text-[11px] text-slate-600 dark:text-slate-400 mt-2 bg-slate-50 dark:bg-slate-800/60 p-2 rounded-lg border border-slate-200/60 dark:border-slate-800/70 leading-relaxed">
                      {sug.reason}
                    </p>
                  </div>

                  <div className="flex items-center gap-2 pt-1 border-t border-slate-100 dark:border-slate-800/80">
                    <button
                      onClick={() => onApproveSuggestion(sug.id)}
                      className="flex-1 inline-flex items-center justify-center gap-1.5 py-1.5 text-xs font-semibold text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/40 hover:bg-emerald-100 dark:hover:bg-emerald-900/50 rounded-lg transition-colors"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      <span>Valider</span>
                    </button>
                    <button
                      onClick={() => onDismissSuggestion(sug.id)}
                      className="flex-1 inline-flex items-center justify-center gap-1.5 py-1.5 text-xs font-semibold text-slate-600 dark:text-slate-400 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 rounded-lg transition-colors"
                    >
                      <XCircle className="w-3.5 h-3.5 text-slate-400" />
                      <span>Ignorer</span>
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>

          {/* Quick Geographic Presence Card */}
          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/90 dark:border-slate-800 p-4 space-y-3">
            <h4 className="text-xs font-bold text-slate-800 dark:text-slate-200 uppercase tracking-wider">
              Couverture Événementielle par Ville
            </h4>
            <div className="space-y-2 text-xs">
              {cityEventCounts.length === 0 ? (
                <div className="text-slate-500 dark:text-slate-400">Aucun événement géolocalisé pour cet hôtel.</div>
              ) : (
                cityEventCounts.map(([cityName, count]) => (
                  <div key={cityName} className="flex items-center justify-between">
                    <span className="text-slate-700 dark:text-slate-300 font-medium">{cityName}</span>
                    <span className="font-bold text-slate-900 dark:text-slate-100 tabular-nums">
                      {count} événement{count > 1 ? 's' : ''}
                    </span>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      </div>
        </>
      )}
    </div>
  );
};
