import React, { useMemo, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { GitBranch, Save, AlertTriangle, CheckCircle2, Calculator, Pencil, X, Info } from 'lucide-react';
import {
  CALCULATION_MODE_LABELS, ROUNDING_LABELS, buildDependencyTree, formulaLabel, resolveCascade, validateRules,
  type CalculationMode, type DependencyNode, type PlanNature, type RoundingRule,
} from '../../domain/tariffRules';
import { saveRule, type PlanningData, type StoredRule } from '../../services/ratePlanningRepository';
import {
  DERIVATION_FAILURE_LABEL, NATURE_BADGE, NATURE_LABEL, buttonPrimary, buttonSecondary, cardClass, formatDateTime,
  formatMoney, inputClass, parseOptionalInt, parseOptionalNumber,
} from './planningUi';

interface Props {
  supabase: SupabaseClient;
  hotelId: string;
  currency: string;
  data: PlanningData;
  canEdit: boolean;
  onSaved: () => Promise<void> | void;
  onShowToast: (msg: string) => void;
}

export const TariffConfigurationCenter: React.FC<Props> = ({ supabase, hotelId, currency, data, canEdit, onSaved, onShowToast }) => {
  const rules = useMemo(() => [...data.rules.values()].sort((a, b) => a.code.localeCompare(b.code)), [data.rules]);
  const byId = useMemo(() => new Map(rules.map((r) => [r.ratePlanId, r] as const)), [rules]);
  const issues = useMemo(() => validateRules(rules), [rules]);
  const tree = useMemo(() => buildDependencyTree(rules.filter((r) => r.isActive)), [rules]);
  const [editing, setEditing] = useState<StoredRule | null>(null);
  const [simRoot, setSimRoot] = useState<string>(() => rules.find((r) => r.planNature === 'reference')?.ratePlanId ?? rules[0]?.ratePlanId ?? '');
  const [simRate, setSimRate] = useState('180');

  const simValue = parseOptionalNumber(simRate);
  const simulation = useMemo(
    () => (typeof simValue === 'number' && simValue > 0 && simRoot ? resolveCascade(simRoot, simValue, rules) : []),
    [simValue, simRoot, rules],
  );

  if (!rules.length) {
    return (
      <div className={`${cardClass} p-8 text-center space-y-2`}>
        <p className="text-sm font-bold text-slate-900 dark:text-slate-100">Aucun plan tarifaire pour cet hôtel</p>
        <p className="text-xs text-slate-500 max-w-lg mx-auto">Les plans sont créés à l'import du planning PMS (Données & Inventaire) ou dans Paramètres. Ils apparaîtront ici pour configurer leurs relations.</p>
      </div>
    );
  }

  const errorsFor = (id: string) => issues.filter((i) => i.ratePlanId === id);
  const errorCount = issues.filter((i) => i.severity === 'error').length;

  return (
    <div className="space-y-4">
      <div className={`${cardClass} p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3`}>
        <div className="flex items-start gap-3">
          <div className="w-9 h-9 rounded-xl bg-violet-50 dark:bg-violet-950/50 border border-violet-200 dark:border-violet-800 text-violet-600 dark:text-violet-300 flex items-center justify-center shrink-0">
            <GitBranch className="w-4 h-4" />
          </div>
          <div className="text-xs">
            <div className="font-bold text-slate-900 dark:text-slate-100">Relations entre plans tarifaires</div>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 max-w-2xl">
              Un plan <strong>de référence</strong> pilote ses plans <strong>dérivés</strong> (remise, majoration, coefficient). Un plan <strong>indépendant</strong> n'est jamais recalculé automatiquement.
              Les bornes d'un plan sont des garde-fous : un calcul qui les dépasse est bloqué et signalé, jamais écrêté en silence.
            </p>
          </div>
        </div>
        <div className={`px-3 py-1.5 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 ${errorCount ? 'bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300' : 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300'}`}>
          {errorCount ? <AlertTriangle className="w-3.5 h-3.5" /> : <CheckCircle2 className="w-3.5 h-3.5" />}
          {errorCount ? `${errorCount} incohérence(s) à corriger` : 'Configuration cohérente'}
        </div>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-3 gap-4">
        {/* Liste des plans */}
        <div className={`${cardClass} xl:col-span-2 overflow-hidden`}>
          <table className="w-full text-xs">
            <thead className="bg-slate-50 dark:bg-slate-800/60 text-[11px] text-slate-500 uppercase tracking-wide">
              <tr>
                <th className="text-left px-4 py-2.5">Plan</th>
                <th className="text-left px-3 py-2.5">Nature</th>
                <th className="text-left px-3 py-2.5">Calcul</th>
                <th className="text-left px-3 py-2.5">Arrondi</th>
                <th className="text-left px-3 py-2.5">Bornes</th>
                <th className="px-3 py-2.5" />
              </tr>
            </thead>
            <tbody>
              {rules.map((r) => {
                const planIssues = errorsFor(r.ratePlanId);
                return (
                  <tr key={r.ratePlanId} className="border-t border-slate-100 dark:border-slate-800 align-top">
                    <td className="px-4 py-2.5">
                      <div className="flex items-center gap-2">
                        <span className={`px-1.5 py-0.5 rounded border text-[10px] font-bold ${NATURE_BADGE[r.planNature]}`}>{r.code}</span>
                        <span className="font-medium text-slate-800 dark:text-slate-200">{r.name}</span>
                        {!r.isActive && <span className="text-[10px] text-slate-400">inactif</span>}
                      </div>
                      {planIssues.map((i, idx) => (
                        <div key={idx} className={`mt-1 text-[11px] ${i.severity === 'error' ? 'text-rose-600 dark:text-rose-400' : 'text-amber-600 dark:text-amber-400'}`}>{i.message}</div>
                      ))}
                      {r.id === null && <div className="mt-1 text-[10px] text-slate-400">Règle non encore enregistrée (indépendant par défaut)</div>}
                    </td>
                    <td className="px-3 py-2.5 text-slate-600 dark:text-slate-300">{NATURE_LABEL[r.planNature]}</td>
                    <td className="px-3 py-2.5 text-slate-600 dark:text-slate-300">{formulaLabel(r, byId)}</td>
                    <td className="px-3 py-2.5 text-slate-600 dark:text-slate-300">{ROUNDING_LABELS[r.roundingRule]}</td>
                    <td className="px-3 py-2.5 text-slate-600 dark:text-slate-300 tabular-nums">
                      {r.floorAmount === null && r.ceilingAmount === null ? '—' : `${r.floorAmount !== null ? formatMoney(r.floorAmount, currency) : '…'} – ${r.ceilingAmount !== null ? formatMoney(r.ceilingAmount, currency) : '…'}`}
                    </td>
                    <td className="px-3 py-2.5 text-right">
                      <button type="button" onClick={() => setEditing(r)} className={buttonSecondary} aria-label={`${canEdit ? 'Modifier' : 'Voir'} ${r.code}`}>
                        <Pencil className="w-3.5 h-3.5" /> {canEdit ? 'Modifier' : 'Voir'}
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        <div className="space-y-4">
          {/* Arbre des dépendances */}
          <div className={`${cardClass} p-4`}>
            <h4 className="text-xs font-bold text-slate-900 dark:text-slate-100 mb-3 flex items-center gap-1.5"><GitBranch className="w-3.5 h-3.5 text-violet-600" /> Graphe des relations (plans actifs)</h4>
            <ul className="space-y-1">{tree.map((n) => <TreeNode key={n.rule.ratePlanId} node={n} depth={0} byId={byId} />)}</ul>
          </div>

          {/* Simulateur */}
          <div className={`${cardClass} p-4 space-y-3`}>
            <h4 className="text-xs font-bold text-slate-900 dark:text-slate-100 flex items-center gap-1.5"><Calculator className="w-3.5 h-3.5 text-violet-600" /> Simulateur de cascade</h4>
            <div className="grid grid-cols-2 gap-2">
              <select className={inputClass} value={simRoot} onChange={(e) => setSimRoot(e.target.value)} aria-label="Plan racine">
                {rules.map((r) => <option key={r.ratePlanId} value={r.ratePlanId}>{r.code}</option>)}
              </select>
              <input className={inputClass} inputMode="decimal" value={simRate} onChange={(e) => setSimRate(e.target.value)} aria-label="Tarif racine" />
            </div>
            {simulation.length === 0 ? (
              <p className="text-[11px] text-slate-400">Aucun plan dérivé actif ne dépend de ce plan.</p>
            ) : (
              <ul className="space-y-1 text-xs">
                {simulation.map((s) => (
                  <li key={s.ratePlanId} className="flex items-center justify-between gap-2" style={{ paddingLeft: (s.level - 1) * 12 }}>
                    <span className="text-slate-600 dark:text-slate-300">{byId.get(s.ratePlanId)?.code}</span>
                    {s.result.ok
                      ? <strong className="tabular-nums text-slate-900 dark:text-slate-100">{formatMoney(s.result.rate, currency)}</strong>
                      : <span className="text-rose-600 text-[11px]">{DERIVATION_FAILURE_LABEL[s.result.reason]}{s.result.rate !== null ? ` (${formatMoney(s.result.rate, currency)})` : ''}</span>}
                  </li>
                ))}
              </ul>
            )}
            <p className="text-[10px] text-slate-400">Calcul local, rien n'est enregistré.</p>
          </div>
        </div>
      </div>

      {editing && (
        <RuleEditor
          rule={editing}
          rules={rules}
          canEdit={canEdit}
          currency={currency}
          onClose={() => setEditing(null)}
          onSave={async (next, reason) => {
            try {
              await saveRule(supabase, hotelId, next, reason);
              onShowToast(`Règle du plan ${next.code} enregistrée.`);
              setEditing(null);
              await onSaved();
            } catch (e) {
              onShowToast(e instanceof Error ? e.message : String(e));
            }
          }}
        />
      )}
    </div>
  );
};

const TreeNode: React.FC<{ node: DependencyNode; depth: number; byId: Map<string, StoredRule> }> = ({ node, depth, byId }) => (
  <li>
    <div className="flex items-center gap-2 text-xs py-0.5" style={{ paddingLeft: depth * 14 }}>
      {depth > 0 && <span className="text-slate-300">└</span>}
      <span className={`px-1.5 py-0.5 rounded border text-[10px] font-bold ${NATURE_BADGE[node.rule.planNature]}`}>{node.rule.code}</span>
      <span className="text-[11px] text-slate-500 truncate">{formulaLabel(node.rule, byId)}</span>
    </div>
    {node.children.length > 0 && <ul>{node.children.map((c) => <TreeNode key={c.rule.ratePlanId} node={c} depth={depth + 1} byId={byId} />)}</ul>}
  </li>
);

const RuleEditor: React.FC<{
  rule: StoredRule; rules: StoredRule[]; canEdit: boolean; currency: string;
  onClose: () => void; onSave: (rule: StoredRule, reason: string | null) => Promise<void>;
}> = ({ rule, rules, canEdit, currency, onClose, onSave }) => {
  const [nature, setNature] = useState<PlanNature>(rule.planNature);
  const [ref, setRef] = useState(rule.referenceRatePlanId ?? '');
  const [mode, setMode] = useState<CalculationMode>(rule.calculationMode ?? 'percent_minus');
  const [variation, setVariation] = useState(rule.variationValue !== null ? String(rule.variationValue) : '10');
  const [rounding, setRounding] = useState<RoundingRule>(rule.roundingRule);
  const [floor, setFloor] = useState(rule.floorAmount !== null ? String(rule.floorAmount) : '');
  const [ceiling, setCeiling] = useState(rule.ceilingAmount !== null ? String(rule.ceilingAmount) : '');
  const [relationActive, setRelationActive] = useState(rule.relationActive);
  const [breakfast, setBreakfast] = useState(rule.breakfastIncluded);
  const [cancellation, setCancellation] = useState(rule.cancellationPolicy ?? '');
  const [minStay, setMinStay] = useState(rule.minStayDefault !== null ? String(rule.minStayDefault) : '');
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);

  const fl = parseOptionalNumber(floor);
  const ce = parseOptionalNumber(ceiling);
  const va = parseOptionalNumber(variation);
  const ms = parseOptionalInt(minStay);
  const candidate: StoredRule | null =
    fl === 'invalid' || ce === 'invalid' || va === 'invalid' || ms === 'invalid' ? null : {
      ...rule,
      planNature: nature,
      referenceRatePlanId: nature === 'derived' ? ref || null : null,
      calculationMode: nature === 'derived' ? mode : null,
      variationValue: nature === 'derived' ? va : null,
      roundingRule: rounding,
      floorAmount: fl,
      ceilingAmount: ce,
      relationActive,
      breakfastIncluded: breakfast,
      cancellationPolicy: cancellation.trim() || null,
      minStayDefault: ms,
    };
  // La validation porte sur l'ensemble des plans, avec la règle en cours d'édition substituée.
  const problems = candidate
    ? validateRules(rules.map((r) => (r.ratePlanId === rule.ratePlanId ? candidate : r))).filter((i) => i.severity === 'error' && (i.ratePlanId === rule.ratePlanId || i.message.startsWith('Dépendance')))
    : [{ ratePlanId: rule.ratePlanId, severity: 'error' as const, message: 'Valeur numérique invalide.' }];
  const minStayError = typeof ms === 'number' && (ms < 1 || ms > 60);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4" onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-label={`Règle du plan ${rule.code}`} className={`${cardClass} w-full max-w-lg max-h-[90vh] overflow-y-auto p-5 space-y-4`} onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between">
          <div>
            <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">Plan {rule.code}</h3>
            <p className="text-[11px] text-slate-500">{rule.name}{rule.updatedAt ? ` · modifié le ${formatDateTime(rule.updatedAt)} · v${rule.version}` : ''}</p>
          </div>
          <button type="button" onClick={onClose} aria-label="Fermer" className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"><X className="w-4 h-4" /></button>
        </div>

        <fieldset disabled={!canEdit} className="space-y-3">
          <div className="grid grid-cols-3 gap-2">
            {(['reference', 'derived', 'independent'] as PlanNature[]).map((n) => (
              <button key={n} type="button" onClick={() => setNature(n)}
                className={`px-3 py-2 rounded-xl border text-xs font-bold cursor-pointer ${nature === n ? 'bg-violet-600 border-violet-600 text-white' : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'}`}>
                {NATURE_LABEL[n]}
              </button>
            ))}
          </div>

          {nature === 'derived' && (
            <div className="grid grid-cols-2 gap-2">
              <label className="text-[11px] text-slate-500 col-span-2">Plan de référence
                <select className={inputClass} value={ref} onChange={(e) => setRef(e.target.value)}>
                  <option value="">— Choisir —</option>
                  {rules.filter((r) => r.ratePlanId !== rule.ratePlanId).map((r) => <option key={r.ratePlanId} value={r.ratePlanId} disabled={!r.isActive}>{r.code} — {r.name}{!r.isActive ? ' (inactif)' : ''}</option>)}
                </select>
              </label>
              <label className="text-[11px] text-slate-500">Mode
                <select className={inputClass} value={mode} onChange={(e) => setMode(e.target.value as CalculationMode)}>
                  {(Object.keys(CALCULATION_MODE_LABELS) as CalculationMode[]).map((m) => <option key={m} value={m}>{CALCULATION_MODE_LABELS[m]}</option>)}
                </select>
              </label>
              <label className="text-[11px] text-slate-500">Valeur {mode.startsWith('percent') ? '(%)' : mode === 'multiplier' ? '(×)' : `(${currency})`}
                <input className={inputClass} inputMode="decimal" value={variation} onChange={(e) => setVariation(e.target.value)} />
              </label>
              <label className="col-span-2 flex items-center gap-1.5 text-xs text-slate-700 dark:text-slate-200">
                <input type="checkbox" className="accent-violet-600" checked={relationActive} onChange={(e) => setRelationActive(e.target.checked)} /> Relation active (décochez pour figer ce plan temporairement)
              </label>
            </div>
          )}

          <div className="grid grid-cols-3 gap-2">
            <label className="text-[11px] text-slate-500">Arrondi
              <select className={inputClass} value={rounding} onChange={(e) => setRounding(e.target.value as RoundingRule)}>
                {(Object.keys(ROUNDING_LABELS) as RoundingRule[]).map((r) => <option key={r} value={r}>{ROUNDING_LABELS[r]}</option>)}
              </select>
            </label>
            <label className="text-[11px] text-slate-500">Plancher ({currency})
              <input className={inputClass} inputMode="decimal" value={floor} onChange={(e) => setFloor(e.target.value)} placeholder="aucun" />
            </label>
            <label className="text-[11px] text-slate-500">Plafond ({currency})
              <input className={inputClass} inputMode="decimal" value={ceiling} onChange={(e) => setCeiling(e.target.value)} placeholder="aucun" />
            </label>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <label className="text-[11px] text-slate-500">Annulation (libellé)
              <input className={inputClass} value={cancellation} onChange={(e) => setCancellation(e.target.value)} maxLength={120} placeholder="ex. Flexible J-2" />
            </label>
            <label className="text-[11px] text-slate-500">Durée min. par défaut
              <input className={inputClass} inputMode="numeric" value={minStay} onChange={(e) => setMinStay(e.target.value)} placeholder="—" />
            </label>
            <label className="col-span-2 flex items-center gap-1.5 text-xs text-slate-700 dark:text-slate-200">
              <input type="checkbox" className="accent-violet-600" checked={breakfast} onChange={(e) => setBreakfast(e.target.checked)} /> Petit-déjeuner inclus
            </label>
          </div>
          <p className="text-[11px] text-slate-400 flex items-start gap-1"><Info className="w-3 h-3 mt-0.5 shrink-0" /> Libellé d'annulation, petit-déjeuner et durée par défaut sont documentaires : ils ne modifient aucun tarif.</p>

          {canEdit && <input className={inputClass} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Motif (conservé dans le journal des paramètres)" maxLength={500} />}
        </fieldset>

        {(problems.length > 0 || minStayError) && (
          <ul role="alert" className="text-[11px] text-rose-600 dark:text-rose-400 space-y-0.5">
            {[...new Set(problems.map((p) => p.message))].map((m) => <li key={m}>{m}</li>)}
            {minStayError && <li>Durée minimale : entier entre 1 et 60.</li>}
          </ul>
        )}

        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className={buttonSecondary}>{canEdit ? 'Annuler' : 'Fermer'}</button>
          {canEdit && (
            <button type="button" className={buttonPrimary} disabled={saving || !candidate || problems.length > 0 || minStayError}
              onClick={async () => { if (!candidate) return; setSaving(true); await onSave(candidate, reason.trim() || null); setSaving(false); }}>
              <Save className="w-3.5 h-3.5" /> {saving ? 'Enregistrement…' : 'Enregistrer la règle'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
