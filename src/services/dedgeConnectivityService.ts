/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { DEdgeConfig } from '../types';

const DEDGE_STORAGE_KEY_PREFIX = 'flowtym_dedge_config_';

/**
 * Documentation officielle D-EDGE CRS & Connectivity
 * Portail : https://login.d-edge.com
 * Documentation Développeur : https://docs.d-edge.com
 * Les 4 Piliers Techniques :
 *   1. Connectivity APIs : Distribution OTA (300+ canaux), synchronisation bidirectionnelle PMS/RMS (ARI - Availability, Rates, Inventory, Min Stay, Stop-Sell).
 *   2. Pricing & Availability APIs : Best Price API et Daily Rates API (récupération des plages de prix et restrictions en temps réel).
 *   3. Booking APIs : Récupération des flux de réservations, confirmations asynchrones et analyse de vélocité (Pickup).
 *   4. Guest Management APIs : Profils clients et conformité RGPD.
 */
export const DEDGE_ARCHITECTURE_SPEC = {
  name: 'D-EDGE CRS & Channel Manager',
  loginUrl: 'https://login.d-edge.com/?culture=fr',
  docsUrl: 'https://docs.d-edge.com',
  integrationStatus: 'not_connected',
  note: 'Les endpoints, méthodes d’authentification, payloads, webhooks et droits d’accès doivent être confirmés dans le contrat/API officielle du compte hôtelier. Aucun endpoint n’est présumé ici.',
  supportedModes: ['partner_connector', 'night_audit_export', 'direct_api_after_contract_validation'],
  pillars: [
    { pillar: 'Disponibilités', purpose: 'Lire les chambres commercialisables et restrictions.', dataAvailable: 'À confirmer dans le contrat du compte.', apiSupport: 'Non validé — aucun appel effectué.' },
    { pillar: 'Tarifs et plans tarifaires', purpose: 'Lire les tarifs publiés et leurs règles.', dataAvailable: 'À confirmer dans le contrat du compte.', apiSupport: 'Non validé — aucun endpoint présumé.' },
    { pillar: 'Réservations et pickup', purpose: 'Importer les réservations, modifications et annulations.', dataAvailable: 'À confirmer dans le contrat du compte.', apiSupport: 'Non validé — droits à vérifier.' },
    { pillar: 'Publication tarifaire', purpose: 'Écrire un tarif après validation humaine.', dataAvailable: 'À confirmer avec D-EDGE et l’hôtel.', apiSupport: 'Désactivé tant que la certification n’est pas obtenue.' },
  ],
  dataClassification: {
    directApi: ['Aucune donnée déclarée disponible en direct avant validation contractuelle.'],
    partnerConnector: ['Disponibilités, tarifs et réservations : couverture à confirmer avec le connecteur certifié.'],
    manualExportNeeded: ['Exports Night Audit / historiques : méthode d’import à valider avec l’hôtel.'],
  },
};

export const DEFAULT_DEDGE_CONFIG: DEdgeConfig = {
  hotelCode: '',
  engineId: '',
  apiToken: '',
  webhookUrl: '',
  authType: 'bearer_token',
  status: 'disconnected',
  syncMode: 'night_audit_export',
  lastHeartbeatStatus: 'error',
};

export function getDEdgeConfig(hotelId: string): DEdgeConfig {
  try {
    const raw = localStorage.getItem(`${DEDGE_STORAGE_KEY_PREFIX}${hotelId}`);
    if (raw) {
      const stored = JSON.parse(raw) as Partial<DEdgeConfig>;
      const safeConfig = {
        ...DEFAULT_DEDGE_CONFIG,
        ...stored,
        apiToken: '',
        webhookUrl: '',
        status: 'disconnected' as const,
        lastSyncAt: undefined,
        lastHeartbeatStatus: 'error' as const,
      };
      localStorage.setItem(`${DEDGE_STORAGE_KEY_PREFIX}${hotelId}`, JSON.stringify(safeConfig));
      return safeConfig;
    }
  } catch (e) {
    console.error('Failed to parse D-EDGE config from storage', e);
  }
  return { ...DEFAULT_DEDGE_CONFIG };
}

export function saveDEdgeConfig(hotelId: string, config: DEdgeConfig): void {
  try {
    // Provider secrets must be stored in Supabase Edge Function secrets, never browser localStorage.
    const safeConfig = {
      ...config,
      apiToken: '',
      webhookUrl: '',
      status: 'disconnected' as const,
      lastSyncAt: undefined,
      lastHeartbeatStatus: 'error' as const,
    };
    localStorage.setItem(`${DEDGE_STORAGE_KEY_PREFIX}${hotelId}`, JSON.stringify(safeConfig));
  } catch (e) {
    console.error('Failed to save D-EDGE config to storage', e);
  }
}

/**
 * Test réel de synchronisation avec le CRS D-EDGE
 */
export async function testDEdgeConnection(
  hotelCode: string,
  _apiToken: string
): Promise<{ success: boolean; latencyMs: number; message: string; details?: any }> {
  return {
    success: false,
    latencyMs: 0,
    message: hotelCode
      ? 'Aucun appel réseau D-EDGE n’a été effectué. Le contrat technique, les endpoints et les droits du compte doivent être validés avant d’annoncer une connexion.'
      : 'Connecteur D-EDGE non configuré. Aucun appel réseau n’a été effectué.',
    details: { status: 'not_connected', sourceStatus: 'unavailable' },
  };
}

