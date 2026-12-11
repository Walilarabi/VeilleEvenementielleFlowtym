import React, { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, ExternalLink, Plus, RefreshCw, XCircle } from 'lucide-react';
import { useAuth } from '../../auth/AuthProvider';
import {
  dismissEventSuggestion, listEventSuggestions, publishEventSuggestion, scoreHotelEventImpact, type EventSuggestionRow,
} from '../../services/revenueApiClient';

/**
 * Propositions d'événements sourcées en attente (étape 1 de la chaîne de la veille).
 * Publier = écrire au catalogue partagé (super-administrateur seulement), puis calculer
 * l'impact pour l'hôtel. L'impact reste « à valider » : rien n'atteint le moteur ici.
 */

interface Props {
  hotelId: string;
  onChanged: (pendingCount: number) => void;
  onPublished: () => void;
  onProposeEvent?: () => void;
}

const fmt = (d: string) => new Date(`${d.slice(0, 10)}T12:00:00`).toLocaleDateString('fr-FR', { day: '2-digit', month: 'short', year: 'numeric' });
const EVIDENCE_LABEL: Record<string, string> = {
  official_organizer: 'Organisateur', venue_calendar: 'Lieu', city_agenda: 'Agenda institutionnel', ticketing: 'Billetterie', press: 'Presse',
};

export const EventSuggestionsPanel: React.FC<Props> = ({ hotelId, onChanged, onPublished, onProposeEvent }) => {
  const { supabase } = useAuth();
  const [rows, setRows] = useState<EventSuggestionRow[]>([]);
  const [canPublish, setCanPublish] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [reason, setReason] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    if (!supabase) return;
    setLoading(true);
    setError(null);
    try {
      const res = await listEventSuggestions(supabase, hotelId, 'pending');
      setRows(res.data);
      setCanPublish(res.canPublish);
      onChanged(res.data.length);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Lecture des propositions impossible.');
    } finally {
      setLoading(false);
    }
  }, [supabase, hotelId, onChanged]);

  useEffect(() => { void load(); }, [load]);

  const publish = async (row: EventSuggestionRow) => {
    if (!supabase) return;
    setBusy(row.id); setError(null); setMessage(null);
    try {
      const res = await publishEventSuggestion(supabase, hotelId, row.id);
      let scored = '';
      try {
        await scoreHotelEventImpact(supabase, hotelId, res.data.occurrence_id);
        scored = " Impact calculé : à valider dans l'onglet « À valider ».";
      } catch (cause) {
        scored = ` Impact non calculé : ${cause instanceof Error ? cause.message : 'erreur'}.`;
      }
      setMessage(`« ${row.proposed_event.title} » publié au catalogue${res.data.reused_event ? ' (événement existant réutilisé)' : ''}.${scored}`);
      await load();
      onPublished();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Publication impossible.');
    } finally { setBusy(null); }
  };

  const dismiss = async (row: EventSuggestionRow) => {
    if (!supabase) return;
    const r = (reason[row.id] ?? '').trim();
    if (r.length < 8) { setError('Motif du rejet obligatoire (8 caractères minimum).'); return; }
    setBusy(row.id); setError(null); setMessage(null);
    try {
      await dismissEventSuggestion(supabase, hotelId, row.id, r);
      setMessage(`« ${row.proposed_event.title} » écarté.`);
      await load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Rejet impossible.');
    } finally { setBusy(null); }
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-slate-200 bg-white p-4 text-xs text-slate-600 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300">
        <p className="max-w-3xl">
          Chaîne : <strong>proposition sourcée</strong> → <strong>publication</strong> au catalogue{canPublish ? '' : ' (super-administrateur)'} → <strong>score d'impact</strong> pour cet hôtel → <strong>validation humaine</strong>. Seul un impact validé, aux dates confirmées, entre dans le moteur tarifaire.
        </p>
        <div className="flex gap-2">
          {onProposeEvent && <button type="button" onClick={onProposeEvent} className="inline-flex items-center gap-1 rounded-lg bg-violet-600 px-3 py-2 font-semibold text-white"><Plus size={13} /> Proposer</button>}
          <button type="button" onClick={() => void load()} aria-label="Actualiser les propositions" className="rounded-lg border border-slate-200 px-2.5 py-2 dark:border-slate-700"><RefreshCw size={13} className={loading ? 'animate-spin' : ''} /></button>
        </div>
      </div>
      {error && <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800 dark:border-rose-900 dark:bg-rose-950/30 dark:text-rose-200">{error}</div>}
      {message && <div role="status" className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/30 dark:text-emerald-200">{message}</div>}
      {loading ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-6 text-center text-sm text-slate-500 dark:border-slate-800 dark:bg-slate-900">Chargement des propositions…</div>
      ) : rows.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-6 text-center text-sm text-slate-500 dark:border-slate-700 dark:bg-slate-900">Aucune proposition en attente.</div>
      ) : (
        <div className="grid gap-3 xl:grid-cols-2">
          {rows.map((row) => {
            const p = row.proposed_event;
            const evidence: any[] = Array.isArray(p.evidence) ? p.evidence : [];
            return (
              <article key={row.id} className="rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
                <div className="flex flex-wrap items-center gap-2 text-[10px] font-bold">
                  <span className="rounded-full bg-slate-100 px-2 py-1 text-slate-700 dark:bg-slate-800 dark:text-slate-200">Proposition · {p.status}</span>
                  {!p.dates_confirmed && <span className="rounded-full bg-amber-50 px-2 py-1 text-amber-700">Dates provisoires</span>}
                  {p.discovered_with_ai && <span className="rounded-full bg-amber-50 px-2 py-1 text-amber-700">Repéré avec un assistant IA</span>}
                </div>
                <h3 className="mt-2 text-sm font-bold text-slate-900 dark:text-white">{p.title}</h3>
                <p className="mt-0.5 text-xs text-slate-500">{fmt(p.start_date)} – {fmt(p.end_date)} · {p.venue?.name ?? 'Lieu existant'} · {p.city}</p>
                <p className="mt-1 text-xs text-slate-500">Fréquentation : {p.expected_attendance != null ? Number(p.expected_attendance).toLocaleString('fr-FR') : 'non publiée'}</p>
                <ul className="mt-2 space-y-1 text-xs">
                  {evidence.map((e, i) => (
                    <li key={i} className="flex flex-wrap items-center gap-1.5">
                      <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-600 dark:bg-slate-800 dark:text-slate-300">{EVIDENCE_LABEL[e.evidence_type] ?? e.evidence_type}</span>
                      <a href={e.source_url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-semibold text-violet-700 hover:underline dark:text-violet-300">{e.source_name}<ExternalLink size={11} /></a>
                      <span className="text-slate-400">vérifiée le {fmt(e.verified_at)}</span>
                    </li>
                  ))}
                </ul>
                <div className="mt-3 border-t border-slate-100 pt-3 dark:border-slate-800">
                  <input aria-label="Motif du rejet" value={reason[row.id] ?? ''} onChange={(e) => setReason({ ...reason, [row.id]: e.target.value })} placeholder="Motif si rejet…" className="w-full rounded-lg border border-slate-200 px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-950 dark:text-white" />
                  <div className="mt-2 flex flex-wrap gap-2">
                    {canPublish
                      ? <button type="button" disabled={busy === row.id} onClick={() => void publish(row)} className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-2 text-xs font-bold text-white disabled:opacity-50"><CheckCircle2 size={13} /> Publier et calculer l'impact</button>
                      : <span className="text-[11px] text-slate-500">Publication réservée au super-administrateur (catalogue partagé entre hôtels).</span>}
                    <button type="button" disabled={busy === row.id} onClick={() => void dismiss(row)} className="inline-flex items-center gap-1 rounded-lg border border-rose-200 px-3 py-2 text-xs font-bold text-rose-700 disabled:opacity-50 dark:border-rose-900 dark:text-rose-300"><XCircle size={13} /> Écarter</button>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
};
