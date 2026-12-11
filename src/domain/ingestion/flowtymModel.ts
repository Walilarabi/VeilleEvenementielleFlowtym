/**
 * Modèle Excel FLOWTYM à remplir par l'hôtel (public/modeles/FLOWTYM_modele_import_RMS.xlsx).
 *
 * Une feuille par jeu de données que l'import générique sait réellement ingérer. Les en-têtes
 * ci-dessous sont la référence : le générateur (scripts/templates/generate_flowtym_import_model.py)
 * écrit exactement ceux-là, et src/domain/flowtymImportModel.test.ts vérifie que le fichier
 * versionné les contient et passe l'import sans mapping manuel.
 *
 * Chaque feuille a un modèle d'import fourni (reconnu automatiquement). Si l'hôtel supprime des
 * colonnes facultatives, la détection par intitulés (synonymes de datasets.ts) prend le relais.
 *
 * Non couvert par l'import générique, donc absent du modèle : inventaire et tarifs par typologie
 * et par plan tarifaire (seul l'import dédié du planning Topsys les lit), réalisé historique
 * (import historique séparé, table hotel_historical_daily).
 */
import { headerSignature, type ImportTemplate } from "./columnMapping";
import type { DatasetId } from "./datasets";
import { normalizeToken } from "./valueParsers";
import type { RawTable } from "./tabularReader";

export const FLOWTYM_MODEL_VERSION = "1";
export const FLOWTYM_MODEL_PUBLIC_PATH = "/modeles/FLOWTYM_modele_import_RMS.xlsx";
export const FLOWTYM_MODEL_INSTRUCTIONS_SHEET = "Lisez-moi";

export interface FlowtymModelSheet {
  sheetName: string;
  dataset: DatasetId;
  sourceSystem: string;
  /** Intitulé exact de la ligne 1 → champ du jeu de données (null = colonne d'aide, jamais importée). */
  columns: Array<{ header: string; field: string | null }>;
  revenueBasis?: "net_of_tax" | "gross" | "unknown";
}

export const FLOWTYM_MODEL_SHEETS: FlowtymModelSheet[] = [
  {
    sheetName: "Performance journalière",
    dataset: "daily_performance",
    sourceSystem: "topsys",
    columns: [
      { header: "Date de séjour", field: "stay_date" },
      { header: "Chambres totales", field: "total_rooms" },
      { header: "Hors service", field: "out_of_order_rooms" },
      { header: "Chambres vendues", field: "rooms_sold" },
      { header: "Chambres restantes", field: "rooms_available" },
      { header: "CA hébergement HT", field: "room_revenue" },
      { header: "Tarif public affiché", field: "current_bar" },
      // Formule Excel d'aide à la saisie (totales − hors service − vendues − restantes) : ignorée.
      { header: "Contrôle", field: null },
    ],
  },
  {
    sheetName: "Budget",
    dataset: "budget_targets",
    sourceSystem: "spreadsheet",
    columns: [
      { header: "Mois", field: "period" },
      { header: "Chambres vendues (objectif)", field: "rooms_sold_target" },
      { header: "Occupation (objectif %)", field: "occupancy_target_pct" },
      { header: "ADR HT (objectif)", field: "adr_target" },
      { header: "CA hébergement HT (objectif)", field: "room_revenue_target" },
    ],
  },
  {
    sheetName: "Réservations",
    dataset: "reservations",
    sourceSystem: "topsys",
    revenueBasis: "net_of_tax",
    columns: [
      { header: "N° de réservation", field: "external_reservation_id" },
      { header: "Ligne / chambre", field: "line_ref" },
      { header: "Référence canal (OTA)", field: "channel_reference" },
      { header: "Statut", field: "status" },
      { header: "Date de création", field: "booked_at" },
      { header: "Date d'annulation", field: "cancelled_at" },
      { header: "Arrivée", field: "arrival_date" },
      { header: "Départ", field: "departure_date" },
      { header: "Chambres", field: "rooms_count" },
      { header: "Personnes", field: "guests_count" },
      { header: "Type de chambre", field: "room_type" },
      { header: "Plan tarifaire", field: "rate_plan" },
      { header: "Canal", field: "channel" },
      { header: "Segment", field: "segment" },
      { header: "Montant hébergement HT", field: "room_revenue" },
    ],
  },
  {
    sheetName: "Tarifs concurrents",
    dataset: "competitor_rates",
    sourceSystem: "spreadsheet",
    columns: [
      { header: "Date de séjour", field: "stay_date" },
      { header: "Concurrent", field: "competitor_name" },
      { header: "Tarif", field: "rate_amount" },
      { header: "Disponibilité", field: "availability_status" },
      { header: "Durée de séjour (nuits)", field: "los_nights" },
      { header: "Personnes", field: "guests_count" },
      { header: "Petit-déjeuner inclus", field: "breakfast_included" },
      { header: "Remboursable", field: "refundable" },
      { header: "Canal", field: "channel" },
    ],
  },
  {
    sheetName: "Demande marché",
    dataset: "market_demand",
    sourceSystem: "spreadsheet",
    columns: [
      { header: "Date de séjour", field: "stay_date" },
      { header: "Indice de demande (0-100)", field: "demand_index" },
      { header: "Niveau de demande", field: "demand_level" },
      { header: "Occupation du marché (%)", field: "market_occupancy_pct" },
      { header: "Commentaire", field: "note" },
    ],
  },
];

export const FLOWTYM_MODEL_TEMPLATES: ImportTemplate[] = FLOWTYM_MODEL_SHEETS.map((s) => ({
  id: `builtin:flowtym_model_v${FLOWTYM_MODEL_VERSION}_${s.dataset}`,
  name: `Modèle FLOWTYM — ${s.sheetName}`,
  dataset: s.dataset,
  sourceSystem: s.sourceSystem,
  headerSignature: headerSignature(s.columns.map((c) => c.header)),
  columnMapping: Object.fromEntries(s.columns.filter((c) => c.field !== null).map((c) => [c.field as string, c.header])),
  parseOptions: {
    // Saisie française : 05/01/2027 = 5 janvier ; virgule décimale.
    dateOrder: "dmy",
    decimalSeparator: "auto",
    ...(s.revenueBasis ? { revenueBasis: s.revenueBasis } : {}),
  },
}));

/** Feuille d'instructions (« Lisez-moi », « Mode d'emploi »…) : jamais proposée à l'import. */
export function isInstructionSheet(name: string): boolean {
  const n = normalizeToken(name).replace(/\s+/g, "");
  return ["lisezmoi", "readme", "modedemploi", "instructions", "notice", "aide"].includes(n);
}

/**
 * Feuille à présenter en premier : la première qui correspond à un modèle d'import et contient
 * des lignes, sinon la première feuille. Évite d'ouvrir l'aperçu sur une feuille vide quand
 * l'hôtel n'a rempli que « Budget », par exemple.
 */
export function pickInitialSheetIndex(table: RawTable, matches: (headers: string[]) => boolean): number {
  const index = table.sheets.findIndex((s) => s.rows.length > 0 && matches(s.headers));
  return index >= 0 ? index : 0;
}
