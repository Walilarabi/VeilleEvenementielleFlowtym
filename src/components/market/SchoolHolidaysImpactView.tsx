import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Download, Loader2, RefreshCw } from 'lucide-react';
import { Hotel } from '../../types';
import { useAuth } from '../../auth/AuthProvider';
import { officialFrenchSchoolHolidays } from '../../data/schoolHolidaysData';
import { schoolZoneForCity } from '../../../supabase/functions/revenue-api/_shared/frenchCalendar';
import type { SchoolHolidayPeriod } from '../../types/schoolHolidays';
import { getPerformanceSummary, type PerformanceSummaryResponse } from '../../services/revenueApiClient';
import { calculateVariationPct, calculateVariationPoints } from '../../domain/revenueMetrics';
import { downloadGenericCsv } from '../../utils/helpers';

/**
 * Impact des vacances scolaires françaises sur le réalisé de l'hôtel.
 * Version précédente : tableaux figés (« 88,5 % », « 187 992 € », marchés émetteurs, segments,
 * mention « Night Audit Opera / Protel ») identiques pour tous les hôtels et présentés comme réels.
 * Ici : réalisé importé uniquement, via performance-summary (référentiel KPI côté serveur), comparé
 * aux mêmes dates calendaires des deux années précédentes et aux mêmes vacances de l'année
 * scolaire précédente (calendrier officiel _shared/frenchCalendar.ts). Aucune segmentation n'est affichée tant
 * qu'aucune donnée segmentée n'est importée.
 */

interface SchoolHolidaysImpactViewProps {
  hotel: Hotel;
  onShowToast?: (msg: string) => void;
  onGoToSchoolHolidaysCalendar?: () => void;
}

type Period = SchoolHolidayPeriod;
type Realised = PerformanceSummaryResponse['realised'];
type YearResult = { key: string; label: string; from: string; to: string; realised: Realised | null; error: string | null };

const shiftYear = (iso: string, years: number) => { const d = new Date(`${iso}T00:00:00Z`); d.setUTCFullYear(d.getUTCFullYear() + years); return d.toISOString().slice(0, 10); };
const fmtPct = (v: number | null | undefined) => (v == null ? '—' : `${v.toLocaleString('fr-FR', { maximumFractionDigits: 1 })} %`);
const fmtMoney = (v: number | null | undefined, c: string, digits = 0) => (v == null ? '—' : v.toLocaleString('fr-FR', { style: 'currency', currency: c, maximumFractionDigits: digits, minimumFractionDigits: digits }));
const fmtVar = (v: number | null, unit: '%' | 'pts') => (v == null ? '—' : `${v > 0 ? '+' : ''}${v.toLocaleString('fr-FR', { maximumFractionDigits: 1 })} ${unit}`);
const fmtDate = (iso: string) => new Date(`${iso}T00:00:00`).toLocaleDateString('fr-FR', { day: '2-digit', month: 'short', year: 'numeric' });

export const SchoolHolidaysImpactView: React.FC<SchoolHolidaysImpactViewProps> = ({ hotel, onShowToast }) => {
  const { supabase } = useAuth();
  // Calendrier officiel (2025-2028, aucune année extrapolée), filtré sur la zone de l'hôtel quand elle est connue.
  const zone = schoolZoneForCity(hotel.city);
  const periods = useMemo(() => officialFrenchSchoolHolidays()
    .filter(p => !zone || !p.zoneId || p.zoneId === `zone-${zone.toLowerCase()}`)
    .sort((a, b) => a.startDate.localeCompare(b.startDate)), [zone]);
  const [selectedId, setSelectedId] = useState<string>(() => {
    const today = new Date().toISOString().slice(0, 10);
    const past = periods.filter(p => p.startDate <= today);
    return (past[past.length - 1] ?? periods[0])?.id ?? '';
  });
  const selected: Period | undefined = periods.find(p => p.id === selectedId);
  const [results, setResults] = useState<YearResult[]>([]);
  const [loading, setLoading] = useState(false);
  const currency = hotel.currency || 'EUR';

  const load = useCallback(async () => {
    if (!supabase || !hotel?.id || !selected) return;
    setLoading(true);
    const windows: { key: string; label: string; from: string; to: string }[] = [0, -1, -2].map(y => ({
      key: `dates${y}`, label: y === 0 ? `${selected.name} ${selected.year}` : `Mêmes dates ${selected.year + y}`,
      from: shiftYear(selected.startDate, y), to: shiftYear(selected.endDate, y),
    }));
    // Mêmes vacances l'année scolaire précédente (dates officielles, différentes des mêmes dates calendaires).
    const prior = periods.filter(p => p.name === selected.name && p.zoneLabel === selected.zoneLabel && p.endDate < selected.startDate).pop();
    if (prior) windows.push({ key: 'prior', label: `${prior.name} ${prior.year} (vacances précédentes)`, from: prior.startDate, to: prior.endDate });
    const settled = await Promise.allSettled(windows.map(w => getPerformanceSummary(supabase, hotel.id, w.from, w.to)));
    setResults(settled.map((r, i) => ({
      ...windows[i],
      realised: r.status === 'fulfilled' ? r.value.realised ?? null : null,
      error: r.status === 'rejected' ? (r.reason?.message ?? 'Lecture impossible') : null,
    })));
    setLoading(false);
  }, [supabase, hotel?.id, selected, periods]);

  useEffect(() => { void load(); }, [load]);

  const current = results[0]?.realised?.period ?? null;
  const previous = results[1]?.realised?.period ?? null;

  const exportCsv = () => {
    const rows = results.flatMap(r => (r.realised?.daily ?? []).map(d => [r.label, d.stayDate, d.roomNightsSold, d.availableRoomNights, d.roomRevenueNet, d.occupancyPct, d.adr, d.revpar]));
    if (!rows.length || !selected) { onShowToast?.('Aucun réalisé importé sur ces périodes : rien à exporter.'); return; }
    downloadGenericCsv(`flowtym_vacances_${selected.id}.csv`, ['Période', 'Date', 'Chambres vendues', 'Chambres disponibles', 'CA hébergement', 'Occupation %', 'ADR', 'RevPAR'], rows);
    onShowToast?.(`Export : ${rows.length} jour(s) de réalisé.`);
  };

  return (
    <section className="space-y-5">
      <header className="rounded-2xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <p className="text-xs font-bold uppercase tracking-wider text-violet-700 dark:text-violet-300">Analyse du marché · Vacances scolaires</p>
            <h1 className="mt-1 text-xl font-bold text-slate-900 dark:text-white">Performance de l’hôtel pendant les vacances scolaires</h1>
            <p className="mt-1 max-w-3xl text-sm text-slate-500 dark:text-slate-400">
              {hotel.name} · réalisé importé pendant chaque période de vacances françaises (calendrier officiel du ministère, {zone ? `zone ${zone}` : 'zone non déterminée : toutes zones affichées'}), comparé aux mêmes dates calendaires des deux années précédentes et, quand elles sont chargées, aux mêmes vacances de l’année scolaire précédente (dates officielles différentes).
            </p>
          </div>
          <div className="flex gap-2">
            <button type="button" onClick={() => void load()} disabled={loading} aria-label="Actualiser" className="inline-flex items-center rounded-xl border border-slate-200 px-3 py-2 text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:text-slate-200"><RefreshCw size={16} className={loading ? 'animate-spin' : ''} /></button>
            <button type="button" onClick={exportCsv} className="inline-flex items-center gap-2 rounded-xl border border-slate-200 px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200"><Download size={14} /> Exporter (CSV)</button>
          </div>
        </div>
        <div role="tablist" aria-label="Période de vacances" className="mt-4 flex max-w-full gap-1 overflow-x-auto rounded-xl bg-slate-100 p-1 dark:bg-slate-800">
          {periods.map(p => (
            <button key={p.id} type="button" role="tab" aria-selected={p.id === selectedId} onClick={() => setSelectedId(p.id)}
              className={`whitespace-nowrap rounded-lg px-3 py-1.5 text-xs font-semibold ${p.id === selectedId ? 'bg-white text-violet-700 shadow-sm dark:bg-slate-900 dark:text-violet-300' : 'text-slate-600 hover:text-slate-900 dark:text-slate-300'}`}>
              {p.name} {p.year} · {p.durationDays} j
            </button>
          ))}
        </div>
        {selected && <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">{fmtDate(selected.startDate)} → {fmtDate(selected.endDate)} · {selected.zoneLabel} · source : {selected.officialSource}{selected.notes ? ` · ${selected.notes}` : ''}</p>}
      </header>

      {loading ? (
        <div className="flex items-center gap-2 rounded-2xl border border-slate-200 bg-white p-6 text-sm text-slate-500 dark:border-slate-800 dark:bg-slate-900"><Loader2 size={16} className="animate-spin" /> Chargement du réalisé…</div>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Kpi label="Occupation" value={fmtPct(current?.occupancyPct)} delta={fmtVar(calculateVariationPoints(current?.occupancyPct ?? null, previous?.occupancyPct ?? null), 'pts')} />
            <Kpi label="ADR" value={fmtMoney(current?.adr, currency, 2)} delta={fmtVar(calculateVariationPct(current?.adr ?? null, previous?.adr ?? null), '%')} />
            <Kpi label="RevPAR" value={fmtMoney(current?.revpar, currency, 2)} delta={fmtVar(calculateVariationPct(current?.revpar ?? null, previous?.revpar ?? null), '%')} />
            <Kpi label="CA hébergement" value={fmtMoney(current?.roomRevenueNet, currency)} delta={fmtVar(calculateVariationPct(current?.roomRevenueNet ?? null, previous?.roomRevenueNet ?? null), '%')} />
          </div>

          <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
            <table className="w-full min-w-[720px] text-left text-sm tabular-nums">
              <thead className="bg-slate-50 text-xs uppercase tracking-wide text-slate-500 dark:bg-slate-800/60 dark:text-slate-400">
                <tr><th className="px-4 py-3">Période</th><th className="px-4 py-3">Dates</th><th className="px-4 py-3 text-right">Jours importés</th><th className="px-4 py-3 text-right">Occupation</th><th className="px-4 py-3 text-right">ADR</th><th className="px-4 py-3 text-right">RevPAR</th><th className="px-4 py-3 text-right">CA hébergement</th></tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {results.map(r => {
                  const p = r.realised?.period ?? null;
                  const days = r.realised?.daily.length ?? 0;
                  const expected = days + (r.realised?.missingDates.length ?? 0);
                  return (
                    <tr key={r.key} className="text-slate-700 dark:text-slate-200">
                      <td className="px-4 py-2.5 font-semibold">{r.label}</td>
                      <td className="px-4 py-2.5">{fmtDate(r.from)} → {fmtDate(r.to)}</td>
                      <td className="px-4 py-2.5 text-right">{r.error ? <span className="text-rose-700">{r.error}</span> : expected ? `${days}/${expected}` : 'à venir'}</td>
                      <td className="px-4 py-2.5 text-right">{fmtPct(p?.occupancyPct)}</td>
                      <td className="px-4 py-2.5 text-right">{fmtMoney(p?.adr, currency, 2)}</td>
                      <td className="px-4 py-2.5 text-right">{fmtMoney(p?.revpar, currency, 2)}</td>
                      <td className="px-4 py-2.5 text-right">{fmtMoney(p?.roomRevenueNet, currency)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {!current && (
            <div role="status" className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-950 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-100">
              <AlertTriangle size={18} className="mt-0.5 shrink-0" />
              <p>Aucun réalisé importé pour cette période. Importez l’historique de production journalier du PMS (Données & Inventaire) pour mesurer l’effet des vacances sur l’hôtel.</p>
            </div>
          )}
          <p className="text-xs text-slate-500 dark:text-slate-400">Segments de clientèle, marchés émetteurs et typologies familiales : non affichés tant qu’aucune donnée segmentée (réservations détaillées avec segment et pays) n’est importée.</p>
        </>
      )}
    </section>
  );
};

const Kpi: React.FC<{ label: string; value: string; delta: string }> = ({ label, value, delta }) => (
  <div className="rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
    <p className="text-xs font-medium text-slate-500 dark:text-slate-400">{label}</p>
    <p className="mt-1 text-2xl font-bold tabular-nums text-slate-900 dark:text-white">{value}</p>
    <p className={`mt-1 text-xs font-semibold tabular-nums ${delta.startsWith('+') ? 'text-emerald-700 dark:text-emerald-400' : delta.startsWith('-') ? 'text-rose-700 dark:text-rose-400' : 'text-slate-500'}`}>{delta === '—' ? 'pas de N-1 importé' : `${delta} vs mêmes dates N-1`}</p>
  </div>
);
