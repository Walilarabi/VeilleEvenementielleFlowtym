import React, { useEffect, useState } from 'react';
import { X, Plus, Trash2, AlertTriangle, Send } from 'lucide-react';
import { Hotel, Venue } from '../../types';
import { useAuth } from '../../auth/AuthProvider';
import { submitEventSuggestion } from '../../services/revenueApiClient';

/**
 * Proposer un événement SOURCÉ.
 *
 * Remplace l'ancien formulaire qui fabriquait un « score RM simulé » (92/82/62/45 selon un menu)
 * puis affichait « création non enregistrée ». Ici la proposition part au serveur
 * (`events/suggestions`), qui exige au moins une source https datée et refuse les réponses
 * d'assistants génératifs. Elle n'influence aucun prix avant : publication au catalogue,
 * calcul du score d'impact pour l'hôtel, puis validation humaine de cet impact.
 */

interface AddEventModalProps {
  isOpen: boolean;
  onClose: () => void;
  hotel: Hotel;
  venues: Venue[];
  defaultDate?: string;
  onSubmitted: (message: string) => void;
}

const CATEGORIES: [string, string][] = [
  ['salons_foires', 'Salon / foire'], ['congres_medical', 'Congrès médical'], ['corporate_sommet', 'Congrès / sommet professionnel'],
  ['concerts_spectacles', 'Concert / spectacle'], ['sport', 'Sport'], ['festivals', 'Festival'], ['mode_luxe', 'Mode / luxe'],
  ['culturel', 'Culturel'], ['autre', 'Autre'],
];
const VENUE_TYPES: [string, string][] = [
  ['parc_expositions', "Parc d'expositions"], ['centre_congres', 'Centre de congrès'], ['arena', 'Aréna'], ['stade', 'Stade'],
  ['theatre', 'Théâtre / salle'], ['espace_public', 'Espace public'], ['autre', 'Autre'],
];
const EVIDENCE_TYPES: [string, string][] = [
  ['official_organizer', "Site de l'organisateur"], ['venue_calendar', 'Agenda du lieu'], ['city_agenda', 'Agenda institutionnel'],
  ['ticketing', 'Billetterie'], ['press', 'Presse'],
];

type Evidence = { source_name: string; source_url: string; evidence_type: string; verified_at: string; excerpt: string };
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Paris' }).format(new Date());
const input = 'w-full rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs text-slate-900 focus:outline-none focus:ring-1 focus:ring-violet-500 dark:border-slate-700 dark:bg-slate-950 dark:text-white';
const label = 'block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1';

export const AddEventModal: React.FC<AddEventModalProps> = ({ isOpen, onClose, hotel, venues, defaultDate, onSubmitted }) => {
  const { supabase } = useAuth();
  const [title, setTitle] = useState('');
  const [category, setCategory] = useState('salons_foires');
  const [startDate, setStartDate] = useState(defaultDate ?? today());
  const [endDate, setEndDate] = useState(defaultDate ?? today());
  const [datesConfirmed, setDatesConfirmed] = useState(true);
  const [status, setStatus] = useState('probable');
  const [attendance, setAttendance] = useState('');
  const [internationalPct, setInternationalPct] = useState('');
  const [recurrence, setRecurrence] = useState('');
  const [officialUrl, setOfficialUrl] = useState('');
  const [venueId, setVenueId] = useState('');
  const [venue, setVenue] = useState({ name: '', venue_type: 'parc_expositions', latitude: '', longitude: '', capacity: '' });
  const [evidence, setEvidence] = useState<Evidence[]>([{ source_name: '', source_url: '', evidence_type: 'official_organizer', verified_at: today(), excerpt: '' }]);
  const [discoveredWithAi, setDiscoveredWithAi] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => { if (isOpen && defaultDate) { setStartDate(defaultDate); setEndDate(defaultDate); } }, [isOpen, defaultDate]);
  if (!isOpen) return null;

  const setEv = (i: number, patch: Partial<Evidence>) => setEvidence((list) => list.map((e, j) => (j === i ? { ...e, ...patch } : e)));

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!supabase) { setError('Session indisponible.'); return; }
    setBusy(true);
    setError(null);
    try {
      const body = {
        title, category, city: hotel.city, country_code: hotel.country,
        start_date: startDate, end_date: endDate, dates_confirmed: datesConfirmed, status,
        expected_attendance: attendance === '' ? null : Number(attendance),
        international_ratio_pct: internationalPct === '' ? null : Number(internationalPct),
        recurrence_frequency: recurrence || null, official_url: officialUrl || null,
        venue: venueId ? { venue_id: venueId } : {
          name: venue.name, venue_type: venue.venue_type,
          latitude: venue.latitude === '' ? null : Number(venue.latitude), longitude: venue.longitude === '' ? null : Number(venue.longitude),
          capacity: venue.capacity === '' ? null : Number(venue.capacity),
        },
        evidence: evidence.map((ev) => ({ ...ev, verified_at: `${ev.verified_at}T12:00:00Z`, excerpt: ev.excerpt || null })),
        origin: 'manual', discovered_with_ai: discoveredWithAi,
      };
      await submitEventSuggestion(supabase, hotel.id, body);
      onSubmitted("Proposition enregistrée. Elle n'influence aucun prix avant publication, calcul de l'impact et validation humaine (Veille événementielle › File de validation).");
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Proposition refusée.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4" role="dialog" aria-modal="true" aria-labelledby="propose-event-title">
      <div className="max-h-[92vh] w-full max-w-2xl overflow-y-auto rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-slate-700 dark:bg-slate-900">
        <div className="sticky top-0 flex items-start justify-between gap-4 border-b border-slate-200 bg-white px-6 py-4 dark:border-slate-800 dark:bg-slate-900">
          <div>
            <h2 id="propose-event-title" className="text-base font-bold text-slate-900 dark:text-white">Proposer un événement sourcé</h2>
            <p className="mt-0.5 text-xs text-slate-500">{hotel.name} · {hotel.city}. Sans source vérifiable, pas de proposition.</p>
          </div>
          <button type="button" onClick={onClose} aria-label="Fermer" className="rounded-lg p-1.5 text-slate-400 hover:text-slate-700"><X className="h-4 w-4" /></button>
        </div>

        <form onSubmit={submit} className="space-y-5 p-6 text-xs">
          <fieldset className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <legend className="mb-2 text-[11px] font-bold uppercase tracking-wider text-slate-500">Événement</legend>
            <div className="sm:col-span-2"><label className={label} htmlFor="ev-title">Nom *</label><input id="ev-title" required value={title} onChange={(e) => setTitle(e.target.value)} className={input} /></div>
            <div><label className={label} htmlFor="ev-cat">Catégorie</label><select id="ev-cat" value={category} onChange={(e) => setCategory(e.target.value)} className={input}>{CATEGORIES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></div>
            <div><label className={label} htmlFor="ev-status">Statut</label><select id="ev-status" value={status} onChange={(e) => setStatus(e.target.value)} className={input}>
              <option value="confirmed">Confirmé (source organisateur ou lieu requise)</option><option value="probable">Probable</option><option value="announced_pending">Annoncé, à confirmer</option><option value="estime">Estimé</option>
            </select></div>
            <div><label className={label} htmlFor="ev-start">Premier jour *</label><input id="ev-start" type="date" required value={startDate} onChange={(e) => setStartDate(e.target.value)} className={input} /></div>
            <div><label className={label} htmlFor="ev-end">Dernier jour *</label><input id="ev-end" type="date" required value={endDate} onChange={(e) => setEndDate(e.target.value)} className={input} /></div>
            <label className="flex items-center gap-2 sm:col-span-2"><input type="checkbox" checked={datesConfirmed} onChange={(e) => setDatesConfirmed(e.target.checked)} /> Dates publiées par la source (sinon : occurrence provisoire, jamais prise en compte par le moteur)</label>
            <div><label className={label} htmlFor="ev-att">Fréquentation annoncée (vide si non publiée)</label><input id="ev-att" type="number" min={0} value={attendance} onChange={(e) => setAttendance(e.target.value)} className={input} /></div>
            <div><label className={label} htmlFor="ev-intl">Part internationale % (vide si non publiée)</label><input id="ev-intl" type="number" min={0} max={100} value={internationalPct} onChange={(e) => setInternationalPct(e.target.value)} className={input} /></div>
            <div><label className={label} htmlFor="ev-rec">Récurrence</label><select id="ev-rec" value={recurrence} onChange={(e) => setRecurrence(e.target.value)} className={input}><option value="">Inconnue</option><option value="annual">Annuelle</option><option value="biennial">Biennale</option><option value="triennial">Triennale</option><option value="one_time">Unique</option></select></div>
            <div><label className={label} htmlFor="ev-url">Site officiel (https)</label><input id="ev-url" type="url" value={officialUrl} onChange={(e) => setOfficialUrl(e.target.value)} className={input} /></div>
          </fieldset>

          <fieldset className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <legend className="mb-2 text-[11px] font-bold uppercase tracking-wider text-slate-500">Lieu</legend>
            <div className="sm:col-span-2"><label className={label} htmlFor="ev-venue">Lieu connu</label><select id="ev-venue" value={venueId} onChange={(e) => setVenueId(e.target.value)} className={input}><option value="">Nouveau lieu (coordonnées obligatoires)</option>{venues.map((v) => <option key={v.id} value={v.id}>{v.name} · {v.city}</option>)}</select></div>
            {!venueId && <>
              <div><label className={label} htmlFor="vn-name">Nom du lieu *</label><input id="vn-name" value={venue.name} onChange={(e) => setVenue({ ...venue, name: e.target.value })} className={input} /></div>
              <div><label className={label} htmlFor="vn-type">Type</label><select id="vn-type" value={venue.venue_type} onChange={(e) => setVenue({ ...venue, venue_type: e.target.value })} className={input}>{VENUE_TYPES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></div>
              <div><label className={label} htmlFor="vn-lat">Latitude *</label><input id="vn-lat" inputMode="decimal" value={venue.latitude} onChange={(e) => setVenue({ ...venue, latitude: e.target.value })} className={input} /></div>
              <div><label className={label} htmlFor="vn-lng">Longitude *</label><input id="vn-lng" inputMode="decimal" value={venue.longitude} onChange={(e) => setVenue({ ...venue, longitude: e.target.value })} className={input} /></div>
              <div><label className={label} htmlFor="vn-cap">Capacité (vide si inconnue)</label><input id="vn-cap" type="number" min={0} value={venue.capacity} onChange={(e) => setVenue({ ...venue, capacity: e.target.value })} className={input} /></div>
            </>}
          </fieldset>

          <fieldset className="space-y-3">
            <legend className="mb-2 text-[11px] font-bold uppercase tracking-wider text-slate-500">Preuves (au moins une)</legend>
            {evidence.map((ev, i) => (
              <div key={i} className="grid grid-cols-1 gap-2 rounded-xl border border-slate-200 p-3 sm:grid-cols-2 dark:border-slate-700">
                <div><label className={label} htmlFor={`src-n-${i}`}>Source *</label><input id={`src-n-${i}`} required value={ev.source_name} onChange={(e) => setEv(i, { source_name: e.target.value })} placeholder="Ex. site de l'organisateur" className={input} /></div>
                <div><label className={label} htmlFor={`src-t-${i}`}>Type</label><select id={`src-t-${i}`} value={ev.evidence_type} onChange={(e) => setEv(i, { evidence_type: e.target.value })} className={input}>{EVIDENCE_TYPES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></div>
                <div className="sm:col-span-2"><label className={label} htmlFor={`src-u-${i}`}>Lien https de la page qui annonce l'événement *</label><input id={`src-u-${i}`} type="url" required value={ev.source_url} onChange={(e) => setEv(i, { source_url: e.target.value })} className={input} /></div>
                <div><label className={label} htmlFor={`src-d-${i}`}>Vérifiée le *</label><input id={`src-d-${i}`} type="date" required max={today()} value={ev.verified_at} onChange={(e) => setEv(i, { verified_at: e.target.value })} className={input} /></div>
                <div className="flex items-end justify-end">{evidence.length > 1 && <button type="button" onClick={() => setEvidence((l) => l.filter((_, j) => j !== i))} className="inline-flex items-center gap-1 text-rose-700"><Trash2 size={13} /> Retirer</button>}</div>
                <div className="sm:col-span-2"><label className={label} htmlFor={`src-x-${i}`}>Extrait (dates, lieu tels que publiés)</label><input id={`src-x-${i}`} value={ev.excerpt} onChange={(e) => setEv(i, { excerpt: e.target.value })} className={input} /></div>
              </div>
            ))}
            {evidence.length < 5 && <button type="button" onClick={() => setEvidence((l) => [...l, { source_name: '', source_url: '', evidence_type: 'press', verified_at: today(), excerpt: '' }])} className="inline-flex items-center gap-1 font-semibold text-violet-700 dark:text-violet-300"><Plus size={13} /> Ajouter une source</button>}
            <label className="flex items-start gap-2"><input type="checkbox" checked={discoveredWithAi} onChange={(e) => setDiscoveredWithAi(e.target.checked)} className="mt-0.5" /> Repéré avec un assistant IA. La réponse de l'assistant n'est jamais une source : citez la page d'origine que vous avez ouverte.</label>
          </fieldset>

          {error && <div role="alert" className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 p-3 text-rose-900 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-100"><AlertTriangle size={15} className="mt-0.5 shrink-0" /><p>{error}</p></div>}

          <div className="flex justify-end gap-2 border-t border-slate-100 pt-4 dark:border-slate-800">
            <button type="button" onClick={onClose} className="rounded-xl border border-slate-200 px-4 py-2 font-semibold text-slate-700 dark:border-slate-700 dark:text-slate-200">Annuler</button>
            <button type="submit" disabled={busy} className="inline-flex items-center gap-2 rounded-xl bg-violet-600 px-4 py-2 font-semibold text-white disabled:opacity-50"><Send size={14} /> {busy ? 'Envoi…' : 'Envoyer la proposition'}</button>
          </div>
        </form>
      </div>
    </div>
  );
};
