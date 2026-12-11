import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Database, Loader2, RefreshCw, TrendingUp } from 'lucide-react';
import { Area, CartesianGrid, ComposedChart, Legend, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { Hotel, EventItem } from '../../types';
import { useAuth } from '../../auth/AuthProvider';
import { generateBaselineForecast, getHotelForecasts } from '../../services/revenueApiClient';
import { calculateOccupancyPct } from '../../domain/revenueMetrics';
import { readAllPages, truncatedReadMessage } from '../../../supabase/functions/revenue-api/_shared/pagedRead.ts';

interface DemandForecastViewProps {
  hotel?: Hotel;
  events?: EventItem[];
  onSelectEvent?: (event: EventItem) => void;
  onGoToMarket?: () => void;
  onGoToImport?: () => void;
}

type ForecastRow = {
  stay_date: string;
  forecast_run_id: string;
  occupancy_p10: number | null;
  occupancy_p50: number | null;
  occupancy_p90: number | null;
  adr_p50: number | null;
  revpar_p50: number | null;
  drivers: Array<{ sampleCount?: number }> | null;
  revenue_forecast_runs: { model_name: string; model_version: string; as_of: string; run_status: string } | null;
};

type OtbRow = { stay_date: string; snapshot_at: string; rooms_otb: number | null; room_type_id: string | null };

const HORIZON_DAYS = 60;
const MANAGER_ROLES = ['super_admin', 'admin', 'revenue_manager'];

// Libellés métier des modèles de référence calculés par l'Edge Function (forecastingIsBaselineOnly).
const MODEL_LABELS: Record<string, { label: string; help: string }> = {
  seasonal_naive_same_month_weekday: { label: 'Même mois, même jour de semaine', help: 'Médiane des jours comparables (même mois, même jour de semaine) de l’historique importé.' },
  same_weekday_last_year: { label: 'Même jour de semaine, année précédente', help: 'Réalisé du jour équivalent un an plus tôt.' },
  seasonal_average_same_month: { label: 'Moyenne saisonnière du mois', help: 'Répartition des jours du même mois dans l’historique.' },
  pickup_historical_comparable: { label: 'Pickup historique comparable', help: 'Dates passées observées au même délai avant arrivée.' },
};

const isoDate = (d: Date) => d.toISOString().slice(0, 10);
const addDays = (d: Date, n: number) => new Date(d.getTime() + n * 86_400_000);
const fmtPct = (v: number | null | undefined) => (v == null ? '—' : `${v.toLocaleString('fr-FR', { maximumFractionDigits: 1 })} %`);
const fmtMoney = (v: number | null | undefined, currency: string) =>
  v == null ? '—' : v.toLocaleString('fr-FR', { style: 'currency', currency, maximumFractionDigits: 0 });
const fmtDay = (iso: string) => new Date(`${iso}T00:00:00`).toLocaleDateString('fr-FR', { weekday: 'short', day: '2-digit', month: 'short' });

/**
 * Prévision de demande : lit les prévisions persistées (daily_demand_forecasts) et le carnet
 * actuel (snapshots OTB). Aucune valeur n'est inventée : sans historique importé, l'Edge Function
 * ne produit aucune date et l'écran le dit.
 */
export const DemandForecastView: React.FC<DemandForecastViewProps> = ({ hotel, onGoToImport }) => {
  const { supabase, user } = useAuth();
  const [rows, setRows] = useState<ForecastRow[]>([]);
  const [otb, setOtb] = useState<OtbRow[]>([]);
  const [model, setModel] = useState<string>('');
  const [loading, setLoading] = useState(true);
  const [computing, setComputing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const canCompute = !!user && MANAGER_ROLES.includes(user.role);
  const currency = hotel?.currency || 'EUR';

  const range = useMemo(() => {
    const today = new Date();
    return { from: isoDate(today), to: isoDate(addDays(today, HORIZON_DAYS - 1)) };
  }, []);

  const load = useCallback(async () => {
    if (!supabase || !hotel?.id) return;
    setLoading(true);
    setError(null);
    try {
      const [forecastResult, otbResult] = await Promise.all([
        getHotelForecasts(supabase, hotel.id, range.from, range.to),
        // Lecture paginée : un .limit(5000) était coupé à 1 000 lignes par Supabase, sans erreur.
        readAllPages<any>(() => supabase.from('hotel_reservation_snapshots')
          .select('id,stay_date,snapshot_at,rooms_otb,room_type_id')
          .eq('hotel_id', hotel.id).is('room_type_id', null)
          .in('source_status', ['live', 'imported', 'real'])
          .gte('stay_date', range.from).lte('stay_date', range.to)
          .order('snapshot_at', { ascending: false }).order('id'), { maxRows: 100_000 }),
      ]);
      if (otbResult.status === 'truncated') throw new Error(truncatedReadMessage('Carnet (OTB)', otbResult.maxRows));
      setRows((forecastResult.data ?? []) as ForecastRow[]);
      setOtb(otbResult.error ? [] : (otbResult.rows as OtbRow[]));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Lecture des prévisions impossible.');
    } finally {
      setLoading(false);
    }
  }, [supabase, hotel?.id, range.from, range.to]);

  useEffect(() => { void load(); }, [load]);

  // Dernier run terminé par modèle : on n'affiche jamais un mélange de runs.
  const latestRunByModel = useMemo(() => {
    const byModel = new Map<string, { runId: string; asOf: string }>();
    for (const r of rows) {
      const run = r.revenue_forecast_runs;
      if (!run || run.run_status !== 'completed') continue;
      const current = byModel.get(run.model_name);
      if (!current || run.as_of > current.asOf) byModel.set(run.model_name, { runId: r.forecast_run_id, asOf: run.as_of });
    }
    return byModel;
  }, [rows]);

  const models = useMemo(() => [...latestRunByModel.keys()], [latestRunByModel]);
  const activeModel = model && latestRunByModel.has(model) ? model : (models.includes('seasonal_naive_same_month_weekday') ? 'seasonal_naive_same_month_weekday' : models[0] ?? '');
  const activeRun = activeModel ? latestRunByModel.get(activeModel) : undefined;

  const latestOtbByDate = useMemo(() => {
    const map = new Map<string, number>();
    for (const r of otb) if (!map.has(r.stay_date) && r.rooms_otb != null) map.set(r.stay_date, r.rooms_otb);
    return map;
  }, [otb]);

  const series = useMemo(() => {
    if (!activeRun) return [];
    return rows
      .filter(r => r.forecast_run_id === activeRun.runId)
      .sort((a, b) => a.stay_date.localeCompare(b.stay_date))
      .map(r => {
        const roomsOtb = latestOtbByDate.get(r.stay_date);
        const otbPct = roomsOtb != null && hotel?.roomCount ? calculateOccupancyPct(roomsOtb, hotel.roomCount) : null;
        return {
          date: r.stay_date,
          label: fmtDay(r.stay_date),
          p10: r.occupancy_p10,
          p50: r.occupancy_p50,
          p90: r.occupancy_p90,
          band: r.occupancy_p10 != null && r.occupancy_p90 != null ? [r.occupancy_p10, r.occupancy_p90] : null,
          adr: r.adr_p50,
          revpar: r.revpar_p50,
          otbPct: otbPct == null ? null : Math.round(otbPct * 10) / 10,
          roomsOtb: roomsOtb ?? null,
          samples: r.drivers?.[0]?.sampleCount ?? null,
        };
      });
  }, [rows, activeRun, latestOtbByDate, hotel?.roomCount]);

  const compute = async () => {
    if (!supabase || !hotel?.id) return;
    setComputing(true);
    setError(null);
    setNotice(null);
    try {
      const result = await generateBaselineForecast(supabase, hotel.id, range.from, range.to);
      const forecastDates = Math.max(0, ...result.models.map(m => m.datesForecast));
      setNotice(forecastDates > 0
        ? `Prévision calculée sur ${forecastDates} date(s) à partir de l'historique importé.`
        : "Aucune date n'a pu être prévue : l'historique importé est insuffisant (au moins 1 à 3 jours comparables par modèle).");
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Calcul de la prévision impossible.');
    } finally {
      setComputing(false);
    }
  };

  const summary = useMemo(() => {
    const p50 = series.map(s => s.p50).filter((v): v is number => v != null);
    const revpar = series.map(s => s.revpar).filter((v): v is number => v != null);
    const gaps = series.filter(s => s.p50 != null && s.otbPct != null).map(s => (s.p50 as number) - (s.otbPct as number));
    return {
      avgOcc: p50.length ? p50.reduce((a, b) => a + b, 0) / p50.length : null,
      avgRevpar: revpar.length ? revpar.reduce((a, b) => a + b, 0) / revpar.length : null,
      datesToFill: gaps.filter(g => g >= 15).length,
      comparedDates: gaps.length,
    };
  }, [series]);

  if (!hotel) {
    return <section className="rounded-2xl border border-slate-200 bg-white p-6 text-sm text-slate-600 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300">Sélectionnez un établissement pour afficher ses prévisions.</section>;
  }

  return (
    <section className="space-y-5">
      <header className="flex flex-wrap items-start justify-between gap-4 rounded-2xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900">
        <div>
          <p className="text-xs font-bold uppercase tracking-wider text-violet-700 dark:text-violet-300">Revenue Management · Prévision</p>
          <h1 className="mt-1 text-2xl font-bold text-slate-900 dark:text-white">Prévisions de demande</h1>
          <p className="mt-1 max-w-3xl text-sm text-slate-500 dark:text-slate-400">
            {hotel.name} · {HORIZON_DAYS} prochains jours. Prévision de référence (statistique simple sur l’historique importé), comparée au carnet de réservations actuel. Ce n’est pas encore un modèle prédictif avancé.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" onClick={() => void load()} disabled={loading}
            className="inline-flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200">
            <RefreshCw size={16} className={loading ? 'animate-spin' : ''} /> Actualiser
          </button>
          {canCompute ? (
            <button type="button" onClick={() => void compute()} disabled={computing}
              className="inline-flex items-center gap-2 rounded-xl bg-violet-600 px-4 py-2 text-sm font-semibold text-white hover:bg-violet-700 disabled:opacity-60">
              {computing ? <Loader2 size={16} className="animate-spin" /> : <TrendingUp size={16} />}
              {computing ? 'Calcul en cours…' : `Calculer la prévision (${HORIZON_DAYS} j)`}
            </button>
          ) : (
            <span className="rounded-xl bg-slate-100 px-3 py-2 text-xs font-semibold text-slate-600 dark:bg-slate-800 dark:text-slate-300">Lecture seule</span>
          )}
        </div>
      </header>

      {error && <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-900 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-100">{error}</div>}
      {notice && <div role="status" className="rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-900 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-100">{notice}</div>}

      {loading ? (
        <div className="flex items-center gap-2 rounded-2xl border border-slate-200 bg-white p-6 text-sm text-slate-500 dark:border-slate-800 dark:bg-slate-900"><Loader2 size={16} className="animate-spin" /> Chargement des prévisions…</div>
      ) : series.length === 0 ? (
        <div role="status" className="rounded-2xl border border-amber-200 bg-amber-50 p-6 text-amber-950 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-100">
          <div className="flex items-start gap-3">
            <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0" />
            <div className="space-y-2 text-sm">
              <h2 className="text-base font-bold">Aucune prévision enregistrée pour les {HORIZON_DAYS} prochains jours</h2>
              <p>La prévision se calcule à partir des réalisations quotidiennes importées (occupation, ADR) de l’hôtel. Sans historique, aucune valeur n’est affichée plutôt qu’une estimation inventée.</p>
              <p className="flex flex-wrap items-center gap-2">
                <Database size={16} />
                {canCompute ? 'Importez l’historique puis lancez « Calculer la prévision ».' : 'Un revenue manager doit importer l’historique et lancer le calcul.'}
                {onGoToImport && <button type="button" onClick={onGoToImport} className="font-semibold underline">Importer des données</button>}
              </p>
            </div>
          </div>
        </div>
      ) : (
        <>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <Kpi label="Occupation prévue (médiane, moyenne)" value={fmtPct(summary.avgOcc == null ? null : Math.round(summary.avgOcc * 10) / 10)} hint={`${series.length} dates prévues`} />
            <Kpi label="RevPAR prévu (moyenne)" value={fmtMoney(summary.avgRevpar, currency)} hint="Médiane par date, moyenne simple des dates" />
            <Kpi label="Dates à remplir" value={summary.comparedDates ? String(summary.datesToFill) : '—'} hint={summary.comparedDates ? `Prévision ≥ 15 pts au-dessus du carnet, sur ${summary.comparedDates} dates comparables` : 'Aucun carnet OTB importé pour comparer'} />
            <Kpi label="Calculée le" value={activeRun ? new Date(activeRun.asOf).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' }) : '—'} hint="Relancer après chaque import" />
          </div>

          <div className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-base font-bold text-slate-900 dark:text-white">Occupation prévue et carnet actuel</h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">Bande : 10e à 90e centile des jours comparables · ligne : médiane · points : carnet de réservations actuel.</p>
              </div>
              <label className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300">
                Méthode
                <select value={activeModel} onChange={e => setModel(e.target.value)}
                  className="rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-xs font-semibold dark:border-slate-700 dark:bg-slate-800">
                  {models.map(m => <option key={m} value={m}>{MODEL_LABELS[m]?.label ?? m}</option>)}
                </select>
              </label>
            </div>
            {MODEL_LABELS[activeModel] && <p className="mb-3 text-xs text-slate-500 dark:text-slate-400">{MODEL_LABELS[activeModel].help}</p>}
            <div className="h-72 w-full">
              <ResponsiveContainer>
                <ComposedChart data={series} margin={{ top: 5, right: 10, left: 0, bottom: 5 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                  <XAxis dataKey="label" tick={{ fontSize: 11 }} interval="preserveStartEnd" minTickGap={24} />
                  <YAxis domain={[0, 100]} tickFormatter={v => `${v}%`} tick={{ fontSize: 11 }} width={44} />
                  <Tooltip formatter={(value: any, name: any) => [Array.isArray(value) ? `${value[0]} – ${value[1]} %` : `${value} %`, name]} />
                  <Legend wrapperStyle={{ fontSize: 12 }} />
                  <Area type="monotone" dataKey="band" name="Plage P10–P90" stroke="none" fill="#8b5cf6" fillOpacity={0.15} connectNulls />
                  <Line type="monotone" dataKey="p50" name="Occupation prévue (médiane)" stroke="#7c3aed" strokeWidth={2} dot={false} connectNulls />
                  <Line type="monotone" dataKey="otbPct" name="Carnet actuel (OTB)" stroke="#0f766e" strokeWidth={0} dot={{ r: 2.5, fill: '#0f766e', stroke: '#0f766e' }} activeDot={{ r: 4 }} connectNulls={false} />
                </ComposedChart>
              </ResponsiveContainer>
            </div>
          </div>

          <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
            <table className="w-full min-w-[760px] text-left text-sm">
              <thead className="bg-slate-50 text-xs uppercase tracking-wide text-slate-500 dark:bg-slate-800/60 dark:text-slate-400">
                <tr>
                  <th className="px-4 py-3">Date</th>
                  <th className="px-4 py-3 text-right">Carnet (OTB)</th>
                  <th className="px-4 py-3 text-right">Occupation prévue</th>
                  <th className="px-4 py-3 text-right">Plage P10–P90</th>
                  <th className="px-4 py-3 text-right" title="Occupation prévue moins carnet actuel. Négatif : le carnet dépasse déjà la prévision de référence.">Prévision − carnet</th>
                  <th className="px-4 py-3 text-right">ADR prévu</th>
                  <th className="px-4 py-3 text-right">RevPAR prévu</th>
                  <th className="px-4 py-3 text-right">Jours comparables</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {series.map(s => {
                  const gap = s.p50 != null && s.otbPct != null ? Math.round((s.p50 - s.otbPct) * 10) / 10 : null;
                  return (
                    <tr key={s.date} className="tabular-nums text-slate-700 dark:text-slate-200">
                      <td className="px-4 py-2.5 font-medium">{s.label}</td>
                      <td className="px-4 py-2.5 text-right">{s.otbPct == null ? '—' : `${fmtPct(s.otbPct)} (${s.roomsOtb} ch.)`}</td>
                      <td className="px-4 py-2.5 text-right font-semibold">{fmtPct(s.p50)}</td>
                      <td className="px-4 py-2.5 text-right text-slate-500">{s.p10 == null || s.p90 == null ? '—' : `${fmtPct(s.p10)} – ${fmtPct(s.p90)}`}</td>
                      <td className={`px-4 py-2.5 text-right ${gap != null && gap >= 15 ? 'font-semibold text-amber-700 dark:text-amber-300' : ''}`}>{gap == null ? '—' : `${gap > 0 ? '+' : ''}${gap.toLocaleString('fr-FR')} pts`}</td>
                      <td className="px-4 py-2.5 text-right">{fmtMoney(s.adr, currency)}</td>
                      <td className="px-4 py-2.5 text-right">{fmtMoney(s.revpar, currency)}</td>
                      <td className="px-4 py-2.5 text-right text-slate-500">{s.samples ?? '—'}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
};

const Kpi: React.FC<{ label: string; value: string; hint: string }> = ({ label, value, hint }) => (
  <div className="rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
    <p className="text-xs font-medium text-slate-500 dark:text-slate-400">{label}</p>
    <p className="mt-1 text-2xl font-bold tabular-nums text-slate-900 dark:text-white">{value}</p>
    <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">{hint}</p>
  </div>
);
