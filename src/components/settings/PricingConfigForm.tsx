/**
 * Formulaire guidé de la configuration du moteur (`demand_thresholds.pricing_v1`).
 *
 * - La source de vérité reste le JSON enregistré : le formulaire lit et écrit le même objet,
 *   et les clés qu'il ne connaît pas sont conservées telles quelles.
 * - La validation est celle du moteur lui-même (`parsePricingConfig`), exécutée dans le
 *   navigateur : ce que le formulaire déclare valide est exactement ce que le moteur acceptera.
 * - Aucune valeur n'est préremplie : le moteur refuse par principe de compléter une
 *   configuration avec des valeurs par défaut inventées (docs/RECOMMENDATION_ENGINE.md).
 */
import React, { useMemo, useState } from 'react';
import { AlertTriangle, CheckCircle2, Code2, Plus, Trash2 } from 'lucide-react';
import { parsePricingConfig, SIGNAL_KEYS } from '../../../supabase/functions/revenue-api/_shared/pricingEngine';
import { COMPLETE_RESERVATION_SOURCES } from '../../../supabase/functions/revenue-api/_shared/importedData';
import { signalLabel } from '../../domain/engineLabels';
import { cx } from '../ui/primitives';

type Json = Record<string, any>;
type RatePlan = { id: string; code: string; name: string; is_active: boolean; is_public: boolean };
type RoomType = { id: string; code: string; name: string; is_active?: boolean };
type MarketContext = { sourceChannel: string; los: number; guests: number };

interface Props {
  value: string;
  onChange: (json: string) => void;
  ratePlans: RatePlan[];
  roomTypes: RoomType[];
  marketContexts: MarketContext[];
  bounds: { floor: number | null; ceiling: number | null; maxChangePct: number | null };
  readOnly?: boolean;
}

const LEVELS = [
  { key: 'low', label: 'Faible', from: null, to: 'normal' },
  { key: 'normal', label: 'Normale', from: 'normal', to: 'high' },
  { key: 'high', label: 'Élevée', from: 'high', to: 'exceptional' },
  { key: 'exceptional', label: 'Exceptionnelle', from: 'exceptional', to: null },
] as const;
const WINDOWS = [['24h', '24 heures'], ['3d', '3 jours'], ['7d', '7 jours']] as const;

const inputCls = 'w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-sm tabular-nums text-slate-900 outline-none focus:border-violet-400 disabled:bg-slate-50 dark:border-slate-700 dark:bg-slate-950 dark:text-white';
const parseObject = (text: string): { ok: true; cfg: Json } | { ok: false; error: string } => {
  if (!text.trim()) return { ok: true, cfg: {} };
  try {
    const v = JSON.parse(text);
    if (!v || typeof v !== 'object' || Array.isArray(v)) return { ok: false, error: 'La configuration doit être un objet JSON.' };
    return { ok: true, cfg: v };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : 'JSON invalide' };
  }
};
const toNumberOrNull = (raw: string): number | null => {
  if (raw.trim() === '') return null;
  const n = Number(raw.replace(',', '.'));
  return Number.isFinite(n) ? n : null;
};

export const PricingConfigForm: React.FC<Props> = ({ value, onChange, ratePlans, roomTypes, marketContexts, bounds, readOnly }) => {
  const [expert, setExpert] = useState(false);
  const parsed = parseObject(value);
  const cfg: Json = parsed.ok ? parsed.cfg : {};
  const isEmpty = parsed.ok && Object.keys(cfg).length === 0;

  const write = (next: Json) => {
    const clean = Object.fromEntries(Object.entries(next).filter(([, v]) => v !== null && v !== undefined && v !== ''));
    onChange(Object.keys(clean).length ? JSON.stringify(clean, null, 2) : '');
  };
  const set = (key: string, v: unknown) => write({ ...cfg, [key]: v });
  const setIn = (group: string, key: string, v: number | null) => {
    const current = { ...(cfg[group] ?? {}) } as Json;
    if (v === null) delete current[key]; else current[key] = v;
    set(group, Object.keys(current).length ? current : null);
  };

  const validation = useMemo(() => (parsed.ok && !isEmpty ? parsePricingConfig(cfg, bounds) : null), [value, bounds.floor, bounds.ceiling, bounds.maxChangePct]); // eslint-disable-line react-hooks/exhaustive-deps
  const weights = (cfg.weights ?? {}) as Json;
  const totalWeight = SIGNAL_KEYS.reduce((s, k) => s + (Number(weights[k]) || 0), 0);
  const thresholds = (cfg.thresholds ?? {}) as Json;
  const adjustments = (cfg.rate_adjustments_pct ?? {}) as Json;
  const curve: Array<{ lead_days: number | null; expected_occupancy_pct: number | null }> = Array.isArray(cfg.occupancy_pace_curve) ? cfg.occupancy_pace_curve : [];
  const publicPlans = ratePlans.filter((p) => p.is_active && p.is_public);
  const marketValue = cfg.market_demand_source_channel && cfg.market_demand_los && cfg.market_demand_guests
    ? JSON.stringify({ sourceChannel: cfg.market_demand_source_channel, los: cfg.market_demand_los, guests: cfg.market_demand_guests }) : '';
  const compsetOn = Number(weights.compset) > 0;
  const marketOn = Number(weights.market_demand) > 0;
  const pickupOn = Number(weights.pickup) > 0;

  const num = (props: { value: unknown; onChange: (v: number | null) => void; label: string; suffix?: string; min?: number; max?: number; step?: number; help?: string }) => (
    <label className="block">
      <span className="text-xs font-medium text-slate-700 dark:text-slate-200">{props.label}</span>
      <span className="mt-1 flex items-center gap-1.5">
        <input type="number" inputMode="decimal" disabled={readOnly} min={props.min} max={props.max} step={props.step ?? 1} value={props.value == null ? '' : String(props.value)} onChange={(e) => props.onChange(toNumberOrNull(e.target.value))} className={inputCls} placeholder="—" />
        {props.suffix && <span className="shrink-0 text-xs text-slate-500">{props.suffix}</span>}
      </span>
      {props.help && <span className="mt-1 block text-[11px] leading-snug text-slate-500">{props.help}</span>}
    </label>
  );

  if (!parsed.ok && !expert) {
    return (
      <div className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-900 dark:border-rose-900 dark:bg-rose-950/30 dark:text-rose-200">
        <p className="font-semibold">La configuration enregistrée n’est pas un JSON lisible.</p>
        <p className="mt-1 text-xs">{parsed.error}</p>
        <button type="button" onClick={() => setExpert(true)} className="mt-3 rounded-lg border border-rose-300 px-3 py-1.5 text-xs font-semibold">Corriger en mode expert</button>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="max-w-2xl">
          <h3 className="text-sm font-semibold text-slate-900 dark:text-white">Règles du moteur de recommandation</h3>
          <p className="mt-1 text-xs leading-relaxed text-slate-500 dark:text-slate-400">Aucune valeur n’est préremplie : le moteur refuse de compléter une configuration par des valeurs inventées. Renseignez des règles validées par votre revenue manager ; tant qu’elles sont incomplètes, aucune recommandation n’est générée.</p>
        </div>
        <button type="button" onClick={() => setExpert((v) => !v)} className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"><Code2 size={13} />{expert ? 'Revenir au formulaire' : 'Mode expert (JSON)'}</button>
      </div>

      <ValidationBanner empty={isEmpty} validation={validation} parseError={parsed.ok ? null : parsed.error} />

      {expert ? (
        <div>
          <textarea value={value} onChange={(e) => onChange(e.target.value)} readOnly={readOnly} spellCheck={false} className="min-h-80 w-full rounded-xl border border-slate-200 bg-white p-3 font-mono text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-white" placeholder="{ }" />
          <p className="mt-1 text-[11px] text-slate-500">Même contenu que le formulaire. Clés documentées dans docs/RECOMMENDATION_ENGINE.md §8.</p>
        </div>
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          <Section n={1} title="Tarif de référence" help="Plan public dont le moteur lit le tarif actuel et propose la variation. Les plans dérivés suivent ses règles.">
            <select disabled={readOnly} value={cfg.base_rate_plan_code ?? ''} onChange={(e) => set('base_rate_plan_code', e.target.value || null)} className={inputCls}>
              <option value="">Non configuré</option>
              {publicPlans.map((p) => <option key={p.id} value={p.code}>{p.name} ({p.code})</option>)}
            </select>
            {publicPlans.length === 0 && <p className="mt-2 text-[11px] text-amber-700 dark:text-amber-300">Aucun plan actif et public : déclarez-en un dans l’onglet Hôtel.</p>}
            <label className="mt-3 block">
              <span className="text-xs font-medium text-slate-700 dark:text-slate-200">Source de réservations qui fait foi</span>
              <select disabled={readOnly} value={cfg.reservation_reference_source_system ?? ''} onChange={(e) => set('reservation_reference_source_system', e.target.value || null)} className={cx(inputCls, 'mt-1')}>
                <option value="">Automatique (l’unique PMS importé)</option>
                {COMPLETE_RESERVATION_SOURCES.map((s) => <option key={s} value={s}>{s}</option>)}
              </select>
              <span className="mt-1 block text-[11px] text-slate-500">Nécessaire seulement si plusieurs PMS sont importés. Un channel manager n’est jamais additionné au PMS.</span>
            </label>
          </Section>

          <Section n={2} title="Poids des signaux" help="Importance relative de chaque signal dans le score de demande (0 = ignoré). Les poids sont normalisés : seule la proportion compte.">
            <div className="space-y-2">
              {SIGNAL_KEYS.map((k) => {
                const w = Number(weights[k]) || 0;
                const share = totalWeight > 0 ? Math.round(w / totalWeight * 100) : 0;
                return <div key={k} className="grid grid-cols-[minmax(0,1fr)_84px_minmax(0,1fr)] items-center gap-3">
                  <span className="text-xs text-slate-700 dark:text-slate-200">{signalLabel(k)}</span>
                  <input aria-label={`Poids ${signalLabel(k)}`} type="number" min={0} step={1} disabled={readOnly} value={weights[k] ?? ''} onChange={(e) => setIn('weights', k, toNumberOrNull(e.target.value))} className={inputCls} placeholder="—" />
                  <span className="flex items-center gap-2"><span className="h-1.5 flex-1 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800"><span className="block h-full rounded-full bg-violet-500" style={{ width: `${share}%` }} /></span><span className="w-9 text-right text-[11px] tabular-nums text-slate-500">{share} %</span></span>
                </div>;
              })}
            </div>
            {compsetOn && !(cfg.compset_room_type && cfg.compset_rate_plan && cfg.compset_channel) && <p className="mt-3 rounded-lg bg-amber-50 p-2 text-[11px] text-amber-900 dark:bg-amber-950/40 dark:text-amber-200">Un export Lighthouse « tarif le plus bas » ne précise ni typologie ni plan concurrent : ne donnez un poids à la concurrence qu’une fois ces dimensions validées (section 7).</p>}
          </Section>

          <Section n={3} title="Niveaux de demande et variation de prix" help="Le score de demande (0 à 100) est classé en quatre niveaux ; chaque niveau applique une variation du tarif de référence, dans les garde-fous ci-dessous.">
            <div className="overflow-hidden rounded-lg border border-slate-200 dark:border-slate-700">
              <table className="w-full text-xs">
                <thead className="bg-slate-50 text-[11px] text-slate-500 dark:bg-slate-800"><tr><th className="px-3 py-1.5 text-left font-medium">Niveau</th><th className="px-3 py-1.5 text-left font-medium">Score à partir de</th><th className="px-3 py-1.5 text-left font-medium">Variation</th></tr></thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {LEVELS.map((l) => <tr key={l.key}>
                    <td className="px-3 py-1.5 font-medium text-slate-800 dark:text-slate-200">{l.label}</td>
                    <td className="px-3 py-1.5">{l.from === null ? <span className="text-slate-500">0</span> : <input aria-label={`Seuil ${l.label}`} type="number" min={0} max={100} disabled={readOnly} value={thresholds[l.from] ?? ''} onChange={(e) => setIn('thresholds', l.from!, toNumberOrNull(e.target.value))} className={cx(inputCls, 'w-20')} placeholder="—" />}</td>
                    <td className="px-3 py-1.5"><span className="flex items-center gap-1"><input aria-label={`Variation ${l.label}`} type="number" step={0.5} disabled={readOnly} value={adjustments[l.key] ?? ''} onChange={(e) => setIn('rate_adjustments_pct', l.key, toNumberOrNull(e.target.value))} className={cx(inputCls, 'w-20')} placeholder="—" /><span className="text-slate-500">%</span></span></td>
                  </tr>)}
                </tbody>
              </table>
            </div>
            <p className="mt-2 text-[11px] text-slate-500">
              Garde-fous (onglet Revenue Management ci-dessus) : plancher {bounds.floor ?? '—'}, plafond {bounds.ceiling ?? '—'}, variation maximale {bounds.maxChangePct ?? '—'} %. {bounds.floor == null || bounds.ceiling == null || bounds.maxChangePct == null ? 'À renseigner : sans eux, le moteur refuse de calculer.' : 'Toute proposition reste dans ces bornes.'}
            </p>
          </Section>

          <Section n={4} title="Fiabilité exigée" help="En dessous de ces seuils, le moteur maintient le tarif au lieu de proposer une variation.">
            <div className="grid grid-cols-2 gap-3">
              {num({ label: 'Sources minimum', value: cfg.minimum_sources, onChange: (v) => set('minimum_sources', v), min: 1, max: 5, help: 'Nombre de signaux disponibles requis' })}
              {num({ label: 'Couverture minimum', value: cfg.minimum_weight_coverage_pct, onChange: (v) => set('minimum_weight_coverage_pct', v), suffix: '%', min: 0, max: 100, help: 'Part du poids total disponible' })}
              {num({ label: 'Âge max. relevés marché', value: cfg.max_observation_age_hours, onChange: (v) => set('max_observation_age_hours', v), suffix: 'h', min: 1 })}
              {num({ label: 'Âge max. inventaire', value: cfg.max_inventory_age_hours, onChange: (v) => set('max_inventory_age_hours', v), suffix: 'h', min: 1 })}
              {num({ label: 'Âge max. tarif actuel', value: cfg.max_rate_age_hours, onChange: (v) => set('max_rate_age_hours', v), suffix: 'h', min: 1, help: 'Vide : même valeur que l’inventaire' })}
              {num({ label: 'Âge max. photo de carnet', value: cfg.max_pickup_snapshot_age_hours, onChange: (v) => set('max_pickup_snapshot_age_hours', v), suffix: 'h', min: 1 })}
              {num({ label: 'Tolérance PMS / carnet', value: cfg.inventory_reservation_tolerance_rooms, onChange: (v) => set('inventory_reservation_tolerance_rooms', v), suffix: 'ch.', min: 0, help: 'Écart admis avant blocage (vide : 1)' })}
            </div>
          </Section>

          <Section n={5} title="Rythme de remplissage attendu" help="Courbe de montée en charge : remplissage normalement atteint à chaque délai avant l’arrivée. Sans elle, le remplissage n’est interprété qu’à 7 jours ou moins.">
            <div className="space-y-1.5">
              {curve.length === 0 && <p className="text-[11px] text-slate-500">Aucun point : ajoutez au moins deux délais (ex. jour J et 30 jours avant).</p>}
              {curve.map((p, i) => <div key={i} className="flex items-center gap-2 text-xs">
                <span className="w-6 text-slate-500">J-</span>
                <input aria-label={`Délai du point ${i + 1}`} type="number" min={0} disabled={readOnly} value={p.lead_days ?? ''} onChange={(e) => { const c = curve.map((x) => ({ ...x })); c[i].lead_days = toNumberOrNull(e.target.value); set('occupancy_pace_curve', c); }} className={cx(inputCls, 'w-20')} placeholder="—" />
                <span className="whitespace-nowrap text-slate-500">jours :</span>
                <input aria-label={`Remplissage attendu du point ${i + 1}`} type="number" min={0} max={100} disabled={readOnly} value={p.expected_occupancy_pct ?? ''} onChange={(e) => { const c = curve.map((x) => ({ ...x })); c[i].expected_occupancy_pct = toNumberOrNull(e.target.value); set('occupancy_pace_curve', c); }} className={cx(inputCls, 'w-20')} placeholder="—" />
                <span className="whitespace-nowrap text-slate-500">% attendu</span>
                {!readOnly && <button type="button" aria-label={`Supprimer le point ${i + 1}`} onClick={() => { const c = curve.filter((_, j) => j !== i); set('occupancy_pace_curve', c.length ? c : null); }} className="ml-auto rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600"><Trash2 size={13} /></button>}
              </div>)}
              {!readOnly && <button type="button" onClick={() => set('occupancy_pace_curve', [...curve, { lead_days: null, expected_occupancy_pct: null }])} className="inline-flex items-center gap-1 text-xs font-semibold text-violet-700 dark:text-violet-300"><Plus size={13} />Ajouter un point</button>}
            </div>
            <div className="mt-3 grid grid-cols-2 gap-3">
              {num({ label: 'Écart qui sature le signal', value: cfg.occupancy_pace_scale_points, onChange: (v) => set('occupancy_pace_scale_points', v), suffix: 'pts', min: 1, help: 'Vide : 20 points' })}
              {num({ label: 'Remplissage brut jusqu’à', value: cfg.raw_occupancy_max_lead_days, onChange: (v) => set('raw_occupancy_max_lead_days', v), suffix: 'j', min: 0, help: 'Sans courbe. Vide : 7 jours' })}
            </div>
            <label className="mt-3 flex items-start gap-2 text-xs text-slate-700 dark:text-slate-200">
              <input type="checkbox" disabled={readOnly} checked={cfg.occupancy_hotel_level_fallback !== false} onChange={(e) => set('occupancy_hotel_level_fallback', e.target.checked ? null : false)} className="mt-0.5 h-4 w-4 accent-violet-600" />
              <span>Utiliser le carnet de l’hôtel entier quand une typologie n’a pas de carnet propre</span>
            </label>
          </Section>

          <Section n={6} title="Pickup" help="Comparaison des réservations gagnées au rythme attendu. Écart, en % de la capacité de la typologie, qui sature le signal." muted={!pickupOn}>
            <table className="w-full text-xs">
              <thead className="text-[11px] text-slate-500"><tr><th className="py-1 text-left font-medium">Fenêtre</th><th className="py-1 text-left font-medium">Poids</th><th className="py-1 text-left font-medium">Saturation (% capacité)</th></tr></thead>
              <tbody>
                {WINDOWS.map(([k, label]) => <tr key={k}>
                  <td className="py-1 pr-2 text-slate-700 dark:text-slate-200">{label}</td>
                  <td className="py-1 pr-2"><input aria-label={`Poids pickup ${label}`} type="number" min={0} disabled={readOnly} value={cfg.pickup_window_weights?.[k] ?? ''} onChange={(e) => setIn('pickup_window_weights', k, toNumberOrNull(e.target.value))} className={cx(inputCls, 'w-20')} placeholder="—" /></td>
                  <td className="py-1"><input aria-label={`Saturation pickup ${label}`} type="number" min={0} step={0.5} disabled={readOnly} value={cfg.pickup_scale_pct_of_capacity?.[k] ?? ''} onChange={(e) => setIn('pickup_scale_pct_of_capacity', k, toNumberOrNull(e.target.value))} className={cx(inputCls, 'w-24')} placeholder="—" /></td>
                </tr>)}
              </tbody>
            </table>
            {cfg.pickup_scale_rooms && <p className="mt-2 text-[11px] text-slate-500">Ancienne échelle en chambres présente ({JSON.stringify(cfg.pickup_scale_rooms)}) : conservée, mais la saturation en % de capacité est prioritaire si elle est renseignée.</p>}
          </Section>

          <Section n={7} title="Tarifs concurrents" help="Dimensions exactes des tarifs comparés. Le moteur écarte tout relevé qui ne correspond pas." muted={!compsetOn}>
            <div className="grid grid-cols-2 gap-3">
              <label className="block"><span className="text-xs font-medium text-slate-700 dark:text-slate-200">Typologie concurrente</span><input disabled={readOnly} value={cfg.compset_room_type ?? ''} onChange={(e) => set('compset_room_type', e.target.value || null)} className={cx(inputCls, 'mt-1')} placeholder="ex. standard" /></label>
              <label className="block"><span className="text-xs font-medium text-slate-700 dark:text-slate-200">Plan concurrent</span><input disabled={readOnly} value={cfg.compset_rate_plan ?? ''} onChange={(e) => set('compset_rate_plan', e.target.value || null)} className={cx(inputCls, 'mt-1')} placeholder="ex. flexible" /></label>
              <label className="block"><span className="text-xs font-medium text-slate-700 dark:text-slate-200">Canal</span><input disabled={readOnly} value={cfg.compset_channel ?? ''} onChange={(e) => set('compset_channel', e.target.value || null)} className={cx(inputCls, 'mt-1')} placeholder="ex. booking" /></label>
              <label className="block"><span className="text-xs font-medium text-slate-700 dark:text-slate-200">Notre typologie de référence</span>
                <select disabled={readOnly} value={cfg.compset_reference_room_type_code ?? ''} onChange={(e) => set('compset_reference_room_type_code', e.target.value || null)} className={cx(inputCls, 'mt-1')}>
                  <option value="">Tarif le plus bas de la nuit</option>
                  {roomTypes.filter((r) => r.is_active !== false).map((r) => <option key={r.id} value={r.code}>{r.name} ({r.code})</option>)}
                </select></label>
              {num({ label: 'Durée de séjour', value: cfg.compset_los, onChange: (v) => set('compset_los', v), suffix: 'nuit(s)', min: 1 })}
              {num({ label: 'Personnes', value: cfg.compset_pos, onChange: (v) => set('compset_pos', v), min: 1 })}
              {num({ label: 'Concurrents minimum', value: cfg.minimum_compset_hotels, onChange: (v) => set('minimum_compset_hotels', v), min: 1 })}
              {num({ label: 'Écart qui sature le signal', value: cfg.compset_gap_scale_pct, onChange: (v) => set('compset_gap_scale_pct', v), suffix: '%', min: 1 })}
            </div>
          </Section>

          <Section n={8} title="Demande du marché" help="Contexte des relevés Lighthouse réellement importés. Le moteur ne mélange pas des durées de séjour ou nombres de personnes différents." muted={!marketOn}>
            <select disabled={readOnly} value={marketValue} onChange={(e) => { let c: MarketContext | null = null; try { c = JSON.parse(e.target.value); } catch { /* vide */ } write({ ...cfg, market_demand_source_channel: c?.sourceChannel ?? null, market_demand_los: c?.los ?? null, market_demand_guests: c?.guests ?? null }); }} className={inputCls}>
              <option value="">Non configuré</option>
              {marketContexts.map((c) => <option key={JSON.stringify(c)} value={JSON.stringify(c)}>{c.sourceChannel} · {c.los} nuit(s) · {c.guests} personne(s)</option>)}
            </select>
            {marketContexts.length === 0 && <p className="mt-2 text-[11px] text-amber-700 dark:text-amber-300">Aucun relevé de demande marché importé.</p>}
          </Section>
        </div>
      )}
    </div>
  );
};

const Section: React.FC<{ n: number; title: string; help: string; muted?: boolean; children: React.ReactNode }> = ({ n, title, help, muted, children }) => (
  <fieldset className={cx('min-w-0 rounded-xl border border-slate-200 p-4 dark:border-slate-700', muted && 'bg-slate-50/60 dark:bg-slate-900/40')}>
    <legend className="px-1 text-xs font-semibold text-slate-900 dark:text-white"><span className="mr-1.5 inline-flex h-5 w-5 items-center justify-center rounded-full bg-violet-100 text-[10px] text-violet-700 dark:bg-violet-950 dark:text-violet-300">{n}</span>{title}{muted && <span className="ml-2 font-normal text-slate-500">· signal non utilisé (poids 0)</span>}</legend>
    <p className="mb-3 text-[11px] leading-snug text-slate-500">{help}</p>
    {children}
  </fieldset>
);

const ValidationBanner: React.FC<{ empty: boolean; validation: ReturnType<typeof parsePricingConfig> | null; parseError: string | null }> = ({ empty, validation, parseError }) => {
  if (parseError) return <Banner tone="error" title="JSON illisible" text={parseError} />;
  if (empty) return <Banner tone="warning" title="Moteur non configuré" text="Aucune recommandation ne sera générée tant que ces règles ne sont pas renseignées et enregistrées." />;
  if (!validation) return null;
  return validation.ok
    ? <Banner tone="ok" title="Configuration complète" text="Le moteur l’acceptera telle quelle. Elle ne s’applique qu’après enregistrement, à la prochaine génération des recommandations." />
    : <Banner tone="warning" title="Configuration incomplète : le moteur la refusera" text={validation.error} />;
};

const Banner: React.FC<{ tone: 'ok' | 'warning' | 'error'; title: string; text: string }> = ({ tone, title, text }) => (
  <div role="status" className={cx('flex items-start gap-2 rounded-xl border p-3 text-xs',
    tone === 'ok' ? 'border-emerald-200 bg-emerald-50 text-emerald-900 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-100'
      : tone === 'warning' ? 'border-amber-200 bg-amber-50 text-amber-900 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-100'
        : 'border-rose-200 bg-rose-50 text-rose-900 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-100')}>
    {tone === 'ok' ? <CheckCircle2 size={15} className="mt-0.5 shrink-0" /> : <AlertTriangle size={15} className="mt-0.5 shrink-0" />}
    <span><strong className="font-semibold">{title}.</strong> {text}</span>
  </div>
);
