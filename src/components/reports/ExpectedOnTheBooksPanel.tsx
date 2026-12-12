/**
 * Carnet brut et carnet attendu, côte à côte, avec la méthode et ses limites.
 * Données : bloc `expectedOnTheBooks` de GET /hotels/{id}/performance-summary.
 * Méthode : docs/EXPECTED_ON_THE_BOOKS.md. Rien n'est estimé ici : le calcul est côté serveur.
 */
import React, { useState } from 'react';
import type { PerformanceSummaryResponse } from '../../services/revenueApiClient';

type Block = NonNullable<PerformanceSummaryResponse['expectedOnTheBooks']>;

const fmt1 = (n: number) => n.toLocaleString('fr-FR', { maximumFractionDigits: 1 });
const dayLabel = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString('fr-FR', { weekday: 'short', day: '2-digit', month: '2-digit' });

export const ExpectedOnTheBooksPanel: React.FC<{ block: Block; roomCount: number | null }> = ({ block, roomCount }) => {
  const [showAllNights, setShowAllNights] = useState(false);
  if (block.status === 'no_future_nights') return null;
  const shell = (body: React.ReactNode) => (
    <div className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
      <h2 className="text-base font-bold text-slate-900 dark:text-white">Carnet brut et carnet attendu</h2>
      <p className="mb-3 text-xs text-slate-500 dark:text-slate-400">
        Le carnet attendu pondère chaque réservation active par la probabilité qu’elle aille jusqu’à l’arrivée, mesurée sur les annulations déjà observées, par canal et par délai avant l’arrivée. C’est une estimation, pas une occupation ; le carnet brut reste la donnée.
      </p>
      {body}
    </div>
  );
  if (block.status === 'unavailable') return shell(<p className="text-xs text-slate-600 dark:text-slate-300">Indisponible : {block.reason}</p>);
  if (block.status === 'no_reservations' || !block.result) return shell(<p className="text-xs text-slate-600 dark:text-slate-300">Aucune réservation importée sur la période.</p>);

  const r = block.result;
  const nights = r.nights.filter(n => n.rawRoomsOtb > 0);
  const shown = showAllNights ? nights : nights.slice(0, 31);
  const raw = nights.reduce((s, n) => s + n.rawRoomsOtb, 0);
  const expected = nights.reduce((s, n) => s + n.expectedRoomsOtb, 0);
  const ceiling = nights.reduce((s, n) => s + n.roomsWithUnestimatedSlices, 0);
  const lateSlices = r.pooled.buckets.filter(b => b.toDays <= 7);

  return shell(
    <div className="space-y-4">
      {block.perimeter === 'partial_source' && (
        <p className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
          Périmètre partiel : réservations de la source « {block.sourceSystem} » seulement, pas tout l’hôtel (aucune source de référence complète configurée).
        </p>
      )}
      {r.warnings.map(w => <p key={w} role="note" className="rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-700 dark:bg-slate-800/60 dark:text-slate-200">{w}</p>)}

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        <div className="rounded-xl border border-slate-200 p-3 dark:border-slate-700"><p className="text-xs text-slate-500">Nuitées au carnet (brut)</p><p className="text-lg font-bold tabular-nums">{fmt1(raw)}</p></div>
        <div className="rounded-xl border border-slate-200 p-3 dark:border-slate-700"><p className="text-xs text-slate-500">Nuitées attendues</p><p className="text-lg font-bold tabular-nums">{fmt1(expected)}</p></div>
        <div className="rounded-xl border border-slate-200 p-3 dark:border-slate-700"><p className="text-xs text-slate-500">Dont nuitées en plafond</p><p className="text-lg font-bold tabular-nums">{fmt1(ceiling)}</p><p className="text-[11px] text-slate-500">tranche de délai sans estimation : rien n’y est retiré</p></div>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full min-w-[520px] text-left text-xs tabular-nums">
          <thead className="text-slate-500"><tr><th className="py-1.5">Nuit</th><th className="text-right">Brut</th><th className="text-right">Attendu</th><th className="text-right">± écart type</th><th className="text-right">En plafond</th></tr></thead>
          <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
            {shown.map(n => (
              <tr key={n.stayDate} className={roomCount && n.rawRoomsOtb > roomCount ? 'bg-rose-50/60 dark:bg-rose-950/20' : undefined}>
                <td className="py-1.5">{dayLabel(n.stayDate)}</td>
                <td className="text-right">{n.rawRoomsOtb}</td>
                <td className="text-right font-semibold">{fmt1(n.expectedRoomsOtb)}</td>
                <td className="text-right">{fmt1(n.standardDeviationRooms)}</td>
                <td className="text-right">{n.roomsWithUnestimatedSlices || '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {roomCount ? <p className="mt-1 text-[11px] text-slate-500">Lignes en rose : carnet brut au-dessus de la capacité ({roomCount} chambres).</p> : null}
        {nights.length > 31 && (
          <button type="button" onClick={() => setShowAllNights(v => !v)} className="mt-2 text-xs font-semibold text-violet-700 hover:underline dark:text-violet-300">
            {showAllNights ? 'Afficher les 31 premières nuits' : `Afficher les ${nights.length} nuits`}
          </button>
        )}
      </div>

      {r.channelSummary.length > 0 && (
        <div className="overflow-x-auto">
          <h3 className="mb-2 text-sm font-bold text-slate-800 dark:text-slate-100">Par canal (nuitées de la période)</h3>
          <table className="w-full min-w-[520px] text-left text-xs tabular-nums">
            <thead className="text-slate-500"><tr><th className="py-1.5">Canal</th><th className="text-right">Brut</th><th className="text-right">Attendu</th><th className="text-right">Probabilité moyenne</th><th className="text-right">Base J-7 à J-0</th></tr></thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {r.channelSummary.slice(0, 10).map(c => {
                const curve = r.channels.find(x => x.channel === c.channel);
                const late = curve?.buckets.filter(b => b.toDays <= 7) ?? [];
                const basis = late.every(b => b.basis === 'channel') ? 'canal' : late.some(b => b.basis === 'channel') ? 'canal + tous canaux' : late.every(b => b.basis === 'unknown') ? 'inconnue' : 'tous canaux';
                return (
                  <tr key={c.channel}>
                    <td className="py-1.5">{c.channel}</td>
                    <td className="text-right">{c.rawRoomNights}</td>
                    <td className="text-right font-semibold">{fmt1(c.expectedRoomNights)}</td>
                    <td className="text-right">{c.rawRoomNights ? `${Math.round(100 * c.expectedRoomNights / c.rawRoomNights)} %` : '—'}</td>
                    <td className="text-right text-slate-500">{basis}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {'restrictionAdvice' in block && block.restrictionAdvice && (
        <div className="space-y-2">
          <h3 className="text-sm font-bold text-slate-800 dark:text-slate-100">Annulations tardives par durée de séjour : propositions à valider</h3>
          {block.restrictionAdvice.proposals.length === 0 ? (
            <p className="text-xs text-slate-600 dark:text-slate-300">
              Aucun profil de durée ne s’annule significativement plus que les autres dans les {block.restrictionAdvice.lateWindowDays} derniers jours ({block.restrictionAdvice.judgedBookings} réservations jugées) : aucune restriction proposée.
            </p>
          ) : block.restrictionAdvice.proposals.map(p => (
            <div key={p.id} className="rounded-xl border border-amber-200 bg-amber-50/60 p-3 text-xs text-slate-800 dark:border-amber-900 dark:bg-amber-950/30 dark:text-slate-100">
              <p className="font-semibold">Proposition — {p.profile} · non appliquée, non envoyée</p>
              <p className="mt-1">{p.explanation}</p>
              <ul className="mt-2 list-disc space-y-0.5 pl-5">{p.options.map(o => <li key={o}>{o}</li>)}</ul>
              <p className="mt-2 font-semibold">Risques</p>
              <ul className="list-disc space-y-0.5 pl-5">{p.risks.map(o => <li key={o}>{o}</li>)}</ul>
              <p className="mt-2 text-slate-500">Réservations actives à venir concernées : {p.evidence.activeFutureBookingsInProfile} sur {p.evidence.activeFutureBookings}.</p>
            </div>
          ))}
          {block.restrictionAdvice.warnings.map(w => <p key={w} role="note" className="text-[11px] text-slate-500">{w}</p>)}
        </div>
      )}

      <details className="text-xs text-slate-600 dark:text-slate-300">
        <summary className="cursor-pointer font-semibold">Méthode et limites</summary>
        <ul className="mt-2 list-disc space-y-1 pl-5">
          <li>Pour chaque tranche de délai (J-730…J-180, …, J-3 à J-2, J-1 à J-0), taux de survie = 1 − chambres annulées dans la tranche ÷ chambres actives au début de la tranche, sur les réservations dont toute la tranche est passée.</li>
          <li>Moins de {r.minExposed} chambres observées pour un canal : la tranche reprend le taux tous canaux. Moins de {r.minExposed} tous canaux : pas d’estimation, rien n’est retiré (plafond).</li>
          <li>Probabilité d’une réservation = produit des taux des tranches qui lui restent ; la tranche en cours au prorata.</li>
          <li>Les taux sont mesurés à une date et appliqués aux autres dates : une saison particulière (ex. vagues de réservations pour visas) se reporte sur toute la période.</li>
          <li>No-show non mesuré ; réservation modifiée prise dans son état actuel ; l’écart type ne couvre que le hasard des annulations, pas l’erreur sur les taux.</li>
          <li>Taux tous canaux, J-7 à J-0 : {lateSlices.map(b => `J-${b.toDays}→J-${b.fromDays} ${b.survival == null ? 'inconnu' : `${Math.round(100 * b.survival)} %`} (${b.exposedRooms} ch.)`).join(' · ')}.</li>
        </ul>
      </details>
    </div>
  );
};
