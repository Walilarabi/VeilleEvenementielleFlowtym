/**
 * Registre des connecteurs du Hub : ce que chaque connecteur sait faire, par
 * quel transport, et surtout jusqu'où il a été prouvé.
 *
 * Niveaux de maturité (un connecteur ne monte d'un niveau que sur preuve datée) :
 * - planned        : aucun code ; documentation publique absente ou accord à obtenir.
 * - prepared       : contrat et capacités décrits, aucun code d'échange.
 * - simulated      : code écrit et testé sur données simulées uniquement.
 * - sandbox_tested : exécuté contre l'environnement de test officiel de l'éditeur.
 * - validated_live : exécuté avec succès sur un hôtel réel, résultat vérifié par un humain.
 *
 * Rien ici n'est déclaré au-delà de « simulated » au 11/12/2026 : aucun connecteur
 * n'a été exécuté contre un environnement réel ou une sandbox éditeur.
 */
import type { CanonicalDataset } from "./canonical.ts";

export const MATURITY_LEVELS = ["planned", "prepared", "simulated", "sandbox_tested", "validated_live"] as const;
export type ConnectorMaturity = typeof MATURITY_LEVELS[number];

export const MATURITY_LABELS_FR: Record<ConnectorMaturity, string> = {
  planned: "Prévu (aucun code)",
  prepared: "Préparé (contrat décrit, pas d'échange)",
  simulated: "Testé sur simulation uniquement",
  sandbox_tested: "Testé en sandbox éditeur",
  validated_live: "Validé en réel",
};

export type ConnectorTransport = "file_upload" | "manual_entry" | "push_api" | "pull_api";
export type WriteCapability = "absent" | "documented_not_implemented";

export interface ConnectorDescriptor {
  id: string;
  label: string;
  /** Identifiant de source écrit dans source_system (null : la source est choisie à chaque envoi). */
  sourceSystem: string | null;
  transport: ConnectorTransport;
  maturity: ConnectorMaturity;
  /** Jeux de données canoniques que le connecteur peut produire. */
  reads: CanonicalDataset[];
  /** Écriture vers le système externe : jamais active dans le périmètre actuel. */
  rateWrite: WriteCapability;
  realtime: "none" | "webhook_documented" | "polling";
  auth: string;
  /** Ce qui empêche de monter au niveau suivant. */
  blockers: string[];
  /** Preuve du niveau actuel (tests, rapport). */
  evidence: string[];
  docs: string[];
}

const ALL: CanonicalDataset[] = ["reservations", "daily_performance", "competitor_rates", "market_demand", "budget_targets"];

export const CONNECTORS: ConnectorDescriptor[] = [
  {
    id: "file_import", label: "Import de fichiers (Excel, CSV, JSON)", sourceSystem: null, transport: "file_upload",
    maturity: "simulated", reads: ALL, rateWrite: "absent", realtime: "none", auth: "Session utilisateur (admin, revenue manager)",
    blockers: ["Aucun export réel Topsys réservations, D-EDGE ou budget reçu pour valider les formats"],
    evidence: ["docs/TEST_REPORT.md §5 (fichiers synthétiques, parcours navigateur local)"], docs: ["docs/MANUAL_DATA_INGESTION.md"],
  },
  {
    id: "manual_entry", label: "Saisie manuelle en tableau", sourceSystem: "manual", transport: "manual_entry",
    maturity: "simulated", reads: ["daily_performance", "competitor_rates", "market_demand", "budget_targets"], rateWrite: "absent",
    realtime: "none", auth: "Session utilisateur (admin, revenue manager)",
    blockers: ["Jamais utilisée sur la base réelle : migration 20261211170000 non appliquée"],
    evidence: ["docs/TEST_REPORT.md §5"], docs: ["docs/MANUAL_DATA_INGESTION.md"],
  },
  {
    id: "lighthouse_export_file", label: "Export Lighthouse (import dédié)", sourceSystem: "lighthouse", transport: "file_upload",
    maturity: "simulated", reads: ["competitor_rates", "market_demand"], rateWrite: "absent", realtime: "none", auth: "Session utilisateur",
    blockers: ["Pas de preuve d'import d'un export réel dans le dépôt"], evidence: ["src/domain/lighthouseImport.test.ts"],
    docs: ["docs/LIGHTHOUSE_INTEGRATION.md"],
  },
  {
    id: "topsys_planning_file", label: "Planning Topsys (import dédié)", sourceSystem: "topsys", transport: "file_upload",
    maturity: "simulated", reads: ["daily_performance"], rateWrite: "absent", realtime: "none", auth: "Session utilisateur",
    blockers: ["Pas de preuve d'import d'un export réel dans le dépôt"], evidence: ["src/domain/pmsPlanningImport.test.ts"],
    docs: ["docs/RATE_PLANNING_REBUILD.md"],
  },
  {
    id: "integration_api_v1", label: "API d'intégration v1 (n8n, scripts, partenaires)", sourceSystem: null, transport: "push_api",
    maturity: "simulated", reads: ALL, rateWrite: "absent", realtime: "none",
    auth: "Jeton Supabase d'un compte d'intégration dédié (rôle revenue manager de l'hôtel)",
    blockers: ["Edge Function non déployée ; route exercée en tests de contrat avec un stockage simulé, pas contre PostgREST"],
    evidence: ["src/domain/connectivityApi.contract.test.ts"], docs: ["docs/API_REFERENCE.md", "docs/N8N_WORKFLOWS.md"],
  },
  {
    id: "apaleo_pms_read", label: "Apaleo PMS (lecture des réservations)", sourceSystem: "apaleo", transport: "pull_api",
    maturity: "simulated", reads: ["reservations"], rateWrite: "documented_not_implemented", realtime: "webhook_documented",
    auth: "OAuth 2 client credentials (intégration privée) ; secret référencé, jamais stocké en base",
    blockers: [
      "Aucun compte développeur Apaleo ouvert ; hôte API non joignable depuis l'environnement de développement",
      "Modèle de réservation lu sur une source secondaire (client Go communautaire), à confirmer sur la sandbox",
      "Savoir si le Topsys du pilote est l'offre « My apaleo »",
      "Aucune route ne déclenche ce connecteur : il ne sera branché qu'après test en sandbox",
    ],
    evidence: ["src/domain/apaleoAdapter.test.ts (réponses simulées)"],
    docs: ["https://apaleo.dev/guides/oauth-connection/client-credentials-grant.md", "docs/CONNECTIVITY_ARCHITECTURE.md"],
  },
  {
    id: "mews_pms_read", label: "Mews PMS (lecture)", sourceSystem: "mews", transport: "pull_api", maturity: "prepared",
    reads: ["reservations"], rateWrite: "documented_not_implemented", realtime: "webhook_documented", auth: "ClientToken + AccessToken",
    blockers: ["Aucun code ; certification Marketplace requise pour un hôtel réel"], evidence: [],
    docs: ["https://docs.mews.com/connector-api/use-cases/revenue-management"],
  },
  {
    id: "cloudbeds_pms_read", label: "Cloudbeds PMS (lecture)", sourceSystem: "other_pms", transport: "pull_api", maturity: "prepared",
    reads: ["reservations"], rateWrite: "documented_not_implemented", realtime: "webhook_documented", auth: "Clé API ou OAuth 2",
    blockers: ["Aucun code ; compte partenaire activé par Cloudbeds requis"], evidence: [],
    docs: ["https://developers.cloudbeds.com/docs/revenue-management-system-rms"],
  },
  {
    id: "opera_cloud_read", label: "Oracle OPERA Cloud via OHIP (lecture)", sourceSystem: "other_pms", transport: "pull_api", maturity: "prepared",
    reads: ["reservations"], rateWrite: "documented_not_implemented", realtime: "webhook_documented", auth: "Clé d'application + x-hotelid",
    blockers: ["Aucun code ; sandbox OHIP facturée (aucune dépense engagée)"], evidence: [],
    docs: ["https://docs.oracle.com/en/industries/hospitality/integration-platform/ohipu/c_faqs.htm"],
  },
  {
    id: "dedge_api", label: "D-EDGE (API)", sourceSystem: "dedge", transport: "pull_api", maturity: "planned",
    reads: ["reservations"], rateWrite: "absent", realtime: "none", auth: "Inconnue (documentation privée)",
    blockers: ["Documentation privée ; partenariat, sandbox et certification obligatoires", "En attendant : export réservations par fichier"],
    evidence: [], docs: ["docs/DEDGE_INTEGRATION.md"],
  },
  {
    id: "lighthouse_api", label: "Lighthouse (API)", sourceSystem: "lighthouse", transport: "pull_api", maturity: "planned",
    reads: ["competitor_rates", "market_demand"], rateWrite: "absent", realtime: "none", auth: "Clé API",
    blockers: ["Accord écrit de Lighthouse requis pour un affichage commercial dans FLOWTYM", "Quota 20 requêtes/endpoint/jour"],
    evidence: [], docs: ["docs/LIGHTHOUSE_INTEGRATION.md"],
  },
  {
    id: "medialog_pms", label: "Medialog PMS", sourceSystem: "medialog", transport: "pull_api", maturity: "planned",
    reads: [], rateWrite: "absent", realtime: "none", auth: "Inconnue", blockers: ["Aucune documentation publique ; partenariat à négocier"],
    evidence: [], docs: ["docs/PMS_INTEGRATION_MATRIX.md"],
  },
  {
    id: "thais_pms", label: "THAÏS PMS", sourceSystem: "other_pms", transport: "pull_api", maturity: "planned",
    reads: [], rateWrite: "absent", realtime: "none", auth: "Inconnue", blockers: ["Aucune documentation publique ; partenariat ou agrégateur"],
    evidence: [], docs: ["docs/PMS_INTEGRATION_MATRIX.md"],
  },
  {
    id: "septeo_pms", label: "Septeo Hospitality PMS", sourceSystem: "other_pms", transport: "pull_api", maturity: "planned",
    reads: [], rateWrite: "absent", realtime: "none", auth: "Inconnue", blockers: ["Aucune documentation publique"],
    evidence: [], docs: ["docs/PMS_INTEGRATION_MATRIX.md"],
  },
  {
    id: "flowtym_pms", label: "FLOWTYM PMS", sourceSystem: "other_pms", transport: "pull_api", maturity: "planned",
    reads: [], rateWrite: "absent", realtime: "none", auth: "À définir",
    blockers: ["Le PMS n'expose pas d'API et n'a pas encore de données réelles"], evidence: [], docs: ["docs/PMS_INTEGRATION_MATRIX.md"],
  },
];

export function findConnector(id: string): ConnectorDescriptor | undefined {
  return CONNECTORS.find((c) => c.id === id);
}

/** Vrai si le connecteur a été prouvé au moins au niveau demandé. */
export function atLeast(connector: ConnectorDescriptor, level: ConnectorMaturity): boolean {
  return MATURITY_LEVELS.indexOf(connector.maturity) >= MATURITY_LEVELS.indexOf(level);
}
