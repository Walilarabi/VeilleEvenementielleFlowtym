/**
 * FLOWTYM RMS — libellés métier des codes techniques du moteur de recommandation
 * et du journal des décisions.
 *
 * Le moteur (`supabase/functions/revenue-api/_shared/pricingEngine.ts`) produit des
 * codes stables (`PRICING_V2_HIGH`, `no_fresh_pickup`, `conflicted`…) qui servent à
 * l'audit. Un hôtelier ne doit jamais les lire tels quels : ce module les traduit.
 * Un code inconnu n'est pas masqué : il est renvoyé tel quel, signalé comme tel,
 * pour qu'un nouveau code du moteur reste visible au lieu de disparaître.
 */

export type DemandLevel = "faible" | "normal" | "eleve" | "exceptionnel";

const STRATEGY_LABELS: Record<string, string> = {
  PRICING_V2_LOW: "Demande faible",
  PRICING_V2_NORMAL: "Demande normale",
  PRICING_V2_HIGH: "Demande élevée",
  PRICING_V2_EXCEPTIONAL: "Demande exceptionnelle",
  HOLD_INSUFFICIENT_DATA: "Maintien : données insuffisantes",
  HOLD_DATA_CONFLICT: "Maintien : données contradictoires",
  HOLD_ROOM_TYPE_ORDER: "Maintien : hiérarchie entre typologies à arbitrer",
  HOLD_CUT_ALREADY_BELOW_MARKET: "Maintien : déjà sous le marché, baisse non étayée",
  HOLD_PHANTOM_BOOKINGS: "Maintien : carnet douteux (réservations susceptibles d'être annulées)",
};

export const DEMAND_LEVEL_LABELS: Record<DemandLevel, string> = {
  faible: "Faible",
  normal: "Normale",
  eleve: "Élevée",
  exceptionnel: "Exceptionnelle",
};

const QUALITY_LABELS: Record<string, { label: string; help: string }> = {
  valid: { label: "Sources suffisantes", help: "Assez de sources fraîches pour proposer une variation." },
  degraded: { label: "Sources partielles", help: "Trop peu de sources fraîches : le moteur maintient le tarif." },
  insufficient: { label: "Aucune source exploitable", help: "Aucune source fraîche : le moteur maintient le tarif." },
  stale: { label: "Sources périmées", help: "Les données ont dépassé le délai de fraîcheur paramétré." },
  conflicted: { label: "Données contradictoires", help: "L'inventaire et le carnet du PMS ne concordent pas : aucune variation n'est autorisée tant que l'écart n'est pas corrigé." },
};

const STATUS_LABELS: Record<string, string> = {
  pending: "À examiner",
  accepted: "Validée",
  approved: "Validée",
  modified: "Modifiée",
  rejected: "Rejetée",
  expired: "Remplacée par une version plus récente",
};

const SIGNAL_LABELS: Record<string, string> = {
  occupancy: "Remplissage",
  pickup: "Rythme de réservation (pickup)",
  event: "Événements",
  compset: "Tarifs concurrents",
  market_demand: "Demande du marché",
};

const MISSING_REASON_LABELS: Record<string, string> = {
  no_fresh_pickup: "aucune photo de carnet assez récente pour mesurer le pickup",
  no_validated_event: "aucun événement validé sur cette nuit",
  no_reference_room_type_rate: "pas de tarif de la typologie de référence pour comparer aux concurrents",
  no_fresh_market_demand: "pas de relevé de demande marché assez récent",
  stay_date_in_past: "nuit déjà passée",
  lead_time_beyond_pace_curve: "date au-delà de la courbe de montée en charge paramétrée",
  occupancy_not_lead_time_adjusted: "remplissage non interprétable si loin de la date sans courbe de montée en charge",
  no_current_snapshot: "aucune photo de carnet récente",
  no_reference_snapshot: "aucune photo de carnet de comparaison",
};

const SKIP_REASON_LABELS: Record<string, string> = {
  base_rate_observation_missing_or_unavailable: "tarif BAR actuel absent ou fermé à la vente",
  stale_base_rate_observation: "tarif BAR actuel trop ancien",
  current_rate_outside_configured_bounds: "tarif actuel hors du plancher ou du plafond paramétrés",
  decision_awaiting_rate_update: "décision déjà prise, en attente de mise à jour du tarif",
};

const DECISION_ACTION_LABELS: Record<string, string> = {
  accept: "Validée",
  accepted: "Validée",
  approve: "Validée",
  approved: "Validée",
  modify: "Tarif modifié",
  modified: "Tarif modifié",
  reject: "Rejetée",
  rejected: "Rejetée",
};

const DECISION_REASON_LABELS: Record<string, string> = {
  APPROVED_BY_REVENUE_MANAGER: "Validée par le revenue manager",
  MANUAL_RATE_ADJUSTMENT: "Ajustement manuel du tarif",
  RECOMMENDATION_REJECTED: "Recommandation rejetée",
  BATCH_APPROVED_BY_REVENUE_MANAGER: "Validée en lot par le revenue manager",
};

const unknown = (code: string) => `Code non traduit : ${code}`;

export const strategyLabel = (code: string | null | undefined): string =>
  !code ? "—" : STRATEGY_LABELS[code] ?? unknown(code);

export const demandLevelLabel = (level: string | null | undefined): string =>
  !level ? "Non mesurée" : DEMAND_LEVEL_LABELS[level as DemandLevel] ?? unknown(level);

export const qualityLabel = (status: string | null | undefined): string =>
  !status ? "—" : QUALITY_LABELS[status]?.label ?? unknown(status);

export const qualityHelp = (status: string | null | undefined): string =>
  !status ? "" : QUALITY_LABELS[status]?.help ?? "";

export const recommendationStatusLabel = (status: string | null | undefined): string =>
  !status ? "—" : STATUS_LABELS[status] ?? unknown(status);

export const signalLabel = (key: string): string => SIGNAL_LABELS[key] ?? unknown(key);

export const missingReasonLabel = (code: string | null | undefined): string =>
  !code ? "donnée absente" : MISSING_REASON_LABELS[code] ?? unknown(code);

export const skipReasonLabel = (code: string | null | undefined): string =>
  !code ? "—" : SKIP_REASON_LABELS[code] ?? unknown(code);

export const decisionActionLabel = (code: string | null | undefined): string =>
  !code ? "—" : DECISION_ACTION_LABELS[code] ?? unknown(code);

export const decisionReasonLabel = (code: string | null | undefined): string =>
  !code ? "—" : DECISION_REASON_LABELS[code] ?? unknown(code);

/** Sens de la proposition, pour un libellé d'action lisible : « Hausser », « Baisser », « Maintenir ». */
export function proposalDirection(deltaAmount: number | null | undefined): "up" | "down" | "hold" {
  const d = Number(deltaAmount ?? 0);
  if (!Number.isFinite(d) || Math.abs(d) < 0.005) return "hold";
  return d > 0 ? "up" : "down";
}

export const DIRECTION_LABELS = { up: "Hausser", down: "Baisser", hold: "Maintenir" } as const;

/** Signal tel que l'enregistre le moteur dans `evidence.signals`. */
export interface EvidenceSignal {
  value: number | null;
  weight: number;
  contributionPoints: number | null;
  missingReason: string | null;
  detail?: Record<string, unknown>;
}

/**
 * Lit les signaux d'une preuve et les présente pour un hôtelier : signaux utilisés
 * (avec leur part dans le score) et signaux manquants (avec la raison en clair).
 * Les signaux de poids nul ne sont pas listés : ils ne comptent pas dans la décision.
 */
export function describeSignals(evidence: Record<string, unknown> | null | undefined): {
  used: Array<{ key: string; label: string; score: number; weight: number }>;
  missing: Array<{ key: string; label: string; reason: string }>;
} {
  const signals = (evidence?.signals ?? {}) as Record<string, EvidenceSignal>;
  const used: Array<{ key: string; label: string; score: number; weight: number }> = [];
  const missing: Array<{ key: string; label: string; reason: string }> = [];
  for (const [key, s] of Object.entries(signals)) {
    if (!s || !(Number(s.weight) > 0)) continue;
    if (s.value === null || s.value === undefined) missing.push({ key, label: signalLabel(key), reason: missingReasonLabel(s.missingReason) });
    else used.push({ key, label: signalLabel(key), score: Math.round(Number(s.value)), weight: Number(s.weight) });
  }
  return { used, missing };
}

/**
 * Remplace, dans un texte du moteur, les codes techniques entre parenthèses par leur libellé
 * (ex. « Pickup (no_fresh_pickup) » → « Pickup (aucune photo de carnet assez récente…) »)
 * et le préfixe « MAINTENIR : » par « Maintien : ».
 */
export function humanizeEngineText(text: string | null | undefined): string {
  if (!text) return "";
  return text
    .replace(/^MAINTENIR\s*:/, "Maintien :")
    .replace(/\(([a-z0-9_]+)\)/g, (match, code: string) => (MISSING_REASON_LABELS[code] ? `(${MISSING_REASON_LABELS[code]})` : match));
}
