/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 * 
 * FLOWTYM EVENT INTELLIGENCE — MOTEUR DE REVENUE MANAGEMENT ET DE DÉCISION TARIFAIRE
 * Conçu selon les meilleures pratiques internationales du Revenue Management hôtelier :
 * - Tableau de Recommandation Tarifaire à 21 colonnes obligatoires (Section 5)
 * - Indicateurs croisés Lighthouse (médian, moyen, min, max, comparabilité, tendances J-1/J-3/J-7)
 * - Indicateurs D-EDGE Planning (Pickup 24h/J-1, 3j, 7j, vitesse d'absorption, stock restant)
 * - Indicateurs D-EDGE Réservations (CA hébergement net réparti par nuitée, ADR, RevPAR sur 45 ch., Lead Time)
 * - Explication épistémologique en 5 niveaux (Faits, Analyse, Prévision, Action, Hypothèses)
 * - Validation humaine obligatoire (Accepter, Refuser, Modifier avec motif normalisé)
 * - Moteur d'apprentissage contrôlé, mesurable et réversible avec journal d'audit complet
 */

import React, { useState, useMemo, useEffect, useLayoutEffect, useRef, useCallback } from 'react';
import {
  TrendingUp,
  DollarSign,
  Calendar,
  AlertTriangle,
  CheckCircle2,
  Sliders,
  Download,
  Upload,
  RefreshCw,
  Search,
  Filter,
  ArrowUpRight,
  ArrowDownRight,
  ChevronDown,
  ChevronUp,
  Building,
  Sparkles,
  Zap,
  Check,
  X,
  FileSpreadsheet,
  Layers,
  ArrowRight,
  Info,
  Clock,
  ShieldAlert,
  ChevronLeft,
  ChevronRight as ChevronRightIcon,
  HelpCircle,
  Trophy,
  History,
  BookOpen,
  PieChart,
  BarChart3,
  Award,
  ToggleLeft,
  ToggleRight,
  Percent,
  BedDouble,
  Users,
  Activity,
  Settings,
  ShieldCheck,
  AlertOctagon,
  RotateCcw,
  Lock,
  SlidersHorizontal,
  Eye,
  EyeOff,
  Database,
  Edit3,
  Loader2,
  AlertCircle,
  Copy,
  ExternalLink,
} from 'lucide-react';
import {
  ResponsiveContainer,
  ComposedChart,
  Line,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
  Area,
} from 'recharts';
import { Hotel, EventItem } from '../../types';
import { useTheme } from '../../contexts/ThemeContext';
import { useAuth } from '../../contexts/AuthContext';
import {
  DailyRateIntelligence,
  getTodayDateStr,
  HOTEL_TOTAL_ROOMS,
  RATE_FLOOR_EUR,
  RATE_CEILING_EUR,
  CompetitorMeta,
  RoomCategory,
  RMModificationReasonCode,
  RM_MODIFICATION_REASONS,
  RMDecisionAuditRecord,
  RMLearnedCalibrationRule,
  calculateCompsetRanking,
  getRateIntelligenceRecords,
  getDecisionAuditLog,
  getLearnedCalibrationRules,
  toggleLearnedCalibrationRule,
  exportRateGridToCSV,
  recalculateHotelRateIntelligence,
} from '../../services/rateIntelligenceService';
import {
  getCompetitiveIntelligenceInsights,
  getAllCentralizedCompetitiveSummaries,
  HORIZON_DEFINITIONS,
  EvolutionHorizon,
  CentralizedDayMarketSummary,
  RateEvolutionMetric,
} from '../../services/competitiveRateRepository';
import { addDaysIso, formatIsoDateFr, parseIsoDateMidday } from '../../utils/eventFilterUtils';
import { getHotelRMSConfig } from '../../services/rmsSettingsService';
import {
  hydrateRatePlanningState,
  validateRateSuggestionUnified,
  applyAllRateSuggestionsUnified,
  syncInventoryAvailabilityToPlanning,
} from '../../services/ratePlanningSyncService';
import {
  hydrateInventoryAvailabilityFromSupabase,
  syncPendingInventoryFallbackToSupabase,
  getDailyInventoryState,
  getDailyInventoryHistoryForDate,
  updateManualAvailableRooms,
  DailyInventoryHistoryEntry,
  resolveBaselineAvailableRooms,
} from '../../services/inventoryAvailabilityService';
import { emitRMSUpdate } from '../../services/rmsMetricsEngine';
import { exportCompleteHistoricalExcel } from '../../services/excelHistoricalExportService';
import { LighthouseCompetitiveIntelligenceView } from './LighthouseCompetitiveIntelligenceView';
import { HistoricalDataImportView } from './HistoricalDataImportView';
import { BacktestingValidationDashboard } from './BacktestingValidationDashboard';
import { PredictiveRecommendationDetailDrawer } from './PredictiveRecommendationDetailDrawer';
import { computeFullPredictivePricingRecommendation } from '../../services/predictiveRevenueEngine';
import { FullPredictivePricingRecommendation } from '../../types/historicalData';
import { getActiveImportedLighthouseDataset, LighthouseExtractionDataset } from '../../services/lighthouseAnalysisEngine';
import { INVENTORY_AVAILABILITY_MIGRATION_SQL, RATE_VALIDATION_MIGRATION_SQL } from '../../supabase/schemaSqlString';
import { getSupabaseCredentials } from '../../services/supabaseClient';

export type ColumnId =
  | 'date_day'
  | 'event'
  | 'demand'
  | 'current_bar'
  | 'compset_rank'
  | 'lh_median'
  | 'lh_avg'
  | 'lh_range'
  | 'pickup'
  | 'dispo'
  | 'occ'
  | 'adr'
  | 'revpar'
  | 'lead_time'
  | 'suggested'
  | 'safety_alert'
  | 'delta'
  | 'strategy'
  | 'justification'
  | 'confidence'
  | 'validation';

export interface ColumnDefinition {
  id: ColumnId;
  colNumber: string;
  name: string;
  group: 'contexte' | 'pricing' | 'dedge' | 'decision';
  groupLabel: string;
  description: string;
  defaultVisible: boolean;
  required?: boolean;
}

export const RM_COLUMN_DEFINITIONS: ColumnDefinition[] = [
  // Contexte
  { id: 'date_day', colNumber: '1-2', name: 'Date & Jour', group: 'contexte', groupLabel: 'Contexte Calendrier', description: 'Date de séjour, jour de la semaine et horodatage', defaultVisible: true, required: true },
  { id: 'event', colNumber: '3', name: 'Événement', group: 'contexte', groupLabel: 'Contexte Calendrier', description: 'Événement détecté, catégorie et score d\'impact RM', defaultVisible: true },
  { id: 'demand', colNumber: '4', name: 'Demande Marché', group: 'contexte', groupLabel: 'Contexte Calendrier', description: 'Niveau global de tension de marché sur la zone géographique de l\'hôtel', defaultVisible: true },

  // Pricing & Concurrence Lighthouse
  { id: 'current_bar', colNumber: '5', name: 'Mon Tarif Actuel', group: 'pricing', groupLabel: 'Pricing & Concurrence Lighthouse', description: 'BAR actuel commercialisé dans le CRS D-EDGE et Min Stay', defaultVisible: true },
  { id: 'compset_rank', colNumber: '—', name: 'Pos. Compset', group: 'pricing', groupLabel: 'Pricing & Concurrence Lighthouse', description: 'Classement de mon hôtel face au panel concurrentiel actif (jusqu\'à 10 hôtels)', defaultVisible: true },
  { id: 'lh_median', colNumber: '6', name: 'Médian Lighthouse', group: 'pricing', groupLabel: 'Pricing & Concurrence Lighthouse', description: 'Tarif médian du set concurrentiel direct (hors épuisés / non disponibles)', defaultVisible: true },
  { id: 'lh_avg', colNumber: '7', name: 'Moyen Lighthouse', group: 'pricing', groupLabel: 'Pricing & Concurrence Lighthouse', description: 'Tarif moyen arithmétique du compset exploitable', defaultVisible: true },
  { id: 'lh_range', colNumber: '8-9', name: 'Min / Max Compset', group: 'pricing', groupLabel: 'Pricing & Concurrence Lighthouse', description: 'Corridor tarifaire observé chez les concurrents disponibles', defaultVisible: true },

  // D-EDGE Planning & Réservations
  { id: 'pickup', colNumber: '10', name: 'Pickup 24h (J-1)', group: 'dedge', groupLabel: 'D-EDGE Planning & Réservations', description: 'Accélération des réservations sur les dernières 24h', defaultVisible: true },
  { id: 'dispo', colNumber: '11', name: 'Disponibilité (Stock)', group: 'dedge', groupLabel: 'D-EDGE Planning & Réservations', description: 'Chambres restantes à vendre sur la capacité totale de l\'hôtel', defaultVisible: true },
  { id: 'occ', colNumber: '12', name: 'Occupation OTB (%)', group: 'dedge', groupLabel: 'D-EDGE Planning & Réservations', description: 'Taux de remplissage actuel de l\'hôtel', defaultVisible: true },
  { id: 'adr', colNumber: '13', name: 'ADR Net Réalisé', group: 'dedge', groupLabel: 'D-EDGE Planning & Réservations', description: 'Prix moyen net hébergement des nuitées acquises', defaultVisible: true },
  { id: 'revpar', colNumber: '14', name: 'RevPAR', group: 'dedge', groupLabel: 'D-EDGE Planning & Réservations', description: 'Revenu par chambre disponible rapporté à la capacité totale de l\'hôtel', defaultVisible: true },
  { id: 'lead_time', colNumber: '15', name: 'Lead Time', group: 'dedge', groupLabel: 'D-EDGE Planning & Réservations', description: 'Fenêtre d\'anticipation d\'achat dominante', defaultVisible: true },

  // Décision Revenue Management
  { id: 'suggested', colNumber: '16', name: 'Tarif Suggéré RM', group: 'decision', groupLabel: 'Décision Revenue Management', description: 'Recommandation algorithmique calculée par le moteur', defaultVisible: true, required: true },
  { id: 'safety_alert', colNumber: '🚨', name: 'Alertes Bornes Sécurité', group: 'decision', groupLabel: 'Décision Revenue Management', description: 'Garde-fous planchers, plafonds et seuils de variation configurés par hôtel', defaultVisible: true },
  { id: 'delta', colNumber: '17', name: 'Écart (€ / %)', group: 'decision', groupLabel: 'Décision Revenue Management', description: 'Variation entre le tarif suggéré et le tarif actuel commercialisé', defaultVisible: true },
  { id: 'strategy', colNumber: '18', name: 'Stratégie Yield', group: 'decision', groupLabel: 'Décision Revenue Management', description: 'Levier de yield activé (Hausse dynamique, Préservation, etc.)', defaultVisible: true },
  { id: 'justification', colNumber: '19', name: 'Explication RM', group: 'decision', groupLabel: 'Décision Revenue Management', description: 'Synthèse factuelle et analytique justifiant la recommandation', defaultVisible: true },
  { id: 'confidence', colNumber: '20', name: 'Indice Confiance (%)', group: 'decision', groupLabel: 'Décision Revenue Management', description: 'Fiabilité statistique et complétude des signaux', defaultVisible: true },
  { id: 'validation', colNumber: '21', name: 'Validation Humaine', group: 'decision', groupLabel: 'Décision Revenue Management', description: 'Boutons d\'action : Valider, Ajuster, Refuser', defaultVisible: true, required: true },
];

export const RM_COLUMN_PRESETS = [
  {
    id: 'all',
    name: 'Tout afficher (21 colonnes)',
    description: 'Toutes les colonnes du moteur RM et de sécurité affichées.',
    columns: RM_COLUMN_DEFINITIONS.map((c) => c.id),
  },
  {
    id: 'essential',
    name: 'Vue Synthétique (10 colonnes)',
    description: 'Affichage épuré centré sur les dates, tarifs, écarts et validations.',
    columns: ['date_day', 'event', 'current_bar', 'lh_median', 'pickup', 'occ', 'suggested', 'safety_alert', 'delta', 'validation'] as ColumnId[],
  },
  {
    id: 'pricing_compset',
    name: 'Focus Pricing & Concurrence',
    description: 'Priorité à la parité Lighthouse, classement compset et fourchettes.',
    columns: ['date_day', 'event', 'demand', 'current_bar', 'compset_rank', 'lh_median', 'lh_avg', 'lh_range', 'suggested', 'safety_alert', 'delta', 'validation'] as ColumnId[],
  },
  {
    id: 'yield_dedge',
    name: 'Focus Yield & Planning D-EDGE',
    description: 'Priorité au stock, au pickup 24h, à l\'occupation OTB, à l\'ADR et au RevPAR.',
    columns: ['date_day', 'demand', 'current_bar', 'pickup', 'dispo', 'occ', 'adr', 'revpar', 'lead_time', 'suggested', 'delta', 'validation'] as ColumnId[],
  },
  {
    id: 'security_audit',
    name: 'Focus Sécurité & Bornes de Contrôle',
    description: 'Spécial contrôle des planchers, plafonds, sauts tarifaires et stratégies.',
    columns: ['date_day', 'event', 'current_bar', 'lh_median', 'suggested', 'safety_alert', 'delta', 'strategy', 'justification', 'confidence', 'validation'] as ColumnId[],
  },
];

export interface SafetyAlertResult {
  hasAlert: boolean;
  type: 'ceiling' | 'floor' | 'large_step' | 'compset_drop' | null;
  severity: 'critical' | 'warning' | 'info';
  badgeLabel: string;
  shortBadge: string;
  description: string;
  badgeStyle: string;
}

export function detectSafetyAlert(
  r: DailyRateIntelligence,
  floorEur: number = RATE_FLOOR_EUR,
  ceilingEur: number = RATE_CEILING_EUR,
  maxJumpEur: number = 100
): SafetyAlertResult {
  // 1. Borne Plafond configurée
  if (r.suggestedBarEur >= ceilingEur) {
    return {
      hasAlert: true,
      type: 'ceiling',
      severity: 'critical',
      badgeLabel: `Plafond Sécurité (${ceilingEur}€)`,
      shortBadge: `Plafond ${ceilingEur}€`,
      description: `Tarif suggéré bridé à la borne maximale de sécurité (${ceilingEur}€) pour l'hôtel afin de prévenir tout risque de rupture de parité ou de rejet de clientèle.`,
      badgeStyle: 'bg-rose-100 dark:bg-rose-900/40 text-rose-800 dark:text-rose-300 border-rose-300 dark:border-rose-700/70 ring-1 ring-rose-400/30',
    };
  }

  // 2. Borne Plancher configurée
  if (r.suggestedBarEur <= floorEur) {
    return {
      hasAlert: true,
      type: 'floor',
      severity: 'critical',
      badgeLabel: `Plancher Sécurité (${floorEur}€)`,
      shortBadge: `Plancher ${floorEur}€`,
      description: `Tarif suggéré aligné sur le plancher absolu (${floorEur}€) configuré pour l'hôtel. Interdiction de descendre sous ce seuil de rentabilité unitaire.`,
      badgeStyle: 'bg-amber-100 dark:bg-amber-900/40 text-amber-900 dark:text-amber-200 border-amber-300 dark:border-amber-700/70 ring-1 ring-amber-400/30',
    };
  }

  // 3. Saut tarifaire abrupt
  const deltaAbs = Math.abs(r.suggestedBarEur - r.currentBarEur);
  if (deltaAbs >= maxJumpEur) {
    const isUp = r.suggestedBarEur > r.currentBarEur;
    return {
      hasAlert: true,
      type: 'large_step',
      severity: 'warning',
      badgeLabel: `Saut Abrupt (${isUp ? '+' : ''}${r.suggestedBarEur - r.currentBarEur}€)`,
      shortBadge: `Saut ${isUp ? '+' : ''}${r.suggestedBarEur - r.currentBarEur}€`,
      description: `Variation d'un pas supérieur à ${maxJumpEur}€ d'un coup par rapport au tarif actuellement commercialisé (${r.currentBarEur}€ → ${r.suggestedBarEur}€). Validation RM requise.`,
      badgeStyle: 'bg-orange-100 dark:bg-orange-900/40 text-orange-900 dark:text-orange-200 border-orange-300 dark:border-orange-700/70',
    };
  }

  // 4. Décrochage par rapport au minimum du compset direct (> 20 € sous le minimum)
  if (r.lighthouse.hasExploitableCompset && r.suggestedBarEur < r.lighthouse.compsetMinEur - 20) {
    const diff = r.lighthouse.compsetMinEur - r.suggestedBarEur;
    return {
      hasAlert: true,
      type: 'compset_drop',
      severity: 'warning',
      badgeLabel: `Sous Compset Min (-${diff}€)`,
      shortBadge: `Sous Min (-${diff}€)`,
      description: `Tarif suggéré inférieur de ${diff}€ au concurrent direct le moins cher (${r.lighthouse.compsetMinEur}€). Risque de sous-évaluation injustifiée.`,
      badgeStyle: 'bg-yellow-100 dark:bg-amber-950/60 text-yellow-900 dark:text-amber-200 border-yellow-300 dark:border-amber-800/60',
    };
  }

  return {
    hasAlert: false,
    type: null,
    severity: 'info',
    badgeLabel: 'Bornes respectées',
    shortBadge: 'Conforme',
    description: `Tarif suggéré conforme aux bornes plancher (${floorEur}€) et plafond (${ceilingEur}€).`,
    badgeStyle: 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/70',
  };
}

export interface ExplanationPopoverData {
  dateStr: string;
  dayOfWeek: string;
  eventTitle?: string;
  strategyLabel: string;
  strategyShortLabel: string;
  strategyBadgeColor: string;
  strategyDescription: string;
  justification: string;
  suggestedBarEur: number;
  currentBarEur: number;
  deltaVsCurrentEur: number;
  deltaVsCurrentPercent: number;
  confidenceScore: number;
  epistemologicalExplanation?: {
    faitsObserves: string[];
    analyseMarche: string[];
    previsionDemande: string[];
    recommandationAction: string;
    hypothesesEtLimites: string[];
  };
}

export function getStrategyShortInfo(label?: string): {
  shortLabel: string;
  fullLabel: string;
  description: string;
} {
  const l = (label || '').trim();
  const lower = l.toLowerCase();
  if (lower.includes('capture') && lower.includes('demande')) {
    return {
      shortLabel: 'Capture demande',
      fullLabel: 'Hausse de capture de demande',
      description: 'Augmentation dynamique du prix pour capter le surcroît de demande sans saturer prématurément le stock.',
    };
  }
  if (lower.includes('protection') || lower.includes('stock')) {
    return {
      shortLabel: 'Protection stock',
      fullLabel: 'Protection de stock & Hausse de capture',
      description: 'Hausse tarifaire agressive et restrictions Min Stay pour préserver les dernières chambres à forte rentabilité.',
    };
  }
  if (lower.includes('réalignement') || lower.includes('realignement') || lower.includes('médiane')) {
    return {
      shortLabel: 'Alignement marché',
      fullLabel: 'Réalignement sur la médiane compset',
      description: 'Repositionnement du tarif au niveau de la médiane observée chez les concurrents directs.',
    };
  }
  if (lower.includes('stimulation') || lower.includes('volume')) {
    return {
      shortLabel: 'Stimuler volume',
      fullLabel: 'Stimulation du volume',
      description: 'Tarification incitative pour dynamiser le rythme de réservations (pickup) et combler le retard d’occupation.',
    };
  }
  if (lower.includes('maintien') || lower.includes('compétitif') || lower.includes('competitif')) {
    return {
      shortLabel: 'Maintien prix',
      fullLabel: 'Maintien compétitif',
      description: 'Stabilité tarifaire assurant un rythme d’absorption naturel et équilibré face au compset direct.',
    };
  }
  // Fallback court 1 à 2 mots
  const words = l.split(' ').slice(0, 2).join(' ');
  return {
    shortLabel: words || 'Stratégie',
    fullLabel: l || 'Stratégie RM',
    description: 'Stratégie tarifaire optimisée par le moteur de Revenue Management.',
  };
}

const STORAGE_COLUMN_KEY = 'flowtym_rate_intelligence_columns_v2';

function getDefaultColumnVisibility(): Record<ColumnId, boolean> {
  const defaults: Record<string, boolean> = {};
  RM_COLUMN_DEFINITIONS.forEach((col) => {
    defaults[col.id] = col.defaultVisible;
  });
  return defaults as Record<ColumnId, boolean>;
}

function loadSavedColumnVisibility(): Record<ColumnId, boolean> {
  try {
    const saved = localStorage.getItem(STORAGE_COLUMN_KEY);
    if (saved) {
      const parsed = JSON.parse(saved);
      const defaults = getDefaultColumnVisibility();
      return { ...defaults, ...parsed };
    }
  } catch (e) {
    // fallback
  }
  return getDefaultColumnVisibility();
}

interface RateIntelligenceViewProps {
  hotel: Hotel;
  events?: EventItem[];
  onSelectEvent?: (event: EventItem) => void;
  onGoToExcelUpload?: () => void;
  onNavigateToPlanning?: () => void;
  onShowToast: (msg: string) => void;
  initialTab?: 'grid' | 'lighthouse' | 'historical' | 'backtest' | 'learning';
  configVersion?: number;
}

export type PeriodDuration = '7d' | '14d' | '30d' | '60d' | '90d' | 'all';

export const RateIntelligenceView: React.FC<RateIntelligenceViewProps> = ({
  hotel,
  events = [],
  onSelectEvent,
  onGoToExcelUpload,
  onNavigateToPlanning,
  onShowToast,
  initialTab = 'grid',
  configVersion = 0,
}) => {
  const { chartTokens } = useTheme();
  const { user } = useAuth();
  const actorEmail = user?.email || 'WaliLarabi@gmail.com';
  // Navigation principale interne
  const [activeSubTab, setActiveSubTab] = useState<'grid' | 'lighthouse' | 'historical' | 'backtest' | 'learning'>(initialTab);

  // Configuration RM & Compset dynamique de l'hôtel (jusqu'à 10 concurrents)
  const rmsConfig = useMemo(() => getHotelRMSConfig(hotel), [hotel, configVersion]);
  const hotelTotalRooms = hotel.roomCount || HOTEL_TOTAL_ROOMS;
  const barFloor = rmsConfig.rmRules.barFloorEur || RATE_FLOOR_EUR;
  const barCeiling = rmsConfig.rmRules.barCeilingEur || RATE_CEILING_EUR;
  const maxJumpEur = rmsConfig.rmRules.maxSingleAdjustmentEur || 100;

  // Fiche détaillée d'une date (Section 12)
  const [selectedPredictiveRec, setSelectedPredictiveRec] = useState<FullPredictivePricingRecommendation | null>(null);

  // Base des enregistrements réels chargés pour cet établissement
  const [records, setRecords] = useState<DailyRateIntelligence[]>(() =>
    getRateIntelligenceRecords(hotel, events)
  );

  // Synchronisation lors du changement d'hôtel ou de configuration dans Paramètres
  const [activeLhImport, setActiveLhImport] = useState<LighthouseExtractionDataset | null>(() =>
    getActiveImportedLighthouseDataset(hotel.id)
  );
  const [rmsVersion, setRmsVersion] = useState(0);
  const [showCentralizedIntelPanel, setShowCentralizedIntelPanel] = useState(true);
  const [intelHorizon, setIntelHorizon] = useState<EvolutionHorizon>('1d');
  const [selectedIntelDate, setSelectedIntelDate] = useState<string>('');

  // Édition directe en ligne (type Excel) des disponibilités (chambres en vente) + persistance Supabase
  const [editingAvailDate, setEditingAvailDate] = useState<string | null>(null);
  const [editingAvailValue, setEditingAvailValue] = useState<string>('');
  const [savingAvailDates, setSavingAvailDates] = useState<Record<string, boolean>>({});
  const [cellAvailErrors, setCellAvailErrors] = useState<Record<string, string>>({});
  const [cellAvailConfirmed, setCellAvailConfirmed] = useState<
    Record<string, { delta: number; skipped?: boolean; ts: number }>
  >({});
  const [inlineAvailErrorBanner, setInlineAvailErrorBanner] = useState<{
    dateStr: string;
    message: string;
    tableMissing?: boolean;
  } | null>(null);
  const [migration09NoticeVisible, setMigration09NoticeVisible] = useState<boolean>(false);
  const [migration09Dismissed, setMigration09Dismissed] = useState<boolean>(false);
  const [copiedMigrationSql, setCopiedMigrationSql] = useState<boolean>(false);
  const [showMigrationSqlPreview, setShowMigrationSqlPreview] = useState<boolean>(false);
  const [checkingAvailabilityTables, setCheckingAvailabilityTables] = useState<boolean>(false);
  const [quickEmptyDate, setQuickEmptyDate] = useState<string>(() => getTodayDateStr());
  const [quickEmptyRooms, setQuickEmptyRooms] = useState<string>(String(hotelTotalRooms));
  const [quickEmptySaving, setQuickEmptySaving] = useState<boolean>(false);
  const [validatingDateKey, setValidatingDateKey] = useState<string | null>(null);
  const [bulkValidating, setBulkValidating] = useState<boolean>(false);
  const [rateValidationErrorBanner, setRateValidationErrorBanner] = useState<{
    dateStr: string;
    message: string;
    schemaIssue?: boolean;
  } | null>(null);
  const [copiedRateMigrationSql, setCopiedRateMigrationSql] = useState<boolean>(false);

  const [focusTriggerSeq, setFocusTriggerSeq] = useState<number>(0);

  const inlineAvailInputRefs = useRef<Map<string, HTMLInputElement>>(new Map());
  const editingAvailDateRef = useRef<string | null>(null);
  editingAvailDateRef.current = editingAvailDate;
  const inFlightAvailDatesRef = useRef<Set<string>>(new Set());
  const suppressedBlurDateRef = useRef<string | null>(null);
  const pendingFocusTargetRef = useRef<{ stayDate: string; mode: 'selectAll' | 'caretEnd' } | null>(null);
  const queuedNextInputRef = useRef<{ targetDate: string; text: string; commitNext: boolean } | null>(null);
  const activeSaveNavTargetRef = useRef<{ fromDate: string; nextRecord: DailyRateIntelligence | null } | null>(null);
  const confirmationTimersRef = useRef<Map<string, number>>(new Map());

  // Concurrents réels extraits des données importées (jamais de concurrents fictifs si absents)
  const activeCompsetMetas = useMemo<CompetitorMeta[]>(() => {
    const compPalette = [
      '#6366f1',
      '#0ea5e9',
      '#10b981',
      '#f59e0b',
      '#ec4899',
      '#14b8a6',
      '#8b5cf6',
      '#ef4444',
      '#84cc16',
      '#f97316',
    ];
    const seen = new Map<string, CompetitorMeta>();
    records.forEach((rec) => {
      rec.competitors.forEach((c) => {
        if (!c.hotelName || seen.has(c.hotelName)) return;
        const cfgMatch = rmsConfig.compSet.find(
          (m) => m.name.toLowerCase() === c.hotelName.toLowerCase()
        );
        seen.set(c.hotelName, {
          name: c.hotelName,
          stars: c.stars || cfgMatch?.stars || 4,
          color: cfgMatch?.color || compPalette[seen.size % compPalette.length],
          defaultRoomType: c.roomType || cfgMatch?.defaultRoomType || 'Standard',
        });
      });
    });
    return Array.from(seen.values()).slice(0, 10);
  }, [records, rmsConfig.compSet]);

  useEffect(() => {
    let active = true;
    setRecords(getRateIntelligenceRecords(hotel, events));
    setActiveLhImport(getActiveImportedLighthouseDataset(hotel.id));
    setRateValidationErrorBanner(null);
    setRmsVersion((v) => v + 1);

    void Promise.all([
      hydrateInventoryAvailabilityFromSupabase(hotel.id),
      hydrateRatePlanningState(hotel),
    ]).then(([invRes]) => {
      if (!active) return;
      setMigration09NoticeVisible(Boolean(invRes.tableMissing));
      setRecords(recalculateHotelRateIntelligence(hotel, events, false));
      setAuditLogs(getDecisionAuditLog());
      setRmsVersion((v) => v + 1);
    });

    return () => {
      active = false;
    };
  }, [hotel.id, configVersion, events]);

  useEffect(() => {
    const onRmsDataUpdated = (e: Event) => {
      const detail = (e as CustomEvent)?.detail;
      // Éviter un recalcul intermédiaire redondant pendant qu'une saisie inline enchaînée finalise déjà son recalcul
      if (detail?.domain === 'inventory' && inFlightAvailDatesRef.current.size > 0) {
        return;
      }
      if (
        !detail ||
        (detail.hotelId === hotel.id &&
          (detail.domain === 'lighthouse' ||
            detail.domain === 'compset' ||
            detail.domain === 'pricing' ||
            detail.domain === 'import' ||
            detail.domain === 'inventory' ||
            detail.domain === 'reservations' ||
            detail.domain === 'planning' ||
            detail.domain === 'supabase_sync'))
      ) {
        const nextRecords =
          detail?.domain === 'pricing'
            ? getRateIntelligenceRecords(hotel, events)
            : recalculateHotelRateIntelligence(hotel, events, false);
        setRecords(nextRecords);
        setActiveLhImport(getActiveImportedLighthouseDataset(hotel.id));
        setRmsVersion((v) => v + 1);
      }
    };
    window.addEventListener('flowtym:rms-data-updated', onRmsDataUpdated);
    return () => window.removeEventListener('flowtym:rms-data-updated', onRmsDataUpdated);
  }, [hotel, events]);

  const centralSummaries = useMemo(
    () => getAllCentralizedCompetitiveSummaries(hotel.id),
    [hotel.id, rmsVersion, activeLhImport]
  );

  const centralDayMap = useMemo(() => {
    const m = new Map<string, CentralizedDayMarketSummary>();
    centralSummaries.forEach((s) => m.set(s.dateStr, s));
    return m;
  }, [centralSummaries]);

  const competitiveInsights = useMemo(() => {
    const rateByDate = new Map<string, number | null>(
      records.map((r) => [
        r.dateStr,
        r.hasRealBarRate && r.currentBarEur > 0 ? r.currentBarEur : null,
      ])
    );
    return getCompetitiveIntelligenceInsights(
      hotel,
      (dStr) => rateByDate.get(dStr) ?? null,
      { horizon: intelHorizon }
    );
  }, [hotel, records, intelHorizon, rmsVersion, activeLhImport]);

  // Mode d'affichage de la grille : 'both' (Graph + Grille), 'table', 'chart'
  const [viewMode, setViewMode] = useState<'both' | 'table' | 'chart'>('both');

  // Filtres de recherche et de sélection
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedRoomCategory, setSelectedRoomCategory] = useState<RoomCategory>('all');
  const [demandFilter, setDemandFilter] = useState<string>('all');
  const [riskFilter, setRiskFilter] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<string>('all');

  const todayStr = useMemo(() => getTodayDateStr(), []);

  // Horizon temporel : 7j, 14j, 30j (défaut), 60j, 90j, Tout
  const [periodDuration, setPeriodDuration] = useState<PeriodDuration>('30d');
  const [startDateFilter, setStartDateFilter] = useState<string>(() => getTodayDateStr());
  const [dayOffset, setDayOffset] = useState<number>(0);
  const [showPastDates, setShowPastDates] = useState<boolean>(false);

  // Visibilité des courbes concurrentes dans le graphique Recharts (synchronisée jusqu'à 10 concurrents)
  const [visibleCompetitors, setVisibleCompetitors] = useState<Record<string, boolean>>({});
  useEffect(() => {
    setVisibleCompetitors((prev) => {
      const next: Record<string, boolean> = {};
      activeCompsetMetas.forEach((c) => {
        next[c.name] = prev[c.name] ?? false;
      });
      return next;
    });
  }, [activeCompsetMetas]);

  // Configuration des colonnes affichées (Roue de Configuration RM)
  const [visibleColumns, setVisibleColumns] = useState<Record<ColumnId, boolean>>(() =>
    loadSavedColumnVisibility()
  );
  const [showColumnConfigModal, setShowColumnConfigModal] = useState<boolean>(false);
  const [columnSearchTerm, setColumnSearchTerm] = useState<string>('');

  // Sauvegarde automatique des colonnes dans le localStorage
  const handleToggleColumn = (colId: ColumnId) => {
    setVisibleColumns((prev) => {
      const colDef = RM_COLUMN_DEFINITIONS.find((c) => c.id === colId);
      if (colDef?.required) return prev; // Colonne requise
      const next = { ...prev, [colId]: !prev[colId] };
      try {
        localStorage.setItem(STORAGE_COLUMN_KEY, JSON.stringify(next));
      } catch (e) {}
      return next;
    });
  };

  const handleApplyPreset = (presetId: string) => {
    const preset = RM_COLUMN_PRESETS.find((p) => p.id === presetId);
    if (!preset) return;
    const next: Record<string, boolean> = {};
    RM_COLUMN_DEFINITIONS.forEach((col) => {
      next[col.id] = preset.columns.includes(col.id) || !!col.required;
    });
    setVisibleColumns(next as Record<ColumnId, boolean>);
    try {
      localStorage.setItem(STORAGE_COLUMN_KEY, JSON.stringify(next));
    } catch (e) {}
    onShowToast?.(`Préréglage appliqué : ${preset.name}`);
  };

  const handleResetColumns = () => {
    const def = getDefaultColumnVisibility();
    setVisibleColumns(def);
    try {
      localStorage.setItem(STORAGE_COLUMN_KEY, JSON.stringify(def));
    } catch (e) {}
    onShowToast?.('Colonnes réinitialisées par défaut (21 colonnes RM)');
  };

  const activeColumnsCount = useMemo(() => {
    return Object.values(visibleColumns).filter(Boolean).length;
  }, [visibleColumns]);

  // Ligne dépliée pour le tiroir d'analyse épistémologique détaillée (5 niveaux)
  const [expandedRowId, setExpandedRowId] = useState<string | null>(null);

  // Popover modal pour afficher la justification complète RM (Colonne 19)
  const [activeExplanationPopover, setActiveExplanationPopover] = useState<ExplanationPopoverData | null>(null);

  // Modal de modification manuelle par le RM (Action 3 : Modifier)
  const [modifyingRecord, setModifyingRecord] = useState<DailyRateIntelligence | null>(null);
  const [customRate, setCustomRate] = useState<number>(300);
  const [customMinStay, setCustomMinStay] = useState<number>(2);
  const [selectedReasonCode, setSelectedReasonCode] = useState<RMModificationReasonCode>('increase_higher');
  const [customNote, setCustomNote] = useState<string>('');

  // Modal de refus (Action 2 : Refuser)
  const [rejectingRecord, setRejectingRecord] = useState<DailyRateIntelligence | null>(null);
  const [rejectNote, setRejectNote] = useState<string>('Maintien du tarif actuel');

  // Données de traçabilité et d'apprentissage
  const [auditLogs, setAuditLogs] = useState<RMDecisionAuditRecord[]>(() => getDecisionAuditLog());
  const [calibrationRules, setCalibrationRules] = useState<RMLearnedCalibrationRule[]>(() =>
    getLearnedCalibrationRules()
  );

  const refreshAuditAndRules = () => {
    setAuditLogs(getDecisionAuditLog());
    setCalibrationRules(getLearnedCalibrationRules());
  };

  // 1. Calcul de la fenêtre de dates active (calculée dynamiquement depuis aujourd'hui)
  const activeDateRange = useMemo(() => {
    const baseStartStr =
      !showPastDates && startDateFilter < todayStr ? todayStr : startDateFilter || todayStr;
    const shiftedStartStr = addDaysIso(baseStartStr, dayOffset);
    const effectiveStartStr = !showPastDates && shiftedStartStr < todayStr ? todayStr : shiftedStartStr;
    const start = new Date(`${effectiveStartStr}T00:00:00Z`);

    let numDays = 30;
    if (periodDuration === '7d') numDays = 7;
    else if (periodDuration === '14d') numDays = 14;
    else if (periodDuration === '30d') numDays = 30;
    else if (periodDuration === '60d') numDays = 60;
    else if (periodDuration === '90d') numDays = 90;
    else if (periodDuration === 'all') numDays = 115;

    const end = new Date(start);
    end.setUTCDate(start.getUTCDate() + numDays - 1);

    return {
      startDate: start,
      endDate: end,
      startStr: effectiveStartStr,
      endStr: end.toISOString().split('T')[0],
      numDays,
    };
  }, [dayOffset, periodDuration, startDateFilter, showPastDates, todayStr]);

  // Auto-alignement de la fenêtre si les dates réelles importées sont hors du créneau affiché
  useEffect(() => {
    if (records.length === 0) return;
    const anyInView = records.some(
      (r) =>
        (showPastDates || r.dateStr >= todayStr) &&
        (periodDuration === 'all' ||
          (r.dateStr >= activeDateRange.startStr && r.dateStr <= activeDateRange.endStr))
    );
    if (!anyInView) {
      const firstFuture = records.find((r) => r.dateStr >= todayStr);
      if (firstFuture) {
        setShowPastDates(false);
        setStartDateFilter(firstFuture.dateStr);
        setDayOffset(0);
      } else {
        setShowPastDates(true);
        setStartDateFilter(records[0].dateStr);
        setDayOffset(0);
      }
    }
  }, [records, activeDateRange.startStr, activeDateRange.endStr, periodDuration, showPastDates, todayStr]);

  // 2. Filtrage des enregistrements synchronisés (Single Source of Truth pour Graphe & Tableau)
  const synchronizedRecords = useMemo(() => {
    return records
      .filter((r) => {
        // Exclusion des dates passées par défaut
        if (!showPastDates && r.dateStr < todayStr) {
          return false;
        }
        if (periodDuration === 'all' && startDateFilter && r.dateStr < (showPastDates ? startDateFilter : (startDateFilter > todayStr ? startDateFilter : todayStr))) {
          return false;
        }

        // Filtre de période
        if (periodDuration !== 'all') {
          if (r.dateStr < activeDateRange.startStr || r.dateStr > activeDateRange.endStr) {
            return false;
          }
        }

        // Filtre niveau de demande
        if (demandFilter !== 'all' && r.demandLevel !== demandFilter) {
          return false;
        }

        // Filtre niveau de risque et bornes de sécurité
        if (riskFilter === 'underpriced' && !r.underpricedAlert) return false;
        if (riskFilter === 'compression' && !r.compressionAlert) return false;
        if (riskFilter === 'stock' && !r.dedgePickup.stockAlert) return false;
        if (riskFilter === 'partial_data' && r.rmRecommendation.confidenceLevel === 'fiable') return false;
        if (riskFilter === 'safety_guardrail' && !detectSafetyAlert(r, barFloor, barCeiling, maxJumpEur).hasAlert) return false;
        if (riskFilter === 'floor_alert' && detectSafetyAlert(r, barFloor, barCeiling, maxJumpEur).type !== 'floor') return false;
        if (riskFilter === 'ceiling_alert' && detectSafetyAlert(r, barFloor, barCeiling, maxJumpEur).type !== 'ceiling') return false;
        if (riskFilter === 'large_step' && detectSafetyAlert(r, barFloor, barCeiling, maxJumpEur).type !== 'large_step') return false;

        // Filtre statut de décision humaine
        if (statusFilter !== 'all' && r.status !== statusFilter) {
          return false;
        }

        // Recherche textuelle
        if (searchQuery.trim()) {
          const q = searchQuery.toLowerCase();
          const matchTitle = r.eventTitle?.toLowerCase().includes(q);
          const matchDate = r.dateStr.includes(q);
          const matchStrategy = r.rmRecommendation.strategyLabel.toLowerCase().includes(q);
          const matchJustif = r.justification.toLowerCase().includes(q);
          if (!matchTitle && !matchDate && !matchStrategy && !matchJustif) return false;
        }

        return true;
      })
      .sort((a, b) => a.dateStr.localeCompare(b.dateStr));
  }, [records, showPastDates, startDateFilter, todayStr, periodDuration, activeDateRange, demandFilter, riskFilter, statusFilter, searchQuery, barFloor, barCeiling, maxJumpEur]);

  // 3. Préparation des données pour le graphique Recharts
  const chartData = useMemo(() => {
    return synchronizedRecords.map((r) => {
      const ranking = calculateCompsetRanking(r, hotel.name);
      const dObj = parseIsoDateMidday(r.dateStr);
      const formattedDate = `${dObj.getUTCDate()} ${formatIsoDateFr(r.dateStr, { month: 'short' })}`;

      const compValues: Record<string, number | null> = {};
      r.competitors.forEach((c) => {
        compValues[c.hotelName] = c.isSoldOut || c.rateEur === null ? null : c.rateEur;
      });

      return {
        dateStr: r.dateStr,
        displayDate: formattedDate,
        fullDate: r.dateStr,
        event: r.eventTitle || 'Sans événement',
        currentBar: r.hasRealBarRate && r.currentBarEur > 0 ? r.currentBarEur : null,
        compsetMedian: r.lighthouse.hasExploitableCompset ? r.lighthouse.compsetMedianEur : null,
        compsetAvg: r.lighthouse.hasExploitableCompset ? r.lighthouse.compsetAvgEur : null,
        suggestedBar: r.suggestedBarEur > 0 ? r.suggestedBarEur : null,
        occupancy: r.occupancyPercent,
        soldOutCount: r.compsetSoldOutCount,
        exploitableSummary: r.lighthouse.exploitableSummary,
        rankingLabel: ranking.positionLabel,
        rankingFraction: ranking.rankingFraction,
        statusClassification: ranking.statusClassification,
        statusBadgeText: ranking.statusBadgeText,
        strategy: r.rmRecommendation.strategyLabel,
        ...compValues,
      };
    });
  }, [synchronizedRecords, hotel.name]);

  // 4. Synthèse globale des métriques RM sur la période affichée (100 % données réelles)
  const summaryKpis = useMemo(() => {
    if (!synchronizedRecords.length) {
      return {
        avgRank: '—',
        avgTotalAvailable: 0,
        avgCurrentBar: 0,
        hasRealBarAvg: false,
        avgCompsetMedian: 0,
        hasCompsetAvg: false,
        avgAdrNet: 0,
        avgRevpar: 0,
        avgOccupancy: 0,
        hasPmsAvg: false,
        totalNetRevenue: 0,
        totalGainPotential: 0,
        cheapestDaysCount: 0,
        underpricedDaysCount: 0,
        soldOutDatesCount: 0,
        pendingDecisionsCount: 0,
        significantlyCheaperDays: 0,
        alignedDays: 0,
        moreExpensiveDays: 0,
        safetyAlertsCount: 0,
        floorAlertsCount: 0,
        ceilingAlertsCount: 0,
        largeStepAlertsCount: 0,
      };
    }

    let sumCurrentBar = 0;
    let barCount = 0;
    let sumMedian = 0;
    let medianCount = 0;
    let sumAdr = 0;
    let adrCount = 0;
    let sumRevpar = 0;
    let sumOcc = 0;
    let pmsCount = 0;
    let sumNetRevenue = 0;
    let totalGain = 0;
    let cheapestDays = 0;
    let underpricedDays = 0;
    let soldOutDates = 0;
    let pendingCount = 0;
    let sumRank = 0;
    let rankCount = 0;
    let sumTotalAvail = 0;
    let significantlyCheaper = 0;
    let aligned = 0;
    let moreExpensive = 0;

    let safetyAlertCount = 0;
    let floorAlertCount = 0;
    let ceilingAlertCount = 0;
    let largeStepAlertCount = 0;

    synchronizedRecords.forEach((r) => {
      const ranking = calculateCompsetRanking(r, hotel.name);
      if (r.hasRealBarRate && r.lighthouse.hasExploitableCompset) {
        sumRank += ranking.rank;
        sumTotalAvail += ranking.totalAvailable;
        rankCount++;
        if (ranking.isCheapest) cheapestDays++;
        if (ranking.statusClassification === 'significantly_cheaper') significantlyCheaper++;
        else if (ranking.statusClassification === 'more_expensive') moreExpensive++;
        else aligned++;
      }

      if (r.hasRealBarRate && r.currentBarEur > 0) {
        sumCurrentBar += r.currentBarEur;
        barCount++;
      }
      if (r.lighthouse.hasExploitableCompset && r.lighthouse.compsetMedianEur > 0) {
        sumMedian += r.lighthouse.compsetMedianEur;
        medianCount++;
      }
      if (r.hasInternalPmsData) {
        sumOcc += r.occupancyPercent;
        pmsCount++;
        if (r.dedgeReservations.adrNetEur > 0) {
          sumAdr += r.dedgeReservations.adrNetEur;
          sumRevpar += r.dedgeReservations.revparEur;
          sumNetRevenue += r.dedgeReservations.netAccommodationRevenue;
          adrCount++;
        }
      }

      if (r.underpricedAlert) underpricedDays++;
      if (r.compsetSoldOutCount > 0) soldOutDates++;
      if (r.status === 'pending' && r.hasRealBarRate) {
        pendingCount++;
        totalGain += r.revenueGainPotentialEur;
      }

      if (r.hasRealBarRate) {
        const alert = detectSafetyAlert(r, barFloor, barCeiling, maxJumpEur);
        if (alert.hasAlert) {
          safetyAlertCount++;
          if (alert.type === 'floor') floorAlertCount++;
          if (alert.type === 'ceiling') ceilingAlertCount++;
          if (alert.type === 'large_step') largeStepAlertCount++;
        }
      }
    });

    return {
      avgRank: rankCount > 0 ? (sumRank / rankCount).toFixed(1) : '—',
      avgTotalAvailable: rankCount > 0 ? Math.round(sumTotalAvail / rankCount) : 0,
      avgCurrentBar: barCount > 0 ? Math.round(sumCurrentBar / barCount) : 0,
      hasRealBarAvg: barCount > 0,
      avgCompsetMedian: medianCount > 0 ? Math.round(sumMedian / medianCount) : 0,
      hasCompsetAvg: medianCount > 0,
      avgAdrNet: adrCount > 0 ? Math.round(sumAdr / adrCount) : 0,
      avgRevpar: adrCount > 0 ? Math.round((sumRevpar / adrCount) * 10) / 10 : 0,
      avgOccupancy: pmsCount > 0 ? Math.round((sumOcc / pmsCount) * 10) / 10 : 0,
      hasPmsAvg: pmsCount > 0,
      totalNetRevenue: sumNetRevenue,
      totalGainPotential: totalGain,
      cheapestDaysCount: cheapestDays,
      underpricedDaysCount: underpricedDays,
      soldOutDatesCount: soldOutDates,
      pendingDecisionsCount: pendingCount,
      significantlyCheaperDays: significantlyCheaper,
      alignedDays: aligned,
      moreExpensiveDays: moreExpensive,
      safetyAlertsCount: safetyAlertCount,
      floorAlertsCount: floorAlertCount,
      ceilingAlertsCount: ceilingAlertCount,
      largeStepAlertsCount: largeStepAlertCount,
    };
  }, [synchronizedRecords, hotel.name, barFloor, barCeiling, maxJumpEur]);

  // Statistiques d'apprentissage contrôlé (sans taux fictifs si aucune décision tracée)
  const learningStats = useMemo(() => {
    const totalDecisions = auditLogs.length;
    const acceptedCount = auditLogs.filter((l) => l.action === 'accept').length;
    const modifiedCount = auditLogs.filter((l) => l.action === 'modify').length;
    const rejectedCount = auditLogs.filter((l) => l.action === 'reject').length;
    const agreementRate = totalDecisions > 0 ? Math.round((acceptedCount / totalDecisions) * 100) : null;

    const deltas = auditLogs
      .filter((l) => l.action === 'modify')
      .map((l) => l.finalRateEur - l.suggestedRateEur);
    const avgDelta =
      deltas.length > 0 ? Math.round(deltas.reduce((a, b) => a + b, 0) / deltas.length) : null;

    return {
      totalDecisions,
      acceptedCount,
      modifiedCount,
      rejectedCount,
      agreementRate,
      avgDelta,
    };
  }, [auditLogs]);

  // Gestion des déplacements temporels (Steppers)
  const handleStepPeriod = (direction: 'prev' | 'next') => {
    let step = 30;
    if (periodDuration === '7d') step = 7;
    else if (periodDuration === '14d') step = 14;
    else if (periodDuration === '30d') step = 30;
    else if (periodDuration === '60d') step = 60;
    else if (periodDuration === '90d') step = 90;

    setDayOffset((prev) => {
      const next = direction === 'next' ? prev + step : prev - step;
      const targetStr = addDaysIso(startDateFilter || todayStr, next);
      if (targetStr < todayStr) setShowPastDates(true);
      return next;
    });
  };

  const handleResetToToday = () => {
    setShowPastDates(false);
    setStartDateFilter(todayStr);
    setDayOffset(0);
  };

  // Actions de validation humaine (Section 9) -> Persistance vérifiée Supabase/Serveur + Planning Tarifaire + Audit
  const handleAcceptSingle = async (record: DailyRateIntelligence) => {
    if (validatingDateKey) return;
    setValidatingDateKey(record.dateStr);
    setRateValidationErrorBanner(null);
    try {
      const res = await validateRateSuggestionUnified({
        hotel,
        stayDate: record.dateStr,
        action: 'accept',
        recordId: record.id,
        customRateEur: record.suggestedBarEur,
        minStay: record.suggestedMinStay,
        actor: actorEmail,
      });
      setRecords(res.records);
      refreshAuditAndRules();
      if (!res.ok) {
        const msg = res.dbError || res.message || 'Échec de validation en base de données.';
        setRateValidationErrorBanner({
          dateStr: record.dateStr,
          message: msg,
          schemaIssue: Boolean(
            msg.includes('recommendation_json') ||
              msg.includes('rate_calendar_cells') ||
              msg.includes('rate_recommendations_ledger') ||
              msg.includes('Migration')
          ),
        });
        onShowToast?.(`Erreur : ${msg}`);
        return;
      }
      onShowToast?.(res.message);
    } finally {
      setValidatingDateKey(null);
    }
  };

  const handleOpenModifyModal = (record: DailyRateIntelligence) => {
    setModifyingRecord(record);
    setCustomRate(record.suggestedBarEur || record.currentBarEur || barFloor);
    setCustomMinStay(record.suggestedMinStay);
    setSelectedReasonCode('increase_higher');
    setCustomNote('');
  };

  const handleConfirmModify = async () => {
    if (!modifyingRecord || validatingDateKey) return;
    const targetDate = modifyingRecord.dateStr;
    setValidatingDateKey(targetDate);
    setRateValidationErrorBanner(null);
    try {
      const res = await validateRateSuggestionUnified({
        hotel,
        stayDate: targetDate,
        action: 'modify',
        recordId: modifyingRecord.id,
        customRateEur: customRate,
        minStay: customMinStay,
        reasonCode: selectedReasonCode,
        reasonNote: customNote,
        actor: actorEmail,
      });
      setRecords(res.records);
      refreshAuditAndRules();
      if (!res.ok) {
        const msg = res.dbError || res.message || 'Échec de modification tarifaire en base de données.';
        setRateValidationErrorBanner({
          dateStr: targetDate,
          message: msg,
          schemaIssue: Boolean(
            msg.includes('recommendation_json') ||
              msg.includes('rate_calendar_cells') ||
              msg.includes('rate_recommendations_ledger') ||
              msg.includes('Migration')
          ),
        });
        onShowToast?.(`Erreur : ${msg}`);
        return;
      }
      setModifyingRecord(null);
      onShowToast?.(res.message);
    } finally {
      setValidatingDateKey(null);
    }
  };

  const handleOpenRejectModal = (record: DailyRateIntelligence) => {
    setRejectingRecord(record);
    setRejectNote('Maintien de la politique tarifaire actuelle');
  };

  const handleConfirmReject = async () => {
    if (!rejectingRecord || validatingDateKey) return;
    const targetDate = rejectingRecord.dateStr;
    setValidatingDateKey(targetDate);
    setRateValidationErrorBanner(null);
    try {
      const res = await validateRateSuggestionUnified({
        hotel,
        stayDate: targetDate,
        action: 'reject',
        recordId: rejectingRecord.id,
        reasonNote: rejectNote,
        actor: actorEmail,
      });
      setRecords(res.records);
      refreshAuditAndRules();
      if (!res.ok) {
        const msg = res.dbError || res.message || 'Échec d’enregistrement du refus en base de données.';
        setRateValidationErrorBanner({
          dateStr: targetDate,
          message: msg,
          schemaIssue: Boolean(
            msg.includes('recommendation_json') ||
              msg.includes('rate_calendar_cells') ||
              msg.includes('rate_recommendations_ledger') ||
              msg.includes('Migration')
          ),
        });
        onShowToast?.(`Erreur : ${msg}`);
        return;
      }
      setRejectingRecord(null);
      onShowToast?.(res.message);
    } finally {
      setValidatingDateKey(null);
    }
  };

  const handleApplyAllPending = async () => {
    if (bulkValidating) return;
    setBulkValidating(true);
    setRateValidationErrorBanner(null);
    try {
      const res = await applyAllRateSuggestionsUnified(hotel, records, actorEmail);
      setRecords(res.records);
      refreshAuditAndRules();
      if (!res.ok) {
        const msg = res.firstError || 'Aucune suggestion valide à enregistrer.';
        setRateValidationErrorBanner({
          dateStr: 'Validation groupée',
          message: msg,
          schemaIssue: Boolean(
            msg.includes('recommendation_json') ||
              msg.includes('rate_calendar_cells') ||
              msg.includes('rate_recommendations_ledger')
          ),
        });
        onShowToast?.(
          res.appliedCount > 0
            ? `${res.appliedCount} enregistrée(s), arrêt sur erreur : ${msg}`
            : `Échec validation groupée : ${msg}`
        );
        return;
      }
      onShowToast?.(`${res.appliedCount} recommandations RM validées, enregistrées en base et synchronisées avec le Planning Tarifaire`);
    } finally {
      setBulkValidating(false);
    }
  };

  // Helpers d'édition directe en ligne (type Excel) sur la colonne Disponibilité
  const getEditableBaselineValue = useCallback(
    (stayDate: string, record?: DailyRateIntelligence): number => {
      const existing = getDailyInventoryState(hotel.id, stayDate);
      if (existing) return existing.availableRooms;
      if (record?.hasInternalPmsData) return record.remainingRooms;
      return resolveBaselineAvailableRooms(hotel, stayDate).baselineAvailable;
    },
    [hotel]
  );

  // Garantie stricte de focus + sélection intégrale après commit DOM React
  useLayoutEffect(() => {
    const target = pendingFocusTargetRef.current;
    if (!target || editingAvailDate !== target.stayDate) return;
    const el = inlineAvailInputRefs.current.get(target.stayDate);
    if (!el) return;
    pendingFocusTargetRef.current = null;
    el.focus();
    if (target.mode === 'selectAll') {
      el.select();
      try {
        el.setSelectionRange(0, el.value.length);
      } catch {
        // ignore si non supporté
      }
    } else {
      try {
        el.setSelectionRange(el.value.length, el.value.length);
      } catch {
        // ignore si non supporté
      }
    }
    el.scrollIntoView?.({ block: 'nearest', behavior: 'auto' });
  }, [editingAvailDate, focusTriggerSeq]);

  const focusInlineAvailabilityCell = useCallback(
    (
      stayDate: string,
      record?: DailyRateIntelligence,
      overrideText?: string,
      selectionMode: 'selectAll' | 'caretEnd' = 'selectAll'
    ) => {
      const baseVal = overrideText !== undefined ? overrideText : String(getEditableBaselineValue(stayDate, record));
      pendingFocusTargetRef.current = { stayDate, mode: selectionMode };
      editingAvailDateRef.current = stayDate;
      setEditingAvailDate(stayDate);
      setEditingAvailValue(baseVal);
      setFocusTriggerSeq((s) => s + 1);
      setCellAvailErrors((prev) => {
        if (!prev[stayDate]) return prev;
        const next = { ...prev };
        delete next[stayDate];
        return next;
      });
    },
    [getEditableBaselineValue]
  );

  const cancelInlineAvailabilityEdit = useCallback((stayDate: string) => {
    suppressedBlurDateRef.current = stayDate;
    pendingFocusTargetRef.current = null;
    queuedNextInputRef.current = null;
    if (editingAvailDateRef.current === stayDate) {
      editingAvailDateRef.current = null;
    }
    setEditingAvailDate((curr) => (curr === stayDate ? null : curr));
    setEditingAvailValue('');
    setCellAvailErrors((prev) => {
      if (!prev[stayDate]) return prev;
      const next = { ...prev };
      delete next[stayDate];
      return next;
    });
  }, []);

  const commitInlineAvailability = useCallback(
    async (
      record: DailyRateIntelligence,
      rawText: string,
      nextRowToFocus?: DailyRateIntelligence | null
    ): Promise<boolean> => {
      const targetDate = record.dateStr;
      if (inFlightAvailDatesRef.current.has(targetDate)) {
        return false;
      }

      const trimmed = rawText.trim();
      const rowTotalRooms = record.totalRooms || hotelTotalRooms;
      if (!trimmed || !/^\d+$/.test(trimmed)) {
        const errMsg = `Saisissez un entier entre 0 et ${rowTotalRooms}.`;
        queuedNextInputRef.current = null;
        activeSaveNavTargetRef.current = null;
        suppressedBlurDateRef.current = null;
        setCellAvailErrors((prev) => ({ ...prev, [targetDate]: errMsg }));
        setInlineAvailErrorBanner({ dateStr: targetDate, message: errMsg });
        pendingFocusTargetRef.current = { stayDate: targetDate, mode: 'selectAll' };
        editingAvailDateRef.current = targetDate;
        setEditingAvailDate(targetDate);
        setEditingAvailValue(rawText);
        setFocusTriggerSeq((s) => s + 1);
        return false;
      }

      const parsedVal = parseInt(trimmed, 10);
      if (Number.isNaN(parsedVal) || parsedVal < 0 || parsedVal > rowTotalRooms) {
        const errMsg = `Valeur hors capacité : entre 0 et ${rowTotalRooms} ch.`;
        queuedNextInputRef.current = null;
        activeSaveNavTargetRef.current = null;
        suppressedBlurDateRef.current = null;
        setCellAvailErrors((prev) => ({ ...prev, [targetDate]: errMsg }));
        setInlineAvailErrorBanner({ dateStr: targetDate, message: errMsg });
        pendingFocusTargetRef.current = { stayDate: targetDate, mode: 'selectAll' };
        editingAvailDateRef.current = targetDate;
        setEditingAvailDate(targetDate);
        setEditingAvailValue(rawText);
        setFocusTriggerSeq((s) => s + 1);
        return false;
      }

      inFlightAvailDatesRef.current.add(targetDate);
      activeSaveNavTargetRef.current = {
        fromDate: targetDate,
        nextRecord: nextRowToFocus || null,
      };
      queuedNextInputRef.current = null;
      setSavingAvailDates((prev) => ({ ...prev, [targetDate]: true }));
      setCellAvailErrors((prev) => {
        if (!prev[targetDate]) return prev;
        const next = { ...prev };
        delete next[targetDate];
        return next;
      });

      try {
        const outcome = await updateManualAvailableRooms({
          hotel,
          stayDate: targetDate,
          newAvailableRooms: parsedVal,
          currentVisibleAvailableRooms: record.hasInternalPmsData ? record.remainingRooms : undefined,
          actorEmail,
        });

        if (!outcome.success) {
          const errMsg = outcome.error || 'Échec de l’enregistrement dans Supabase.';
          queuedNextInputRef.current = null;
          activeSaveNavTargetRef.current = null;
          suppressedBlurDateRef.current = null;
          setCellAvailErrors((prev) => ({ ...prev, [targetDate]: errMsg }));
          setInlineAvailErrorBanner({
            dateStr: targetDate,
            message: errMsg,
            tableMissing: Boolean(outcome.tableMissing),
          });
          // Conserver la saisie dans la cellule active sans passer à la ligne suivante
          pendingFocusTargetRef.current = { stayDate: targetDate, mode: 'selectAll' };
          editingAvailDateRef.current = targetDate;
          setEditingAvailDate(targetDate);
          setEditingAvailValue(rawText);
          setFocusTriggerSeq((s) => s + 1);
          return false;
        }

        // Succès confirmé (Supabase ou persistance locale & serveur si Migration 09 absente)
        setInlineAvailErrorBanner((curr) => (curr?.dateStr === targetDate ? null : curr));
        if (outcome.tableMissing) {
          setMigration09NoticeVisible(true);
        } else if (outcome.storageMode === 'supabase') {
          setMigration09NoticeVisible(false);
        }

        if (!outcome.skipped) {
          void syncInventoryAvailabilityToPlanning(
            hotel,
            targetDate,
            outcome.state?.availableRooms ?? parsedVal,
            outcome.state?.totalRooms ?? rowTotalRooms
          );
        }

        const recalculated = recalculateHotelRateIntelligence(hotel, events, false);
        setRecords(recalculated);
        setRmsVersion((v) => v + 1);

        const confirmedDelta = outcome.skipped ? 0 : (outcome.historyEntry?.pickupDelta ?? 0);
        setCellAvailConfirmed((prev) => ({
          ...prev,
          [targetDate]: { delta: confirmedDelta, skipped: outcome.skipped, ts: Date.now() },
        }));

        const oldTimer = confirmationTimersRef.current.get(targetDate);
        if (oldTimer) window.clearTimeout(oldTimer);
        const timerId = window.setTimeout(() => {
          setCellAvailConfirmed((prev) => {
            if (!prev[targetDate]) return prev;
            const next = { ...prev };
            delete next[targetDate];
            return next;
          });
        }, 2600);
        confirmationTimersRef.current.set(targetDate, timerId);

        const signedPickup = confirmedDelta > 0 ? `+${confirmedDelta}` : `${confirmedDelta}`;
        if (outcome.skipped) {
          onShowToast?.(`${targetDate} : ${parsedVal} ch. confirmées (Pickup 0)`);
        } else {
          onShowToast?.(
            `${targetDate} enregistré : ${parsedVal} ch. · Pickup ${signedPickup} · Occ ${outcome.state?.occupancyPercent ?? 0}%`
          );
        }

        activeSaveNavTargetRef.current = null;
        const buffered = queuedNextInputRef.current as {
          targetDate: string;
          text: string;
          commitNext: boolean;
        } | null;
        queuedNextInputRef.current = null;

        if (nextRowToFocus) {
          const freshNextRec = recalculated.find((r) => r.dateStr === nextRowToFocus.dateStr) || nextRowToFocus;
          if (buffered && buffered.targetDate === freshNextRec.dateStr && buffered.text.length > 0) {
            focusInlineAvailabilityCell(freshNextRec.dateStr, freshNextRec, buffered.text, 'caretEnd');
            if (buffered.commitNext) {
              const sortedFresh = [...recalculated]
                .filter((x) => x.dateStr >= freshNextRec.dateStr)
                .sort((a, b) => a.dateStr.localeCompare(b.dateStr));
              const afterNext = sortedFresh[1] || null;
              queueMicrotask(() => {
                void commitInlineAvailability(freshNextRec, buffered.text, afterNext);
              });
            }
          } else {
            focusInlineAvailabilityCell(freshNextRec.dateStr, freshNextRec, undefined, 'selectAll');
          }
        } else {
          if (editingAvailDateRef.current === targetDate) {
            editingAvailDateRef.current = null;
            setEditingAvailDate(null);
            setEditingAvailValue('');
          }
        }
        return true;
      } finally {
        inFlightAvailDatesRef.current.delete(targetDate);
        if (activeSaveNavTargetRef.current?.fromDate === targetDate) {
          activeSaveNavTargetRef.current = null;
        }
        setSavingAvailDates((prev) => {
          if (!prev[targetDate]) return prev;
          const next = { ...prev };
          delete next[targetDate];
          return next;
        });
      }
    },
    [hotel, hotelTotalRooms, actorEmail, events, onShowToast, focusInlineAvailabilityCell]
  );

  const handleQuickEmptySave = async () => {
    if (quickEmptySaving) return;
    const trimmed = quickEmptyRooms.trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(quickEmptyDate)) {
      setInlineAvailErrorBanner({ dateStr: quickEmptyDate || todayStr, message: 'Date invalide.' });
      return;
    }
    if (!trimmed || !/^\d+$/.test(trimmed)) {
      setInlineAvailErrorBanner({
        dateStr: quickEmptyDate,
        message: `Saisissez un entier entre 0 et ${hotelTotalRooms}.`,
      });
      return;
    }
    const parsedVal = parseInt(trimmed, 10);
    if (parsedVal < 0 || parsedVal > hotelTotalRooms) {
      setInlineAvailErrorBanner({
        dateStr: quickEmptyDate,
        message: `La valeur doit être comprise entre 0 et ${hotelTotalRooms} chambres.`,
      });
      return;
    }

    setQuickEmptySaving(true);
    try {
      const outcome = await updateManualAvailableRooms({
        hotel,
        stayDate: quickEmptyDate,
        newAvailableRooms: parsedVal,
        actorEmail,
      });
      if (!outcome.success) {
        setInlineAvailErrorBanner({
          dateStr: quickEmptyDate,
          message: outcome.error || 'Échec de l’enregistrement Supabase.',
          tableMissing: outcome.tableMissing,
        });
        return;
      }
      setInlineAvailErrorBanner(null);
      if (outcome.tableMissing) {
        setMigration09NoticeVisible(true);
      } else if (outcome.storageMode === 'supabase') {
        setMigration09NoticeVisible(false);
      }
      if (!outcome.skipped) {
        await syncInventoryAvailabilityToPlanning(
          hotel,
          quickEmptyDate,
          outcome.state?.availableRooms ?? parsedVal,
          outcome.state?.totalRooms ?? hotelTotalRooms
        );
      }
      setRecords(recalculateHotelRateIntelligence(hotel, events));
      setRmsVersion((v) => v + 1);
      onShowToast?.(`Disponibilité ${quickEmptyDate} enregistrée en base (${parsedVal} ch.)`);
    } finally {
      setQuickEmptySaving(false);
    }
  };

  const handleExportCSV = () => {
    exportRateGridToCSV(synchronizedRecords, hotel.name);
    onShowToast?.('Export CSV complet des 21 colonnes RM téléchargé avec succès');
  };

  const handleToggleRule = (ruleId: string) => {
    const updated = toggleLearnedCalibrationRule(ruleId);
    setCalibrationRules(updated);
    onShowToast?.('Statut de la règle d’apprentissage mis à jour (réversible)');
  };

  return (
    <div className="space-y-6 w-full px-2 sm:px-4 lg:px-6 pb-16">
      {/* 1. Header Exécutif Revenue Management */}
      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/90 dark:border-slate-800 p-5 shadow-2xs space-y-4">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-2">
              <span className="p-2 rounded-xl bg-violet-100 dark:bg-violet-900/40 text-violet-700 dark:text-violet-300">
                <TrendingUp className="w-5 h-5" />
              </span>
              <h1 className="text-xl font-black text-slate-900 dark:text-slate-100 tracking-tight">
                Pricing Intelligence & Décision Revenue Management
              </h1>
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
              Moteur d’optimisation tarifaire hôtelière multi-facteurs • Croisement D-EDGE CRS, Planning, Réservations & Lighthouse.
            </p>
          </div>

          {/* Sub-Navigation & Actions */}
          <div className="flex flex-wrap items-center gap-2.5">
            <div className="flex items-center bg-slate-100 dark:bg-slate-800 p-1 rounded-xl text-xs font-bold">
              <button
                onClick={() => setActiveSubTab('grid')}
                className={`px-3 py-1.5 rounded-lg transition-all cursor-pointer flex items-center gap-1.5 ${
                  activeSubTab === 'grid'
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-2xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                }`}
              >
                <Layers className="w-3.5 h-3.5 text-violet-600 dark:text-violet-400" />
                <span>Grille 21 Colonnes RM ({synchronizedRecords.length})</span>
              </button>
              <button
                onClick={() => setActiveSubTab('lighthouse')}
                className={`px-3 py-1.5 rounded-lg transition-all cursor-pointer flex items-center gap-1.5 ${
                  activeSubTab === 'lighthouse'
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-2xs font-black'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                }`}
              >
                <TrendingUp className="w-3.5 h-3.5 text-violet-600 dark:text-violet-400" />
                <span>Veille Lighthouse (5 onglets)</span>
                <span className="px-1.5 py-0.2 rounded text-[9px] bg-violet-100 dark:bg-violet-900/40 text-violet-800 dark:text-violet-300 font-extrabold uppercase">
                  Nouveau
                </span>
              </button>
              <button
                onClick={() => setActiveSubTab('historical')}
                className={`px-3 py-1.5 rounded-lg transition-all cursor-pointer flex items-center gap-1.5 ${
                  activeSubTab === 'historical'
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-2xs font-bold'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                }`}
              >
                <Database className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                <span>Données Historiques & Import Excel</span>
              </button>
              <button
                onClick={() => setActiveSubTab('backtest')}
                className={`px-3 py-1.5 rounded-lg transition-all cursor-pointer flex items-center gap-1.5 ${
                  activeSubTab === 'backtest'
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-2xs font-bold'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                }`}
              >
                <ShieldCheck className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
                <span>Backtesting & Précision</span>
              </button>
              <button
                onClick={() => setActiveSubTab('learning')}
                className={`px-3 py-1.5 rounded-lg transition-all cursor-pointer flex items-center gap-1.5 ${
                  activeSubTab === 'learning'
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-2xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                }`}
              >
                <Award className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
                <span>Apprentissage & Traçabilité ({learningStats.totalDecisions})</span>
              </button>
            </div>

            {/* Roue de configuration dans le header */}
            <button
              onClick={() => setShowColumnConfigModal(true)}
              className="px-3 py-1.5 bg-violet-50 dark:bg-violet-950/40 hover:bg-violet-100 dark:hover:bg-violet-900/50 text-violet-800 dark:text-violet-300 border border-violet-200 dark:border-violet-800/70 rounded-xl text-xs font-bold transition-all cursor-pointer flex items-center gap-1.5 shadow-2xs"
              title="Configurer les colonnes et indicateurs affichés (Roue de Configuration)"
            >
              <Settings className="w-3.5 h-3.5 text-violet-600 dark:text-violet-400 animate-[spin_8s_linear_infinite]" />
              <span>Colonnes ({activeColumnsCount}/21)</span>
            </button>

            <button
              onClick={handleExportCSV}
              className="px-3 py-1.5 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300 rounded-xl text-xs font-bold transition-colors cursor-pointer flex items-center gap-1.5"
              title="Exporter les 21 colonnes au format CSV conforme RM"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Exporter CSV ({activeColumnsCount} col.)</span>
            </button>

            <button
              onClick={() => {
                const res = exportCompleteHistoricalExcel({ hotelName: hotel.name });
                onShowToast?.(`✓ Historique complet des prix et de l'occupation exporté au format Excel (${res.totalRows} dates)`);
              }}
              className="px-3 py-1.5 bg-emerald-50 dark:bg-emerald-950/40 hover:bg-emerald-100 dark:hover:bg-emerald-900/50 text-emerald-800 dark:text-emerald-300 border border-emerald-300 dark:border-emerald-700/70 rounded-xl text-xs font-bold transition-all shadow-2xs cursor-pointer flex items-center gap-1.5"
              title="Télécharger l'historique complet des prix et taux d'occupation au format Excel pour travail hors ligne"
            >
              <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
              <span>Historique Complet (Excel)</span>
            </button>

            {onGoToExcelUpload && (
              <button
                onClick={onGoToExcelUpload}
                className="px-3 py-1.5 bg-violet-50 dark:bg-violet-950/40 hover:bg-violet-100 dark:hover:bg-violet-900/50 text-violet-700 dark:text-violet-300 border border-violet-200 dark:border-violet-800/70 rounded-xl text-xs font-bold transition-colors cursor-pointer flex items-center gap-1.5"
              >
                <Upload className="w-3.5 h-3.5" />
                <span>Importer Fichiers Excel</span>
              </button>
            )}

            {onNavigateToPlanning && (
              <button
                onClick={onNavigateToPlanning}
                className="px-3 py-1.5 bg-violet-600 hover:bg-violet-700 text-white rounded-xl text-xs font-bold transition-colors cursor-pointer flex items-center gap-1.5 whitespace-nowrap shrink-0"
              >
                <Calendar className="w-3.5 h-3.5" />
                <span>Planning Tarifaire</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>

        {/* Hôtel Pilote & Métadonnées Source */}
        <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-slate-100 dark:border-slate-800/80 text-xs">
          <div className="flex items-center gap-3 flex-wrap">
            <span className="flex items-center gap-1.5 font-bold text-slate-900 dark:text-slate-100">
              <Building className="w-3.5 h-3.5 text-violet-600 dark:text-violet-400" />
              <span>{hotel.name}</span>
              <span className="text-slate-400 font-normal tabular-nums">({hotelTotalRooms} ch. • {hotel.city})</span>
            </span>
            <span className="text-slate-300">|</span>
            <span className="flex items-center gap-1.5 text-slate-700 dark:text-slate-300 font-semibold bg-slate-50 dark:bg-slate-800/60 px-2.5 py-0.5 rounded-md border border-slate-200 dark:border-slate-800 tabular-nums">
              <span>Panel Compset actif : {activeCompsetMetas.length} concurrents directs (max 10)</span>
            </span>
            <span className="text-slate-600 dark:text-slate-400 bg-slate-50 dark:bg-slate-800/60 px-2 py-0.5 rounded-md border border-slate-200 dark:border-slate-800 tabular-nums">
              Bornes : {barFloor}€ – {barCeiling}€
            </span>
            {activeLhImport && (
              <span className="inline-flex items-center gap-1.5 text-emerald-800 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/40 px-2.5 py-0.5 rounded-md border border-emerald-200 dark:border-emerald-800/70 font-bold">
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                <span>Source Lighthouse : Import réel ({activeLhImport.metadata.fileName})</span>
              </span>
            )}
          </div>

          <div className="flex items-center gap-3 text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
            <span>Date d’observation : <strong>{todayStr.split('-').reverse().join('/')}</strong></span>
            <span>•</span>
            <span className="text-violet-700 dark:text-violet-300 font-bold">Capacité Totale : {hotelTotalRooms} chambres</span>
          </div>
        </div>
      </div>

      {activeSubTab === 'historical' ? (
        <HistoricalDataImportView
          hotel={hotel}
          onShowToast={onShowToast}
          onDataImported={() => {
            setRecords(getRateIntelligenceRecords(hotel));
          }}
        />
      ) : activeSubTab === 'backtest' ? (
        <BacktestingValidationDashboard
          hotel={hotel}
          onShowToast={onShowToast}
        />
      ) : activeSubTab === 'lighthouse' ? (
        <LighthouseCompetitiveIntelligenceView
          hotel={hotel}
          configVersion={configVersion}
          onShowToast={onShowToast}
          onApplyRecommendationToRMS={async (dateStr, rate, reason) => {
            const matched = records.find((r) => r.dateStr === dateStr);
            const res = await validateRateSuggestionUnified({
              hotel,
              stayDate: dateStr,
              action: 'modify',
              recordId: matched?.id,
              customRateEur: rate,
              minStay: 1,
              reasonCode: 'custom',
              reasonNote: `Recommandation Veille Concurrentielle Lighthouse : ${reason}`,
              actor: actorEmail,
            });
            setRecords(res.records);
            refreshAuditAndRules();
            if (!res.ok) {
              onShowToast(`Échec enregistrement (${dateStr}) : ${res.dbError || res.message}`);
              return;
            }
            onShowToast(`✓ Tarif conseillé de ${rate}€ validé, enregistré et synchronisé pour le ${dateStr}`);
          }}
        />
      ) : activeSubTab === 'grid' ? (
        <>
          {/* 2. Cartes Synthétiques de Performance RM & Positionnement (100 % données réelles) */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
            {/* KPI 1 : Position Compset & Rang */}
            <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 space-y-1">
              <div className="flex items-center justify-between text-violet-800 dark:text-violet-300 text-xs font-semibold">
                <span className="flex items-center gap-1.5">
                  <Trophy className="w-3.5 h-3.5 text-violet-600 dark:text-violet-400" />
                  <span>Position Compset</span>
                </span>
                <span className="text-[10px] font-bold text-violet-700 dark:text-violet-300 bg-violet-100 dark:bg-violet-900/40 px-2 py-0.5 rounded tabular-nums">
                  {summaryKpis.avgTotalAvailable > 0
                    ? `Rang ${summaryKpis.avgRank} / ${summaryKpis.avgTotalAvailable}`
                    : 'N/D'}
                </span>
              </div>
              <div className="text-xl font-black text-slate-900 dark:text-slate-100 tracking-tight">
                {summaryKpis.avgTotalAvailable === 0
                  ? 'Aucune donnée'
                  : Number(summaryKpis.avgRank) <= 1.8
                  ? '1er moins cher du quartier'
                  : Number(summaryKpis.avgRank) <= 2.8
                  ? '2e moins cher'
                  : 'Position Médiane'}
              </div>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-tight tabular-nums">
                BAR Moyen : <strong>{summaryKpis.hasRealBarAvg ? `${summaryKpis.avgCurrentBar} €` : 'N/D'}</strong> vs Méd.{' '}
                <strong>{summaryKpis.hasCompsetAvg ? `${summaryKpis.avgCompsetMedian} €` : 'N/D'}</strong>
              </p>
            </div>

            {/* KPI 2 : ADR Net & RevPAR Réel */}
            <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 space-y-1">
              <div className="flex items-center justify-between text-slate-500 dark:text-slate-400 text-xs font-medium">
                <span>ADR Net & RevPAR</span>
                <span className="text-[10px] font-bold text-slate-600 dark:text-slate-400 bg-slate-100 dark:bg-slate-800 px-1.5 py-0.5 rounded">
                  PMS / Dispo Live
                </span>
              </div>
              <div className="text-2xl font-bold text-slate-900 dark:text-slate-100 tabular-nums flex items-baseline gap-2">
                <span>{summaryKpis.avgAdrNet > 0 ? `${summaryKpis.avgAdrNet} €` : 'N/D'}</span>
                {summaryKpis.avgRevpar > 0 && (
                  <span className="text-xs font-semibold text-emerald-600 dark:text-emerald-400">
                    (RevPAR {summaryKpis.avgRevpar} €)
                  </span>
                )}
              </div>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                Occ. Moyenne OTB : <strong>{summaryKpis.hasPmsAvg ? `${summaryKpis.avgOccupancy}%` : 'N/D'}</strong>
              </p>
            </div>

            {/* KPI 3 : Chiffre d'Affaires Net Hébergement */}
            <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 space-y-1">
              <div className="flex items-center justify-between text-emerald-800 dark:text-emerald-300 text-xs font-semibold">
                <span>CA Hébergement Net</span>
                <span className="text-[10px] font-bold text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/60 px-1.5 py-0.5 rounded border border-emerald-200 dark:border-emerald-800/50">
                  Par Nuitée
                </span>
              </div>
              <div className="text-2xl font-bold text-emerald-700 dark:text-emerald-300 tabular-nums">
                {summaryKpis.totalNetRevenue > 0
                  ? `${summaryKpis.totalNetRevenue.toLocaleString('fr-FR')} €`
                  : 'N/D'}
              </div>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Calculé uniquement sur les nuits avec ADR & stock réels
              </p>
            </div>

            {/* KPI 4 : Répartition des Statuts de Marché */}
            <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 space-y-1">
              <div className="flex items-center justify-between text-slate-500 dark:text-slate-400 text-xs font-medium">
                <span>Statuts de Positionnement</span>
                <span className="text-[10px] font-bold text-violet-700 dark:text-violet-300 bg-violet-50 dark:bg-violet-950/40 px-1.5 py-0.5 rounded border border-violet-200/60 dark:border-violet-800/60">
                  Lighthouse
                </span>
              </div>
              <div className="flex items-center gap-1.5 pt-0.5 tabular-nums">
                <span
                  className="inline-flex items-center gap-1 text-xs font-black text-emerald-800 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/40 px-2 py-0.5 rounded-md border border-emerald-200 dark:border-emerald-800/70"
                  title="Significativement moins cher"
                >
                  <ArrowDownRight className="w-3 h-3 text-emerald-600 dark:text-emerald-400" />
                  {summaryKpis.significantlyCheaperDays}j
                </span>
                <span
                  className="inline-flex items-center gap-1 text-xs font-black text-sky-800 dark:text-sky-300 bg-sky-50 dark:bg-sky-950/40 px-2 py-0.5 rounded-md border border-sky-200 dark:border-sky-800/70"
                  title="Aligné sur le marché"
                >
                  <CheckCircle2 className="w-3 h-3 text-sky-600 dark:text-sky-400" />
                  {summaryKpis.alignedDays}j
                </span>
                <span
                  className="inline-flex items-center gap-1 text-xs font-black text-amber-800 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/40 px-2 py-0.5 rounded-md border border-amber-200 dark:border-amber-800/70"
                  title="Plus cher que le compset"
                >
                  <ArrowUpRight className="w-3 h-3 text-amber-600 dark:text-amber-400" />
                  {summaryKpis.moreExpensiveDays}j
                </span>
              </div>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Moins cher · Aligné · Plus cher (hors N/D)
              </p>
            </div>

            {/* KPI 5 : Décisions RM en Attente & Gain Détecté */}
            <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 space-y-1">
              <div className="flex items-center justify-between text-slate-500 dark:text-slate-400 text-xs font-medium">
                <span>Décisions en Attente</span>
                <span className="text-[10px] font-bold text-rose-700 dark:text-rose-300 bg-rose-50 dark:bg-rose-950/40 px-1.5 py-0.5 rounded border border-rose-200/60 dark:border-rose-800/60">
                  Validation Humaine
                </span>
              </div>
              <div className="text-2xl font-bold text-rose-600 dark:text-rose-400 tabular-nums flex items-baseline gap-2">
                <span>{summaryKpis.pendingDecisionsCount}</span>
                <span className="text-xs font-normal text-slate-500 dark:text-slate-400">à valider</span>
              </div>
              <p className="text-[11px] text-emerald-700 dark:text-emerald-300 font-semibold tabular-nums">
                Gain potentiel : +{summaryKpis.totalGainPotential.toLocaleString('fr-FR')} €
              </p>
            </div>
          </div>

          {/* Bannière Interactive d'Alertes Bornes de Sécurité (Planchers / Plafonds) */}
          {summaryKpis.safetyAlertsCount > 0 && (
            <div className="bg-amber-50/90 dark:bg-slate-900 border border-amber-200/90 dark:border-amber-800/60 rounded-2xl p-3.5 px-4 flex flex-wrap items-center justify-between gap-3 shadow-2xs">
              <div className="flex items-center gap-3">
                <span className="p-2 rounded-xl bg-amber-100 dark:bg-amber-950/60 border border-transparent dark:border-amber-800/50 text-amber-800 dark:text-amber-300 shrink-0">
                  <ShieldAlert className="w-4 h-4" />
                </span>
                <div>
                  <div className="text-xs font-bold text-amber-950 dark:text-amber-100 flex items-center gap-2 flex-wrap">
                    <span>Garde-fous & Bornes de Sécurité Tarifaire : {summaryKpis.safetyAlertsCount} dates sous surveillance</span>
                    <span className="text-[10px] font-black px-1.5 py-0.5 rounded bg-amber-200 dark:bg-amber-950/60 border border-transparent dark:border-amber-800/60 text-amber-900 dark:text-amber-200 tabular-nums">
                      Plancher {barFloor}€ · Plafond {barCeiling}€ · Saut max {maxJumpEur}€
                    </span>
                  </div>
                  <p className="text-[11px] text-amber-800 dark:text-amber-300/90 mt-0.5 tabular-nums">
                    {summaryKpis.floorAlertsCount > 0 && <span className="mr-2"><strong>{summaryKpis.floorAlertsCount}</strong> au plancher ({barFloor}€)</span>}
                    {summaryKpis.ceilingAlertsCount > 0 && <span className="mr-2"><strong>{summaryKpis.ceilingAlertsCount}</strong> au plafond ({barCeiling}€)</span>}
                    {summaryKpis.largeStepAlertsCount > 0 && <span><strong>{summaryKpis.largeStepAlertsCount}</strong> sauts &gt; {maxJumpEur}€</span>}
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => setRiskFilter(riskFilter === 'safety_guardrail' ? 'all' : 'safety_guardrail')}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all cursor-pointer shadow-2xs flex items-center gap-1.5 ${
                    riskFilter === 'safety_guardrail'
                      ? 'bg-amber-700 text-white'
                      : 'bg-white dark:bg-slate-800/80 text-amber-900 dark:text-amber-200 border border-amber-300 dark:border-amber-700/70 hover:bg-amber-100 dark:hover:bg-amber-950/60'
                  }`}
                >
                  <Filter className="w-3.5 h-3.5" />
                  <span>{riskFilter === 'safety_guardrail' ? 'Afficher toutes les dates' : 'Filtrer ces alertes de sécurité'}</span>
                </button>
              </div>
            </div>
          )}

          {/* 2b. Veille Concurrentielle Centralisée — Évolutions J-1 à J-30 & Opportunités RM */}
          {(() => {
            const firstSyncCentralDate =
              synchronizedRecords.find((r) => centralDayMap.has(r.dateStr))?.dateStr ||
              centralSummaries[0]?.dateStr ||
              '';
            const activeExplorerDate =
              selectedIntelDate && centralDayMap.has(selectedIntelDate)
                ? selectedIntelDate
                : firstSyncCentralDate;
            const activeExplorerSummary = activeExplorerDate
              ? centralDayMap.get(activeExplorerDate) || null
              : null;

            const formatEvolutionCell = (m: RateEvolutionMetric) => {
              if (m.direction === 'indisponible') {
                return {
                  badge: 'Indisponible',
                  tone: 'text-rose-700 dark:text-rose-300 bg-rose-50 dark:bg-rose-950/40 border-rose-200 dark:border-rose-800/60',
                  detail: 'Complet / Restriction',
                };
              }
              if (m.direction === 'donnee_manquante' || m.deltaEur === null || m.currentRateEur === null) {
                return {
                  badge: 'Donnée manquante',
                  tone: 'text-slate-500 dark:text-slate-400 bg-slate-100 dark:bg-slate-800 border-slate-200 dark:border-slate-700',
                  detail: m.currentRateEur !== null ? `N/D → ${m.currentRateEur}€` : 'N/D',
                };
              }
              const sign = m.deltaEur > 0 ? '+' : '';
              const pctTxt =
                m.deltaPct !== null ? ` (${m.deltaPct > 0 ? '+' : ''}${m.deltaPct}%)` : '';
              if (m.direction === 'hausse') {
                return {
                  badge: `Hausse ${sign}${m.deltaEur}€${pctTxt}`,
                  tone: 'text-emerald-800 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-800/60',
                  detail: `${m.previousRateEur ?? 'N/D'}€ → ${m.currentRateEur}€`,
                };
              }
              if (m.direction === 'baisse') {
                return {
                  badge: `Baisse ${m.deltaEur}€${pctTxt}`,
                  tone: 'text-rose-800 dark:text-rose-300 bg-rose-50 dark:bg-rose-950/40 border-rose-200 dark:border-rose-800/60',
                  detail: `${m.previousRateEur ?? 'N/D'}€ → ${m.currentRateEur}€`,
                };
              }
              return {
                badge: `Stabilité (0€)`,
                tone: 'text-sky-800 dark:text-sky-300 bg-sky-50 dark:bg-sky-950/40 border-sky-200 dark:border-sky-800/60',
                detail: `${m.previousRateEur ?? m.currentRateEur}€ → ${m.currentRateEur}€`,
              };
            };

            return (
              <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/90 dark:border-slate-800 shadow-2xs overflow-hidden">
                <div className="p-4 flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 dark:border-slate-800">
                  <div className="flex items-center gap-3">
                    <span className="p-2 rounded-xl bg-violet-100 dark:bg-violet-950/50 text-violet-700 dark:text-violet-300 shrink-0">
                      <Database className="w-4 h-4" />
                    </span>
                    <div>
                      <div className="flex items-center gap-2 flex-wrap">
                        <h3 className="text-xs sm:text-sm font-bold text-slate-900 dark:text-slate-100">
                          Veille Concurrentielle Centralisée — Évolutions J-1 / J-3 / J-7 / J-14 / J-30 & Opportunités RM
                        </h3>
                        {competitiveInsights.hasRealData ? (
                          <span className="text-[10px] font-bold px-2 py-0.5 rounded bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800/70 tabular-nums">
                            {competitiveInsights.totalSnapshots} relevés · {competitiveInsights.totalBatches} import(s)
                          </span>
                        ) : (
                          <span className="text-[10px] font-bold px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700">
                            Aucun relevé importé
                          </span>
                        )}
                      </div>
                      {competitiveInsights.hasRealData ? (
                        <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5">
                          <span>
                            Source : <strong className="text-slate-700 dark:text-slate-200">{competitiveInsights.lastFileName || 'Base centralisée'}</strong>
                          </span>
                          {competitiveInsights.lastObservedAt && (
                            <span>
                              · Relevé :{' '}
                              <strong className="tabular-nums">
                                {new Date(competitiveInsights.lastObservedAt).toLocaleString('fr-FR', {
                                  day: '2-digit',
                                  month: '2-digit',
                                  year: 'numeric',
                                  hour: '2-digit',
                                  minute: '2-digit',
                                })}
                              </strong>
                            </span>
                          )}
                          {competitiveInsights.roomTypesTracked.length > 0 && (
                            <span>· Chambres : {competitiveInsights.roomTypesTracked.slice(0, 3).join(', ')}</span>
                          )}
                          {competitiveInsights.ratePlansTracked.length > 0 && (
                            <span>· Plans : {competitiveInsights.ratePlansTracked.slice(0, 3).join(', ')}</span>
                          )}
                        </p>
                      ) : (
                        <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                          Importez un fichier Lighthouse / OTA dans l&apos;onglet Sources pour alimenter automatiquement le Pricing Intelligent sans données simulées.
                        </p>
                      )}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {competitiveInsights.hasRealData && (
                      <div className="hidden sm:flex items-center bg-slate-100 dark:bg-slate-800 p-0.5 rounded-xl border border-slate-200 dark:border-slate-700 text-[11px] font-bold">
                        {HORIZON_DEFINITIONS.map((h) => (
                          <button
                            key={h.horizon}
                            type="button"
                            onClick={() => setIntelHorizon(h.horizon)}
                            className={`px-2 py-1 rounded-lg transition-colors cursor-pointer whitespace-nowrap tabular-nums ${
                              intelHorizon === h.horizon
                                ? 'bg-violet-600 text-white shadow-2xs'
                                : 'text-slate-600 dark:text-slate-300 hover:bg-white/70 dark:hover:bg-slate-700'
                            }`}
                            title={`Analyser les hausses et baisses sur ${h.label}`}
                          >
                            {h.shortLabel}
                          </button>
                        ))}
                      </div>
                    )}
                    <button
                      type="button"
                      onClick={() => setActiveSubTab('lighthouse')}
                      className="px-2.5 py-1.5 rounded-xl text-xs font-bold bg-violet-50 dark:bg-violet-950/40 text-violet-700 dark:text-violet-300 border border-violet-200 dark:border-violet-800/60 hover:bg-violet-100 dark:hover:bg-violet-900/50 transition-colors cursor-pointer whitespace-nowrap shrink-0"
                    >
                      Analyse concurrentielle complète
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowCentralizedIntelPanel((v) => !v)}
                      className="px-2.5 py-1.5 rounded-xl text-xs font-bold bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-200 dark:hover:bg-slate-700 transition-colors cursor-pointer flex items-center gap-1 whitespace-nowrap shrink-0"
                    >
                      {showCentralizedIntelPanel ? (
                        <>
                          <ChevronUp className="w-3.5 h-3.5" />
                          <span>Réduire</span>
                        </>
                      ) : (
                        <>
                          <ChevronDown className="w-3.5 h-3.5" />
                          <span>Déplier</span>
                        </>
                      )}
                    </button>
                  </div>
                </div>

                {showCentralizedIntelPanel && competitiveInsights.hasRealData && (
                  <div className="p-4 space-y-4">
                    {/* 4 Cartes Signaux RM */}
                    <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-3 text-xs">
                      {/* Signal 1 : Concurrents en hausse */}
                      <div className="rounded-xl border border-emerald-200/80 dark:border-emerald-800/60 bg-emerald-50/40 dark:bg-emerald-950/20 p-3 space-y-2">
                        <div className="flex items-center justify-between font-bold text-emerald-900 dark:text-emerald-200">
                          <span className="flex items-center gap-1.5">
                            <ArrowUpRight className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                            Concurrents en hausse ({HORIZON_DEFINITIONS.find((h) => h.horizon === competitiveInsights.activeHorizon)?.shortLabel || 'J-1'})
                          </span>
                          <span className="tabular-nums text-[11px] bg-emerald-100 dark:bg-emerald-900/50 px-1.5 py-0.5 rounded">
                            {competitiveInsights.competitorsRaising.length}
                          </span>
                        </div>
                        {competitiveInsights.competitorsRaising.length === 0 ? (
                          <p className="text-[11px] text-slate-500 dark:text-slate-400">Aucune hausse exploitable sur cet horizon.</p>
                        ) : (
                          <div className="space-y-1.5">
                            {competitiveInsights.competitorsRaising.slice(0, 3).map((c) => {
                              const dateFr = c.maxDeltaDate ? c.maxDeltaDate.split('-').reverse().join('/') : '';
                              const pctStr = c.maxDeltaPct !== null ? ` (+${c.maxDeltaPct}%)` : '';
                              return (
                                <button
                                  key={`${c.competitorName}-${c.maxDeltaDate || 'na'}`}
                                  type="button"
                                  onClick={() => {
                                    if (c.maxDeltaDate) {
                                      setStartDateFilter(c.maxDeltaDate);
                                      setSelectedIntelDate(c.maxDeltaDate);
                                    }
                                  }}
                                  className="w-full flex items-center justify-between gap-2 text-[11px] hover:underline cursor-pointer text-left"
                                >
                                  <span className="flex items-center gap-1 min-w-0 flex-1">
                                    <span className="truncate font-medium text-slate-800 dark:text-slate-200">
                                      {c.competitorName}
                                    </span>
                                    {dateFr ? (
                                      <span className="text-slate-500 dark:text-slate-400 font-normal tabular-nums shrink-0">
                                        · {dateFr}
                                      </span>
                                    ) : null}
                                  </span>
                                  <span className="font-bold text-emerald-700 dark:text-emerald-300 tabular-nums shrink-0 text-right">
                                    {c.previousRateEur && c.currentRateEur ? `${c.previousRateEur}→${c.currentRateEur}€ ` : ''}
                                    +{c.maxDeltaEur}€{pctStr}
                                  </span>
                                </button>
                              );
                            })}
                          </div>
                        )}
                      </div>

                      {/* Signal 2 : Concurrents en baisse */}
                      <div className="rounded-xl border border-rose-200/80 dark:border-rose-800/60 bg-rose-50/40 dark:bg-rose-950/20 p-3 space-y-2">
                        <div className="flex items-center justify-between font-bold text-rose-900 dark:text-rose-200">
                          <span className="flex items-center gap-1.5">
                            <ArrowDownRight className="w-3.5 h-3.5 text-rose-600 dark:text-rose-400" />
                            Concurrents en baisse ({HORIZON_DEFINITIONS.find((h) => h.horizon === competitiveInsights.activeHorizon)?.shortLabel || 'J-1'})
                          </span>
                          <span className="tabular-nums text-[11px] bg-rose-100 dark:bg-rose-900/50 px-1.5 py-0.5 rounded">
                            {competitiveInsights.competitorsLowering.length}
                          </span>
                        </div>
                        {competitiveInsights.competitorsLowering.length === 0 ? (
                          <p className="text-[11px] text-slate-500 dark:text-slate-400">Aucune baisse exploitable sur cet horizon.</p>
                        ) : (
                          <div className="space-y-1.5">
                            {competitiveInsights.competitorsLowering.slice(0, 3).map((c) => {
                              const dateFr = c.maxDeltaDate ? c.maxDeltaDate.split('-').reverse().join('/') : '';
                              const pctStr = c.maxDeltaPct !== null ? ` (${c.maxDeltaPct}%)` : '';
                              return (
                                <button
                                  key={`${c.competitorName}-${c.maxDeltaDate || 'na'}`}
                                  type="button"
                                  onClick={() => {
                                    if (c.maxDeltaDate) {
                                      setStartDateFilter(c.maxDeltaDate);
                                      setSelectedIntelDate(c.maxDeltaDate);
                                    }
                                  }}
                                  className="w-full flex items-center justify-between gap-2 text-[11px] hover:underline cursor-pointer text-left"
                                >
                                  <span className="flex items-center gap-1 min-w-0 flex-1">
                                    <span className="truncate font-medium text-slate-800 dark:text-slate-200">
                                      {c.competitorName}
                                    </span>
                                    {dateFr ? (
                                      <span className="text-slate-500 dark:text-slate-400 font-normal tabular-nums shrink-0">
                                        · {dateFr}
                                      </span>
                                    ) : null}
                                  </span>
                                  <span className="font-bold text-rose-700 dark:text-rose-300 tabular-nums shrink-0 text-right">
                                    {c.previousRateEur && c.currentRateEur ? `${c.previousRateEur}→${c.currentRateEur}€ ` : ''}
                                    {c.maxDeltaEur}€{pctStr}
                                  </span>
                                </button>
                              );
                            })}
                          </div>
                        )}
                      </div>

                      {/* Signal 3 : Périodes de haute pression */}
                      <div className="rounded-xl border border-amber-200/80 dark:border-amber-800/60 bg-amber-50/40 dark:bg-amber-950/20 p-3 space-y-2">
                        <div className="flex items-center justify-between font-bold text-amber-900 dark:text-amber-200">
                          <span className="flex items-center gap-1.5">
                            <Zap className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
                            Périodes haute pression
                          </span>
                          <span className="tabular-nums text-[11px] bg-amber-100 dark:bg-amber-900/50 px-1.5 py-0.5 rounded">
                            {competitiveInsights.highPressurePeriods.length}
                          </span>
                        </div>
                        {competitiveInsights.highPressurePeriods.length === 0 ? (
                          <p className="text-[11px] text-slate-500 dark:text-slate-400">Aucune saturation critique détectée.</p>
                        ) : (
                          <div className="space-y-1">
                            {competitiveInsights.highPressurePeriods.slice(0, 3).map((p) => (
                              <button
                                key={p.dateStr}
                                type="button"
                                onClick={() => {
                                  setStartDateFilter(p.dateStr);
                                  setSelectedIntelDate(p.dateStr);
                                }}
                                className="w-full flex items-center justify-between gap-2 text-[11px] hover:underline cursor-pointer text-left"
                              >
                                <span className="font-semibold text-slate-800 dark:text-slate-200 tabular-nums">
                                  {p.dateStr.split('-').reverse().join('/')}
                                </span>
                                <span className="font-bold text-amber-800 dark:text-amber-300 tabular-nums shrink-0">
                                  Score {p.pressureScore} · {p.soldOutCount} complet(s) · {p.medianEur ? `${p.medianEur}€` : 'N/D'}
                                </span>
                              </button>
                            ))}
                          </div>
                        )}
                      </div>

                      {/* Signal 4 : Opportunités de repositionnement */}
                      <div className="rounded-xl border border-violet-200/80 dark:border-violet-800/60 bg-violet-50/40 dark:bg-violet-950/20 p-3 space-y-2">
                        <div className="flex items-center justify-between font-bold text-violet-900 dark:text-violet-200">
                          <span className="flex items-center gap-1.5">
                            <Sparkles className="w-3.5 h-3.5 text-violet-600 dark:text-violet-400" />
                            Opportunités repositionnement
                          </span>
                          <span className="tabular-nums text-[11px] bg-violet-100 dark:bg-violet-900/50 px-1.5 py-0.5 rounded">
                            {competitiveInsights.repricingOpportunities.length}
                          </span>
                        </div>
                        {competitiveInsights.repricingOpportunities.length === 0 ? (
                          <p className="text-[11px] text-slate-500 dark:text-slate-400">Positionnement aligné sur la médiane marché (dates BAR exploitable).</p>
                        ) : (
                          <div className="space-y-1.5">
                            {competitiveInsights.repricingOpportunities.slice(0, 3).map((op) => (
                              <button
                                key={op.dateStr}
                                type="button"
                                onClick={() => {
                                  setStartDateFilter(op.dateStr);
                                  setSelectedIntelDate(op.dateStr);
                                }}
                                className="w-full flex items-center justify-between gap-2 text-[11px] hover:underline cursor-pointer text-left"
                              >
                                <span className="font-semibold text-slate-800 dark:text-slate-200 tabular-nums">
                                  {op.dateStr.split('-').reverse().join('/')} ({op.ourRateEur}€ vs {op.marketMedianEur}€)
                                </span>
                                <span className="font-bold text-violet-700 dark:text-violet-300 tabular-nums shrink-0">
                                  +{op.gapVsMedianEur}€ (+{op.gapPct}%)
                                </span>
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>

                    {/* Explorateur 5 Horizons par date de séjour */}
                    {activeExplorerSummary && (
                      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-800/40 p-3 space-y-3">
                        <div className="flex flex-wrap items-center justify-between gap-3">
                          <div className="flex flex-wrap items-center gap-2 text-xs">
                            <span className="font-bold text-slate-800 dark:text-slate-200">
                              Comparatif à conditions équivalentes :
                            </span>
                            <select
                              value={activeExplorerSummary.dateStr}
                              onChange={(e) => setSelectedIntelDate(e.target.value)}
                              className="px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-bold text-slate-900 dark:text-slate-100 tabular-nums cursor-pointer"
                            >
                              {centralSummaries.slice(0, 90).map((s) => (
                                <option key={s.dateStr} value={s.dateStr}>
                                  {s.dateStr.split('-').reverse().join('/')} · Médiane{' '}
                                  {s.medianEur !== null ? `${s.medianEur}€` : 'N/D'} ({s.availableCount}/{s.totalCompetitorsCount})
                                </option>
                              ))}
                            </select>
                            <span className="text-[11px] text-slate-500 dark:text-slate-400">
                              {activeExplorerSummary.roomType} · {activeExplorerSummary.ratePlan} · {activeExplorerSummary.bookingConditions}
                            </span>
                          </div>

                          <div className="flex items-center bg-white dark:bg-slate-900 p-1 rounded-xl border border-slate-200 dark:border-slate-800 text-[11px] font-bold">
                            {HORIZON_DEFINITIONS.map((h) => {
                              const cov = competitiveInsights.horizonsCoverage[h.horizon];
                              return (
                                <button
                                  key={h.horizon}
                                  type="button"
                                  onClick={() => setIntelHorizon(h.horizon)}
                                  className={`px-2.5 py-1 rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0 tabular-nums ${
                                    intelHorizon === h.horizon
                                      ? 'bg-violet-600 text-white'
                                      : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
                                  }`}
                                  title={`${h.label} (${cov.availableCount}/${cov.totalCount} relevés comparables)`}
                                >
                                  {h.shortLabel}
                                </button>
                              );
                            })}
                          </div>
                        </div>

                        <div className="overflow-x-auto">
                          <table className="w-full text-left text-xs border-collapse">
                            <thead>
                              <tr className="border-b border-slate-200 dark:border-slate-700 text-[10px] uppercase tracking-wider text-slate-500 dark:text-slate-400">
                                <th className="py-2 pr-3 font-bold">Concurrent</th>
                                <th className="py-2 px-3 font-bold">Chambre · Plan · Conditions</th>
                                <th className="py-2 px-3 font-bold text-right">Tarif actuel</th>
                                <th className="py-2 px-3 font-bold text-right">
                                  Évolution {HORIZON_DEFINITIONS.find((d) => d.horizon === intelHorizon)?.shortLabel}
                                </th>
                                <th className="py-2 pl-3 font-bold text-right">Relevé</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-200/70 dark:divide-slate-800">
                              {activeExplorerSummary.competitors.map((comp) => {
                                const metric = comp.evolutions[intelHorizon];
                                const formatted = formatEvolutionCell(metric);
                                return (
                                  <tr key={`${comp.competitorName}-${comp.roomType}-${comp.ratePlan}`}>
                                    <td className="py-2 pr-3 font-semibold text-slate-900 dark:text-slate-100">
                                      {comp.competitorName}
                                    </td>
                                    <td className="py-2 px-3 text-[11px] text-slate-500 dark:text-slate-400">
                                      {comp.roomType} · {comp.ratePlan} · {comp.bookingConditions}
                                    </td>
                                    <td className="py-2 px-3 text-right font-bold tabular-nums text-slate-900 dark:text-slate-100">
                                      {comp.rateEur !== null ? `${comp.rateEur} €` : comp.statusLabel || 'N/D'}
                                    </td>
                                    <td className="py-2 px-3 text-right">
                                      <div className="inline-flex flex-col items-end gap-0.5">
                                        <span className={`px-2 py-0.5 rounded border text-[10px] font-bold tabular-nums ${formatted.tone}`}>
                                          {formatted.badge}
                                        </span>
                                        <span className="text-[10px] text-slate-500 dark:text-slate-400 tabular-nums">
                                          {formatted.detail}
                                        </span>
                                      </div>
                                    </td>
                                    <td className="py-2 pl-3 text-right text-[10px] text-slate-500 dark:text-slate-400 tabular-nums whitespace-nowrap">
                                      {new Date(comp.observedAt).toLocaleString('fr-FR', {
                                        day: '2-digit',
                                        month: '2-digit',
                                        hour: '2-digit',
                                        minute: '2-digit',
                                      })}
                                    </td>
                                  </tr>
                                );
                              })}
                            </tbody>
                          </table>
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })()}

          {/* 3. Barre d'Outils Complète & Sélecteur d'Horizon Temporel */}
          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/90 dark:border-slate-800 p-4 shadow-2xs space-y-3">
            <div className="flex flex-col lg:flex-row items-stretch lg:items-center justify-between gap-4">
              {/* Sélecteur de Durée (7j, 14j, 30j défaut, 60j, 90j, Tout) + Steppers */}
              <div className="flex flex-wrap items-center gap-2.5">
                <div className="text-xs font-bold text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
                  <Calendar className="w-4 h-4 text-violet-600 dark:text-violet-400" />
                  <span>Horizon :</span>
                </div>

                <div className="flex items-center bg-slate-100 dark:bg-slate-800 p-1 rounded-xl text-xs font-bold shadow-2xs">
                  {(
                    [
                      { id: '7d', label: '7 jours' },
                      { id: '14d', label: '14 jours' },
                      { id: '30d', label: '30 jours (Défaut)' },
                      { id: '60d', label: '60 jours' },
                      { id: '90d', label: '90 jours' },
                      { id: 'all', label: 'Tout' },
                    ] as { id: PeriodDuration; label: string }[]
                  ).map((btn) => (
                    <button
                      key={btn.id}
                      onClick={() => {
                        setPeriodDuration(btn.id);
                        setDayOffset(0);
                      }}
                      className={`px-3 py-1.5 rounded-lg transition-all cursor-pointer font-bold ${
                        periodDuration === btn.id
                          ? 'bg-violet-600 text-white shadow-2xs'
                          : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 hover:bg-slate-200/60 dark:hover:bg-slate-700/60'
                      }`}
                    >
                      {btn.label}
                    </button>
                  ))}
                </div>

                {periodDuration !== 'all' && (
                  <div className="flex items-center gap-1 bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-800 rounded-xl px-1.5 py-1 text-xs">
                    <button
                      onClick={() => handleStepPeriod('prev')}
                      className="p-1 hover:bg-slate-200 dark:hover:bg-slate-700 rounded-lg text-slate-600 dark:text-slate-400 transition-colors cursor-pointer"
                      title="Reculer dans la période"
                    >
                      <ChevronLeft className="w-3.5 h-3.5" />
                    </button>
                    <button
                      onClick={handleResetToToday}
                      className="px-2 py-0.5 text-[11px] font-bold text-slate-700 dark:text-slate-300 hover:text-violet-700 dark:hover:text-violet-300 transition-colors cursor-pointer"
                      title="Revenir à partir d'aujourd'hui"
                    >
                      Aujourd&apos;hui
                    </button>
                    <button
                      onClick={() => handleStepPeriod('next')}
                      className="p-1 hover:bg-slate-200 dark:hover:bg-slate-700 rounded-lg text-slate-600 dark:text-slate-400 transition-colors cursor-pointer"
                      title="Avancer dans la période"
                    >
                      <ChevronRightIcon className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}

                {/* Sélecteur explicite date de début */}
                <div className="flex items-center gap-1.5 bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-800 rounded-xl px-2.5 py-1 text-xs">
                  <span className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">Dès :</span>
                  <input
                    type="date"
                    value={startDateFilter}
                    onChange={(e) => {
                      const val = e.target.value;
                      if (!val) return;
                      setShowPastDates(val < todayStr);
                      setStartDateFilter(val);
                      setDayOffset(0);
                    }}
                    className="bg-transparent text-xs font-bold text-slate-800 dark:text-slate-200 focus:outline-hidden cursor-pointer"
                  />
                </div>

                {/* Badge d'indication de dates synchronisées */}
                <div className="hidden xl:inline-flex items-center gap-1 text-[11px] font-semibold text-slate-600 dark:text-slate-400 bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-800 px-2.5 py-1 rounded-xl">
                  <span>📅 {formatIsoDateFr(activeDateRange.startStr, { day: 'numeric', month: 'short' })}</span>
                  <span>→</span>
                  <span>{formatIsoDateFr(activeDateRange.endStr, { day: 'numeric', month: 'short' })}</span>
                  <span className="text-violet-700 dark:text-violet-300 font-bold ml-1">({activeDateRange.numDays}j synchronisés)</span>
                </div>

                {/* Case à cocher dates passées */}
                <label className="flex items-center gap-1.5 text-xs text-slate-600 dark:text-slate-400 cursor-pointer ml-1 select-none bg-slate-50 dark:bg-slate-800/60 border border-slate-200/70 dark:border-slate-800/70 px-2 py-1 rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors">
                  <input
                    type="checkbox"
                    checked={showPastDates}
                    onChange={(e) => {
                      const checked = e.target.checked;
                      setShowPastDates(checked);
                      if (!checked) {
                        if (startDateFilter < todayStr) setStartDateFilter(todayStr);
                        setDayOffset(0);
                      }
                    }}
                    className="rounded accent-violet-600 w-3.5 h-3.5 cursor-pointer"
                  />
                  <span className="font-medium">Dates passées</span>
                </label>
              </div>

              {/* Validation groupée & bascule vue */}
              <div className="flex items-center gap-2">
                {summaryKpis.pendingDecisionsCount > 0 && (
                  <button
                    onClick={() => void handleApplyAllPending()}
                    disabled={bulkValidating}
                    className="px-3.5 py-1.5 bg-violet-600 hover:bg-violet-700 disabled:opacity-60 text-white rounded-xl text-xs font-bold transition-all shadow-2xs cursor-pointer flex items-center gap-1.5"
                  >
                    {bulkValidating ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
                    <span>{bulkValidating ? 'Enregistrement...' : `Valider les ${summaryKpis.pendingDecisionsCount} tarifs`}</span>
                  </button>
                )}

                <div className="flex items-center bg-slate-100 dark:bg-slate-800 p-0.5 rounded-xl text-xs font-semibold">
                  <button
                    onClick={() => setViewMode('both')}
                    className={`px-2.5 py-1 rounded-lg transition-all cursor-pointer ${
                      viewMode === 'both' ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-2xs font-bold' : 'text-slate-600 dark:text-slate-400'
                    }`}
                  >
                    Mixte
                  </button>
                  <button
                    onClick={() => setViewMode('table')}
                    className={`px-2.5 py-1 rounded-lg transition-all cursor-pointer ${
                      viewMode === 'table' ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-2xs font-bold' : 'text-slate-600 dark:text-slate-400'
                    }`}
                  >
                    Grille
                  </button>
                  <button
                    onClick={() => setViewMode('chart')}
                    className={`px-2.5 py-1 rounded-lg transition-all cursor-pointer ${
                      viewMode === 'chart' ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-2xs font-bold' : 'text-slate-600 dark:text-slate-400'
                    }`}
                  >
                    Graphique
                  </button>
                </div>

                {/* Roue de Configuration des Colonnes RM */}
                <button
                  onClick={() => setShowColumnConfigModal(true)}
                  className="px-3 py-1.5 bg-violet-50 dark:bg-violet-950/40 hover:bg-violet-100 dark:hover:bg-violet-900/50 text-violet-800 dark:text-violet-300 border border-violet-200 dark:border-violet-800/70 rounded-xl text-xs font-bold transition-all shadow-2xs cursor-pointer flex items-center gap-1.5"
                  title="Sélectionner les indicateurs à afficher dans le tableau (Roue de Configuration)"
                >
                  <Settings className="w-3.5 h-3.5 text-violet-600 dark:text-violet-400 animate-[spin_8s_linear_infinite]" />
                  <span>Colonnes ({activeColumnsCount}/21)</span>
                </button>
              </div>
            </div>

            {/* Ligne 2 de Filtres : Demande, Risques, Statut, Catégorie Chambre & Recherche */}
            <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-slate-100 dark:border-slate-800/80">
              <div className="flex flex-wrap items-center gap-2">
                {/* Catégorie de Chambre */}
                <div className="flex items-center gap-1 bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-800 rounded-xl px-2.5 py-1.5 text-xs">
                  <BedDouble className="w-3.5 h-3.5 text-slate-400" />
                  <select
                    value={selectedRoomCategory}
                    onChange={(e) => setSelectedRoomCategory(e.target.value as RoomCategory)}
                    className="bg-transparent text-slate-700 dark:text-slate-300 font-semibold focus:outline-hidden cursor-pointer"
                  >
                    <option value="all">Toutes chambres ({hotelTotalRooms} ch.)</option>
                    {rmsConfig.roomTypologies.map((typ) => (
                      <option key={typ.id} value={typ.code === 'suite' ? 'deluxe_famille' : typ.code}>
                        {typ.name} ({typ.totalRooms} ch.)
                      </option>
                    ))}
                  </select>
                </div>

                {/* Niveau de Demande */}
                <div className="flex items-center gap-1 bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-800 rounded-xl px-2.5 py-1.5 text-xs">
                  <Activity className="w-3.5 h-3.5 text-slate-400" />
                  <select
                    value={demandFilter}
                    onChange={(e) => setDemandFilter(e.target.value)}
                    className="bg-transparent text-slate-700 dark:text-slate-300 font-semibold focus:outline-hidden cursor-pointer"
                  >
                    <option value="all">Toutes demandes</option>
                    <option value="exceptionnel">Exceptionnel (&ge; 80%)</option>
                    <option value="tres_fort">Très fort (65–79%)</option>
                    <option value="eleve">Élevé (50–64%)</option>
                    <option value="modere">Modéré (30–49%)</option>
                    <option value="faible">Faible (&lt; 30%)</option>
                  </select>
                </div>

                {/* Niveau de Risque & Bornes de Sécurité */}
                <div className="flex items-center gap-1 bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-800 rounded-xl px-2.5 py-1.5 text-xs">
                  <ShieldAlert className="w-3.5 h-3.5 text-slate-400" />
                  <select
                    value={riskFilter}
                    onChange={(e) => setRiskFilter(e.target.value)}
                    className="bg-transparent text-slate-700 dark:text-slate-300 font-semibold focus:outline-hidden cursor-pointer"
                  >
                    <option value="all">Tous niveaux de risque</option>
                    <option value="safety_guardrail">Bornes Sécurité (Planchers / Plafonds / Sauts)</option>
                    <option value="floor_alert">Alertes Plancher Sécurité ({barFloor}€)</option>
                    <option value="ceiling_alert">Alertes Plafond Sécurité ({barCeiling}€)</option>
                    <option value="large_step">Sauts Tarifaires Abrupts (&gt;{maxJumpEur}€)</option>
                    <option value="underpriced">Sous-tarification critique</option>
                    <option value="compression">Compression de marché</option>
                    <option value="stock">Stock résiduel critique (&lt;8 ch.)</option>
                    <option value="partial_data">Données partielles / horizon lointain</option>
                  </select>
                </div>

                {/* Statut Décisionnel */}
                <div className="flex items-center gap-1 bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-800 rounded-xl px-2.5 py-1.5 text-xs">
                  <Filter className="w-3.5 h-3.5 text-slate-400" />
                  <select
                    value={statusFilter}
                    onChange={(e) => setStatusFilter(e.target.value)}
                    className="bg-transparent text-slate-700 dark:text-slate-300 font-semibold focus:outline-hidden cursor-pointer"
                  >
                    <option value="all">Tous statuts décisionnels</option>
                    <option value="pending">⏳ À valider par RM</option>
                    <option value="applied">✅ Validé / Accepté</option>
                    <option value="modified">✏️ Modifié par RM</option>
                    <option value="rejected">❌ Refusé par RM</option>
                  </select>
                </div>
              </div>

              {/* Recherche Textuelle */}
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  placeholder="Rechercher événement ou date..."
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className="pl-8 pr-3 py-1.5 rounded-xl bg-white dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700/80 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 text-xs w-56 focus:w-64 transition-all focus:outline-hidden focus:border-violet-500"
                />
              </div>
            </div>
          </div>

          {/* 4. Graphique d'Évolution Tarifaire & Concurrentielle */}
          {(viewMode === 'chart' || viewMode === 'both') && (
            <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/90 dark:border-slate-800 p-5 shadow-2xs space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                    <BarChart3 className="w-4 h-4 text-violet-600 dark:text-violet-400" />
                    <span>Courbes Tarifaires Synchronisées & Taux d’Occupation OTB</span>
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    BAR Mon Hôtel vs Médiane Lighthouse & Tarif Suggéré RM. Activez les concurrents pour analyser les courbes individuelles.
                  </p>
                </div>

                {/* Toggles des Concurrents Individuels (jusqu'à 10 concurrents actifs) */}
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[11px] font-semibold text-slate-400 mr-1">
                    Compset ({activeCompsetMetas.length}) :
                  </span>
                  {activeCompsetMetas.map((c) => {
                    const isVisible = visibleCompetitors[c.name];
                    return (
                      <button
                        key={c.name}
                        onClick={() =>
                          setVisibleCompetitors((prev) => ({
                            ...prev,
                            [c.name]: !prev[c.name],
                          }))
                        }
                        className={`text-[10px] font-bold px-2 py-1 rounded-lg border transition-all cursor-pointer flex items-center gap-1 whitespace-nowrap shrink-0 ${
                          isVisible
                            ? 'bg-slate-900 dark:bg-slate-800 text-white border-slate-900 shadow-2xs'
                            : 'bg-slate-50 dark:bg-slate-800/60 text-slate-600 dark:text-slate-400 border-slate-200 dark:border-slate-800 hover:bg-slate-100 dark:hover:bg-slate-800'
                        }`}
                      >
                        <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: c.color }} />
                        <span>{c.name.replace(/^Hôtel\s+/i, '')}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Canvas Recharts */}
              <div className="h-72 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <ComposedChart data={chartData} margin={{ top: 10, right: 10, left: -10, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke={chartTokens.gridStroke} vertical={false} />
                    <XAxis dataKey="displayDate" tick={{ fontSize: 11, fill: chartTokens.axisTickColor }} axisLine={{ stroke: chartTokens.axisLineColor }} />
                    <YAxis yAxisId="left" tick={{ fontSize: 11, fill: chartTokens.axisTickColor }} domain={['dataMin - 30', 'dataMax + 40']} unit="€" axisLine={{ stroke: chartTokens.axisLineColor }} />
                    <YAxis yAxisId="right" orientation="right" tick={{ fontSize: 11, fill: '#10b981' }} domain={[0, 100]} unit="%" axisLine={{ stroke: '#10b981' }} />
                    <Tooltip
                      content={({ active, payload }) => {
                        if (active && payload && payload.length) {
                          const data = payload[0].payload;
                          return (
                            <div className="bg-slate-900 dark:bg-slate-800 text-white p-3.5 rounded-xl shadow-xl text-xs space-y-2 border border-slate-800 max-w-xs">
                              <div className="font-bold text-slate-100 flex items-center justify-between border-b border-slate-800 pb-1.5">
                                <span>{data.fullDate}</span>
                                <span className="text-violet-400 font-semibold truncate max-w-[140px]">
                                  {data.event}
                                </span>
                              </div>

                              <div className="space-y-1 font-mono text-[11px] tabular-nums">
                                <div className="flex justify-between text-white font-bold bg-slate-800/80 px-1.5 py-0.5 rounded">
                                  <span>Mon BAR Actuel :</span>
                                  <span>{data.currentBar !== null ? `${data.currentBar} €` : 'N/D'}</span>
                                </div>
                                <div className="flex justify-between text-amber-300">
                                  <span>Médiane Compset :</span>
                                  <span>{data.compsetMedian !== null ? `${data.compsetMedian} €` : 'N/D'}</span>
                                </div>
                                <div className="flex justify-between text-violet-300 font-bold">
                                  <span>Tarif Suggéré RM :</span>
                                  <span>{data.suggestedBar !== null ? `${data.suggestedBar} €` : 'N/D'}</span>
                                </div>
                                <div className="flex justify-between text-slate-300 pt-1 border-t border-slate-800">
                                  <span>Position Compset ({data.exploitableSummary}) :</span>
                                  <span className="font-bold text-white bg-violet-600/70 px-1.5 py-0.5 rounded text-[10px]">
                                    {data.rankingFraction}
                                  </span>
                                </div>
                                <div className="flex justify-between items-center text-[10px] pt-0.5">
                                  <span className="text-slate-400">Statut :</span>
                                  <span
                                    className={`font-bold px-1.5 py-0.5 rounded text-[10px] ${
                                      data.statusClassification === 'significantly_cheaper'
                                        ? 'bg-emerald-950 text-emerald-300 border border-emerald-500/40'
                                        : data.statusClassification === 'more_expensive'
                                        ? 'bg-amber-950 text-amber-300 border border-amber-500/40'
                                        : 'bg-sky-950 text-sky-300 border border-sky-500/40'
                                    }`}
                                  >
                                    {data.statusBadgeText}
                                  </span>
                                </div>
                                <div className="flex justify-between text-emerald-400">
                                  <span>Occupation OTB :</span>
                                  <span>{data.occupancy}%</span>
                                </div>

                                {activeCompsetMetas.filter((c) => visibleCompetitors[c.name]).map((c) => (
                                  <div key={c.name} className="flex justify-between text-[10px] text-slate-300 pt-0.5">
                                    <span className="truncate max-w-[140px]">{c.name} :</span>
                                    <span>{data[c.name] != null ? `${data[c.name]} €` : 'Indisp. / Complet'}</span>
                                  </div>
                                ))}

                                {data.soldOutCount > 0 && (
                                  <div className="text-rose-400 font-bold pt-1 text-[10px]">
                                    {data.soldOutCount} concurrent(s) épuisé(s) ou restreint(s)
                                  </div>
                                )}
                              </div>
                            </div>
                          );
                        }
                        return null;
                      }}
                    />

                    <Bar yAxisId="left" dataKey="currentBar" fill="#64748b" radius={[4, 4, 0, 0]} name="Mon Hôtel" barSize={chartData.length > 40 ? 6 : chartData.length > 15 ? 10 : 16} />
                    <Bar yAxisId="left" dataKey="compsetMedian" fill="#f59e0b" radius={[4, 4, 0, 0]} name="Médiane Compset" barSize={chartData.length > 40 ? 6 : chartData.length > 15 ? 10 : 16} />
                    <Line yAxisId="left" type="monotone" dataKey="suggestedBar" stroke="#7c3aed" strokeWidth={2.5} dot={{ r: chartData.length > 30 ? 2 : 4, fill: '#7c3aed' }} name="Tarif Suggéré RM" />
                    <Area yAxisId="right" type="monotone" dataKey="occupancy" fill="#10b981" stroke="#10b981" fillOpacity={0.08} strokeWidth={1.5} name="Occ. % OTB" />

                    {activeCompsetMetas.map((c) => {
                      if (!visibleCompetitors[c.name]) return null;
                      return (
                        <Line
                          key={c.name}
                          yAxisId="left"
                          type="monotone"
                          dataKey={c.name}
                          stroke={c.color}
                          strokeWidth={1.5}
                          strokeDasharray="4 2"
                          dot={{ r: 2.5, fill: c.color }}
                          connectNulls={false}
                          name={c.name}
                        />
                      );
                    })}
                  </ComposedChart>
                </ResponsiveContainer>
              </div>
            </div>
          )}

          {/* 5. Grille de Recommandation Tarifaire Professionnelle (Les 21 Colonnes Obligatoires - Section 5) */}
          {(viewMode === 'table' || viewMode === 'both') && (
            <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/90 dark:border-slate-800 shadow-2xs overflow-hidden">
              <div className="p-4 border-b border-slate-100 dark:border-slate-800/80 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                    <Layers className="w-4 h-4 text-violet-600 dark:text-violet-400" />
                    <span>Tableau de Recommandation Tarifaire Professionnel ({synchronizedRecords.length} dates)</span>
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Structure complète à 21 colonnes RM • Cliquez sur une ligne pour ouvrir l’analyse épistémologique et le comparatif compset ({activeCompsetMetas.length} concurrents).
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <span className="hidden lg:inline-flex items-center gap-1.5 text-[11px] font-medium text-slate-500 dark:text-slate-400 bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-800 px-2.5 py-1.5 rounded-xl">
                    <Edit3 className="w-3 h-3 text-violet-600 dark:text-violet-400" />
                    <span>Saisie directe Dispo : cliquer → saisir → Entrée</span>
                  </span>

                  <button
                    onClick={() => setShowColumnConfigModal(true)}
                    className="flex items-center gap-1.5 text-xs font-bold text-violet-700 dark:text-violet-300 bg-violet-50 dark:bg-violet-950/40 hover:bg-violet-100 dark:hover:bg-violet-900/50 border border-violet-200 dark:border-violet-800/70 px-3 py-1.5 rounded-xl transition-all cursor-pointer shadow-2xs"
                    title="Personnaliser les colonnes affichées dans la grille (Roue de Configuration)"
                  >
                    <Settings className="w-3.5 h-3.5 text-violet-600 dark:text-violet-400" />
                    <span>Colonnes ({activeColumnsCount}/21)</span>
                  </button>

                  <div className="flex items-center gap-2 text-xs font-semibold text-slate-600 dark:text-slate-400 bg-slate-50 dark:bg-slate-800/60 px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-800 tabular-nums">
                    <span>{hotel.name}</span>
                    <span className="text-slate-300">•</span>
                    <span>{hotelTotalRooms} Chambres</span>
                  </div>
                </div>
              </div>

              {/* Bandeau d'erreur de validation/persistance tarifaire Supabase */}
              {rateValidationErrorBanner && (
                <div className="mx-4 mt-3 p-3 rounded-xl border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 text-rose-900 dark:text-rose-100 text-xs space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-start gap-2">
                      <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-rose-600 dark:text-rose-400" />
                      <div>
                        <span className="font-bold">Échec d&apos;enregistrement tarifaire ({rateValidationErrorBanner.dateStr}) : </span>
                        <span>{rateValidationErrorBanner.message}</span>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => setRateValidationErrorBanner(null)}
                      className="p-1 rounded-lg hover:bg-rose-100 dark:hover:bg-rose-900/40 text-rose-600 dark:text-rose-300 cursor-pointer"
                      aria-label="Fermer l'alerte"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  {rateValidationErrorBanner.schemaIssue && (
                    <div className="flex flex-wrap items-center gap-2 pl-6">
                      <button
                        type="button"
                        onClick={() => {
                          navigator.clipboard?.writeText(RATE_VALIDATION_MIGRATION_SQL);
                          setCopiedRateMigrationSql(true);
                          onShowToast?.('Script SQL Migration 10 copié dans le presse-papier.');
                          setTimeout(() => setCopiedRateMigrationSql(false), 2500);
                        }}
                        className="px-2.5 py-1 rounded-lg bg-rose-600 hover:bg-rose-700 text-white font-bold text-[11px] inline-flex items-center gap-1.5 cursor-pointer"
                      >
                        {copiedRateMigrationSql ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                        <span>{copiedRateMigrationSql ? 'SQL copié !' : 'Copier SQL (Migration 10)'}</span>
                      </button>
                    </div>
                  )}
                </div>
              )}

              {/* Bandeau d'erreur inline uniquement en cas de véritable erreur de validation / réseau / RLS */}
              {inlineAvailErrorBanner && (
                <div className="mx-4 mt-3 p-3 rounded-xl border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 text-rose-900 dark:text-rose-100 text-xs">
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-start gap-2">
                      <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-rose-600 dark:text-rose-400" />
                      <div>
                        <span className="font-bold">Échec d&apos;enregistrement ({inlineAvailErrorBanner.dateStr}) : </span>
                        <span>{inlineAvailErrorBanner.message}</span>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => setInlineAvailErrorBanner(null)}
                      className="p-1 rounded-lg hover:bg-rose-100 dark:hover:bg-rose-900/40 text-rose-600 dark:text-rose-300 cursor-pointer"
                      aria-label="Fermer l'alerte"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              )}

              {/* Notice compacte non bloquante lorsque les tables Migration 09 ne sont pas encore créées dans Supabase */}
              {migration09NoticeVisible && !migration09Dismissed && (() => {
                const { url: supabaseUrl } = getSupabaseCredentials();
                const projectRefMatch = supabaseUrl.match(/^https?:\/\/([a-z0-9-]+)\.supabase\.co/i);
                const sqlEditorUrl = projectRefMatch
                  ? `https://supabase.com/dashboard/project/${projectRefMatch[1]}/sql/new`
                  : 'https://supabase.com/dashboard';

                return (
                  <div className="mx-4 mt-3 px-3 py-2.5 rounded-xl border border-amber-200 dark:border-amber-800/80 bg-amber-50/80 dark:bg-amber-950/30 text-amber-900 dark:text-amber-100 text-xs space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <Info className="w-4 h-4 shrink-0 text-amber-600 dark:text-amber-400" />
                        <span className="leading-snug">
                          <span className="font-bold">Persistance locale &amp; serveur active :</span>{' '}
                          les tables Supabase (<code className="font-mono text-[11px]">Migration 09</code>) ne sont pas encore créées. Vos saisies sont enregistrées sans blocage et prêtes à être synchronisées.
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => setMigration09Dismissed(true)}
                        className="p-1 rounded-lg hover:bg-amber-100 dark:hover:bg-amber-900/40 text-amber-700 dark:text-amber-300 cursor-pointer shrink-0"
                        aria-label="Masquer cette information"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          navigator.clipboard?.writeText(INVENTORY_AVAILABILITY_MIGRATION_SQL);
                          setCopiedMigrationSql(true);
                          onShowToast?.('Script SQL Migration 09 copié dans le presse-papier.');
                          setTimeout(() => setCopiedMigrationSql(false), 2500);
                        }}
                        className="px-2.5 py-1 rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-bold text-[11px] inline-flex items-center gap-1.5 cursor-pointer"
                      >
                        {copiedMigrationSql ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                        <span>{copiedMigrationSql ? 'SQL copié !' : 'Copier SQL (Migration 09)'}</span>
                      </button>

                      <a
                        href={sqlEditorUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="px-2.5 py-1 rounded-lg border border-amber-300 dark:border-amber-700 bg-white dark:bg-slate-900 text-amber-800 dark:text-amber-200 font-semibold text-[11px] inline-flex items-center gap-1.5"
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                        <span>Ouvrir SQL Editor Supabase</span>
                      </a>

                      <button
                        type="button"
                        disabled={checkingAvailabilityTables}
                        onClick={async () => {
                          setCheckingAvailabilityTables(true);
                          const syncRes = await syncPendingInventoryFallbackToSupabase(hotel.id);
                          setCheckingAvailabilityTables(false);
                          if (syncRes.ok) {
                            setMigration09NoticeVisible(false);
                            setShowMigrationSqlPreview(false);
                            setRecords(recalculateHotelRateIntelligence(hotel, events));
                            setRmsVersion((v) => v + 1);
                            onShowToast?.(
                              syncRes.syncedCount > 0
                                ? `Supabase synchronisé (${syncRes.syncedCount} saisie(s) transférée(s)) !`
                                : 'Tables Supabase Migration 09 détectées et actives !'
                            );
                          } else {
                            onShowToast?.(
                              syncRes.error || 'Les tables Supabase Migration 09 ne sont pas encore détectées.'
                            );
                          }
                        }}
                        className="px-2.5 py-1 rounded-lg border border-emerald-300 dark:border-emerald-700 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-200 font-bold text-[11px] inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                      >
                        <RefreshCw className={`w-3.5 h-3.5 ${checkingAvailabilityTables ? 'animate-spin' : ''}`} />
                        <span>{checkingAvailabilityTables ? 'Synchronisation...' : 'Vérifier & Synchroniser'}</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => setShowMigrationSqlPreview((v) => !v)}
                        className="px-2 py-1 rounded-lg text-[11px] font-semibold text-amber-800 dark:text-amber-300 hover:underline inline-flex items-center gap-1 cursor-pointer"
                      >
                        {showMigrationSqlPreview ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                        <span>{showMigrationSqlPreview ? 'Masquer SQL' : 'Afficher SQL'}</span>
                      </button>
                    </div>

                    {showMigrationSqlPreview && (
                      <pre className="p-3 rounded-lg bg-slate-900 text-slate-100 text-[10px] font-mono overflow-x-auto max-h-44 select-all border border-slate-700">
                        {INVENTORY_AVAILABILITY_MIGRATION_SQL}
                      </pre>
                    )}
                  </div>
                );
              })()}

              {synchronizedRecords.length === 0 ? (
                <div className="p-8 text-center space-y-4">
                  <div className="mx-auto w-12 h-12 rounded-2xl bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 flex items-center justify-center text-slate-500 dark:text-slate-300">
                    <Database className="w-5 h-5" />
                  </div>
                  <div className="max-w-lg mx-auto space-y-1.5">
                    <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                      Aucune donnée réelle importée ou saisie pour {hotel.name}
                    </h3>
                    <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                      Aucune donnée de démonstration n&apos;est affichée. Importez vos fichiers Lighthouse / D-EDGE ou initialisez une date ci-dessous pour démarrer la saisie directe dans le tableau.
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
                    {onGoToExcelUpload && (
                      <button
                        type="button"
                        onClick={onGoToExcelUpload}
                        className="px-4 py-2 rounded-xl bg-violet-600 hover:bg-violet-700 text-white text-xs font-bold transition-colors cursor-pointer inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                      >
                        <Upload className="w-3.5 h-3.5" />
                        <span>Importer Lighthouse / D-EDGE</span>
                      </button>
                    )}
                    <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60">
                      <input
                        type="date"
                        value={quickEmptyDate}
                        onChange={(e) => setQuickEmptyDate(e.target.value)}
                        className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg px-2 py-1 text-xs font-semibold text-slate-800 dark:text-slate-100 tabular-nums"
                      />
                      <input
                        type="text"
                        inputMode="numeric"
                        value={quickEmptyRooms}
                        onChange={(e) => setQuickEmptyRooms(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            void handleQuickEmptySave();
                          }
                        }}
                        placeholder={`Dispo (0-${hotelTotalRooms})`}
                        className="w-24 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg px-2 py-1 text-xs font-bold text-center text-slate-900 dark:text-slate-100 tabular-nums"
                        title="Appuyez sur Entrée pour enregistrer directement en base"
                      />
                      <span className="text-[11px] text-slate-500 dark:text-slate-400">
                        ch. · Entrée ↵
                      </span>
                      {quickEmptySaving && <Loader2 className="w-3.5 h-3.5 animate-spin text-violet-600" />}
                    </div>
                  </div>
                </div>
              ) : (
                <>

              {/* Table avec défilement horizontal fluide et colonnes dynamiques */}
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs text-slate-600 dark:text-slate-400 border-collapse">
                  <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800 text-[10px] font-black uppercase text-slate-500 dark:text-slate-400 tracking-wider">
                    <tr>
                      {visibleColumns.date_day && <th className="py-3 px-3">1. Date & Jour</th>}
                      {visibleColumns.event && <th className="py-3 px-3">3. Événement</th>}
                      {visibleColumns.demand && <th className="py-3 px-2 text-center">4. Demande</th>}
                      {visibleColumns.current_bar && <th className="py-3 px-2 text-right">5. Tarif Actuel</th>}
                      {visibleColumns.compset_rank && <th className="py-3 px-2 text-center">Pos. Compset</th>}
                      {visibleColumns.lh_median && <th className="py-3 px-2 text-right">6. Médian LH</th>}
                      {visibleColumns.lh_avg && <th className="py-3 px-2 text-right">7. Moyen LH</th>}
                      {visibleColumns.lh_range && <th className="py-3 px-2 text-center">8/9. Min / Max</th>}
                      {visibleColumns.pickup && <th className="py-3 px-2 text-center">10. Pickup 24h</th>}
                      {visibleColumns.dispo && <th className="py-3 px-2 text-center">11. Dispo</th>}
                      {visibleColumns.occ && <th className="py-3 px-2 text-center">12. Occ %</th>}
                      {visibleColumns.adr && <th className="py-3 px-2 text-right">13. ADR Net</th>}
                      {visibleColumns.revpar && <th className="py-3 px-2 text-right">14. RevPAR</th>}
                      {visibleColumns.lead_time && <th className="py-3 px-2 text-center">15. Lead Time</th>}
                      {visibleColumns.suggested && <th className="py-3 px-3 text-right text-violet-700 dark:text-violet-300 bg-violet-50/50 dark:bg-violet-950/35">16. Suggéré RM</th>}
                      {visibleColumns.safety_alert && <th className="py-3 px-2 text-center text-rose-700 dark:text-rose-300 bg-rose-50/50 dark:bg-rose-950/35">🚨 Sécurité Bornes</th>}
                      {visibleColumns.delta && <th className="py-3 px-2 text-center">17. Écart</th>}
                      {visibleColumns.strategy && <th className="py-3 px-2 text-center whitespace-nowrap">18. Stratégie</th>}
                      {visibleColumns.justification && <th className="py-3 px-2 text-center whitespace-nowrap">19. Explication</th>}
                      {visibleColumns.confidence && <th className="py-3 px-2 text-center">20. Confiance</th>}
                      {visibleColumns.validation && <th className="py-3 px-3 text-right">21. Validation</th>}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                    {synchronizedRecords.map((r, idx) => {
                      const isExpanded = expandedRowId === r.id;
                      const ranking = calculateCompsetRanking(r, hotel.name);
                      const isUnderpriced = r.underpricedAlert && r.status === 'pending';
                      const isApplied = r.status === 'applied';
                      const safetyAlert = detectSafetyAlert(r, barFloor, barCeiling, maxJumpEur);
                      const strategyInfo = getStrategyShortInfo(r.rmRecommendation.strategyLabel);

                      return (
                        <React.Fragment key={r.id}>
                          <tr
                            onClick={() => setExpandedRowId(isExpanded ? null : r.id)}
                            className={`transition-colors cursor-pointer select-none ${
                              safetyAlert.hasAlert && safetyAlert.severity === 'critical'
                                ? 'bg-rose-50/25 dark:bg-rose-950/20 hover:bg-rose-50/60 dark:hover:bg-rose-950/35'
                                : isUnderpriced
                                ? 'bg-rose-50/35 dark:bg-rose-950/25 hover:bg-rose-50/70 dark:hover:bg-rose-950/40'
                                : isApplied
                                ? 'bg-emerald-50/25 dark:bg-emerald-950/20 hover:bg-emerald-50/50 dark:hover:bg-emerald-950/35'
                                : 'hover:bg-slate-50/90 dark:hover:bg-slate-800/50'
                            }`}
                          >
                            {/* 1 & 2. Date & Jour */}
                            {visibleColumns.date_day && (
                              <td className="py-3 px-3 whitespace-nowrap">
                                <div className="flex items-center gap-1.5">
                                  <div>
                                    <div className="font-bold text-slate-900 dark:text-slate-100">
                                      {r.dayOfWeek.slice(0, 3)}. {formatIsoDateFr(r.dateStr, { day: 'numeric', month: 'short' })}
                                    </div>
                                    <div className="text-[10px] text-slate-400 font-mono">{r.dateStr}</div>
                                  </div>
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      const pred = computeFullPredictivePricingRecommendation({
                                        dateStr: r.dateStr,
                                        hotelId: hotel.id,
                                        currentBarEur: r.currentBarEur,
                                        roomsSoldOtb: r.dedgeReservations.bookedRoomsNights || 36,
                                        totalRooms: hotel.roomCount || HOTEL_TOTAL_ROOMS,
                                        pickup1d: r.dedgePickup?.pickup1d || 0,
                                        pickup7d: r.dedgePickup?.pickup7d || 6,
                                        leadTimeDays: r.dedgeReservations?.leadTimeDaysAvg || 21,
                                        compsetMedianEur: r.compsetMedianEur,
                                        compsetMinEur: r.compsetMinEur,
                                        compsetMaxEur: r.compsetMaxEur,
                                        soldOutCompetitorsCount: r.lighthouse.soldOutCount || 0,
                                        hasEvent: !!r.eventTitle,
                                        eventTitle: r.eventTitle,
                                        eventExpectedAttendance: (r.rmScore || 50) * 1000,
                                        eventDistanceKm: 3.5,
                                      });
                                      setSelectedPredictiveRec(pred);
                                    }}
                                    className="p-1 rounded-lg text-slate-400 hover:text-violet-700 dark:hover:text-violet-300 hover:bg-violet-50 dark:hover:bg-violet-950/50 transition-colors"
                                    title="Ouvrir le panneau d'analyse prédictive multi-années et scénarios"
                                  >
                                    <Sparkles className="w-3.5 h-3.5 text-violet-500" />
                                  </button>
                                </div>
                              </td>
                            )}

                            {/* 3. Événement */}
                            {visibleColumns.event && (
                              <td className="py-3 px-3 max-w-[160px]">
                                {r.eventTitle ? (
                                  <div className="space-y-0.5">
                                    <div className="text-[11px] font-bold text-violet-700 dark:text-violet-300 truncate" title={r.eventTitle}>
                                      {r.eventTitle}
                                    </div>
                                    <div className="flex items-center gap-1">
                                      <span className="text-[9px] font-bold px-1.5 py-0.2 rounded bg-violet-100 dark:bg-violet-900/40 text-violet-800 dark:text-violet-300">
                                        Score {r.rmScore}
                                      </span>
                                    </div>
                                  </div>
                                ) : (
                                  <span className="text-[11px] text-slate-400">Sans événement</span>
                                )}
                              </td>
                            )}

                            {/* 4. Demande Marché réelle (score réel ou N/D) */}
                            {visibleColumns.demand && (
                              <td className="py-3 px-2 text-center whitespace-nowrap">
                                {!r.hasRealDemand ? (
                                  <span className="text-[11px] font-semibold text-slate-400">N/D</span>
                                ) : (
                                  <span
                                    className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded text-[10px] font-bold uppercase tracking-wide tabular-nums ${
                                      r.demandLevel === 'exceptionnel'
                                        ? 'bg-rose-100 dark:bg-rose-900/40 text-rose-800 dark:text-rose-300 border border-rose-200 dark:border-rose-800/70'
                                        : r.demandLevel === 'tres_fort'
                                        ? 'bg-amber-100 dark:bg-amber-900/40 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-800/70'
                                        : r.demandLevel === 'eleve'
                                        ? 'bg-violet-100 dark:bg-violet-900/40 text-violet-800 dark:text-violet-300 border border-violet-200 dark:border-violet-800/70'
                                        : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-800'
                                    }`}
                                    title={`Indice de demande marché calculé : ${r.rmScore}%`}
                                  >
                                    {r.demandLevel === 'exceptionnel'
                                      ? `Excep. (${r.rmScore}%)`
                                      : r.demandLevel === 'tres_fort'
                                      ? `T. Fort (${r.rmScore}%)`
                                      : r.demandLevel === 'eleve'
                                      ? `Élevé (${r.rmScore}%)`
                                      : r.demandLevel === 'modere'
                                      ? `Modéré (${r.rmScore}%)`
                                      : `Faible (${r.rmScore}%)`}
                                  </span>
                                )}
                              </td>
                            )}

                            {/* 5. Tarif Actuel commercialisé */}
                            {visibleColumns.current_bar && (
                              <td className="py-3 px-2 text-right whitespace-nowrap">
                                {r.hasRealBarRate && r.currentBarEur > 0 ? (
                                  <>
                                    <span className="font-black text-slate-900 dark:text-slate-100 text-xs tabular-nums">
                                      {r.currentBarEur} €
                                    </span>
                                    <div className="text-[9px] text-slate-400">Min {r.currentMinStay}n</div>
                                  </>
                                ) : (
                                  <span className="text-[11px] font-semibold text-slate-400">N/D</span>
                                )}
                              </td>
                            )}

                            {/* Position Compset & Statut Visuel */}
                            {visibleColumns.compset_rank && (
                              <td className="py-3 px-2 text-center whitespace-nowrap">
                                {r.hasRealBarRate && r.lighthouse.hasExploitableCompset ? (
                                  <div className="flex flex-col items-center gap-0.5">
                                    <span
                                      className={`inline-flex items-center gap-1 font-black text-[11px] px-2 py-0.5 rounded-md border tabular-nums shadow-2xs ${
                                        ranking.isCheapest
                                          ? 'bg-violet-100 dark:bg-violet-900/40 text-violet-900 dark:text-violet-200 border-violet-300 dark:border-violet-700/70 ring-1 ring-violet-400/30'
                                          : ranking.isMostExpensive
                                          ? 'bg-amber-100 dark:bg-amber-900/40 text-amber-900 dark:text-amber-200 border-amber-300 dark:border-amber-700/70'
                                          : 'bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-200 border-slate-300 dark:border-slate-700'
                                      }`}
                                      title={`Position : ${ranking.rankingFraction} (${r.lighthouse.exploitableSummary})`}
                                    >
                                      <Trophy className="w-3 h-3 text-violet-700 dark:text-violet-300" />
                                      <span>{ranking.rankingFraction}</span>
                                    </span>
                                    <span className="text-[9px] text-slate-400 tabular-nums">
                                      {r.lighthouse.exploitableSummary}
                                    </span>
                                  </div>
                                ) : (
                                  <span className="text-[11px] font-semibold text-slate-400">N/D</span>
                                )}
                              </td>
                            )}

                            {/* 6. Tarif Médian Lighthouse */}
                            {visibleColumns.lh_median && (
                              <td className="py-3 px-2 text-right whitespace-nowrap font-bold text-slate-800 dark:text-slate-200 tabular-nums">
                                {r.lighthouse.hasExploitableCompset ? `${r.lighthouse.compsetMedianEur} €` : 'N/D'}
                              </td>
                            )}

                            {/* 7. Tarif Moyen Lighthouse */}
                            {visibleColumns.lh_avg && (
                              <td className="py-3 px-2 text-right whitespace-nowrap text-slate-600 dark:text-slate-400 tabular-nums">
                                {r.lighthouse.hasExploitableCompset ? `${r.lighthouse.compsetAvgEur} €` : 'N/D'}
                              </td>
                            )}

                            {/* 8 & 9. Tarif Min / Max Compset */}
                            {visibleColumns.lh_range && (
                              <td className="py-3 px-2 text-center whitespace-nowrap text-[10px] text-slate-500 dark:text-slate-400 tabular-nums">
                                {r.lighthouse.hasExploitableCompset
                                  ? `[${r.lighthouse.compsetMinEur}€ - ${r.lighthouse.compsetMaxEur}€]`
                                  : 'N/D'}
                              </td>
                            )}

                            {/* 10. Pickup net (variation sur la dernière saisie + horizons J-1 / J-3 / J-7) */}
                            {visibleColumns.pickup && (() => {
                              const primaryPickup =
                                r.lastPickupDelta !== undefined ? r.lastPickupDelta : r.dedgePickup.pickup1d;
                              const signedPrimary = primaryPickup > 0 ? `+${primaryPickup}` : `${primaryPickup}`;
                              const show24hSub = r.dedgePickup.pickup1d !== primaryPickup;
                              return (
                                <td className="py-3 px-2 text-center whitespace-nowrap">
                                  {r.hasInternalPmsData ? (
                                    <div className="flex flex-col items-center gap-0.5">
                                      <span
                                        title={`Dernière variation (Ancien - Nouveau) : ${signedPrimary} ch. · J-1 : ${r.dedgePickup.pickup1d >= 0 ? `+${r.dedgePickup.pickup1d}` : r.dedgePickup.pickup1d} · J-3 : ${(r.pickup3d ?? r.dedgePickup.pickup3d) >= 0 ? `+${r.pickup3d ?? r.dedgePickup.pickup3d}` : (r.pickup3d ?? r.dedgePickup.pickup3d)} · J-7 : ${r.dedgePickup.pickup7d >= 0 ? `+${r.dedgePickup.pickup7d}` : r.dedgePickup.pickup7d}`}
                                        className={`font-bold tabular-nums text-xs px-1.5 py-0.5 rounded ${
                                          primaryPickup >= 5
                                            ? 'bg-emerald-100 dark:bg-emerald-900/40 text-emerald-800 dark:text-emerald-300 font-black'
                                            : primaryPickup > 0
                                            ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300'
                                            : primaryPickup < 0
                                            ? 'bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300'
                                            : 'text-slate-600 dark:text-slate-400'
                                        }`}
                                      >
                                        {signedPrimary}
                                      </span>
                                      {show24hSub && (
                                        <span className="text-[9px] text-slate-400 tabular-nums">
                                          J-1: {r.dedgePickup.pickup1d > 0 ? `+${r.dedgePickup.pickup1d}` : r.dedgePickup.pickup1d}
                                        </span>
                                      )}
                                    </div>
                                  ) : (
                                    <span className="text-[11px] font-semibold text-slate-400">N/D</span>
                                  )}
                                </td>
                              );
                            })()}

                            {/* 11. Disponibilité — Édition directe inline type Excel (Entrée = Save & Ligne suivante) */}
                            {visibleColumns.dispo && (() => {
                              const isEditingThis = editingAvailDate === r.dateStr;
                              const isSavingThis = Boolean(savingAvailDates[r.dateStr]);
                              const cellErr = cellAvailErrors[r.dateStr];
                              const confirmedBadge = cellAvailConfirmed[r.dateStr];
                              const nextRowRec =
                                idx + 1 < synchronizedRecords.length ? synchronizedRecords[idx + 1] : null;
                              const prevRowRec = idx > 0 ? synchronizedRecords[idx - 1] : null;

                              return (
                                <td
                                  className="py-2 px-2 text-center whitespace-nowrap tabular-nums"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    if (!isEditingThis && !isSavingThis) {
                                      focusInlineAvailabilityCell(r.dateStr, r);
                                    }
                                  }}
                                >
                                  {isEditingThis ? (
                                    <div className="inline-flex flex-col items-center gap-0.5">
                                      <div className="inline-flex items-center gap-1">
                                        <input
                                          ref={(el) => {
                                            if (el) inlineAvailInputRefs.current.set(r.dateStr, el);
                                            else inlineAvailInputRefs.current.delete(r.dateStr);
                                          }}
                                          type="text"
                                          inputMode="numeric"
                                          data-inline-dispo-date={r.dateStr}
                                          value={editingAvailValue}
                                          readOnly={isSavingThis}
                                          onFocus={() => {
                                            if (suppressedBlurDateRef.current === r.dateStr) {
                                              suppressedBlurDateRef.current = null;
                                            }
                                          }}
                                          onChange={(e) => {
                                            if (isSavingThis || inFlightAvailDatesRef.current.has(r.dateStr)) {
                                              return;
                                            }
                                            const raw = e.target.value;
                                            if (/^[0-9]*$/.test(raw) || raw === '') {
                                              setEditingAvailValue(raw);
                                            }
                                            if (cellErr) {
                                              setCellAvailErrors((prev) => {
                                                const next = { ...prev };
                                                delete next[r.dateStr];
                                                return next;
                                              });
                                            }
                                          }}
                                          onKeyDown={(e) => {
                                            if (isSavingThis || inFlightAvailDatesRef.current.has(r.dateStr)) {
                                              const navTarget = activeSaveNavTargetRef.current;
                                              const targetNextDate = navTarget?.fromDate === r.dateStr ? navTarget.nextRecord?.dateStr : null;
                                              if (e.key === 'Enter' || e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                                                e.preventDefault();
                                                e.stopPropagation();
                                                if (
                                                  e.key === 'Enter' &&
                                                  !e.shiftKey &&
                                                  targetNextDate &&
                                                  queuedNextInputRef.current?.targetDate === targetNextDate &&
                                                  queuedNextInputRef.current.text.length > 0
                                                ) {
                                                  queuedNextInputRef.current.commitNext = true;
                                                }
                                                return;
                                              }
                                              if (/^[0-9]$/.test(e.key) && targetNextDate) {
                                                e.preventDefault();
                                                e.stopPropagation();
                                                const prevBuf =
                                                  queuedNextInputRef.current?.targetDate === targetNextDate
                                                    ? queuedNextInputRef.current
                                                    : { targetDate: targetNextDate, text: '', commitNext: false };
                                                queuedNextInputRef.current = {
                                                  ...prevBuf,
                                                  text: prevBuf.text + e.key,
                                                };
                                                return;
                                              }
                                              if (
                                                e.key === 'Backspace' &&
                                                targetNextDate &&
                                                queuedNextInputRef.current?.targetDate === targetNextDate &&
                                                queuedNextInputRef.current.text.length > 0
                                              ) {
                                                e.preventDefault();
                                                e.stopPropagation();
                                                queuedNextInputRef.current = {
                                                  ...queuedNextInputRef.current,
                                                  text: queuedNextInputRef.current.text.slice(0, -1),
                                                };
                                                return;
                                              }
                                              if (e.key === 'Escape') {
                                                e.preventDefault();
                                                e.stopPropagation();
                                                queuedNextInputRef.current = null;
                                              }
                                              return;
                                            }

                                            if (e.key === 'Enter') {
                                              e.preventDefault();
                                              e.stopPropagation();
                                              suppressedBlurDateRef.current = r.dateStr;
                                              const targetNav = e.shiftKey ? prevRowRec : nextRowRec;
                                              void commitInlineAvailability(r, e.currentTarget.value, targetNav);
                                            } else if (e.key === 'Escape') {
                                              e.preventDefault();
                                              e.stopPropagation();
                                              cancelInlineAvailabilityEdit(r.dateStr);
                                            } else if (e.key === 'ArrowDown') {
                                              e.preventDefault();
                                              e.stopPropagation();
                                              suppressedBlurDateRef.current = r.dateStr;
                                              void commitInlineAvailability(r, e.currentTarget.value, nextRowRec);
                                            } else if (e.key === 'ArrowUp') {
                                              e.preventDefault();
                                              e.stopPropagation();
                                              suppressedBlurDateRef.current = r.dateStr;
                                              void commitInlineAvailability(r, e.currentTarget.value, prevRowRec);
                                            }
                                          }}
                                          onBlur={(e) => {
                                            if (suppressedBlurDateRef.current === r.dateStr) {
                                              suppressedBlurDateRef.current = null;
                                              return;
                                            }
                                            if (isSavingThis || inFlightAvailDatesRef.current.has(r.dateStr)) {
                                              return;
                                            }
                                            const currentInputVal = e.currentTarget.value;
                                            const baselineStr = String(getEditableBaselineValue(r.dateStr, r));
                                            if (currentInputVal.trim() === baselineStr) {
                                              if (editingAvailDateRef.current === r.dateStr) {
                                                editingAvailDateRef.current = null;
                                                setEditingAvailDate(null);
                                              }
                                              return;
                                            }
                                            void commitInlineAvailability(r, currentInputVal, null);
                                          }}
                                          aria-label={`Chambres disponibles le ${r.dateStr}`}
                                          className={`w-16 px-1.5 py-1 rounded-lg border-2 text-xs font-black text-center tabular-nums select-text bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 focus:outline-hidden ${
                                            cellErr
                                              ? 'border-rose-500 ring-2 ring-rose-500/20'
                                              : 'border-violet-600 ring-2 ring-violet-500/20'
                                          } ${isSavingThis ? 'opacity-70' : ''}`}
                                        />
                                        {isSavingThis && (
                                          <Loader2 className="w-3.5 h-3.5 animate-spin text-violet-600 dark:text-violet-400 shrink-0" />
                                        )}
                                      </div>
                                      {cellErr && (
                                        <span className="text-[9px] font-bold text-rose-600 dark:text-rose-400 max-w-[140px] truncate" title={cellErr}>
                                          {cellErr}
                                        </span>
                                      )}
                                    </div>
                                  ) : (
                                    <div className="inline-flex flex-col items-center gap-0.5">
                                      <button
                                        type="button"
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          focusInlineAvailabilityCell(r.dateStr, r);
                                        }}
                                        className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg border text-xs font-bold transition-colors cursor-text ${
                                          cellErr
                                            ? 'border-rose-400 bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300'
                                            : confirmedBadge
                                            ? 'border-emerald-400 dark:border-emerald-600 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-200'
                                            : r.hasInternalPmsData && r.remainingRooms <= 8
                                            ? 'border-rose-200 dark:border-rose-800/70 bg-rose-50/70 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 hover:border-rose-400'
                                            : r.hasInternalPmsData
                                            ? 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800/80 text-slate-800 dark:text-slate-100 hover:border-violet-500 hover:text-violet-700 dark:hover:text-violet-300'
                                            : 'border-dashed border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/50 text-slate-500 dark:text-slate-400 hover:border-violet-500 hover:text-violet-700 dark:hover:text-violet-300'
                                        }`}
                                        title="Cliquer pour modifier directement, saisir le nombre puis appuyer sur Entrée"
                                      >
                                        <span>{r.hasInternalPmsData ? `${r.remainingRooms} ch.` : 'Saisir'}</span>
                                        {confirmedBadge ? (
                                          <Check className="w-3 h-3 text-emerald-600 dark:text-emerald-400" />
                                        ) : (
                                          <Edit3 className="w-2.5 h-2.5 opacity-55" />
                                        )}
                                        {(r.inventoryHistoryCount ?? 0) > 0 && (
                                          <span className="text-[9px] font-bold px-1 rounded bg-violet-100 dark:bg-violet-900/50 text-violet-700 dark:text-violet-300">
                                            {r.inventoryHistoryCount ?? 0}
                                          </span>
                                        )}
                                      </button>
                                      {confirmedBadge && (
                                        <span className="text-[9px] font-bold text-emerald-700 dark:text-emerald-300 tabular-nums">
                                          ✓ {confirmedBadge.delta > 0 ? `+${confirmedBadge.delta}` : confirmedBadge.delta}
                                        </span>
                                      )}
                                    </div>
                                  )}
                                </td>
                              );
                            })()}

                            {/* 12. Taux d'Occupation */}
                            {visibleColumns.occ && (
                              <td className="py-3 px-2 text-center whitespace-nowrap tabular-nums">
                                <span className="font-semibold text-slate-800 dark:text-slate-200">
                                  {r.hasInternalPmsData ? `${r.occupancyPercent}%` : 'N/D'}
                                </span>
                              </td>
                            )}

                            {/* 13. ADR Net */}
                            {visibleColumns.adr && (
                              <td className="py-3 px-2 text-right whitespace-nowrap tabular-nums font-bold text-slate-800 dark:text-slate-200">
                                {r.hasInternalPmsData && r.dedgeReservations.adrNetEur > 0
                                  ? `${r.dedgeReservations.adrNetEur} €`
                                  : 'N/D'}
                              </td>
                            )}

                            {/* 14. RevPAR */}
                            {visibleColumns.revpar && (
                              <td className="py-3 px-2 text-right whitespace-nowrap tabular-nums font-bold text-emerald-700 dark:text-emerald-300">
                                {r.hasInternalPmsData && r.dedgeReservations.revparEur > 0
                                  ? `${r.dedgeReservations.revparEur} €`
                                  : 'N/D'}
                              </td>
                            )}

                            {/* 15. Lead Time Majoritaire */}
                            {visibleColumns.lead_time && (
                              <td className="py-3 px-2 text-center whitespace-nowrap text-[10px] text-slate-600 dark:text-slate-400 font-medium tabular-nums">
                                {r.hasInternalPmsData
                                  ? r.leadTimeDaysAvg !== null && r.leadTimeDaysAvg !== undefined
                                    ? `${r.leadTimeDaysAvg}j (${r.dedgeReservations.leadTimeMajorityBucket})`
                                    : r.dedgeReservations.leadTimeMajorityBucket
                                  : 'N/D'}
                              </td>
                            )}

                            {/* 16. Tarif Suggéré Moteur RM */}
                            {visibleColumns.suggested && (
                              <td className="py-3 px-3 text-right whitespace-nowrap bg-violet-50/50 dark:bg-violet-950/35">
                                {r.hasRealBarRate || r.lighthouse.hasExploitableCompset ? (
                                  <div className="flex flex-col items-end gap-0.5">
                                    <div className="flex items-center gap-1.5">
                                      {safetyAlert.hasAlert && (
                                        <span
                                          className={`p-0.5 rounded ${
                                            safetyAlert.type === 'ceiling'
                                              ? 'text-rose-600 dark:text-rose-400 bg-rose-100 dark:bg-rose-900/40'
                                              : safetyAlert.type === 'floor'
                                              ? 'text-amber-600 dark:text-amber-400 bg-amber-100 dark:bg-amber-900/40'
                                              : 'text-orange-600 dark:text-orange-400 bg-orange-100 dark:bg-orange-900/40'
                                          }`}
                                          title={safetyAlert.description}
                                        >
                                          <ShieldAlert className="w-3.5 h-3.5" />
                                        </span>
                                      )}
                                      <span className="font-black text-violet-700 dark:text-violet-300 text-sm tabular-nums">
                                        {r.suggestedBarEur} €
                                      </span>
                                    </div>
                                    {safetyAlert.hasAlert && (
                                      <span
                                        className={`text-[9px] font-black px-1.5 py-0.2 rounded border shadow-2xs ${safetyAlert.badgeStyle}`}
                                        title={safetyAlert.description}
                                      >
                                        {safetyAlert.shortBadge}
                                      </span>
                                    )}
                                    {r.suggestedMinStay > 1 && (
                                      <div className="text-[9px] font-bold text-violet-600 dark:text-violet-400">Min {r.suggestedMinStay}n</div>
                                    )}
                                  </div>
                                ) : (
                                  <span className="text-[11px] font-semibold text-slate-400">N/D</span>
                                )}
                              </td>
                            )}

                            {/* Alertes Bornes de Sécurité */}
                            {visibleColumns.safety_alert && (
                              <td className="py-3 px-2 text-center whitespace-nowrap">
                                {!r.hasRealBarRate ? (
                                  <span className="text-[11px] font-semibold text-slate-400">N/D</span>
                                ) : safetyAlert.hasAlert ? (
                                  <div className="inline-flex flex-col items-center gap-0.5">
                                    <span
                                      className={`inline-flex items-center gap-1 text-[10px] font-black px-2 py-0.5 rounded-md border shadow-2xs ${safetyAlert.badgeStyle}`}
                                      title={safetyAlert.description}
                                    >
                                      <ShieldAlert className="w-3 h-3 shrink-0" />
                                      <span>{safetyAlert.shortBadge}</span>
                                    </span>
                                    <span className="text-[8px] text-slate-500 dark:text-slate-400 font-semibold truncate max-w-[110px]" title={safetyAlert.description}>
                                      {safetyAlert.type === 'ceiling'
                                        ? `Plafond ${barCeiling}€`
                                        : safetyAlert.type === 'floor'
                                        ? `Plancher ${barFloor}€`
                                        : `Saut >${maxJumpEur}€`}
                                    </span>
                                  </div>
                                ) : (
                                  <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/40 px-2 py-0.5 rounded-md border border-emerald-200 dark:border-emerald-800/70">
                                    <Check className="w-2.5 h-2.5 text-emerald-600 dark:text-emerald-400" />
                                    <span>Conforme</span>
                                  </span>
                                )}
                              </td>
                            )}

                            {/* 17. Variation */}
                            {visibleColumns.delta && (
                              <td className="py-3 px-2 text-center whitespace-nowrap">
                                {!r.hasRealBarRate ? (
                                  <span className="text-[10px] text-slate-400 font-medium">N/D</span>
                                ) : r.deltaVsCurrentEur > 0 ? (
                                  <span className="inline-flex items-center text-[10px] font-bold px-1.5 py-0.2 rounded bg-violet-100 dark:bg-violet-900/40 text-violet-800 dark:text-violet-300 tabular-nums">
                                    +{r.deltaVsCurrentEur} € (+{r.deltaVsCurrentPercent}%)
                                  </span>
                                ) : r.deltaVsCurrentEur < 0 ? (
                                  <span className="inline-flex items-center text-[10px] font-bold px-1.5 py-0.2 rounded bg-amber-100 dark:bg-amber-900/40 text-amber-800 dark:text-amber-300 tabular-nums">
                                    {r.deltaVsCurrentEur} € ({r.deltaVsCurrentPercent}%)
                                  </span>
                                ) : (
                                  <span className="text-[10px] text-slate-400 font-medium">0 €</span>
                                )}
                              </td>
                            )}

                            {/* 18. Stratégie RM (1-3 mots courts + Tooltip complet au survol) */}
                            {visibleColumns.strategy && (
                              <td className="py-2.5 px-2 text-center whitespace-nowrap">
                                <div className="relative group/strat inline-block">
                                  <span
                                    className={`inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded-full border cursor-help transition-all group-hover/strat:shadow-2xs ${r.rmRecommendation.strategyBadgeColor}`}
                                  >
                                    <span className="w-1.5 h-1.5 rounded-full bg-current opacity-70 shrink-0" />
                                    <span>{strategyInfo.shortLabel}</span>
                                  </span>

                                  {/* Infobulle (Tooltip) au survol avec libellé complet et description */}
                                  <div className="absolute bottom-full left-1/2 -translate-x-1/2 mb-2 z-40 invisible opacity-0 group-hover/strat:visible group-hover/strat:opacity-100 transition-all duration-150 pointer-events-none whitespace-normal">
                                    <div className="bg-slate-900/95 backdrop-blur-xs text-white p-2.5 rounded-xl shadow-xl border border-slate-700/80 min-w-[200px] max-w-[260px] text-left space-y-1">
                                      <div className="text-[9px] uppercase font-black text-violet-300 tracking-wider">
                                        Stratégie RM
                                      </div>
                                      <div className="text-xs font-bold text-white">
                                        {strategyInfo.fullLabel}
                                      </div>
                                      <p className="text-[10px] text-slate-300 leading-snug font-normal">
                                        {strategyInfo.description}
                                      </p>
                                      <div className="absolute top-full left-1/2 -translate-x-1/2 border-4 border-transparent border-t-slate-900/95" />
                                    </div>
                                  </div>
                                </div>
                              </td>
                            )}

                            {/* 19. Explication RM (Libellé court + Tooltip survol + Popover au clic) */}
                            {visibleColumns.justification && (
                              <td className="py-2.5 px-2 text-center whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                                <div className="relative group/expl inline-block">
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setActiveExplanationPopover({
                                        dateStr: r.dateStr,
                                        dayOfWeek: r.dayOfWeek,
                                        eventTitle: r.eventTitle,
                                        strategyLabel: strategyInfo.fullLabel,
                                        strategyShortLabel: strategyInfo.shortLabel,
                                        strategyBadgeColor: r.rmRecommendation.strategyBadgeColor,
                                        strategyDescription: strategyInfo.description,
                                        justification: r.justification,
                                        suggestedBarEur: r.suggestedBarEur,
                                        currentBarEur: r.currentBarEur,
                                        deltaVsCurrentEur: r.deltaVsCurrentEur,
                                        deltaVsCurrentPercent: r.deltaVsCurrentPercent,
                                        confidenceScore: r.confidenceScore,
                                        epistemologicalExplanation: r.rmRecommendation.epistemologicalExplanation,
                                      });
                                    }}
                                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[10px] font-bold text-slate-700 dark:text-slate-300 hover:text-violet-700 dark:hover:text-violet-300 bg-slate-100 dark:bg-slate-800 hover:bg-violet-50 dark:hover:bg-violet-950/50 hover:border-violet-200 dark:hover:border-violet-700/70 border border-slate-200/80 dark:border-slate-800/80 transition-all cursor-pointer shadow-2xs group/btn"
                                    title="Cliquer pour afficher la justification complète"
                                  >
                                    <Info className="w-3.5 h-3.5 text-violet-600 dark:text-violet-400 group-hover/btn:text-violet-800 shrink-0" />
                                    <span className="whitespace-nowrap">Justification RM</span>
                                  </button>

                                  {/* Infobulle (Tooltip) au survol avec explication intégrale */}
                                  <div className="absolute bottom-full left-1/2 -translate-x-1/2 mb-2 z-40 invisible opacity-0 group-hover/expl:visible group-hover/expl:opacity-100 transition-all duration-150 pointer-events-none whitespace-normal">
                                    <div className="bg-slate-900/95 backdrop-blur-xs text-white p-3 rounded-xl shadow-xl border border-slate-700/80 min-w-[240px] max-w-[320px] text-left space-y-1.5">
                                      <div className="flex items-center gap-1.5 text-violet-300 text-[10px] font-black uppercase tracking-wider">
                                        <Info className="w-3.5 h-3.5 text-violet-400" />
                                        <span>Explication de la Recommandation</span>
                                      </div>
                                      <p className="text-xs text-slate-100 leading-relaxed font-normal">
                                        {r.justification}
                                      </p>
                                      <div className="text-[10px] text-slate-400 pt-1 border-t border-slate-800 flex items-center justify-between">
                                        <span>Clic : ouvrir la fiche complète</span>
                                        <span className="font-bold text-violet-300">
                                          {r.suggestedBarEur}€ ({r.deltaVsCurrentEur > 0 ? `+${r.deltaVsCurrentEur}€` : `${r.deltaVsCurrentEur}€`})
                                        </span>
                                      </div>
                                      <div className="absolute top-full left-1/2 -translate-x-1/2 border-4 border-transparent border-t-slate-900/95" />
                                    </div>
                                  </div>
                                </div>
                              </td>
                            )}

                            {/* 20. Confiance */}
                            {visibleColumns.confidence && (
                              <td className="py-3 px-2 text-center whitespace-nowrap">
                                <span
                                  className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${
                                    r.rmRecommendation.confidenceLevel === 'fiable'
                                      ? 'bg-emerald-100 dark:bg-emerald-900/40 text-emerald-800 dark:text-emerald-300'
                                      : 'bg-amber-100 dark:bg-amber-900/40 text-amber-800 dark:text-amber-300'
                                  }`}
                                  title={r.rmRecommendation.confidenceLabel}
                                >
                                  {r.confidenceScore}%
                                </span>
                              </td>
                            )}

                            {/* 21. Validation Humaine (Actions) */}
                            {visibleColumns.validation && (
                              <td className="py-3 px-3 text-right whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                                <div className="inline-flex items-center gap-1">
                                  {r.status === 'applied' ? (
                                    <span className="inline-flex items-center gap-1 text-[11px] font-bold text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/40 px-2 py-1 rounded-lg border border-emerald-200 dark:border-emerald-800/70">
                                      <Check className="w-3.5 h-3.5" />
                                      <span>Validé</span>
                                    </span>
                                  ) : r.status === 'modified' ? (
                                    <span className="inline-flex items-center gap-1 text-[11px] font-bold text-indigo-700 dark:text-indigo-300 bg-indigo-50 dark:bg-indigo-950/40 px-2 py-1 rounded-lg border border-indigo-200 dark:border-indigo-800/70">
                                      <Sliders className="w-3.5 h-3.5" />
                                      <span>Modifié</span>
                                    </span>
                                  ) : r.status === 'rejected' ? (
                                    <span className="inline-flex items-center gap-1 text-[11px] font-bold text-rose-700 dark:text-rose-300 bg-rose-50 dark:bg-rose-950/40 px-2 py-1 rounded-lg border border-rose-200 dark:border-rose-800/70">
                                      <X className="w-3.5 h-3.5" />
                                      <span>Refusé</span>
                                    </span>
                                  ) : (
                                    <>
                                      <button
                                        onClick={() => void handleAcceptSingle(r)}
                                        disabled={validatingDateKey === r.dateStr || bulkValidating}
                                        title="Accepter et persister la recommandation"
                                        className="px-2 py-1 bg-violet-600 hover:bg-violet-700 disabled:opacity-60 text-white rounded-lg text-xs font-bold transition-all shadow-2xs cursor-pointer flex items-center gap-1"
                                      >
                                        {validatingDateKey === r.dateStr ? (
                                          <Loader2 className="w-3 h-3 animate-spin" />
                                        ) : (
                                          <Check className="w-3 h-3" />
                                        )}
                                        <span>{validatingDateKey === r.dateStr ? 'Enreg...' : 'Valider'}</span>
                                      </button>
                                      <button
                                        onClick={() => handleOpenModifyModal(r)}
                                        disabled={validatingDateKey === r.dateStr || bulkValidating}
                                        title="Modifier le tarif avec motif RM"
                                        className="p-1 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-600 dark:text-slate-400 rounded-lg transition-colors cursor-pointer disabled:opacity-50"
                                      >
                                        <Sliders className="w-3.5 h-3.5" />
                                      </button>
                                      <button
                                        onClick={() => handleOpenRejectModal(r)}
                                        disabled={validatingDateKey === r.dateStr || bulkValidating}
                                        title="Refuser la recommandation"
                                        className="p-1 hover:bg-rose-100 dark:hover:bg-rose-900/50 text-rose-600 dark:text-rose-400 rounded-lg transition-colors cursor-pointer disabled:opacity-50"
                                      >
                                        <X className="w-3.5 h-3.5" />
                                      </button>
                                    </>
                                  )}

                                  <button
                                    onClick={() => setExpandedRowId(isExpanded ? null : r.id)}
                                    className="p-1 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-500 dark:text-slate-400 rounded-lg cursor-pointer ml-1"
                                    title="Ouvrir le détail complet"
                                  >
                                    {isExpanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                                  </button>
                                </div>
                              </td>
                            )}
                          </tr>

                          {/* Tiroir d'Analyse Épistémologique en 5 Niveaux & Benchmark Compset (Section 8) */}
                          {isExpanded && (
                            <tr className="bg-slate-50/95 dark:bg-slate-950/70 border-b border-slate-200 dark:border-slate-800">
                              <td colSpan={activeColumnsCount} className="p-5 space-y-5">
                                {/* Entête du Tiroir */}
                                <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 border-b border-slate-200 dark:border-slate-800 pb-3">
                                  <div className="flex flex-wrap items-center gap-2.5">
                                    <span className="font-black text-sm text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
                                      <Sparkles className="w-4 h-4 text-violet-600 dark:text-violet-400" />
                                      <span>Justification Épistémologique & Décision RM pour le {r.dateStr}</span>
                                    </span>
                                    <span className="text-xs font-bold px-2.5 py-0.5 rounded-full bg-violet-100 dark:bg-violet-900/40 text-violet-800 dark:text-violet-300">
                                      Position Compset : {ranking.rankingFraction}
                                    </span>
                                    {r.lighthouse.comparabilityWarning && (
                                      <span className="text-[11px] font-bold px-2 py-0.5 rounded bg-amber-100 dark:bg-amber-900/40 text-amber-800 dark:text-amber-300 flex items-center gap-1">
                                        <AlertTriangle className="w-3 h-3" />
                                        <span>Avertissement de Comparabilité</span>
                                      </span>
                                    )}
                                  </div>

                                  <div className="text-xs text-slate-500 dark:text-slate-400 font-mono">
                                    Sources : D-EDGE CRS + Lighthouse API ({todayStr})
                                  </div>
                                </div>

                                {/* Les 5 Niveaux Épistémologiques */}
                                <div className="grid grid-cols-1 md:grid-cols-5 gap-3">
                                  {/* 1. FAITS OBSERVÉS */}
                                  <div className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 p-3 space-y-1.5">
                                    <div className="text-[10px] font-black uppercase text-slate-400 tracking-wider">
                                      1. Faits Observés
                                    </div>
                                    <ul className="text-xs text-slate-700 dark:text-slate-300 space-y-1 list-disc list-inside">
                                      {r.rmRecommendation.epistemologicalExplanation.faitsObserves.map((f, i) => (
                                        <li key={i} className="leading-tight">{f}</li>
                                      ))}
                                    </ul>
                                  </div>

                                  {/* 2. ANALYSE DU MARCHÉ */}
                                  <div className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 p-3 space-y-1.5">
                                    <div className="text-[10px] font-black uppercase text-slate-400 tracking-wider">
                                      2. Analyse de Marché
                                    </div>
                                    <ul className="text-xs text-slate-700 dark:text-slate-300 space-y-1 list-disc list-inside">
                                      {r.rmRecommendation.epistemologicalExplanation.analyseMarche.map((a, i) => (
                                        <li key={i} className="leading-tight">{a}</li>
                                      ))}
                                    </ul>
                                  </div>

                                  {/* 3. PRÉVISION */}
                                  <div className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 p-3 space-y-1.5">
                                    <div className="text-[10px] font-black uppercase text-slate-400 tracking-wider">
                                      3. Prévision Demande
                                    </div>
                                    <ul className="text-xs text-slate-700 dark:text-slate-300 space-y-1 list-disc list-inside">
                                      {r.rmRecommendation.epistemologicalExplanation.previsionDemande.map((p, i) => (
                                        <li key={i} className="leading-tight">{p}</li>
                                      ))}
                                    </ul>
                                  </div>

                                  {/* 4. RECOMMANDATION RM */}
                                  <div className="bg-violet-50/70 dark:bg-violet-950/40 rounded-xl border border-violet-200 dark:border-violet-800/70 p-3 space-y-1.5">
                                    <div className="text-[10px] font-black uppercase text-violet-700 dark:text-violet-300 tracking-wider">
                                      4. Recommandation RM
                                    </div>
                                    <p className="text-xs font-bold text-violet-950 dark:text-violet-100 leading-tight">
                                      {r.rmRecommendation.epistemologicalExplanation.recommandationAction}
                                    </p>
                                    <div className="text-[10px] text-violet-700 dark:text-violet-300 font-semibold pt-1 border-t border-violet-200/60">
                                      Stratégie : {r.rmRecommendation.strategyLabel}
                                    </div>
                                  </div>

                                  {/* 5. HYPOTHÈSES & LIMITES */}
                                  <div className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 p-3 space-y-1.5">
                                    <div className="text-[10px] font-black uppercase text-slate-400 tracking-wider">
                                      5. Limites & Risques
                                    </div>
                                    <ul className="text-xs text-slate-700 dark:text-slate-300 space-y-1 list-disc list-inside">
                                      {r.rmRecommendation.epistemologicalExplanation.risquesIdentifies.map((risk, i) => (
                                        <li key={i} className="text-rose-700 dark:text-rose-300 font-medium leading-tight">{risk}</li>
                                      ))}
                                      <li className="text-slate-500 dark:text-slate-400 text-[11px]">{r.rmRecommendation.confidenceLabel}</li>
                                    </ul>
                                  </div>
                                </div>

                                {/* Comparatif Complet du Panel Concurrentiel (jusqu'à 10 concurrents actifs + Mon Hôtel) */}
                                <div className="space-y-2">
                                  <div className="text-xs font-bold text-slate-900 dark:text-slate-100 flex items-center justify-between flex-wrap gap-2">
                                    <span>Classement et Relevé Tarifaire ({ranking.totalCompset} hôtels suivis)</span>
                                    <span className="text-[11px] text-slate-500 dark:text-slate-400 font-normal tabular-nums">
                                      Exploitables : {r.lighthouse.exploitableSummary} • {ranking.soldOutCount} épuisé(s) / indisponible(s) (exclus des médianes)
                                    </span>
                                  </div>

                                  <div className="overflow-x-auto bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800">
                                    <table className="w-full text-left text-xs">
                                      <thead className="bg-slate-50 dark:bg-slate-800/60 text-[10px] font-bold uppercase text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800">
                                        <tr>
                                          <th className="py-2 px-3 text-center">Rang</th>
                                          <th className="py-2 px-3">Établissement</th>
                                          <th className="py-2 px-3">Chambre & Conditions</th>
                                          <th className="py-2 px-3 text-right">Tarif BAR (€)</th>
                                          <th className="py-2 px-3 text-center">Évol. 1j / 3j / 7j</th>
                                          <th className="py-2 px-3 text-right">Écart vs Mon Hôtel</th>
                                          <th className="py-2 px-3 text-center">Statut</th>
                                        </tr>
                                      </thead>
                                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                                        {ranking.fullRankingTable.map((item, idx) => {
                                          const isNonExploitable = item.isSoldOut || item.rateEur === null;
                                          return (
                                            <tr
                                              key={idx}
                                              className={
                                                item.isCurrentHotel
                                                  ? 'bg-violet-50/70 dark:bg-violet-950/40 font-semibold text-violet-950 dark:text-violet-100'
                                                  : isNonExploitable
                                                  ? 'bg-slate-50 dark:bg-slate-800/60 text-slate-400'
                                                  : 'hover:bg-slate-50/60 dark:hover:bg-slate-800/60'
                                              }
                                            >
                                              <td className="py-2 px-3 text-center">
                                                {item.rank !== null ? (
                                                  <span
                                                    className={`inline-block font-extrabold text-xs px-2 py-0.5 rounded-md tabular-nums ${
                                                      item.isCurrentHotel
                                                        ? 'bg-violet-600 text-white'
                                                        : item.rank === 1
                                                        ? 'bg-emerald-100 dark:bg-emerald-900/40 text-emerald-800 dark:text-emerald-300'
                                                        : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300'
                                                    }`}
                                                  >
                                                    {item.rank}/{ranking.totalAvailable}
                                                  </span>
                                                ) : (
                                                  <span className="text-[10px] font-bold text-slate-400 uppercase">Exclu</span>
                                                )}
                                              </td>
                                              <td className="py-2 px-3">
                                                <div className="flex items-center gap-1.5">
                                                  <span className="font-bold">{item.hotelName}</span>
                                                  {item.isCurrentHotel && (
                                                    <span className="text-[9px] font-black uppercase bg-violet-600 text-white px-1.5 py-0.5 rounded-full">
                                                      Mon Hôtel
                                                    </span>
                                                  )}
                                                </div>
                                              </td>
                                              <td className="py-2 px-3 text-slate-500 dark:text-slate-400">
                                                <span>{item.stars}★ • {item.roomType}</span>
                                                {item.restrictionLabel && (
                                                  <span className="ml-1.5 text-[10px] text-amber-700 dark:text-amber-300 font-semibold">
                                                    ({item.restrictionLabel})
                                                  </span>
                                                )}
                                              </td>
                                              <td className="py-2 px-3 text-right font-black tabular-nums">
                                                {item.availabilityStatus === 'epuise' ? (
                                                  <span className="text-slate-400">Épuisé</span>
                                                ) : item.availabilityStatus === 'non_disponible' || item.rateEur === null ? (
                                                  <span className="text-slate-400">N/D</span>
                                                ) : (
                                                  <span>{item.rateEur} €</span>
                                                )}
                                              </td>
                                              <td className="py-2 px-3 text-center tabular-nums text-[10px]">
                                                {item.isCurrentHotel ? (
                                                  <span className="text-slate-400">—</span>
                                                ) : (
                                                  <div className="inline-flex items-center gap-1 flex-wrap justify-center">
                                                    {(
                                                      [
                                                        { lbl: '1j', horizon: '1d' as const, val: item.evolution1dEur },
                                                        { lbl: '3j', horizon: '3d' as const, val: item.evolution3dEur },
                                                        { lbl: '7j', horizon: '7d' as const, val: item.evolution7dEur },
                                                      ]
                                                    ).map((ev) => {
                                                      const m = item.evolutions?.[ev.horizon];
                                                      const effectiveDelta = m && m.comparisonSource !== 'aucun' ? m.deltaEur : ev.val;
                                                      const pctTxt = m?.deltaPct !== null && m?.deltaPct !== undefined ? ` (${m.deltaPct > 0 ? '+' : ''}${m.deltaPct}%)` : '';
                                                      const tooltip = m
                                                        ? `${m.label} : ${m.previousRateEur ?? (m.previousStatusLabel || 'N/D')} → ${m.currentRateEur ?? item.rateEur ?? 'N/D'}€${pctTxt}`
                                                        : ev.lbl;
                                                      return (
                                                        <span
                                                          key={ev.lbl}
                                                          title={tooltip}
                                                          className={`px-1.5 py-0.5 rounded ${
                                                            m?.direction === 'indisponible'
                                                              ? 'bg-rose-50/70 dark:bg-rose-950/30 text-rose-600 dark:text-rose-300'
                                                              : effectiveDelta == null
                                                              ? 'text-slate-300'
                                                              : effectiveDelta > 0
                                                              ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 font-bold'
                                                              : effectiveDelta < 0
                                                              ? 'bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 font-bold'
                                                              : 'bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400'
                                                          }`}
                                                        >
                                                          {m?.direction === 'indisponible'
                                                            ? `${ev.lbl}:Indisp.`
                                                            : effectiveDelta == null
                                                            ? `${ev.lbl}:—`
                                                            : `${ev.lbl}:${effectiveDelta > 0 ? `+${effectiveDelta}` : effectiveDelta}€`}
                                                        </span>
                                                      );
                                                    })}
                                                  </div>
                                                )}
                                              </td>
                                              <td className="py-2 px-3 text-right tabular-nums">
                                                {item.isCurrentHotel ? (
                                                  <span className="text-violet-700 dark:text-violet-300 font-bold">— Référence</span>
                                                ) : isNonExploitable || item.gapVsHotelEur === null ? (
                                                  <span className="text-slate-400">N/A</span>
                                                ) : item.gapVsHotelEur > 0 ? (
                                                  <span className="text-emerald-700 dark:text-emerald-300 font-semibold">
                                                    +{item.gapVsHotelEur} € (+{Math.round((item.gapVsHotelEur / r.currentBarEur) * 100)}%)
                                                  </span>
                                                ) : item.gapVsHotelEur < 0 ? (
                                                  <span className="text-rose-700 dark:text-rose-300 font-semibold">
                                                    {item.gapVsHotelEur} € ({Math.round((item.gapVsHotelEur / r.currentBarEur) * 100)}%)
                                                  </span>
                                                ) : (
                                                  <span className="text-slate-500 dark:text-slate-400">Identique</span>
                                                )}
                                              </td>
                                              <td className="py-2 px-3 text-center">
                                                {item.availabilityStatus === 'epuise' ? (
                                                  <span className="text-[10px] font-black uppercase text-rose-700 dark:text-rose-300 bg-rose-100 dark:bg-rose-900/40 px-2 py-0.5 rounded-full border border-rose-200 dark:border-rose-800/70">
                                                    Épuisé
                                                  </span>
                                                ) : item.availabilityStatus === 'non_disponible' ? (
                                                  <span className="text-[10px] font-bold uppercase text-slate-600 dark:text-slate-400 bg-slate-100 dark:bg-slate-800 px-2 py-0.5 rounded-full border border-slate-200 dark:border-slate-800">
                                                    Indisponible
                                                  </span>
                                                ) : item.availabilityStatus === 'restriction' ? (
                                                  <span className="text-[10px] font-bold text-amber-800 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/40 px-2 py-0.5 rounded-full border border-amber-200 dark:border-amber-800/70">
                                                    Restriction
                                                  </span>
                                                ) : (
                                                  <span className="text-[10px] font-bold text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/40 px-2 py-0.5 rounded-full border border-emerald-200 dark:border-emerald-800/70">
                                                    Disponible
                                                  </span>
                                                )}
                                              </td>
                                            </tr>
                                          );
                                        })}
                                      </tbody>
                                    </table>
                                  </div>

                                  {/* Historique horodaté des disponibilités & Pickup pour cette date */}
                                  {(() => {
                                    const dateInvHistory: DailyInventoryHistoryEntry[] = getDailyInventoryHistoryForDate(
                                      hotel.id,
                                      r.dateStr
                                    );
                                    if (dateInvHistory.length === 0) return null;
                                    return (
                                      <div className="pt-2 space-y-1.5">
                                        <div className="text-xs font-bold text-slate-900 dark:text-slate-100 flex items-center justify-between flex-wrap gap-2">
                                          <span className="inline-flex items-center gap-1.5">
                                            <History className="w-3.5 h-3.5 text-violet-600 dark:text-violet-400" />
                                            <span>Historique des disponibilités & Pickup ({dateInvHistory.length})</span>
                                          </span>
                                          <span className="text-[11px] font-normal text-slate-500 dark:text-slate-400 tabular-nums">
                                            Horizons : J-1 {r.dedgePickup.pickup1d > 0 ? `+${r.dedgePickup.pickup1d}` : r.dedgePickup.pickup1d} · J-3 {(r.pickup3d ?? r.dedgePickup.pickup3d) > 0 ? `+${r.pickup3d ?? r.dedgePickup.pickup3d}` : (r.pickup3d ?? r.dedgePickup.pickup3d)} · J-7 {r.dedgePickup.pickup7d > 0 ? `+${r.dedgePickup.pickup7d}` : r.dedgePickup.pickup7d}
                                          </span>
                                        </div>
                                        <div className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 overflow-x-auto">
                                          <table className="w-full text-left text-[11px] border-collapse">
                                            <thead className="bg-slate-50 dark:bg-slate-800/60 text-[10px] uppercase font-bold text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800">
                                              <tr>
                                                <th className="py-1.5 px-3">Horodatage</th>
                                                <th className="py-1.5 px-2">Source</th>
                                                <th className="py-1.5 px-2 text-center">Ancien → Nouveau</th>
                                                <th className="py-1.5 px-2 text-center">Pickup net</th>
                                                <th className="py-1.5 px-2 text-center">Lead Time</th>
                                                <th className="py-1.5 px-2 text-right">Occ %</th>
                                                <th className="py-1.5 px-3">Utilisateur</th>
                                              </tr>
                                            </thead>
                                            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                                              {dateInvHistory.slice(0, 12).map((h) => (
                                                <tr key={h.id}>
                                                  <td className="py-1.5 px-3 tabular-nums text-slate-600 dark:text-slate-300 whitespace-nowrap">
                                                    {new Date(h.createdAt).toLocaleString('fr-FR', {
                                                      day: '2-digit',
                                                      month: '2-digit',
                                                      hour: '2-digit',
                                                      minute: '2-digit',
                                                    })}
                                                  </td>
                                                  <td className="py-1.5 px-2 whitespace-nowrap">
                                                    <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-violet-100 dark:bg-violet-900/40 text-violet-800 dark:text-violet-300">
                                                      {h.source === 'manual' ? 'Manuel' : h.source === 'dedge_sync' ? 'D-EDGE' : 'Import'}
                                                    </span>
                                                  </td>
                                                  <td className="py-1.5 px-2 text-center font-bold tabular-nums text-slate-900 dark:text-slate-100 whitespace-nowrap">
                                                    {h.previousAvailable} → {h.newAvailable} ch.
                                                  </td>
                                                  <td
                                                    className={`py-1.5 px-2 text-center font-black tabular-nums whitespace-nowrap ${
                                                      h.pickupDelta > 0
                                                        ? 'text-emerald-600 dark:text-emerald-400'
                                                        : h.pickupDelta < 0
                                                        ? 'text-rose-600 dark:text-rose-400'
                                                        : 'text-slate-500'
                                                    }`}
                                                  >
                                                    {h.pickupDelta > 0 ? `+${h.pickupDelta}` : h.pickupDelta}
                                                  </td>
                                                  <td className="py-1.5 px-2 text-center tabular-nums text-slate-600 dark:text-slate-300 whitespace-nowrap">
                                                    J-{h.leadTimeDays}
                                                  </td>
                                                  <td className="py-1.5 px-2 text-right tabular-nums font-semibold text-slate-800 dark:text-slate-200 whitespace-nowrap">
                                                    {h.occupancyAfter}%
                                                  </td>
                                                  <td className="py-1.5 px-3 font-mono text-[10px] text-slate-500 dark:text-slate-400">
                                                    {h.actorEmail}
                                                  </td>
                                                </tr>
                                              ))}
                                            </tbody>
                                          </table>
                                        </div>
                                      </div>
                                    );
                                  })()}
                                </div>
                              </td>
                            </tr>
                          )}
                        </React.Fragment>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              </>
              )}
            </div>
          )}
        </>
      ) : (
        /* VUE 2 : APPRENTISSAGE CONTRÔLÉ & TRAÇABILITÉ DES DÉCISIONS RM (Section 9) */
        <div className="space-y-6">
          {/* Cartes d'indicateurs d'apprentissage */}
          <div className="grid grid-cols-1 sm:grid-cols-4 gap-4">
            <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 space-y-1">
              <div className="text-xs font-semibold text-slate-500 dark:text-slate-400">Décisions Humaines Tracées</div>
              <div className="text-2xl font-black text-slate-900 dark:text-slate-100 tabular-nums">{learningStats.totalDecisions}</div>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">Validation systématique requise</p>
            </div>

            <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 space-y-1">
              <div className="text-xs font-semibold text-emerald-700 dark:text-emerald-300">Taux de Concordance RM / IA</div>
              <div className="text-2xl font-black text-emerald-700 dark:text-emerald-300 tabular-nums">
                {learningStats.agreementRate !== null ? `${learningStats.agreementRate}%` : 'N/D'}
              </div>
              <p className="text-[11px] text-emerald-700/80 dark:text-emerald-300/80">Recommandations acceptées sans retouche</p>
            </div>

            <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 space-y-1">
              <div className="text-xs font-semibold text-indigo-700 dark:text-indigo-300">Écart Moyen lors des Modifications</div>
              <div className="text-2xl font-black text-indigo-700 dark:text-indigo-300 tabular-nums">
                {learningStats.avgDelta !== null
                  ? `${learningStats.avgDelta > 0 ? `+${learningStats.avgDelta}` : learningStats.avgDelta} €`
                  : 'N/D'}
              </div>
              <p className="text-[11px] text-indigo-700/80 dark:text-indigo-300/80">Écart moyen appliqué par le RM</p>
            </div>

            <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 space-y-1">
              <div className="text-xs font-semibold text-amber-700 dark:text-amber-300">Règles Actives Calibrées</div>
              <div className="text-2xl font-black text-amber-700 dark:text-amber-300 tabular-nums">
                {calibrationRules.filter((r) => r.isActive).length} / {calibrationRules.length}
              </div>
              <p className="text-[11px] text-amber-700/80 dark:text-amber-300/80">Règles réversibles avec switch direct</p>
            </div>
          </div>

          {/* Règles d'apprentissage calibrées (Section 9) */}
          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-5 shadow-2xs space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                  <BookOpen className="w-4 h-4 text-violet-600 dark:text-violet-400" />
                  <span>Règles d’Apprentissage Contrôlé & Ajustements Calibrés</span>
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Dérivées statistiquement des arbitrages du Revenue Manager. Chaque règle est transparente, mesurable et débrayable en un clic.
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              {calibrationRules.map((rule) => (
                <div
                  key={rule.id}
                  className={`p-4 rounded-xl border transition-all ${
                    rule.isActive
                      ? 'bg-violet-50/50 dark:bg-violet-950/35 border-violet-200 dark:border-violet-800/70'
                      : 'bg-slate-50 dark:bg-slate-800/60 border-slate-200 dark:border-slate-800 opacity-60'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 mb-2">
                    <span className="font-bold text-xs text-slate-900 dark:text-slate-100">{rule.title}</span>
                    <button
                      onClick={() => handleToggleRule(rule.id)}
                      className="cursor-pointer text-violet-600 dark:text-violet-400 hover:text-violet-800 dark:hover:text-violet-200 transition-colors"
                      title={rule.isActive ? 'Désactiver cette règle' : 'Activer cette règle'}
                    >
                      {rule.isActive ? (
                        <ToggleRight className="w-6 h-6 text-violet-600 dark:text-violet-400" />
                      ) : (
                        <ToggleLeft className="w-6 h-6 text-slate-400" />
                      )}
                    </button>
                  </div>
                  <p className="text-xs text-slate-600 dark:text-slate-400 mb-3">{rule.description}</p>
                  <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400 pt-2 border-t border-slate-200/60 dark:border-slate-800/70">
                    <span>{rule.sampleDecisionsCount} décisions analysées</span>
                    <span className="font-bold text-emerald-700 dark:text-emerald-300">{rule.agreementRatePct}% concordance</span>
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Journal chronologique d'audit des décisions RM (Section 9) */}
          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-2xs overflow-hidden">
            <div className="p-4 border-b border-slate-100 dark:border-slate-800/80 flex items-center justify-between">
              <div>
                <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                  <History className="w-4 h-4 text-violet-600 dark:text-violet-400" />
                  <span>Journal d’Audit et Traçabilité Complète des Arbitrages RM</span>
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Historique immuable : horodatage, utilisateur, tarif initial, tarif préconisé, tarif retenu et motif de décision.
                </p>
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs text-slate-600 dark:text-slate-400">
                <thead className="bg-slate-50 dark:bg-slate-800/60 text-[10px] font-bold uppercase text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800">
                  <tr>
                    <th className="py-2.5 px-3">Date Séjour</th>
                    <th className="py-2.5 px-3">Action RM</th>
                    <th className="py-2.5 px-3 text-right">Initial</th>
                    <th className="py-2.5 px-3 text-right">Suggéré</th>
                    <th className="py-2.5 px-3 text-right font-bold text-violet-700 dark:text-violet-300">Retenu</th>
                    <th className="py-2.5 px-4">Motif & Explication Enregistrée</th>
                    <th className="py-2.5 px-3">Utilisateur</th>
                    <th className="py-2.5 px-3 text-right">Horodatage</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                  {auditLogs.map((log) => (
                    <tr key={log.id} className="hover:bg-slate-50/60 dark:hover:bg-slate-800/60">
                      <td className="py-2.5 px-3 font-bold text-slate-900 dark:text-slate-100">{log.dateStr}</td>
                      <td className="py-2.5 px-3">
                        <span
                          className={`inline-block text-[10px] font-bold px-2 py-0.5 rounded-full ${
                            log.action === 'accept'
                              ? 'bg-emerald-100 dark:bg-emerald-900/40 text-emerald-800 dark:text-emerald-300'
                              : log.action === 'modify'
                              ? 'bg-indigo-100 dark:bg-indigo-900/40 text-indigo-800 dark:text-indigo-300'
                              : 'bg-rose-100 dark:bg-rose-900/40 text-rose-800 dark:text-rose-300'
                          }`}
                        >
                          {log.action === 'accept' ? 'Accepté' : log.action === 'modify' ? 'Modifié' : 'Refusé'}
                        </span>
                      </td>
                      <td className="py-2.5 px-3 text-right tabular-nums">{log.originalRateEur} €</td>
                      <td className="py-2.5 px-3 text-right tabular-nums">{log.suggestedRateEur} €</td>
                      <td className="py-2.5 px-3 text-right tabular-nums font-black text-violet-700 dark:text-violet-300">
                        {log.finalRateEur} €
                      </td>
                      <td className="py-2.5 px-4 max-w-sm truncate text-slate-700 dark:text-slate-300" title={log.reasonText}>
                        {log.reasonText}
                      </td>
                      <td className="py-2.5 px-3 text-[11px] text-slate-500 dark:text-slate-400 font-mono">{log.userEmail}</td>
                      <td className="py-2.5 px-3 text-right text-[11px] text-slate-400">
                        {new Date(log.timestamp).toLocaleString('fr-FR')}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* MODAL 1 : Modification Manuelle Tarif & Saisie du Motif RM (Section 9) */}
      {modifyingRecord && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs animate-in fade-in duration-200">
          <div className="bg-white dark:bg-slate-900 rounded-2xl max-w-lg w-full p-6 shadow-2xl border border-slate-200 dark:border-slate-800 space-y-4">
            <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800/80 pb-3">
              <div className="flex items-center gap-2">
                <span className="p-2 rounded-xl bg-violet-100 dark:bg-violet-900/40 text-violet-700 dark:text-violet-300">
                  <Sliders className="w-5 h-5" />
                </span>
                <div>
                  <h3 className="font-bold text-slate-900 dark:text-slate-100">Arbitrage Manuel Revenue Management</h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400">Date de séjour : {modifyingRecord.dateStr}</p>
                </div>
              </div>
              <button
                onClick={() => setModifyingRecord(null)}
                className="p-1 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-400 hover:text-slate-600 rounded-lg cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Rappel des données de base */}
            <div className="grid grid-cols-3 gap-2 p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 text-xs border border-slate-200/60 dark:border-slate-800/70">
              <div>
                <span className="text-slate-400 block text-[10px]">BAR Actuel :</span>
                <span className="font-bold text-slate-900 dark:text-slate-100">{modifyingRecord.currentBarEur} €</span>
              </div>
              <div>
                <span className="text-slate-400 block text-[10px]">Médiane Compset :</span>
                <span className="font-bold text-amber-600 dark:text-amber-400">{modifyingRecord.lighthouse.compsetMedianEur} €</span>
              </div>
              <div>
                <span className="text-slate-400 block text-[10px]">Suggéré Moteur RM :</span>
                <span className="font-bold text-violet-700 dark:text-violet-300">{modifyingRecord.suggestedBarEur} €</span>
              </div>
            </div>

            {/* Saisie Tarif & Min Stay */}
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <label className="text-xs font-bold text-slate-700 dark:text-slate-300">Nouveau Tarif BAR (€) :</label>
                <input
                  type="number"
                  min={barFloor}
                  max={barCeiling}
                  step={5}
                  value={customRate}
                  onChange={(e) => setCustomRate(Number(e.target.value))}
                  className="w-full px-3 py-2 rounded-xl bg-white dark:bg-slate-800/70 border border-slate-300 dark:border-slate-700 font-black text-slate-900 dark:text-slate-100 text-lg focus:outline-hidden focus:border-violet-600 tabular-nums"
                />
                <span className="text-[10px] text-slate-400 tabular-nums">
                  Plancher {barFloor}€ • Plafond {barCeiling}€
                </span>
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-bold text-slate-700 dark:text-slate-300">Durée Min. (Min Stay) :</label>
                <select
                  value={customMinStay}
                  onChange={(e) => setCustomMinStay(Number(e.target.value))}
                  className="w-full px-3 py-2.5 rounded-xl bg-white dark:bg-slate-800/70 border border-slate-300 dark:border-slate-700 font-bold text-slate-900 dark:text-slate-100 text-sm focus:outline-hidden focus:border-violet-600 cursor-pointer"
                >
                  <option value={1}>1 Nuit (Pas de restriction)</option>
                  <option value={2}>2 Nuits minimum</option>
                  <option value={3}>3 Nuits minimum</option>
                  <option value={4}>4 Nuits minimum</option>
                </select>
              </div>
            </div>

            {/* Choix Obligatoire du Motif de Décision (Section 9) */}
            <div className="space-y-1.5">
              <label className="text-xs font-bold text-slate-700 dark:text-slate-300 flex items-center justify-between">
                <span>Motif de modification de la recommandation (Obligatoire) :</span>
              </label>
              <select
                value={selectedReasonCode}
                onChange={(e) => setSelectedReasonCode(e.target.value as RMModificationReasonCode)}
                className="w-full px-3 py-2 rounded-xl bg-white dark:bg-slate-800/70 border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-800 dark:text-slate-200 focus:outline-hidden focus:border-violet-600 cursor-pointer"
              >
                {RM_MODIFICATION_REASONS.map((r) => (
                  <option key={r.code} value={r.code}>
                    {r.label}
                  </option>
                ))}
              </select>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 italic">
                {RM_MODIFICATION_REASONS.find((r) => r.code === selectedReasonCode)?.description}
              </p>
            </div>

            {/* Note complémentaire */}
            <div className="space-y-1.5">
              <label className="text-xs font-bold text-slate-700 dark:text-slate-300">Note métier complémentaire :</label>
              <textarea
                rows={2}
                placeholder="Précisions pour la traçabilité et l'apprentissage..."
                value={customNote}
                onChange={(e) => setCustomNote(e.target.value)}
                className="w-full px-3 py-2 rounded-xl bg-white dark:bg-slate-800/70 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-100 text-xs focus:outline-hidden focus:border-violet-600"
              />
            </div>

            {/* Boutons d'action */}
            <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-100 dark:border-slate-800/80">
              <button
                onClick={() => setModifyingRecord(null)}
                className="px-4 py-2 rounded-xl text-xs font-bold text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
              >
                Annuler
              </button>
              <button
                onClick={() => void handleConfirmModify()}
                disabled={Boolean(validatingDateKey)}
                className="px-5 py-2 rounded-xl text-xs font-bold bg-violet-600 hover:bg-violet-700 disabled:opacity-60 text-white shadow-2xs transition-all cursor-pointer flex items-center gap-1.5"
              >
                {validatingDateKey ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
                <span>{validatingDateKey ? 'Enregistrement...' : 'Enregistrer & Transmettre au CRS'}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL 2 : Refus de la Recommandation (Section 9) */}
      {rejectingRecord && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs animate-in fade-in duration-200">
          <div className="bg-white dark:bg-slate-900 rounded-2xl max-w-md w-full p-6 shadow-2xl border border-slate-200 dark:border-slate-800 space-y-4">
            <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800/80 pb-3">
              <div className="flex items-center gap-2">
                <span className="p-2 rounded-xl bg-rose-100 dark:bg-rose-900/40 text-rose-700 dark:text-rose-300">
                  <X className="w-5 h-5" />
                </span>
                <div>
                  <h3 className="font-bold text-slate-900 dark:text-slate-100">Refus de la Recommandation</h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400">Date : {rejectingRecord.dateStr}</p>
                </div>
              </div>
              <button
                onClick={() => setRejectingRecord(null)}
                className="p-1 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-400 hover:text-slate-600 rounded-lg cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <p className="text-xs text-slate-600 dark:text-slate-400">
              Le tarif actuel de <strong>{rejectingRecord.currentBarEur} €</strong> sera maintenu. La recommandation suggérée de <strong>{rejectingRecord.suggestedBarEur} €</strong> sera marquée comme refusée dans l'audit.
            </p>

            <div className="space-y-1.5">
              <label className="text-xs font-bold text-slate-700 dark:text-slate-300">Motif du refus :</label>
              <input
                type="text"
                value={rejectNote}
                onChange={(e) => setRejectNote(e.target.value)}
                placeholder="Ex : Maintien de l'image prix, concurrence agressive..."
                className="w-full px-3 py-2 rounded-xl bg-white dark:bg-slate-800/70 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-100 text-xs focus:outline-hidden focus:border-rose-600"
              />
            </div>

            <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-100 dark:border-slate-800/80">
              <button
                onClick={() => setRejectingRecord(null)}
                className="px-4 py-2 rounded-xl text-xs font-bold text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                Annuler
              </button>
              <button
                onClick={() => void handleConfirmReject()}
                disabled={Boolean(validatingDateKey)}
                className="px-5 py-2 rounded-xl text-xs font-bold bg-rose-600 hover:bg-rose-700 disabled:opacity-60 text-white shadow-2xs cursor-pointer flex items-center gap-1.5"
              >
                {validatingDateKey ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <X className="w-3.5 h-3.5" />}
                <span>{validatingDateKey ? 'Enregistrement...' : 'Confirmer le Refus'}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL 3 : Roue de Configuration des Colonnes RM (Sélection Personnalisée) */}
      {showColumnConfigModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs animate-in fade-in duration-200">
          <div className="bg-white dark:bg-slate-900 rounded-3xl max-w-2xl w-full p-6 shadow-2xl border border-slate-200 dark:border-slate-800 space-y-5 max-h-[90vh] flex flex-col">
            {/* Modal Header */}
            <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800/80 pb-4">
              <div className="flex items-center gap-3">
                <span className="p-2.5 rounded-2xl bg-violet-100 dark:bg-violet-900/40 text-violet-700 dark:text-violet-300">
                  <Settings className="w-5 h-5 animate-[spin_10s_linear_infinite]" />
                </span>
                <div>
                  <h3 className="font-bold text-slate-900 dark:text-slate-100 text-base flex items-center gap-2">
                    <span>Roue de Configuration des Colonnes RM</span>
                    <span className="text-xs font-bold px-2 py-0.5 rounded-full bg-violet-100 dark:bg-violet-900/40 text-violet-800 dark:text-violet-300">
                      {activeColumnsCount} / {RM_COLUMN_DEFINITIONS.length} actives
                    </span>
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    Personnalisez les indicateurs affichés dans le tableau de recommandation tarifaire.
                  </p>
                </div>
              </div>
              <button
                onClick={() => setShowColumnConfigModal(false)}
                className="p-1.5 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-400 hover:text-slate-600 rounded-xl cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Presets Bar */}
            <div className="space-y-1.5">
              <span className="text-[11px] font-bold uppercase text-slate-400 block tracking-wider">
                Préréglages d'affichage rapides :
              </span>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                {RM_COLUMN_PRESETS.map((p) => (
                  <button
                    key={p.id}
                    onClick={() => handleApplyPreset(p.id)}
                    className="p-2 rounded-xl border text-left transition-all cursor-pointer bg-slate-50/70 dark:bg-slate-800/50 hover:bg-violet-50 dark:hover:bg-violet-950/50 hover:border-violet-300 border-slate-200 dark:border-slate-800"
                  >
                    <div className="text-xs font-bold text-slate-900 dark:text-slate-100">{p.name}</div>
                    <div className="text-[10px] text-slate-500 dark:text-slate-400 mt-0.5 line-clamp-1">{p.description}</div>
                  </button>
                ))}
              </div>
            </div>

            {/* Search & Actions Bar */}
            <div className="flex flex-wrap items-center justify-between gap-3 pt-1 border-t border-slate-100 dark:border-slate-800/80">
              <div className="relative flex-1 min-w-[200px]">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  placeholder="Filtrer les colonnes (ex : RevPAR, Médian, Stock...)"
                  value={columnSearchTerm}
                  onChange={(e) => setColumnSearchTerm(e.target.value)}
                  className="pl-8 pr-3 py-1.5 rounded-xl bg-white dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700/80 text-slate-900 dark:text-slate-100 text-xs w-full focus:outline-hidden focus:border-violet-500"
                />
              </div>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => {
                    const allTrue: Record<string, boolean> = {};
                    RM_COLUMN_DEFINITIONS.forEach((c) => {
                      allTrue[c.id] = true;
                    });
                    setVisibleColumns(allTrue as Record<ColumnId, boolean>);
                    try {
                      localStorage.setItem(STORAGE_COLUMN_KEY, JSON.stringify(allTrue));
                    } catch (e) {}
                  }}
                  className="text-xs font-bold text-violet-700 dark:text-violet-300 hover:text-violet-900 bg-violet-50 dark:bg-violet-950/40 px-2.5 py-1.5 rounded-lg cursor-pointer"
                >
                  Tout cocher
                </button>
                <button
                  onClick={handleResetColumns}
                  className="text-xs font-bold text-slate-600 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200 bg-slate-100 dark:bg-slate-800 px-2.5 py-1.5 rounded-lg cursor-pointer flex items-center gap-1"
                >
                  <RotateCcw className="w-3 h-3" />
                  <span>Réinitialiser</span>
                </button>
              </div>
            </div>

            {/* Columns Groups List (Scrollable) */}
            <div className="flex-1 overflow-y-auto space-y-4 pr-1">
              {(['contexte', 'pricing', 'dedge', 'decision'] as const).map((grp) => {
                const groupCols = RM_COLUMN_DEFINITIONS.filter(
                  (c) =>
                    c.group === grp &&
                    (columnSearchTerm
                      ? c.name.toLowerCase().includes(columnSearchTerm.toLowerCase()) ||
                        c.description.toLowerCase().includes(columnSearchTerm.toLowerCase())
                      : true)
                );
                if (groupCols.length === 0) return null;

                const grpLabel =
                  grp === 'contexte'
                    ? '🗓️ Contexte Calendrier & Demande'
                    : grp === 'pricing'
                    ? '🏷️ Tarifs & Concurrence Lighthouse'
                    : grp === 'dedge'
                    ? '📊 Indicateurs D-EDGE Planning & Réservations'
                    : '⚡ Recommandations, Sécurité & Décision RM';

                return (
                  <div key={grp} className="space-y-2">
                    <div className="text-xs font-black text-slate-800 dark:text-slate-200 bg-slate-100/80 dark:bg-slate-800/80 px-3 py-1.5 rounded-lg flex items-center justify-between">
                      <span>{grpLabel}</span>
                      <span className="text-[10px] text-slate-500 dark:text-slate-400 font-normal">
                        {groupCols.filter((c) => visibleColumns[c.id]).length} / {groupCols.length} visibles
                      </span>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      {groupCols.map((col) => {
                        const isChecked = visibleColumns[col.id];
                        const isRequired = col.required;

                        return (
                          <label
                            key={col.id}
                            onClick={() => !isRequired && handleToggleColumn(col.id)}
                            className={`flex items-start gap-2.5 p-2.5 rounded-xl border text-xs cursor-pointer select-none transition-all ${
                              isRequired
                                ? 'bg-slate-50 dark:bg-slate-800/60 border-slate-200 dark:border-slate-800 opacity-90 cursor-not-allowed'
                                : isChecked
                                ? 'bg-violet-50/50 dark:bg-violet-950/35 border-violet-200 dark:border-violet-800/70 text-violet-950 dark:text-violet-100 shadow-2xs'
                                : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-400 hover:bg-slate-50 dark:hover:bg-slate-800/80'
                            }`}
                          >
                            <input
                              type="checkbox"
                              checked={isChecked}
                              disabled={isRequired}
                              onChange={() => {}}
                              className="mt-0.5 rounded text-violet-600 dark:text-violet-400 focus:ring-violet-500 cursor-pointer"
                            />
                            <div className="space-y-0.5 flex-1 min-w-0">
                              <div className="flex items-center justify-between">
                                <span className="font-bold truncate">{col.name}</span>
                                {isRequired ? (
                                  <span className="text-[9px] font-bold px-1.5 py-0.2 rounded bg-slate-200 dark:bg-slate-700 text-slate-700 dark:text-slate-300 flex items-center gap-0.5">
                                    <Lock className="w-2.5 h-2.5" />
                                    <span>Requis</span>
                                  </span>
                                ) : (
                                  <span className="text-[9px] font-mono text-slate-400">
                                    Col. {col.colNumber}
                                  </span>
                                )}
                              </div>
                              <p className="text-[10px] text-slate-500 dark:text-slate-400 leading-tight line-clamp-1">
                                {col.description}
                              </p>
                            </div>
                          </label>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Modal Footer */}
            <div className="flex items-center justify-between pt-3 border-t border-slate-100 dark:border-slate-800/80">
              <span className="text-xs text-slate-500 dark:text-slate-400">
                Sauvegarde automatique active • Stocké localement
              </span>
              <button
                onClick={() => setShowColumnConfigModal(false)}
                className="px-5 py-2 rounded-xl text-xs font-bold bg-violet-600 hover:bg-violet-700 text-white shadow-xs transition-all cursor-pointer"
              >
                Appliquer et fermer
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Popover / Fenêtre Contextuelle au Clic pour la Justification Complète (Colonne 19) */}
      {activeExplanationPopover && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          {/* Backdrop */}
          <div
            className="fixed inset-0 bg-slate-900/50 backdrop-blur-xs transition-opacity"
            onClick={() => setActiveExplanationPopover(null)}
          />

          {/* Popover Card */}
          <div className="relative bg-white dark:bg-slate-900 rounded-3xl max-w-lg w-full p-6 shadow-2xl border border-slate-200 dark:border-slate-800 z-10 space-y-4 animate-scaleUp text-left">
            {/* Header */}
            <div className="flex items-start justify-between gap-3">
              <div className="space-y-1">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="px-2.5 py-0.5 rounded-full text-[10px] font-black uppercase tracking-wider bg-violet-100 dark:bg-violet-900/40 text-violet-800 dark:text-violet-300 border border-violet-200 dark:border-violet-800/70">
                    Justification & Recommandation RM
                  </span>
                  <span className="text-xs font-bold text-slate-700 dark:text-slate-300">
                    {activeExplanationPopover.dayOfWeek}{' '}
                    {formatIsoDateFr(activeExplanationPopover.dateStr, {
                      day: 'numeric',
                      month: 'long',
                      year: 'numeric',
                    })}
                  </span>
                </div>
                <h3 className="text-base font-black text-slate-900 dark:text-slate-100">
                  {activeExplanationPopover.eventTitle || 'Séjour standard (sans événement majeur)'}
                </h3>
              </div>

              <button
                onClick={() => setActiveExplanationPopover(null)}
                className="p-1.5 rounded-xl text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-all cursor-pointer"
                title="Fermer la fenêtre"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Recap Tarifaire & Stratégie */}
            <div className="grid grid-cols-3 gap-2.5 bg-slate-50 dark:bg-slate-800/60 p-3.5 rounded-2xl border border-slate-200/80 dark:border-slate-800/80 text-xs">
              <div>
                <span className="text-[10px] font-bold text-slate-400 uppercase block">Tarif Actuel</span>
                <span className="text-base font-bold text-slate-800 dark:text-slate-200 tabular-nums block mt-0.5">
                  {activeExplanationPopover.currentBarEur} €
                </span>
                <span className="text-[9px] text-slate-400">CRS D-EDGE</span>
              </div>
              <div>
                <span className="text-[10px] font-bold text-violet-600 dark:text-violet-400 uppercase block">Tarif Conseillé</span>
                <span className="text-base font-black text-violet-700 dark:text-violet-300 tabular-nums block mt-0.5">
                  {activeExplanationPopover.suggestedBarEur} €
                </span>
                <span className="text-[9px] text-violet-500 font-semibold">Yield optimal</span>
              </div>
              <div>
                <span className="text-[10px] font-bold text-emerald-600 dark:text-emerald-400 uppercase block">Écart (€ / %)</span>
                <span className="text-base font-black text-emerald-600 dark:text-emerald-400 tabular-nums block mt-0.5">
                  {activeExplanationPopover.deltaVsCurrentEur > 0
                    ? `+${activeExplanationPopover.deltaVsCurrentEur}€`
                    : `${activeExplanationPopover.deltaVsCurrentEur}€`}
                  <span className="text-xs ml-1 font-bold">
                    ({activeExplanationPopover.deltaVsCurrentPercent > 0
                      ? `+${activeExplanationPopover.deltaVsCurrentPercent}%`
                      : `${activeExplanationPopover.deltaVsCurrentPercent}%`})
                  </span>
                </span>
                <span className="text-[9px] text-emerald-600 dark:text-emerald-400 font-semibold">
                  {activeExplanationPopover.deltaVsCurrentEur >= 0 ? 'Sous-coté' : 'Sur-coté'}
                </span>
              </div>
            </div>

            {/* Badge Stratégie avec explication détaillée */}
            <div className="space-y-1 bg-violet-50/70 dark:bg-violet-950/40 p-3.5 rounded-2xl border border-violet-100 dark:border-violet-900/60">
              <div className="flex items-center gap-2">
                <span className="text-[10px] font-black text-violet-900 dark:text-violet-200 uppercase tracking-wider">
                  Stratégie Yield Retenue :
                </span>
                <span
                  className={`text-[10px] font-black px-2 py-0.5 rounded-full border ${activeExplanationPopover.strategyBadgeColor}`}
                >
                  {activeExplanationPopover.strategyLabel}
                </span>
              </div>
              <p className="text-[11px] text-slate-600 dark:text-slate-400 leading-snug">
                {activeExplanationPopover.strategyDescription}
              </p>
            </div>

            {/* Explication complète sans aucune coupure */}
            <div className="space-y-2 bg-slate-50/90 dark:bg-slate-800/60 p-4 rounded-2xl border border-slate-200 dark:border-slate-800">
              <div className="flex items-center gap-1.5 text-xs font-black text-slate-900 dark:text-slate-100">
                <Info className="w-4 h-4 text-violet-600 dark:text-violet-400" />
                <span>Justification Complète de la Recommandation</span>
              </div>
              <p className="text-xs text-slate-700 dark:text-slate-300 leading-relaxed font-normal bg-white dark:bg-slate-900 p-3 rounded-xl border border-slate-200/70 dark:border-slate-800/70">
                {activeExplanationPopover.justification}
              </p>
            </div>

            {/* Signaux de marché issus du moteur épistémologique */}
            {activeExplanationPopover.epistemologicalExplanation?.faitsObserves &&
              activeExplanationPopover.epistemologicalExplanation.faitsObserves.length > 0 && (
                <div className="space-y-1.5 text-xs text-slate-600 dark:text-slate-400">
                  <div className="text-[10px] font-black uppercase text-slate-400 tracking-wider">
                    Faits & Signaux Observés sur le Marché :
                  </div>
                  <ul className="space-y-1 pl-1">
                    {activeExplanationPopover.epistemologicalExplanation.faitsObserves.map((f, fIdx) => (
                      <li key={fIdx} className="flex items-start gap-1.5 text-[11px] text-slate-600 dark:text-slate-400">
                        <span className="text-violet-500 font-bold">•</span>
                        <span>{f}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

            {/* Footer */}
            <div className="flex items-center justify-between pt-2 border-t border-slate-100 dark:border-slate-800/80">
              <div className="text-[11px] text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
                <ShieldCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                <span>
                  Indice de confiance statistique :{' '}
                  <strong className="text-slate-900 dark:text-slate-100">{activeExplanationPopover.confidenceScore}%</strong>
                </span>
              </div>
              <button
                onClick={() => setActiveExplanationPopover(null)}
                className="px-4 py-2 text-xs font-bold text-white bg-violet-600 hover:bg-violet-700 rounded-xl transition-all cursor-pointer shadow-xs"
              >
                Fermer
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal / Drawer Analyse Prédictive Multi-Années & Scénarios (Section 12) */}
      {selectedPredictiveRec && (
        <PredictiveRecommendationDetailDrawer
          recommendation={selectedPredictiveRec}
          hotelName={hotel.name}
          onClose={() => setSelectedPredictiveRec(null)}
          onApplyScenario={async (scenarioName, rate, explanation) => {
            const matched = records.find((r) => r.dateStr === selectedPredictiveRec.dateStr);
            const res = await validateRateSuggestionUnified({
              hotel,
              stayDate: selectedPredictiveRec.dateStr,
              action: 'modify',
              recordId: matched?.id,
              customRateEur: rate,
              minStay: selectedPredictiveRec.recommendedAction.minStaySuggested || 1,
              reasonCode: 'custom',
              reasonNote: explanation,
              actor: actorEmail,
            });
            setRecords(res.records);
            refreshAuditAndRules();
            if (!res.ok) {
              onShowToast(`Échec enregistrement (${selectedPredictiveRec.dateStr}) : ${res.dbError || res.message}`);
              return;
            }
            onShowToast(`Tarif scénario ${scenarioName.toUpperCase()} (${rate}€) validé et enregistré pour le ${selectedPredictiveRec.dateStr}`);
          }}
        />
      )}
    </div>
  );
};
