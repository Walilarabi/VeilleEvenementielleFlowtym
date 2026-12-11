import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, ClipboardPaste, CopyPlus, Info, Loader2, Plus, RotateCcw, Save } from 'lucide-react';
import { useAuth } from '../../auth/AuthProvider';
import { DATASETS, type DatasetId } from '../../domain/ingestion/datasets';
import { buildImportPreview, type RowIssue } from '../../domain/ingestion/importPreview';
import type { ColumnMapping } from '../../domain/ingestion/columnMapping';
import type { RawSheet } from '../../domain/ingestion/tabularReader';
import { DEFAULT_PARSE_OPTIONS } from '../../domain/ingestion/valueParsers';
import {
  loadBudgetTargets, loadCompetitors, loadLatestCompetitorRates, loadLatestDailyPerformance, loadLatestMarketDemand,
  runIngestion, type IngestionHotel, type Provenance,
} from '../../services/manualIngestionRepository';
import { addDaysIso, buttonPrimary, buttonSecondary, cardClass, datesBetween, dayHeader, inputClass, todayIso } from '../planning/planningUi';
import { sourceLabel } from './ingestionUi';

type Mode = 'daily_performance' | 'competitor_rates' | 'market_demand' | 'budget_targets';
const HORIZONS = [14, 31, 62, 92] as const;
const MONTHS = ['Janvier', 'Février', 'Mars', 'Avril', 'Mai', 'Juin', 'Juillet', 'Août', 'Septembre', 'Octobre', 'Novembre', 'Décembre'];

interface Column { key: string; label: string; hint?: string; width?: string }
interface Cell { value: string; provenance: Provenance | null }
type Grid = Record<string, Record<string, Cell>>;

const MODE_COLUMNS: Record<Exclude<Mode, 'competitor_rates'>, Column[]> = {
  daily_performance: [
    { key: 'total_rooms', label: 'Chambres totales' },
    { key: 'out_of_order_rooms', label: 'Hors service' },
    { key: 'rooms_available', label: 'Chambres restantes' },
    { key: 'rooms_sold', label: 'Chambres vendues' },
    { key: 'room_revenue', label: 'CA hébergement' },
    { key: 'current_bar', label: 'Tarif public affiché' },
  ],
  market_demand: [{ key: 'demand_index', label: 'Indice de demande (0-100)' }],
  budget_targets: [
    { key: 'rooms_sold_target', label: 'Chambres vendues (objectif)' },
    { key: 'occupancy_target_pct', label: 'Occupation (objectif %)' },
    { key: 'adr_target', label: 'ADR (objectif)' },
    { key: 'room_revenue_target', label: 'CA hébergement (objectif)' },
  ],
};

const MODE_LABEL: Record<Mode, string> = {
  daily_performance: 'Performance journalière',
  competitor_rates: 'Tarifs concurrents',
  market_demand: 'Demande du marché',
  budget_targets: 'Objectifs budgétaires',
};

function fmt(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return '';
  return Number.isInteger(v) ? String(v) : String(v).replace('.', ',');
}

interface Props {
  hotel: IngestionHotel;
  canEdit: boolean;
  onSaved: () => void;
  onGoToPlanning?: () => void;
  onShowToast?: (msg: string) => void;
}

export const ManualEntryPanel: React.FC<Props> = ({ hotel, canEdit, onSaved, onGoToPlanning, onShowToast }) => {
  const { supabase, user } = useAuth();
  const [mode, setMode] = useState<Mode>('daily_performance');
  const [start, setStart] = useState(todayIso());
  const [horizon, setHorizon] = useState<(typeof HORIZONS)[number]>(14);
  const [year, setYear] = useState(new Date().getFullYear());
  const [existing, setExisting] = useState<Grid>({});
  const [edits, setEdits] = useState<Record<string, Record<string, string>>>({});
  const [competitors, setCompetitors] = useState<string[]>([]);
  const [newCompetitor, setNewCompetitor] = useState('');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [lastSelected, setLastSelected] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [rowIssues, setRowIssues] = useState<Record<string, RowIssue[]>>({});
  const gridRef = useRef<HTMLDivElement>(null);

  const rows = useMemo(() => {
    if (mode === 'budget_targets') return MONTHS.map((m, i) => ({ id: `${year}-${String(i + 1).padStart(2, '0')}`, label: `${m} ${year}`, weekend: false }));
    return datesBetween(start, horizon).map((d) => { const h = dayHeader(d); return { id: d, label: `${h.weekday} ${h.day} ${h.month}`, weekend: h.isWeekend }; });
  }, [mode, start, horizon, year]);

  const columns: Column[] = useMemo(
    () => (mode === 'competitor_rates' ? competitors.map((name) => ({ key: name, label: name, hint: 'tarif ou « complet »' })) : MODE_COLUMNS[mode]),
    [mode, competitors],
  );

  const load = useCallback(async () => {
    if (!supabase) return;
    setLoading(true);
    setError(null);
    try {
      const grid: Grid = {};
      const put = (rowId: string, key: string, value: string, provenance: Provenance | null) => {
        if (value === '') return;
        (grid[rowId] ??= {})[key] = { value, provenance };
      };
      // Une semaine avant la fenêtre est chargée pour permettre « Recopier la semaine précédente ».
      const from = addDaysIso(start, -7), to = addDaysIso(start, horizon - 1);
      if (mode === 'daily_performance') {
        const m = await loadLatestDailyPerformance(supabase, hotel.id, from, to);
        for (const [d, v] of m) {
          put(d, 'total_rooms', fmt(v.totalRooms), v.provenance); put(d, 'out_of_order_rooms', fmt(v.outOfOrderRooms), v.provenance);
          put(d, 'rooms_available', fmt(v.roomsAvailable), v.provenance); put(d, 'rooms_sold', fmt(v.roomsSold), v.provenance);
          put(d, 'room_revenue', fmt(v.roomRevenue), v.provenance); put(d, 'current_bar', fmt(v.currentBar), v.provenance);
        }
      } else if (mode === 'competitor_rates') {
        const [refs, m] = await Promise.all([loadCompetitors(supabase, hotel.id), loadLatestCompetitorRates(supabase, hotel.id, from, to)]);
        const names = new Map<string, string>();
        for (const r of refs) names.set(r.name.toLowerCase(), r.name);
        for (const key of m.keys()) { const n = key.split('|')[0]; if (!names.has(n)) names.set(n, n); }
        setCompetitors((prev) => { const merged = new Map(names); for (const p of prev) if (!merged.has(p.toLowerCase())) merged.set(p.toLowerCase(), p); return [...merged.values()]; });
        for (const [key, v] of m) {
          const [n, d] = key.split('|');
          const display = names.get(n) ?? n;
          put(d, display, v.status === 'available' ? fmt(v.amount) : v.status === 'sold_out' ? 'complet' : v.status === 'closed' ? 'fermé' : v.status, v.provenance);
        }
      } else if (mode === 'market_demand') {
        const m = await loadLatestMarketDemand(supabase, hotel.id, from, to);
        for (const [d, v] of m) put(d, 'demand_index', fmt(v.demandIndex), v.provenance);
      } else {
        const m = await loadBudgetTargets(supabase, hotel.id, `${year}-01-01`, `${year}-12-01`);
        for (const [p, v] of m) {
          const id = p.slice(0, 7);
          put(id, 'rooms_sold_target', fmt(v.roomsSold), v.provenance); put(id, 'occupancy_target_pct', fmt(v.occupancyPct), v.provenance);
          put(id, 'adr_target', fmt(v.adr), v.provenance); put(id, 'room_revenue_target', fmt(v.roomRevenue), v.provenance);
        }
      }
      setExisting(grid);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [supabase, hotel.id, mode, start, horizon, year]);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => { setEdits({}); setSelected(new Set()); setRowIssues({}); }, [mode, start, horizon, year]);

  const dirtyCount = Object.values(edits).reduce((s, r) => s + Object.keys(r).length, 0);
  const effective = (rowId: string, key: string): string => edits[rowId]?.[key] ?? existing[rowId]?.[key]?.value ?? '';

  const setCell = (rowId: string, key: string, value: string) => {
    setEdits((prev) => {
      const row = { ...(prev[rowId] ?? {}) };
      const original = existing[rowId]?.[key]?.value ?? '';
      if (value === original) delete row[key]; else row[key] = value;
      const next = { ...prev, [rowId]: row };
      if (Object.keys(row).length === 0) delete next[rowId];
      return next;
    });
  };

  const focusCell = (r: number, c: number) => {
    const el = gridRef.current?.querySelector<HTMLInputElement>(`input[data-r="${r}"][data-c="${c}"]`);
    if (el) { el.focus(); el.select(); }
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>, r: number, c: number) => {
    const input = e.currentTarget;
    if (e.key === 'ArrowDown' || e.key === 'Enter') { e.preventDefault(); focusCell(Math.min(rows.length - 1, r + (e.shiftKey && e.key === 'Enter' ? -1 : 1)), c); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); focusCell(Math.max(0, r - 1), c); }
    else if (e.key === 'ArrowRight' && input.selectionStart === input.value.length) { e.preventDefault(); focusCell(r, Math.min(columns.length - 1, c + 1)); }
    else if (e.key === 'ArrowLeft' && input.selectionStart === 0 && input.selectionEnd === 0) { e.preventDefault(); focusCell(r, Math.max(0, c - 1)); }
    else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'd' && r > 0) { e.preventDefault(); setCell(rows[r].id, columns[c].key, effective(rows[r - 1].id, columns[c].key)); }
    else if (e.key === 'Escape') { e.preventDefault(); setCell(rows[r].id, columns[c].key, existing[rows[r].id]?.[columns[c].key]?.value ?? ''); }
  };

  /** Collage depuis Excel / Google Sheets : bloc tabulé appliqué à partir de la cellule active. */
  const onPaste = (e: React.ClipboardEvent<HTMLInputElement>, r: number, c: number) => {
    const text = e.clipboardData.getData('text/plain');
    if (!text.includes('\t') && !text.includes('\n')) return;
    e.preventDefault();
    const lines = text.replace(/\r/g, '').replace(/\n$/, '').split('\n');
    lines.forEach((line, i) => line.split('\t').forEach((value, j) => {
      const row = rows[r + i], col = columns[c + j];
      if (row && col) setCell(row.id, col.key, value.trim());
    }));
    onShowToast?.(`${lines.length} ligne(s) collée(s).`);
  };

  const toggleRow = (rowId: string, shift: boolean) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (shift && lastSelected) {
        const a = rows.findIndex((x) => x.id === lastSelected), b = rows.findIndex((x) => x.id === rowId);
        for (let i = Math.min(a, b); i <= Math.max(a, b); i++) next.add(rows[i].id);
      } else if (next.has(rowId)) next.delete(rowId); else next.add(rowId);
      return next;
    });
    setLastSelected(rowId);
  };

  const copyFrom = (offsetDays: number | 'previous_row') => {
    const targets = rows.filter((r) => selected.has(r.id));
    if (targets.length === 0) { onShowToast?.('Sélectionnez d\'abord des lignes (case à cocher, Maj pour une plage).'); return; }
    let copied = 0;
    for (const row of targets) {
      const idx = rows.findIndex((x) => x.id === row.id);
      const sourceId = offsetDays === 'previous_row' ? rows[idx - 1]?.id : addDaysIso(row.id, offsetDays);
      if (!sourceId) continue;
      for (const col of columns) {
        const v = offsetDays === 'previous_row' ? effective(sourceId, col.key) : (edits[sourceId]?.[col.key] ?? existing[sourceId]?.[col.key]?.value ?? '');
        if (v !== '') { setCell(row.id, col.key, v); copied++; }
      }
    }
    onShowToast?.(copied > 0 ? `${copied} valeur(s) recopiée(s) : vérifiez-les avant d'enregistrer.` : 'Aucune valeur connue à recopier.');
  };

  const save = async () => {
    if (!supabase || !user) return;
    const dirtyRows = rows.filter((r) => edits[r.id] && Object.keys(edits[r.id]).length > 0);
    if (dirtyRows.length === 0) return;
    const dataset: DatasetId = mode;
    // Seules les cellules modifiées sont enregistrées : les autres restent inconnues dans cette
    // observation (la valeur importée précédemment garde sa propre provenance).
    const keyField = mode === 'budget_targets' ? 'period' : 'stay_date';
    const headers = [DATASETS[dataset].fields.find((f) => f.key === keyField)!.label, ...columns.map((c) => c.label)];
    const sheet: RawSheet = {
      name: 'Saisie manuelle', headerRowIndex: 0, headers,
      rows: dirtyRows.map((r) => [r.id, ...columns.map((c) => edits[r.id]?.[c.key] ?? '')]),
      rowNumbers: dirtyRows.map((_, i) => i + 2),
    };
    const mapping: ColumnMapping = Object.fromEntries(DATASETS[dataset].fields.map((f) => [f.key, null]));
    mapping[keyField] = 0;
    if (mode !== 'competitor_rates') columns.forEach((c, i) => { mapping[c.key] = i + 1; });
    const observedAt = new Date().toISOString();
    const preview = buildImportPreview(sheet, dataset, mapping, {
      parse: { ...DEFAULT_PARSE_OPTIONS, decimalSeparator: ',' }, observedAt, defaultCurrency: hotel.currency || 'EUR',
      wideCompetitorColumns: mode === 'competitor_rates' ? columns.map((_, i) => i + 1) : [],
    });
    const byRow: Record<string, RowIssue[]> = {};
    for (const iss of preview.issues) {
      const r = dirtyRows[(iss.rowNumber ?? 0) - 2];
      if (r) (byRow[r.id] ??= []).push(iss);
    }
    setRowIssues(byRow);
    if (preview.blockingErrors.length > 0 || preview.issues.some((i) => i.severity === 'error')) {
      setError('Certaines valeurs sont invalides : corrigez les lignes signalées en rouge avant d\'enregistrer.');
      return;
    }
    if (preview.records.length === 0) { setError('Aucune valeur à enregistrer.'); return; }
    setSaving(true); setError(null);
    try {
      const res = await runIngestion(supabase, {
        hotel, userId: user.id, dataset, sourceSystem: 'manual', transport: 'manual', observedAt,
        records: preview.records, rowsRead: dirtyRows.length, rowsRejected: 0, issues: preview.issues,
        extraMetadata: { cellsEdited: dirtyCount, window: mode === 'budget_targets' ? String(year) : `${start}+${horizon}j` },
      });
      onShowToast?.(`${res.inserted} saisie(s) enregistrée(s).`);
      setEdits({}); setSelected(new Set()); setRowIssues({});
      await load();
      onSaved();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className={`${cardClass} p-5 space-y-4`} aria-labelledby="manual-entry-title">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 id="manual-entry-title" className="text-sm font-bold text-slate-900 dark:text-slate-100">Saisie manuelle</h3>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">Tableau éditable : flèches et Entrée pour naviguer, Ctrl+D pour recopier la cellule du dessus, Échap pour annuler, collage direct depuis Excel. Chaque enregistrement crée une observation horodatée et annulable.</p>
        </div>
        <div className="flex flex-wrap gap-1" role="tablist" aria-label="Type de saisie">
          {(Object.keys(MODE_LABEL) as Mode[]).map((m) => (
            <button key={m} type="button" role="tab" aria-selected={mode === m} onClick={() => { if (dirtyCount === 0 || mode === m) setMode(m); else onShowToast?.('Enregistrez ou annulez vos modifications avant de changer de tableau.'); }} className={`rounded-lg px-3 py-1.5 text-xs font-semibold ${mode === m ? 'bg-violet-600 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300'}`}>{MODE_LABEL[m]}</button>
          ))}
        </div>
      </header>

      <div className="flex flex-wrap items-center gap-2 text-xs">
        {mode === 'budget_targets' ? (
          <div className="flex items-center gap-1">
            <button type="button" className={buttonSecondary} aria-label="Année précédente" onClick={() => setYear(year - 1)} disabled={dirtyCount > 0}><ChevronLeft className="h-4 w-4" aria-hidden="true" /></button>
            <span className="px-2 font-bold tabular-nums">{year}</span>
            <button type="button" className={buttonSecondary} aria-label="Année suivante" onClick={() => setYear(year + 1)} disabled={dirtyCount > 0}><ChevronRight className="h-4 w-4" aria-hidden="true" /></button>
          </div>
        ) : (
          <>
            <label className="flex items-center gap-1 font-semibold text-slate-700 dark:text-slate-300">Du <input type="date" className={inputClass} value={start} onChange={(e) => e.target.value && setStart(e.target.value)} disabled={dirtyCount > 0} /></label>
            <label className="flex items-center gap-1 font-semibold text-slate-700 dark:text-slate-300">sur
              <select className={inputClass} value={horizon} onChange={(e) => setHorizon(Number(e.target.value) as (typeof HORIZONS)[number])} disabled={dirtyCount > 0}>
                {HORIZONS.map((h) => <option key={h} value={h}>{h} jours</option>)}
              </select>
            </label>
          </>
        )}
        <span className="mx-1 h-5 w-px bg-slate-200 dark:bg-slate-700" aria-hidden="true" />
        <button type="button" className={buttonSecondary} disabled={!canEdit || selected.size === 0} onClick={() => copyFrom('previous_row')}><CopyPlus className="h-4 w-4" aria-hidden="true" /> Recopier la ligne précédente</button>
        {mode !== 'budget_targets' && <button type="button" className={buttonSecondary} disabled={!canEdit || selected.size === 0} onClick={() => copyFrom(-7)}><ClipboardPaste className="h-4 w-4" aria-hidden="true" /> Recopier la semaine précédente</button>}
        <button type="button" className={buttonSecondary} disabled={dirtyCount === 0} onClick={() => { setEdits({}); setRowIssues({}); setError(null); }}><RotateCcw className="h-4 w-4" aria-hidden="true" /> Annuler mes modifications</button>
        <button type="button" className={`${buttonPrimary} ml-auto`} disabled={!canEdit || dirtyCount === 0 || saving} onClick={() => void save()}>
          {saving ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Save className="h-4 w-4" aria-hidden="true" />} Enregistrer {dirtyCount > 0 ? `(${dirtyCount})` : ''}
        </button>
      </div>

      {mode === 'competitor_rates' && (
        <div className="flex flex-wrap items-center gap-2 text-xs">
          {competitors.length === 0 && !loading && <span className="text-slate-500">Aucun concurrent configuré pour cet hôtel : ajoutez une colonne par concurrent relevé.</span>}
          <input aria-label="Nom du concurrent à ajouter" className={inputClass} placeholder="Nom du concurrent" value={newCompetitor} maxLength={200} onChange={(e) => setNewCompetitor(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && newCompetitor.trim()) { setCompetitors([...competitors, newCompetitor.trim()]); setNewCompetitor(''); } }} />
          <button type="button" className={buttonSecondary} disabled={!newCompetitor.trim() || competitors.some((c) => c.toLowerCase() === newCompetitor.trim().toLowerCase())} onClick={() => { setCompetitors([...competitors, newCompetitor.trim()]); setNewCompetitor(''); }}><Plus className="h-4 w-4" aria-hidden="true" /> Ajouter une colonne</button>
          <span className="text-slate-500">Tarif standard (1 nuit, chambre d'entrée de gamme). « complet » ou « fermé » sans prix.</span>
        </div>
      )}

      {error && <p role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-900 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-200">{error}</p>}

      <div ref={gridRef} className="max-h-[32rem] overflow-auto rounded-xl border border-slate-200 dark:border-slate-800">
        {loading ? (
          <p className="flex items-center justify-center gap-2 p-8 text-xs text-slate-500"><Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> Chargement des dernières valeurs connues…</p>
        ) : columns.length === 0 ? (
          <p className="p-8 text-center text-xs text-slate-500">Ajoutez au moins un concurrent pour commencer la saisie.</p>
        ) : (
          <table className="w-full border-collapse text-xs">
            <thead className="sticky top-0 z-10 bg-slate-50 dark:bg-slate-800">
              <tr>
                <th className="w-8 px-2 py-2"><span className="sr-only">Sélection</span></th>
                <th className="px-2 py-2 text-left text-[11px] uppercase text-slate-500">{mode === 'budget_targets' ? 'Mois' : 'Date'}</th>
                {columns.map((c) => <th key={c.key} className="min-w-28 px-2 py-2 text-left text-[11px] uppercase text-slate-500" title={c.hint}>{c.label}</th>)}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, r) => {
                const issues = rowIssues[row.id] ?? [];
                const hasError = issues.some((i) => i.severity === 'error');
                return (
                  <React.Fragment key={row.id}>
                    <tr className={`border-t border-slate-100 dark:border-slate-800 ${row.weekend ? 'bg-slate-50/60 dark:bg-slate-800/30' : ''} ${hasError ? 'bg-rose-50 dark:bg-rose-950/30' : ''}`}>
                      <td className="px-2 py-1 text-center"><input type="checkbox" aria-label={`Sélectionner ${row.label}`} checked={selected.has(row.id)} onChange={() => undefined} onClick={(e) => toggleRow(row.id, e.shiftKey)} /></td>
                      <th scope="row" className="whitespace-nowrap px-2 py-1 text-left font-semibold text-slate-700 dark:text-slate-300">{row.label}</th>
                      {columns.map((col, c) => {
                        const edited = edits[row.id]?.[col.key];
                        const ex = existing[row.id]?.[col.key];
                        const title = edited !== undefined ? `Modifié (valeur précédente : ${ex?.value || 'inconnue'})` : ex?.provenance ? `${sourceLabel(ex.provenance.sourceSystem)}, observé le ${new Date(ex.provenance.observedAt).toLocaleString('fr-FR')}` : 'Inconnu';
                        return (
                          <td key={col.key} className="px-1 py-0.5">
                            <input
                              data-r={r} data-c={c}
                              aria-label={`${col.label}, ${row.label}`}
                              title={title}
                              disabled={!canEdit}
                              inputMode={mode === 'competitor_rates' ? 'text' : 'decimal'}
                              className={`w-full rounded-md border px-2 py-1 text-right tabular-nums outline-none focus:ring-2 focus:ring-violet-500 ${edited !== undefined ? 'border-violet-400 bg-violet-50 font-semibold text-violet-900 dark:bg-violet-950/40 dark:text-violet-200' : 'border-transparent bg-transparent text-slate-700 dark:text-slate-300'}`}
                              value={edited ?? ex?.value ?? ''}
                              placeholder="—"
                              onChange={(e) => setCell(row.id, col.key, e.target.value)}
                              onKeyDown={(e) => onKeyDown(e, r, c)}
                              onPaste={(e) => onPaste(e, r, c)}
                            />
                          </td>
                        );
                      })}
                    </tr>
                    {issues.length > 0 && (
                      <tr className={hasError ? 'bg-rose-50 dark:bg-rose-950/30' : 'bg-amber-50/60 dark:bg-amber-950/20'}>
                        <td />
                        <td colSpan={columns.length + 1} className={`px-2 pb-1 text-[11px] ${hasError ? 'text-rose-800 dark:text-rose-300' : 'text-amber-800 dark:text-amber-300'}`}>{issues.map((i) => i.message).join(' · ')}</td>
                      </tr>
                    )}
                  </React.Fragment>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      <div className="space-y-1 text-[11px] text-slate-500 dark:text-slate-400">
        <p className="flex items-start gap-1.5"><Info className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />Valeurs en gris : dernière valeur connue (survolez pour voir sa source et sa date). Une case vide signifie « inconnu », jamais zéro.</p>
        {mode === 'daily_performance' && <p className="pl-5">Le pickup n'est pas saisi : il est calculé à partir des observations successives (une saisie aujourd'hui, une autre demain = pickup J-1). Saisissez régulièrement pour le constituer.</p>}
        {mode === 'daily_performance' && <p className="pl-5">Tarifs par plan et inventaire par typologie : {onGoToPlanning ? <button type="button" className="font-semibold text-violet-700 underline dark:text-violet-300" onClick={onGoToPlanning}>onglet Planning tarifaire</button> : <strong>onglet Planning tarifaire</strong>}.</p>}
      </div>
    </section>
  );
};
