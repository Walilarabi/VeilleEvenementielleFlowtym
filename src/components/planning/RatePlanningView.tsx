import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Boxes, CalendarRange, ChevronLeft, ChevronRight, CircleAlert, Database, RefreshCw, Settings2, ShieldCheck } from 'lucide-react';
import type { Hotel } from '../../types';
import { useAuth } from '../../auth/AuthProvider';
import { buildRateCells, summarizeCoverage } from '../../domain/ratePlanningGrid';
import { loadPlanningWindow, PlanningSchemaMissingError, RATE_PLANNING_MIGRATION, type PlanningData } from '../../services/ratePlanningRepository';
import { RatePlanningGrid } from './RatePlanningGrid';
import { TariffConfigurationCenter } from './TariffConfigurationCenter';
import { InventoryPlanningPanel } from './InventoryPlanningPanel';
import { MANAGER_ROLES, addDaysIso, buttonSecondary, cardClass, datesBetween, formatDateLong, inputClass, todayIso } from './planningUi';

type Section = 'planning' | 'config' | 'inventory';
const HORIZONS = [7, 14, 30, 60] as const;

interface Props {
  hotel: Hotel;
  onShowToast: (msg: string) => void;
  onGoToImport?: () => void;
}

export const RatePlanningView: React.FC<Props> = ({ hotel, onShowToast, onGoToImport }) => {
  const { supabase, user } = useAuth();
  const canEdit = !!user && MANAGER_ROLES.includes(user.role);
  const currency = hotel.currency || 'EUR';

  const [section, setSection] = useState<Section>('planning');
  const [start, setStart] = useState(todayIso());
  const [horizon, setHorizon] = useState<(typeof HORIZONS)[number]>(14);
  const [data, setData] = useState<PlanningData | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [schemaMissing, setSchemaMissing] = useState(false);

  const dates = useMemo(() => datesBetween(start, horizon), [start, horizon]);
  const end = dates[dates.length - 1];

  const reload = useCallback(async () => {
    if (!supabase || !hotel.id) return;
    setLoading(true);
    try {
      const next = await loadPlanningWindow(supabase, hotel.id, start, end);
      setData(next);
      setError(null);
      setSchemaMissing(false);
    } catch (e) {
      setData(null);
      setSchemaMissing(e instanceof PlanningSchemaMissingError);
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [supabase, hotel.id, start, end]);

  useEffect(() => { void reload(); }, [reload]);

  const rateCells = useMemo(
    () => (data ? buildRateCells({
      roomTypes: data.roomTypes, ratePlans: data.ratePlans, dates,
      entries: data.entries, observations: data.observations, recommendations: data.recommendations,
    }) : new Map()),
    [data, dates],
  );
  const coverage = useMemo(() => summarizeCoverage(rateCells.values()), [rateCells]);
  const lastObservation = useMemo(() => data?.observations.reduce<string | null>((m, o) => (!m || o.snapshotAt > m ? o.snapshotAt : m), null) ?? null, [data]);

  const tabs: { id: Section; label: string; icon: React.ComponentType<{ className?: string }> }[] = [
    { id: 'planning', label: 'Planning tarifaire', icon: CalendarRange },
    { id: 'config', label: 'Configuration tarifaire', icon: Settings2 },
    { id: 'inventory', label: 'Inventaire', icon: Boxes },
  ];

  if (!hotel.id) {
    return <div className={`${cardClass} p-8 text-center text-xs text-slate-500`}>Sélectionnez un hôtel pour afficher son planning tarifaire.</div>;
  }

  return (
    <div className="space-y-4 pb-24">
      {/* En-tête */}
      <div className={`${cardClass} p-4 sm:p-5 space-y-4`}>
        <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-4">
          <div className="flex items-start sm:items-center gap-3.5">
            <div className="w-11 h-11 rounded-2xl bg-violet-600 text-white flex items-center justify-center shrink-0"><CalendarRange className="w-5 h-5" /></div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-lg sm:text-xl font-bold text-slate-900 dark:text-slate-100 tracking-tight">Planning tarifaire</h2>
                <span className="text-xs text-slate-400" aria-hidden="true">·</span>
                <span className="text-xs font-medium text-slate-600 dark:text-slate-300">{hotel.name}{hotel.city ? ` (${hotel.city})` : ''}</span>
              </div>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 mt-1 text-xs text-slate-500 dark:text-slate-400">
                <span className="inline-flex items-center gap-1.5"><ShieldCheck className="w-3.5 h-3.5 text-emerald-600" /> Enregistrement dans Flowtym uniquement</span>
                <span aria-hidden="true">·</span>
                <span>Aucun connecteur sortant : rien n'est envoyé au PMS ni au channel manager</span>
                {lastObservation && (<><span aria-hidden="true">·</span><span>Dernier import PMS : {new Date(lastObservation).toLocaleDateString('fr-FR')}</span></>)}
              </div>
            </div>
          </div>
          <div className="inline-flex max-w-full items-center gap-1.5 overflow-x-auto bg-slate-50 dark:bg-slate-800/60 rounded-xl p-1">
            {tabs.map((t) => (
              <button key={t.id} type="button" onClick={() => setSection(t.id)}
                className={`px-3.5 py-2 rounded-lg text-xs font-bold flex items-center gap-2 cursor-pointer transition-colors whitespace-nowrap ${section === t.id ? 'bg-violet-600 text-white' : 'text-slate-600 dark:text-slate-300 hover:bg-white dark:hover:bg-slate-800'}`}>
                <t.icon className="w-4 h-4" /> {t.label}
              </button>
            ))}
          </div>
        </div>

        {section !== 'config' && (
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <button type="button" className={buttonSecondary} onClick={() => setStart(addDaysIso(start, -horizon))} aria-label="Période précédente"><ChevronLeft className="w-3.5 h-3.5" /></button>
            <input type="date" className={`${inputClass} !w-auto`} value={start} onChange={(e) => e.target.value && setStart(e.target.value)} aria-label="Début de période" />
            <button type="button" className={buttonSecondary} onClick={() => setStart(addDaysIso(start, horizon))} aria-label="Période suivante"><ChevronRight className="w-3.5 h-3.5" /></button>
            <button type="button" className={buttonSecondary} onClick={() => setStart(todayIso())}>Aujourd'hui</button>
            <div className="inline-flex rounded-xl border border-slate-200 dark:border-slate-700 overflow-hidden">
              {HORIZONS.map((h) => (
                <button key={h} type="button" onClick={() => setHorizon(h)}
                  className={`px-3 py-2 text-xs font-semibold cursor-pointer ${horizon === h ? 'bg-violet-600 text-white' : 'text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'}`}>{h} j</button>
              ))}
            </div>
            <span className="text-slate-500">{formatDateLong(start)} → {formatDateLong(end)}</span>
            <div className="flex-1" />
            <button type="button" className={buttonSecondary} onClick={() => void reload()} disabled={loading}>
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} /> Actualiser
            </button>
          </div>
        )}

        {data && section === 'planning' && (
          <div className="grid grid-cols-2 md:grid-cols-5 gap-2">
            {[
              { label: 'Cellules', value: coverage.total, hint: 'typologie × plan × date' },
              { label: 'Planifiées Flowtym', value: coverage.flowtym, hint: 'saisies dans Flowtym' },
              { label: 'Issues de l\'import PMS', value: coverage.pms, hint: 'dernier snapshot importé' },
              { label: 'Sans tarif connu', value: coverage.empty, hint: 'aucune source' },
              { label: 'Recommandations', value: coverage.pendingRecos, hint: 'en attente de décision' },
            ].map((k) => (
              <div key={k.label} className="rounded-xl border border-slate-200 dark:border-slate-800 px-3 py-2">
                <div className="text-[10px] font-semibold text-slate-500 uppercase tracking-wide">{k.label}</div>
                <div className="text-lg font-bold text-slate-900 dark:text-slate-100 tabular-nums">{k.value}</div>
                <div className="text-[10px] text-slate-400">{k.hint}</div>
              </div>
            ))}
          </div>
        )}
      </div>

      {error && (
        <div role="alert" className={`rounded-2xl border px-4 py-3 text-xs flex items-start gap-2 ${schemaMissing ? 'border-amber-200 dark:border-amber-900 bg-amber-50 dark:bg-amber-950/40 text-amber-900 dark:text-amber-200' : 'border-rose-200 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/40 text-rose-800 dark:text-rose-200'}`}>
          <CircleAlert className="w-4 h-4 shrink-0 mt-0.5" />
          <div className="space-y-1">
            <p className="font-semibold">{schemaMissing ? 'Planning tarifaire non installé sur ce projet Supabase' : 'Chargement impossible'}</p>
            <p>{error}</p>
            {schemaMissing && <p>Un administrateur doit appliquer la migration <code>{RATE_PLANNING_MIGRATION}</code> (d'abord sur un environnement de test). L'écran reste vide tant que ce n'est pas fait : aucune donnée simulée n'est affichée.</p>}
          </div>
        </div>
      )}

      {!error && loading && !data && <div className={`${cardClass} p-8 text-center text-xs text-slate-400`}>Chargement du planning…</div>}

      {data && supabase && data.roomTypes.length === 0 && (
        <div className={`${cardClass} p-8 text-center space-y-3`}>
          <Database className="w-6 h-6 text-slate-300 mx-auto" />
          <p className="text-sm font-bold text-slate-900 dark:text-slate-100">Aucune typologie de chambre pour cet hôtel</p>
          <p className="text-xs text-slate-500 max-w-md mx-auto">Le planning se construit à partir des typologies et plans tarifaires réels. Importez le planning PMS pour les créer.</p>
          {onGoToImport && <button type="button" className={buttonSecondary} onClick={onGoToImport}>Aller à Données & Inventaire</button>}
        </div>
      )}

      {data && supabase && data.roomTypes.length > 0 && section === 'planning' && (
        <RatePlanningGrid supabase={supabase} hotelId={hotel.id} currency={currency} data={data} rateCells={rateCells} dates={dates} canEdit={canEdit} onSaved={reload} onShowToast={onShowToast} />
      )}
      {data && supabase && section === 'config' && (
        <TariffConfigurationCenter supabase={supabase} hotelId={hotel.id} currency={currency} data={data} canEdit={canEdit} onSaved={reload} onShowToast={onShowToast} />
      )}
      {data && supabase && data.roomTypes.length > 0 && section === 'inventory' && (
        <InventoryPlanningPanel supabase={supabase} hotelId={hotel.id} data={data} dates={dates} canEdit={canEdit} onSaved={reload} onShowToast={onShowToast} />
      )}
    </div>
  );
};

export default RatePlanningView;
