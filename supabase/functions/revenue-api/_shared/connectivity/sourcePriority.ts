/**
 * Politique de priorité des sources du Hub.
 *
 * Principe : on ne fusionne jamais deux sources en additionnant leurs valeurs.
 * Pour chaque donnée, une règle explicite désigne la source qui fait foi ; les
 * autres servent au contrôle (réconciliation.ts). Chaque règle ci-dessous est
 * appliquée par du code existant, cité, et testée.
 */
import type { CanonicalDataset } from "./canonical.ts";
import { sourceFamily, type SourceFamily } from "./sourceSystems.ts";

export interface DatasetSourcePolicy {
  dataset: CanonicalDataset;
  rule: string;
  /** Où la règle est appliquée. */
  appliedBy: string;
}

export const SOURCE_POLICIES: DatasetSourcePolicy[] = [
  {
    dataset: "reservations",
    rule: "Une seule source complète fait foi pour le carnet : la source configurée (pricing_v1.reservation_reference_source_system), sinon l'unique PMS présent, sinon aucune. Un channel manager ou CRS (D-EDGE) n'est jamais additionné : ses réservations sont rapprochées par référence canal, les introuvables sont signalées.",
    appliedBy: "importedData.chooseReferenceSource / buildReservationSourceReport",
  },
  {
    dataset: "daily_performance",
    rule: "Par nuitée : le carnet reconstitué des réservations de la source de référence remplace les photos de carnet importées par ailleurs. Entre photos importées de sources différentes : resolveBySourcePriority (PMS > channel manager > autre parmi les observations fraîches, sinon la plus récente).",
    appliedBy: "importedData.selectReservationSnapshotOrigin ; sourcePriority.resolveBySourcePriority",
  },
  {
    dataset: "competitor_rates",
    rule: "Par concurrent et nuitée, le dernier relevé frais toutes sources confondues (Lighthouse ou import) ; un concurrent n'est jamais compté deux fois. Écarts entre sources signalés par la réconciliation.",
    appliedBy: "importedData.selectComparableCompetitorRates + moteur (dernier relevé par concurrent)",
  },
  {
    dataset: "market_demand",
    rule: "Seul un indice numérique 0-100 est utilisé ; un niveau qualitatif n'est jamais converti. Lighthouse et imports fusionnés par date, la plus récente observation l'emporte.",
    appliedBy: "importedData.selectMarketDemandObservations",
  },
  {
    dataset: "budget_targets",
    rule: "Dernière version de chaque objectif (jour ou mois), quelle que soit la source ; un budget mensuel n'est jamais réparti par jour.",
    appliedBy: "importedData.currentBudgetTargets / compareWithBudget",
  },
];

export const FAMILY_PRIORITY: SourceFamily[] = ["pms", "channel_manager", "rate_shopper", "other"];

export interface PrioritizedObservation {
  key: string;
  sourceSystem: string;
  observedAt: string;
}

/**
 * Pour chaque clé, retient une observation :
 * 1. parmi les observations « fraîches » (au plus maxAgeHours avant la plus récente de la clé),
 * 2. celle de la famille la plus prioritaire (PMS > channel manager > rate shopper > autre),
 * 3. à famille égale, la plus récente.
 * Une vieille photo PMS ne masque donc pas une saisie du jour ; une saisie ne
 * remplace pas un export PMS du même jour.
 */
export function resolveBySourcePriority<T extends PrioritizedObservation>(rows: T[], maxAgeHours = 24): Map<string, T> {
  const byKey = new Map<string, T[]>();
  for (const r of rows) {
    if (!Number.isFinite(Date.parse(r.observedAt))) continue;
    const list = byKey.get(r.key) ?? [];
    list.push(r);
    byKey.set(r.key, list);
  }
  const out = new Map<string, T>();
  for (const [key, list] of byKey) {
    const newest = Math.max(...list.map((r) => Date.parse(r.observedAt)));
    const fresh = list.filter((r) => newest - Date.parse(r.observedAt) <= maxAgeHours * 3_600_000);
    fresh.sort((a, b) => {
      const fa = FAMILY_PRIORITY.indexOf(sourceFamily(a.sourceSystem)), fb = FAMILY_PRIORITY.indexOf(sourceFamily(b.sourceSystem));
      if (fa !== fb) return fa - fb;
      return Date.parse(b.observedAt) - Date.parse(a.observedAt);
    });
    out.set(key, fresh[0]);
  }
  return out;
}
