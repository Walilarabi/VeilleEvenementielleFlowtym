/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect } from 'react';
import {
  FileSpreadsheet,
  Upload,
  Download,
  CheckCircle2,
  AlertTriangle,
  Clock,
  Database,
  ArrowRight,
  TrendingUp,
  Activity,
  Server,
  FileCheck,
  Trash2,
  RefreshCw,
  Info,
} from 'lucide-react';
import * as XLSX from 'xlsx';
import { Hotel } from '../../types';
import {
  clearImportedLighthouseDatasets,
  createDefaultLighthouseDataset,
  exportLighthouseWorkbookToXLSX,
  getActiveImportedLighthouseDataset,
  LighthouseExtractionDataset,
  parseLighthouseExcelFile,
  saveImportedLighthouseDataset,
} from '../../services/lighthouseAnalysisEngine';
import { recalculateHotelRateIntelligence } from '../../services/rateIntelligenceService';
import { upsertLighthouseBatchToSupabase } from '../../services/supabaseDataService';
import {
  getCompetitiveBatches,
  getCompetitiveIntelligenceInsights,
  CompetitiveBatchRecord,
  CompetitiveIntelligenceInsights,
  HORIZON_DEFINITIONS,
} from '../../services/competitiveRateRepository';
import { refreshPlanningRecommendationsFromRM } from '../../services/ratePlanningSyncService';
import { addDaysIso, getTodayIsoDate } from '../../utils/eventFilterUtils';
import {
  clearOperationalRecords,
  getOperationalUploadBatches,
  OperationalParseResult,
  OperationalUploadBatch,
  parseOperationalSpreadsheetFile,
  saveOperationalRecords,
} from '../../services/operationalDataRepository';
import { emitRMSUpdate } from '../../services/rmsMetricsEngine';
import { reconcileExternalDEdgeAvailability } from '../../services/inventoryAvailabilityService';

export type ExcelSourceType = 'lighthouse' | 'dedge' | 'pms';

export interface UploadedDataRecord {
  id: string;
  sourceType: ExcelSourceType;
  fileName: string;
  uploadedAt: string;
  rowCount: number;
  dateRange: string;
  status: 'synced' | 'pending';
  fileSize: string;
}

interface HotelDataExcelUploadSectionProps {
  hotel?: Hotel;
  onShowToast?: (msg: string) => void;
  onDataImported?: (sourceType: ExcelSourceType, rowCount: number) => void;
  onNavigateToPricing?: () => void;
}

const STORAGE_KEY = 'flowtym_uploaded_excel_records';

export const HotelDataExcelUploadSection: React.FC<HotelDataExcelUploadSectionProps> = ({
  hotel,
  onShowToast,
  onDataImported,
  onNavigateToPricing,
}) => {
  const [selectedChannel, setSelectedChannel] = useState<ExcelSourceType>('lighthouse');
  const [dragActive, setDragActive] = useState(false);
  const [selectedFile, setSelectedFile] = useState<{
    name: string;
    size: string;
    rows: any[];
    headers: string[];
    sourceType: ExcelSourceType;
    totalParsedRows: number;
    dateRange: string;
    parsedLighthouseDataset?: LighthouseExtractionDataset;
    parsedOperational?: OperationalParseResult;
  } | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [isProcessing, setIsProcessing] = useState(false);

  const targetHotelId = hotel?.id || 'hotel-opera';
  const [activeImportedLh, setActiveImportedLh] = useState<LighthouseExtractionDataset | null>(() =>
    getActiveImportedLighthouseDataset(targetHotelId)
  );
  const [centralInsights, setCentralInsights] = useState<CompetitiveIntelligenceInsights | null>(() =>
    hotel ? getCompetitiveIntelligenceInsights(hotel) : null
  );
  const [centralBatches, setCentralBatches] = useState<CompetitiveBatchRecord[]>(() =>
    getCompetitiveBatches(targetHotelId)
  );
  const [operationalBatches, setOperationalBatches] = useState<OperationalUploadBatch[]>(() =>
    getOperationalUploadBatches(targetHotelId)
  );

  useEffect(() => {
    setActiveImportedLh(getActiveImportedLighthouseDataset(targetHotelId));
    setCentralBatches(getCompetitiveBatches(targetHotelId));
    setOperationalBatches(getOperationalUploadBatches(targetHotelId));
    if (hotel) {
      setCentralInsights(getCompetitiveIntelligenceInsights(hotel));
    }
  }, [targetHotelId, hotel]);

  useEffect(() => {
    const onRmsUpdate = (e: Event) => {
      const detail = (e as CustomEvent)?.detail;
      if (!detail || detail.hotelId === targetHotelId) {
        setActiveImportedLh(getActiveImportedLighthouseDataset(targetHotelId));
        setCentralBatches(getCompetitiveBatches(targetHotelId));
        setOperationalBatches(getOperationalUploadBatches(targetHotelId));
        if (hotel) {
          setCentralInsights(getCompetitiveIntelligenceInsights(hotel));
        }
      }
    };
    window.addEventListener('flowtym:rms-data-updated', onRmsUpdate);
    return () => window.removeEventListener('flowtym:rms-data-updated', onRmsUpdate);
  }, [targetHotelId, hotel]);

  const todayStr = getTodayIsoDate();

  // Historique réel des fichiers importés (aucune ligne démo factice)
  const [records, setRecords] = useState<UploadedDataRecord[]>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) {
          return parsed.filter(
            (r) => r && r.id !== 'rec-init-lh' && r.id !== 'rec-init-de' && r.id !== 'rec-init-pms'
          );
        }
      }
    } catch (e) {
      console.error('Failed to load upload history', e);
    }
    return [];
  });

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(records));
    } catch (e) {
      console.error('Failed to save upload history', e);
    }
  }, [records]);

  // Download Sample Excel/CSV Templates
  const handleDownloadTemplate = (type: ExcelSourceType) => {
    if (type === 'lighthouse') {
      const defaultDataset = createDefaultLighthouseDataset(hotel);
      const u8array = exportLighthouseWorkbookToXLSX(defaultDataset);
      const blob = new Blob([u8array.buffer as ArrayBuffer], {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = defaultDataset.metadata.fileName || 'folkestone-opéra_bookingdotcom_lowest_los1_2guests.xlsx';
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
      if (onShowToast) {
        onShowToast(`Export officiel Lighthouse (5 onglets) téléchargé : ${link.download}`);
      }
      return;
    }

    let csvContent = '';
    let fileName = '';

    const d1 = addDaysIso(todayStr, 2);
    const d2 = addDaysIso(todayStr, 3);
    const d3 = addDaysIso(todayStr, 4);
    const d4 = addDaysIso(todayStr, 5);

    if (type === 'dedge') {
      fileName = 'modele_import_dedge_crs_inventory.csv';
      csvContent =
        'Date,Hotel_Code,Chambres_Total,Chambres_Vendues_OTB,Stock_Disponible,Tarif_BAR_EUR,Min_Stay_Nuits,Stop_Sell_Actif\n' +
        `${d1},FR-PAR-FOLKESTONE-08,45,36,9,285,2,Non\n` +
        `${d2},FR-PAR-FOLKESTONE-08,45,39,6,320,2,Non\n` +
        `${d3},FR-PAR-FOLKESTONE-08,45,41,4,340,3,Non\n` +
        `${d4},FR-PAR-FOLKESTONE-08,45,43,2,360,3,Oui\n`;
    } else {
      fileName = 'modele_import_pms_night_audit.csv';
      csvContent =
        'Date_Sejour,Taux_Occupation_OTB_Pct,Chambres_Occupees,Stock_Restant,ADR_Portefeuille_EUR,Pickup_24h_Nuits,Pickup_72h_Nuits,Pickup_7j_Nuits,Annulations_24h\n' +
        `${d1},80.0,36,9,268.50,5,11,18,0\n` +
        `${d2},86.7,39,6,282.00,4,9,16,1\n` +
        `${d3},91.1,41,4,295.40,6,14,22,0\n` +
        `${d4},95.5,43,2,315.00,3,8,15,0\n`;
    }

    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.setAttribute('href', url);
    link.setAttribute('download', fileName);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);

    if (onShowToast) {
      onShowToast(`Modèle Excel / CSV téléchargé : ${fileName}`);
    }
  };

  // Real file parsing & injection preview
  const handleFileDrop = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const file = files[0];
    const lowerName = file.name.toLowerCase();
    const isExcelOrCsv =
      lowerName.endsWith('.xlsx') ||
      lowerName.endsWith('.xls') ||
      lowerName.endsWith('.csv');

    if (!isExcelOrCsv) {
      if (onShowToast) onShowToast('Veuillez déposer un fichier Excel (.xlsx, .xls) ou CSV (.csv)');
      return;
    }

    setUploadError(null);
    setIsProcessing(true);

    try {
      const buffer = await file.arrayBuffer();

      if (selectedChannel === 'lighthouse') {
        const parsed = parseLighthouseExcelFile(buffer, file.name, hotel);
        const firstRec = parsed.records[0];
        const previewComps = firstRec?.competitors.slice(0, 5) || [];
        const headers = [
          'Date',
          'Demande',
          parsed.metadata.referenceHotel || 'Hôtel Référence',
          ...previewComps.map((c) => c.name),
        ];

        const rows = parsed.records.slice(0, 12).map((rec) => {
          const refVal =
            rec.folkestone.status === 'disponible' && rec.folkestone.rate !== null
              ? `${rec.folkestone.rate}€`
              : rec.folkestone.statusLabel;
          const compCells = previewComps.map((pc) => {
            const matched = rec.competitors.find((c) => c.name === pc.name);
            if (!matched) return '—';
            if (matched.status === 'disponible' && matched.rate !== null) return `${matched.rate}€`;
            return matched.statusLabel || 'Complet';
          });
          const demandVal = rec.demandIndexFromFile ?? rec.demandIndex;
          return [rec.dateStr, demandVal !== null && demandVal !== undefined ? `${demandVal}%` : 'N/D', refVal, ...compCells];
        });

        setSelectedFile({
          name: file.name,
          size: `${(file.size / 1024).toFixed(1)} Ko`,
          rows,
          headers,
          sourceType: 'lighthouse',
          totalParsedRows: parsed.records.length,
          dateRange: parsed.metadata.dateRange,
          parsedLighthouseDataset: parsed,
        });

        if (onShowToast) {
          onShowToast(`Fichier Lighthouse "${file.name}" analysé (${parsed.records.length} dates extraites)`);
        }
      } else {
        const parsedOp = parseOperationalSpreadsheetFile(
          buffer,
          file.name,
          selectedChannel === 'dedge' ? 'dedge' : 'pms',
          hotel
        );

        setSelectedFile({
          name: file.name,
          size: `${(file.size / 1024).toFixed(1)} Ko`,
          rows: parsedOp.previewRows,
          headers: parsedOp.headers,
          sourceType: selectedChannel,
          totalParsedRows: parsedOp.records.length,
          dateRange: parsedOp.dateRange,
          parsedOperational: parsedOp,
        });

        if (onShowToast) {
          onShowToast(
            `Fichier ${selectedChannel.toUpperCase()} "${file.name}" analysé (${parsedOp.records.length} dates exploitées)`
          );
        }
      }
    } catch (err: any) {
      const msg = err?.message || 'Impossible de lire ce fichier Excel/CSV.';
      setUploadError(msg);
      setSelectedFile(null);
      if (onShowToast) onShowToast(`Erreur d'analyse : ${msg}`);
    } finally {
      setIsProcessing(false);
    }
  };

  const handleConfirmInjection = () => {
    if (!selectedFile) return;

    if (selectedFile.sourceType === 'lighthouse' && selectedFile.parsedLighthouseDataset) {
      saveImportedLighthouseDataset(targetHotelId, selectedFile.parsedLighthouseDataset);
      if (hotel) {
        recalculateHotelRateIntelligence(hotel);
        refreshPlanningRecommendationsFromRM(hotel);
        setCentralInsights(getCompetitiveIntelligenceInsights(hotel));
      }
      void upsertLighthouseBatchToSupabase(targetHotelId, selectedFile.parsedLighthouseDataset);
      setActiveImportedLh(selectedFile.parsedLighthouseDataset);
      setCentralBatches(getCompetitiveBatches(targetHotelId));
      emitRMSUpdate(targetHotelId, 'import', selectedFile.name);
    } else if (selectedFile.parsedOperational) {
      const opResult = selectedFile.parsedOperational;
      saveOperationalRecords(
        targetHotelId,
        opResult.records,
        {
          sourceType: opResult.sourceType,
          fileName: opResult.fileName,
          dateRange: opResult.dateRange,
          headers: opResult.headers,
        },
        { silent: true }
      );
      setOperationalBatches(getOperationalUploadBatches(targetHotelId));
      if (hotel) {
        const invRows = opResult.records.filter((r) => r.remainingRooms !== null);
        if (invRows.length > 0) {
          const stamp = new Date().toISOString();
          void Promise.all(
            invRows.map((rec) =>
              reconcileExternalDEdgeAvailability({
                hotel,
                stayDate: rec.dateStr,
                incomingAvailable: rec.remainingRooms as number,
                source: opResult.sourceType === 'dedge_planning' ? 'dedge_sync' : 'excel_import',
                externalTimestampIso: stamp,
                externalSyncId: `${opResult.fileName}::${rec.dateStr}::${stamp.slice(0, 16)}`,
                note: `Import ${opResult.fileName}`,
              })
            )
          ).then(() => {
            recalculateHotelRateIntelligence(hotel);
            refreshPlanningRecommendationsFromRM(hotel);
            emitRMSUpdate(targetHotelId, 'inventory', opResult.fileName);
          });
        }
        recalculateHotelRateIntelligence(hotel);
        refreshPlanningRecommendationsFromRM(hotel);
        setCentralInsights(getCompetitiveIntelligenceInsights(hotel));
      }
      emitRMSUpdate(targetHotelId, 'import', opResult.fileName);
    }

    const newRec: UploadedDataRecord = {
      id: `rec-${Date.now()}`,
      sourceType: selectedFile.sourceType,
      fileName: selectedFile.name,
      uploadedAt: `${new Date().toLocaleDateString('fr-FR')} à ${new Date().toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}`,
      rowCount: selectedFile.totalParsedRows,
      dateRange: selectedFile.dateRange,
      status: 'synced',
      fileSize: selectedFile.size,
    };

    setRecords((prev) => [newRec, ...prev]);

    if (onDataImported) {
      onDataImported(selectedFile.sourceType, newRec.rowCount);
    }

    if (onShowToast) {
      onShowToast(
        `Données ${selectedFile.sourceType.toUpperCase()} historisées (${newRec.rowCount} dates propagées vers Pricing Intelligent, Planning & Prévisions)`
      );
    }

    setSelectedFile(null);
  };

  const handleResetLighthouseDemo = () => {
    clearImportedLighthouseDatasets(targetHotelId);
    clearOperationalRecords(targetHotelId);
    if (hotel) {
      recalculateHotelRateIntelligence(hotel);
      refreshPlanningRecommendationsFromRM(hotel);
      setCentralInsights(getCompetitiveIntelligenceInsights(hotel));
    }
    setActiveImportedLh(null);
    setCentralBatches(getCompetitiveBatches(targetHotelId));
    setOperationalBatches([]);
    if (onShowToast) {
      onShowToast('Base importée réinitialisée (Lighthouse & D-EDGE/PMS effacés).');
    }
  };

  const handleDeleteRecord = (id: string) => {
    setRecords((prev) => prev.filter((r) => r.id !== id));
    if (onShowToast) onShowToast('Historique d’importation mis à jour');
  };

  return (
    <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/90 dark:border-slate-800 p-6 shadow-2xs space-y-6">
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 border-b border-slate-100 dark:border-slate-800/80 pb-5">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <span className="w-8 h-8 rounded-xl bg-violet-600/10 text-violet-700 dark:text-violet-300 flex items-center justify-center">
              <FileSpreadsheet className="w-4 h-4" />
            </span>
            <div className="flex items-center gap-2">
              <h3 className="font-bold text-slate-900 dark:text-slate-100 text-base">
                Importation des Fichiers Excel & CSV (Mode Alternatif Hors-API)
              </h3>
              <span className="text-[10px] font-bold uppercase bg-amber-100 dark:bg-amber-900/40 text-amber-800 dark:text-amber-300 px-2 py-0.5 rounded-full border border-amber-200 dark:border-amber-800/70">
                En attente d&apos;API D-EDGE & Lighthouse
              </span>
            </div>
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400 max-w-3xl leading-relaxed">
            Dans l&apos;attente de l&apos;activation technique des accès API directs, importez manuellement vos exports de veille tarifaire <strong>Lighthouse</strong>, vos extractions d&apos;inventaire <strong>D-EDGE CRS</strong> et vos rapports de clôture <strong>PMS Night Audit</strong> (Opera, Protel, Mews, Medialog).
          </p>
        </div>

        {hotel && (
          <div className="bg-slate-50 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-800/80 px-3.5 py-2 rounded-xl text-right shrink-0">
            <div className="text-[10px] text-slate-400 font-semibold uppercase">Établissement Cible</div>
            <div className="text-xs font-bold text-slate-900 dark:text-slate-100">{hotel.name}</div>
          </div>
        )}
      </div>

      {/* Direct Link to Pricing Intelligence View */}
      {onNavigateToPricing && (
        <div className="bg-gradient-to-r from-violet-500/10 via-indigo-500/10 to-transparent dark:bg-none dark:bg-slate-900 border border-violet-200 dark:border-violet-800/70 p-4 rounded-2xl flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-violet-600 text-white flex items-center justify-center shadow-2xs shrink-0">
              <TrendingUp className="w-4 h-4" />
            </div>
            <div>
              <div className="text-xs font-bold text-slate-900 dark:text-slate-100">
                Pricing Intelligence — Positionnement & Recommandations
              </div>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Analyse concurrentielle, positionnement tarifaire et recommandations de prix optimisées par Flowtym RM.
              </p>
            </div>
          </div>
          <button
            onClick={onNavigateToPricing}
            className="inline-flex items-center gap-1.5 px-4 py-2 bg-violet-600 hover:bg-violet-700 text-white rounded-xl text-xs font-bold transition-all shadow-2xs shrink-0 cursor-pointer"
          >
            <span>Ouvrir Pricing Intelligence</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* 3 Source Channel Selectors */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        {/* Lighthouse Channel */}
        <div
          onClick={() => {
            setSelectedChannel('lighthouse');
            setSelectedFile(null);
          }}
          className={`p-4 rounded-2xl border transition-all cursor-pointer space-y-2 relative ${
            selectedChannel === 'lighthouse'
              ? 'bg-amber-50/50 dark:bg-amber-950/35 border-amber-400 dark:border-amber-700/70 shadow-xs ring-1 ring-amber-300 dark:ring-amber-500/25'
              : 'bg-slate-50/60 dark:bg-slate-800/50 border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800/80'
          }`}
        >
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <TrendingUp className="w-4 h-4 text-amber-600 dark:text-amber-400" />
              <span className="font-bold text-slate-900 dark:text-slate-100 text-xs">1. Lighthouse Rate Insight</span>
            </div>
            {selectedChannel === 'lighthouse' && (
              <span className="w-2 h-2 rounded-full bg-amber-600" />
            )}
          </div>
          <p className="text-[11px] text-slate-600 dark:text-slate-400 leading-relaxed">
            Tarifs compset, sold-out concurrents, parité tarifaire et relevés OTA.
          </p>
          <div className="pt-2 border-t border-slate-200/50 dark:border-slate-800/70 flex items-center justify-between">
            <span className="text-[10px] font-semibold text-slate-500 dark:text-slate-400">Formats : .xlsx, .csv</span>
            <button
              onClick={(e) => {
                e.stopPropagation();
                handleDownloadTemplate('lighthouse');
              }}
              className="text-[10px] font-bold text-amber-700 dark:text-amber-300 hover:underline flex items-center gap-1"
            >
              <Download className="w-3 h-3" />
              <span>Modèle Excel</span>
            </button>
          </div>
        </div>

        {/* D-EDGE Channel */}
        <div
          onClick={() => {
            setSelectedChannel('dedge');
            setSelectedFile(null);
          }}
          className={`p-4 rounded-2xl border transition-all cursor-pointer space-y-2 relative ${
            selectedChannel === 'dedge'
              ? 'bg-indigo-50/50 dark:bg-indigo-950/35 border-indigo-400 dark:border-indigo-700/70 shadow-xs ring-1 ring-indigo-300 dark:ring-indigo-500/25'
              : 'bg-slate-50/60 dark:bg-slate-800/50 border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800/80'
          }`}
        >
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Activity className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
              <span className="font-bold text-slate-900 dark:text-slate-100 text-xs">2. D-EDGE CRS & Distribution</span>
            </div>
            {selectedChannel === 'dedge' && (
              <span className="w-2 h-2 rounded-full bg-indigo-600" />
            )}
          </div>
          <p className="text-[11px] text-slate-600 dark:text-slate-400 leading-relaxed">
            Stock restant, inventaire chambres, tarifs BAR actuels et restrictions Min Stay.
          </p>
          <div className="pt-2 border-t border-slate-200/50 dark:border-slate-800/70 flex items-center justify-between">
            <span className="text-[10px] font-semibold text-slate-500 dark:text-slate-400">Formats : .xlsx, .csv</span>
            <button
              onClick={(e) => {
                e.stopPropagation();
                handleDownloadTemplate('dedge');
              }}
              className="text-[10px] font-bold text-indigo-700 dark:text-indigo-300 hover:underline flex items-center gap-1"
            >
              <Download className="w-3 h-3" />
              <span>Modèle Excel</span>
            </button>
          </div>
        </div>

        {/* PMS Night Audit Channel */}
        <div
          onClick={() => {
            setSelectedChannel('pms');
            setSelectedFile(null);
          }}
          className={`p-4 rounded-2xl border transition-all cursor-pointer space-y-2 relative ${
            selectedChannel === 'pms'
              ? 'bg-violet-50/50 dark:bg-violet-950/35 border-violet-400 dark:border-violet-700/70 shadow-xs ring-1 ring-violet-300 dark:ring-violet-500/25'
              : 'bg-slate-50/60 dark:bg-slate-800/50 border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800/80'
          }`}
        >
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Server className="w-4 h-4 text-violet-600 dark:text-violet-400" />
              <span className="font-bold text-slate-900 dark:text-slate-100 text-xs">3. PMS Night Audit & Pickup</span>
            </div>
            {selectedChannel === 'pms' && (
              <span className="w-2 h-2 rounded-full bg-violet-600" />
            )}
          </div>
          <p className="text-[11px] text-slate-600 dark:text-slate-400 leading-relaxed">
            Clôture journalière, OTB %, Pickup 24h/72h/7d, lead times et annulations.
          </p>
          <div className="pt-2 border-t border-slate-200/50 dark:border-slate-800/70 flex items-center justify-between">
            <span className="text-[10px] font-semibold text-slate-500 dark:text-slate-400">Opera, Protel, Mews</span>
            <button
              onClick={(e) => {
                e.stopPropagation();
                handleDownloadTemplate('pms');
              }}
              className="text-[10px] font-bold text-violet-700 dark:text-violet-300 hover:underline flex items-center gap-1"
            >
              <Download className="w-3 h-3" />
              <span>Modèle Excel</span>
            </button>
          </div>
        </div>
      </div>

      {/* Drag & Drop Upload Zone */}
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDragActive(true);
        }}
        onDragLeave={(e) => {
          e.preventDefault();
          setDragActive(false);
        }}
        onDrop={(e) => {
          e.preventDefault();
          setDragActive(false);
          handleFileDrop(e.dataTransfer.files);
        }}
        className={`border-2 border-dashed rounded-3xl p-8 text-center transition-all ${
          dragActive
            ? 'border-violet-600 bg-violet-50/60 dark:bg-violet-950/40 scale-[1.005]'
            : 'border-slate-200 dark:border-slate-800 hover:border-violet-300 dark:hover:border-violet-600/70 bg-slate-50/40 dark:bg-slate-800/40'
        }`}
      >
        <div className="max-w-md mx-auto space-y-3">
          <div className="w-12 h-12 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-2xs flex items-center justify-center mx-auto text-violet-600 dark:text-violet-400">
            {isProcessing ? (
              <RefreshCw className="w-6 h-6 animate-spin text-violet-600 dark:text-violet-400" />
            ) : (
              <Upload className="w-6 h-6" />
            )}
          </div>

          <div>
            <h4 className="font-bold text-slate-900 dark:text-slate-100 text-sm">
              Déposez votre fichier Excel pour :{' '}
              <span className="text-violet-700 dark:text-violet-300">
                {selectedChannel === 'lighthouse'
                  ? 'Lighthouse Rate Insight'
                  : selectedChannel === 'dedge'
                  ? 'D-EDGE CRS'
                  : 'PMS Night Audit'}
              </span>
            </h4>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
              Glissez-déposez un fichier <strong>.xlsx</strong>, <strong>.xls</strong> ou <strong>.csv</strong> ou cliquez ci-dessous
            </p>
          </div>

          <div className="flex items-center justify-center gap-3 pt-2">
            <label className="px-4 py-2 bg-violet-600 hover:bg-violet-700 text-white rounded-xl text-xs font-bold transition-all shadow-xs cursor-pointer inline-flex items-center gap-1.5">
              <Upload className="w-3.5 h-3.5" />
              <span>Sélectionner un fichier</span>
              <input
                type="file"
                accept=".xlsx,.xls,.csv"
                className="hidden"
                onChange={(e) => handleFileDrop(e.target.files)}
              />
            </label>

            <button
              onClick={() => handleDownloadTemplate(selectedChannel)}
              className="px-4 py-2 text-xs font-bold text-slate-700 dark:text-slate-300 hover:text-slate-900 dark:hover:text-slate-100 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl hover:bg-slate-50 dark:hover:bg-slate-800/80 transition-colors flex items-center gap-1.5 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400" />
              <span>Télécharger le modèle vierge</span>
            </button>
          </div>
        </div>
      </div>

      {/* Active Imported Sources Banner & Centralized Historized Repository Status */}
      {(activeImportedLh || operationalBatches.length > 0) && (
        <div className="bg-emerald-50/70 dark:bg-emerald-950/35 border border-emerald-200 dark:border-emerald-800/70 p-4 rounded-2xl space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-start gap-3">
              <CheckCircle2 className="w-5 h-5 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
              <div className="space-y-1">
                {activeImportedLh && (
                  <>
                    <div className="text-xs font-bold text-emerald-950 dark:text-emerald-100">
                      Base Concurrentielle Active : <span className="font-mono">{activeImportedLh.metadata.fileName}</span>
                    </div>
                    <p className="text-[11px] text-emerald-800 dark:text-emerald-300 tabular-nums">
                      {activeImportedLh.records.length} dates ({activeImportedLh.metadata.dateRange}) ·{' '}
                      {activeImportedLh.records[0]?.competitors.length ?? 0} concurrents ·{' '}
                      {centralInsights ? `${centralInsights.totalSnapshots} relevés historisés (${centralInsights.totalBatches} import(s))` : 'Synchronisé avec Pricing Intelligent, Planning & Rapports'}
                    </p>
                  </>
                )}
                {operationalBatches.length > 0 && (
                  <div className="text-xs font-bold text-indigo-950 dark:text-indigo-100">
                    Données Opérationnelles D-EDGE / PMS Actives : <span className="font-mono">{operationalBatches[0].fileName}</span>{' '}
                    <span className="font-normal text-[11px] text-indigo-800 dark:text-indigo-300">
                      ({operationalBatches[0].rowCount} dates · {operationalBatches[0].dateRange})
                    </span>
                  </div>
                )}
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {onNavigateToPricing && (
                <button
                  type="button"
                  onClick={onNavigateToPricing}
                  className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold transition-colors cursor-pointer"
                >
                  Voir dans Pricing Intelligence
                </button>
              )}
              <button
                type="button"
                onClick={handleResetLighthouseDemo}
                className="px-3 py-1.5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:text-rose-600 rounded-xl text-xs font-semibold transition-colors cursor-pointer"
              >
                Réinitialiser base
              </button>
            </div>
          </div>

          {activeImportedLh && centralInsights && centralInsights.hasRealData && (
            <div className="pt-3 border-t border-emerald-200/70 dark:border-emerald-800/60 grid grid-cols-2 sm:grid-cols-5 gap-2 text-[11px] tabular-nums">
              {HORIZON_DEFINITIONS.map((h) => {
                const cov = centralInsights.horizonsCoverage[h.horizon];
                return (
                  <div
                    key={h.horizon}
                    className="bg-white/80 dark:bg-slate-900/70 border border-emerald-200/60 dark:border-emerald-800/50 rounded-xl px-2.5 py-1.5"
                  >
                    <div className="text-[10px] font-semibold text-slate-500 dark:text-slate-400">{h.label}</div>
                    <div className="font-bold text-slate-900 dark:text-slate-100">
                      {cov.availableCount > 0 ? `${cov.availableCount}/${cov.totalCount} séries` : 'En attente d’historique'}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {centralBatches.length > 0 && (
        <div className="bg-slate-50/80 dark:bg-slate-800/40 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-bold text-slate-900 dark:text-slate-100">
              <Database className="w-4 h-4 text-violet-600 dark:text-violet-400" />
              <span>Journal d&apos;Historisation Concurrentielle (Append-Only · {centralBatches.length} relevé(s))</span>
            </div>
            <span className="text-[11px] text-slate-500 dark:text-slate-400">
              Traçabilité : chambre · plan tarifaire · conditions · date &amp; heure de relevé
            </span>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
            {centralBatches.slice(0, 4).map((b) => (
              <div
                key={b.batchId}
                className="bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 rounded-xl px-3 py-2 text-[11px] space-y-1"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono font-bold text-slate-900 dark:text-slate-100 truncate">{b.fileName}</span>
                  <span className="text-slate-500 dark:text-slate-400 shrink-0 tabular-nums">
                    {new Date(b.observedAt).toLocaleString('fr-FR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}
                  </span>
                </div>
                <div className="text-slate-600 dark:text-slate-400 flex flex-wrap items-center gap-x-2 gap-y-0.5 tabular-nums">
                  <span>{b.snapshotsCount} relevés</span>
                  <span>·</span>
                  <span>{b.competitorsCount} concurrents</span>
                  <span>·</span>
                  <span>{b.roomTypes.join(', ') || 'Chambre Standard'}</span>
                  <span>·</span>
                  <span>{b.ratePlans.join(', ') || 'BAR'}</span>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Parse Error Banner */}
      {uploadError && (
        <div className="bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/70 p-4 rounded-2xl flex items-start gap-3 text-xs text-rose-900 dark:text-rose-200">
          <AlertTriangle className="w-5 h-5 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
          <div className="flex-1">
            <div className="font-bold">Échec de l&apos;analyse du fichier</div>
            <p className="mt-0.5 text-[11px]">{uploadError}</p>
          </div>
          <button
            type="button"
            onClick={() => setUploadError(null)}
            className="text-xs font-bold text-rose-700 dark:text-rose-300 hover:underline cursor-pointer"
          >
            Fermer
          </button>
        </div>
      )}

      {/* Preview Table of Uploaded File */}
      {selectedFile && (
        <div className="border border-violet-200 dark:border-violet-800/70 bg-violet-50/30 dark:bg-violet-950/30 rounded-2xl p-5 space-y-4 animate-in fade-in duration-200">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-violet-200/60 pb-3">
            <div className="flex items-center gap-2.5">
              <FileCheck className="w-5 h-5 text-emerald-600 dark:text-emerald-400" />
              <div>
                <h4 className="text-xs font-bold text-slate-900 dark:text-slate-100">
                  Prévisualisation réelle ({selectedFile.totalParsedRows} dates/lignes détectées) :{' '}
                  <span className="font-mono">{selectedFile.name}</span>
                </h4>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  Canal : <strong>{selectedFile.sourceType.toUpperCase()}</strong> · Taille : {selectedFile.size} · Période : {selectedFile.dateRange}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <button
                onClick={() => setSelectedFile(null)}
                className="px-3 py-1.5 text-xs font-semibold text-slate-600 dark:text-slate-400 hover:bg-white dark:hover:bg-slate-900 rounded-lg cursor-pointer"
              >
                Annuler
              </button>
              <button
                onClick={handleConfirmInjection}
                className="px-4 py-1.5 text-xs font-bold bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl shadow-xs transition-all flex items-center gap-1.5 cursor-pointer"
              >
                <CheckCircle2 className="w-3.5 h-3.5" />
                <span>Valider et Injecter dans le Moteur RM</span>
              </button>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs bg-white dark:bg-slate-900 rounded-xl border border-violet-100 dark:border-violet-900/60 overflow-hidden">
              <thead className="bg-slate-50 dark:bg-slate-800/60 text-[10px] font-bold uppercase text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800">
                <tr>
                  {selectedFile.headers.map((h, i) => (
                    <th key={i} className="py-2.5 px-3 whitespace-nowrap">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 text-slate-700 dark:text-slate-300">
                {selectedFile.rows.map((row, idx) => (
                  <tr key={idx} className="hover:bg-violet-50/40 transition-colors">
                    {row.map((cell: any, cIdx: number) => {
                      const cellText = String(cell ?? '');
                      return (
                        <td key={cIdx} className="py-2.5 px-3 whitespace-nowrap tabular-nums">
                          {cIdx === 2 && selectedFile.sourceType === 'lighthouse' ? (
                            <span className="font-bold text-violet-800 dark:text-violet-300">{cellText}</span>
                          ) : cellText === 'Complet' || cellText === 'Sold-Out' || cellText === 'Épuisé' ? (
                            <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-rose-100 dark:bg-rose-900/40 text-rose-700 dark:text-rose-300">
                              {cellText}
                            </span>
                          ) : cellText.startsWith('+') ? (
                            <span className="text-emerald-700 dark:text-emerald-300 font-bold">{cellText}</span>
                          ) : (
                            cellText
                          )}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Uploads History Table */}
      <div className="space-y-3 pt-2">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Clock className="w-4 h-4 text-slate-500 dark:text-slate-400" />
            <h4 className="text-xs font-bold text-slate-900 dark:text-slate-100 uppercase tracking-wider">
              Historique des Fichiers Excel Importés ({records.length})
            </h4>
          </div>
          <span className="text-[11px] text-slate-400">
            Chaque import ajoute un relevé horodaté sans écraser l&apos;historique et met à jour le Moteur RM
          </span>
        </div>

        <div className="overflow-x-auto border border-slate-200/90 dark:border-slate-800 rounded-2xl bg-white dark:bg-slate-900 shadow-2xs">
          <table className="w-full text-left text-xs text-slate-600 dark:text-slate-400">
            <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800 text-[11px] font-bold uppercase text-slate-500 dark:text-slate-400">
              <tr>
                <th className="py-3 px-4">Date Import</th>
                <th className="py-3 px-4">Canal / Source</th>
                <th className="py-3 px-4">Nom du Fichier</th>
                <th className="py-3 px-4 text-center">Lignes Traitées</th>
                <th className="py-3 px-4">Période Couverte</th>
                <th className="py-3 px-4 text-center">Statut RM</th>
                <th className="py-3 px-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
              {records.map((rec) => (
                <tr key={rec.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/60 transition-colors">
                  <td className="py-3 px-4 font-medium text-slate-700 dark:text-slate-300 whitespace-nowrap">
                    {rec.uploadedAt}
                  </td>
                  <td className="py-3 px-4 whitespace-nowrap">
                    <span
                      className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider ${
                        rec.sourceType === 'lighthouse'
                          ? 'bg-amber-100 dark:bg-amber-900/40 text-amber-800 dark:text-amber-300'
                          : rec.sourceType === 'dedge'
                          ? 'bg-indigo-100 dark:bg-indigo-900/40 text-indigo-800 dark:text-indigo-300'
                          : 'bg-violet-100 dark:bg-violet-900/40 text-violet-800 dark:text-violet-300'
                      }`}
                    >
                      {rec.sourceType === 'lighthouse'
                        ? 'Lighthouse'
                        : rec.sourceType === 'dedge'
                        ? 'D-EDGE CRS'
                        : 'PMS Audit'}
                    </span>
                  </td>
                  <td className="py-3 px-4 font-mono font-medium text-slate-900 dark:text-slate-100 truncate max-w-xs">
                    {rec.fileName}
                  </td>
                  <td className="py-3 px-4 text-center font-bold text-slate-900 dark:text-slate-100 tabular-nums">
                    {rec.rowCount} lignes
                  </td>
                  <td className="py-3 px-4 text-slate-500 dark:text-slate-400 whitespace-nowrap">{rec.dateRange}</td>
                  <td className="py-3 px-4 text-center whitespace-nowrap">
                    <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/40 px-2 py-0.5 rounded-md border border-emerald-200 dark:border-emerald-800/70">
                      <CheckCircle2 className="w-3 h-3 text-emerald-600 dark:text-emerald-400" />
                      <span>Synchronisé</span>
                    </span>
                  </td>
                  <td className="py-3 px-4 text-right whitespace-nowrap">
                    <button
                      onClick={() => handleDeleteRecord(rec.id)}
                      title="Supprimer cet historique d'import"
                      className="p-1.5 text-slate-400 hover:text-rose-600 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
