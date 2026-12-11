import React, { useEffect, useState } from 'react';
import { FileSpreadsheet, History, PencilLine, Workflow } from 'lucide-react';
import type { Hotel } from '../../types';
import { useAuth } from '../../auth/AuthProvider';
import { IngestionSchemaMissingError, MANUAL_INGESTION_MIGRATION, loadIngestionHotel, type IngestionHotel } from '../../services/manualIngestionRepository';
import { HotelDataExcelUploadSection } from '../sources/HotelDataExcelUploadSection';
import { MANAGER_ROLES, cardClass } from '../planning/planningUi';
import { FileImportWizard } from './FileImportWizard';
import { ManualEntryPanel } from './ManualEntryPanel';
import { ImportHistoryPanel } from './ImportHistoryPanel';

type Tab = 'file' | 'manual' | 'history' | 'specialized';

interface Props {
  hotel?: Hotel;
  onShowToast?: (msg: string) => void;
  onNavigateToPricing?: () => void;
  onGoToPlanning?: () => void;
}

/**
 * Alimentation manuelle et hybride (mode 3 : fichiers, mode 4 : saisie) : utilisable sans
 * aucune connectivité API, et en secours quand un fournisseur est indisponible.
 */
export const DataIngestionWorkspace: React.FC<Props> = ({ hotel, onShowToast, onNavigateToPricing, onGoToPlanning }) => {
  const { supabase, user } = useAuth();
  const canEdit = !!user && MANAGER_ROLES.includes(user.role);
  const [tab, setTab] = useState<Tab>('file');
  const [dbHotel, setDbHotel] = useState<IngestionHotel | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [schemaMissing, setSchemaMissing] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);

  useEffect(() => {
    if (!supabase || !hotel?.id) { setDbHotel(null); return; }
    let cancelled = false;
    loadIngestionHotel(supabase, hotel.id)
      .then((h) => { if (!cancelled) { setDbHotel(h); setError(null); } })
      .catch((e) => { if (!cancelled) { setDbHotel(null); setSchemaMissing(e instanceof IngestionSchemaMissingError); setError(e instanceof Error ? e.message : String(e)); } });
    return () => { cancelled = true; };
  }, [supabase, hotel?.id]);

  const tabs: { id: Tab; label: string; icon: React.ComponentType<{ className?: string }> }[] = [
    { id: 'file', label: 'Importer un fichier', icon: FileSpreadsheet },
    { id: 'manual', label: 'Saisie manuelle', icon: PencilLine },
    { id: 'history', label: 'Historique et annulation', icon: History },
    { id: 'specialized', label: 'Imports dédiés Topsys et Lighthouse', icon: Workflow },
  ];

  if (!hotel?.id) return <div className={`${cardClass} p-8 text-center text-xs text-slate-500`}>Sélectionnez un hôtel pour importer ou saisir des données.</div>;

  return (
    <div className="space-y-4">
      <nav className="flex flex-wrap gap-1" role="tablist" aria-label="Alimentation des données">
        {tabs.map((t) => {
          const Icon = t.icon;
          return (
            <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} onClick={() => setTab(t.id)}
              className={`flex items-center gap-2 rounded-xl px-3 py-2 text-xs font-bold ${tab === t.id ? 'bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900' : 'bg-white text-slate-600 border border-slate-200 hover:bg-slate-50 dark:bg-slate-900 dark:text-slate-300 dark:border-slate-800'}`}>
              <Icon className="h-4 w-4" /> {t.label}
            </button>
          );
        })}
      </nav>

      {error && tab !== 'specialized' && (
        <div role="alert" className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-xs text-amber-950 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-100">
          {schemaMissing ? <>L'import générique et la saisie manuelle nécessitent la migration <code>{MANUAL_INGESTION_MIGRATION}</code>, pas encore appliquée sur cette base. Les imports dédiés Topsys et Lighthouse restent disponibles.</> : error}
        </div>
      )}

      {tab === 'file' && dbHotel && <FileImportWizard hotel={dbHotel} canEdit={canEdit} onImported={() => setRefreshKey((k) => k + 1)} onOpenSpecialized={() => setTab('specialized')} onShowToast={onShowToast} />}
      {tab === 'manual' && dbHotel && <ManualEntryPanel hotel={dbHotel} canEdit={canEdit} onSaved={() => setRefreshKey((k) => k + 1)} onGoToPlanning={onGoToPlanning} onShowToast={onShowToast} />}
      {tab === 'history' && dbHotel && <ImportHistoryPanel hotelId={dbHotel.id} canEdit={canEdit} refreshKey={refreshKey} onReverted={() => setRefreshKey((k) => k + 1)} onShowToast={onShowToast} />}
      {tab === 'specialized' && (
        <HotelDataExcelUploadSection
          hotel={hotel}
          onShowToast={onShowToast}
          onNavigateToPricing={onNavigateToPricing}
          onDataImported={(sourceType, rowCount) => { setRefreshKey((k) => k + 1); onShowToast?.(`${rowCount} observations réellement enregistrées depuis l'export ${sourceType.toUpperCase()}.`); }}
        />
      )}
    </div>
  );
};
