/**
 * Ports du Connectivity Hub (architecture Ports & Adapters).
 *
 * - Port d'entrée unique : CanonicalSinkPort. Toute donnée externe y entre sous
 *   forme d'enregistrements canoniques (canonical.ts) ; l'implémentation réelle
 *   est la RPC `ingest_normalized_rows`, exécutée avec le jeton de l'utilisateur
 *   (RLS appliquée, aucune clé service).
 * - Ports de source : PullSourcePort (le Hub va chercher : API PMS en lecture) et
 *   PushSourcePort (la source dépose : fichier, saisie, API v1, n8n).
 *
 * Il n'existe AUCUN port sortant d'écriture (tarifs, restrictions, inventaire
 * vers un PMS ou un channel manager). C'est volontaire : l'envoi de tarifs est
 * hors périmètre tant que validation humaine, plafonds, journal, retour arrière,
 * certification du partenaire et accord de l'hôtel ne sont pas en place
 * (PMS_INTEGRATION_MATRIX.md §4, étape 4). Un test vérifie qu'aucun connecteur
 * du registre ne déclare une capacité d'écriture active.
 */
import type { CanonicalDataset, CanonicalRecord } from "./canonical.ts";

export interface CanonicalBatch {
  dataset: CanonicalDataset;
  /** Système qui a produit la donnée (topsys, apaleo, dedge…), pas le transport. */
  sourceSystem: string;
  /** Instant d'extraction dans la source (pas l'instant d'import). */
  observedAt: string;
  records: CanonicalRecord[];
}

export interface SinkWriteResult {
  received: number;
  inserted: number;
  alreadyPresent: number;
}

/** Port d'écriture entrant. */
export interface CanonicalSinkPort {
  write(jobId: string, batch: CanonicalBatch): Promise<SinkWriteResult>;
}

/** Curseur de reprise d'une synchronisation tirée (date de modification, jeton de page…). */
export interface SyncCursor {
  modifiedSince?: string | null;
}

export interface PullResult {
  batches: CanonicalBatch[];
  nextCursor: SyncCursor;
  /** Lignes de la source écartées par l'adaptateur, avec la raison (jamais silencieux). */
  skipped: { sourceId: string; reason: string }[];
}

/** Port de source tirée : un adaptateur qui lit une API externe, en lecture seule. */
export interface PullSourcePort {
  readonly connectorId: string;
  pull(cursor: SyncCursor, window: { from: string; to: string }): Promise<PullResult>;
}
