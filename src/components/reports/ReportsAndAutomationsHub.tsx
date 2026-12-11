import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertTriangle, ArrowRight, Download, FileText, Loader2, RefreshCw } from 'lucide-react';
import { Hotel } from '../../types';
import { useAuth } from '../../auth/AuthProvider';
import { downloadGenericCsv } from '../../utils/helpers';
import { getPerformanceSummary, type PerformanceSummaryResponse } from '../../services/revenueApiClient';
import { ExpectedOnTheBooksPanel } from './ExpectedOnTheBooksPanel';
import { calculateVariationPct, calculateVariationPoints } from '../../domain/revenueMetrics';

/**
 * Rapports d'activité construits uniquement sur les données de l'établissement :
 * - réalisé quotidien importé, carnet de réservations et budget : Edge Function performance-summary
 *   (calcul serveur par le référentiel KPI, aucun recalcul dans l'écran) ;
 * - journal réel des décisions tarifaires (rm_decision_audit_logs).
 * La version précédente affichait des tableaux figés (novembre 2026) badgés « en direct » : retirée.
 */

interface ReportsAndAutomationsHubProps {
  hotel?: Hotel;
  onShowToast: (message: string) => void;
  onNavigateToDecisionCenter?: () => void;
}

type PeriodKey = 'last30' | 'monthToDate' | 'lastMonth' | 'next30';

type DecisionLog = {
  id: string; stay_date: string | null; action_type: string; previous_rate: number | null; suggested_rate: number | null;
  final_rate: number | null; reason_code: string | null; reason_text: string | null; created_at: string;
};

const iso = (d: Date) => d.toISOString().slice(0, 10);
const addDays = (d: Date, n: number) => new Date(d.getTime() + n * 86_400_000);
const shiftYear = (isoDate: string, years: number) => { const d = new Date(`${isoDate}T00:00:00Z`); d.setUTCFullYear(d.getUTCFullYear() + years); return iso(d); };

function periodRange(key: PeriodKey): { from: string; to: string; label: string; future: boolean } {
  const today = new Date();
  const todayIso = iso(today);
  if (key === 'next30') return { from: todayIso, to: iso(addDays(today, 29)), label: '30 prochains jours (carnet)', future: true };
  if (key === 'monthToDate') {
    const first = `${todayIso.slice(0, 8)}01`;
    return { from: first, to: iso(addDays(today, -1)) < first ? first : iso(addDays(today, -1)), label: 'Mois en cours (jusqu’à hier)', future: false };
  }
  if (key === 'lastMonth') {
    const firstThis = new Date(`${todayIso.slice(0, 8)}01T00:00:00Z`);
    const lastPrev = addDays(firstThis, -1);
    return { from: `${iso(lastPrev).slice(0, 8)}01`, to: iso(lastPrev), label: 'Mois précédent', future: false };
  }
  return { from: iso(addDays(today, -30)), to: iso(addDays(today, -1)), label: '30 derniers jours', future: false };
}

const ACTION_LABELS: Record<string, string> = {
  accepted: 'Acceptée', modified: 'Modifiée', rejected: 'Rejetée', applied: 'Appliquée', expired: 'Expirée',
};

const fmtPct = (v: number | null | undefined) => (v == null ? '—' : `${v.toLocaleString('fr-FR', { maximumFractionDigits: 1 })} %`);
const fmtMoney = (v: number | null | undefined, currency: string, digits = 0) =>
  v == null ? '—' : v.toLocaleString('fr-FR', { style: 'currency', currency, maximumFractionDigits: digits, minimumFractionDigits: digits });
const fmtInt = (v: number | null | undefined) => (v == null ? '—' : v.toLocaleString('fr-FR'));
const fmtVar = (v: number | null, unit: '%' | 'pts') => (v == null ? '' : `${v > 0 ? '+' : ''}${v.toLocaleString('fr-FR', { maximumFractionDigits: 1 })} ${unit}`);

export const ReportsAndAutomationsHub: React.FC<ReportsAndAutomationsHubProps> = ({ hotel, onShowToast, onNavigateToDecisionCenter }) => {
  const { supabase } = useAuth();
  const [periodKey, setPeriodKey] = useState<PeriodKey>('last30');
  const [lastYear, setLastYear] = useState<PerformanceSummaryResponse | null>(null);
  const [bookings, setBookings] = useState<PerformanceSummaryResponse | null>(null);
  const [bookingsError, setBookingsError] = useState<string | null>(null);
  const [decisions, setDecisions] = useState<DecisionLog[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const currency = hotel?.currency || 'EUR';
  const range = useMemo(() => periodRange(periodKey), [periodKey]);

  const load = useCallback(async () => {
    if (!supabase || !hotel?.id) return;
    setLoading(true);
    setError(null);
    setBookingsError(null);
    const [current, previousYear, decisionResult] = await Promise.allSettled([
      getPerformanceSummary(supabase, hotel.id, range.from, range.to),
      range.future ? Promise.resolve(null) : getPerformanceSummary(supabase, hotel.id, shiftYear(range.from, -1), shiftYear(range.to, -1)),
      supabase.from('rm_decision_audit_logs')
        .select('id,stay_date,action_type,previous_rate,suggested_rate,final_rate,reason_code,reason_text,created_at')
        .eq('hotel_id', hotel.id).order('created_at', { ascending: false }).limit(500),
    ]);
    if (current.status === 'fulfilled') setBookings(current.value);
    else { setBookings(null); setBookingsError(current.reason?.message || 'Synthèse de performance indisponible.'); }
    setLastYear(previousYear.status === 'fulfilled' ? previousYear.value : null);
    if (decisionResult.status === 'fulfilled' && !decisionResult.value.error) setDecisions((decisionResult.value.data ?? []) as DecisionLog[]);
    else { setDecisions([]); setError('Lecture du journal des décisions impossible.'); }
    setLoading(false);
  }, [supabase, hotel?.id, range.from, range.to, range.future]);

  useEffect(() => { void load(); }, [load]);

  const realised = bookings?.realised ?? null;
  const summary = realised?.period ?? null;
  const summaryLastYear = lastYear?.realised?.period ?? null;
  const realisedDays = realised?.daily.length ?? 0;
  const expectedDays = realisedDays + (realised?.missingDates.length ?? 0);

  const decisionsInPeriod = useMemo(() => decisions.filter(d => d.created_at.slice(0, 10) >= range.from && d.created_at.slice(0, 10) <= (range.future ? iso(new Date()) : range.to)), [decisions, range]);
  const decisionCounts = useMemo(() => decisionsInPeriod.reduce<Record<string, number>>((acc, d) => { acc[d.action_type] = (acc[d.action_type] ?? 0) + 1; return acc; }, {}), [decisionsInPeriod]);

  const exportActuals = () => {
    if (!realised?.daily.length) { onShowToast('Aucun réalisé importé sur cette période : rien à exporter.'); return; }
    downloadGenericCsv(`flowtym_realise_${range.from}_${range.to}.csv`,
      ['Date', 'Chambres vendues', 'Chambres disponibles', 'CA hébergement', 'Occupation %', 'ADR', 'RevPAR'],
      realised.daily.map(r => [r.stayDate, r.roomNightsSold, r.availableRoomNights, r.roomRevenueNet, r.occupancyPct, r.adr, r.revpar]));
    onShowToast(`Export du réalisé : ${realised.daily.length} jour(s).`);
  };
  const exportDecisions = () => {
    if (!decisions.length) { onShowToast('Aucune décision tarifaire enregistrée : rien à exporter.'); return; }
    downloadGenericCsv(`flowtym_decisions_${iso(new Date())}.csv`,
      ['Décidée le', 'Date de séjour', 'Action', 'Tarif précédent', 'Tarif proposé', 'Tarif retenu', 'Motif', 'Commentaire'],
      decisions.map(d => [d.created_at, d.stay_date, ACTION_LABELS[d.action_type] ?? d.action_type, d.previous_rate, d.suggested_rate, d.final_rate, d.reason_code, d.reason_text]));
    onShowToast(`Export du journal : ${decisions.length} décision(s).`);
  };

  if (!hotel) {
    return <section className="rounded-2xl border border-slate-200 bg-white p-6 text-sm text-slate-600 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300">Sélectionnez un établissement pour afficher ses rapports.</section>;
  }

  const bookingPeriod = bookings?.performance?.period ?? null;
  const bookingPartial = bookings?.performance?.partial ?? true;

  return (
    <section className="space-y-5">
      <header className="flex flex-wrap items-start justify-between gap-4 rounded-2xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900">
        <div>
          <p className="text-xs font-bold uppercase tracking-wider text-violet-700 dark:text-violet-300">Revenue Management · Rapports</p>
          <h1 className="mt-1 text-2xl font-bold text-slate-900 dark:text-white">Rapport d’activité</h1>
          <p className="mt-1 max-w-3xl text-sm text-slate-500 dark:text-slate-400">{hotel.name} · calculé uniquement sur les données importées de l’établissement, avec les formules du référentiel KPI. Une valeur absente est affichée « — », jamais 0.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div role="tablist" aria-label="Période du rapport" className="flex flex-wrap gap-1 rounded-xl bg-slate-100 p-1 dark:bg-slate-800">
            {(['last30', 'monthToDate', 'lastMonth', 'next30'] as PeriodKey[]).map(k => (
              <button key={k} type="button" role="tab" aria-selected={periodKey === k} onClick={() => setPeriodKey(k)}
                className={`rounded-lg px-3 py-1.5 text-xs font-semibold ${periodKey === k ? 'bg-white text-violet-700 shadow-sm dark:bg-slate-900 dark:text-violet-300' : 'text-slate-600 hover:text-slate-900 dark:text-slate-300'}`}>
                {periodRange(k).label}
              </button>
            ))}
          </div>
          <button type="button" onClick={() => void load()} disabled={loading} aria-label="Actualiser le rapport"
            className="inline-flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200">
            <RefreshCw size={16} className={loading ? 'animate-spin' : ''} />
          </button>
        </div>
      </header>

      {error && <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-900 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-100">{error}</div>}

      {loading ? (
        <div className="flex items-center gap-2 rounded-2xl border border-slate-200 bg-white p-6 text-sm text-slate-500 dark:border-slate-800 dark:bg-slate-900"><Loader2 size={16} className="animate-spin" /> Chargement…</div>
      ) : (
        <>
          {!range.future && (
            <div className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
              <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-base font-bold text-slate-900 dark:text-white">Réalisé · {range.label}</h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    {range.from} → {range.to} · {realisedDays}/{expectedDays} jour(s) importé(s) · comparaison à la même période un an plus tôt.
                  </p>
                </div>
                <button type="button" onClick={exportActuals} className="inline-flex items-center gap-2 rounded-xl border border-slate-200 px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200">
                  <Download size={14} /> Exporter le réalisé (CSV)
                </button>
              </div>
              {summary ? (
                <>
                  {realisedDays < expectedDays && (
                    <p className="mb-3 flex items-center gap-2 text-xs font-semibold text-amber-700 dark:text-amber-300"><AlertTriangle size={14} /> Période incomplète : {expectedDays - realisedDays} jour(s) sans réalisé importé. Les totaux ne couvrent que les jours présents.</p>
                  )}
                  <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
                    <Kpi label="Occupation" value={fmtPct(summary.occupancyPct)} delta={fmtVar(calculateVariationPoints(summary.occupancyPct, summaryLastYear?.occupancyPct ?? null), 'pts')} />
                    <Kpi label="ADR" value={fmtMoney(summary.adr, currency, 2)} delta={fmtVar(calculateVariationPct(summary.adr, summaryLastYear?.adr ?? null), '%')} />
                    <Kpi label="RevPAR" value={fmtMoney(summary.revpar, currency, 2)} delta={fmtVar(calculateVariationPct(summary.revpar, summaryLastYear?.revpar ?? null), '%')} />
                    <Kpi label="CA hébergement" value={fmtMoney(summary.roomRevenueNet, currency)} delta={fmtVar(calculateVariationPct(summary.roomRevenueNet, summaryLastYear?.roomRevenueNet ?? null), '%')} />
                    <Kpi label="Nuitées vendues" value={fmtInt(summary.roomNightsSold)} delta={fmtVar(calculateVariationPct(summary.roomNightsSold, summaryLastYear?.roomNightsSold ?? null), '%')} />
                  </div>
                  {!summaryLastYear && <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">Pas de réalisé importé un an plus tôt : aucune comparaison N-1.</p>}
                </>
              ) : (
                <Empty text={bookingsError ? `Synthèse indisponible : ${bookingsError}` : realisedDays ? 'Le chiffre d’affaires manque sur au moins un jour importé : les totaux de la période ne sont pas calculés.' : 'Aucun réalisé quotidien importé sur cette période. Importez le rapport de production journalier du PMS dans « Données & Inventaire ».'} />
              )}
            </div>
          )}

          <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
            <div className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
              <h2 className="text-base font-bold text-slate-900 dark:text-white">Carnet de réservations · {range.label}</h2>
              <p className="mb-3 text-xs text-slate-500 dark:text-slate-400">État connu à {bookings ? new Date(bookings.asOf).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' }) : '—'}, d’après la source de réservations de référence. Pour les dates futures, il s’agit du carnet, pas du réalisé.</p>
              {bookingsError ? <Empty text={`Synthèse indisponible : ${bookingsError}`} /> :
                bookings?.importedTables === 'table_absent_migration_not_applied' ? <Empty text="Les tables d’import ne sont pas encore installées sur cette base : aucune réservation détaillée n’est lisible." /> :
                bookingPartial || !bookingPeriod ? (
                  <Empty text={bookings?.sources.sources.length
                    ? 'Seules des sources partielles (ex. D-EDGE) ont été importées : elles ne couvrent pas tout l’hôtel, aucun total n’est affiché.'
                    : 'Aucune liste de réservations PMS importée : le carnet détaillé (annulations, délai de réservation, durée de séjour) n’est pas disponible.'} />
                ) : (
                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                    <Kpi label="Nuitées au carnet" value={fmtInt(bookingPeriod.roomNightsOtb)} />
                    <Kpi label="ADR carnet" value={fmtMoney(bookingPeriod.adr, currency, 2)} />
                    <Kpi label="Occupation carnet" value={fmtPct(bookingPeriod.occupancyPct)} />
                    <Kpi label="Taux d’annulation" value={fmtPct(bookingPeriod.cancellationRatePct)} />
                    <Kpi label="Délai moyen de réservation" value={bookingPeriod.leadTimeDays == null ? '—' : `${bookingPeriod.leadTimeDays.toLocaleString('fr-FR', { maximumFractionDigits: 1 })} j`} />
                    <Kpi label="Durée moyenne de séjour" value={bookingPeriod.alosNights == null ? '—' : `${bookingPeriod.alosNights.toLocaleString('fr-FR', { maximumFractionDigits: 1 })} nuit(s)`} />
                    {(bookingPeriod.nightsOverCapacity ?? 0) > 0 && (
                      <p role="alert" className="col-span-full rounded-lg bg-rose-50 px-3 py-2 text-xs text-rose-900 dark:bg-rose-950/40 dark:text-rose-200">
                        {bookingPeriod.nightsOverCapacity} nuit(s) avec plus de chambres réservées que la capacité de l’hôtel : donnée impossible (source partielle, doublons ou réservations non honorées). L’occupation n’est pas calculée et le moteur maintient les tarifs de ces nuits.
                      </p>
                    )}
                  </div>
                )}
              {bookings && bookings.budget.length > 0 && (
                <div className="mt-4 overflow-x-auto">
                  <h3 className="mb-2 text-sm font-bold text-slate-800 dark:text-slate-100">Comparaison au budget</h3>
                  <table className="w-full min-w-[480px] text-left text-xs tabular-nums">
                    <thead className="text-slate-500"><tr><th className="py-1.5">Période</th><th className="text-right">CA réalisé / carnet</th><th className="text-right">CA budget</th><th className="text-right">Écart</th><th className="text-right">Occ. écart</th></tr></thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {bookings.budget.map(b => (
                        <tr key={`${b.granularity}-${b.periodStart}`}>
                          <td className="py-1.5">{b.granularity === 'month' ? b.periodStart.slice(0, 7) : b.periodStart}</td>
                          <td className="text-right">{fmtMoney(b.actual.roomRevenueNet, currency)}</td>
                          <td className="text-right">{fmtMoney(b.target.roomRevenueNet, currency)}</td>
                          <td className="text-right">{fmtVar(b.variance.roomRevenuePct, '%') || '—'}</td>
                          <td className="text-right">{fmtVar(b.variance.occupancyPoints, 'pts') || '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            <div className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-base font-bold text-slate-900 dark:text-white">Décisions tarifaires</h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400">Journal du Centre de décisions RM, décisions prises sur la période.</p>
                </div>
                <div className="flex gap-2">
                  <button type="button" onClick={exportDecisions} className="inline-flex items-center gap-2 rounded-xl border border-slate-200 px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200"><Download size={14} /> Journal (CSV)</button>
                  {onNavigateToDecisionCenter && <button type="button" onClick={onNavigateToDecisionCenter} className="inline-flex items-center gap-1 rounded-xl bg-violet-600 px-3 py-2 text-xs font-semibold text-white hover:bg-violet-700">Décisions RM <ArrowRight size={14} /></button>}
                </div>
              </div>
              {decisionsInPeriod.length ? (
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                  {Object.entries(ACTION_LABELS).filter(([k]) => decisionCounts[k]).map(([k, label]) => <Kpi key={k} label={label} value={fmtInt(decisionCounts[k])} />)}
                </div>
              ) : <Empty text="Aucune décision tarifaire enregistrée sur cette période." />}
            </div>
          </div>

          {bookings?.expectedOnTheBooks && <ExpectedOnTheBooksPanel block={bookings.expectedOnTheBooks} roomCount={typeof hotel.roomCount === 'number' && hotel.roomCount > 0 ? hotel.roomCount : null} />}

          <p className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400"><FileText size={14} /> Rapports PDF, envois automatiques (e-mail, Slack) et rapport propriétaire : non disponibles tant qu’ils ne sont pas branchés sur ces mêmes données.</p>
        </>
      )}
    </section>
  );
};

const Kpi: React.FC<{ label: string; value: string; delta?: string }> = ({ label, value, delta }) => (
  <div className="rounded-xl border border-slate-200 p-3 dark:border-slate-800">
    <p className="text-xs font-medium text-slate-500 dark:text-slate-400">{label}</p>
    <p className="mt-1 text-xl font-bold tabular-nums text-slate-900 dark:text-white">{value}</p>
    {delta ? <p className={`mt-0.5 text-xs font-semibold tabular-nums ${delta.startsWith('+') ? 'text-emerald-700 dark:text-emerald-400' : delta.startsWith('-') ? 'text-rose-700 dark:text-rose-400' : 'text-slate-500'}`}>{delta} vs N-1</p> : null}
  </div>
);

const Empty: React.FC<{ text: string }> = ({ text }) => (
  <div className="rounded-xl border border-dashed border-slate-300 p-4 text-sm text-slate-600 dark:border-slate-700 dark:text-slate-300">{text}</div>
);
