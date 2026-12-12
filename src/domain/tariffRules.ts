/**
 * Moteur de règles tarifaires FLOWTYM (pur, sans I/O).
 *
 * Reprend la logique utile du centre de configuration Google AI Studio de `main`
 * (plans de référence / dérivés / indépendants, arrondis, cascade multi-niveaux,
 * détection de cycles) en corrigeant ses défauts constatés :
 *   - plus de plancher caché à 50 € ni de « Math.max(40, …) » : seuls les bornes
 *     configurées sur le plan s'appliquent, et un dépassement est signalé, pas masqué ;
 *   - plus de cas particulier codé en dur sur le code « BB » ;
 *   - plus de formule libre retombant silencieusement sur le tarif de référence ;
 *   - un plan indépendant ou à relation désactivée n'est jamais recalculé.
 */

export type PlanNature = "reference" | "derived" | "independent";
export type CalculationMode = "percent_minus" | "percent_plus" | "fixed_minus" | "fixed_plus" | "multiplier";
export type RoundingRule = "none" | "nearest_euro" | "nearest_5" | "end_99";

export interface RatePlanRule {
  ratePlanId: string;
  code: string;
  name: string;
  isActive: boolean;
  planNature: PlanNature;
  referenceRatePlanId: string | null;
  calculationMode: CalculationMode | null;
  variationValue: number | null;
  roundingRule: RoundingRule;
  floorAmount: number | null;
  ceilingAmount: number | null;
  relationActive: boolean;
}

export const CALCULATION_MODE_LABELS: Record<CalculationMode, string> = {
  percent_minus: "Remise en %",
  percent_plus: "Majoration en %",
  fixed_minus: "Remise fixe",
  fixed_plus: "Supplément fixe",
  multiplier: "Coefficient",
};

export const ROUNDING_LABELS: Record<RoundingRule, string> = {
  none: "Au centime",
  nearest_euro: "À l'euro le plus proche",
  nearest_5: "Aux 5 € les plus proches",
  end_99: "Terminaison ,99",
};

export function applyRounding(value: number, rule: RoundingRule): number {
  if (!Number.isFinite(value)) return Number.NaN;
  switch (rule) {
    case "nearest_euro":
      return Math.round(value);
    case "nearest_5":
      return Math.round(value / 5) * 5;
    case "end_99": {
      // 120 -> 119,99 ; 119,20 -> 119,99 : le prix affiché finit toujours par ,99 et reste à moins d'un euro.
      const ceil = Math.ceil(value - 1e-9);
      return Math.round((ceil - 0.01) * 100) / 100;
    }
    case "none":
    default:
      return Math.round(value * 100) / 100;
  }
}

/** Le plan doit-il être recalculé automatiquement à partir de sa référence ? */
export function isAutoDerived(rule: RatePlanRule): boolean {
  return (
    rule.isActive &&
    rule.planNature === "derived" &&
    rule.relationActive &&
    rule.referenceRatePlanId !== null &&
    rule.calculationMode !== null &&
    rule.variationValue !== null
  );
}

export function formulaLabel(rule: RatePlanRule, plansById: Map<string, RatePlanRule>): string {
  if (rule.planNature === "reference") return "Tarif de référence";
  if (rule.planNature === "independent") return "Tarif indépendant";
  const ref = rule.referenceRatePlanId ? plansById.get(rule.referenceRatePlanId)?.code ?? "?" : "?";
  const v = rule.variationValue ?? 0;
  const suffix = rule.relationActive ? "" : " (relation suspendue)";
  switch (rule.calculationMode) {
    case "percent_minus": return `${ref} − ${v} %${suffix}`;
    case "percent_plus": return `${ref} + ${v} %${suffix}`;
    case "fixed_minus": return `${ref} − ${v} €${suffix}`;
    case "fixed_plus": return `${ref} + ${v} €${suffix}`;
    case "multiplier": return `${ref} × ${v}${suffix}`;
    default: return `Dérivé de ${ref}${suffix}`;
  }
}

export type DerivationResult =
  | { ok: true; rate: number; raw: number }
  | { ok: false; reason: "not_derived" | "invalid_reference_rate" | "non_positive" | "below_floor" | "above_ceiling" | "rounding_cancels_variation"; raw: number | null; rate: number | null };

/**
 * Calcule le tarif d'un plan dérivé à partir du tarif de son plan de référence.
 * Un résultat hors bornes n'est PAS écrêté : il est renvoyé en erreur pour que l'utilisateur décide.
 */
export function computeDerivedRate(referenceRate: number, rule: RatePlanRule): DerivationResult {
  if (!isAutoDerived(rule)) return { ok: false, reason: "not_derived", raw: null, rate: null };
  if (!Number.isFinite(referenceRate) || referenceRate <= 0) {
    return { ok: false, reason: "invalid_reference_rate", raw: null, rate: null };
  }
  const v = rule.variationValue as number;
  let raw: number;
  switch (rule.calculationMode) {
    case "percent_minus": raw = referenceRate * (1 - v / 100); break;
    case "percent_plus": raw = referenceRate * (1 + v / 100); break;
    case "fixed_minus": raw = referenceRate - v; break;
    case "fixed_plus": raw = referenceRate + v; break;
    case "multiplier": raw = referenceRate * v; break;
    default: return { ok: false, reason: "not_derived", raw: null, rate: null };
  }
  const rate = applyRounding(raw, rule.roundingRule);
  if (!(rate > 0)) return { ok: false, reason: "non_positive", raw, rate };
  // Une remise (ou un supplément) que l'arrondi annule ou inverse détruit l'écart entre plans :
  // ex. NRF -2 % arrondi aux 5 € sur un BAR à 100 € = 100 €, le NRF n'est plus moins cher que le flexible.
  if ((raw < referenceRate && rate >= referenceRate) || (raw > referenceRate && rate <= referenceRate)) {
    return { ok: false, reason: "rounding_cancels_variation", raw, rate };
  }
  if (rule.floorAmount !== null && rate < rule.floorAmount) return { ok: false, reason: "below_floor", raw, rate };
  if (rule.ceilingAmount !== null && rate > rule.ceilingAmount) return { ok: false, reason: "above_ceiling", raw, rate };
  return { ok: true, rate, raw };
}

/** Renvoie le cycle (liste d'identifiants, premier = dernier) ou null. */
export function detectCycle(rules: RatePlanRule[]): string[] | null {
  const byId = new Map(rules.map((r) => [r.ratePlanId, r]));
  const state = new Map<string, "visiting" | "done">();
  const visit = (id: string, trail: string[]): string[] | null => {
    const s = state.get(id);
    if (s === "visiting") return [...trail.slice(trail.indexOf(id)), id];
    if (s === "done") return null;
    state.set(id, "visiting");
    const rule = byId.get(id);
    if (rule && rule.planNature === "derived" && rule.referenceRatePlanId) {
      const found = visit(rule.referenceRatePlanId, [...trail, id]);
      if (found) return found;
    }
    state.set(id, "done");
    return null;
  };
  for (const r of rules) {
    const c = visit(r.ratePlanId, []);
    if (c) return c;
  }
  return null;
}

export interface RuleIssue {
  ratePlanId: string;
  severity: "error" | "warning";
  message: string;
}

export function validateRules(rules: RatePlanRule[]): RuleIssue[] {
  const issues: RuleIssue[] = [];
  const byId = new Map(rules.map((r) => [r.ratePlanId, r]));
  const codes = new Map<string, string>();
  for (const r of rules) {
    const code = r.code.trim().toUpperCase();
    if (codes.has(code)) issues.push({ ratePlanId: r.ratePlanId, severity: "error", message: `Code en doublon : ${code}` });
    codes.set(code, r.ratePlanId);

    if (r.floorAmount !== null && r.ceilingAmount !== null && r.floorAmount > r.ceilingAmount) {
      issues.push({ ratePlanId: r.ratePlanId, severity: "error", message: "Le plancher dépasse le plafond." });
    }
    if (r.planNature !== "derived") continue;
    if (!r.referenceRatePlanId) {
      issues.push({ ratePlanId: r.ratePlanId, severity: "error", message: "Un plan dérivé doit avoir un plan de référence." });
      continue;
    }
    if (r.referenceRatePlanId === r.ratePlanId) {
      issues.push({ ratePlanId: r.ratePlanId, severity: "error", message: "Un plan ne peut pas dériver de lui-même." });
      continue;
    }
    const ref = byId.get(r.referenceRatePlanId);
    if (!ref) issues.push({ ratePlanId: r.ratePlanId, severity: "error", message: "Le plan de référence n'existe plus." });
    else if (!ref.isActive) issues.push({ ratePlanId: r.ratePlanId, severity: "error", message: `Le plan de référence ${ref.code} est inactif.` });
    if (!r.calculationMode || r.variationValue === null || !Number.isFinite(r.variationValue)) {
      issues.push({ ratePlanId: r.ratePlanId, severity: "error", message: "Mode de calcul et valeur obligatoires." });
    } else if (r.calculationMode === "multiplier" && (r.variationValue <= 0 || r.variationValue > 10)) {
      issues.push({ ratePlanId: r.ratePlanId, severity: "error", message: "Le coefficient doit être compris entre 0 et 10." });
    } else if ((r.calculationMode === "percent_minus" || r.calculationMode === "percent_plus") && (r.variationValue < 0 || r.variationValue >= 100)) {
      issues.push({ ratePlanId: r.ratePlanId, severity: "error", message: "Le pourcentage doit être compris entre 0 et 99,99." });
    } else if (r.variationValue < 0) {
      issues.push({ ratePlanId: r.ratePlanId, severity: "error", message: "La valeur doit être positive (le sens est donné par le mode)." });
    }
    if (!r.relationActive) {
      issues.push({ ratePlanId: r.ratePlanId, severity: "warning", message: "Relation suspendue : ce plan ne suivra plus sa référence." });
    }
  }
  const cycle = detectCycle(rules);
  if (cycle) {
    const label = cycle.map((id) => byId.get(id)?.code ?? id).join(" → ");
    for (const id of new Set(cycle)) issues.push({ ratePlanId: id, severity: "error", message: `Dépendance circulaire : ${label}` });
  }
  return issues;
}

export interface CascadeStep {
  ratePlanId: string;
  level: number;
  parentRatePlanId: string;
  result: DerivationResult;
}

/**
 * Propage un nouveau tarif racine vers tous les plans qui en dépendent (A → B → C).
 * Un plan en erreur arrête la propagation de sa propre branche, pas celle des autres.
 */
export function resolveCascade(rootRatePlanId: string, rootRate: number, rules: RatePlanRule[]): CascadeStep[] {
  const steps: CascadeStep[] = [];
  const visited = new Set<string>([rootRatePlanId]);
  const queue: { id: string; rate: number; level: number }[] = [{ id: rootRatePlanId, rate: rootRate, level: 0 }];
  while (queue.length) {
    const current = queue.shift()!;
    const children = rules
      .filter((r) => r.referenceRatePlanId === current.id && isAutoDerived(r) && !visited.has(r.ratePlanId))
      .sort((a, b) => a.code.localeCompare(b.code));
    for (const child of children) {
      visited.add(child.ratePlanId);
      const result = computeDerivedRate(current.rate, child);
      steps.push({ ratePlanId: child.ratePlanId, level: current.level + 1, parentRatePlanId: current.id, result });
      if (result.ok) queue.push({ id: child.ratePlanId, rate: result.rate, level: current.level + 1 });
    }
  }
  return steps;
}

export interface DependencyNode {
  rule: RatePlanRule;
  children: DependencyNode[];
}

export function buildDependencyTree(rules: RatePlanRule[]): DependencyNode[] {
  const ids = new Set(rules.map((r) => r.ratePlanId));
  const visited = new Set<string>();
  const build = (rule: RatePlanRule): DependencyNode => {
    visited.add(rule.ratePlanId);
    const children = rules
      .filter((c) => c.planNature === "derived" && c.referenceRatePlanId === rule.ratePlanId && !visited.has(c.ratePlanId))
      .sort((a, b) => a.code.localeCompare(b.code))
      .map(build);
    return { rule, children };
  };
  const roots = rules
    .filter((r) => r.planNature !== "derived" || !r.referenceRatePlanId || !ids.has(r.referenceRatePlanId))
    .sort((a, b) => (a.planNature === "reference" ? -1 : 0) - (b.planNature === "reference" ? -1 : 0) || a.code.localeCompare(b.code));
  const tree = roots.map(build);
  // Plans pris dans un cycle : jamais atteints depuis une racine, on les expose quand même.
  for (const r of rules) if (!visited.has(r.ratePlanId)) tree.push({ rule: r, children: [] });
  return tree;
}

export type BulkMode = "set" | "delta_amount" | "delta_pct";

export function applyBulkChange(current: number | null, mode: BulkMode, value: number): number | null {
  if (!Number.isFinite(value)) return null;
  if (mode === "set") return value > 0 ? Math.round(value * 100) / 100 : null;
  if (current === null || !Number.isFinite(current)) return null;
  const next = mode === "delta_amount" ? current + value : current * (1 + value / 100);
  const rounded = Math.round(next * 100) / 100;
  return rounded > 0 ? rounded : null;
}

/** Inventaire : chambres physiques connues ou non, jamais d'invention. */
export function validateInventoryOverride(input: {
  physicalRooms: number | null;
  sellableRooms: number | null;
  outOfOrderRooms: number | null;
}): string | null {
  const { physicalRooms, sellableRooms, outOfOrderRooms } = input;
  for (const [label, v] of [["Chambres vendables", sellableRooms], ["Hors service", outOfOrderRooms]] as const) {
    if (v !== null && (!Number.isInteger(v) || v < 0)) return `${label} : nombre entier positif attendu.`;
  }
  if (physicalRooms === null) return null;
  if (outOfOrderRooms !== null && outOfOrderRooms > physicalRooms) {
    return `Hors service (${outOfOrderRooms}) supérieur au parc physique (${physicalRooms}).`;
  }
  if (sellableRooms !== null && sellableRooms + (outOfOrderRooms ?? 0) > physicalRooms) {
    return `Vendables + hors service (${sellableRooms + (outOfOrderRooms ?? 0)}) supérieur au parc physique (${physicalRooms}).`;
  }
  return null;
}

/** Dates ISO entre deux bornes incluses, filtrées par jour de semaine (0 = dimanche). */
export function expandDates(from: string, to: string, weekdays: number[] = [0, 1, 2, 3, 4, 5, 6], max = 400): string[] {
  const out: string[] = [];
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || from > to) return out;
  const d = new Date(from + "T00:00:00Z");
  while (out.length < max) {
    const iso = d.toISOString().slice(0, 10);
    if (iso > to) break;
    if (weekdays.includes(d.getUTCDay())) out.push(iso);
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return out;
}
