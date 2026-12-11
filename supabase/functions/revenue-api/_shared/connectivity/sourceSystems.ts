/**
 * Systèmes sources connus du Hub et leur famille. La famille décide de la
 * politique de priorité (sourcePriority.ts) : un PMS voit tout le carnet, un
 * channel manager n'en voit qu'une partie, un rate shopper n'observe que le marché.
 *
 * Liste unique : le frontend (src/domain/ingestion/datasets.ts) la ré-exporte.
 */
export type SourceFamily = "pms" | "channel_manager" | "rate_shopper" | "other";

export interface SourceSystem {
  id: string;
  label: string;
  family: SourceFamily;
}

export const SOURCE_SYSTEMS: SourceSystem[] = [
  { id: "topsys", label: "Topsys (PMS)", family: "pms" },
  { id: "mews", label: "Mews (PMS)", family: "pms" },
  { id: "apaleo", label: "Apaleo (PMS)", family: "pms" },
  { id: "medialog", label: "Medialog (PMS)", family: "pms" },
  { id: "other_pms", label: "Autre PMS", family: "pms" },
  { id: "dedge", label: "D-EDGE (channel manager / CRS)", family: "channel_manager" },
  { id: "other_channel_manager", label: "Autre channel manager", family: "channel_manager" },
  { id: "lighthouse", label: "Lighthouse (export)", family: "rate_shopper" },
  { id: "other_rate_shopper", label: "Autre outil de veille tarifaire", family: "rate_shopper" },
  { id: "spreadsheet", label: "Tableur interne de l'hôtel", family: "other" },
  { id: "manual", label: "Saisie manuelle", family: "other" },
];

/** Identifiant de source admis par la base (`source_system`). */
export const SOURCE_SYSTEM_ID_RE = /^[a-z0-9_]{2,40}$/;

export function sourceFamily(sourceSystem: string | null | undefined): SourceFamily {
  return SOURCE_SYSTEMS.find((s) => s.id === sourceSystem)?.family ?? "other";
}
