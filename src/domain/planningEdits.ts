/**
 * Préparation pure des écritures du planning tarifaire (saisie unitaire et modification en masse),
 * avec propagation optionnelle vers les plans dérivés. Rien n'est écrit ici : le résultat est
 * envoyé tel quel à la RPC save_rate_calendar_entries, qui l'applique de façon atomique.
 */
import { rateCellKey, type RateCell } from "./ratePlanningGrid";
import { applyBulkChange, computeDerivedRate, isAutoDerived, type BulkMode, type DerivationResult, type RatePlanRule } from "./tariffRules";

export interface PlannedEntry {
  roomTypeId: string;
  ratePlanId: string;
  stayDate: string;
  rateAmount: number | null;
  minStay: number | null;
  maxStay: number | null;
  closedToArrival: boolean;
  closedToDeparture: boolean;
  stopSell: boolean;
  origin: "manual" | "bulk" | "derived" | "recommendation";
  expectedVersion: number | null;
}

export interface PlanFailure {
  roomTypeId: string;
  ratePlanId: string;
  stayDate: string;
  reason: Exclude<DerivationResult, { ok: true }>["reason"];
  rate: number | null;
}

export interface Restrictions {
  minStay: number | null;
  maxStay: number | null;
  closedToArrival: boolean;
  closedToDeparture: boolean;
  stopSell: boolean;
}

const restrictionsOf = (cell: RateCell | undefined): Restrictions => ({
  minStay: cell?.entry?.minStay ?? null,
  maxStay: cell?.entry?.maxStay ?? null,
  closedToArrival: cell?.entry?.closedToArrival ?? false,
  closedToDeparture: cell?.entry?.closedToDeparture ?? false,
  stopSell: cell?.entry?.stopSell ?? false,
});

/**
 * Propagation pour une typologie et une date : chaque plan modifié explicitement transmet sa
 * nouvelle valeur à ses dérivés (un plan n'a qu'une référence, donc pas de conflit). Un plan
 * modifié explicitement n'est jamais écrasé par la propagation, mais propage sa propre valeur.
 */
function propagate(
  roomTypeId: string, stayDate: string, changed: Map<string, number>,
  rules: RatePlanRule[], cells: Map<string, RateCell>, locked: Set<string> = new Set(),
): { entries: PlannedEntry[]; failures: PlanFailure[] } {
  const entries: PlannedEntry[] = [];
  const failures: PlanFailure[] = [];
  const explicit = new Set([...changed.keys(), ...locked]);
  const values = new Map(changed);
  const queue = [...changed.keys()];
  const seen = new Set(queue);
  while (queue.length) {
    const parent = queue.shift()!;
    const parentRate = values.get(parent)!;
    const children = rules
      .filter((r) => r.referenceRatePlanId === parent && isAutoDerived(r) && !explicit.has(r.ratePlanId) && !seen.has(r.ratePlanId))
      .sort((a, b) => a.code.localeCompare(b.code));
    for (const child of children) {
      seen.add(child.ratePlanId);
      const cell = cells.get(rateCellKey(roomTypeId, child.ratePlanId, stayDate));
      if (!cell) continue; // plan non applicable à cette typologie
      const result = computeDerivedRate(parentRate, child);
      if (!result.ok) {
        failures.push({ roomTypeId, ratePlanId: child.ratePlanId, stayDate, reason: result.reason, rate: result.rate });
        continue;
      }
      values.set(child.ratePlanId, result.rate);
      queue.push(child.ratePlanId);
      entries.push({
        roomTypeId, ratePlanId: child.ratePlanId, stayDate, rateAmount: result.rate,
        ...restrictionsOf(cell), origin: "derived", expectedVersion: cell.entry?.version ?? null,
      });
    }
  }
  return { entries, failures };
}

export function planCellEdit(input: {
  cell: RateCell;
  rateAmount: number | null;
  restrictions?: Partial<Restrictions>;
  cascade: boolean;
  rules: RatePlanRule[];
  cells: Map<string, RateCell>;
}): { entries: PlannedEntry[]; failures: PlanFailure[] } {
  const { cell, rateAmount, cascade, rules, cells } = input;
  const root: PlannedEntry = {
    roomTypeId: cell.roomTypeId, ratePlanId: cell.ratePlanId, stayDate: cell.stayDate, rateAmount,
    ...restrictionsOf(cell), ...input.restrictions,
    origin: "manual", expectedVersion: cell.entry?.version ?? null,
  };
  if (!cascade || rateAmount === null) return { entries: [root], failures: [] };
  const derived = propagate(cell.roomTypeId, cell.stayDate, new Map([[cell.ratePlanId, rateAmount]]), rules, cells);
  return { entries: [root, ...derived.entries], failures: derived.failures };
}

export interface BulkInput {
  dates: string[];
  roomTypeIds: string[];
  ratePlanIds: string[];
  mode: BulkMode | "restrictions_only";
  value: number;
  minStay: number | null | "unchanged";
  stopSell: "unchanged" | "open" | "closed";
  cascade: boolean;
  rules: RatePlanRule[];
  cells: Map<string, RateCell>;
}

/**
 * Base d'un delta : la valeur affichée (planning Flowtym, sinon dernière observation PMS).
 * Une cellule sans base connue est ignorée et comptée, jamais inventée.
 * Les plans choisis explicitement priment sur la propagation.
 */
export function planBulkEdit(input: BulkInput): { entries: PlannedEntry[]; failures: PlanFailure[]; skippedNoBase: number } {
  const entries: PlannedEntry[] = [];
  const failures: PlanFailure[] = [];
  let skippedNoBase = 0;
  const explicit = new Set<string>();
  for (const d of input.dates) for (const rt of input.roomTypeIds) for (const p of input.ratePlanIds) {
    if (input.cells.has(rateCellKey(rt, p, d))) explicit.add(rateCellKey(rt, p, d));
  }
  const groups = new Map<string, Map<string, number>>();
  for (const key of explicit) {
    const cell = input.cells.get(key)!;
    const base = restrictionsOf(cell);
    const restrictions: Restrictions = {
      ...base,
      minStay: input.minStay === "unchanged" ? base.minStay : input.minStay,
      stopSell: input.stopSell === "unchanged" ? base.stopSell : input.stopSell === "closed",
    };
    let rate: number | null;
    if (input.mode === "restrictions_only") {
      rate = cell.entry ? cell.entry.rateAmount : cell.displayedRate;
    } else {
      rate = applyBulkChange(cell.displayedRate, input.mode, input.value);
      if (rate === null) { skippedNoBase++; continue; }
    }
    entries.push({
      roomTypeId: cell.roomTypeId, ratePlanId: cell.ratePlanId, stayDate: cell.stayDate, rateAmount: rate,
      ...restrictions, origin: "bulk", expectedVersion: cell.entry?.version ?? null,
    });
    if (input.cascade && input.mode !== "restrictions_only" && rate !== null) {
      const g = `${cell.roomTypeId}::${cell.stayDate}`;
      if (!groups.has(g)) groups.set(g, new Map());
      groups.get(g)!.set(cell.ratePlanId, rate);
    }
  }
  for (const [g, changed] of groups) {
    const [roomTypeId, stayDate] = g.split("::");
    // Les plans choisis mais sans base connue restent intacts : la propagation ne les remplit pas.
    const locked = new Set(input.ratePlanIds);
    const derived = propagate(roomTypeId, stayDate, changed, input.rules, input.cells, locked);
    entries.push(...derived.entries);
    failures.push(...derived.failures);
  }
  return { entries, failures, skippedNoBase };
}
