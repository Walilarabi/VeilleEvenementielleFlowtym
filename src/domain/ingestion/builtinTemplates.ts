/**
 * Modèles d'import fournis avec FLOWTYM, établis sur des exports réels (structure seulement :
 * aucun contenu de ces fichiers n'est versionné). Ils s'appliquent automatiquement quand les
 * en-têtes d'un fichier correspondent (indice de Jaccard ≥ 0,8, toutes les colonnes mappées
 * présentes) ; un modèle enregistré par l'hôtel reste prioritaire à égalité.
 *
 * L'export Lighthouse (« Tarif flex le plus bas ») n'a pas de modèle générique : il est
 * reconnu par detectSpecializedFormat() et lu par l'import Lighthouse dédié, qui conserve sa
 * structure (compset, médiane, onglets d'évolution). Voir docs/REAL_EXPORTS_VALIDATION.md.
 */
import { headerSignature, type ImportTemplate } from "./columnMapping";
import { FLOWTYM_MODEL_TEMPLATES } from "./flowtymModel";

/**
 * En-têtes de l'export « BookingExport » de D-EDGE (Réservations → Export Excel), relevés le
 * 11/12/2026 sur un export réel de 57 colonnes. Les colonnes personnelles (Titre, Prénom, Nom,
 * E-Mail, Téléphone, Code postal client, Pays, Commentaire client…) ne sont jamais mappées :
 * elles ne quittent pas le navigateur.
 */
export const DEDGE_BOOKING_EXPORT_HEADERS = [
  "Etat", "Référence", "Date d'achat", "Dernière modification", "Date d'annulation", "Hôtel", "Hôtel (ID)", "Titre", "Prénom", "Nom",
  "E-Mail", "Date d'arrivée", "Date de départ", "Nuits", "Chambres", "Adultes", "Enfants", "Bébés", "Type de chambre", "Tarif",
  "Détail du panier", "Tarifs multiples", "Demande de réservation", "Code promo", "Visibilité du code promo", "Montant total",
  "Montant du panier", "Garantie", "Monnaie", "Mode de paiement", "Plateforme", "Assurance annulation", "Etat du paiement", "Produit",
  "Type d’origine", "Origine", "Partenaire de distribution", "Partenaire de distribution (ID)", "Référence partenaire",
  "Evaluation client", "Langue", "Pays", "Code postal client", "Téléphone", "Moteur de réservation", "Referrer", "Origin",
  "Commentaire client (BE seulement)", "Compte société", "Utilisateur compte société", "Société", "Opt-in hôtel accepté",
  "Opt-in partenaires accepté", "Motif de l'annulation", "Facturation de l'annulation", "Montant restant",
];

export const DEDGE_BOOKING_EXPORT_TEMPLATE: ImportTemplate = {
  id: "builtin:dedge_booking_export_v1",
  name: "D-EDGE — export Réservations (BookingExport)",
  dataset: "reservations",
  sourceSystem: "dedge",
  headerSignature: headerSignature(DEDGE_BOOKING_EXPORT_HEADERS),
  columnMapping: {
    external_reservation_id: "Référence",
    channel_reference: "Référence partenaire",
    status: "Etat",
    booked_at: "Date d'achat",
    source_updated_at: "Dernière modification",
    cancelled_at: "Date d'annulation",
    arrival_date: "Date d'arrivée",
    departure_date: "Date de départ",
    nights: "Nuits",
    rooms_count: "Chambres",
    guests_count: "Adultes",
    room_type: "Type de chambre",
    rate_plan: "Tarif",
    channel: "Partenaire de distribution",
    room_revenue: "Montant total",
    currency: "Monnaie",
  },
  parseOptions: {
    dateOrder: "auto",
    decimalSeparator: "auto",
    // « Montant total » mélange des prix de vente OTA (commission non déduite) et des tarifs
    // nets grossistes (plans « …-NET »), TVA et taxe de séjour non précisées : base inconnue.
    // Le moteur n'additionne donc pas ce CA (il n'utilise que du CA hors taxes déclaré).
    revenueBasis: "unknown",
  },
};

/** D-EDGE + les feuilles du modèle Excel FLOWTYM (public/modeles/FLOWTYM_modele_import_RMS.xlsx). */
export const BUILTIN_IMPORT_TEMPLATES: ImportTemplate[] = [DEDGE_BOOKING_EXPORT_TEMPLATE, ...FLOWTYM_MODEL_TEMPLATES];

export function isBuiltinTemplate(template: Pick<ImportTemplate, "id">): boolean {
  return typeof template.id === "string" && template.id.startsWith("builtin:");
}
