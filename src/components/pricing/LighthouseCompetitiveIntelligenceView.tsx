/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 * 
 * MODULE VEILLE CONCURRENTIELLE & ANALYSE LIGHTHOUSE RATE INSIGHT
 * Flowtym RMS — Analyse de la demande, veille compset et évolutions tarifaires
 * Intégration complète des 5 onglets Lighthouse :
 * 1. Aperçu
 * 2. Tarifs
 * 3. vs. Hier
 * 4. vs. 3 jours
 * 5. vs. 7 jours
 */

import React, { useState, useMemo, useRef, useEffect } from 'react';
import {
  TrendingUp,
  Download,
  Upload,
  Calendar,
  AlertTriangle,
  CheckCircle2,
  Sliders,
  DollarSign,
  Building2,
  Users,
  Clock,
  Sparkles,
  ArrowUpRight,
  ArrowDownRight,
  Filter,
  Search,
  ChevronDown,
  ChevronUp,
  Info,
  X,
  FileSpreadsheet,
  Activity,
  Layers,
  ShieldAlert,
  ShieldCheck,
  Check,
  RotateCcw,
  SlidersHorizontal,
  Flame,
  ArrowRight,
  BarChart3,
  LineChart as LineChartIcon,
} from 'lucide-react';
import {
  ResponsiveContainer,
  ComposedChart,
  Line,
  Bar,
  Area,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip as RechartsTooltip,
  Legend,
} from 'recharts';
import {
  LighthouseDailyItem,
  LighthouseExtractionDataset,
  MarketDemandThresholds,
  DEFAULT_DEMAND_THRESHOLDS,
  exportLighthouseWorkbookToXLSX,
  parseLighthouseExcelFile,
  getDemandColor,
  getDemandLevelFromIndex,
  LighthouseAIRecoveryAlert,
  resolveActiveLighthouseDatasets,
  saveImportedLighthouseDataset,
  clearImportedLighthouseDatasets,
} from '../../services/lighthouseAnalysisEngine';
import { recalculateHotelRateIntelligence } from '../../services/rateIntelligenceService';
import { upsertLighthouseBatchToSupabase } from '../../services/supabaseDataService';
import {
  getAllCentralizedCompetitiveSummaries,
  getCompetitiveBatches,
  CentralizedDayMarketSummary,
  EvolutionHorizon,
  RateEvolutionMetric,
} from '../../services/competitiveRateRepository';
import { refreshPlanningRecommendationsFromRM } from '../../services/ratePlanningSyncService';
import { Hotel } from '../../types';
import { useTheme } from '../../contexts/ThemeContext';
import { getTodayIsoDate } from '../../utils/eventFilterUtils';

interface LighthouseCompetitiveIntelligenceViewProps {
  hotel?: Hotel;
  configVersion?: number;
  onShowToast: (msg: string) => void;
  onApplyRecommendationToRMS?: (dateStr: string, rate: number, reason: string) => void;
}

export type LighthouseSortOption =
  | 'date_asc'
  | 'date_desc'
  | 'price_asc'
  | 'price_desc'
  | 'highest_hike_1d'
  | 'highest_drop_1d'
  | 'highest_evo_7d'
  | 'demand_desc';

export const LighthouseCompetitiveIntelligenceView: React.FC<LighthouseCompetitiveIntelligenceViewProps> = ({
  hotel,
  configVersion = 0,
  onShowToast,
  onApplyRecommendationToRMS,
}) => {
  const { chartTokens, isDark } = useTheme();
  const targetHotelId = hotel?.id || 'hotel-opera';
  const todayStr = useMemo(() => getTodayIsoDate(), []);

  // Extraction Dataset State (100 % données réelles : import local ou base centralisée/Supabase, zéro démo)
  const initialResolved = useMemo(
    () => resolveActiveLighthouseDatasets(hotel, DEFAULT_DEMAND_THRESHOLDS),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [targetHotelId]
  );
  const [extractionsHistory, setExtractionsHistory] = useState<LighthouseExtractionDataset[]>(
    () => initialResolved.history
  );
  const [dataset, setDataset] = useState<LighthouseExtractionDataset | null>(() => initialResolved.active);
  const [selectedExtractionId, setSelectedExtractionId] = useState<string>(
    () => initialResolved.active?.metadata.id || ''
  );

  // Flowtym Configurable Demand Thresholds
  const [thresholds, setThresholds] = useState<MarketDemandThresholds>(DEFAULT_DEMAND_THRESHOLDS);
  const [isThresholdModalOpen, setIsThresholdModalOpen] = useState(false);

  // Active View Mode: 'table_compset' | 'positioning' | 'dashboard' | 'ai_recommendations'
  const [activeSubTab, setActiveSubTab] = useState<'dashboard' | 'table_compset' | 'positioning' | 'ai_recommendations'>('table_compset');

  // Chart view selection
  const [activeChartType, setActiveChartType] = useState<'demand' | 'medians_compare' | 'all_competitors' | 'evolutions'>('medians_compare');

  // Filters & Sorting (start date auto-aligns to imported date range if uploaded data starts before today)
  const [startDateFilter, setStartDateFilter] = useState<string>(() => {
    const active = initialResolved.active;
    if (active && active.records.length > 0) {
      return active.records[0].dateStr;
    }
    return todayStr;
  });
  const [includePastDates, setIncludePastDates] = useState<boolean>(() => {
    const active = initialResolved.active;
    return Boolean(active && active.records.length > 0 && active.records[0].dateStr < todayStr);
  });
  const [searchQuery, setSearchQuery] = useState('');
  const [sortBy, setSortBy] = useState<LighthouseSortOption>('date_asc');
  const [demandFilter, setDemandFilter] = useState<string>('all');
  const [selectedHorizon, setSelectedHorizon] = useState<'all_5' | EvolutionHorizon>('all_5');
  const [centralSummariesMap, setCentralSummariesMap] = useState<Map<string, CentralizedDayMarketSummary>>(() => {
    const list = getAllCentralizedCompetitiveSummaries(targetHotelId);
    return new Map(list.map((s) => [s.dateStr, s]));
  });
  const [centralBatchesCount, setCentralBatchesCount] = useState<number>(() => getCompetitiveBatches(targetHotelId).length);

  const syncFromStore = (focusImported: boolean = false, activeThresholds: MarketDemandThresholds = thresholds) => {
    const resolved = resolveActiveLighthouseDatasets(hotel, activeThresholds);
    setExtractionsHistory(resolved.history);
    setDataset(resolved.active);
    setSelectedExtractionId(resolved.active?.metadata.id || '');
    const list = getAllCentralizedCompetitiveSummaries(targetHotelId);
    setCentralSummariesMap(new Map(list.map((s) => [s.dateStr, s])));
    setCentralBatchesCount(getCompetitiveBatches(targetHotelId).length);
    if (resolved.active && resolved.active.records.length > 0) {
      const firstDate = resolved.active.records[0].dateStr;
      if (focusImported || !dataset) {
        setStartDateFilter(firstDate);
        setIncludePastDates(firstDate < todayStr);
      }
    }
  };

  useEffect(() => {
    syncFromStore(true, thresholds);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [targetHotelId, configVersion]);

  useEffect(() => {
    const handleExternalUpdate = (e: Event) => {
      const detail = (e as CustomEvent)?.detail;
      if (
        !detail ||
        (detail.hotelId === targetHotelId &&
          (detail.domain === 'lighthouse' || detail.domain === 'compset' || detail.domain === 'supabase_sync'))
      ) {
        syncFromStore(true);
      }
    };
    window.addEventListener('flowtym:rms-data-updated', handleExternalUpdate);
    return () => window.removeEventListener('flowtym:rms-data-updated', handleExternalUpdate);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [targetHotelId]);

  // Drag & drop upload state
  const [isUploading, setIsUploading] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Selected date for deep drilldown modal
  const [inspectedRecord, setInspectedRecord] = useState<LighthouseDailyItem | null>(null);

  // Export current dataset to real 5-sheets XLSX
  const handleDownloadXLSX = () => {
    if (!dataset) {
      onShowToast('Aucune donnée importée à exporter.');
      return;
    }
    try {
      const u8array = exportLighthouseWorkbookToXLSX(dataset);
      const blob = new Blob([u8array.buffer as ArrayBuffer], {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = dataset.metadata.fileName || 'lighthouse_export.xlsx';
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
      onShowToast(`Export Lighthouse téléchargé : ${dataset.metadata.fileName}`);
    } catch (err) {
      console.error(err);
      onShowToast("Erreur lors de la génération du fichier Excel");
    }
  };

  // Upload handler for real Lighthouse Excel/CSV file
  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setIsUploading(true);
    const reader = new FileReader();
    reader.onload = (event) => {
      try {
        const buffer = event.target?.result as ArrayBuffer;
        const parsed = parseLighthouseExcelFile(buffer, file.name, hotel);

        saveImportedLighthouseDataset(targetHotelId, parsed);
        if (hotel) {
          recalculateHotelRateIntelligence(hotel);
          refreshPlanningRecommendationsFromRM(hotel);
        }
        void upsertLighthouseBatchToSupabase(targetHotelId, parsed);

        const resolved = resolveActiveLighthouseDatasets(hotel, thresholds);
        setExtractionsHistory(resolved.history);
        const activeDs = resolved.active || parsed;
        setDataset(activeDs);
        setSelectedExtractionId(activeDs.metadata.id);
        const list = getAllCentralizedCompetitiveSummaries(targetHotelId);
        setCentralSummariesMap(new Map(list.map((s) => [s.dateStr, s])));
        setCentralBatchesCount(getCompetitiveBatches(targetHotelId).length);

        if (activeDs.records.length > 0) {
          const firstDate = activeDs.records[0].dateStr;
          setStartDateFilter(firstDate);
          setIncludePastDates(firstDate < todayStr);
        }

        setIsUploading(false);
        onShowToast(
          `✓ Fichier "${file.name}" historisé dans la base centrale (${parsed.records.length} dates propagées dans Pricing Intelligent & Planning)`
        );
      } catch (err: any) {
        setIsUploading(false);
        console.error(err);
        onShowToast(`Erreur d'import : ${err.message || 'Structure de fichier non reconnue'}`);
      } finally {
        if (fileInputRef.current) fileInputRef.current.value = '';
      }
    };
    reader.onerror = () => {
      setIsUploading(false);
      onShowToast("Erreur lors de la lecture du fichier");
    };
    reader.readAsArrayBuffer(file);
  };

  const handleClearImportedData = () => {
    clearImportedLighthouseDatasets(targetHotelId);
    if (hotel) {
      recalculateHotelRateIntelligence(hotel);
      refreshPlanningRecommendationsFromRM(hotel);
    }
    setExtractionsHistory([]);
    setDataset(null);
    setSelectedExtractionId('');
    setCentralSummariesMap(new Map());
    setCentralBatchesCount(0);
    setIncludePastDates(false);
    setStartDateFilter(todayStr);
    onShowToast('Données concurrentielles supprimées : importez un fichier Lighthouse pour relancer l’analyse');
  };

  // Switch between historical extractions
  const handleSelectExtraction = (id: string) => {
    const found = extractionsHistory.find((x) => x.metadata.id === id);
    if (found) {
      setDataset(found);
      setSelectedExtractionId(id);
      if (found.records.length > 0) {
        const firstDate = found.records[0].dateStr;
        setStartDateFilter(firstDate);
        setIncludePastDates(firstDate < todayStr);
      }
      onShowToast(`Extraction active : ${found.metadata.fileName} (${found.metadata.extractedAt})`);
    }
  };

  const effectiveMinDate = useMemo(() => {
    if (includePastDates) return startDateFilter || '';
    return startDateFilter && startDateFilter > todayStr ? startDateFilter : todayStr;
  }, [includePastDates, startDateFilter, todayStr]);

  // Liste complète et stable des concurrents présents dans le jeu de données réel actif
  const competitorColumns = useMemo(() => {
    if (!dataset) return [] as Array<{ id: string; name: string }>;
    const seen = new Map<string, { id: string; name: string }>();
    for (const rec of dataset.records) {
      for (const comp of rec.competitors) {
        const k = comp.name.toLowerCase();
        if (!seen.has(k)) {
          seen.set(k, { id: comp.id, name: comp.name });
        }
      }
    }
    return Array.from(seen.values());
  }, [dataset]);

  // Scope records to effectiveMinDate
  const scopedRecords = useMemo(() => {
    if (!dataset) return [];
    return dataset.records.filter((rec) => !effectiveMinDate || rec.dateStr >= effectiveMinDate);
  }, [dataset, effectiveMinDate]);

  // Filtered & Sorted Records
  const filteredRecords = useMemo(() => {
    let list = scopedRecords.filter((rec) => {
      // Search
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        const matchDate = rec.dateStr.includes(q);
        const matchDay = rec.dayOfWeek.toLowerCase().includes(q);
        const matchComp = rec.competitors.some((c) => c.name.toLowerCase().includes(q));
        if (!matchDate && !matchDay && !matchComp) return false;
      }

      // Demand Level Filter
      if (demandFilter !== 'all' && rec.demandLevel !== demandFilter) {
        return false;
      }

      return true;
    });

    // Sorting
    list = [...list].sort((a, b) => {
      switch (sortBy) {
        case 'date_asc':
          return a.dateStr.localeCompare(b.dateStr);
        case 'date_desc':
          return b.dateStr.localeCompare(a.dateStr);
        case 'price_asc':
          return (a.folkestone.rate ?? 9999) - (b.folkestone.rate ?? 9999);
        case 'price_desc':
          return (b.folkestone.rate ?? 0) - (a.folkestone.rate ?? 0);
        case 'highest_hike_1d':
          return (b.folkestone.evolution1d ?? 0) - (a.folkestone.evolution1d ?? 0);
        case 'highest_drop_1d':
          return (a.folkestone.evolution1d ?? 0) - (b.folkestone.evolution1d ?? 0);
        case 'highest_evo_7d':
          return (b.folkestone.evolution7d ?? 0) - (a.folkestone.evolution7d ?? 0);
        case 'demand_desc':
          return b.demandIndex - a.demandIndex;
        default:
          return 0;
      }
    });

    return list;
  }, [scopedRecords, searchQuery, demandFilter, sortBy]);

  // Overall Market Summary (Section 6 — 100 % données réelles, zéro valeur fictive par défaut)
  const marketSummary = useMemo(() => {
    if (scopedRecords.length === 0) return null;

    const demandRows = scopedRecords.filter(
      (r) => r.demandIndexFromFile !== null && r.demandIndexFromFile !== undefined
    );
    const demandSourceRows = demandRows.length > 0 ? demandRows : scopedRecords.filter((r) => r.demandIndex > 0);
    const avgDemand =
      demandSourceRows.length > 0
        ? Math.round(
            (demandSourceRows.reduce((acc, r) => acc + (r.demandIndexFromFile ?? r.demandIndex), 0) /
              demandSourceRows.length) *
              10
          ) / 10
        : null;
    const ev1dList = scopedRecords.map((r) => r.demandEvolution1d).filter((v): v is number => v !== null);
    const ev7dList = scopedRecords.map((r) => r.demandEvolution7d).filter((v): v is number => v !== null);
    const avgDemandEvo1d = ev1dList.length > 0 ? Math.round((ev1dList.reduce((a, b) => a + b, 0) / ev1dList.length) * 10) / 10 : null;
    const avgDemandEvo7d = ev7dList.length > 0 ? Math.round((ev7dList.reduce((a, b) => a + b, 0) / ev7dList.length) * 10) / 10 : null;

    const availableFolkestone = scopedRecords.filter((r) => r.folkestone.rate !== null && r.folkestone.rate > 0);
    const avgFolkestone =
      availableFolkestone.length > 0
        ? Math.round(
            availableFolkestone.reduce((acc, r) => acc + (r.folkestone.rate as number), 0) /
              availableFolkestone.length
          )
        : null;

    const lhMedians = scopedRecords.filter((r) => r.lighthouseMedianEur > 0);
    const avgLhMedian =
      lhMedians.length > 0
        ? Math.round(lhMedians.reduce((acc, r) => acc + r.lighthouseMedianEur, 0) / lhMedians.length)
        : null;

    const ftMedians = scopedRecords.filter((r) => r.flowtymMedianEur > 0);
    const avgFtMedian =
      ftMedians.length > 0
        ? Math.round(ftMedians.reduce((acc, r) => acc + r.flowtymMedianEur, 0) / ftMedians.length)
        : null;

    const totalSoldOutEvents = scopedRecords.reduce((acc, r) => acc + r.totalSoldOutHotels, 0);

    const allAiAlerts: LighthouseAIRecoveryAlert[] = [];
    scopedRecords.forEach((r) => {
      allAiAlerts.push(...r.aiAlerts);
    });

    // Count velocity 24h & 7d
    const totalHikes1d = scopedRecords.reduce((acc, r) => acc + r.increasedCount1d, 0);
    const totalDrops1d = scopedRecords.reduce((acc, r) => acc + r.decreasedCount1d, 0);
    const totalStables1d = scopedRecords.reduce((acc, r) => acc + r.stableCount1d, 0);

    const validMins = scopedRecords.map((r) => r.minCompRate).filter((v): v is number => v !== null);
    const validMaxs = scopedRecords.map((r) => r.maxCompRate).filter((v): v is number => v !== null);
    const avgMinRate = validMins.length > 0 ? Math.round(validMins.reduce((a, b) => a + b, 0) / validMins.length) : null;
    const avgMaxRate = validMaxs.length > 0 ? Math.round(validMaxs.reduce((a, b) => a + b, 0) / validMaxs.length) : null;

    const rankedRows = scopedRecords.filter((r) => r.folkestone.rank !== null);
    const avgRank =
      rankedRows.length > 0
        ? (rankedRows.reduce((acc, r) => acc + (r.folkestone.rank as number), 0) / rankedRows.length).toFixed(1)
        : '—';
    const avgTotalAvail =
      rankedRows.length > 0
        ? Math.round(rankedRows.reduce((acc, r) => acc + r.totalAvailableHotels, 0) / rankedRows.length)
        : 0;

    let topIncrease7d = null as { hotelName: string; amount: number } | null;
    for (const r of scopedRecords) {
      if (r.maxIncrease7d && (!topIncrease7d || r.maxIncrease7d.amount > topIncrease7d.amount)) {
        topIncrease7d = r.maxIncrease7d;
      }
    }

    return {
      avgDemand,
      avgDemandEvo1d,
      avgDemandEvo7d,
      avgFolkestone,
      avgLhMedian,
      avgFtMedian,
      gapBetweenMedians: avgFtMedian !== null && avgLhMedian !== null ? avgFtMedian - avgLhMedian : null,
      gapFolkestoneVsMedian: avgFolkestone !== null && avgFtMedian !== null ? avgFolkestone - avgFtMedian : null,
      totalSoldOutEvents,
      allAiAlerts,
      totalHikes1d,
      totalDrops1d,
      totalStables1d,
      avgMinRate,
      avgMaxRate,
      avgRank,
      avgTotalAvail,
      topIncrease7d,
    };
  }, [scopedRecords]);

  // Chart preparation data (exclusivement données réelles)
  const chartData = useMemo(() => {
    return scopedRecords.slice(0, 30).map((r) => {
      const entry: any = {
        dateStr: r.dateStr.slice(5),
        fullDate: r.dateStr,
        dayOfWeek: r.dayOfWeek,
        demandIndex: r.demandIndexFromFile ?? r.demandIndex,
        folkestoneRate: r.folkestone.rate,
        lighthouseMedian: r.lighthouseMedianEur > 0 ? r.lighthouseMedianEur : null,
        flowtymMedian: r.flowtymMedianEur > 0 ? r.flowtymMedianEur : null,
        minCompRate: r.minCompRate,
        maxCompRate: r.maxCompRate,
        evo1d: r.folkestone.evolution1d,
        evo7d: r.folkestone.evolution7d,
      };

      r.competitors.forEach((c) => {
        entry[c.name] = c.status === 'disponible' ? c.rate : null;
      });

      return entry;
    });
  }, [scopedRecords]);

  if (!dataset) {
    return (
      <div className="space-y-6 animate-in fade-in duration-200">
        <div className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200/90 dark:border-slate-800 p-8 shadow-2xs text-center space-y-4">
          <div className="w-12 h-12 rounded-2xl bg-violet-100 dark:bg-violet-950/60 text-violet-700 dark:text-violet-300 flex items-center justify-center mx-auto">
            <FileSpreadsheet className="w-6 h-6" />
          </div>
          <div className="space-y-1 max-w-xl mx-auto">
            <h2 className="text-lg font-black tracking-tight text-slate-900 dark:text-slate-100">
              Aucune donnée concurrentielle Lighthouse importée
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
              Les données de démonstration sont désactivées afin de garantir une analyse 100 % réelle. Importez votre export Excel ou CSV Lighthouse pour alimenter le tableau de veille concurrentielle, le positionnement face aux médianes, le tableau de bord synthétique et les courbes.
            </p>
          </div>
          <div className="flex items-center justify-center gap-3 pt-1">
            <label className="px-4 py-2.5 bg-violet-600 hover:bg-violet-700 text-white rounded-xl text-xs font-bold flex items-center gap-2 transition-all shadow-xs cursor-pointer">
              <Upload className="w-4 h-4" />
              <span>{isUploading ? 'Analyse en cours...' : 'Importer un fichier Excel / CSV Lighthouse'}</span>
              <input
                ref={fileInputRef}
                type="file"
                accept=".xlsx,.xls,.csv"
                onChange={handleFileUpload}
                disabled={isUploading}
                className="hidden"
              />
            </label>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6 animate-in fade-in duration-200">
      {/* Top Banner: Parameters, File Metadata & Actions */}
      <div className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200/90 dark:border-slate-800 p-5 shadow-2xs space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 border-b border-slate-100 dark:border-slate-800/80 pb-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2.5">
              <span className="w-9 h-9 rounded-2xl bg-violet-600 text-white flex items-center justify-center shadow-2xs">
                <TrendingUp className="w-5 h-5" />
              </span>
              <div>
                <div className="flex items-center gap-2 flex-wrap">
                  <h2 className="text-lg font-black tracking-tight text-slate-900 dark:text-slate-100">
                    Lighthouse Rate Insight — Veille Concurrentielle & Demande Marché
                  </h2>
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-black uppercase tracking-wider bg-emerald-100 dark:bg-emerald-900/40 text-emerald-800 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800/70">
                    Import Réel Actif ({dataset.records.length} dates)
                  </span>
                </div>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Source active : <strong>{dataset.metadata.fileName}</strong> · Évolutions J-1 / J-3 / J-7 / J-14 / J-30 &amp; médianes compset
                  {centralBatchesCount > 0 ? ` · ${centralBatchesCount} relevé(s) historisé(s)` : ''}
                </p>
              </div>
            </div>
          </div>

          {/* Action buttons */}
          <div className="flex flex-wrap items-center gap-2">
            {/* Version / Extractions Selector */}
            {extractionsHistory.length > 0 && (
              <div className="relative">
                <select
                  value={selectedExtractionId}
                  onChange={(e) => handleSelectExtraction(e.target.value)}
                  className="bg-slate-50 dark:bg-slate-800/60 hover:bg-slate-100 dark:hover:bg-slate-800 border border-slate-200 dark:border-slate-800 rounded-xl px-3 py-2 text-xs font-semibold text-slate-800 dark:text-slate-200 pr-7 focus:outline-hidden cursor-pointer"
                  title="Basculer entre les extractions Lighthouse importées"
                >
                  {extractionsHistory.map((ext) => (
                    <option key={ext.metadata.id} value={ext.metadata.id}>
                      ✓ {ext.metadata.fileName} ({ext.metadata.extractedAt})
                    </option>
                  ))}
                </select>
              </div>
            )}

            <button
              type="button"
              onClick={handleClearImportedData}
              className="px-3 py-2 bg-white dark:bg-slate-900 hover:bg-rose-50 dark:hover:bg-rose-950/30 text-slate-700 dark:text-slate-300 hover:text-rose-700 dark:hover:text-rose-300 border border-slate-200 dark:border-slate-800 rounded-xl text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer"
              title="Supprimer les relevés importés de cet établissement"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Vider les imports</span>
            </button>

            {/* Threshold Settings Modal Trigger */}
            <button
              type="button"
              onClick={() => setIsThresholdModalOpen(true)}
              className="px-3 py-2 bg-slate-50 dark:bg-slate-800/60 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-800 rounded-xl text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer"
              title="Configurer les seuils d'analyse de la demande Flowtym (Faible, Modérée, Forte, Très forte)"
            >
              <SlidersHorizontal className="w-3.5 h-3.5 text-violet-600 dark:text-violet-400" />
              <span>Seuils Flowtym</span>
            </button>

            {/* Export Official 5-sheet XLSX */}
            <button
              type="button"
              onClick={handleDownloadXLSX}
              className="px-3.5 py-2 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800/80 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-800 rounded-xl text-xs font-bold flex items-center gap-1.5 transition-all shadow-2xs cursor-pointer"
              title="Télécharger l'export Excel original complet à 5 onglets"
            >
              <Download className="w-3.5 h-3.5 text-slate-600 dark:text-slate-400" />
              <span>Télécharger .XLSX</span>
            </button>

            {/* Upload real XLSX button */}
            <label className="px-4 py-2 bg-violet-600 hover:bg-violet-700 text-white rounded-xl text-xs font-bold flex items-center gap-1.5 transition-all shadow-xs cursor-pointer">
              <Upload className="w-3.5 h-3.5" />
              <span>{isUploading ? 'Analyse...' : 'Importer Excel Lighthouse'}</span>
              <input
                ref={fileInputRef}
                type="file"
                accept=".xlsx,.xls,.csv"
                onChange={handleFileUpload}
                disabled={isUploading}
                className="hidden"
              />
            </label>
          </div>
        </div>

        {/* Search Parameters Strip matching Lighthouse export */}
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-6 gap-2 text-xs">
          <div className="bg-slate-50 dark:bg-slate-800/60 border border-slate-200/70 dark:border-slate-800/70 p-2.5 rounded-xl">
            <span className="text-[10px] uppercase font-bold text-slate-400 block">Hôtel Référence</span>
            <strong className="text-violet-700 dark:text-violet-300 font-bold truncate block">{dataset.metadata.referenceHotel}</strong>
          </div>
          <div className="bg-slate-50 dark:bg-slate-800/60 border border-slate-200/70 dark:border-slate-800/70 p-2.5 rounded-xl">
            <span className="text-[10px] uppercase font-bold text-slate-400 block">Source de Veille</span>
            <strong className="text-slate-800 dark:text-slate-200 font-bold block">{dataset.metadata.sourceChannel}</strong>
          </div>
          <div className="bg-slate-50 dark:bg-slate-800/60 border border-slate-200/70 dark:border-slate-800/70 p-2.5 rounded-xl">
            <span className="text-[10px] uppercase font-bold text-slate-400 block">Devise / Séjour</span>
            <strong className="text-slate-800 dark:text-slate-200 font-bold block">{dataset.metadata.currency} · {dataset.metadata.los}</strong>
          </div>
          <div className="bg-slate-50 dark:bg-slate-800/60 border border-slate-200/70 dark:border-slate-800/70 p-2.5 rounded-xl">
            <span className="text-[10px] uppercase font-bold text-slate-400 block">Occupation</span>
            <strong className="text-slate-800 dark:text-slate-200 font-bold block">{dataset.metadata.occupancy}</strong>
          </div>
          <div className="bg-slate-50 dark:bg-slate-800/60 border border-slate-200/70 dark:border-slate-800/70 p-2.5 rounded-xl">
            <span className="text-[10px] uppercase font-bold text-slate-400 block">Compset de Référence</span>
            <strong className="text-slate-800 dark:text-slate-200 font-bold block tabular-nums">
              {dataset.metadata.compsetName} ({competitorColumns.length} hôtels)
            </strong>
          </div>
          <div className="bg-slate-50 dark:bg-slate-800/60 border border-slate-200/70 dark:border-slate-800/70 p-2.5 rounded-xl">
            <span className="text-[10px] uppercase font-bold text-slate-400 block">Horizon Analysé</span>
            <strong className="text-slate-800 dark:text-slate-200 font-bold block tabular-nums">{scopedRecords.length} dates (dès {effectiveMinDate})</strong>
          </div>
        </div>
      </div>

      {/* Sub-Tabs: Navigation between Views */}
      <div className="flex items-center justify-between gap-3 border-b border-slate-200 dark:border-slate-800 pb-2">
        <div className="flex items-center gap-1.5 overflow-x-auto">
          <button
            type="button"
            onClick={() => setActiveSubTab('table_compset')}
            className={`px-3.5 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer flex items-center gap-2 whitespace-nowrap shrink-0 ${
              activeSubTab === 'table_compset'
                ? 'bg-violet-600 text-white shadow-xs'
                : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 border border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800/80'
            }`}
          >
            <Layers className="w-3.5 h-3.5" />
            <span>1. Tableau de Veille Concurrentielle & Évolutions</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveSubTab('positioning')}
            className={`px-3.5 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer flex items-center gap-2 whitespace-nowrap shrink-0 ${
              activeSubTab === 'positioning'
                ? 'bg-violet-600 text-white shadow-xs'
                : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 border border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800/80'
            }`}
          >
            <Building2 className="w-3.5 h-3.5" />
            <span>2. Positionnement {dataset.metadata.referenceHotel} vs. Médianes</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveSubTab('dashboard')}
            className={`px-3.5 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer flex items-center gap-2 ${
              activeSubTab === 'dashboard'
                ? 'bg-violet-600 text-white shadow-xs'
                : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 border border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800/80'
            }`}
          >
            <BarChart3 className="w-3.5 h-3.5" />
            <span>3. Tableau de Bord Synthétique & Courbes</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveSubTab('ai_recommendations')}
            className={`px-3.5 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer flex items-center gap-2 relative ${
              activeSubTab === 'ai_recommendations'
                ? 'bg-amber-600 text-white shadow-xs'
                : 'bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-800/70 hover:bg-amber-100 dark:hover:bg-amber-900/50'
            }`}
          >
            <Sparkles className="w-3.5 h-3.5 text-amber-500" />
            <span>4. Recommandations IA ({marketSummary?.allAiAlerts.length ?? 0})</span>
            {(marketSummary?.allAiAlerts.length ?? 0) > 0 && (
              <span className="w-2 h-2 rounded-full bg-rose-500" />
            )}
          </button>
        </div>

        <span className="text-[11px] text-slate-400 hidden md:inline">
          Organisé par date de séjour · Source Booking.com
        </span>
      </div>

      {/* VIEW 1: TABLEAU DE VEILLE CONCURRENTIELLE & ÉVOLUTIONS (SECTION 4) */}
      {activeSubTab === 'table_compset' && (
        <div className="space-y-4">
          {/* Controls & Filter Bar */}
          <div className="bg-white dark:bg-slate-900 p-4 rounded-2xl border border-slate-200/90 dark:border-slate-800 shadow-2xs flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-3 flex-1 min-w-[280px]">
              <div className="relative flex-1 min-w-[180px] max-w-md">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  placeholder={`Filtrer par date (ex: ${todayStr}) ou concurrent...`}
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className="w-full pl-9 pr-3 py-1.5 text-xs bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-800 rounded-xl focus:outline-hidden focus:border-violet-400"
                />
              </div>

              <div className="flex items-center gap-1.5 bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-800 rounded-xl px-2.5 py-1 text-xs">
                <span className="text-slate-500 dark:text-slate-400 font-semibold">Dès :</span>
                <input
                  type="date"
                  value={startDateFilter}
                  onChange={(e) => {
                    const v = e.target.value;
                    if (!v) return;
                    setIncludePastDates(v < todayStr);
                    setStartDateFilter(v);
                  }}
                  className="bg-transparent font-semibold text-slate-800 dark:text-slate-200 focus:outline-hidden cursor-pointer"
                />
                {startDateFilter !== todayStr && (
                  <button
                    type="button"
                    onClick={() => {
                      setIncludePastDates(false);
                      setStartDateFilter(todayStr);
                    }}
                    className="text-[11px] font-bold text-violet-600 dark:text-violet-400 hover:underline cursor-pointer"
                  >
                    Aujourd&apos;hui
                  </button>
                )}
              </div>

              {/* Demand level filter */}
              <select
                value={demandFilter}
                onChange={(e) => setDemandFilter(e.target.value)}
                className="bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-800 rounded-xl px-2.5 py-1.5 text-xs text-slate-700 dark:text-slate-300 cursor-pointer"
              >
                <option value="all">Toutes demandes</option>
                <option value="faible">Faible (Vert)</option>
                <option value="moderee">Modérée (Jaune)</option>
                <option value="forte">Forte (Orange)</option>
                <option value="tres_forte">Très forte (Rouge)</option>
              </select>
            </div>

            {/* Horizon & Sorting */}
            <div className="flex flex-wrap items-center gap-2">
              <div className="flex items-center bg-slate-100 dark:bg-slate-800 p-0.5 rounded-xl text-[11px] font-semibold">
                {(['all_5', '1d', '3d', '7d', '14d', '30d'] as const).map((h) => (
                  <button
                    key={h}
                    type="button"
                    onClick={() => setSelectedHorizon(h)}
                    className={`px-2 py-1 rounded-lg transition-colors cursor-pointer ${
                      selectedHorizon === h
                        ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-2xs font-bold'
                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                    }`}
                  >
                    {h === 'all_5' ? '5 horizons' : `vs J-${h.replace('d', '')}`}
                  </button>
                ))}
              </div>
              <span className="text-xs text-slate-500 dark:text-slate-400">Trier par :</span>
              <select
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as LighthouseSortOption)}
                className="bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-800 rounded-xl px-3 py-1.5 text-xs font-semibold text-slate-800 dark:text-slate-200 cursor-pointer"
              >
                <option value="date_asc">Date chronologique</option>
                <option value="price_asc">Du moins cher au plus cher</option>
                <option value="price_desc">Du plus cher au moins cher</option>
                <option value="highest_hike_1d">Plus forte hausse (vs. Hier)</option>
                <option value="highest_drop_1d">Plus forte baisse (vs. Hier)</option>
                <option value="highest_evo_7d">Plus forte évolution sur 7 jours</option>
                <option value="demand_desc">Demande marché décroissante</option>
              </select>
            </div>
          </div>

          {/* Quick Legend for Color Coding */}
          <div className="flex flex-wrap items-center justify-between text-[11px] text-slate-500 dark:text-slate-400 bg-slate-50/80 dark:bg-slate-800/60 px-4 py-2 rounded-xl border border-slate-200/60 dark:border-slate-800/70">
            <div className="flex items-center gap-4">
              <span className="font-bold text-slate-700 dark:text-slate-300">Code Couleur Évolutions :</span>
              <span className="flex items-center gap-1 text-emerald-700 dark:text-emerald-300 font-semibold">
                <span className="w-2 h-2 rounded-full bg-emerald-500" />
                Hausse des prix (+X€)
              </span>
              <span className="flex items-center gap-1 text-rose-700 dark:text-rose-300 font-semibold">
                <span className="w-2 h-2 rounded-full bg-rose-500" />
                Baisse des prix (-X€)
              </span>
              <span className="flex items-center gap-1 text-slate-500 dark:text-slate-400 font-semibold">
                <span className="w-2 h-2 rounded-full bg-slate-400" />
                Stabilité (0€)
              </span>
              <span className="flex items-center gap-1 text-amber-700 dark:text-amber-300 font-semibold">
                <span className="w-2 h-2 rounded-full bg-amber-500" />
                Statut spécifique (Épuisé / LOS2 / 1 pax)
              </span>
            </div>

            <span className="text-slate-400 italic">
              Valeur absente = Non disponible (jamais remplacée par 0€)
            </span>
          </div>

          {/* Table Container */}
          <div className="overflow-x-auto bg-white dark:bg-slate-900 rounded-3xl border border-slate-200/90 dark:border-slate-800 shadow-2xs">
            <table className="w-full text-left text-xs border-collapse">
              <thead>
                <tr className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-400 font-bold uppercase text-[10px] tracking-wider">
                  <th className="py-3 px-3.5 sticky left-0 bg-slate-50 dark:bg-slate-800/60 z-10 w-32">Date & Jour</th>
                  <th className="py-3 px-3 text-center w-28">Demande Marché</th>
                  <th className="py-3 px-3.5 bg-violet-50/90 dark:bg-violet-950/45 text-violet-900 dark:text-violet-200 border-x border-violet-200 dark:border-violet-800/70 text-center w-48">
                    {dataset.metadata.referenceHotel} (Réf)
                  </th>
                  {competitorColumns.map((comp) => (
                    <th key={comp.name} className="py-3 px-3 text-center min-w-[165px]">
                      {comp.name}
                    </th>
                  ))}
                  <th className="py-3 px-3 text-center w-24">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                {filteredRecords.map((record) => {
                  const demColor = getDemandColor(record.demandLevel);
                  return (
                    <tr key={record.id} className="hover:bg-slate-50/80 dark:hover:bg-slate-800/70 transition-colors">
                      {/* Date & Jour */}
                      <td className="py-3 px-3.5 font-medium text-slate-800 dark:text-slate-200 sticky left-0 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800/80 z-10 whitespace-nowrap border-r border-slate-100 dark:border-slate-800/80">
                        <div className="font-bold text-slate-900 dark:text-slate-100">{record.dateStr}</div>
                        <div className="text-[10px] text-slate-500 dark:text-slate-400">{record.dayOfWeek}</div>
                      </td>

                      {/* Demande du Marché (Indice + Qualitatif + Évolutions) */}
                      <td className="py-3 px-3 text-center whitespace-nowrap">
                        <div className={`inline-flex flex-col items-center px-2.5 py-1 rounded-xl border ${demColor.bg} ${demColor.border}`}>
                          <div className="flex items-center gap-1.5">
                            <span className={`w-2 h-2 rounded-full ${demColor.dot}`} />
                            <span className={`font-black text-xs ${demColor.text}`}>{record.demandIndex}%</span>
                          </div>
                          <span className={`text-[9px] font-bold uppercase tracking-wide ${demColor.text}`}>
                            {record.demandLevel.replace('_', ' ')}
                          </span>
                        </div>
                        {record.demandEvolution1d !== null && record.demandEvolution1d !== 0 && (
                          <div className={`text-[10px] font-bold mt-0.5 ${record.demandEvolution1d > 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'}`}>
                            {record.demandEvolution1d > 0 ? `+${record.demandEvolution1d}` : record.demandEvolution1d} vs J-1
                          </div>
                        )}
                      </td>

                      {/* Folkestone Opéra (Hôtel de référence avec surbrillance) */}
                      <td className="py-3 px-3.5 bg-violet-50/40 dark:bg-violet-950/30 border-x border-violet-200 dark:border-violet-800/70 text-center whitespace-nowrap">
                        <div className="space-y-1">
                          <div className="font-black text-sm text-violet-950 dark:text-violet-100 tabular-nums">
                            {record.folkestone.rate !== null ? `${record.folkestone.rate} €` : record.folkestone.statusLabel}
                          </div>
                          {(() => {
                            const centralDay = centralSummariesMap.get(record.dateStr);
                            const refEvos = centralDay?.referenceEvolutions;
                            const e1 = refEvos?.['1d']?.deltaEur ?? record.folkestone.evolution1d;
                            const e3 = refEvos?.['3d']?.deltaEur ?? record.folkestone.evolution3d;
                            const e7 = refEvos?.['7d']?.deltaEur ?? record.folkestone.evolution7d;
                            const e14 = refEvos?.['14d']?.deltaEur ?? record.folkestone.evolution14d ?? null;
                            const e30 = refEvos?.['30d']?.deltaEur ?? record.folkestone.evolution30d ?? null;
                            if (selectedHorizon !== 'all_5') {
                              const metric = refEvos?.[selectedHorizon];
                              const val = selectedHorizon === '1d' ? e1 : selectedHorizon === '3d' ? e3 : selectedHorizon === '7d' ? e7 : selectedHorizon === '14d' ? e14 : e30;
                              return (
                                <div className="flex items-center justify-center gap-1 text-[10px]">
                                  <EvolutionBadge val={val} label={`J-${selectedHorizon.replace('d', '')}`} metric={metric} />
                                </div>
                              );
                            }
                            return (
                              <div className="flex flex-wrap items-center justify-center gap-1 text-[10px]">
                                <EvolutionBadge val={e1} label="J-1" metric={refEvos?.['1d']} />
                                <EvolutionBadge val={e3} label="J-3" metric={refEvos?.['3d']} />
                                <EvolutionBadge val={e7} label="J-7" metric={refEvos?.['7d']} />
                                <EvolutionBadge val={e14} label="J-14" metric={refEvos?.['14d']} />
                                <EvolutionBadge val={e30} label="J-30" metric={refEvos?.['30d']} />
                              </div>
                            );
                          })()}
                        </div>
                      </td>

                      {/* Colonnes Concurrents */}
                      {competitorColumns.map((colMeta) => {
                        const comp = record.competitors.find(
                          (item) => item.name.toLowerCase() === colMeta.name.toLowerCase()
                        );
                        const centralComp = centralSummariesMap
                          .get(record.dateStr)
                          ?.competitors.find((c) => c.competitorName.toLowerCase() === colMeta.name.toLowerCase());
                        if (!comp && !centralComp) {
                          return (
                            <td key={colMeta.name} className="py-3 px-3 text-center whitespace-nowrap text-slate-400">
                              N/D
                            </td>
                          );
                        }
                        const effectiveRate = comp?.rate ?? centralComp?.rateEur ?? null;
                        const effectiveStatus = comp?.status ?? centralComp?.status ?? 'non_disponible';
                        const effectiveStatusLabel = comp?.statusLabel ?? centralComp?.statusLabel ?? 'N/D';
                        const gapVsRef = comp?.gapVsFolkestoneEur ?? null;
                        const e1 = centralComp?.evolutions['1d']?.deltaEur ?? comp?.evolution1d ?? null;
                        const e3 = centralComp?.evolutions['3d']?.deltaEur ?? comp?.evolution3d ?? null;
                        const e7 = centralComp?.evolutions['7d']?.deltaEur ?? comp?.evolution7d ?? null;
                        const e14 = centralComp?.evolutions['14d']?.deltaEur ?? comp?.evolution14d ?? null;
                        const e30 = centralComp?.evolutions['30d']?.deltaEur ?? comp?.evolution30d ?? null;

                        return (
                          <td key={colMeta.name} className="py-3 px-3 text-center whitespace-nowrap">
                            <div className="space-y-1">
                              {effectiveStatus === 'disponible' && effectiveRate !== null ? (
                                <div className="font-bold text-xs text-slate-900 dark:text-slate-100 tabular-nums">
                                  {effectiveRate} €
                                  {gapVsRef !== null && gapVsRef !== 0 && (
                                    <span
                                      className={`ml-1 text-[10px] font-medium ${
                                        gapVsRef > 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'
                                      }`}
                                    >
                                      ({gapVsRef > 0 ? `+${gapVsRef}` : gapVsRef}€)
                                    </span>
                                  )}
                                </div>
                              ) : (
                                <span
                                  className={`px-2 py-0.5 rounded-full text-[10px] font-black uppercase ${
                                    effectiveStatus === 'epuise'
                                      ? 'bg-rose-100 dark:bg-rose-900/40 text-rose-800 dark:text-rose-300 border border-rose-200 dark:border-rose-800/70'
                                      : 'bg-amber-100 dark:bg-amber-900/40 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-800/70'
                                  }`}
                                >
                                  {effectiveStatusLabel}
                                </span>
                              )}

                              {selectedHorizon !== 'all_5' ? (
                                <div className="flex items-center justify-center gap-1 text-[10px]">
                                  <EvolutionBadge
                                    val={
                                      selectedHorizon === '1d'
                                        ? e1
                                        : selectedHorizon === '3d'
                                        ? e3
                                        : selectedHorizon === '7d'
                                        ? e7
                                        : selectedHorizon === '14d'
                                        ? e14
                                        : e30
                                    }
                                    label={`J-${selectedHorizon.replace('d', '')}`}
                                    metric={centralComp?.evolutions[selectedHorizon]}
                                  />
                                </div>
                              ) : (
                                <div className="flex flex-wrap items-center justify-center gap-1 text-[10px]">
                                  <EvolutionBadge val={e1} label="J-1" metric={centralComp?.evolutions['1d']} />
                                  <EvolutionBadge val={e3} label="J-3" metric={centralComp?.evolutions['3d']} />
                                  <EvolutionBadge val={e7} label="J-7" metric={centralComp?.evolutions['7d']} />
                                  <EvolutionBadge val={e14} label="J-14" metric={centralComp?.evolutions['14d']} />
                                  <EvolutionBadge val={e30} label="J-30" metric={centralComp?.evolutions['30d']} />
                                </div>
                              )}
                            </div>
                          </td>
                        );
                      })}

                      {/* Action Détail */}
                      <td className="py-3 px-3 text-center whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => setInspectedRecord(record)}
                          className="px-2.5 py-1 text-slate-600 dark:text-slate-400 hover:text-violet-700 dark:hover:text-violet-300 hover:bg-violet-50 dark:hover:bg-violet-950/50 rounded-lg text-xs font-semibold transition-colors cursor-pointer"
                        >
                          Détails →
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* VIEW 2: POSITIONNEMENT FOLKESTONE OPÉRA VS. MÉDIANES (SECTION 5) */}
      {activeSubTab === 'positioning' && (
        <div className="space-y-4">
          <div className="bg-amber-50/60 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/70 p-4 rounded-2xl flex items-start gap-3 text-xs text-amber-900 dark:text-amber-200">
            <Info className="w-5 h-5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
            <div className="space-y-1">
              <strong>Distinction Essentielle entre les Deux Médianes :</strong>
              <p className="text-[11px] leading-relaxed text-amber-800 dark:text-amber-300">
                1. <strong>Médiane Lighthouse (Officielle)</strong> : Valeur fournie directement dans l’onglet Aperçu de Lighthouse.<br />
                2. <strong>Médiane recalculée par Flowtym</strong> : Calculée avec rigueur en excluant {dataset.metadata.referenceHotel}, les hôtels indisponibles ou épuisés, et les valeurs non numériques.
              </p>
            </div>
          </div>

          {/* Table Container */}
          <div className="overflow-x-auto bg-white dark:bg-slate-900 rounded-3xl border border-slate-200/90 dark:border-slate-800 shadow-2xs">
            <table className="w-full text-left text-xs border-collapse">
              <thead>
                <tr className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-400 font-bold uppercase text-[10px] tracking-wider">
                  <th className="py-3 px-3.5 sticky left-0 bg-slate-50 dark:bg-slate-800/60 z-10">Date & Jour</th>
                  <th className="py-3 px-3 text-center">Demande</th>
                  <th className="py-3 px-3 text-center bg-violet-50 dark:bg-violet-950/40 text-violet-900 dark:text-violet-200">{dataset.metadata.referenceHotel}</th>
                  <th className="py-3 px-3 text-center">Médiane Lighthouse (Off.)</th>
                  <th className="py-3 px-3 text-center font-black text-indigo-900 dark:text-indigo-200 bg-indigo-50/60 dark:bg-indigo-950/40">
                    Médiane Flowtym (Recalc.)
                  </th>
                  <th className="py-3 px-3 text-center">Écart Médianes</th>
                  <th className="py-3 px-3 text-center">Écart vs. Médiane</th>
                  <th className="py-3 px-3 text-center">Fourchette Compset (Min — Max)</th>
                  <th className="py-3 px-3 text-center">Disponibilité</th>
                  <th className="py-3 px-3 text-center">Rang</th>
                  <th className="py-3 px-3 text-center">Positionnement</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                {filteredRecords.map((record) => {
                  const demColor = getDemandColor(record.demandLevel);
                  return (
                    <tr key={record.id} className="hover:bg-slate-50/80 dark:hover:bg-slate-800/70 transition-colors">
                      <td className="py-3 px-3.5 font-bold text-slate-900 dark:text-slate-100 sticky left-0 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800/80 z-10 whitespace-nowrap border-r border-slate-100 dark:border-slate-800/80">
                        <div>{record.dateStr}</div>
                        <span className="text-[10px] font-normal text-slate-500 dark:text-slate-400">{record.dayOfWeek}</span>
                      </td>

                      {/* Demande */}
                      <td className="py-3 px-3 text-center whitespace-nowrap">
                        <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${demColor.bg} ${demColor.text}`}>
                          {record.demandIndex}% ({record.demandLevel.replace('_', ' ')})
                        </span>
                      </td>

                      {/* Folkestone */}
                      <td className="py-3 px-3 text-center bg-violet-50/50 dark:bg-violet-950/35 font-black text-violet-950 dark:text-violet-100 whitespace-nowrap">
                        {record.folkestone.rate !== null ? `${record.folkestone.rate} €` : record.folkestone.statusLabel}
                      </td>

                      {/* Médiane Lighthouse */}
                      <td className="py-3 px-3 text-center font-bold text-slate-700 dark:text-slate-300 whitespace-nowrap">
                        {record.lighthouseMedianEur} €
                      </td>

                      {/* Médiane Recalculée Flowtym */}
                      <td className="py-3 px-3 text-center font-black text-indigo-900 dark:text-indigo-200 bg-indigo-50/40 dark:bg-indigo-950/30 whitespace-nowrap">
                        {record.flowtymMedianEur} €
                      </td>

                      {/* Écart entre les 2 médianes */}
                      <td className="py-3 px-3 text-center whitespace-nowrap">
                        <span
                          className={`text-xs font-bold ${
                            record.medianGapEur === 0
                              ? 'text-slate-400'
                              : record.medianGapEur > 0
                              ? 'text-indigo-600 dark:text-indigo-400'
                              : 'text-amber-600 dark:text-amber-400'
                          }`}
                        >
                          {record.medianGapEur > 0 ? `+${record.medianGapEur}` : record.medianGapEur} € ({record.medianGapPct}%)
                        </span>
                      </td>

                      {/* Écart Folkestone vs Médiane */}
                      <td className="py-3 px-3 text-center whitespace-nowrap">
                        {record.folkestone.gapVsFlowtymMedianEur !== null ? (
                          <span
                            className={`font-bold ${
                              record.folkestone.gapVsFlowtymMedianEur > 0
                                ? 'text-amber-700 dark:text-amber-300'
                                : record.folkestone.gapVsFlowtymMedianEur < 0
                                ? 'text-emerald-700 dark:text-emerald-300'
                                : 'text-slate-600 dark:text-slate-400'
                            }`}
                          >
                            {record.folkestone.gapVsFlowtymMedianEur > 0
                              ? `+${record.folkestone.gapVsFlowtymMedianEur}`
                              : record.folkestone.gapVsFlowtymMedianEur}{' '}
                            € ({record.folkestone.gapVsFlowtymMedianPct}%)
                          </span>
                        ) : (
                          <span className="text-slate-400">—</span>
                        )}
                      </td>

                      {/* Fourchette Min — Max */}
                      <td className="py-3 px-3 text-center text-slate-600 dark:text-slate-400 whitespace-nowrap">
                        <span className="font-semibold">{record.minCompRate ?? 'N/D'} €</span>
                        <span className="text-slate-300 mx-1">—</span>
                        <span className="font-semibold">{record.maxCompRate ?? 'N/D'} €</span>
                      </td>

                      {/* Disponibilités */}
                      <td className="py-3 px-3 text-center whitespace-nowrap">
                        <span className="text-slate-700 dark:text-slate-300 font-semibold">{record.totalAvailableHotels} dispo</span>
                        {record.totalSoldOutHotels > 0 && (
                          <span className="ml-1 text-[10px] font-bold text-rose-600 dark:text-rose-400">
                            ({record.totalSoldOutHotels} épuisé)
                          </span>
                        )}
                      </td>

                      {/* Rang */}
                      <td className="py-3 px-3 text-center font-bold text-slate-900 dark:text-slate-100 whitespace-nowrap">
                        {record.folkestone.rank !== null ? `${record.folkestone.rank}/${record.totalAvailableHotels}` : '—'}
                      </td>

                      {/* Positionnement Catégorisé */}
                      <td className="py-3 px-3 text-center whitespace-nowrap">
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10px] font-black uppercase ${
                            record.folkestone.positioning === 'en_dessous'
                              ? 'bg-emerald-100 dark:bg-emerald-900/40 text-emerald-800 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800/70'
                              : record.folkestone.positioning === 'au_dessus'
                              ? 'bg-amber-100 dark:bg-amber-900/40 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-800/70'
                              : 'bg-blue-100 dark:bg-blue-900/40 text-blue-800 dark:text-blue-300 border border-blue-200 dark:border-blue-800/70'
                          }`}
                        >
                          {record.folkestone.positioningLabel}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* VIEW 3: TABLEAU DE BORD SYNTHÉTIQUE & GRAPHIQUES (SECTION 6) */}
      {activeSubTab === 'dashboard' && marketSummary && (
        <div className="space-y-6">
          {/* 4 KPI Blocks (A. Demande, B. Marché, C. Mon Hôtel, D. Dynamique) */}
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
            {/* A. DEMANDE DU MARCHÉ */}
            <div className="bg-white dark:bg-slate-900 p-5 rounded-3xl border border-slate-200/90 dark:border-slate-800 shadow-2xs space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-[10px] font-black uppercase tracking-wider text-slate-400">A. Demande du Marché</span>
                <Flame className="w-4 h-4 text-orange-500" />
              </div>
              <div>
                <div className="text-2xl font-black text-slate-900 dark:text-slate-100">
                  {marketSummary.avgDemand !== null ? `${marketSummary.avgDemand}%` : 'N/D'}
                </div>
                <div className="text-xs text-orange-700 dark:text-orange-300 font-bold mt-0.5">
                  Niveau Moyen :{' '}
                  {marketSummary.avgDemand === null
                    ? 'Non disponible'
                    : marketSummary.avgDemand >= 80
                    ? 'Très Forte Pression'
                    : marketSummary.avgDemand >= 60
                    ? 'Forte Pression'
                    : marketSummary.avgDemand >= 40
                    ? 'Demande Modérée'
                    : 'Demande Calme'}
                </div>
              </div>
              <div className="pt-2 border-t border-slate-100 dark:border-slate-800/80 text-[11px] text-slate-500 dark:text-slate-400 space-y-1">
                <div className="flex justify-between">
                  <span>Évolution J-1 :</span>
                  <strong className={`font-bold ${marketSummary.avgDemandEvo1d === null ? 'text-slate-400' : marketSummary.avgDemandEvo1d >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'}`}>
                    {marketSummary.avgDemandEvo1d === null ? 'N/D' : `${marketSummary.avgDemandEvo1d > 0 ? '+' : ''}${marketSummary.avgDemandEvo1d} pts`}
                  </strong>
                </div>
                <div className="flex justify-between">
                  <span>Évolution J-7 :</span>
                  <strong className={`font-bold ${marketSummary.avgDemandEvo7d === null ? 'text-slate-400' : marketSummary.avgDemandEvo7d >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'}`}>
                    {marketSummary.avgDemandEvo7d === null ? 'N/D' : `${marketSummary.avgDemandEvo7d > 0 ? '+' : ''}${marketSummary.avgDemandEvo7d} pts`}
                  </strong>
                </div>
                <p className="text-[9px] text-slate-400 pt-1 leading-tight">
                  Demande marché (%) issue du fichier Lighthouse (non assimilable à un taux d&apos;occupation).
                </p>
              </div>
            </div>

            {/* B. MARCHÉ & COMPSET */}
            <div className="bg-white dark:bg-slate-900 p-5 rounded-3xl border border-slate-200/90 dark:border-slate-800 shadow-2xs space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-[10px] font-black uppercase tracking-wider text-slate-400">B. Marché Compset</span>
                <DollarSign className="w-4 h-4 text-indigo-500" />
              </div>
              <div>
                <div className="text-2xl font-black text-indigo-950 dark:text-indigo-100">
                  {marketSummary.avgFtMedian !== null ? `${marketSummary.avgFtMedian} €` : 'N/D'}
                </div>
                <div className="text-xs text-indigo-700 dark:text-indigo-300 font-bold mt-0.5">Médiane Recalculée Flowtym</div>
              </div>
              <div className="pt-2 border-t border-slate-100 dark:border-slate-800/80 text-[11px] text-slate-500 dark:text-slate-400 space-y-1">
                <div className="flex justify-between">
                  <span>Médiane Lighthouse (Off.) :</span>
                  <strong className="text-slate-800 dark:text-slate-200">
                    {marketSummary.avgLhMedian !== null ? `${marketSummary.avgLhMedian} €` : 'N/D'}
                  </strong>
                </div>
                <div className="flex justify-between">
                  <span>Écart entre médianes :</span>
                  <strong className="text-indigo-600 dark:text-indigo-400">
                    {marketSummary.gapBetweenMedians !== null
                      ? `${marketSummary.gapBetweenMedians >= 0 ? `+${marketSummary.gapBetweenMedians}` : marketSummary.gapBetweenMedians} €`
                      : 'N/D'}
                  </strong>
                </div>
                <div className="flex justify-between">
                  <span>Fourchette compset moyenne :</span>
                  <span className="font-semibold text-slate-700 dark:text-slate-300 tabular-nums">
                    {marketSummary.avgMinRate !== null && marketSummary.avgMaxRate !== null
                      ? `${marketSummary.avgMinRate}€ — ${marketSummary.avgMaxRate}€`
                      : 'N/D'}
                  </span>
                </div>
              </div>
            </div>

            {/* C. MON HÔTEL DE RÉFÉRENCE */}
            <div className="bg-white dark:bg-slate-900 p-5 rounded-3xl border border-violet-200 dark:border-violet-800/70 shadow-2xs space-y-3 bg-gradient-to-b from-violet-50/30 dark:from-violet-950/50 to-white dark:to-slate-900">
              <div className="flex items-center justify-between">
                <span className="text-[10px] font-black uppercase tracking-wider text-violet-700 dark:text-violet-300 truncate">
                  C. {dataset.metadata.referenceHotel}
                </span>
                <Building2 className="w-4 h-4 text-violet-600 dark:text-violet-400 shrink-0" />
              </div>
              <div>
                <div className="text-2xl font-black text-violet-950 dark:text-violet-100 tabular-nums">
                  {marketSummary.avgFolkestone !== null ? `${marketSummary.avgFolkestone} €` : 'N/D'}
                </div>
                <div className="text-xs text-emerald-700 dark:text-emerald-300 font-bold mt-0.5">
                  Positionnement :{' '}
                  {marketSummary.gapFolkestoneVsMedian === null
                    ? 'Non calculable'
                    : marketSummary.gapFolkestoneVsMedian < -10
                    ? 'Compétitif / Attractif'
                    : marketSummary.gapFolkestoneVsMedian > 15
                    ? 'Premium / Supérieur'
                    : 'Aligné sur le marché'}
                </div>
              </div>
              <div className="pt-2 border-t border-violet-100 dark:border-violet-900/60 text-[11px] text-slate-600 dark:text-slate-400 space-y-1 tabular-nums">
                <div className="flex justify-between">
                  <span>Écart vs. Médiane Compset :</span>
                  <strong className="text-emerald-700 dark:text-emerald-300 font-bold">
                    {marketSummary.gapFolkestoneVsMedian !== null && marketSummary.avgFtMedian !== null
                      ? `${marketSummary.gapFolkestoneVsMedian > 0 ? `+${marketSummary.gapFolkestoneVsMedian}` : marketSummary.gapFolkestoneVsMedian} € (${marketSummary.avgFtMedian > 0 ? Math.round((marketSummary.gapFolkestoneVsMedian / marketSummary.avgFtMedian) * 100) : 0}%)`
                      : 'N/D'}
                  </strong>
                </div>
                <div className="flex justify-between">
                  <span>Rang moyen de prix :</span>
                  <strong className="text-slate-800 dark:text-slate-200">
                    {marketSummary.avgRank !== '—' ? `${marketSummary.avgRank} sur ${marketSummary.avgTotalAvail}` : 'N/D'}
                  </strong>
                </div>
                <div className="flex justify-between">
                  <span>Opportunité de rehausse :</span>
                  <span className="text-violet-700 dark:text-violet-300 font-bold">
                    {marketSummary.gapFolkestoneVsMedian === null
                      ? 'N/D'
                      : marketSummary.gapFolkestoneVsMedian < 0
                      ? `+10€ à +${Math.max(15, Math.abs(marketSummary.gapFolkestoneVsMedian))}€`
                      : 'Surveillance compression'}
                  </span>
                </div>
              </div>
            </div>

            {/* D. DYNAMIQUE CONCURRENTIELLE */}
            <div className="bg-white dark:bg-slate-900 p-5 rounded-3xl border border-slate-200/90 dark:border-slate-800 shadow-2xs space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-[10px] font-black uppercase tracking-wider text-slate-400">D. Dynamique Concurrentielle</span>
                <Activity className="w-4 h-4 text-rose-500" />
              </div>
              <div className="grid grid-cols-3 gap-2 text-center tabular-nums">
                <div className="p-1.5 bg-emerald-50 dark:bg-emerald-950/40 rounded-xl">
                  <span className="text-[10px] text-emerald-700 dark:text-emerald-300 font-bold block">En Hausse</span>
                  <strong className="text-base font-black text-emerald-800 dark:text-emerald-300">{marketSummary.totalHikes1d}</strong>
                </div>
                <div className="p-1.5 bg-rose-50 dark:bg-rose-950/40 rounded-xl">
                  <span className="text-[10px] text-rose-700 dark:text-rose-300 font-bold block">En Baisse</span>
                  <strong className="text-base font-black text-rose-800 dark:text-rose-300">{marketSummary.totalDrops1d}</strong>
                </div>
                <div className="p-1.5 bg-slate-100 dark:bg-slate-800 rounded-xl">
                  <span className="text-[10px] text-slate-600 dark:text-slate-400 font-bold block">Stables</span>
                  <strong className="text-base font-black text-slate-800 dark:text-slate-200">{marketSummary.totalStables1d}</strong>
                </div>
              </div>
              <div className="pt-2 border-t border-slate-100 dark:border-slate-800/80 text-[11px] text-slate-600 dark:text-slate-400 space-y-1 tabular-nums">
                <div className="flex justify-between">
                  <span>Occurrences Sold-out :</span>
                  <strong className="text-rose-600 dark:text-rose-400 font-bold">{marketSummary.totalSoldOutEvents} dates complètes</strong>
                </div>
                <div className="flex justify-between gap-2">
                  <span>Plus forte hausse 7j :</span>
                  <strong className="text-emerald-700 dark:text-emerald-300 truncate">
                    {marketSummary.topIncrease7d
                      ? `+${marketSummary.topIncrease7d.amount} € (${marketSummary.topIncrease7d.hotelName})`
                      : 'Stable'}
                  </strong>
                </div>
              </div>
            </div>
          </div>

          {/* Graphiques Interactifs */}
          <div className="bg-white dark:bg-slate-900 p-6 rounded-3xl border border-slate-200/90 dark:border-slate-800 shadow-2xs space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 dark:border-slate-800/80 pb-4">
              <div>
                <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                  <LineChartIcon className="w-4 h-4 text-violet-600 dark:text-violet-400" />
                  <span>Visualisation Graphique du Marché & Positionnement Tarifaire</span>
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Évolution temporelle sur les 30 prochaines dates de séjour ({competitorColumns.length} concurrents suivis)
                </p>
              </div>

              {/* Chart Mode Switcher */}
              <div className="flex items-center gap-1 bg-slate-100 dark:bg-slate-800 p-1 rounded-xl text-xs">
                <button
                  type="button"
                  onClick={() => setActiveChartType('medians_compare')}
                  className={`px-3 py-1.5 rounded-lg font-bold transition-all cursor-pointer ${
                    activeChartType === 'medians_compare'
                      ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-2xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                  }`}
                >
                  {dataset.metadata.referenceHotel} vs Médianes
                </button>
                <button
                  type="button"
                  onClick={() => setActiveChartType('demand')}
                  className={`px-3 py-1.5 rounded-lg font-bold transition-all cursor-pointer ${
                    activeChartType === 'demand'
                      ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-2xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                  }`}
                >
                  Courbe de la Demande
                </button>
                <button
                  type="button"
                  onClick={() => setActiveChartType('all_competitors')}
                  className={`px-3 py-1.5 rounded-lg font-bold transition-all cursor-pointer ${
                    activeChartType === 'all_competitors'
                      ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-2xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                  }`}
                >
                  Tous les Concurrents
                </button>
                <button
                  type="button"
                  onClick={() => setActiveChartType('evolutions')}
                  className={`px-3 py-1.5 rounded-lg font-bold transition-all cursor-pointer ${
                    activeChartType === 'evolutions'
                      ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-2xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                  }`}
                >
                  Évolutions J-1 / J-7
                </button>
              </div>
            </div>

            {/* Render Selected Chart */}
            <div className="h-80 w-full pt-2">
              <ResponsiveContainer width="100%" height="100%">
                {activeChartType === 'medians_compare' ? (
                  <ComposedChart data={chartData} margin={{ top: 10, right: 20, left: 0, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke={chartTokens.gridStroke} />
                    <XAxis dataKey="dateStr" tick={{ fontSize: 11, fill: chartTokens.axisTickColor }} axisLine={{ stroke: chartTokens.axisLineColor }} />
                    <YAxis domain={['auto', 'auto']} tick={{ fontSize: 11, fill: chartTokens.axisTickColor }} axisLine={{ stroke: chartTokens.axisLineColor }} unit="€" />
                    <RechartsTooltip contentStyle={{ backgroundColor: chartTokens.tooltipBg, borderColor: chartTokens.tooltipBorder, color: chartTokens.tooltipText, borderRadius: '0.75rem', fontSize: '11px' }} />
                    <Legend wrapperStyle={{ fontSize: '11px', paddingTop: '10px', color: chartTokens.axisTickColor }} />
                    <Line
                      type="monotone"
                      dataKey="folkestoneRate"
                      name={`${dataset.metadata.referenceHotel} (Réf)`}
                      stroke="#7c3aed"
                      strokeWidth={3}
                      dot={{ r: 4, fill: '#7c3aed' }}
                    />
                    <Line
                      type="monotone"
                      dataKey="flowtymMedian"
                      name="Médiane Recalculée Flowtym"
                      stroke="#6366f1"
                      strokeWidth={2}
                      strokeDasharray="4 4"
                    />
                    <Line
                      type="monotone"
                      dataKey="lighthouseMedian"
                      name="Médiane Lighthouse Officielle"
                      stroke="#94a3b8"
                      strokeWidth={2}
                    />
                    <Area
                      type="monotone"
                      dataKey="maxCompRate"
                      name="Plafond Compset"
                      fill={isDark ? '#334155' : '#e2e8f0'}
                      stroke="transparent"
                      fillOpacity={0.25}
                    />
                  </ComposedChart>
                ) : activeChartType === 'demand' ? (
                  <ComposedChart data={chartData} margin={{ top: 10, right: 20, left: 0, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke={chartTokens.gridStroke} />
                    <XAxis dataKey="dateStr" tick={{ fontSize: 11, fill: chartTokens.axisTickColor }} axisLine={{ stroke: chartTokens.axisLineColor }} />
                    <YAxis domain={[0, 100]} tick={{ fontSize: 11, fill: chartTokens.axisTickColor }} axisLine={{ stroke: chartTokens.axisLineColor }} />
                    <RechartsTooltip contentStyle={{ backgroundColor: chartTokens.tooltipBg, borderColor: chartTokens.tooltipBorder, color: chartTokens.tooltipText, borderRadius: '0.75rem', fontSize: '11px' }} />
                    <Legend wrapperStyle={{ fontSize: '11px', paddingTop: '10px', color: chartTokens.axisTickColor }} />
                    <Area
                      type="monotone"
                      dataKey="demandIndex"
                      name="Indice de Demande Marché"
                      fill="#fdba74"
                      stroke="#ea580c"
                      fillOpacity={0.3}
                      strokeWidth={2.5}
                    />
                  </ComposedChart>
                ) : activeChartType === 'all_competitors' ? (
                  <ComposedChart data={chartData} margin={{ top: 10, right: 20, left: 0, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke={chartTokens.gridStroke} />
                    <XAxis dataKey="dateStr" tick={{ fontSize: 11, fill: chartTokens.axisTickColor }} axisLine={{ stroke: chartTokens.axisLineColor }} />
                    <YAxis domain={['auto', 'auto']} tick={{ fontSize: 11, fill: chartTokens.axisTickColor }} axisLine={{ stroke: chartTokens.axisLineColor }} unit="€" />
                    <RechartsTooltip contentStyle={{ backgroundColor: chartTokens.tooltipBg, borderColor: chartTokens.tooltipBorder, color: chartTokens.tooltipText, borderRadius: '0.75rem', fontSize: '11px' }} />
                    <Legend wrapperStyle={{ fontSize: '11px', paddingTop: '10px', color: chartTokens.axisTickColor }} />
                    <Line
                      type="monotone"
                      dataKey="folkestoneRate"
                      name={dataset.metadata.referenceHotel}
                      stroke="#7c3aed"
                      strokeWidth={3}
                    />
                    {competitorColumns.map((comp, idx) => {
                      const lineColors = ['#3b82f6', '#10b981', '#f59e0b', '#ec4899', '#06b6d4', '#8b5cf6', '#ef4444', '#14b8a6', '#f97316', '#6366f1'];
                      return (
                        <Line
                          key={comp.name}
                          type="monotone"
                          dataKey={comp.name}
                          stroke={lineColors[idx % lineColors.length]}
                          strokeWidth={1.5}
                          connectNulls={false}
                        />
                      );
                    })}
                  </ComposedChart>
                ) : (
                  <ComposedChart data={chartData} margin={{ top: 10, right: 20, left: 0, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke={chartTokens.gridStroke} />
                    <XAxis dataKey="dateStr" tick={{ fontSize: 11, fill: chartTokens.axisTickColor }} axisLine={{ stroke: chartTokens.axisLineColor }} />
                    <YAxis tick={{ fontSize: 11, fill: chartTokens.axisTickColor }} axisLine={{ stroke: chartTokens.axisLineColor }} unit="€" />
                    <RechartsTooltip contentStyle={{ backgroundColor: chartTokens.tooltipBg, borderColor: chartTokens.tooltipBorder, color: chartTokens.tooltipText, borderRadius: '0.75rem', fontSize: '11px' }} />
                    <Legend wrapperStyle={{ fontSize: '11px', paddingTop: '10px', color: chartTokens.axisTickColor }} />
                    <Bar dataKey="evo1d" name={`Évolution ${dataset.metadata.referenceHotel} vs. Hier (€)`} fill="#8b5cf6" />
                    <Line
                      type="monotone"
                      dataKey="evo7d"
                      name={`Évolution ${dataset.metadata.referenceHotel} sur 7 jours (€)`}
                      stroke="#f43f5e"
                      strokeWidth={2}
                    />
                  </ComposedChart>
                )}
              </ResponsiveContainer>
            </div>
          </div>
        </div>
      )}

      {/* VIEW 4: RECOMMANDATIONS IA (SECTION 7 - CAS 1 À 5) */}
      {activeSubTab === 'ai_recommendations' && (
        <div className="space-y-4">
          <div className="bg-gradient-to-r from-amber-500/10 via-violet-500/10 to-transparent dark:bg-none dark:bg-slate-900 border border-amber-200/80 dark:border-amber-800/60 p-5 rounded-3xl space-y-2">
            <div className="flex items-center gap-2">
              <Sparkles className="w-5 h-5 text-amber-600 dark:text-amber-400" />
              <h3 className="font-bold text-slate-900 dark:text-slate-100 text-sm">
                Moteur de Recommandations Tarifaires IA (Règles de Revenue Management Déterministes)
              </h3>
            </div>
            <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed max-w-4xl">
              Analyse automatique continue des tensions de marché et détection des 5 situations critiques (CAS 1 à 5). Conformément aux principes de Flowtym RMS, aucune modification n&apos;est appliquée automatiquement dans D-EDGE CRS : chaque recommandation reste soumise à la validation expresse du Revenue Manager.
            </p>
          </div>

          {/* List of AI Alerts */}
          {(!marketSummary || marketSummary.allAiAlerts.length === 0) ? (
            <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/90 dark:border-slate-800 p-6 text-center text-xs text-slate-500 dark:text-slate-400">
              Aucune alerte critique CAS 1 à 5 détectée sur la période filtrée pour cet import réel.
            </div>
          ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {marketSummary.allAiAlerts.map((alert) => (
              <div
                key={alert.id}
                className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/90 dark:border-slate-800 p-5 shadow-2xs space-y-3 hover:border-violet-300 dark:hover:border-violet-600/70 transition-all"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="space-y-0.5">
                    <span
                      className={`text-[9px] font-black uppercase tracking-wider px-2 py-0.5 rounded-full inline-block ${
                        alert.priority === 'critique'
                          ? 'bg-rose-100 dark:bg-rose-900/40 text-rose-800 dark:text-rose-300 border border-rose-200 dark:border-rose-800/70'
                          : alert.priority === 'haute'
                          ? 'bg-amber-100 dark:bg-amber-900/40 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-800/70'
                          : 'bg-blue-100 dark:bg-blue-900/40 text-blue-800 dark:text-blue-300 border border-blue-200 dark:border-blue-800/70'
                      }`}
                    >
                      {alert.caseType.replace('_', ' ')} · Priorité {alert.priority}
                    </span>
                    <h4 className="font-bold text-slate-900 dark:text-slate-100 text-sm">{alert.title}</h4>
                    <span className="text-[11px] text-violet-700 dark:text-violet-300 font-semibold block">
                      Date ciblée : {alert.dateStr}
                    </span>
                  </div>

                  {alert.suggestedActionRate && (
                    <div className="text-right shrink-0 bg-violet-50 dark:bg-violet-950/40 border border-violet-200/80 dark:border-violet-800/70 px-2.5 py-1.5 rounded-xl">
                      <span className="text-[9px] uppercase font-bold text-violet-600 dark:text-violet-400 block">Tarif Conseillé</span>
                      <strong className="text-sm font-black text-violet-950 dark:text-violet-100">{alert.suggestedActionRate} €</strong>
                    </div>
                  )}
                </div>

                <div className="p-2.5 bg-slate-50 dark:bg-slate-800/60 rounded-xl text-xs space-y-1.5">
                  <div>
                    <span className="text-slate-400 font-bold text-[10px] uppercase block">Données Déclencheuses :</span>
                    <span className="text-slate-700 dark:text-slate-300 font-medium">{alert.triggerData}</span>
                  </div>
                  <div>
                    <span className="text-slate-400 font-bold text-[10px] uppercase block">Constat :</span>
                    <p className="text-slate-600 dark:text-slate-400 leading-snug">{alert.constat}</p>
                  </div>
                  <div>
                    <span className="text-violet-700 dark:text-violet-300 font-bold text-[10px] uppercase block">Recommandation RM :</span>
                    <p className="text-violet-900 dark:text-violet-200 font-semibold leading-snug">{alert.recommandation}</p>
                  </div>
                </div>

                {/* Validation button */}
                <div className="flex items-center justify-end gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => {
                      if (onApplyRecommendationToRMS && alert.suggestedActionRate) {
                        onApplyRecommendationToRMS(alert.dateStr, alert.suggestedActionRate, alert.recommandation);
                      }
                      onShowToast(`✓ Recommandation pour le ${alert.dateStr} validée`);
                    }}
                    className="px-3.5 py-1.5 bg-violet-600 hover:bg-violet-700 text-white rounded-xl text-xs font-bold transition-all shadow-2xs flex items-center gap-1.5 cursor-pointer"
                  >
                    <Check className="w-3.5 h-3.5" />
                    <span>Appliquer cette recommandation</span>
                  </button>
                </div>
              </div>
            ))}
          </div>
          )}
        </div>
      )}

      {/* MODAL 1: DÉTAIL D'UNE DATE INSPECTÉE */}
      {inspectedRecord && (
        <div
          onClick={() => setInspectedRecord(null)}
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs animate-in fade-in"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 shadow-2xl max-w-xl w-full overflow-hidden flex flex-col animate-in zoom-in-95"
          >
            <div className="px-6 py-4 bg-gradient-to-r from-violet-900 via-indigo-900 to-slate-900 text-white flex items-center justify-between">
              <div>
                <h3 className="font-bold text-base">Fiche de Veille Détaillée — {inspectedRecord.dateStr}</h3>
                <p className="text-xs text-violet-200">
                  {inspectedRecord.dayOfWeek} · {dataset.metadata.compsetName} ({inspectedRecord.competitors.length} concurrents)
                </p>
              </div>
              <button
                type="button"
                onClick={() => setInspectedRecord(null)}
                className="text-white/70 hover:text-white p-1 rounded-lg"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-6 space-y-4 max-h-[70vh] overflow-y-auto text-xs">
              {/* Demande & Médianes */}
              <div className="grid grid-cols-3 gap-3 text-center">
                <div className="p-3 bg-slate-50 dark:bg-slate-800/60 rounded-2xl border border-slate-200 dark:border-slate-800">
                  <span className="text-[10px] text-slate-400 font-bold block uppercase">Demande Marché</span>
                  <strong className="text-lg font-black text-slate-900 dark:text-slate-100 tabular-nums">{inspectedRecord.demandIndex}%</strong>
                  <span className="text-[10px] text-orange-600 dark:text-orange-400 font-bold block uppercase">
                    {inspectedRecord.demandLevel.replace('_', ' ')}
                  </span>
                </div>
                <div className="p-3 bg-violet-50 dark:bg-violet-950/40 rounded-2xl border border-violet-200 dark:border-violet-800/70">
                  <span className="text-[10px] text-violet-600 dark:text-violet-400 font-bold block uppercase truncate">
                    {dataset.metadata.referenceHotel}
                  </span>
                  <strong className="text-lg font-black text-violet-950 dark:text-violet-100 tabular-nums">
                    {inspectedRecord.folkestone.rate !== null ? `${inspectedRecord.folkestone.rate} €` : inspectedRecord.folkestone.statusLabel}
                  </strong>
                  <span className="text-[10px] text-violet-700 dark:text-violet-300 font-bold block tabular-nums">
                    Rang {inspectedRecord.folkestone.rank ?? '—'}/{inspectedRecord.totalAvailableHotels}
                  </span>
                </div>
                <div className="p-3 bg-indigo-50 dark:bg-indigo-950/40 rounded-2xl border border-indigo-200 dark:border-indigo-800/70">
                  <span className="text-[10px] text-indigo-600 dark:text-indigo-400 font-bold block uppercase">Médiane Flowtym</span>
                  <strong className="text-lg font-black text-indigo-950 dark:text-indigo-100 tabular-nums">{inspectedRecord.flowtymMedianEur} €</strong>
                  <span className="text-[10px] text-slate-500 dark:text-slate-400 block tabular-nums">Off. LH: {inspectedRecord.lighthouseMedianEur} €</span>
                </div>
              </div>

              {/* Évolutions temporelles 5 horizons Hôtel de référence */}
              <div className="bg-slate-50 dark:bg-slate-800/60 p-3 rounded-2xl border border-slate-200 dark:border-slate-800 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <h4 className="font-bold text-slate-800 dark:text-slate-200 text-xs">
                    Évolutions Tarifaires (5 horizons) — {dataset.metadata.referenceHotel}
                  </h4>
                  <span className="text-[10px] text-slate-500 dark:text-slate-400">
                    {centralSummariesMap.get(inspectedRecord.dateStr)?.roomType || 'Chambre Standard'} ·{' '}
                    {centralSummariesMap.get(inspectedRecord.dateStr)?.ratePlan || 'BAR'}
                  </span>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-center text-xs tabular-nums">
                  {(
                    [
                      { key: '1d', label: 'vs. Veille (J-1)', fallback: inspectedRecord.folkestone.evolution1d },
                      { key: '3d', label: 'vs. 3 jours', fallback: inspectedRecord.folkestone.evolution3d },
                      { key: '7d', label: 'vs. 7 jours', fallback: inspectedRecord.folkestone.evolution7d },
                      { key: '14d', label: 'vs. 14 jours', fallback: inspectedRecord.folkestone.evolution14d ?? null },
                      { key: '30d', label: 'vs. 30 jours', fallback: inspectedRecord.folkestone.evolution30d ?? null },
                    ] as const
                  ).map((h) => {
                    const m = centralSummariesMap.get(inspectedRecord.dateStr)?.referenceEvolutions?.[h.key];
                    const delta = m?.deltaEur ?? h.fallback;
                    return (
                      <div key={h.key} className="p-2 bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800">
                        <span className="text-[10px] text-slate-400 block">{h.label}</span>
                        <strong className="font-bold">
                          {delta !== null ? `${delta > 0 ? `+${delta}` : delta} €` : 'N/D'}
                        </strong>
                        {m?.deltaPct !== null && m?.deltaPct !== undefined && (
                          <span className="block text-[10px] text-slate-500">
                            ({m.deltaPct > 0 ? `+${m.deltaPct}` : m.deltaPct}%)
                          </span>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Tarifs Compset */}
              <div className="space-y-2">
                <h4 className="font-bold text-slate-800 dark:text-slate-200 text-xs">Tarifs de chaque hôtel concurrent ({inspectedRecord.competitors.length})</h4>
                <div className="divide-y divide-slate-100 dark:divide-slate-800/80 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden bg-white dark:bg-slate-900">
                  {inspectedRecord.competitors.map((c) => {
                    const centralComp = centralSummariesMap
                      .get(inspectedRecord.dateStr)
                      ?.competitors.find((cc) => cc.competitorName.toLowerCase() === c.name.toLowerCase());
                    return (
                      <div key={c.id} className="p-2.5 flex items-center justify-between gap-3 text-xs hover:bg-slate-50 dark:hover:bg-slate-800/80">
                        <div className="min-w-0">
                          <div className="font-semibold text-slate-900 dark:text-slate-100">{c.name}</div>
                          <div className="text-[10px] text-slate-400 tabular-nums">
                            {centralComp ? `${centralComp.roomType} · ${centralComp.ratePlan} · ${centralComp.bookingConditions}` : 'Conditions standard'}
                          </div>
                          <div className="text-[10px] text-slate-500 dark:text-slate-400 tabular-nums mt-0.5 flex flex-wrap gap-x-2">
                            {(['1d', '3d', '7d', '14d', '30d'] as EvolutionHorizon[]).map((h) => {
                              const m = centralComp?.evolutions[h];
                              const d = m?.deltaEur ?? (h === '1d' ? c.evolution1d : h === '3d' ? c.evolution3d : h === '7d' ? c.evolution7d : null);
                              return (
                                <span key={h}>
                                  J-{h.replace('d', '')}: {d !== null ? `${d > 0 ? `+${d}` : d}€` : 'N/D'}
                                </span>
                              );
                            })}
                          </div>
                        </div>
                        <div className="text-right shrink-0 tabular-nums">
                          {c.status === 'disponible' ? (
                            <div className="font-bold text-slate-900 dark:text-slate-100">{c.rate} €</div>
                          ) : (
                            <span className="px-2 py-0.5 rounded-full text-[10px] font-black uppercase bg-rose-100 dark:bg-rose-900/40 text-rose-800 dark:text-rose-300">
                              {c.statusLabel}
                            </span>
                          )}
                          {c.gapVsFolkestoneEur !== null && (
                            <div className="text-[10px] text-slate-500 dark:text-slate-400">
                              Écart : {c.gapVsFolkestoneEur > 0 ? `+${c.gapVsFolkestoneEur}` : c.gapVsFolkestoneEur} €
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>

            <div className="px-6 py-3 bg-slate-50 dark:bg-slate-800/60 border-t border-slate-200 dark:border-slate-800 flex justify-end">
              <button
                type="button"
                onClick={() => setInspectedRecord(null)}
                className="px-4 py-1.5 bg-slate-900 dark:bg-slate-800 text-white rounded-xl text-xs font-bold cursor-pointer"
              >
                Fermer
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL 2: CONFIGURATION DES SEUILS FLOWTYM */}
      {isThresholdModalOpen && (
        <div
          onClick={() => setIsThresholdModalOpen(false)}
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs animate-in fade-in"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 shadow-2xl max-w-md w-full overflow-hidden flex flex-col animate-in zoom-in-95"
          >
            <div className="px-6 py-4 bg-slate-900 dark:bg-slate-800 text-white flex items-center justify-between">
              <div>
                <h3 className="font-bold text-base">Configuration des Seuils Flowtym</h3>
                <p className="text-xs text-slate-300">Analyse qualitative de la demande marché</p>
              </div>
              <button
                type="button"
                onClick={() => setIsThresholdModalOpen(false)}
                className="text-white/70 hover:text-white p-1 rounded-lg"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-6 space-y-4 text-xs">
              <div className="bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/70 p-3 rounded-xl text-amber-900 dark:text-amber-200 text-[11px] leading-relaxed">
                <strong>Précision méthodologique :</strong> Ces seuils sont des règles d&apos;analyse propres à Flowtym RMS et non des seuils officiels Lighthouse. L&apos;indice Lighthouse mesure la tension de la demande (0 à 100) et ne doit jamais être présenté comme un taux d&apos;occupation.
              </div>

              <div className="space-y-3">
                <div className="flex items-center justify-between p-2.5 bg-emerald-50 dark:bg-emerald-950/40 rounded-xl border border-emerald-200 dark:border-emerald-800/70">
                  <div className="font-bold text-emerald-800 dark:text-emerald-300">1. Demande Faible (Vert)</div>
                  <span className="font-mono font-bold text-emerald-900 dark:text-emerald-200">&lt; {thresholds.faibleMax + 1}</span>
                </div>
                <div className="flex items-center justify-between p-2.5 bg-amber-50 dark:bg-amber-950/40 rounded-xl border border-amber-200 dark:border-amber-800/70">
                  <div className="font-bold text-amber-800 dark:text-amber-300">2. Demande Modérée (Jaune)</div>
                  <span className="font-mono font-bold text-amber-900 dark:text-amber-200">{thresholds.faibleMax + 1} — {thresholds.modereeMax}</span>
                </div>
                <div className="flex items-center justify-between p-2.5 bg-orange-50 dark:bg-orange-950/40 rounded-xl border border-orange-200 dark:border-orange-800/70">
                  <div className="font-bold text-orange-800 dark:text-orange-300">3. Demande Forte (Orange)</div>
                  <span className="font-mono font-bold text-orange-900 dark:text-orange-200">{thresholds.modereeMax + 1} — {thresholds.forteMax}</span>
                </div>
                <div className="flex items-center justify-between p-2.5 bg-rose-50 dark:bg-rose-950/40 rounded-xl border border-rose-200 dark:border-rose-800/70">
                  <div className="font-bold text-rose-800 dark:text-rose-300">4. Demande Très Forte (Rouge)</div>
                  <span className="font-mono font-bold text-rose-900 dark:text-rose-200">&ge; {thresholds.tresForteMin}</span>
                </div>
              </div>
            </div>

            <div className="px-6 py-3 bg-slate-50 dark:bg-slate-800/60 border-t border-slate-200 dark:border-slate-800 flex justify-end">
              <button
                type="button"
                onClick={() => {
                  syncFromStore(false, thresholds);
                  setIsThresholdModalOpen(false);
                  onShowToast("Seuils Flowtym enregistrés");
                }}
                className="px-4 py-1.5 bg-violet-600 hover:bg-violet-700 text-white rounded-xl text-xs font-bold cursor-pointer"
              >
                Valider
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

function EvolutionBadge({
  val,
  label,
  metric,
}: {
  val: number | null;
  label: string;
  metric?: RateEvolutionMetric;
}) {
  if (val === null || metric?.direction === 'donnee_manquante' || metric?.direction === 'indisponible') {
    return (
      <span
        className="text-slate-400 font-mono px-1 rounded bg-slate-100/60 dark:bg-slate-800/50"
        title={metric?.direction === 'indisponible' ? `Indisponible vs ${label}` : `Donnée manquante vs ${label} (non assimilée à une baisse)`}
      >
        N/D
      </span>
    );
  }
  const pctStr = metric?.deltaPct !== null && metric?.deltaPct !== undefined ? ` (${metric.deltaPct > 0 ? '+' : ''}${metric.deltaPct}%)` : '';
  const prevStr = metric?.previousRateEur !== null && metric?.previousRateEur !== undefined ? `${metric.previousRateEur}€ → ${metric.currentRateEur ?? ''}€ · ` : '';
  if (val === 0) {
    return (
      <span
        className="text-slate-500 dark:text-slate-400 font-mono px-1 rounded bg-slate-100 dark:bg-slate-800 tabular-nums"
        title={`${prevStr}Stabilité vs ${label}`}
      >
        0€
      </span>
    );
  }
  if (val > 0) {
    return (
      <span
        className="text-emerald-700 dark:text-emerald-300 font-mono font-bold px-1 rounded bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/70 tabular-nums"
        title={`${prevStr}Hausse +${val}€${pctStr} vs ${label}`}
      >
        +{val}€
      </span>
    );
  }
  return (
    <span
      className="text-rose-700 dark:text-rose-300 font-mono font-bold px-1 rounded bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/70 tabular-nums"
      title={`${prevStr}Baisse ${val}€${pctStr} vs ${label}`}
    >
      {val}€
    </span>
  );
}
