/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useMemo, useEffect } from 'react';
import {
  X,
  Calendar,
  Building2,
  TrendingUp,
  AlertTriangle,
  Zap,
  MapPin,
  Users,
  CheckCircle2,
  ExternalLink,
  ShieldCheck,
  Flame,
  Clock,
  Layers,
  ArrowRight,
  Sliders,
  DollarSign,
  ChevronRight,
  Info,
  Activity,
  BedDouble,
  BarChart3,
  HelpCircle,
  FileCheck2,
  Lock,
} from 'lucide-react';
import { EventItem, Hotel, StandardDemandLevel } from '../../types';
import { getCompsetForDate } from '../../services/compsetBenchmarkService';
import { getDEdgeInventoryForDate } from '../../services/dedgeConnectivityService';
import { generateRMEpistemologicalBreakdown } from '../../services/rmEpistemologicalEngine';
import { formatEventDateRange, getCategoryLabel, getImpactColorClasses } from '../../utils/helpers';
import { formatIsoDateFr } from '../../utils/eventFilterUtils';
import { getCentralizedCompetitiveSummaryForDate, RateEvolutionMetric } from '../../services/competitiveRateRepository';

interface DateDetailModalProps {
  isOpen: boolean;
  onClose: () => void;
  dateStr: string;
  hotel: Hotel;
  events: EventItem[];
  onSelectEvent: (event: EventItem) => void;
  onApplyRecommendation?: (dateStr: string, recommendedRate: number) => void;
}

export const DateDetailModal: React.FC<DateDetailModalProps> = ({
  isOpen,
  onClose,
  dateStr,
  hotel,
  events,
  onSelectEvent,
  onApplyRecommendation,
}) => {
  const [rmsVersion, setRmsVersion] = useState(0);

  useEffect(() => {
    const onRmsUpdate = (e: Event) => {
      const detail = (e as CustomEvent<{ hotelId?: string }>).detail;
      if (!detail?.hotelId || detail.hotelId === hotel.id) {
        setRmsVersion((v) => v + 1);
      }
    };
    window.addEventListener('flowtym:rms-data-updated', onRmsUpdate);
    return () => window.removeEventListener('flowtym:rms-data-updated', onRmsUpdate);
  }, [hotel.id]);

  const safeDateStr = dateStr || new Date().toISOString().split('T')[0];

  // Événements actifs à cette date
  const dayEvents = useMemo(
    () => (isOpen && dateStr ? events.filter((e) => e.startDate <= safeDateStr && e.endDate >= safeDateStr) : []),
    [isOpen, dateStr, events, safeDateStr]
  );
  const totalPax = dayEvents.reduce((acc, e) => acc + (e.expectedAttendance || 0), 0);
  const maxScore =
    dayEvents.length > 0 ? Math.max(...dayEvents.map((e) => e.scoreBreakdown?.finalRMScore ?? 50)) : 0;

  // Données de veille tarifaire Lighthouse Compset
  const compset = useMemo(
    () => getCompsetForDate(hotel.id, safeDateStr, hotel.baseADR, dayEvents.length, maxScore, totalPax),
    [hotel.id, safeDateStr, hotel.baseADR, dayEvents.length, maxScore, totalPax, rmsVersion]
  );

  const centralSummary = useMemo(
    () => getCentralizedCompetitiveSummaryForDate(hotel.id, safeDateStr),
    [hotel.id, safeDateStr, rmsVersion]
  );

  // Données internes de stock et de pickup CRS D-EDGE
  const dedge = useMemo(
    () => getDEdgeInventoryForDate(hotel.id, safeDateStr, hotel.roomCount, hotel.baseADR),
    [hotel.id, safeDateStr, hotel.roomCount, hotel.baseADR, rmsVersion]
  );

  // Moteur de justification épistémologique RM (5 Niveaux)
  const breakdown = useMemo(
    () => generateRMEpistemologicalBreakdown(safeDateStr, hotel, dayEvents, compset, dedge),
    [safeDateStr, hotel, dayEvents, compset, dedge]
  );

  if (!isOpen || !dateStr) return null;

  const formattedDateFr = formatIsoDateFr(dateStr, {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });

  // Qualification standard de la demande
  const demandLevel: StandardDemandLevel = compset.demandLevel;

  // Configuration visuelle du niveau de demande
  const getDemandConfig = (lvl: StandardDemandLevel) => {
    switch (lvl) {
      case 'exceptionnel':
        return {
          label: 'Demande Exceptionnelle',
          color: 'text-rose-700 dark:text-rose-300 bg-rose-50 dark:bg-rose-950/40 border-rose-200 dark:border-rose-800/70',
          badge: 'bg-rose-600 text-white',
          desc: 'Saturation imminente du marché. Multiples événements ou sold-out compset.',
          adrDelta: '+35% à +50%',
          minStay: '3 nuits minimum',
        };
      case 'eleve':
        return {
          label: 'Demande Élevée',
          color: 'text-amber-800 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/40 border-amber-200 dark:border-amber-800/70',
          badge: 'bg-amber-600 text-white',
          desc: 'Forte pression événementielle et commerciale. Compset en hausse tarifaire.',
          adrDelta: '+20% à +35%',
          minStay: '2 nuits recommandé',
        };
      case 'normal':
        return {
          label: 'Demande Normale',
          color: 'text-sky-800 dark:text-sky-300 bg-sky-50 dark:bg-sky-950/40 border-sky-200 dark:border-sky-800/70',
          badge: 'bg-sky-600 text-white',
          desc: 'Flux standard pour la période sans surchauffe majeure.',
          adrDelta: 'Tarif BAR Standard',
          minStay: 'Libre (1 nuit)',
        };
      case 'faible':
      default:
        return {
          label: 'Demande Faible',
          color: 'text-slate-700 dark:text-slate-300 bg-slate-50 dark:bg-slate-800/60 border-slate-200 dark:border-slate-800',
          badge: 'bg-slate-600 text-white',
          desc: 'Faible activité événementielle dans le périmètre direct.',
          adrDelta: 'Tarif de stimulation',
          minStay: 'Libre (1 nuit)',
        };
    }
  };

  const demandConfig = getDemandConfig(demandLevel);

  // Calcul du tarif recommandé
  let baseRecommendedRate = hotel.baseADR;
  if (demandLevel === 'exceptionnel') baseRecommendedRate = Math.round(hotel.baseADR * 1.42);
  else if (demandLevel === 'eleve') baseRecommendedRate = Math.round(hotel.baseADR * 1.25);
  else if (demandLevel === 'normal') baseRecommendedRate = Math.round(hotel.baseADR * 1.05);

  const [customRate, setCustomRate] = useState<number>(baseRecommendedRate);
  const [isEditingRate, setIsEditingRate] = useState(false);
  const [applied, setApplied] = useState(false);
  const [activeSubTab, setActiveSubTab] = useState<'reco' | 'market_compset' | 'dedge_inventory' | 'events'>('reco');

  const priceDeltaEur = customRate - hotel.baseADR;
  const priceDeltaPercent = Math.round((priceDeltaEur / hotel.baseADR) * 100);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 overflow-y-auto">
      {/* Backdrop */}
      <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-xs transition-opacity" onClick={onClose} />

      {/* Modal Card */}
      <div className="relative bg-white dark:bg-slate-900 rounded-3xl max-w-4xl w-full shadow-2xl border border-slate-200/90 dark:border-slate-800 z-10 overflow-hidden my-auto animate-in fade-in zoom-in-95 duration-150 max-h-[92vh] flex flex-col">
        {/* Header */}
        <div className="px-6 py-4 bg-gradient-to-r from-slate-900 via-indigo-950 to-slate-900 text-white flex items-center justify-between shrink-0">
          <div className="space-y-1">
            <div className="flex items-center gap-2 flex-wrap">
              <span className={`px-2.5 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider ${demandConfig.badge}`}>
                {demandConfig.label}
              </span>
              <span className="text-xs text-slate-300">·</span>
              <span className="text-xs font-semibold text-slate-200 capitalize">{formattedDateFr}</span>
              {centralSummary?.demandIndex !== null && centralSummary?.demandIndex !== undefined && (
                <>
                  <span className="text-xs text-slate-400">·</span>
                  <span className="text-[11px] text-sky-300 font-semibold tabular-nums">
                    Demande marché : {centralSummary.demandIndex}%
                  </span>
                </>
              )}
              <span className="text-xs text-slate-400">·</span>
              <span className="text-[11px] text-emerald-400 font-medium flex items-center gap-1">
                <ShieldCheck className="w-3.5 h-3.5" />
                <span>Confiance {breakdown.confidenceScore}%</span>
              </span>
            </div>
            <h3 className="text-lg sm:text-xl font-bold tracking-tight">
              Analyse Revenue Management & Aide à la Décision
            </h3>
            <p className="text-xs text-slate-300">
              Établissement : <strong className="text-white">{hotel.name}</strong> ({hotel.stars}★ · {hotel.roomCount} ch. · ADR Base : {hotel.baseADR}€)
            </p>
          </div>

          <button
            onClick={onClose}
            className="p-2 text-slate-300 hover:text-white hover:bg-white/10 rounded-xl transition-all cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Navigation Tabs in Modal Header */}
        <div className="flex items-center gap-1 px-6 py-2.5 bg-slate-100/80 dark:bg-slate-800/80 border-b border-slate-200 dark:border-slate-800 shrink-0 text-xs font-semibold text-slate-600 dark:text-slate-400 overflow-x-auto">
          <button
            onClick={() => setActiveSubTab('reco')}
            className={`px-3.5 py-1.5 rounded-lg transition-all flex items-center gap-1.5 cursor-pointer whitespace-nowrap ${
              activeSubTab === 'reco'
                ? 'bg-white dark:bg-slate-900 text-violet-700 dark:text-violet-300 shadow-2xs font-bold'
                : 'hover:text-slate-900 dark:hover:text-slate-100 hover:bg-white/50'
            }`}
          >
            <Zap className="w-3.5 h-3.5 text-amber-500" />
            <span>Recommandation & Explicabilité (5 Niveaux)</span>
          </button>

          <button
            onClick={() => setActiveSubTab('market_compset')}
            className={`px-3.5 py-1.5 rounded-lg transition-all flex items-center gap-1.5 cursor-pointer whitespace-nowrap ${
              activeSubTab === 'market_compset'
                ? 'bg-white dark:bg-slate-900 text-violet-700 dark:text-violet-300 shadow-2xs font-bold'
                : 'hover:text-slate-900 dark:hover:text-slate-100 hover:bg-white/50'
            }`}
          >
            <TrendingUp className="w-3.5 h-3.5 text-violet-600 dark:text-violet-400" />
            <span>Veille Tarifaire Lighthouse ({compset.soldOutCount}/{compset.totalCompetitors} complets)</span>
          </button>

          <button
            onClick={() => setActiveSubTab('dedge_inventory')}
            className={`px-3.5 py-1.5 rounded-lg transition-all flex items-center gap-1.5 cursor-pointer whitespace-nowrap ${
              activeSubTab === 'dedge_inventory'
                ? 'bg-white dark:bg-slate-900 text-violet-700 dark:text-violet-300 shadow-2xs font-bold'
                : 'hover:text-slate-900 dark:hover:text-slate-100 hover:bg-white/50'
            }`}
          >
            <Activity className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
            <span>Stock & Pickup D-EDGE ({dedge.roomsAvailable} ch. dispo)</span>
          </button>

          <button
            onClick={() => setActiveSubTab('events')}
            className={`px-3.5 py-1.5 rounded-lg transition-all flex items-center gap-1.5 cursor-pointer whitespace-nowrap ${
              activeSubTab === 'events'
                ? 'bg-white dark:bg-slate-900 text-violet-700 dark:text-violet-300 shadow-2xs font-bold'
                : 'hover:text-slate-900 dark:hover:text-slate-100 hover:bg-white/50'
            }`}
          >
            <Calendar className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400" />
            <span>Événements Détectés ({dayEvents.length})</span>
          </button>
        </div>

        {/* Scrollable Content */}
        <div className="p-6 space-y-6 overflow-y-auto flex-1 text-slate-800 dark:text-slate-200 text-sm">
          {/* TAB 1: RECOMMANDATION & EXPLICABILITÉ (5 NIVEAUX) */}
          {activeSubTab === 'reco' && (
            <div className="space-y-6">
              {/* Tarifs et Action RM Card */}
              <div className="bg-gradient-to-br from-violet-50/80 dark:from-violet-950/50 via-purple-50/40 dark:via-purple-950/30 to-white dark:to-slate-900 border border-violet-200/90 dark:border-violet-800/70 rounded-2xl p-5 space-y-4">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <Zap className="w-4 h-4 text-violet-700 dark:text-violet-300" />
                    <h4 className="text-xs font-bold text-violet-950 dark:text-violet-100 uppercase tracking-wider">
                      Proposition Tarifaire & Stratégie Yield
                    </h4>
                  </div>
                  <span className="text-[10px] font-bold px-2 py-0.5 bg-violet-200/80 dark:bg-violet-900/50 text-violet-900 dark:text-violet-200 rounded-full">
                    Gouvernance RM Active
                  </span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="bg-white dark:bg-slate-900 rounded-xl p-3 border border-violet-200/80 dark:border-violet-800/70">
                    <div className="text-[10px] font-bold text-slate-400 uppercase">Tarif Actuel (Base)</div>
                    <div className="text-xl font-bold text-slate-900 dark:text-slate-100 mt-1">{hotel.baseADR}€</div>
                    <div className="text-[10px] text-slate-500 dark:text-slate-400">Grille tarifaire standard</div>
                  </div>

                  <div className="bg-white dark:bg-slate-900 rounded-xl p-3 border border-violet-200/80 dark:border-violet-800/70 relative">
                    <div className="flex items-center justify-between">
                      <div className="text-[10px] font-bold text-violet-600 dark:text-violet-400 uppercase">Tarif Recommandé</div>
                      <button
                        onClick={() => setIsEditingRate(!isEditingRate)}
                        className="text-[10px] text-violet-600 dark:text-violet-400 hover:underline font-semibold"
                      >
                        {isEditingRate ? 'Valider' : 'Modifier'}
                      </button>
                    </div>

                    {isEditingRate ? (
                      <div className="flex items-center gap-1 mt-1">
                        <input
                          type="number"
                          value={customRate}
                          onChange={(e) => setCustomRate(Number(e.target.value))}
                          className="w-20 px-2 py-1 text-sm font-bold border border-violet-400 rounded-md bg-violet-50/50 dark:bg-violet-950/35"
                        />
                        <span className="text-xs font-bold text-slate-700 dark:text-slate-300">€</span>
                      </div>
                    ) : (
                      <div className="text-xl font-bold text-violet-700 dark:text-violet-300 mt-1">{customRate}€</div>
                    )}

                    <div className="text-[10px] font-bold text-emerald-600 dark:text-emerald-400 mt-0.5">
                      {priceDeltaEur > 0 ? `+${priceDeltaEur}€ (+${priceDeltaPercent}%)` : priceDeltaEur < 0 ? `${priceDeltaEur}€` : 'Aligné sur le base'}
                    </div>
                  </div>

                  <div className="bg-white dark:bg-slate-900 rounded-xl p-3 border border-violet-200/80 dark:border-violet-800/70">
                    <div className="text-[10px] font-bold text-slate-400 uppercase">Séjour Minimum (MLOS)</div>
                    <div className="text-xl font-bold text-slate-900 dark:text-slate-100 mt-1">{demandConfig.minStay}</div>
                    <div className="text-[10px] text-slate-500 dark:text-slate-400">Protection des nuits de pointe</div>
                  </div>
                </div>

                <div className="p-3 bg-white/80 dark:bg-slate-900/80 border border-violet-100 dark:border-violet-900/60 rounded-xl text-xs text-violet-950 dark:text-violet-100 leading-relaxed">
                  <strong>Recommandation d&apos;action :</strong> {breakdown.recommandation}
                </div>

                {/* Direct Action Bar */}
                <div className="flex flex-wrap items-center justify-between gap-3 pt-1 border-t border-violet-200/50">
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">
                    Chaque arbitrage est tracé et synchronisable avec D-EDGE CRS.
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      onClick={() => {
                        if (onApplyRecommendation) {
                          onApplyRecommendation(dateStr, customRate);
                        }
                        setApplied(true);
                      }}
                      disabled={applied}
                      className={`px-4 py-2 rounded-xl text-xs font-bold transition-all flex items-center gap-2 cursor-pointer shadow-xs ${
                        applied
                          ? 'bg-emerald-600 text-white'
                          : 'bg-violet-600 hover:bg-violet-700 text-white'
                      }`}
                    >
                      {applied ? (
                        <>
                          <CheckCircle2 className="w-4 h-4" />
                          <span>Appliqué ({customRate}€)</span>
                        </>
                      ) : (
                        <>
                          <Zap className="w-4 h-4" />
                          <span>Accepter & Appliquer</span>
                        </>
                      )}
                    </button>
                  </div>
                </div>
              </div>

              {/* GRILLE D'EXPLICABILITÉ EN 5 NIVEAUX */}
              <div className="space-y-3">
                <div className="flex items-center gap-2">
                  <FileCheck2 className="w-4 h-4 text-slate-700 dark:text-slate-300" />
                  <h4 className="text-xs font-bold text-slate-900 dark:text-slate-100 uppercase tracking-wider">
                    Détail de la Justification RM (Cadre Méthodologique en 5 Niveaux)
                  </h4>
                </div>

                <div className="space-y-2.5">
                  {/* 1. FAIT OBSERVÉ */}
                  <div className="bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 space-y-1.5">
                    <div className="flex items-center gap-2">
                      <span className="w-2 h-2 rounded-full bg-slate-900 dark:bg-slate-800" />
                      <span className="text-xs font-bold uppercase tracking-wider text-slate-900 dark:text-slate-100">
                        1. Fait Observé (Données brutes vérifiables)
                      </span>
                    </div>
                    <ul className="list-disc list-inside text-xs text-slate-700 dark:text-slate-300 space-y-1 pl-1">
                      {breakdown.faitObserve.map((item, i) => (
                        <li key={i}>{item}</li>
                      ))}
                    </ul>
                  </div>

                  {/* 2. ANALYSE */}
                  <div className="bg-blue-50/50 dark:bg-blue-950/35 border border-blue-200 dark:border-blue-800/70 rounded-2xl p-4 space-y-1.5">
                    <div className="flex items-center gap-2">
                      <span className="w-2 h-2 rounded-full bg-blue-600" />
                      <span className="text-xs font-bold uppercase tracking-wider text-blue-950 dark:text-blue-100">
                        2. Analyse (Interprétation des dynamiques de marché)
                      </span>
                    </div>
                    <ul className="list-disc list-inside text-xs text-blue-900 dark:text-blue-200 space-y-1 pl-1">
                      {breakdown.analyse.map((item, i) => (
                        <li key={i}>{item}</li>
                      ))}
                    </ul>
                  </div>

                  {/* 3. PRÉVISION */}
                  <div className="bg-purple-50/50 dark:bg-purple-950/35 border border-purple-200 dark:border-purple-800/70 rounded-2xl p-4 space-y-1.5">
                    <div className="flex items-center gap-2">
                      <span className="w-2 h-2 rounded-full bg-purple-600" />
                      <span className="text-xs font-bold uppercase tracking-wider text-purple-950 dark:text-purple-100">
                        3. Prévision (Projections chiffrées & probabilités)
                      </span>
                    </div>
                    <ul className="list-disc list-inside text-xs text-purple-900 dark:text-purple-200 space-y-1 pl-1">
                      {breakdown.prevision.map((item, i) => (
                        <li key={i}>{item}</li>
                      ))}
                    </ul>
                  </div>

                  {/* 4. RECOMMANDATION */}
                  <div className="bg-emerald-50/50 dark:bg-emerald-950/35 border border-emerald-200 dark:border-emerald-800/70 rounded-2xl p-4 space-y-1.5">
                    <div className="flex items-center gap-2">
                      <span className="w-2 h-2 rounded-full bg-emerald-600" />
                      <span className="text-xs font-bold uppercase tracking-wider text-emerald-950 dark:text-emerald-100">
                        4. Recommandation (Action concrète préconisée)
                      </span>
                    </div>
                    <p className="text-xs text-emerald-900 dark:text-emerald-200 pl-1 font-medium">
                      {breakdown.recommandation}
                    </p>
                  </div>

                  {/* 5. HYPOTHÈSE & LIMITES */}
                  <div className="bg-amber-50/50 dark:bg-amber-950/35 border border-amber-200 dark:border-amber-800/70 rounded-2xl p-4 space-y-1.5">
                    <div className="flex items-center gap-2">
                      <span className="w-2 h-2 rounded-full bg-amber-600" />
                      <span className="text-xs font-bold uppercase tracking-wider text-amber-950 dark:text-amber-100">
                        5. Hypothèses & Limites (Conditions de validité)
                      </span>
                    </div>
                    <ul className="list-disc list-inside text-xs text-amber-900 dark:text-amber-200 space-y-1 pl-1">
                      {breakdown.hypothese.map((item, i) => (
                        <li key={i}>{item}</li>
                      ))}
                    </ul>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* TAB 2: VEILLE TARIFAIRE LIGHTHOUSE (COMPSET) */}
          {activeSubTab === 'market_compset' && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h4 className="text-xs font-bold text-slate-900 dark:text-slate-100 uppercase tracking-wider">
                    {centralSummary?.hasRealData
                      ? 'Relevé Concurrentiel Centralisé (Base Historisée)'
                      : 'Relevé Concurrentiel Lighthouse Rate Insight'}
                  </h4>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    {centralSummary?.hasRealData
                      ? `${centralSummary.totalCompetitorsCount} concurrents · ${centralSummary.roomType} · ${centralSummary.ratePlan} · ${centralSummary.bookingConditions}`
                      : `${compset.totalCompetitors} établissements comparables · Veille tarifaire`}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  {centralSummary?.hasRealData && centralSummary.sourceFileName && (
                    <span className="text-[10px] font-semibold text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/40 px-2 py-1 rounded-lg border border-emerald-200 dark:border-emerald-800/70">
                      Source : {centralSummary.sourceFileName}
                    </span>
                  )}
                  <span className="text-xs font-bold text-violet-700 dark:text-violet-300 bg-violet-50 dark:bg-violet-950/40 px-2.5 py-1 rounded-lg border border-violet-200 dark:border-violet-800/70 tabular-nums">
                    Médiane Compset :{' '}
                    {centralSummary?.hasRealData
                      ? centralSummary.medianEur !== null
                        ? `${centralSummary.medianEur}€`
                        : 'N/D'
                      : `${compset.compsetMedian || compset.compsetAverage}€`}
                  </span>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {compset.competitors.map((comp) => {
                  const enriched = centralSummary?.competitors.find(
                    (c) => c.competitorName.toLowerCase() === comp.name.toLowerCase()
                  );
                  const ev1d = enriched?.evolutions['1d'];
                  const ev3d = enriched?.evolutions['3d'];
                  const ev7d = enriched?.evolutions['7d'];

                  const renderHorizonChip = (label: string, m?: RateEvolutionMetric) => {
                    if (!m) return null;
                    if (m.direction === 'indisponible') {
                      const prevInfo = m.previousWasUnavailable
                        ? `Préc. ${m.previousStatusLabel || 'Épuisé'}`
                        : m.previousRateEur !== null
                        ? `${m.previousRateEur}€ → Indisp.`
                        : 'Indisp.';
                      return (
                        <span
                          className="px-1.5 py-0.5 rounded bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 border border-rose-200/70 dark:border-rose-800/60"
                          title={`${label} : ${prevInfo}`}
                        >
                          {label} : {prevInfo}
                        </span>
                      );
                    }
                    if (m.direction === 'donnee_manquante' || m.deltaEur === null) {
                      const fallbackPrev =
                        m.previousRateEur !== null && enriched
                          ? `${m.previousRateEur}€ → ${enriched.statusLabel}`
                          : 'N/D';
                      return (
                        <span
                          className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400"
                          title={`${label} : ${fallbackPrev}`}
                        >
                          {label} : {fallbackPrev}
                        </span>
                      );
                    }
                    const sign = m.deltaEur > 0 ? '+' : '';
                    const pctStr = m.deltaPct !== null ? ` (${m.deltaPct > 0 ? '+' : ''}${m.deltaPct}%)` : '';
                    const toneClass =
                      m.direction === 'hausse'
                        ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border border-emerald-200/70 dark:border-emerald-800/60'
                        : m.direction === 'baisse'
                        ? 'bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 border border-rose-200/70 dark:border-rose-800/60'
                        : 'bg-sky-50 dark:bg-sky-950/40 text-sky-700 dark:text-sky-300 border border-sky-200/70 dark:border-sky-800/60';
                    return (
                      <span
                        className={`px-1.5 py-0.5 rounded font-semibold ${toneClass}`}
                        title={`${label} : ${m.previousRateEur ?? 'N/D'}€ → ${m.currentRateEur ?? 'N/D'}€${pctStr}`}
                      >
                        {label} : {m.deltaEur === 0 ? '0€ (stable)' : `${sign}${m.deltaEur}€${pctStr}`} ·{' '}
                        {m.previousRateEur ?? '?'}→{m.currentRateEur ?? '?'}€
                      </span>
                    );
                  };

                  const primaryHeaderPct =
                    ev1d && ev1d.deltaPct !== null && ev1d.direction !== 'donnee_manquante'
                      ? ev1d.deltaPct
                      : !enriched
                      ? comp.deltaPercent
                      : null;

                  return (
                    <div
                      key={comp.id}
                      className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-3.5 space-y-2 shadow-2xs"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <h5 className="text-xs font-bold text-slate-900 dark:text-slate-100">{comp.name}</h5>
                          <p className="text-[10px] text-slate-500 dark:text-slate-400">
                            {comp.distanceMeters}m · {comp.stars}★ · {enriched ? `${enriched.roomType} · ${enriched.ratePlan}` : comp.roomType}
                          </p>
                          {enriched && (
                            <p className="text-[10px] text-slate-400 dark:text-slate-500">
                              {enriched.bookingConditions}
                            </p>
                          )}
                        </div>

                        <div className="text-right shrink-0">
                          {comp.isSoldOut ? (
                            <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-rose-100 dark:bg-rose-900/40 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-800/70">
                              {enriched?.statusLabel || 'COMPLET (Sold-out)'}
                            </span>
                          ) : comp.currentRate > 0 ? (
                            <div>
                              <span className="text-sm font-bold text-slate-900 dark:text-slate-100 tabular-nums">
                                {comp.currentRate}€
                              </span>
                              {primaryHeaderPct !== null && (
                                <span
                                  className={`text-[10px] ml-1 font-semibold tabular-nums ${
                                    primaryHeaderPct > 0
                                      ? 'text-emerald-600 dark:text-emerald-400'
                                      : primaryHeaderPct < 0
                                      ? 'text-rose-600 dark:text-rose-400'
                                      : 'text-slate-500 dark:text-slate-400'
                                  }`}
                                >
                                  {primaryHeaderPct > 0 ? `+${primaryHeaderPct}%` : `${primaryHeaderPct}%`}
                                </span>
                              )}
                            </div>
                          ) : (
                            <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                              N/D
                            </span>
                          )}
                        </div>
                      </div>

                      {enriched && (
                        <div className="flex flex-wrap items-center gap-1.5 text-[10px] tabular-nums">
                          {renderHorizonChip('J-1', ev1d)}
                          {renderHorizonChip('J-3', ev3d)}
                          {renderHorizonChip('J-7', ev7d)}
                        </div>
                      )}

                      <div className="pt-2 border-t border-slate-100 dark:border-slate-800/80 flex items-center justify-between text-[11px] text-slate-400">
                        <span className="truncate max-w-[60%]">Source : {comp.scrapedSource}</span>
                        <span className="tabular-nums">Observé : {comp.lastObservedAt}</span>
                      </div>
                    </div>
                  );
                })}
              </div>

              {compset.soldOutCount >= 2 && (
                <div className="p-3.5 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/70 text-xs text-amber-900 dark:text-amber-200 flex items-start gap-2.5">
                  <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                  <div>
                    <strong>Alerte de Compression :</strong> {compset.soldOutCount} hôtels concurrents sont complets. La demande se reporte massivement sur les chambres encore ouvertes. Opportunité de relever le tarif sans risque d&apos;érosion du volume.
                  </div>
                </div>
              )}
            </div>
          )}

          {/* TAB 3: STOCK & PICKUP CRS D-EDGE */}
          {activeSubTab === 'dedge_inventory' && (
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <div>
                  <h4 className="text-xs font-bold text-slate-900 dark:text-slate-100 uppercase tracking-wider">
                    Données Internes CRS D-EDGE & Rythme de Réservation
                  </h4>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Synchronisation temps réel Channel Manager & Booking Engine
                  </p>
                </div>
                <span className="text-xs font-bold text-indigo-700 dark:text-indigo-300 bg-indigo-50 dark:bg-indigo-950/40 px-2.5 py-1 rounded-lg border border-indigo-200 dark:border-indigo-800/70">
                  {dedge.lastUpdated}
                </span>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div className="bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-800 rounded-2xl p-3.5 text-center">
                  <div className="text-[10px] font-bold uppercase text-slate-400">Taux d&apos;Occupation OTB</div>
                  <div className="text-xl font-black text-slate-900 dark:text-slate-100 mt-1">{dedge.occupancyPercent}%</div>
                  <div className="text-[10px] text-slate-500 dark:text-slate-400 mt-0.5">
                    {dedge.roomsSold} / {dedge.totalRooms} ch.
                  </div>
                </div>

                <div className="bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-800 rounded-2xl p-3.5 text-center">
                  <div className="text-[10px] font-bold uppercase text-slate-400">Stock Restant à Vendre</div>
                  <div className="text-xl font-black text-violet-700 dark:text-violet-300 mt-1">{dedge.roomsAvailable} ch.</div>
                  <div className="text-[10px] text-slate-500 dark:text-slate-400 mt-0.5">Disponibles dans le CRS</div>
                </div>

                <div className="bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-800 rounded-2xl p-3.5 text-center">
                  <div className="text-[10px] font-bold uppercase text-slate-400">Pickup Récent (24h)</div>
                  <div className="text-xl font-black text-emerald-600 dark:text-emerald-400 mt-1">+{dedge.pickup24h} ch.</div>
                  <div className="text-[10px] text-slate-500 dark:text-slate-400 mt-0.5">72h : +{dedge.pickup72h} ch.</div>
                </div>

                <div className="bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-800 rounded-2xl p-3.5 text-center">
                  <div className="text-[10px] font-bold uppercase text-slate-400">Vélocité de Vente</div>
                  <div className="text-base font-bold text-slate-900 dark:text-slate-100 mt-1 capitalize">
                    {dedge.bookingVelocity.replace('_', ' ')}
                  </div>
                  <div className="text-[10px] text-slate-500 dark:text-slate-400 mt-0.5">Lead time : {dedge.averageLeadTimeDays} j.</div>
                </div>
              </div>

              <div className="p-4 bg-indigo-50/60 dark:bg-indigo-950/40 border border-indigo-200 dark:border-indigo-800/70 rounded-2xl text-xs text-indigo-950 dark:text-indigo-100 space-y-2">
                <div className="font-bold flex items-center gap-1.5">
                  <Activity className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
                  <span>Synthèse de distribution D-EDGE</span>
                </div>
                <p className="leading-relaxed">
                  Le stock de votre hôtel ({dedge.roomsAvailable} chambres restantes sur {dedge.totalRooms}) s&apos;écoule à un rythme <strong>{dedge.bookingVelocity.replace('_', ' ')}</strong> avec un pickup de <strong>+{dedge.pickup24h} chambres</strong> ces dernières 24 heures. Un minimum stay de <strong>{dedge.minStayRestriction} nuit(s)</strong> est actuellement transmis aux canaux de distribution OTA.
                </p>
              </div>
            </div>
          )}

          {/* TAB 4: ÉVÉNEMENTS DÉTECTÉS */}
          {activeSubTab === 'events' && (
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <h4 className="text-xs font-bold text-slate-900 dark:text-slate-100 uppercase tracking-wider">
                  Événements Détectés ({dayEvents.length})
                </h4>
                <span className="text-xs text-slate-500 dark:text-slate-400">
                  Affluence cumulée : {totalPax.toLocaleString('fr-FR')} personnes
                </span>
              </div>

              {dayEvents.length === 0 ? (
                <div className="bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-800 rounded-2xl p-6 text-center text-xs text-slate-500 dark:text-slate-400">
                  Aucun événement d&apos;envergure répertorié à cette date. La demande repose sur les flux réguliers d&apos;affaires ou de loisirs.
                </div>
              ) : (
                <div className="space-y-2.5">
                  {dayEvents.map((ev) => {
                    const impact = getImpactColorClasses(ev.impactLevel);
                    return (
                      <div
                        key={ev.id}
                        className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:border-violet-300 dark:hover:border-violet-600/70 rounded-2xl p-4 transition-all shadow-2xs space-y-2"
                      >
                        <div className="flex items-start justify-between gap-3">
                          <div>
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${impact.badgeBg}`}>
                                {ev.impactLevel}
                              </span>
                              <span className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                                {getCategoryLabel(ev.category)}
                              </span>
                              <span className="text-slate-300">·</span>
                              <span className="text-xs text-slate-600 dark:text-slate-400 font-medium">{ev.venueName}</span>
                            </div>
                            <h5 className="font-bold text-slate-900 dark:text-slate-100 text-sm mt-1">{ev.title}</h5>
                            <p className="text-xs text-slate-500 dark:text-slate-400">
                              {ev.expectedAttendance.toLocaleString('fr-FR')} participants attendus · {ev.internationalRatioPercent}% internationaux
                            </p>
                          </div>

                          <div className="text-right shrink-0">
                            <div className="text-xl font-black text-slate-900 dark:text-slate-100">{ev.scoreBreakdown.finalRMScore}</div>
                            <div className="text-[10px] text-slate-400 font-semibold uppercase">Score RM</div>
                          </div>
                        </div>

                        <div className="pt-2 border-t border-slate-100 dark:border-slate-800/80 flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
                          <span className="text-[11px]">Source officielle : {ev.sources?.[0] || 'Vérifié'}</span>
                          <button
                            onClick={() => {
                              onClose();
                              onSelectEvent(ev);
                            }}
                            className="text-xs font-bold text-violet-600 dark:text-violet-400 hover:text-violet-800 dark:hover:text-violet-200 flex items-center gap-1 cursor-pointer"
                          >
                            <span>Consulter la fiche complète</span>
                            <ArrowRight className="w-3 h-3" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
