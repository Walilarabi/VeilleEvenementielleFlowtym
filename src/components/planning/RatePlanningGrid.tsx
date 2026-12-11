import React, { useMemo, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  ChevronDown, ChevronRight, Lock, Sparkles, Layers, X, History, Save, AlertTriangle, Info, Wand2,
} from 'lucide-react';
import {
  buildInventoryCells, inventoryCellKey, plansForRoomType, rateCellKey, type RateCell,
} from '../../domain/ratePlanningGrid';
import { planBulkEdit, planCellEdit, type PlanFailure, type PlannedEntry } from '../../domain/planningEdits';
import { expandDates, formulaLabel, type BulkMode } from '../../domain/tariffRules';
import {
  loadCellHistory, saveRateEntries, type PlanningAuditRow, type PlanningData, type StoredRule,
} from '../../services/ratePlanningRepository';
import {
  AVAILABILITY_LABEL, DERIVATION_FAILURE_LABEL, NATURE_BADGE, NATURE_LABEL, ORIGIN_LABEL, buttonPrimary, buttonSecondary,
  cardClass, compactRate, dayHeader, formatDateLong, formatDateTime, formatMoney, inputClass, parseOptionalInt, parseOptionalNumber,
} from './planningUi';

interface Props {
  supabase: SupabaseClient;
  hotelId: string;
  currency: string;
  data: PlanningData;
  rateCells: Map<string, RateCell>;
  dates: string[];
  canEdit: boolean;
  onSaved: () => Promise<void> | void;
  onShowToast: (msg: string) => void;
}

const WEEKDAYS = [
  { v: 1, l: 'L' }, { v: 2, l: 'M' }, { v: 3, l: 'M' }, { v: 4, l: 'J' }, { v: 5, l: 'V' }, { v: 6, l: 'S' }, { v: 0, l: 'D' },
];

function describeFailures(failures: PlanFailure[], data: PlanningData): string {
  const plan = (id: string) => data.ratePlans.find((p) => p.id === id)?.code ?? id;
  const sample = failures.slice(0, 4).map((f) => `${plan(f.ratePlanId)} le ${f.stayDate} (${DERIVATION_FAILURE_LABEL[f.reason]}${f.rate !== null ? ` : ${compactRate(f.rate)}` : ''})`);
  return `${failures.length} plan(s) dérivé(s) hors limites : ${sample.join(', ')}${failures.length > 4 ? '…' : ''}`;
}

export const RatePlanningGrid: React.FC<Props> = ({ supabase, hotelId, currency, data, rateCells, dates, canEdit, onSaved, onShowToast }) => {
  const rules = useMemo<StoredRule[]>(() => [...data.rules.values()], [data.rules]);
  const rulesById = useMemo(() => new Map(rules.map((r) => [r.ratePlanId, r] as const)), [rules]);
  const inventoryCells = useMemo(
    () => buildInventoryCells({ roomTypes: data.roomTypes, dates, snapshots: data.snapshots, overrides: data.overrides }),
    [data.roomTypes, data.snapshots, data.overrides, dates],
  );

  const [filterRoom, setFilterRoom] = useState<string>('all');
  const [filterPlan, setFilterPlan] = useState<string>('all');
  const [showInactive, setShowInactive] = useState(false);
  const [cascade, setCascade] = useState(true);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [inline, setInline] = useState<{ key: string; value: string } | null>(null);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [lastFailure, setLastFailure] = useState<string | null>(null);
  const [bulkOpen, setBulkOpen] = useState(false);

  const visibleRooms = data.roomTypes.filter((r) => (showInactive || r.isActive) && (filterRoom === 'all' || r.id === filterRoom));
  const plansFor = (roomTypeId: string) => plansForRoomType(data.ratePlans, roomTypeId)
    .filter((p) => (showInactive || p.isActive) && (filterPlan === 'all' || p.id === filterPlan))
    .sort((a, b) => {
      const order = { reference: 0, derived: 1, independent: 2 } as const;
      const na = rulesById.get(a.id)?.planNature ?? 'independent';
      const nb = rulesById.get(b.id)?.planNature ?? 'independent';
      return order[na] - order[nb] || a.code.localeCompare(b.code);
    });

  const persist = async (entries: PlannedEntry[], reason: string | null, label: string) => {
    if (!entries.length) { onShowToast('Aucune modification à enregistrer.'); return false; }
    setSaving(true);
    try {
      await saveRateEntries(supabase, hotelId, entries, reason);
      onShowToast(`${label} : ${entries.length} cellule(s) enregistrée(s) dans Flowtym. Rien n'a été transmis au PMS ni au channel manager.`);
      await onSaved();
      return true;
    } catch (e) {
      onShowToast(e instanceof Error ? e.message : String(e));
      return false;
    } finally {
      setSaving(false);
    }
  };

  const committingRef = React.useRef<string | null>(null);
  const commitInline = async () => {
    // Entrée puis perte de focus déclenchent deux appels : un seul enregistrement par saisie.
    if (!inline || committingRef.current === inline.key) return;
    committingRef.current = inline.key;
    const cell = rateCells.get(inline.key);
    const parsed = parseOptionalNumber(inline.value);
    setInline(null);
    try {
    if (!cell || parsed === 'invalid' || (parsed !== null && parsed <= 0)) {
      if (parsed === 'invalid' || (parsed !== null && parsed <= 0)) onShowToast('Tarif invalide : saisissez un montant positif.');
      return;
    }
    if (!cell.entry && parsed === null) return;
    if (cell.entry && parsed === cell.entry.rateAmount) return;
    const plan = planCellEdit({ cell, rateAmount: parsed, cascade, rules, cells: rateCells });
    if (plan.failures.length) {
      const msg = describeFailures(plan.failures, data);
      setLastFailure(`${msg}. Rien n'a été enregistré : ajustez le tarif, les bornes du plan, ou désactivez la propagation.`);
      return;
    }
    setLastFailure(null);
    await persist(plan.entries, null, 'Tarif');
    } finally {
      committingRef.current = null;
    }
  };

  const selectedCell = selectedKey ? rateCells.get(selectedKey) ?? null : null;

  return (
    <div className="space-y-4">
      {/* Barre d'outils */}
      <div className={`${cardClass} p-3 flex flex-wrap items-center gap-2 text-xs`}>
        <select value={filterRoom} onChange={(e) => setFilterRoom(e.target.value)} className={`${inputClass} !w-auto`} aria-label="Filtrer par typologie">
          <option value="all">Toutes les typologies</option>
          {data.roomTypes.map((r) => <option key={r.id} value={r.id}>{r.code} — {r.name}</option>)}
        </select>
        <select value={filterPlan} onChange={(e) => setFilterPlan(e.target.value)} className={`${inputClass} !w-auto`} aria-label="Filtrer par plan tarifaire">
          <option value="all">Tous les plans</option>
          {data.ratePlans.map((p) => <option key={p.id} value={p.id}>{p.code} — {p.name}</option>)}
        </select>
        <label className="inline-flex items-center gap-1.5 px-2 text-slate-600 dark:text-slate-300 cursor-pointer">
          <input type="checkbox" checked={showInactive} onChange={(e) => setShowInactive(e.target.checked)} className="accent-violet-600" />
          Inclure les éléments inactifs
        </label>
        <label className="inline-flex items-center gap-1.5 px-2 text-slate-600 dark:text-slate-300 cursor-pointer" title="Un changement sur un plan de référence recalcule ses plans dérivés actifs (même typologie, même date).">
          <input type="checkbox" checked={cascade} onChange={(e) => setCascade(e.target.checked)} className="accent-violet-600" />
          Propager aux plans dérivés
        </label>
        <div className="flex-1" />
        {canEdit && (
          <button type="button" onClick={() => setBulkOpen(true)} className={buttonPrimary} disabled={saving}>
            <Layers className="w-3.5 h-3.5" /> Modification en masse
          </button>
        )}
      </div>

      {lastFailure && (
        <div role="alert" className="rounded-2xl border border-rose-200 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/40 px-4 py-3 text-xs text-rose-800 dark:text-rose-200 flex items-start gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
          <span className="flex-1">{lastFailure}</span>
          <button type="button" onClick={() => setLastFailure(null)} aria-label="Fermer" className="cursor-pointer"><X className="w-4 h-4" /></button>
        </div>
      )}

      {/* Légende */}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 px-1 text-[11px] text-slate-500 dark:text-slate-400">
        <span className="inline-flex items-center gap-1.5"><span className="font-bold text-slate-900 dark:text-slate-100">182</span> Tarif planifié dans Flowtym</span>
        <span className="inline-flex items-center gap-1.5"><span className="italic text-slate-400">175</span> Dernier tarif observé dans l'import PMS</span>
        <span className="inline-flex items-center gap-1.5"><span className="w-1.5 h-1.5 rounded-full bg-violet-500" /> Recommandation en attente</span>
        <span className="inline-flex items-center gap-1.5"><span className="px-1 rounded bg-amber-100 dark:bg-amber-900/50 text-amber-700 dark:text-amber-300 font-semibold">±</span> Écart Flowtym / PMS</span>
        <span className="inline-flex items-center gap-1.5"><Lock className="w-3 h-3" /> Fermé à la vente</span>
        {canEdit ? <span>Double-clic pour saisir, clic pour le détail.</span> : <span>Lecture seule : droits Revenue Manager requis pour modifier.</span>}
      </div>

      <div className="flex flex-col 2xl:flex-row gap-4 items-start">
      {/* Grille */}
      <div className={`${cardClass} overflow-hidden w-full min-w-0 flex-1`}>
        <div className="overflow-auto max-h-[70vh]">
          <table className="min-w-full border-separate border-spacing-0 text-xs">
            <thead className="sticky top-0 z-20">
              <tr className="bg-slate-50 dark:bg-slate-900">
                <th className="sticky left-0 z-30 bg-slate-50 dark:bg-slate-900 border-b border-r border-slate-200 dark:border-slate-800 px-4 py-2.5 text-left text-[11px] font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wide min-w-[240px]">
                  Typologie · plan
                </th>
                {dates.map((d) => {
                  const h = dayHeader(d);
                  return (
                    <th key={d} className={`border-b border-r border-slate-200 dark:border-slate-800 px-1.5 py-2 text-center min-w-[64px] ${h.isWeekend ? 'bg-violet-50/70 dark:bg-violet-950/30' : 'bg-slate-50 dark:bg-slate-900'}`}>
                      <div className="text-[10px] font-medium text-slate-400 uppercase">{h.weekday}</div>
                      <div className="text-sm font-bold text-slate-900 dark:text-slate-100 tabular-nums leading-tight">{h.day}</div>
                      <div className="text-[10px] text-slate-400">{h.month}</div>
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody>
              {visibleRooms.map((room) => {
                const isCollapsed = !!collapsed[room.id];
                const roomPlans = plansFor(room.id);
                return (
                  <React.Fragment key={room.id}>
                    <tr className="bg-slate-50/60 dark:bg-slate-800/40">
                      <td className="sticky left-0 z-10 bg-slate-50 dark:bg-slate-800 border-b border-r border-slate-200 dark:border-slate-800 px-4 py-2.5">
                        <button type="button" onClick={() => setCollapsed((p) => ({ ...p, [room.id]: !p[room.id] }))} className="flex items-center gap-2 text-left cursor-pointer group">
                          {isCollapsed ? <ChevronRight className="w-4 h-4 text-slate-400" /> : <ChevronDown className="w-4 h-4 text-slate-400" />}
                          <span className="text-xs font-bold text-slate-900 dark:text-slate-100">{room.name}</span>
                          <span className="text-[11px] text-slate-500 dark:text-slate-400">
                            {room.code} · {room.roomsCount !== null ? `${room.roomsCount} ch.` : 'parc non renseigné'}{!room.isActive ? ' · inactive' : ''}
                          </span>
                        </button>
                      </td>
                      {dates.map((d) => {
                        const inv = inventoryCells.get(inventoryCellKey(room.id, d));
                        const remaining = inv?.remaining ?? null;
                        return (
                          <td key={d} title="Reste à vendre (inventaire importé ou ajusté)" className="border-b border-r border-slate-100 dark:border-slate-800/80 px-1 py-2 text-center">
                            <span className={`text-[11px] font-semibold tabular-nums ${remaining === null ? 'text-slate-300 dark:text-slate-600' : remaining <= 0 ? 'text-rose-600 dark:text-rose-400' : 'text-slate-500 dark:text-slate-400'}`}>
                              {remaining === null ? '·' : remaining}
                            </span>
                          </td>
                        );
                      })}
                    </tr>
                    {!isCollapsed && roomPlans.length === 0 && (
                      <tr><td colSpan={1 + dates.length} className="px-4 py-3 text-[11px] text-slate-400 border-b border-slate-100 dark:border-slate-800">Aucun plan tarifaire applicable à cette typologie.</td></tr>
                    )}
                    {!isCollapsed && roomPlans.map((plan) => {
                      const rule = rulesById.get(plan.id);
                      const nature = rule?.planNature ?? 'independent';
                      return (
                        <tr key={plan.id} className="hover:bg-slate-50/40 dark:hover:bg-slate-800/20">
                          <td className="sticky left-0 z-10 bg-white dark:bg-slate-900 border-b border-r border-slate-200 dark:border-slate-800 px-4 py-2">
                            <div className="flex items-center gap-2 min-w-0" title={rule ? formulaLabel(rule, rulesById) : ''}>
                              <span className={`px-1.5 py-0.5 rounded border text-[10px] font-bold shrink-0 ${NATURE_BADGE[nature]}`}>{plan.code}</span>
                              <span className="text-xs font-medium text-slate-800 dark:text-slate-200 truncate">{plan.name}</span>
                              {nature === 'derived' && rule && (
                                <span className="text-[10px] text-slate-400 truncate">{formulaLabel(rule, rulesById)}</span>
                              )}
                            </div>
                          </td>
                          {dates.map((d) => {
                            const key = rateCellKey(room.id, plan.id, d);
                            const cell = rateCells.get(key);
                            if (!cell) return <td key={d} className="border-b border-r border-slate-100 dark:border-slate-800/70 text-center text-slate-300">—</td>;
                            const isEditing = inline?.key === key;
                            const closed = cell.entry?.stopSell;
                            const divergent = cell.deltaVsPms !== null && cell.deltaVsPms !== 0;
                            let bg = 'bg-white dark:bg-slate-900';
                            if (closed) bg = 'bg-slate-100 dark:bg-slate-800/80';
                            else if (cell.entry?.origin === 'derived') bg = 'bg-slate-50/50 dark:bg-slate-900';
                            else if (cell.entry) bg = 'bg-violet-50/40 dark:bg-violet-950/20';
                            return (
                              <td
                                key={d}
                                onClick={() => setSelectedKey(key)}
                                onDoubleClick={() => canEdit && setInline({ key, value: cell.entry?.rateAmount != null ? String(cell.entry.rateAmount) : cell.displayedRate != null ? String(cell.displayedRate) : '' })}
                                className={`group relative border-b border-r border-slate-100 dark:border-slate-800/80 px-1 py-2 text-center cursor-pointer transition-colors ${bg} ${selectedKey === key ? 'ring-2 ring-inset ring-violet-600' : 'hover:bg-slate-50 dark:hover:bg-slate-800/60'}`}
                                title={`${room.code} · ${plan.code} · ${d}`}
                              >
                                {cell.recommendation && <span className="absolute top-1 right-1 w-1.5 h-1.5 rounded-full bg-violet-500" />}
                                {isEditing ? (
                                  <input
                                    autoFocus
                                    inputMode="decimal"
                                    value={inline.value}
                                    onChange={(e) => setInline({ key, value: e.target.value })}
                                    onClick={(e) => e.stopPropagation()}
                                    onBlur={() => void commitInline()}
                                    onKeyDown={(e) => {
                                      if (e.key === 'Enter') { e.preventDefault(); void commitInline(); }
                                      else if (e.key === 'Escape') setInline(null);
                                    }}
                                    aria-label={`Tarif ${room.code} ${plan.code} ${d}`}
                                    className="w-14 px-1 py-0.5 text-center text-xs font-bold rounded border border-violet-500 bg-white dark:bg-slate-900 tabular-nums"
                                  />
                                ) : (
                                  <div className="flex flex-col items-center leading-tight">
                                    <span className={`tabular-nums ${cell.displayedSource === 'flowtym' ? 'font-bold text-slate-900 dark:text-slate-100' : cell.displayedSource === 'pms' ? 'italic text-slate-400' : 'text-slate-300 dark:text-slate-600'}`}>
                                      {closed ? <Lock className="w-3 h-3 inline -mt-0.5 mr-0.5" /> : null}
                                      {cell.displayedRate === null && cell.observation && cell.observation.availabilityStatus !== 'available'
                                        ? <span className="text-[10px] not-italic text-slate-400">{(AVAILABILITY_LABEL[cell.observation.availabilityStatus] ?? cell.observation.availabilityStatus).toLowerCase()}</span>
                                        : compactRate(cell.displayedRate)}
                                    </span>
                                    {divergent && (
                                      <span className="mt-0.5 px-1 rounded bg-amber-100 dark:bg-amber-900/50 text-[9px] font-semibold text-amber-700 dark:text-amber-300 tabular-nums">
                                        {cell.deltaVsPms! > 0 ? '+' : ''}{compactRate(cell.deltaVsPms)}
                                      </span>
                                    )}
                                    {cell.entry?.minStay && cell.entry.minStay > 1 ? <span className="text-[9px] text-slate-400">min {cell.entry.minStay}</span> : null}
                                  </div>
                                )}
                              </td>
                            );
                          })}
                        </tr>
                      );
                    })}
                  </React.Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {selectedCell && (
        <CellDrawer
          key={`${selectedCell.key}-${selectedCell.entry?.version ?? 0}`}
          supabase={supabase}
          hotelId={hotelId}
          currency={currency}
          cell={selectedCell}
          data={data}
          rules={rules}
          rateCells={rateCells}
          cascade={cascade}
          canEdit={canEdit}
          saving={saving}
          onClose={() => setSelectedKey(null)}
          onPersist={persist}
        />
      )}
      {!selectedCell && (
        // Colonne d'inspection réservée sur grand écran : la grille ne bouge pas à la sélection.
        <aside className={`${cardClass} hidden 2xl:flex w-[400px] shrink-0 sticky top-4 p-5 text-xs text-slate-400 flex-col gap-2`} aria-label="Détail de la cellule">
          <span className="font-bold text-slate-600 dark:text-slate-300">Détail de la cellule</span>
          <span>Cliquez sur une cellule pour voir le tarif Flowtym, la dernière observation PMS, la recommandation éventuelle et l'historique des modifications.</span>
        </aside>
      )}
      </div>

      {bulkOpen && (
        <BulkModal
          data={data}
          dates={dates}
          rules={rules}
          rateCells={rateCells}
          saving={saving}
          onClose={() => setBulkOpen(false)}
          onPersist={async (entries, reason) => {
            const ok = await persist(entries, reason, 'Modification en masse');
            if (ok) setBulkOpen(false);
          }}
        />
      )}
    </div>
  );
};

// ---------------------------------------------------------------------------
// Détail d'une cellule
// ---------------------------------------------------------------------------
const CellDrawer: React.FC<{
  supabase: SupabaseClient; hotelId: string; currency: string; cell: RateCell; data: PlanningData; rules: StoredRule[];
  rateCells: Map<string, RateCell>; cascade: boolean; canEdit: boolean; saving: boolean;
  onClose: () => void; onPersist: (entries: PlannedEntry[], reason: string | null, label: string) => Promise<boolean>;
}> = ({ supabase, hotelId, currency, cell, data, rules, rateCells, cascade, canEdit, saving, onClose, onPersist }) => {
  const room = data.roomTypes.find((r) => r.id === cell.roomTypeId);
  const plan = data.ratePlans.find((p) => p.id === cell.ratePlanId);
  const rule = rules.find((r) => r.ratePlanId === cell.ratePlanId);
  const [rate, setRate] = useState(cell.entry?.rateAmount != null ? String(cell.entry.rateAmount) : '');
  const [minStay, setMinStay] = useState(cell.entry?.minStay != null ? String(cell.entry.minStay) : '');
  const [maxStay, setMaxStay] = useState(cell.entry?.maxStay != null ? String(cell.entry.maxStay) : '');
  const [cta, setCta] = useState(cell.entry?.closedToArrival ?? false);
  const [ctd, setCtd] = useState(cell.entry?.closedToDeparture ?? false);
  const [stopSell, setStopSell] = useState(cell.entry?.stopSell ?? false);
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [history, setHistory] = useState<PlanningAuditRow[] | null>(null);
  const [historyError, setHistoryError] = useState<string | null>(null);

  React.useEffect(() => {
    let active = true;
    loadCellHistory(supabase, hotelId, { entityType: 'rate', roomTypeId: cell.roomTypeId, ratePlanId: cell.ratePlanId, stayDate: cell.stayDate })
      .then((rows) => { if (active) setHistory(rows); })
      .catch((e) => { if (active) setHistoryError(e instanceof Error ? e.message : String(e)); });
    return () => { active = false; };
  }, [supabase, hotelId, cell.roomTypeId, cell.ratePlanId, cell.stayDate, cell.entry?.version]);

  const save = async () => {
    const r = parseOptionalNumber(rate);
    const mn = parseOptionalInt(minStay);
    const mx = parseOptionalInt(maxStay);
    if (r === 'invalid' || (r !== null && r <= 0)) return setError('Tarif invalide.');
    if (mn === 'invalid' || (mn !== null && (mn < 1 || mn > 60))) return setError('Durée minimale : entier entre 1 et 60.');
    if (mx === 'invalid' || (mx !== null && (mx < 1 || mx > 365))) return setError('Durée maximale : entier entre 1 et 365.');
    if (mn !== null && mx !== null && mn > mx) return setError('La durée minimale dépasse la durée maximale.');
    const planned = planCellEdit({
      cell, rateAmount: r, cascade, rules, cells: rateCells,
      restrictions: { minStay: mn, maxStay: mx, closedToArrival: cta, closedToDeparture: ctd, stopSell },
    });
    if (planned.failures.length) return setError(`${describeFailures(planned.failures, data)}. Rien n'a été enregistré.`);
    setError(null);
    await onPersist(planned.entries, reason.trim() || null, 'Cellule');
  };

  return (
    <aside className={`${cardClass} w-full 2xl:w-[400px] shrink-0 2xl:sticky 2xl:top-4 2xl:max-h-[78vh] overflow-y-auto p-5 space-y-5`} aria-label="Détail de la cellule">
        <div className="flex items-start justify-between gap-3">
          <div>
            <div className="text-[11px] font-semibold text-slate-500 uppercase tracking-wide">{formatDateLong(cell.stayDate)}</div>
            <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">{room?.name} · {plan?.code}</h3>
            {rule && <div className="text-[11px] text-slate-500">{NATURE_LABEL[rule.planNature]} · {formulaLabel(rule, new Map(rules.map((x) => [x.ratePlanId, x])))}</div>}
          </div>
          <button type="button" onClick={onClose} aria-label="Fermer" className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"><X className="w-4 h-4" /></button>
        </div>

        <section className="grid grid-cols-2 gap-3 text-xs">
          <div className="rounded-xl border border-violet-200 dark:border-violet-900 bg-violet-50/50 dark:bg-violet-950/20 p-3">
            <div className="text-[10px] font-bold text-violet-700 dark:text-violet-300 uppercase">Planning Flowtym</div>
            <div className="text-lg font-bold text-slate-900 dark:text-slate-100 tabular-nums">{formatMoney(cell.entry?.rateAmount ?? null, currency)}</div>
            <div className="text-[10px] text-slate-500">{cell.entry ? `${ORIGIN_LABEL[cell.entry.origin] ?? cell.entry.origin} · v${cell.entry.version} · ${formatDateTime(cell.entry.updatedAt)}` : 'Aucune saisie'}</div>
          </div>
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-3">
            <div className="text-[10px] font-bold text-slate-500 uppercase">Import PMS</div>
            <div className="text-lg font-bold text-slate-500 tabular-nums">
              {cell.observation ? (cell.observation.availabilityStatus === 'available' ? formatMoney(cell.observation.rateAmount, currency) : AVAILABILITY_LABEL[cell.observation.availabilityStatus] ?? cell.observation.availabilityStatus) : '—'}
            </div>
            <div className="text-[10px] text-slate-500">{cell.observation ? `${cell.observation.sourceSystem} · snapshot ${formatDateTime(cell.observation.snapshotAt)}` : 'Aucune observation importée'}</div>
          </div>
        </section>

        {cell.recommendation && (
          <section className="rounded-xl border border-violet-200 dark:border-violet-900 p-3 text-xs space-y-1">
            <div className="flex items-center gap-1.5 font-bold text-violet-700 dark:text-violet-300"><Sparkles className="w-3.5 h-3.5" /> Recommandation en attente</div>
            <div className="text-slate-700 dark:text-slate-200">
              Suggéré : <strong className="tabular-nums">{formatMoney(cell.recommendation.suggestedRate, currency)}</strong>
              {cell.recommendation.confidenceScore !== null && <> · confiance {cell.recommendation.confidenceScore}/100</>}
              {' '}· qualité des données : {cell.recommendation.dataQualityStatus}
            </div>
            {cell.recommendation.explanation && <p className="text-slate-500">{cell.recommendation.explanation}</p>}
            <p className="text-[11px] text-slate-500">La décision (accepter, modifier, refuser) se prend dans le Centre de décision RM, qui l'historise.</p>
          </section>
        )}

        <section className="space-y-3">
          <h4 className="text-xs font-bold text-slate-900 dark:text-slate-100">Tarif et restrictions</h4>
          <div className="grid grid-cols-3 gap-2">
            <label className="text-[11px] text-slate-500 col-span-1">Tarif ({currency})
              <input className={inputClass} inputMode="decimal" value={rate} onChange={(e) => setRate(e.target.value)} disabled={!canEdit} placeholder="—" />
            </label>
            <label className="text-[11px] text-slate-500">Durée min.
              <input className={inputClass} inputMode="numeric" value={minStay} onChange={(e) => setMinStay(e.target.value)} disabled={!canEdit} placeholder="—" />
            </label>
            <label className="text-[11px] text-slate-500">Durée max.
              <input className={inputClass} inputMode="numeric" value={maxStay} onChange={(e) => setMaxStay(e.target.value)} disabled={!canEdit} placeholder="—" />
            </label>
          </div>
          <div className="flex flex-wrap gap-3 text-xs text-slate-700 dark:text-slate-200">
            <label className="inline-flex items-center gap-1.5"><input type="checkbox" className="accent-violet-600" checked={cta} onChange={(e) => setCta(e.target.checked)} disabled={!canEdit} /> Fermé à l'arrivée (CTA)</label>
            <label className="inline-flex items-center gap-1.5"><input type="checkbox" className="accent-violet-600" checked={ctd} onChange={(e) => setCtd(e.target.checked)} disabled={!canEdit} /> Fermé au départ (CTD)</label>
            <label className="inline-flex items-center gap-1.5"><input type="checkbox" className="accent-violet-600" checked={stopSell} onChange={(e) => setStopSell(e.target.checked)} disabled={!canEdit} /> Fermé à la vente</label>
          </div>
          {canEdit && (
            <>
              <input className={inputClass} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Motif (facultatif, conservé dans l'historique)" maxLength={500} />
              {cascade && rule && <p className="text-[11px] text-slate-500 flex items-start gap-1"><Info className="w-3 h-3 mt-0.5 shrink-0" /> Les plans dérivés actifs de {plan?.code} seront recalculés pour cette date.</p>}
              {error && <p role="alert" className="text-[11px] text-rose-600 dark:text-rose-400">{error}</p>}
              <button type="button" onClick={() => void save()} disabled={saving} className={buttonPrimary}>
                <Save className="w-3.5 h-3.5" /> {saving ? 'Enregistrement…' : 'Enregistrer dans Flowtym'}
              </button>
              <p className="text-[11px] text-slate-400">Enregistré dans Flowtym uniquement : aucun envoi vers le PMS ou le channel manager n'est effectué.</p>
            </>
          )}
        </section>

        <section className="space-y-2">
          <h4 className="text-xs font-bold text-slate-900 dark:text-slate-100 flex items-center gap-1.5"><History className="w-3.5 h-3.5" /> Historique</h4>
          {historyError && <p className="text-[11px] text-rose-600">{historyError}</p>}
          {!historyError && history === null && <p className="text-[11px] text-slate-400">Chargement…</p>}
          {history && history.length === 0 && <p className="text-[11px] text-slate-400">Aucune modification enregistrée.</p>}
          <ul className="space-y-1.5">
            {history?.map((h) => (
              <li key={h.id} className="rounded-lg border border-slate-100 dark:border-slate-800 px-2.5 py-1.5 text-[11px]">
                <div className="flex justify-between gap-2 text-slate-500"><span>{ORIGIN_LABEL[h.origin] ?? h.origin}</span><span>{formatDateTime(h.createdAt)}</span></div>
                <div className="text-slate-800 dark:text-slate-200 tabular-nums">
                  {compactRate((h.before?.rate_amount as number | null | undefined) ?? null)} → <strong>{compactRate((h.after.rate_amount as number | null | undefined) ?? null)}</strong>
                </div>
                {h.reason && <div className="text-slate-500 italic">{h.reason}</div>}
              </li>
            ))}
          </ul>
        </section>
    </aside>
  );
};

// ---------------------------------------------------------------------------
// Modification en masse (limitée à la fenêtre affichée, pour disposer des versions)
// ---------------------------------------------------------------------------
const BulkModal: React.FC<{
  data: PlanningData; dates: string[]; rules: StoredRule[]; rateCells: Map<string, RateCell>; saving: boolean;
  onClose: () => void; onPersist: (entries: PlannedEntry[], reason: string | null) => Promise<void>;
}> = ({ data, dates, rules, rateCells, saving, onClose, onPersist }) => {
  const first = dates[0];
  const last = dates[dates.length - 1];
  const [from, setFrom] = useState(first);
  const [to, setTo] = useState(last);
  const [weekdays, setWeekdays] = useState<number[]>([0, 1, 2, 3, 4, 5, 6]);
  const [roomIds, setRoomIds] = useState<string[]>(data.roomTypes.filter((r) => r.isActive).map((r) => r.id));
  const defaultPlans = rules.filter((r) => r.isActive && r.planNature === 'reference').map((r) => r.ratePlanId);
  const [planIds, setPlanIds] = useState<string[]>(defaultPlans);
  const [mode, setMode] = useState<BulkMode | 'restrictions_only'>('delta_pct');
  const [value, setValue] = useState('5');
  const [minStay, setMinStay] = useState('');
  const [stopSell, setStopSell] = useState<'unchanged' | 'open' | 'closed'>('unchanged');
  const [cascade, setCascade] = useState(true);
  const [reason, setReason] = useState('');

  const parsedValue = parseOptionalNumber(value);
  const parsedMin = parseOptionalInt(minStay);
  const inputError =
    mode !== 'restrictions_only' && (parsedValue === null || parsedValue === 'invalid') ? 'Valeur numérique requise.'
    : parsedMin === 'invalid' || (typeof parsedMin === 'number' && (parsedMin < 1 || parsedMin > 60)) ? 'Durée minimale : entier entre 1 et 60.'
    : from > to ? 'La date de début dépasse la date de fin.'
    : !roomIds.length || !planIds.length ? 'Choisissez au moins une typologie et un plan.'
    : null;

  const preview = useMemo(() => {
    if (inputError) return null;
    return planBulkEdit({
      dates: expandDates(from, to, weekdays), roomTypeIds: roomIds, ratePlanIds: planIds,
      mode, value: typeof parsedValue === 'number' ? parsedValue : 0,
      minStay: minStay.trim() === '' ? 'unchanged' : (parsedMin as number), stopSell, cascade, rules, cells: rateCells,
    });
  }, [inputError, from, to, weekdays, roomIds, planIds, mode, parsedValue, minStay, parsedMin, stopSell, cascade, rules, rateCells]);

  const toggle = (list: string[], id: string) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);
  const tooMany = (preview?.entries.length ?? 0) > 3000;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4" onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-label="Modification en masse" className={`${cardClass} w-full max-w-2xl max-h-[90vh] overflow-y-auto p-5 space-y-4`} onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between">
          <h3 className="text-base font-bold text-slate-900 dark:text-slate-100 flex items-center gap-2"><Wand2 className="w-4 h-4 text-violet-600" /> Modification en masse</h3>
          <button type="button" onClick={onClose} aria-label="Fermer" className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"><X className="w-4 h-4" /></button>
        </div>
        <p className="text-[11px] text-slate-500">Période limitée à la fenêtre affichée ({first} → {last}) pour garantir qu'aucune modification concurrente n'est écrasée. Élargissez l'horizon pour couvrir plus de dates.</p>

        <div className="grid grid-cols-2 gap-3">
          <label className="text-[11px] text-slate-500">Du<input type="date" className={inputClass} min={first} max={last} value={from} onChange={(e) => setFrom(e.target.value)} /></label>
          <label className="text-[11px] text-slate-500">Au<input type="date" className={inputClass} min={first} max={last} value={to} onChange={(e) => setTo(e.target.value)} /></label>
        </div>
        <div className="flex items-center gap-1.5">
          <span className="text-[11px] text-slate-500 mr-1">Jours :</span>
          {WEEKDAYS.map((w) => (
            <button key={w.v} type="button" onClick={() => setWeekdays((p) => (p.includes(w.v) ? p.filter((x) => x !== w.v) : [...p, w.v]))}
              className={`w-7 h-7 rounded-lg text-[11px] font-bold cursor-pointer ${weekdays.includes(w.v) ? 'bg-violet-600 text-white' : 'bg-slate-100 dark:bg-slate-800 text-slate-500'}`}>{w.l}</button>
          ))}
        </div>

        <div className="grid grid-cols-2 gap-3">
          <fieldset className="text-xs space-y-1">
            <legend className="text-[11px] text-slate-500 mb-1">Typologies</legend>
            {data.roomTypes.map((r) => (
              <label key={r.id} className="flex items-center gap-1.5"><input type="checkbox" className="accent-violet-600" checked={roomIds.includes(r.id)} onChange={() => setRoomIds((p) => toggle(p, r.id))} /> {r.code} — {r.name}</label>
            ))}
          </fieldset>
          <fieldset className="text-xs space-y-1">
            <legend className="text-[11px] text-slate-500 mb-1">Plans</legend>
            {data.ratePlans.map((p) => (
              <label key={p.id} className="flex items-center gap-1.5"><input type="checkbox" className="accent-violet-600" checked={planIds.includes(p.id)} onChange={() => setPlanIds((x) => toggle(x, p.id))} /> {p.code} <span className="text-slate-400">({NATURE_LABEL[rules.find((r) => r.ratePlanId === p.id)?.planNature ?? 'independent']})</span></label>
            ))}
          </fieldset>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <label className="text-[11px] text-slate-500">Action
            <select className={inputClass} value={mode} onChange={(e) => setMode(e.target.value as typeof mode)}>
              <option value="delta_pct">Variation en %</option>
              <option value="delta_amount">Variation en montant</option>
              <option value="set">Tarif fixe</option>
              <option value="restrictions_only">Restrictions uniquement (tarifs inchangés)</option>
            </select>
          </label>
          {mode !== 'restrictions_only' && (
            <label className="text-[11px] text-slate-500">Valeur{mode === 'delta_pct' ? ' (%)' : ''}
              <input className={inputClass} inputMode="decimal" value={value} onChange={(e) => setValue(e.target.value)} />
            </label>
          )}
          <label className="text-[11px] text-slate-500">Durée minimale (vide = inchangée)
            <input className={inputClass} inputMode="numeric" value={minStay} onChange={(e) => setMinStay(e.target.value)} />
          </label>
          <label className="text-[11px] text-slate-500">Vente
            <select className={inputClass} value={stopSell} onChange={(e) => setStopSell(e.target.value as typeof stopSell)}>
              <option value="unchanged">Inchangée</option>
              <option value="open">Ouvrir</option>
              <option value="closed">Fermer</option>
            </select>
          </label>
        </div>
        <label className="flex items-center gap-1.5 text-xs text-slate-700 dark:text-slate-200"><input type="checkbox" className="accent-violet-600" checked={cascade} onChange={(e) => setCascade(e.target.checked)} /> Propager aux plans dérivés non sélectionnés</label>
        <input className={inputClass} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Motif (conservé dans l'historique)" maxLength={500} />

        <div className="rounded-xl bg-slate-50 dark:bg-slate-800/60 p-3 text-xs space-y-1">
          {inputError && <p className="text-rose-600">{inputError}</p>}
          {preview && (
            <>
              <p className="text-slate-800 dark:text-slate-100"><strong className="tabular-nums">{preview.entries.length}</strong> cellule(s) seront enregistrées, en une seule transaction.</p>
              {mode !== 'set' && mode !== 'restrictions_only' && <p className="text-slate-500">Base d'une variation : tarif planifié dans Flowtym, sinon dernier tarif PMS importé.</p>}
              {preview.skippedNoBase > 0 && <p className="text-amber-700 dark:text-amber-300">{preview.skippedNoBase} cellule(s) ignorée(s) : aucun tarif de base connu.</p>}
              {preview.failures.length > 0 && <p className="text-rose-600">{describeFailures(preview.failures, data)}. Corrigez avant d'appliquer.</p>}
              {tooMany && <p className="text-rose-600">Plus de 3 000 cellules : réduisez la période ou la sélection.</p>}
            </>
          )}
        </div>

        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className={buttonSecondary}>Annuler</button>
          <button
            type="button"
            className={buttonPrimary}
            disabled={saving || !!inputError || !preview || !preview.entries.length || preview.failures.length > 0 || tooMany}
            onClick={() => preview && void onPersist(preview.entries, reason.trim() || null)}
          >
            <Save className="w-3.5 h-3.5" /> {saving ? 'Enregistrement…' : 'Appliquer dans Flowtym'}
          </button>
        </div>
      </div>
    </div>
  );
};
