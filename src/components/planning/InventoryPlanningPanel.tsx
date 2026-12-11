import React, { useMemo, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { Boxes, History, Lock, Save, X, Info } from 'lucide-react';
import { buildInventoryCells, inventoryCellKey, type InventoryCell } from '../../domain/ratePlanningGrid';
import { validateInventoryOverride } from '../../domain/tariffRules';
import { loadCellHistory, saveInventoryOverrides, type PlanningAuditRow, type PlanningData } from '../../services/ratePlanningRepository';
import { buttonPrimary, buttonSecondary, cardClass, dayHeader, formatDateLong, formatDateTime, inputClass, parseOptionalInt } from './planningUi';

interface Props {
  supabase: SupabaseClient;
  hotelId: string;
  data: PlanningData;
  dates: string[];
  canEdit: boolean;
  onSaved: () => Promise<void> | void;
  onShowToast: (msg: string) => void;
}

type Field = 'capacity' | 'ooo';

export const InventoryPlanningPanel: React.FC<Props> = ({ supabase, hotelId, data, dates, canEdit, onSaved, onShowToast }) => {
  const cells = useMemo(
    () => buildInventoryCells({ roomTypes: data.roomTypes, dates, snapshots: data.snapshots, overrides: data.overrides }),
    [data.roomTypes, data.snapshots, data.overrides, dates],
  );
  const rooms = data.roomTypes.filter((r) => r.isActive);
  const [inline, setInline] = useState<{ key: string; field: Field; value: string } | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const committing = React.useRef(false);

  const save = async (cell: InventoryCell, next: { sellableRooms: number | null; outOfOrderRooms: number | null; stopSell: boolean; note: string | null }, reason: string | null) => {
    const problem = validateInventoryOverride({ physicalRooms: data.roomTypes.find((r) => r.id === cell.roomTypeId)?.roomsCount ?? null, sellableRooms: next.sellableRooms, outOfOrderRooms: next.outOfOrderRooms });
    if (problem) { onShowToast(problem); return false; }
    setSaving(true);
    try {
      await saveInventoryOverrides(supabase, hotelId, [{
        roomTypeId: cell.roomTypeId, stayDate: cell.stayDate, ...next, expectedVersion: cell.override?.version ?? null,
      }], reason);
      onShowToast("Inventaire enregistré dans Flowtym. Rien n'a été transmis au PMS ni au channel manager.");
      await onSaved();
      return true;
    } catch (e) {
      onShowToast(e instanceof Error ? e.message : String(e));
      return false;
    } finally {
      setSaving(false);
    }
  };

  const commitInline = async () => {
    if (!inline || committing.current) return;
    committing.current = true;
    const current = inline;
    setInline(null);
    try {
      const cell = cells.get(current.key);
      if (!cell) return;
      const parsed = parseOptionalInt(current.value);
      if (parsed === 'invalid') { onShowToast('Nombre entier attendu.'); return; }
      const base = {
        sellableRooms: cell.override?.sellableRooms ?? null,
        outOfOrderRooms: cell.override?.outOfOrderRooms ?? null,
        stopSell: cell.override?.stopSell ?? false,
        note: cell.override?.note ?? null,
      };
      const next = current.field === 'capacity' ? { ...base, sellableRooms: parsed } : { ...base, outOfOrderRooms: parsed };
      if (next.sellableRooms === base.sellableRooms && next.outOfOrderRooms === base.outOfOrderRooms) return;
      await save(cell, next, null);
    } finally {
      committing.current = false;
    }
  };

  const selectedCell = selected ? cells.get(selected) ?? null : null;

  if (!rooms.length) {
    return (
      <div className={`${cardClass} p-8 text-center text-xs text-slate-500`}>
        Aucune typologie active. Importez le planning PMS (Données & Inventaire) ou créez les typologies dans Paramètres.
      </div>
    );
  }

  const row = (label: string, render: (cell: InventoryCell) => React.ReactNode, sub = false) => (roomId: string) => (
    <tr key={`${roomId}-${label}`}>
      <td className={`sticky left-0 z-10 bg-white dark:bg-slate-900 border-b border-r border-slate-200 dark:border-slate-800 px-4 py-1.5 text-[11px] ${sub ? 'pl-8 text-slate-500' : 'font-semibold text-slate-700 dark:text-slate-200'}`}>{label}</td>
      {dates.map((d) => {
        const cell = cells.get(inventoryCellKey(roomId, d))!;
        return <React.Fragment key={d}>{render(cell)}</React.Fragment>;
      })}
    </tr>
  );

  const editableTd = (field: Field) => (cell: InventoryCell) => {
    const key = cell.key;
    const isEditing = inline?.key === key && inline.field === field;
    const manualValue = field === 'capacity' ? cell.override?.sellableRooms ?? null : cell.override?.outOfOrderRooms ?? null;
    const shown = field === 'capacity' ? cell.capacity : manualValue ?? cell.snapshot?.outOfOrderRooms ?? null;
    const isManual = manualValue !== null || (field === 'capacity' && cell.override?.stopSell);
    return (
      <td
        className={`border-b border-r border-slate-100 dark:border-slate-800/80 px-1 py-1.5 text-center cursor-pointer ${isManual ? 'bg-violet-50/50 dark:bg-violet-950/20' : ''} hover:bg-slate-50 dark:hover:bg-slate-800/60`}
        onClick={() => setSelected(key)}
        onDoubleClick={() => canEdit && setInline({ key, field, value: manualValue !== null ? String(manualValue) : '' })}
        title={field === 'capacity' ? 'Capacité ouverte à la vente (double-clic pour ajuster)' : 'Chambres hors service (double-clic pour ajuster)'}
      >
        {isEditing ? (
          <input
            autoFocus inputMode="numeric" value={inline!.value}
            onChange={(e) => setInline({ key, field, value: e.target.value })}
            onClick={(e) => e.stopPropagation()}
            onBlur={() => void commitInline()}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void commitInline(); } else if (e.key === 'Escape') setInline(null); }}
            aria-label={field === 'capacity' ? 'Capacité' : 'Hors service'}
            className="w-12 px-1 py-0.5 text-center text-xs font-bold rounded border border-violet-500 bg-white dark:bg-slate-900 tabular-nums"
          />
        ) : (
          <span className={`text-xs tabular-nums ${isManual ? 'font-bold text-violet-700 dark:text-violet-300' : shown === null ? 'text-slate-300 dark:text-slate-600' : 'text-slate-600 dark:text-slate-300'}`}>
            {field === 'capacity' && cell.override?.stopSell ? <Lock className="w-3 h-3 inline -mt-0.5" /> : shown ?? '·'}
          </span>
        )}
      </td>
    );
  };

  return (
    <div className="space-y-4">
      <div className={`${cardClass} p-4 flex items-start gap-3`}>
        <div className="w-9 h-9 rounded-xl bg-violet-50 dark:bg-violet-950/50 border border-violet-200 dark:border-violet-800 text-violet-600 dark:text-violet-300 flex items-center justify-center shrink-0"><Boxes className="w-4 h-4" /></div>
        <div className="text-xs">
          <div className="font-bold text-slate-900 dark:text-slate-100">Inventaire par typologie</div>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 max-w-3xl">
            Les valeurs grises proviennent du dernier import (PMS ou planning). Les valeurs en violet sont des ajustements saisis dans Flowtym : ils priment sur l'import pour l'affichage et le moteur, sans modifier l'import d'origine ni le PMS.
            Le reste à vendre n'est jamais écrêté : une valeur négative signale une surréservation. {canEdit ? 'Double-clic pour ajuster, clic pour le détail.' : 'Lecture seule.'}
          </p>
        </div>
      </div>

      <div className="flex flex-col 2xl:flex-row gap-4 items-start">
      <div className={`${cardClass} overflow-hidden w-full min-w-0 flex-1`}>
        <div className="overflow-auto max-h-[70vh]">
          <table className="min-w-full border-separate border-spacing-0 text-xs">
            <thead className="sticky top-0 z-20">
              <tr>
                <th className="sticky left-0 z-30 bg-slate-50 dark:bg-slate-900 border-b border-r border-slate-200 dark:border-slate-800 px-4 py-2.5 text-left text-[11px] font-bold text-slate-500 uppercase tracking-wide min-w-[220px]">Typologie</th>
                {dates.map((d) => {
                  const h = dayHeader(d);
                  return (
                    <th key={d} className={`border-b border-r border-slate-200 dark:border-slate-800 px-1.5 py-2 text-center min-w-[56px] ${h.isWeekend ? 'bg-violet-50/70 dark:bg-violet-950/30' : 'bg-slate-50 dark:bg-slate-900'}`}>
                      <div className="text-[10px] text-slate-400 uppercase">{h.weekday}</div>
                      <div className="text-sm font-bold text-slate-900 dark:text-slate-100 tabular-nums leading-tight">{h.day}</div>
                      <div className="text-[10px] text-slate-400">{h.month}</div>
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody>
              {rooms.map((room) => (
                <React.Fragment key={room.id}>
                  <tr className="bg-slate-50/60 dark:bg-slate-800/40">
                    <td colSpan={1 + dates.length} className="sticky left-0 z-10 px-4 py-2 border-b border-slate-200 dark:border-slate-800">
                      <span className="text-xs font-bold text-slate-900 dark:text-slate-100">{room.name}</span>
                      <span className="ml-2 text-[11px] text-slate-500">{room.code} · {room.roomsCount !== null ? `${room.roomsCount} chambres physiques` : 'parc physique non renseigné (contrôles limités)'}</span>
                    </td>
                  </tr>
                  {row('Capacité ouverte', editableTd('capacity'))(room.id)}
                  {row('Hors service', editableTd('ooo'), true)(room.id)}
                  {row('Vendues (import)', (c) => (
                    <td className="border-b border-r border-slate-100 dark:border-slate-800/80 px-1 py-1.5 text-center text-xs tabular-nums text-slate-500">{c.roomsSold ?? '·'}</td>
                  ), true)(room.id)}
                  {row('Reste à vendre', (c) => (
                    <td className="border-b border-r border-slate-100 dark:border-slate-800/80 px-1 py-1.5 text-center">
                      <span className={`text-xs font-bold tabular-nums ${c.remaining === null ? 'text-slate-300 dark:text-slate-600' : c.remaining < 0 ? 'text-rose-600' : c.remaining === 0 ? 'text-amber-600' : 'text-slate-900 dark:text-slate-100'}`}>{c.remaining ?? '·'}</span>
                    </td>
                  ))(room.id)}
                </React.Fragment>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {selectedCell && (
        <InventoryDrawer
          key={`${selectedCell.key}-${selectedCell.override?.version ?? 0}`}
          supabase={supabase} hotelId={hotelId} cell={selectedCell} canEdit={canEdit} saving={saving}
          roomName={data.roomTypes.find((r) => r.id === selectedCell.roomTypeId)?.name ?? ''}
          onClose={() => setSelected(null)}
          onSave={(next, reason) => save(selectedCell, next, reason)}
        />
      )}
      {!selectedCell && (
        <aside className={`${cardClass} hidden 2xl:flex w-[380px] shrink-0 sticky top-4 p-5 text-xs text-slate-400 flex-col gap-2`} aria-label="Détail de l'inventaire">
          <span className="font-bold text-slate-600 dark:text-slate-300">Détail de l'inventaire</span>
          <span>Cliquez sur une cellule pour comparer l'import et l'ajustement Flowtym, et consulter l'historique.</span>
        </aside>
      )}
      </div>
    </div>
  );
};

const InventoryDrawer: React.FC<{
  supabase: SupabaseClient; hotelId: string; cell: InventoryCell; roomName: string; canEdit: boolean; saving: boolean;
  onClose: () => void;
  onSave: (next: { sellableRooms: number | null; outOfOrderRooms: number | null; stopSell: boolean; note: string | null }, reason: string | null) => Promise<boolean>;
}> = ({ supabase, hotelId, cell, roomName, canEdit, saving, onClose, onSave }) => {
  const [sellable, setSellable] = useState(cell.override?.sellableRooms != null ? String(cell.override.sellableRooms) : '');
  const [ooo, setOoo] = useState(cell.override?.outOfOrderRooms != null ? String(cell.override.outOfOrderRooms) : '');
  const [stopSell, setStopSell] = useState(cell.override?.stopSell ?? false);
  const [note, setNote] = useState(cell.override?.note ?? '');
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [history, setHistory] = useState<PlanningAuditRow[] | null>(null);

  React.useEffect(() => {
    let active = true;
    loadCellHistory(supabase, hotelId, { entityType: 'inventory', roomTypeId: cell.roomTypeId, stayDate: cell.stayDate })
      .then((rows) => { if (active) setHistory(rows); })
      .catch(() => { if (active) setHistory([]); });
    return () => { active = false; };
  }, [supabase, hotelId, cell.roomTypeId, cell.stayDate]);

  const submit = async () => {
    const s = parseOptionalInt(sellable);
    const o = parseOptionalInt(ooo);
    if (s === 'invalid' || o === 'invalid') return setError('Nombres entiers attendus.');
    const problem = validateInventoryOverride({ physicalRooms: cell.physicalRooms, sellableRooms: s, outOfOrderRooms: o });
    if (problem) return setError(problem);
    setError(null);
    const ok = await onSave({ sellableRooms: s, outOfOrderRooms: o, stopSell, note: note.trim() || null }, reason.trim() || null);
    if (ok) onClose();
  };

  const snap = cell.snapshot;
  return (
    <aside className={`${cardClass} w-full 2xl:w-[380px] shrink-0 2xl:sticky 2xl:top-4 2xl:max-h-[78vh] overflow-y-auto p-5 space-y-5`} aria-label="Détail de l'inventaire">
        <div className="flex items-start justify-between">
          <div>
            <div className="text-[11px] font-semibold text-slate-500 uppercase tracking-wide">{formatDateLong(cell.stayDate)}</div>
            <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">{roomName}</h3>
            <div className="text-[11px] text-slate-500">{cell.physicalRooms !== null ? `${cell.physicalRooms} chambres physiques` : 'Parc physique non renseigné'}</div>
          </div>
          <button type="button" onClick={onClose} aria-label="Fermer" className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"><X className="w-4 h-4" /></button>
        </div>

        <section className="rounded-xl border border-slate-200 dark:border-slate-800 p-3 text-xs space-y-1">
          <div className="text-[10px] font-bold text-slate-500 uppercase">Dernier import</div>
          {snap ? (
            <>
              <div className="text-slate-700 dark:text-slate-200">Source {snap.sourceSystem} · snapshot {formatDateTime(snap.snapshotAt)}</div>
              <div className="grid grid-cols-2 gap-x-3 text-slate-600 dark:text-slate-300 tabular-nums">
                <span>Total : {snap.totalRooms ?? '—'}</span><span>Vendables : {snap.sellableRooms ?? '—'}</span>
                <span>Vendues : {snap.roomsSold ?? '—'}</span><span>Disponibles : {snap.roomsAvailable ?? '—'}</span>
                <span>Hors service : {snap.outOfOrderRooms ?? '—'}</span>
              </div>
            </>
          ) : <div className="text-slate-400">Aucun snapshot importé pour cette date.</div>}
        </section>

        <section className="space-y-3">
          <h4 className="text-xs font-bold text-slate-900 dark:text-slate-100">Ajustement Flowtym</h4>
          <div className="grid grid-cols-2 gap-2">
            <label className="text-[11px] text-slate-500">Capacité ouverte
              <input className={inputClass} inputMode="numeric" value={sellable} onChange={(e) => setSellable(e.target.value)} disabled={!canEdit} placeholder="selon import" />
            </label>
            <label className="text-[11px] text-slate-500">Hors service
              <input className={inputClass} inputMode="numeric" value={ooo} onChange={(e) => setOoo(e.target.value)} disabled={!canEdit} placeholder="—" />
            </label>
          </div>
          <label className="flex items-center gap-1.5 text-xs text-slate-700 dark:text-slate-200"><input type="checkbox" className="accent-violet-600" checked={stopSell} onChange={(e) => setStopSell(e.target.checked)} disabled={!canEdit} /> Fermer la typologie à la vente ce jour</label>
          <input className={inputClass} value={note} onChange={(e) => setNote(e.target.value)} disabled={!canEdit} maxLength={500} placeholder="Note (ex. travaux chambre 204)" />
          {canEdit && (
            <>
              <input className={inputClass} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} placeholder="Motif (conservé dans l'historique)" />
              <p className="text-[11px] text-slate-400 flex items-start gap-1"><Info className="w-3 h-3 mt-0.5 shrink-0" /> Videz un champ pour revenir à la valeur importée.</p>
              {error && <p role="alert" className="text-[11px] text-rose-600">{error}</p>}
              <div className="flex gap-2">
                <button type="button" className={buttonPrimary} onClick={() => void submit()} disabled={saving}><Save className="w-3.5 h-3.5" /> {saving ? 'Enregistrement…' : 'Enregistrer'}</button>
                <button type="button" className={buttonSecondary} onClick={onClose}>Annuler</button>
              </div>
            </>
          )}
        </section>

        <section className="space-y-2">
          <h4 className="text-xs font-bold text-slate-900 dark:text-slate-100 flex items-center gap-1.5"><History className="w-3.5 h-3.5" /> Historique</h4>
          {history === null && <p className="text-[11px] text-slate-400">Chargement…</p>}
          {history?.length === 0 && <p className="text-[11px] text-slate-400">Aucun ajustement enregistré.</p>}
          <ul className="space-y-1.5">
            {history?.map((h) => (
              <li key={h.id} className="rounded-lg border border-slate-100 dark:border-slate-800 px-2.5 py-1.5 text-[11px]">
                <div className="text-slate-500">{formatDateTime(h.createdAt)}</div>
                <div className="text-slate-800 dark:text-slate-200 tabular-nums">
                  Capacité {String(h.before?.sellable_rooms ?? '—')} → <strong>{String(h.after.sellable_rooms ?? '—')}</strong> · HS {String(h.before?.out_of_order_rooms ?? '—')} → <strong>{String(h.after.out_of_order_rooms ?? '—')}</strong>{h.after.stop_sell ? ' · fermé' : ''}
                </div>
                {h.reason && <div className="text-slate-500 italic">{h.reason}</div>}
              </li>
            ))}
          </ul>
        </section>
    </aside>
  );
};
