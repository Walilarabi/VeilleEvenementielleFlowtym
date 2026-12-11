import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle, ArrowDownRight, ArrowRight, ArrowUpRight, CalendarDays, CheckCircle2, ClipboardCheck,
  Database, Info, MapPin, RefreshCw, Swords,
} from 'lucide-react';
import { Bar, CartesianGrid, Cell, ComposedChart, Line, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { EventItem, EventSource, Hotel, Venue } from '../../types';
import { useAuth } from '../../auth/AuthProvider';
import {
  getHotelForecasts, getHotelRecommendations, getPerformanceSummary, type PerformanceSummaryResponse,
} from '../../services/revenueApiClient';
import { calculateAdr, calculateOccupancyPct } from '../../domain/revenueMetrics';
import {
  addDaysIso, buildWatchDates, hotelPickup7d as hotelPickupFor, COCKPIT_RULES, freshness, latestMarketObservation, summarizeCompsetPressure,
  summarizeDecisions, type CockpitEvent, type CockpitRecommendation, type WatchDate, type WatchFlag,
} from '../../domain/cockpit';
import { demandLevelLabel, DIRECTION_LABELS, proposalDirection } from '../../domain/engineLabels';
import { Badge, buttonClass, cx, EmptyState, KpiTile, PageHeader, Panel, Skeleton, type Tone } from '../ui/primitives';

interface FlowboardViewProps {
  events: EventItem[];
  sources: EventSource[];
  venues: Venue[];
  hotels: Hotel[];
  selectedHotelId: string;
  onSelectEvent: (event: EventItem) => void;
  onGoToExplorer: () => void;
  onGoToCalendar: () => void;
  onGoToSchoolHolidays?: () => void;
  onGoToOpportunities?: () => void;
  onGoToForecast?: () => void;
  onGoToImport?: () => void;
  onGoToSettings?: () => void;
}

type Load<T> = { status: 'loading' } | { status: 'error'; message: string } | { status: 'ok'; data: T };
type ForecastPoint = { stay_date: string; occupancy_p50: number | null; model: string };

/** Ordre de préférence des modèles de prévision de référence (mêmes noms que l'Edge Function). */
const FORECAST_MODEL_PREFERENCE = ['seasonal_naive_same_month_weekday', 'same_weekday_last_year', 'seasonal_average_same_month', 'pickup_historical_comparable'];
const FORECAST_MODEL_LABELS: Record<string, string> = {
  seasonal_naive_same_month_weekday: 'même mois, même jour de semaine',
  same_weekday_last_year: 'même jour, année précédente',
  seasonal_average_same_month: 'moyenne saisonnière du mois',
  pickup_historical_comparable: 'pickup historique comparable',
};

const localIso = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const fmtPct = (v: number | null | undefined, digits = 1) => (v == null ? '—' : `${v.toLocaleString('fr-FR', { maximumFractionDigits: digits })} %`);
const fmtMoney = (v: number | null | undefined, currency: string, digits = 0) =>
  v == null ? '—' : v.toLocaleString('fr-FR', { style: 'currency', currency, maximumFractionDigits: digits, minimumFractionDigits: 0 });
const fmtSigned = (v: number, suffix: string, digits = 1) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toLocaleString('fr-FR', { maximumFractionDigits: digits })}${suffix}`;
const fmtDay = (iso: string) => new Date(`${iso}T12:00:00`).toLocaleDateString('fr-FR', { weekday: 'short', day: 'numeric', month: 'short' });
const fmtDayShort = (iso: string) => new Date(`${iso}T12:00:00`).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' });
const fmtAge = (hours: number | null) => hours == null ? '' : hours < 1 ? "il y a moins d'une heure" : hours < 48 ? `il y a ${hours} h` : `il y a ${Math.round(hours / 24)} j`;
const errorMessage = (cause: unknown) => (cause instanceof Error ? cause.message : 'Erreur inconnue');

const flagTone: Record<WatchFlag['tone'], Tone> = { opportunity: 'positive', risk: 'warning', info: 'accent' };

export const FlowboardView: React.FC<FlowboardViewProps> = ({
  events, sources, hotels, selectedHotelId, onSelectEvent, onGoToCalendar, onGoToOpportunities, onGoToForecast, onGoToImport, onGoToSettings,
}) => {
  const { supabase } = useAuth();
  const hotel = hotels.find((item) => item.id === selectedHotelId) ?? hotels[0];
  const currency = hotel?.currency ?? 'EUR';
  const today = localIso();
  const horizonEnd = addDaysIso(today, COCKPIT_RULES.horizonDays - 1);
  const monthStart = `${today.slice(0, 8)}01`;
  const monthEnd = (() => { const d = new Date(`${monthStart}T12:00:00Z`); d.setUTCMonth(d.getUTCMonth() + 1); d.setUTCDate(0); return d.toISOString().slice(0, 10); })();

  const [performance, setPerformance] = useState<Load<PerformanceSummaryResponse>>({ status: 'loading' });
  const [month, setMonth] = useState<Load<PerformanceSummaryResponse>>({ status: 'loading' });
  const [recommendations, setRecommendations] = useState<Load<CockpitRecommendation[]>>({ status: 'loading' });
  const [forecast, setForecast] = useState<Load<ForecastPoint[]>>({ status: 'loading' });
  const [loadedAt, setLoadedAt] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    if (!supabase || !hotel?.id) return;
    setRefreshing(true);
    const settle = async <T,>(promise: Promise<T>, set: (v: Load<T>) => void) => {
      try { set({ status: 'ok', data: await promise }); } catch (cause) { set({ status: 'error', message: errorMessage(cause) }); }
    };
    await Promise.all([
      settle(getPerformanceSummary(supabase, hotel.id, today, horizonEnd), setPerformance),
      settle(getPerformanceSummary(supabase, hotel.id, monthStart, monthEnd), setMonth),
      settle((async () => {
        const [result, roomTypes] = await Promise.all([
          getHotelRecommendations(supabase, hotel.id, today, addDaysIso(today, 89)),
          supabase.from('hotel_room_types').select('id,code,name').eq('hotel_id', hotel.id),
        ]);
        const byId = new Map<string, any>((roomTypes.data ?? []).map((r: any) => [r.id, r]));
        return (result.data ?? []).map((raw: any) => ({
          ...raw,
          room_type_name: raw.room_type_id ? byId.get(raw.room_type_id)?.name ?? null : null,
          room_type_code: raw.room_type_id ? byId.get(raw.room_type_id)?.code ?? null : null,
        })) as CockpitRecommendation[];
      })(), setRecommendations),
      settle((async () => {
        const result = await getHotelForecasts(supabase, hotel.id, today, horizonEnd);
        const rows = (result.data ?? []) as any[];
        const models = new Set(rows.map((r) => r.revenue_forecast_runs?.model_name).filter(Boolean));
        const model = FORECAST_MODEL_PREFERENCE.find((m) => models.has(m)) ?? [...models][0];
        // Une seule prévision par date : la plus récente du modèle retenu.
        const latest = new Map<string, any>();
        for (const r of rows.filter((x) => x.revenue_forecast_runs?.model_name === model)) {
          const prev = latest.get(r.stay_date);
          if (!prev || (r.revenue_forecast_runs?.as_of ?? '') > (prev.revenue_forecast_runs?.as_of ?? '')) latest.set(r.stay_date, r);
        }
        return [...latest.values()].map((r) => ({ stay_date: r.stay_date, occupancy_p50: r.occupancy_p50 == null ? null : Number(r.occupancy_p50), model }));
      })(), setForecast),
    ]);
    setLoadedAt(new Date().toISOString());
    setRefreshing(false);
  }, [supabase, hotel?.id, today, horizonEnd, monthStart, monthEnd]);

  useEffect(() => { void load(); }, [load]);

  const cockpitEvents: CockpitEvent[] = useMemo(() => events
    .filter((e) => e.category !== 'vacances_scolaires' && e.endDate >= today)
    .map((e) => ({ id: e.id, title: e.title, startDate: e.startDate, endDate: e.endDate, score: Number(e.scoreBreakdown?.finalRMScore ?? 0) || null })),
  [events, today]);

  const recs = recommendations.status === 'ok' ? recommendations.data : [];
  const decisions = useMemo(() => summarizeDecisions(recs, today), [recs, today]);
  const dailyOtb = performance.status === 'ok' && !performance.data.performance.partial ? performance.data.performance.daily : [];
  const watchDates = useMemo(() => buildWatchDates({ today, recommendations: recs, dailyOtb, events: cockpitEvents }), [today, recs, dailyOtb, cockpitEvents]);
  const pressure = useMemo(() => summarizeCompsetPressure(recs, today), [recs, today]);

  // Indicateurs du carnet : sommes puis ratios, via le référentiel KPI (jamais de moyenne de ratios).
  const otb = useMemo(() => {
    if (performance.status !== 'ok') return null;
    const p = performance.data.performance;
    if (p.partial || !hotel?.roomCount) return null;
    const window = (days: number) => {
      const rows = p.daily.filter((d) => d.stayDate <= addDaysIso(today, days - 1));
      const nights = rows.reduce((s, d) => s + d.roomNightsOtb, 0);
      const revenueKnown = rows.every((d) => d.roomRevenueNet !== null);
      const revenue = revenueKnown ? rows.reduce((s, d) => s + (d.roomRevenueNet as number), 0) : null;
      return {
        nights,
        occupancy: calculateOccupancyPct(nights, hotel.roomCount! * rows.length),
        adr: revenue === null ? null : calculateAdr(revenue, nights),
        revenue,
        days: rows.length,
      };
    };
    return { d7: window(7), d30: window(COCKPIT_RULES.horizonDays), source: p.referenceSource };
  }, [performance, hotel?.roomCount, today]);
  const otbUnavailable = performance.status === 'error' ? performance.message
    : performance.status === 'ok' && performance.data.performance.partial ? 'Aucune source de réservations complète (PMS) ne fait foi : importez la liste des réservations du PMS.'
    : !hotel?.roomCount ? 'Nombre de chambres de l’hôtel non renseigné (Paramètres).' : undefined;

  const budget = month.status === 'ok' ? month.data.budget.find((b) => b.granularity === 'month' && b.periodStart === monthStart) ?? null : null;
  const pickup7dTotal = useMemo(() => cumulativePickup7d(recs, today, horizonEnd), [recs, today, horizonEnd]);

  const chartData = useMemo(() => {
    const fc = forecast.status === 'ok' ? new Map(forecast.data.map((f) => [f.stay_date, f.occupancy_p50])) : new Map();
    const out: Array<{ date: string; label: string; otb: number | null; forecast: number | null }> = [];
    for (let d = today; d <= horizonEnd; d = addDaysIso(d, 1)) {
      const row = dailyOtb.find((x) => x.stayDate === d);
      out.push({ date: d, label: fmtDayShort(d), otb: row?.occupancyPct ?? null, forecast: fc.get(d) ?? null });
    }
    return out;
  }, [dailyOtb, forecast, today, horizonEnd]);

  const asOf = performance.status === 'ok' ? performance.data.asOf : loadedAt;
  const nowIso = loadedAt ?? new Date().toISOString();
  const reservationSource = performance.status === 'ok' ? performance.data.sources.sources.find((s) => s.sourceSystem === performance.data.sources.referenceSource) ?? performance.data.sources.sources[0] ?? null : null;
  const marketObservedAt = latestMarketObservation(recs);
  const forecastModel = forecast.status === 'ok' ? forecast.data[0]?.model ?? null : null;
  const missingRealised = month.status === 'ok' ? month.data.realised.missingDates.length : null;

  const sourceRows: Array<{ label: string; detail: string; at: string | null; onFix?: () => void; fixLabel?: string; forceStatus?: 'missing' | 'fresh' }> = [
    { label: 'Réservations (PMS)', detail: reservationSource ? `${reservationSource.sourceSystem} · ${reservationSource.scope === 'complete' ? 'source complète' : 'source partielle'}` : performance.status === 'error' ? 'lecture impossible' : 'aucun import', at: reservationSource?.lastObservedAt ?? null, onFix: onGoToImport, fixLabel: 'Importer' },
    { label: 'Recommandations', detail: decisions.lastGeneratedAt ? `${recs.length} propositions sur 90 jours` : 'jamais générées', at: decisions.lastGeneratedAt },
    { label: 'Marché et concurrence', detail: marketObservedAt ? 'relevé utilisé par le moteur' : 'aucun relevé exploité', at: marketObservedAt, onFix: onGoToImport, fixLabel: 'Importer' },
    { label: 'Réalisé du mois', detail: missingRealised == null ? '—' : missingRealised === 0 ? 'toutes les nuits passées importées' : `${missingRealised} nuit(s) passée(s) sans réalisé`, at: null, forceStatus: missingRealised === 0 ? 'fresh' : 'missing', onFix: missingRealised ? onGoToImport : undefined, fixLabel: 'Importer' },
    { label: 'Prévision', detail: forecastModel ? `modèle « ${FORECAST_MODEL_LABELS[forecastModel] ?? forecastModel} »` : 'non calculée', at: null, forceStatus: forecastModel ? 'fresh' : 'missing', onFix: forecastModel ? undefined : onGoToForecast, fixLabel: 'Calculer' },
  ];

  if (!hotel) {
    return <EmptyState title="Aucun hôtel accessible" description="Votre compte n’est rattaché à aucun établissement. Contactez un administrateur." />;
  }

  return (
    <section className="space-y-5">
      <PageHeader
        eyebrow="Cockpit Revenue Management"
        title={hotel.name}
        description={<span className="inline-flex flex-wrap items-center gap-x-2 gap-y-1"><MapPin size={14} />{hotel.city || 'Ville non renseignée'} · {hotel.roomCount ? `${hotel.roomCount} chambres` : 'capacité non renseignée'}{asOf && <><span aria-hidden>·</span><span>Données au {new Date(asOf).toLocaleString('fr-FR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</span></>}</span>}
        actions={<>
          <button type="button" onClick={() => void load()} disabled={refreshing} className={buttonClass.secondary}><RefreshCw size={15} className={refreshing ? 'animate-spin' : ''} />Actualiser</button>
          {onGoToOpportunities && <button type="button" onClick={onGoToOpportunities} className={buttonClass.primary}><ClipboardCheck size={15} />Décisions RM{decisions.actionable > 0 && <span className="rounded-full bg-white/20 px-1.5 text-xs tabular-nums">{decisions.actionable}</span>}</button>}
        </>}
      />

      {/* Indicateurs clés */}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        {performance.status === 'loading' ? Array.from({ length: 6 }, (_, i) => <Skeleton key={i} className="h-[104px] rounded-2xl" />) : <>
          <KpiTile label="Remplissage à 7 jours" value={otb ? fmtPct(otb.d7.occupancy) : null}
            unavailableReason={otbUnavailable}
            hint={otb ? `${otb.d7.nights} nuitées en carnet` : undefined} />
          <KpiTile label={`Remplissage à ${COCKPIT_RULES.horizonDays} jours`} value={otb ? fmtPct(otb.d30.occupancy) : null}
            unavailableReason={otbUnavailable}
            hint={otb ? `${otb.d30.nights} nuitées · source ${otb.source}` : undefined} />
          <KpiTile label={`Prix moyen en carnet (${COCKPIT_RULES.horizonDays} j)`} value={otb && otb.d30.adr != null ? fmtMoney(otb.d30.adr, currency, 2) : null}
            unavailableReason={otb ? 'Chiffre d’affaires hors taxes non fourni par l’import.' : otbUnavailable}
            hint={otb && otb.d30.revenue != null ? `CA en carnet ${fmtMoney(otb.d30.revenue, currency)}` : undefined} />
          <KpiTile label="Pickup net 7 jours" value={pickup7dTotal.value == null ? null : fmtSigned(pickup7dTotal.value, ' ch.', 0)}
            unavailableReason={recommendations.status === 'error' ? recommendations.message : 'Pickup non mesuré sur toutes les nuits (photos de carnet manquantes).'}
            hint={pickup7dTotal.value == null ? undefined : `nuitées gagnées sur ${pickup7dTotal.nights} nuits, mesure du moteur`} />
          <KpiTile label={`Budget ${new Date(`${monthStart}T12:00:00`).toLocaleDateString('fr-FR', { month: 'long' })}`}
            value={budget && budget.variance.roomRevenuePct != null ? fmtSigned(budget.variance.roomRevenuePct, ' %') : budget && budget.variance.occupancyPoints != null ? fmtSigned(budget.variance.occupancyPoints, ' pt') : null}
            unavailableReason={month.status === 'error' ? month.message : 'Aucun objectif mensuel importé, ou mois incomplet (réalisé ou carnet manquant).'}
            delta={budget && budget.variance.occupancyPoints != null && budget.variance.roomRevenuePct != null ? { text: `TO ${fmtSigned(budget.variance.occupancyPoints, ' pt')}`, tone: budget.variance.occupancyPoints >= 0 ? 'positive' : 'negative' } : null}
            hint={budget ? `CA réalisé + carnet vs objectif ${fmtMoney(budget.target.roomRevenueNet, currency)}. Le carnet n’est pas une projection de fin de mois.` : undefined} />
          <KpiTile label="Décisions à prendre" value={recommendations.status === 'ok' ? String(decisions.actionable) : null}
            unavailableReason={recommendations.status === 'error' ? recommendations.message : undefined}
            hint={recommendations.status === 'ok' ? `${decisions.ups} hausses · ${decisions.downs} baisses${decisions.blocked ? ` · ${decisions.blocked} bloquées` : ''}` : undefined}
            onClick={onGoToOpportunities} />
        </>}
      </div>

      <div className="grid gap-4 xl:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)] xl:items-start">
        {/* Dates à surveiller */}
        <Panel
          title="Dates à surveiller"
          subtitle={`${COCKPIT_RULES.horizonDays} prochains jours, par date · signaux du moteur, du carnet et des événements validés`}
          bodyClassName="p-0"
          actions={<RulesHint />}
        >
          {recommendations.status === 'loading' ? <div className="space-y-2 p-5">{Array.from({ length: 5 }, (_, i) => <Skeleton key={i} className="h-10" />)}</div>
            : recommendations.status === 'error' ? <EmptyState compact icon={<AlertTriangle size={18} />} title="Recommandations illisibles" description={recommendations.message} />
            : watchDates.length === 0 ? <EmptyState compact title="Aucune date ne déclenche d’alerte" description={recs.length ? 'Aucune nuit ne dépasse les seuils des règles d’alerte sur l’horizon.' : 'Le moteur n’a encore produit aucune recommandation : importez réservations et tarifs, configurez le moteur, puis générez les recommandations.'} action={!recs.length && onGoToSettings ? <button type="button" onClick={onGoToSettings} className={buttonClass.secondary}>Configurer le moteur</button> : undefined} />
            : <WatchList dates={watchDates.slice(0, 10)} total={watchDates.length} onOpenDecisions={onGoToOpportunities} onSelectEvent={(id) => { const e = events.find((x) => x.id === id); if (e) onSelectEvent(e); }} />}
        </Panel>

        {/* Décisions prioritaires */}
        <Panel
          title="Recommandations prioritaires"
          subtitle="Validables, triées par ampleur et proximité de la date"
          bodyClassName="p-0"
          actions={onGoToOpportunities && <button type="button" onClick={onGoToOpportunities} className={buttonClass.link}>Tout voir <ArrowRight size={13} /></button>}
        >
          {recommendations.status === 'loading' ? <div className="space-y-2 p-5">{Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-12" />)}</div>
            : recommendations.status === 'error' ? <EmptyState compact icon={<AlertTriangle size={18} />} title="Recommandations illisibles" description={recommendations.message} />
            : decisions.priorities.length === 0 ? <EmptyState compact icon={<CheckCircle2 size={18} />} title="Rien à arbitrer" description={decisions.blocked ? `${decisions.blocked} proposition(s) bloquée(s) par la qualité des données : voir Décisions RM.` : 'Aucune variation tarifaire validable en attente.'} />
            : <ul className="divide-y divide-slate-100 dark:divide-slate-800">
              {decisions.priorities.map((r) => {
                const dir = proposalDirection(r.delta_amount);
                return <li key={r.id}>
                  <button type="button" onClick={onGoToOpportunities} className="flex w-full items-center gap-3 px-5 py-3 text-left transition hover:bg-slate-50 dark:hover:bg-slate-800/50">
                    <span className={cx('flex h-8 w-8 shrink-0 items-center justify-center rounded-lg', dir === 'up' ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300' : 'bg-rose-50 text-rose-700 dark:bg-rose-950/50 dark:text-rose-300')}>
                      {dir === 'up' ? <ArrowUpRight size={16} /> : <ArrowDownRight size={16} />}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium text-slate-900 dark:text-white">{DIRECTION_LABELS[dir]} · {r.room_type_name ?? 'Typologie'} · {fmtDay(r.stay_date)}</span>
                      <span className="block text-xs text-slate-500">Demande {demandLevelLabel(r.demand_level).toLowerCase()}{r.occupancy_pct != null ? ` · remplissage ${fmtPct(Number(r.occupancy_pct), 0)}` : ''}</span>
                    </span>
                    <span className="shrink-0 text-right">
                      <span className="block text-sm font-semibold tabular-nums text-slate-900 dark:text-white">{fmtMoney(Number(r.current_bar), r.currency)} → {fmtMoney(Number(r.suggested_bar), r.currency)}</span>
                      <span className={cx('block text-xs font-semibold tabular-nums', dir === 'up' ? 'text-emerald-700 dark:text-emerald-300' : 'text-rose-700 dark:text-rose-300')}>{fmtSigned(Number(r.delta_pct), ' %')}</span>
                    </span>
                  </button>
                </li>;
              })}
            </ul>}
          {recommendations.status === 'ok' && decisions.priorities.length > 0 && <p className="border-t border-slate-100 px-5 py-2.5 text-[11px] text-slate-500 dark:border-slate-800">Aucune publication automatique : chaque tarif est validé dans Décisions RM et n’est envoyé à aucun canal.</p>}
        </Panel>
      </div>

      <div className="grid gap-4 xl:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)] xl:items-start">
        {/* Carnet et prévision */}
        <Panel
          title={`Carnet des ${COCKPIT_RULES.horizonDays} prochains jours`}
          subtitle={<>Remplissage en carnet par nuit{forecastModel ? <>, prévision de référence ({FORECAST_MODEL_LABELS[forecastModel] ?? forecastModel})</> : null}{budget?.target.occupancyPct != null ? ', objectif du mois' : ''}</>}
          actions={onGoToForecast && <button type="button" onClick={onGoToForecast} className={buttonClass.link}>Prévisions <ArrowRight size={13} /></button>}
        >
          {performance.status === 'loading' ? <Skeleton className="h-56" />
            : dailyOtb.length === 0 ? <EmptyState compact title="Carnet indisponible" description={performance.status === 'error' ? performance.message : 'Importez la liste des réservations du PMS (source complète) pour afficher le carnet par nuit.'} action={onGoToImport && <button type="button" onClick={onGoToImport} className={buttonClass.secondary}>Importer des réservations</button>} />
            : <>
              <div className="h-64 w-full" role="img" aria-label="Remplissage en carnet par nuit sur 30 jours">
                <ResponsiveContainer width="100%" height="100%">
                  <ComposedChart data={chartData} margin={{ top: 8, right: 8, left: -18, bottom: 0 }}>
                    <CartesianGrid vertical={false} stroke="#e2e8f0" strokeDasharray="3 3" />
                    <XAxis dataKey="label" tick={{ fontSize: 10, fill: '#64748b' }} interval={3} tickLine={false} axisLine={false} />
                    <YAxis domain={[0, 100]} tick={{ fontSize: 10, fill: '#64748b' }} tickFormatter={(v) => `${v}%`} tickLine={false} axisLine={false} />
                    <Tooltip formatter={(value: any, name: any) => [value == null ? '—' : `${Number(value).toLocaleString('fr-FR', { maximumFractionDigits: 1 })} %`, name]} labelFormatter={(_, payload: any) => payload?.[0]?.payload?.date ? fmtDay(payload[0].payload.date) : ''} contentStyle={{ fontSize: 12, borderRadius: 10 }} />
                    {budget?.target.occupancyPct != null && <ReferenceLine y={budget.target.occupancyPct} stroke="#94a3b8" strokeDasharray="4 4" label={{ value: `objectif ${budget.target.occupancyPct} %`, position: 'insideTopRight', fontSize: 10, fill: '#64748b' }} />}
                    <Bar dataKey="otb" name="Carnet" radius={[3, 3, 0, 0]} maxBarSize={18} isAnimationActive={false}>
                      {chartData.map((d) => <Cell key={d.date} fill={d.date === today ? '#5b21b6' : '#8b5cf6'} />)}
                    </Bar>
                    {forecastModel && <Line dataKey="forecast" name="Prévision (P50)" type="monotone" stroke="#0f172a" strokeWidth={1.5} dot={false} connectNulls={false} isAnimationActive={false} />}
                  </ComposedChart>
                </ResponsiveContainer>
              </div>
              <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-slate-500">
                <span className="inline-flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm bg-violet-500" />Carnet à date</span>
                {budget?.target.occupancyPct != null && <span className="inline-flex items-center gap-1.5"><span className="h-0 w-4 border-t border-dashed border-slate-400" />Objectif du mois</span>}
                {forecastModel ? <span className="inline-flex items-center gap-1.5"><span className="h-0.5 w-4 bg-slate-900 dark:bg-slate-200" />Prévision de référence</span> : <span>Prévision non calculée</span>}
              </div>
            </>}
        </Panel>

        <div className="grid gap-4">
          {/* Pression concurrentielle */}
          <Panel title={<span className="inline-flex items-center gap-2"><Swords size={15} className="text-slate-400" />Pression concurrentielle</span>} subtitle={`Médiane concurrente vs notre tarif de référence, ${COCKPIT_RULES.horizonDays} jours`}>
            {recommendations.status !== 'ok' ? <Skeleton className="h-16" />
              : pressure.nightsMeasured === 0 ? <p className="text-xs text-slate-500">Aucune comparaison concurrentielle exploitable : tarifs concurrents non importés, ou signal concurrence désactivé (poids 0) dans la configuration du moteur.</p>
              : <div className="grid grid-cols-3 gap-3 text-center">
                <Stat value={pressure.medianGapPct == null ? '—' : fmtSigned(pressure.medianGapPct, ' %')} label="écart médian" tone={pressure.medianGapPct != null && pressure.medianGapPct >= COCKPIT_RULES.compsetGapPct ? 'positive' : pressure.medianGapPct != null && pressure.medianGapPct <= -COCKPIT_RULES.compsetGapPct ? 'warning' : 'neutral'} />
                <Stat value={String(pressure.nightsHigher)} label={`nuits concurrence ≥ +${COCKPIT_RULES.compsetGapPct} %`} tone="positive" />
                <Stat value={String(pressure.nightsLower)} label={`nuits concurrence ≤ −${COCKPIT_RULES.compsetGapPct} %`} tone="warning" />
              </div>}
            {pressure.nightsMeasured > 0 && <p className="mt-3 text-[11px] text-slate-500">{pressure.nightsMeasured} nuits comparées. Un écart positif signifie que la concurrence est plus chère que nous.</p>}
          </Panel>

          {/* État des sources */}
          <Panel title={<span className="inline-flex items-center gap-2"><Database size={15} className="text-slate-400" />État des données</span>} subtitle={`Ancienne au-delà de ${COCKPIT_RULES.staleAfterHours} h`} bodyClassName="p-0">
            <ul className="divide-y divide-slate-100 dark:divide-slate-800">
              {sourceRows.map((s) => {
                const f = freshness(s.at, nowIso);
                const status = s.forceStatus ?? f.status;
                return <li key={s.label} className="flex items-center gap-3 px-5 py-2.5">
                  <span className={cx('h-2 w-2 shrink-0 rounded-full', status === 'fresh' ? 'bg-emerald-500' : status === 'stale' ? 'bg-amber-500' : 'bg-slate-300 dark:bg-slate-600')} aria-hidden />
                  <span className="min-w-0 flex-1">
                    <span className="block text-xs font-medium text-slate-800 dark:text-slate-200">{s.label}</span>
                    <span className="block truncate text-[11px] text-slate-500">{s.detail}{s.at ? ` · ${fmtAge(f.ageHours)}` : ''}</span>
                  </span>
                  {status !== 'fresh' && s.onFix && <button type="button" onClick={s.onFix} className={buttonClass.link}>{s.fixLabel}</button>}
                </li>;
              })}
            </ul>
          </Panel>
        </div>
      </div>

      {/* Événements */}
      <Panel
        title={<span className="inline-flex items-center gap-2"><CalendarDays size={15} className="text-slate-400" />Événements validés à venir</span>}
        subtitle={`${cockpitEvents.length} événement(s) dont l’impact sur l’hôtel a été validé`}
        bodyClassName="p-0"
        actions={<button type="button" onClick={onGoToCalendar} className={buttonClass.link}>Veille événementielle <ArrowRight size={13} /></button>}
      >
        {cockpitEvents.length === 0 ? <EmptyState compact title="Aucun impact événementiel validé" description="Les événements apparaissent ici une fois leur impact sur l’hôtel calculé et validé dans la veille événementielle." />
          : <div className="grid sm:grid-cols-2 xl:grid-cols-4">
            {[...cockpitEvents].sort((a, b) => a.startDate.localeCompare(b.startDate)).slice(0, 8).map((e) => {
              const ev = events.find((x) => x.id === e.id)!;
              const ongoing = e.startDate <= today;
              return <button key={e.id} type="button" onClick={() => onSelectEvent(ev)} className="flex items-start justify-between gap-3 border-b border-slate-100 px-5 py-3 text-left transition hover:bg-slate-50 sm:border-r dark:border-slate-800 dark:hover:bg-slate-800/60">
                <span className="min-w-0">
                  <span className="block truncate text-sm font-medium text-slate-900 dark:text-white">{e.title}</span>
                  <span className="mt-0.5 block text-xs text-slate-500">{fmtDayShort(e.startDate)}{e.endDate !== e.startDate ? ` – ${fmtDayShort(e.endDate)}` : ''}{ongoing ? ' · en cours' : ''}</span>
                </span>
                {e.score != null && <span className="shrink-0 text-right"><span className="block text-sm font-semibold tabular-nums text-slate-900 dark:text-white">{e.score}</span><span className="text-[10px] text-slate-500">impact /100</span></span>}
              </button>;
            })}
          </div>}
      </Panel>
    </section>
  );
};

/** Pickup net 7 jours cumulé sur l'horizon, seulement si chaque nuit est mesurée. */
function cumulativePickup7d(recs: CockpitRecommendation[], today: string, end: string): { value: number | null; nights: number } {
  const byDate = new Map<string, CockpitRecommendation[]>();
  for (const r of recs) {
    if (r.recommendation_status !== 'pending' || r.stay_date < today || r.stay_date > end) continue;
    byDate.set(r.stay_date, [...(byDate.get(r.stay_date) ?? []), r]);
  }
  if (!byDate.size) return { value: null, nights: 0 };
  let total = 0;
  for (const list of byDate.values()) {
    const v = hotelPickupFor(list);
    if (v === null) return { value: null, nights: byDate.size };
    total += v;
  }
  return { value: total, nights: byDate.size };
}

const Stat: React.FC<{ value: string; label: string; tone: Tone }> = ({ value, label, tone }) => (
  <div>
    <p className={cx('text-xl font-semibold tabular-nums', tone === 'positive' ? 'text-emerald-700 dark:text-emerald-300' : tone === 'warning' ? 'text-amber-700 dark:text-amber-300' : 'text-slate-900 dark:text-white')}>{value}</p>
    <p className="mt-0.5 text-[11px] leading-snug text-slate-500">{label}</p>
  </div>
);

const RulesHint: React.FC = () => (
  <details className="relative">
    <summary className="flex cursor-pointer list-none items-center gap-1 text-xs font-semibold text-slate-500 hover:text-slate-700 dark:hover:text-slate-300"><Info size={13} />Règles</summary>
    <div className="absolute right-0 z-20 mt-2 w-80 rounded-xl border border-slate-200 bg-white p-3 text-[11px] leading-relaxed text-slate-600 shadow-lg dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300">
      <p className="font-semibold text-slate-900 dark:text-white">Une nuit est signalée si :</p>
      <ul className="mt-1 list-disc space-y-0.5 pl-4">
        <li>le moteur y mesure une demande élevée ou exceptionnelle ;</li>
        <li>la demande est faible à {COCKPIT_RULES.lowDemandMaxLeadDays} jours ou moins ;</li>
        <li>le pickup s’écarte du rythme attendu par la courbe de montée en charge (score ≥ {COCKPIT_RULES.pickupAboveScore} ou ≤ {COCKPIT_RULES.pickupBelowScore} sur 100) ;</li>
        <li>la médiane concurrente s’écarte de ±{COCKPIT_RULES.compsetGapPct} % de notre tarif de référence ;</li>
        <li>un événement validé la couvre ;</li>
        <li>les données ne permettent pas de recommander (sources insuffisantes ou contradictoires).</li>
      </ul>
      <p className="mt-2">Seules les propositions en attente, issues de la dernière génération du moteur, sont lues.</p>
    </div>
  </details>
);

const WatchList: React.FC<{ dates: WatchDate[]; total: number; onOpenDecisions?: () => void; onSelectEvent: (id: string) => void }> = ({ dates, total, onOpenDecisions, onSelectEvent }) => (
  <>
    <div className="relative overflow-x-auto">
      <table className="w-full min-w-[620px] text-left text-sm">
        <thead className="text-[11px] uppercase tracking-wide text-slate-500">
          <tr className="border-b border-slate-100 dark:border-slate-800">
            <th className="px-5 py-2 font-medium">Nuit</th>
            <th className="px-3 py-2 text-right font-medium">Carnet</th>
            <th className="whitespace-nowrap px-3 py-2 text-right font-medium">Pickup 7 j</th>
            <th className="px-3 py-2 font-medium">Signaux</th>
            <th className="px-5 py-2"><span className="sr-only">Action</span></th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
          {dates.map((w) => (
            <tr key={w.date} className="align-top">
              <td className="whitespace-nowrap px-5 py-2.5">
                <span className="block font-medium text-slate-900 dark:text-white">{fmtDay(w.date)}</span>
                <span className="text-[11px] text-slate-500">{w.leadDays === 0 ? 'aujourd’hui' : `J-${w.leadDays}`}</span>
              </td>
              <td className="px-3 py-2.5 text-right tabular-nums text-slate-700 dark:text-slate-200">{w.occupancyPct == null ? '—' : fmtPct(w.occupancyPct, 0)}</td>
              <td className="px-3 py-2.5 text-right tabular-nums text-slate-700 dark:text-slate-200">{w.pickup7d == null ? '—' : fmtSigned(w.pickup7d, '', 0)}</td>
              <td className="px-3 py-2.5">
                <div className="flex flex-wrap gap-1">
                  {w.flags.map((f) => f.kind === 'event' && w.events[0]
                    ? <button key={f.kind} type="button" onClick={() => onSelectEvent(w.events[0].id)} className="rounded-full focus-visible:outline-2 focus-visible:outline-violet-500"><Badge tone="accent">{f.label}</Badge></button>
                    : <Badge key={f.kind} tone={flagTone[f.tone]}>{f.label}</Badge>)}
                </div>
              </td>
              <td className="px-5 py-2.5 text-right">
                {w.pendingCount > 0 && onOpenDecisions && <button type="button" onClick={onOpenDecisions} className={cx(buttonClass.link, 'whitespace-nowrap')} aria-label={`Voir les ${w.pendingCount} propositions du ${fmtDay(w.date)}`}>{w.pendingCount} prop. <ArrowRight size={12} /></button>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
    {total > dates.length && <p className="border-t border-slate-100 px-5 py-2.5 text-[11px] text-slate-500 dark:border-slate-800">{total - dates.length} autre(s) nuit(s) signalée(s), visibles dans Décisions RM.</p>}
  </>
);
