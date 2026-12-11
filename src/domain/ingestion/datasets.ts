/**
 * Jeux de données canoniques alimentables par fichier, n8n ou saisie manuelle.
 * Chaque champ décrit son type, son caractère obligatoire et les intitulés de colonnes
 * rencontrés dans les exports (FR/EN). Les intitulés servent à la détection automatique ;
 * l'utilisateur garde toujours la main sur le mapping final.
 */

export type DatasetId = "reservations" | "daily_performance" | "competitor_rates" | "market_demand" | "budget_targets";

export type FieldType = "text" | "date" | "datetime" | "month_or_date" | "integer" | "number" | "money" | "percent" | "boolean" | "enum";

export interface FieldDefinition {
  key: string;
  label: string;
  type: FieldType;
  required?: boolean;
  /** Intitulés de colonnes connus (comparés après normalisation : minuscules, sans accents). */
  synonyms: string[];
  enumValues?: Record<string, string[]>;
  help?: string;
}

export interface DatasetDefinition {
  id: DatasetId;
  label: string;
  description: string;
  fields: FieldDefinition[];
  /** Au moins un de ces champs doit être renseigné sur chaque ligne (en plus des champs obligatoires). */
  requireOneOf?: string[];
}

export const RESERVATION_STATUS_SYNONYMS: Record<string, string[]> = {
  confirmed: ["confirmée", "confirmé", "confirmed", "ok", "réservée", "booked", "new", "nouvelle", "modifiée", "modified", "garantie", "guaranteed", "in house", "en séjour", "arrivé", "checked in", "active", "valide", "book"],
  tentative: ["option", "optionnelle", "tentative", "provisoire", "pending", "en attente", "non garantie", "request", "demande"],
  cancelled: ["annulée", "annulé", "cancelled", "canceled", "cancel", "annulation", "cancellation", "supprimée", "deleted"],
  no_show: ["no show", "no-show", "noshow", "non présenté", "non presente"],
  checked_out: ["parti", "partie", "départ effectué", "checked out", "check-out effectué", "terminée", "clôturée", "soldée"],
};

export const AVAILABILITY_SYNONYMS: Record<string, string[]> = {
  available: ["disponible", "available", "dispo", "ouvert", "open", "bookable"],
  sold_out: ["complet", "sold out", "soldout", "épuisé", "epuise", "full", "no availability", "indisponible", "plus de disponibilité"],
  closed: ["fermé", "ferme", "closed", "stop sell", "stop sales", "fermeture"],
  unknown: ["inconnu", "unknown", "n/a", "na", "nd", "?"],
  not_comparable: ["non comparable", "not comparable", "los restriction", "restriction"],
};

export const DEMAND_LEVEL_SYNONYMS: Record<string, string[]> = {
  tres_faible: ["très faible", "tres faible", "very low"],
  faible: ["faible", "low", "basse"],
  normale: ["normale", "normal", "moyenne", "medium", "average", "modérée"],
  elevee: ["élevée", "elevee", "high", "forte", "haute"],
  tres_elevee: ["très élevée", "tres elevee", "very high", "très forte", "exceptionnelle", "peak"],
};

export const DATASETS: Record<DatasetId, DatasetDefinition> = {
  reservations: {
    id: "reservations",
    label: "Réservations",
    description: "Une ligne par réservation (ou par chambre d'une réservation) : export PMS, D-EDGE ou channel manager.",
    fields: [
      { key: "external_reservation_id", label: "N° de réservation", type: "text", required: true, synonyms: ["n° réservation", "no reservation", "numéro de réservation", "numero reservation", "réservation", "reservation", "reservation id", "reservation number", "booking id", "booking number", "booking reference", "id réservation", "n° résa", "num resa", "résa", "confirmation", "confirmation number", "référence réservation", "ref reservation", "pnr", "dossier", "n° dossier"] },
      { key: "line_ref", label: "Ligne / chambre de la réservation", type: "text", synonyms: ["ligne", "line", "room line", "n° ligne", "chambre n°", "room index", "sous réservation", "sub reservation"], help: "À mapper quand une réservation multi-chambres occupe plusieurs lignes." },
      { key: "channel_reference", label: "Référence canal (OTA)", type: "text", synonyms: ["référence canal", "reference canal", "ota reference", "channel reference", "ref ota", "référence ota", "référence externe", "external reference", "référence partenaire", "booking com id", "ref canal"], help: "Sert au rapprochement d'une même réservation vue par le PMS et par D-EDGE." },
      { key: "status", label: "Statut", type: "enum", required: true, enumValues: RESERVATION_STATUS_SYNONYMS, synonyms: ["statut", "status", "état", "etat", "state", "booking status", "statut réservation"] },
      { key: "booked_at", label: "Date de création", type: "datetime", synonyms: ["date de réservation", "date réservation", "date de création", "date création", "creation date", "created", "created at", "booking date", "booked on", "date de résa", "réservé le", "date saisie"] },
      { key: "source_updated_at", label: "Date de modification", type: "datetime", synonyms: ["date de modification", "date modification", "modified", "modified at", "last modified", "modification date", "mise à jour", "updated", "updated at", "last update"] },
      { key: "cancelled_at", label: "Date d'annulation", type: "datetime", synonyms: ["date d'annulation", "date annulation", "cancellation date", "cancelled on", "cancelled at", "annulé le", "canceled at"] },
      { key: "arrival_date", label: "Arrivée", type: "date", required: true, synonyms: ["arrivée", "arrivee", "date d'arrivée", "date arrivée", "arrival", "arrival date", "check in", "checkin", "check-in", "début séjour", "du", "from"] },
      { key: "departure_date", label: "Départ", type: "date", synonyms: ["départ", "depart", "date de départ", "date départ", "departure", "departure date", "check out", "checkout", "check-out", "fin séjour", "au", "to"] },
      { key: "nights", label: "Nuits", type: "integer", synonyms: ["nuits", "nuitées", "nuitees", "nb nuits", "nombre de nuits", "nights", "los", "length of stay", "durée", "duree"], help: "Utilisé pour calculer le départ s'il est absent, et pour contrôler sa cohérence sinon." },
      { key: "rooms_count", label: "Chambres", type: "integer", synonyms: ["chambres", "nb chambres", "nombre de chambres", "rooms", "number of rooms", "qté", "qty", "quantité", "quantity", "unités"] },
      { key: "guests_count", label: "Personnes", type: "integer", synonyms: ["personnes", "pax", "adultes", "adults", "guests", "occupants", "nb personnes", "nombre de personnes"] },
      { key: "room_type", label: "Type de chambre", type: "text", synonyms: ["type de chambre", "type chambre", "catégorie", "categorie", "catégorie de chambre", "room type", "roomtype", "typologie", "room category", "chambre type", "hébergement"] },
      { key: "rate_plan", label: "Plan tarifaire", type: "text", synonyms: ["plan tarifaire", "tarif", "rate plan", "rateplan", "rate code", "code tarif", "offre", "rate", "tarification", "plan"] },
      { key: "channel", label: "Canal", type: "text", synonyms: ["canal", "channel", "source", "origine", "provenance", "ota", "canal de vente", "sales channel", "booking source", "apporteur"] },
      { key: "segment", label: "Segment", type: "text", synonyms: ["segment", "market segment", "segment de marché", "segmentation", "marché", "market code"] },
      { key: "room_revenue", label: "Montant hébergement", type: "money", synonyms: ["montant hébergement", "ca hébergement", "chiffre d'affaires hébergement", "room revenue", "accommodation revenue", "montant", "total", "prix total", "total price", "amount", "revenue", "ca", "montant total", "total amount", "prix", "price", "total séjour"] },
      { key: "currency", label: "Devise", type: "text", synonyms: ["devise", "currency", "monnaie", "cur"] },
    ],
  },
  daily_performance: {
    id: "daily_performance",
    label: "Performance journalière",
    description: "Une ligne par date de séjour, au niveau de l'hôtel : inventaire, chambres vendues, chiffre d'affaires (rapport PMS ou saisie).",
    requireOneOf: ["total_rooms", "out_of_order_rooms", "rooms_available", "rooms_sold", "room_revenue", "occupancy_pct", "current_bar"],
    fields: [
      { key: "stay_date", label: "Date de séjour", type: "date", required: true, synonyms: ["date", "date de séjour", "date séjour", "jour", "stay date", "night", "nuit", "business date", "date nuitée"] },
      { key: "total_rooms", label: "Chambres totales", type: "integer", synonyms: ["chambres totales", "total chambres", "capacité", "capacite", "inventaire", "total rooms", "capacity", "inventory", "chambres commercialisables", "nb chambres", "room count"] },
      { key: "out_of_order_rooms", label: "Hors service", type: "integer", synonyms: ["hors service", "hs", "ooo", "out of order", "chambres hors service", "bloquées", "fermées", "out of service"] },
      { key: "rooms_available", label: "Chambres restantes", type: "integer", synonyms: ["chambres disponibles", "disponibles", "restantes", "chambres restantes", "left for sale", "available", "rooms available", "dispo", "à vendre", "remaining"] },
      { key: "rooms_sold", label: "Chambres vendues", type: "integer", synonyms: ["chambres vendues", "vendues", "occupées", "chambres occupées", "rooms sold", "sold", "occupied", "otb", "on the books", "réservées", "room nights", "nuitées vendues"] },
      { key: "room_revenue", label: "CA hébergement", type: "money", synonyms: ["ca hébergement", "chiffre d'affaires hébergement", "ca chambres", "room revenue", "revenue", "ca", "revenu hébergement", "chiffre d'affaires", "ca ht", "rooms revenue"] },
      { key: "adr", label: "Prix moyen (ADR)", type: "money", synonyms: ["adr", "prix moyen", "pm", "prix moyen chambre", "average daily rate", "arr"], help: "Contrôle de cohérence avec CA / chambres vendues ; non recalculé à l'import." },
      { key: "occupancy_pct", label: "Taux d'occupation (%)", type: "percent", synonyms: ["taux d'occupation", "to", "occupation", "occ", "occ %", "occupancy", "occupancy %", "tx occupation", "% occupation"] },
      { key: "current_bar", label: "Tarif public affiché", type: "money", synonyms: ["bar", "tarif public", "prix public", "tarif affiché", "best available rate", "tarif du jour", "public rate"] },
    ],
  },
  competitor_rates: {
    id: "competitor_rates",
    label: "Tarifs concurrents",
    description: "Tarifs observés des concurrents par date de séjour : export rate shopper, relevé manuel, n8n.",
    fields: [
      { key: "stay_date", label: "Date de séjour", type: "date", required: true, synonyms: ["date", "date de séjour", "stay date", "arrival", "arrivée", "check in", "jour", "night"] },
      { key: "competitor_name", label: "Concurrent", type: "text", required: true, synonyms: ["concurrent", "competitor", "hôtel", "hotel", "hotel name", "nom de l'hôtel", "établissement", "property", "compset hotel"] },
      { key: "rate_amount", label: "Tarif", type: "money", synonyms: ["tarif", "prix", "rate", "price", "montant", "amount", "lowest rate", "tarif le plus bas", "prix le plus bas"] },
      { key: "availability_status", label: "Disponibilité", type: "enum", enumValues: AVAILABILITY_SYNONYMS, synonyms: ["disponibilité", "disponibilite", "statut", "status", "availability", "état"] },
      { key: "room_type_label", label: "Type de chambre", type: "text", synonyms: ["type de chambre", "room type", "chambre", "room", "catégorie"] },
      { key: "rate_plan_label", label: "Conditions / plan", type: "text", synonyms: ["plan tarifaire", "conditions", "rate plan", "offre", "condition", "rate name"] },
      { key: "los_nights", label: "Durée de séjour (nuits)", type: "integer", synonyms: ["los", "durée", "nuits", "length of stay", "nights"] },
      { key: "guests_count", label: "Personnes", type: "integer", synonyms: ["personnes", "occupancy", "pax", "guests", "adultes"] },
      { key: "breakfast_included", label: "Petit-déjeuner inclus", type: "boolean", synonyms: ["petit déjeuner", "petit-déjeuner", "breakfast", "pdj", "bb", "breakfast included"] },
      { key: "refundable", label: "Remboursable", type: "boolean", synonyms: ["remboursable", "annulable", "refundable", "flexible", "free cancellation", "annulation gratuite"] },
      { key: "channel", label: "Canal", type: "text", synonyms: ["canal", "channel", "source", "pos", "site", "ota"] },
      { key: "currency", label: "Devise", type: "text", synonyms: ["devise", "currency"] },
    ],
  },
  market_demand: {
    id: "market_demand",
    label: "Demande du marché",
    description: "Indice de demande ou occupation du marché par date de séjour.",
    requireOneOf: ["demand_index", "demand_level", "market_occupancy_pct"],
    fields: [
      { key: "stay_date", label: "Date de séjour", type: "date", required: true, synonyms: ["date", "date de séjour", "stay date", "jour", "night"] },
      { key: "demand_index", label: "Indice de demande (0-100)", type: "number", synonyms: ["demande", "indice de demande", "demand", "market demand", "demand index", "demande du marché", "indice"] },
      { key: "demand_level", label: "Niveau de demande", type: "enum", enumValues: DEMAND_LEVEL_SYNONYMS, synonyms: ["niveau", "niveau de demande", "demand level", "pression"] },
      { key: "market_occupancy_pct", label: "Occupation du marché (%)", type: "percent", synonyms: ["occupation marché", "occupation du marché", "market occupancy", "to marché", "occupancy market"] },
      { key: "note", label: "Commentaire", type: "text", synonyms: ["commentaire", "note", "remarque", "comment"] },
    ],
  },
  budget_targets: {
    id: "budget_targets",
    label: "Objectifs budgétaires",
    description: "Objectifs par mois (ou par jour) : chambres vendues, occupation, ADR, chiffre d'affaires hébergement.",
    requireOneOf: ["rooms_sold_target", "occupancy_target_pct", "adr_target", "room_revenue_target"],
    fields: [
      { key: "period", label: "Mois ou date", type: "month_or_date", required: true, synonyms: ["mois", "month", "période", "periode", "date", "period", "jour"] },
      { key: "rooms_sold_target", label: "Chambres vendues (objectif)", type: "integer", synonyms: ["chambres vendues", "objectif chambres", "room nights", "nuitées", "rooms sold", "budget chambres"] },
      { key: "occupancy_target_pct", label: "Occupation (objectif %)", type: "percent", synonyms: ["taux d'occupation", "to", "occupation", "occupancy", "objectif to", "budget to"] },
      { key: "adr_target", label: "ADR (objectif)", type: "money", synonyms: ["adr", "prix moyen", "pm", "objectif prix moyen", "budget adr"] },
      { key: "room_revenue_target", label: "CA hébergement (objectif)", type: "money", synonyms: ["ca hébergement", "chiffre d'affaires", "ca", "room revenue", "revenue", "budget ca", "objectif ca"] },
    ],
  },
};

/** Intitulés évoquant des données personnelles : jamais stockés, signalés à l'utilisateur (RGPD). */
export const PERSONAL_DATA_HEADER_PATTERNS = [
  "nom", "prenom", "name", "first name", "last name", "client", "guest", "hote", "email", "e mail", "mail", "courriel",
  "telephone", "tel", "phone", "mobile", "adresse", "address", "passeport", "passport", "carte", "card", "iban", "naissance", "birth",
];

export const SOURCE_SYSTEMS: { id: string; label: string; family: "pms" | "channel_manager" | "rate_shopper" | "other" }[] = [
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

export function getField(dataset: DatasetId, key: string): FieldDefinition {
  const field = DATASETS[dataset].fields.find((f) => f.key === key);
  if (!field) throw new Error(`Champ ${key} inconnu pour ${dataset}`);
  return field;
}
