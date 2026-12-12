import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowDownRight, ArrowUpRight, CheckCircle2, ChevronDown, ChevronRight, Edit3, History, Minus, RefreshCw, Search, XCircle,
} from 'lucide-react';
import { Hotel, EventItem } from '../../types';
import { useAuth } from '../../auth/AuthProvider';
import { getHotelRecommendations, submitRevenueDecision } from '../../services/revenueApiClient';
import {
  decisionActionLabel, decisionReasonLabel, demandLevelLabel, describeSignals, DIRECTION_LABELS, humanizeEngineText,
  proposalDirection, qualityHelp, qualityLabel, recommendationStatusLabel, strategyLabel,
} from '../../domain/engineLabels';
import { calculateLeadDays } from '../../domain/revenueMetrics';
import { Badge, buttonClass, cx, EmptyState, KpiTile, PageHeader, Skeleton, type Tone } from '../ui/primitives';

type RecommendationRow = {
  id: string;
  stay_date: string;
  room_type_id: string | null;
  rate_plan_id: string | null;
  current_bar: number;
  suggested_bar: number;
  delta_amount: number;
  delta_pct: number;
  demand_index: number | null;
  demand_level: string | null;
  occupancy_pct: number | null;
  rooms_remaining: number | null;
  pickup_24h: number | null;
  pickup_3d: number | null;
  pickup_7d: number | null;
  lighthouse_median: number | null;
  flowtym_compset_median: number | null;
  confidence_score: number;
  data_quality_status: string;
  recommendation_status: string;
  strategy_code: string;
  explanation: string;
  evidence: Record<string, any> | null;
  currency: string;
  room_type_code?: string | null;
  room_type_name?: string | null;
  rate_plan_code?: string | null;
  rate_plan_name?: string | null;
};
type DecisionAuditRow = {
  id: string;
  rate_intelligence_id: string | null;
  stay_date: string;
  action_type: string;
  previous_rate: number | null;
  suggested_rate: number | null;
  final_rate: number | null;
  reason_code: string | null;
  reason_text: string | null;
  actor_user_id: string | null;
  created_at: string;
};
type DecisionAction = 'accept' | 'modify' | 'reject';
type StatusFilter = 'pending' | 'blocked' | 'decided' | 'all';
type DirectionFilter = 'all' | 'up' | 'down' | 'hold';

const DATES_PER_PAGE = 14;
const MANAGER_ROLES = ['super_admin', 'admin', 'revenue_manager'];

const money = (value: number | null | undefined, currency = 'EUR') =>
  value == null || !Number.isFinite(Number(value))
    ? '—'
    : new Intl.NumberFormat('fr-FR', { style: 'currency', currency, maximumFractionDigits: 2, minimumFractionDigits: 0 }).format(Number(value));
const fmtSignedPct = (v: number) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toLocaleString('fr-FR', { maximumFractionDigits: 1 })} %`;
const capFirst = (text: string) => text.charAt(0).toLocaleUpperCase('fr-FR') + text.slice(1);
const fmtDayLong = (iso: string) => capFirst(new Date(`${iso}T12:00:00`).toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' }));
const fmtDay = (iso: string) => capFirst(new Date(`${iso}T12:00:00`).toLocaleDateString('fr-FR', { weekday: 'short', day: 'numeric', month: 'short' }));
const localIso = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

const dateRange = () => {
  const now = new Date();
  const from = new Date(now); from.setDate(from.getDate() - 7);
  const to = new Date(now); to.setDate(to.getDate() + 90);
  return { from: localIso(from), to: localIso(to) };
};

const qualityTone = (status: string): Tone => (status === 'valid' ? 'positive' : status === 'conflicted' ? 'negative' : 'warning');
const statusTone = (status: string): Tone => (status === 'pending' ? 'accent' : status === 'rejected' ? 'negative' : status === 'expired' ? 'neutral' : 'positive');

interface RMDecisionCenterProps {
  hotel: Hotel;
  events: EventItem[];
  onSelectEvent: (event: EventItem) => void;
  onShowToast: (msg: string) => void;
}

export const RMDecisionCenter: React.FC<RMDecisionCenterProps> = ({ hotel, events, onSelectEvent, onShowToast }) => {
  const { supabase, user } = useAuth();
  const canDecide = MANAGER_ROLES.includes(user?.role ?? '');
  const [recommendations, setRecommendations] = useState<RecommendationRow[]>([]);
  const [auditRows, setAuditRows] = useState<DecisionAuditRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<StatusFilter>('pending');
  const [direction, setDirection] = useState<DirectionFilter>('all');
  const [roomTypeFilter, setRoomTypeFilter] = useState('all');
  const [search, setSearch] = useState('');
  const [showAudit, setShowAudit] = useState(false);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [visibleDates, setVisibleDates] = useState(DATES_PER_PAGE);
  const [decisionTarget, setDecisionTarget] = useState<RecommendationRow | null>(null);
  const [decisionAction, setDecisionAction] = useState<DecisionAction>('accept');
  const [appliedRate, setAppliedRate] = useState('');
  const [reasonText, setReasonText] = useState('');
  const [savingDecision, setSavingDecision] = useState(false);
  const [batchOpen, setBatchOpen] = useState(false);
  const [batchProgress, setBatchProgress] = useState<{ done: number; failed: string[] } | null>(null);

  const load = useCallback(async (quiet = false) => {
    if (!supabase || !hotel?.id) {
      setError('Connexion Supabase ou hôtel indisponible.');
      setLoading(false);
      return;
    }
    if (quiet) setRefreshing(true); else setLoading(true);
    setError(null);
    try {
      const range = dateRange();
      const [recommendationResult, auditResult, roomTypeResult, ratePlanResult] = await Promise.all([
        getHotelRecommendations(supabase, hotel.id, range.from, range.to),
        supabase.from('rm_decision_audit_logs').select('id,rate_intelligence_id,stay_date,action_type,previous_rate,suggested_rate,final_rate,reason_code,reason_text,actor_user_id,created_at').eq('hotel_id', hotel.id).order('created_at', { ascending: false }).limit(100),
        supabase.from('hotel_room_types').select('id,code,name').eq('hotel_id', hotel.id),
        supabase.from('hotel_rate_plans').select('id,code,name').eq('hotel_id', hotel.id),
      ]);
      if (auditResult.error) throw auditResult.error;
      if (roomTypeResult.error) throw roomTypeResult.error;
      if (ratePlanResult.error) throw ratePlanResult.error;
      const roomById = new Map<string, any>((roomTypeResult.data ?? []).map((row: any) => [row.id, row]));
      const planById = new Map<string, any>((ratePlanResult.data ?? []).map((row: any) => [row.id, row]));
      const enriched = (recommendationResult.data ?? []).map((raw: any) => {
        const room = raw.room_type_id ? roomById.get(raw.room_type_id) : null;
        const plan = raw.rate_plan_id ? planById.get(raw.rate_plan_id) : null;
        return {
          ...raw,
          room_type_code: room?.code ?? null,
          room_type_name: room?.name ?? null,
          rate_plan_code: plan?.code ?? null,
          rate_plan_name: plan?.name ?? null,
        } as RecommendationRow;
      });
      setRecommendations(enriched);
      setAuditRows((auditResult.data ?? []) as DecisionAuditRow[]);
      setSelected(new Set());
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Chargement du centre de décisions impossible.');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [supabase, hotel?.id]);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => { setVisibleDates(DATES_PER_PAGE); }, [filter, direction, roomTypeFilter, search]);

  // Les propositions « remplacées » (nouvelle version du moteur) ne sont ni à décider ni des décisions : historique technique.
  const live = recommendations.filter((row) => row.recommendation_status !== 'expired');
  const pending = live.filter((row) => row.recommendation_status === 'pending');
  const blocked = pending.filter((row) => row.data_quality_status !== 'valid');
  const validPending = pending.filter((row) => row.data_quality_status === 'valid');
  const decided = live.filter((row) => row.recommendation_status !== 'pending');
  const roomTypes = useMemo(() => [...new Map(live.filter((r) => r.room_type_id).map((r) => [r.room_type_id!, r.room_type_name ?? r.room_type_code ?? 'Typologie'])).entries()], [live]);

  const filtered = useMemo(() => {
    const base = filter === 'pending' ? pending : filter === 'blocked' ? blocked : filter === 'decided' ? decided : live;
    const q = search.trim().toLocaleLowerCase('fr-FR');
    return base.filter((row) => {
      if (direction !== 'all' && proposalDirection(row.delta_amount) !== direction) return false;
      if (roomTypeFilter !== 'all' && row.room_type_id !== roomTypeFilter) return false;
      if (!q) return true;
      return [row.stay_date, fmtDay(row.stay_date), row.room_type_name, row.room_type_code, row.rate_plan_name, row.rate_plan_code, strategyLabel(row.strategy_code)]
        .some((value) => String(value ?? '').toLocaleLowerCase('fr-FR').includes(q));
    });
  }, [filter, direction, roomTypeFilter, search, live, pending, blocked, decided]);

  const groups = useMemo(() => {
    const byDate = new Map<string, RecommendationRow[]>();
    for (const row of [...filtered].sort((a, b) => a.stay_date.localeCompare(b.stay_date) || String(a.room_type_name).localeCompare(String(b.room_type_name), 'fr'))) {
      byDate.set(row.stay_date, [...(byDate.get(row.stay_date) ?? []), row]);
    }
    return [...byDate.entries()];
  }, [filtered]);

  const selectable = (row: RecommendationRow) => canDecide && row.recommendation_status === 'pending' && row.data_quality_status === 'valid';
  const selectedRows = validPending.filter((row) => selected.has(row.id));
  const toggleSelected = (ids: string[], on: boolean) => setSelected((prev) => {
    const next = new Set(prev);
    for (const id of ids) { if (on) next.add(id); else next.delete(id); }
    return next;
  });
  const toggleExpanded = (id: string) => setExpanded((prev) => { const next = new Set(prev); if (next.has(id)) next.delete(id); else next.add(id); return next; });

  const beginDecision = (row: RecommendationRow, action: DecisionAction) => {
    setDecisionTarget(row);
    setDecisionAction(action);
    setAppliedRate(String(action === 'accept' ? row.suggested_bar : row.current_bar));
    setReasonText('');
    setError(null);
  };

  const confirmDecision = async () => {
    if (!supabase || !decisionTarget) return;
    const rate = decisionAction === 'reject' ? undefined : Number(appliedRate.replace(',', '.'));
    if (decisionAction !== 'reject' && (!Number.isFinite(rate) || rate! <= 0)) {
      setError('Le tarif appliqué doit être un montant positif.');
      return;
    }
    if (decisionAction !== 'accept' && reasonText.trim().length < 8) {
      setError('Expliquez la modification ou le rejet (8 caractères minimum).');
      return;
    }
    setSavingDecision(true);
    setError(null);
    try {
      await submitRevenueDecision(supabase, hotel.id, {
        rateIntelligenceId: decisionTarget.id,
        action: decisionAction,
        appliedRate: rate,
        reasonCode: decisionAction === 'accept' ? 'APPROVED_BY_REVENUE_MANAGER' : decisionAction === 'modify' ? 'MANUAL_RATE_ADJUSTMENT' : 'RECOMMENDATION_REJECTED',
        reasonText: reasonText.trim() || (decisionAction === 'accept' ? 'Recommandation validée par le revenue manager après examen des sources.' : undefined),
      });
      setDecisionTarget(null);
      onShowToast(decisionAction === 'accept' ? 'Recommandation validée et décision auditée.' : decisionAction === 'modify' ? 'Tarif modifié et décision auditée.' : 'Recommandation rejetée et décision auditée.');
      await load(true);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'La décision n’a pas pu être enregistrée.');
    } finally {
      setSavingDecision(false);
    }
  };

  /** Validation en lot : une décision auditée par proposition, envoyées une à une ; les échecs sont listés, jamais masqués. */
  const confirmBatch = async () => {
    if (!supabase || !selectedRows.length) return;
    setBatchProgress({ done: 0, failed: [] });
    const failed: string[] = [];
    let done = 0;
    for (const row of selectedRows) {
      try {
        await submitRevenueDecision(supabase, hotel.id, {
          rateIntelligenceId: row.id, action: 'accept', appliedRate: row.suggested_bar,
          reasonCode: 'APPROVED_BY_REVENUE_MANAGER',
          reasonText: `Validation en lot par le revenue manager (${selectedRows.length} propositions).`,
        });
      } catch (cause) {
        failed.push(`${fmtDay(row.stay_date)} · ${row.room_type_name ?? 'typologie'} : ${cause instanceof Error ? cause.message : 'erreur'}`);
      }
      done += 1;
      setBatchProgress({ done, failed: [...failed] });
    }
    onShowToast(failed.length ? `${done - failed.length} validée(s), ${failed.length} en échec.` : `${done} recommandation(s) validée(s) et auditée(s).`);
    if (!failed.length) { setBatchOpen(false); setBatchProgress(null); }
    await load(true);
  };

  const eventsOn = (stayDate: string) => events.filter((event) => event.startDate <= stayDate && event.endDate >= stayDate && event.category !== 'vacances_scolaires');
  const today = localIso();

  return (
    <section className="space-y-5">
      <PageHeader
        eyebrow="Revenue Management · Décisions"
        title="Décisions RM"
        description={<>{hotel.name} · Chaque tarif proposé par le moteur attend votre décision. Rien n’est publié automatiquement, ni sur le PMS ni sur un canal.</>}
        actions={<>
          <button type="button" onClick={() => setShowAudit((value) => !value)} className={buttonClass.secondary}><History size={15} />{showAudit ? 'Masquer le journal' : 'Journal des décisions'}</button>
          <button type="button" onClick={() => void load(true)} disabled={refreshing || loading} className={buttonClass.primary}><RefreshCw size={15} className={refreshing ? 'animate-spin' : ''} />Actualiser</button>
        </>}
      />

      {error && !decisionTarget && <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800 dark:border-rose-900 dark:bg-rose-950/30 dark:text-rose-200">{error}</div>}

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <KpiTile label="À décider" value={loading ? '…' : String(validPending.length)} hint={`${validPending.filter((r) => proposalDirection(r.delta_amount) === 'up').length} hausses · ${validPending.filter((r) => proposalDirection(r.delta_amount) === 'down').length} baisses · ${validPending.filter((r) => proposalDirection(r.delta_amount) === 'hold').length} maintiens`} onClick={() => { setFilter('pending'); setDirection('all'); }} />
        <KpiTile label="Bloquées par les données" value={loading ? '…' : String(blocked.length)} hint="Le moteur maintient le tarif : sources insuffisantes ou contradictoires" onClick={() => setFilter('blocked')} />
        <KpiTile label="Nuits concernées" value={loading ? '…' : String(new Set(pending.map((r) => r.stay_date)).size)} hint="avec au moins une proposition en attente" />
        <KpiTile label="Décisions prises" value={loading ? '…' : String(decided.length)} hint="sur la période affichée (J-7 à J+90)" onClick={() => setFilter('decided')} />
      </div>

      <div className="flex flex-col gap-3 rounded-2xl border border-slate-200 bg-white p-3 lg:flex-row lg:items-center lg:justify-between dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-wrap items-center gap-2">
          <Segmented value={filter} onChange={setFilter} options={[['pending', 'En attente'], ['blocked', 'Bloquées'], ['decided', 'Historique'], ['all', 'Toutes']]} label="Statut" />
          <Segmented value={direction} onChange={setDirection} options={[['all', 'Tous sens'], ['up', 'Hausses'], ['down', 'Baisses'], ['hold', 'Maintiens']]} label="Sens" />
          {roomTypes.length > 1 && <select aria-label="Typologie" value={roomTypeFilter} onChange={(e) => setRoomTypeFilter(e.target.value)} className="rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200">
            <option value="all">Toutes les typologies</option>
            {roomTypes.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
          </select>}
        </div>
        <label className="relative block w-full lg:max-w-xs"><Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" /><input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Date, typologie, niveau de demande…" aria-label="Rechercher" className="w-full rounded-xl border border-slate-200 bg-white py-2 pl-9 pr-3 text-sm text-slate-900 outline-none focus:border-violet-400 dark:border-slate-700 dark:bg-slate-900 dark:text-white" /></label>
      </div>

      {canDecide && selectedRows.length > 0 && (
        <div className="sticky top-2 z-20 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-violet-200 bg-violet-50/95 px-4 py-3 shadow-sm backdrop-blur dark:border-violet-900 dark:bg-violet-950/80">
          <p className="text-sm text-violet-950 dark:text-violet-100"><strong className="tabular-nums">{selectedRows.length}</strong> proposition(s) sélectionnée(s) · {new Set(selectedRows.map((r) => r.stay_date)).size} nuit(s)</p>
          <div className="flex gap-2">
            <button type="button" onClick={() => setSelected(new Set())} className={buttonClass.secondary}>Désélectionner</button>
            <button type="button" onClick={() => { setBatchProgress(null); setBatchOpen(true); }} className={buttonClass.primary}><CheckCircle2 size={15} />Valider la sélection</button>
          </div>
        </div>
      )}

      {loading ? <div className="space-y-2">{Array.from({ length: 6 }, (_, i) => <Skeleton key={i} className="h-14 rounded-2xl" />)}</div> : groups.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-300 bg-white dark:border-slate-700 dark:bg-slate-900">
          <EmptyState title={recommendations.length ? 'Aucune proposition dans cette vue' : 'Aucune recommandation pour le moment'} description={recommendations.length ? 'Modifiez les filtres pour voir les autres propositions.' : 'Les recommandations apparaissent après import des réservations et des tarifs, configuration du moteur (Paramètres) et génération. Aucun exemple fictif n’est affiché à la place.'} />
        </div>
      ) : (
        <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
          <div className="relative overflow-x-auto">
            <table className="w-full min-w-[980px] text-left text-sm">
              <thead className="bg-slate-50 text-[11px] uppercase tracking-wide text-slate-500 dark:bg-slate-800/70">
                <tr>
                  <th className="w-10 px-3 py-2.5"><span className="sr-only">Sélection</span></th>
                  <th className="px-3 py-2.5 font-medium">Typologie</th>
                  <th className="px-3 py-2.5 font-medium">Proposition</th>
                  <th className="px-3 py-2.5 text-right font-medium">Variation</th>
                  <th className="px-3 py-2.5 font-medium">Demande</th>
                  <th className="px-3 py-2.5 text-right font-medium">Remplissage</th>
                  <th className="whitespace-nowrap px-3 py-2.5 text-right font-medium" title="Pickup net sur 24 heures, 3 jours et 7 jours">Pickup 1 j · 3 j · 7 j</th>
                  <th className="px-3 py-2.5 font-medium">Fiabilité</th>
                  <th className="sticky right-0 bg-slate-50 px-3 py-2.5 text-right font-medium shadow-[-8px_0_8px_-8px_rgba(15,23,42,0.15)] dark:bg-slate-800">Décision</th>
                </tr>
              </thead>
              {groups.slice(0, visibleDates).map(([date, rows]) => {
                const dayEvents = eventsOn(date);
                const lead = calculateLeadDays(`${today}T12:00:00Z`, date);
                const selectableIds = rows.filter(selectable).map((r) => r.id);
                const allSelected = selectableIds.length > 0 && selectableIds.every((id) => selected.has(id));
                return (
                  <tbody key={date} className="border-t border-slate-200 dark:border-slate-800">
                    <tr className="bg-slate-50/60 dark:bg-slate-800/30">
                      <td className="px-3 py-2">
                        {selectableIds.length > 0 && <input type="checkbox" checked={allSelected} onChange={(e) => toggleSelected(selectableIds, e.target.checked)} aria-label={`Sélectionner les propositions validables du ${fmtDayLong(date)}`} className="h-4 w-4 accent-violet-600" />}
                      </td>
                      <td colSpan={8} className="px-3 py-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-semibold text-slate-900 dark:text-white">{fmtDayLong(date)}</span>
                          <span className="text-xs text-slate-500">{lead === null ? '' : lead < 0 ? 'passée' : lead === 0 ? 'ce soir' : `J-${lead}`}</span>
                          {dayEvents.slice(0, 2).map((event) => <button key={event.id} type="button" onClick={() => onSelectEvent(event)} className="rounded-full"><Badge tone="accent">{event.title}</Badge></button>)}
                        </div>
                      </td>
                    </tr>
                    {rows.map((row) => {
                      const dir = proposalDirection(row.delta_amount);
                      const open = expanded.has(row.id);
                      const isPending = row.recommendation_status === 'pending';
                      const valid = row.data_quality_status === 'valid';
                      return (
                        <React.Fragment key={row.id}>
                          <tr className="align-middle hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                            <td className="px-3 py-2.5">
                              {selectable(row) && <input type="checkbox" checked={selected.has(row.id)} onChange={(e) => toggleSelected([row.id], e.target.checked)} aria-label={`Sélectionner ${row.room_type_name ?? 'la typologie'} du ${fmtDayLong(date)}`} className="h-4 w-4 accent-violet-600" />}
                            </td>
                            <td className="px-3 py-2.5">
                              <button type="button" onClick={() => toggleExpanded(row.id)} aria-expanded={open} className="flex items-center gap-1.5 text-left">
                                {open ? <ChevronDown size={14} className="text-slate-400" /> : <ChevronRight size={14} className="text-slate-400" />}
                                <span>
                                  <span className="block font-medium text-slate-900 dark:text-white">{row.room_type_name ?? 'Typologie non définie'}</span>
                                  <span className="block text-[11px] text-slate-500">{row.rate_plan_name ?? row.rate_plan_code ?? 'Plan de référence'}</span>
                                </span>
                              </button>
                            </td>
                            <td className="px-3 py-2.5">
                              <div className="flex items-center gap-2">
                                <span className={cx('flex h-6 w-6 items-center justify-center rounded-md', dir === 'up' ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300' : dir === 'down' ? 'bg-rose-50 text-rose-700 dark:bg-rose-950/50 dark:text-rose-300' : 'bg-slate-100 text-slate-500 dark:bg-slate-800')}>
                                  {dir === 'up' ? <ArrowUpRight size={13} /> : dir === 'down' ? <ArrowDownRight size={13} /> : <Minus size={13} />}
                                </span>
                                <span className="tabular-nums">
                                  <span className="block text-xs text-slate-500">{DIRECTION_LABELS[dir]}</span>
                                  <span className="block font-semibold text-slate-900 dark:text-white">{money(row.current_bar, row.currency)}{dir !== 'hold' && <> → {money(row.suggested_bar, row.currency)}</>}</span>
                                </span>
                              </div>
                            </td>
                            <td className={cx('px-3 py-2.5 text-right font-semibold tabular-nums', dir === 'up' ? 'text-emerald-700 dark:text-emerald-300' : dir === 'down' ? 'text-rose-700 dark:text-rose-300' : 'text-slate-400')}>{dir === 'hold' ? '—' : fmtSignedPct(Number(row.delta_pct))}</td>
                            <td className="px-3 py-2.5">
                              <span className="block text-slate-800 dark:text-slate-200">{valid ? demandLevelLabel(row.demand_level) : '—'}</span>
                              {row.demand_index != null && valid && <span className="block text-[11px] text-slate-500">score {row.demand_index}/100</span>}
                            </td>
                            <td className="px-3 py-2.5 text-right tabular-nums text-slate-700 dark:text-slate-200">{row.occupancy_pct == null ? '—' : `${Number(row.occupancy_pct).toLocaleString('fr-FR', { maximumFractionDigits: 0 })} %`}{row.rooms_remaining != null && <span className="block text-[11px] text-slate-500">{row.rooms_remaining} ch. libres</span>}</td>
                            <td className="whitespace-nowrap px-3 py-2.5 text-right tabular-nums text-slate-700 dark:text-slate-200">{[row.pickup_24h, row.pickup_3d, row.pickup_7d].map((v) => (v == null ? '—' : v > 0 ? `+${v}` : String(v))).join(' · ')}</td>
                            <td className="px-3 py-2.5">
                              <Badge tone={qualityTone(row.data_quality_status)} title={qualityHelp(row.data_quality_status)}>{qualityLabel(row.data_quality_status)}</Badge>
                              <span className="mt-0.5 block text-[11px] text-slate-500" title="Part du poids des signaux effectivement disponibles">{row.confidence_score ?? 0} % des signaux</span>
                            </td>
                            <td className="sticky right-0 bg-white px-3 py-2.5 shadow-[-8px_0_8px_-8px_rgba(15,23,42,0.15)] dark:bg-slate-900">
                              {isPending && canDecide ? (
                                <div className="flex justify-end gap-1">
                                  <IconAction label="Valider" tone="positive" disabled={!valid} onClick={() => beginDecision(row, 'accept')}><CheckCircle2 size={15} /></IconAction>
                                  <IconAction label="Modifier le tarif" tone="neutral" disabled={!valid} onClick={() => beginDecision(row, 'modify')}><Edit3 size={15} /></IconAction>
                                  <IconAction label="Rejeter" tone="negative" onClick={() => beginDecision(row, 'reject')}><XCircle size={15} /></IconAction>
                                </div>
                              ) : <div className="text-right"><Badge tone={statusTone(row.recommendation_status)}>{recommendationStatusLabel(row.recommendation_status)}</Badge></div>}
                            </td>
                          </tr>
                          {open && <tr><td /><td colSpan={8} className="pb-4 pr-4"><WhyPanel row={row} /></td></tr>}
                        </React.Fragment>
                      );
                    })}
                  </tbody>
                );
              })}
            </table>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 px-4 py-3 text-xs text-slate-500 dark:border-slate-800">
            <span>{Math.min(visibleDates, groups.length)} nuit(s) affichée(s) sur {groups.length} · {filtered.length} proposition(s)</span>
            {groups.length > visibleDates && <button type="button" onClick={() => setVisibleDates((n) => n + DATES_PER_PAGE)} className={buttonClass.secondary}>Afficher {Math.min(DATES_PER_PAGE, groups.length - visibleDates)} nuits de plus</button>}
          </div>
        </div>
      )}

      {!canDecide && !loading && <p className="text-xs text-slate-500">Lecture seule : seuls les revenue managers et administrateurs peuvent décider d’un tarif.</p>}

      {showAudit && <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5 dark:border-slate-800"><h2 className="text-sm font-semibold text-slate-900 dark:text-white">Journal des décisions</h2><span className="text-xs text-slate-500">{auditRows.length} entrée(s)</span></div>
        {auditRows.length === 0 ? <p className="p-5 text-sm text-slate-500">Aucune décision enregistrée.</p> : <div className="divide-y divide-slate-100 dark:divide-slate-800">{auditRows.map((row) => <div key={row.id} className="grid gap-2 px-5 py-3 text-xs sm:grid-cols-[1fr_1fr_1fr_2fr]"><div><p className="font-semibold text-slate-900 dark:text-white">{fmtDay(row.stay_date)}</p><p className="text-slate-500">décidé le {new Date(row.created_at).toLocaleString('fr-FR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</p></div><div className="font-semibold text-slate-700 dark:text-slate-200">{decisionActionLabel(row.action_type)}</div><div className="tabular-nums text-slate-600 dark:text-slate-300">{money(row.previous_rate, hotel.currency)} → {money(row.final_rate, hotel.currency)}</div><div className="text-slate-500">{decisionReasonLabel(row.reason_code)}{row.reason_text ? ` · ${row.reason_text}` : ''}</div></div>)}</div>}
      </section>}

      {decisionTarget && <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4" role="presentation">
        <div role="dialog" aria-modal="true" aria-labelledby="rm-decision-title" className="w-full max-w-lg rounded-2xl bg-white p-5 shadow-2xl dark:bg-slate-900">
          <div className="flex items-start justify-between gap-3"><div><h2 id="rm-decision-title" className="text-lg font-semibold text-slate-900 dark:text-white">{decisionAction === 'accept' ? 'Valider la recommandation' : decisionAction === 'modify' ? 'Appliquer un autre tarif' : 'Rejeter la recommandation'}</h2><p className="mt-1 text-xs text-slate-500">{fmtDayLong(decisionTarget.stay_date)} · {decisionTarget.room_type_name} · {decisionTarget.rate_plan_name ?? decisionTarget.rate_plan_code}</p></div><button type="button" onClick={() => setDecisionTarget(null)} aria-label="Fermer" className="rounded-lg p-2 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"><XCircle size={18} /></button></div>
          <p className="mt-3 rounded-lg bg-slate-50 p-3 text-sm tabular-nums text-slate-700 dark:bg-slate-800 dark:text-slate-200">Tarif actuel {money(decisionTarget.current_bar, decisionTarget.currency)} · proposé {money(decisionTarget.suggested_bar, decisionTarget.currency)} ({fmtSignedPct(Number(decisionTarget.delta_pct))})</p>
          {decisionAction !== 'reject' && <label className="mt-4 block"><span className="text-xs font-semibold text-slate-600 dark:text-slate-300">Tarif retenu ({decisionTarget.currency})</span><input type="number" min="0.01" step="0.01" value={appliedRate} onChange={(event) => setAppliedRate(event.target.value)} readOnly={decisionAction === 'accept'} className="mt-1 w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 read-only:bg-slate-50 dark:border-slate-700 dark:bg-slate-950 dark:text-white" /></label>}
          <label className="mt-4 block"><span className="text-xs font-semibold text-slate-600 dark:text-slate-300">Motif {decisionAction !== 'accept' ? '(obligatoire)' : '(facultatif)'}</span><textarea value={reasonText} onChange={(event) => setReasonText(event.target.value)} rows={3} className="mt-1 w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-white" placeholder={decisionAction === 'reject' ? 'Ex. : groupe en option non visible dans le PMS' : 'Expliquez votre choix…'} /></label>
          {error && <p role="alert" className="mt-3 text-xs font-medium text-rose-700 dark:text-rose-300">{error}</p>}
          <p className="mt-3 text-xs text-slate-500">La décision est enregistrée et auditée. Elle ne publie pas le tarif sur le PMS, le channel manager ni un canal de distribution.</p>
          <div className="mt-4 flex justify-end gap-2"><button type="button" onClick={() => setDecisionTarget(null)} disabled={savingDecision} className={buttonClass.secondary}>Annuler</button><button type="button" onClick={() => void confirmDecision()} disabled={savingDecision} className={buttonClass.primary}>{savingDecision ? 'Enregistrement…' : 'Confirmer'}</button></div>
        </div>
      </div>}

      {batchOpen && <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4" role="presentation">
        <div role="dialog" aria-modal="true" aria-labelledby="rm-batch-title" className="w-full max-w-lg rounded-2xl bg-white p-5 shadow-2xl dark:bg-slate-900">
          <h2 id="rm-batch-title" className="text-lg font-semibold text-slate-900 dark:text-white">Valider {selectedRows.length} proposition(s)</h2>
          <ul className="mt-3 max-h-56 space-y-1 overflow-auto rounded-lg bg-slate-50 p-3 text-xs tabular-nums text-slate-700 dark:bg-slate-800 dark:text-slate-200">
            {selectedRows.map((r) => <li key={r.id} className="flex justify-between gap-3"><span>{fmtDay(r.stay_date)} · {r.room_type_name}</span><span>{money(r.current_bar, r.currency)} → {money(r.suggested_bar, r.currency)}</span></li>)}
          </ul>
          <p className="mt-3 text-xs text-slate-500">Chaque proposition reçoit sa propre décision auditée, au tarif proposé par le moteur. Rien n’est publié sur le PMS ni sur un canal.</p>
          {batchProgress && <p className="mt-3 text-xs font-medium text-slate-700 dark:text-slate-200">{batchProgress.done} / {selectedRows.length} traitée(s){batchProgress.failed.length ? ` · ${batchProgress.failed.length} échec(s)` : ''}</p>}
          {batchProgress?.failed.length ? <ul className="mt-2 space-y-1 text-xs text-rose-700 dark:text-rose-300">{batchProgress.failed.map((f) => <li key={f}>{f}</li>)}</ul> : null}
          <div className="mt-4 flex justify-end gap-2"><button type="button" onClick={() => { setBatchOpen(false); setBatchProgress(null); }} className={buttonClass.secondary}>Fermer</button><button type="button" onClick={() => void confirmBatch()} disabled={!!batchProgress && batchProgress.done < selectedRows.length} className={buttonClass.primary}>{batchProgress && batchProgress.done < selectedRows.length ? 'Validation…' : 'Valider la sélection'}</button></div>
        </div>
      </div>}
    </section>
  );
};

function Segmented<T extends string>({ value, onChange, options, label }: { value: T; onChange: (v: T) => void; options: Array<[T, string]>; label: string }) {
  return (
    <div role="group" aria-label={label} className="inline-flex rounded-xl bg-slate-100 p-0.5 dark:bg-slate-800">
      {options.map(([v, text]) => <button key={v} type="button" aria-pressed={value === v} onClick={() => onChange(v)} className={cx('rounded-[10px] px-3 py-1.5 text-xs font-medium transition', value === v ? 'bg-white text-slate-900 shadow-sm dark:bg-slate-950 dark:text-white' : 'text-slate-600 hover:text-slate-900 dark:text-slate-300')}>{text}</button>)}
    </div>
  );
}

const IconAction: React.FC<{ label: string; tone: 'positive' | 'negative' | 'neutral'; disabled?: boolean; onClick: () => void; children: React.ReactNode }> = ({ label, tone, disabled, onClick, children }) => (
  <button type="button" title={disabled ? `${label} : impossible tant que les données sont insuffisantes` : label} aria-label={label} disabled={disabled} onClick={onClick}
    className={cx('flex h-8 w-8 items-center justify-center rounded-lg border transition disabled:cursor-not-allowed disabled:opacity-30',
      tone === 'positive' ? 'border-emerald-600 bg-emerald-600 text-white hover:bg-emerald-700' : tone === 'negative' ? 'border-rose-200 text-rose-700 hover:bg-rose-50 dark:border-rose-900 dark:text-rose-300' : 'border-slate-200 text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200')}>
    {children}
  </button>
);

/** « Pourquoi ? » : raisons du moteur et signaux, en clair ; le détail technique reste accessible pour l'audit. */
const WhyPanel: React.FC<{ row: RecommendationRow }> = ({ row }) => {
  const { used, missing } = describeSignals(row.evidence);
  const reasons: string[] = Array.isArray(row.evidence?.reasons) ? row.evidence!.reasons : [];
  const guard = row.evidence?.guardrails as { floor?: number; ceiling?: number; maxChangePct?: number } | undefined;
  // v3.5 : ce que le moteur ne sait pas (maturité, inconnues), affiché tel que le moteur le déclare.
  const knowledge = row.evidence?.knowledge as { maturity?: string; unknowns?: string[] } | undefined;
  const maturityLabel = knowledge?.maturity === 'cold_start' ? 'Moteur non calibré (démarrage sans historique)'
    : knowledge?.maturity === 'partially_calibrated' ? 'Moteur partiellement calibré' : knowledge?.maturity === 'calibrated' ? 'Moteur calibré' : null;
  return (
    <div className="grid gap-4 rounded-xl border border-slate-200 bg-slate-50/70 p-4 text-xs text-slate-700 md:grid-cols-3 dark:border-slate-700 dark:bg-slate-800/40 dark:text-slate-200">
      <div>
        <p className="font-semibold text-slate-900 dark:text-white">{strategyLabel(row.strategy_code)}</p>
        <p className="mt-1 leading-relaxed text-slate-600 dark:text-slate-300">{humanizeEngineText(row.explanation)}</p>
        {guard && <p className="mt-2 text-[11px] text-slate-500">Garde-fous : plancher {money(guard.floor ?? null, row.currency)}, plafond {money(guard.ceiling ?? null, row.currency)}, variation maximale {guard.maxChangePct ?? '—'} %.</p>}
        {maturityLabel && (
          <div className="mt-3 rounded-lg border border-amber-200 bg-amber-50/70 p-2 text-[11px] text-amber-900 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
            <p className="font-semibold">{maturityLabel} : ce que le moteur ne sait pas</p>
            {knowledge?.unknowns?.length ? <ul className="mt-1 list-disc space-y-0.5 pl-4">{knowledge.unknowns.map((u) => <li key={u}>{u}</li>)}</ul> : null}
          </div>
        )}
      </div>
      <div>
        <p className="font-semibold text-slate-900 dark:text-white">Ce que le moteur a observé</p>
        {reasons.length ? <ul className="mt-1 list-disc space-y-0.5 pl-4">{reasons.map((r) => <li key={r}>{r}</li>)}</ul> : <p className="mt-1 text-slate-500">Aucune observation exploitable.</p>}
      </div>
      <div>
        <p className="font-semibold text-slate-900 dark:text-white">Signaux</p>
        <ul className="mt-1 space-y-1">
          {used.map((s) => <li key={s.key} className="flex items-center justify-between gap-2"><span>{s.label}</span><span className="tabular-nums text-slate-500">{s.score}/100 · poids {s.weight}</span></li>)}
          {missing.map((s) => <li key={s.key} className="text-slate-500"><span className="font-medium text-amber-700 dark:text-amber-300">{s.label} manquant</span> : {s.reason}</li>)}
        </ul>
        <details className="mt-3"><summary className="cursor-pointer text-[11px] font-semibold text-violet-700 dark:text-violet-300">Détail technique (audit)</summary><pre className="mt-1 max-h-64 overflow-auto whitespace-pre-wrap rounded-lg bg-white p-2 text-[10px] text-slate-600 dark:bg-slate-950 dark:text-slate-300">{JSON.stringify(row.evidence ?? {}, null, 2)}</pre></details>
      </div>
    </div>
  );
};
