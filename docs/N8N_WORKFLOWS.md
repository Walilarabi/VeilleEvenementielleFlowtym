# Passerelle n8n

État : **préparé**. Les trois workflows sont des fichiers JSON importables, vérifiés par `src/domain/n8nWorkflows.test.ts` (structure, connexions, absence de secret, routes présentes dans la spec OpenAPI, exécution du code JavaScript des nœuds Code sur des entrées simulées). Ils n'ont **jamais été exécutés dans une vraie instance n8n** ni contre une vraie base FLOWTYM. Les numéros de version des nœuds (Webhook 2, HTTP Request 4.2, Set 3.4, Code 2…) suivent la documentation n8n ; une instance plus ancienne peut refuser l'import.

n8n ne contient aucune logique métier : il transporte. Toute validation, idempotence et écriture passe par l'API v1 ([API_REFERENCE.md](API_REFERENCE.md)), donc par les mêmes contrôles que l'import de fichier.

## 1. Les workflows

Fichiers dans `n8n/workflows/`.

| Fichier | Déclencheur | Ce qu'il fait |
|---|---|---|
| `flowtym-01-depot-webhook.json` | Webhook POST `flowtym-depot`, protégé par en-tête | Reçoit `{ dataset, sourceSystem, observedAt, records[], runKey?, options? }` (seules `options.onInvalid` et `options.dryRun` sont relayées), découpe en lots de 1 000, envoie chaque lot à `POST /v1/hotels/{id}/ingest/{dataset}`, renvoie à l'émetteur le résultat par lot. Toute réponse autre que 200/201 arrête l'exécution avec le motif et les 5 premières anomalies. |
| `flowtym-02-tarifs-concurrents-courriel-csv.json` | Boîte IMAP | Lit les CSV joints (séparateur `;`), les traduit en `competitor_rates` canoniques (`other_rate_shopper`, `observedAt` = date du courriel, mode `skip_invalid`), envoie, contrôle. |
| `flowtym-03-surveillance-fraicheur.json` | Toutes les heures | Lit `GET /v1/hotels/{id}/connectivity-status` et envoie un courriel si un flux est en retard (`late`) ou si son dernier envoi a échoué. Rien à signaler : aucun courriel. |

Choix de conception :

- **Jeton utilisateur, jamais de clé `service_role`.** Chaque workflow demande un jeton Supabase (`/auth/v1/token?grant_type=password`) pour un compte technique ; la RLS s'applique comme pour un humain. Une clé `service_role` dans n8n contournerait toute la sécurité par hôtel.
- **Aucun secret dans les fichiers.** Les mots de passe vivent dans les identifiants (credentials) chiffrés de n8n. Les fichiers ne contiennent que des valeurs d'exemple (`VOTRE-PROJET`, `00000000-…`). n8n 2 bloque par défaut l'accès aux variables d'environnement depuis les nœuds (`N8N_BLOCK_ENV_ACCESS_IN_NODE`), d'où ce choix.
- **Idempotence.** Sans `runKey`, FLOWTYM reconnaît un renvoi identique à son empreinte : rejouer une exécution n8n n'écrit rien deux fois. Avec `runKey` (4 caractères utiles au moins), la clé devient `<runKey>-<dataset>-<n° de lot>`.
- **Les échecs sont visibles.** Un refus fait échouer l'exécution n8n (rouge dans l'historique, workflow d'erreur déclenché s'il est configuré) et crée un job `failed` côté FLOWTYM pour les erreurs d'écriture.
- Les envois portent `X-Flowtym-Client: n8n` : les jobs apparaissent en `n8n_import:*` dans l'historique des imports.

## 2. Installation

Prérequis : une instance n8n 1.x récente ou 2.x (auto-hébergée ou cloud), la migration `20261211170000_manual_data_ingestion.sql` et l'Edge Function `revenue-api` déployées sur le projet Supabase visé. **Aujourd'hui aucune des deux ne l'est en production** : installer d'abord sur une préproduction.

### 2.1 Compte technique FLOWTYM

1. Créer dans Supabase Auth un utilisateur dédié (ex. `n8n@<domaine de l'hôtel>`), mot de passe long et unique.
2. Lui donner dans FLOWTYM un profil `revenue_manager` limité à l'organisation et à l'hôtel concernés.
3. Limite assumée : ce compte peut tout faire ce qu'un revenue manager peut faire, pas seulement déposer des données. Un rôle « intégration » restreint à l'ingestion reste à créer. En attendant : un compte par hôtel, mot de passe en coffre, rotation à chaque départ d'un intervenant.

### 2.2 Identifiants dans n8n

| Identifiant (type n8n) | Utilisé par | Contenu |
|---|---|---|
| **Custom Auth** — nommé « FLOWTYM compte technique » | nœud « Jeton Supabase » des 3 workflows | `{"body": {"email": "<compte technique>", "password": "<mot de passe>"}}` |
| **Header Auth** — « Dépôt FLOWTYM » | Webhook du workflow 01 | Nom d'en-tête au choix (ex. `X-Depot-Token`), valeur aléatoire longue, à donner à l'émetteur. |
| **IMAP** | workflow 02 | Boîte dédiée qui ne reçoit que les rapports de tarifs. |
| **SMTP** | workflow 03 | Compte d'envoi des alertes. |

### 2.3 Import et réglages

1. Dans n8n : *Workflows → Import from File*, choisir le JSON.
2. Ouvrir le nœud **Configuration FLOWTYM** et remplacer `supabaseUrl`, `publishableKey` (clé publique anon/publishable, pas la clé service), `hotelId` et, pour le 03, `alertEmail`.
3. Rattacher sur chaque nœud signalé en rouge l'identifiant correspondant.
4. Workflow 02 : **adapter le bloc `MAPPING`** du nœud « Mapping vers le modèle canonique » aux intitulés réels du fichier reçu. Les intitulés fournis (`Date`, `Hotel`, `Rate`) sont des exemples, pas un format éditeur vérifié.
5. Premier essai : dans le corps envoyé, mettre `"options": {"dryRun": true}` (workflow 01) ou lancer manuellement le 02 sur un courriel de test ; vérifier dans l'exécution que `accepted` et les anomalies sont celles attendues.
6. Activer le workflow. Vérifier dans FLOWTYM, *Données & Inventaire → Import de fichiers et saisie manuelle*, que le job apparaît avec le transport n8n, puis qu'il peut être annulé.

### 2.4 Exemple d'appel du webhook (01)

```bash
curl -X POST "https://<votre-n8n>/webhook/flowtym-depot" \
  -H "X-Depot-Token: <valeur de l'identifiant Header Auth>" -H "Content-Type: application/json" \
  -d '{"dataset":"market_demand","sourceSystem":"other_market_feed","observedAt":"2026-12-11T06:00:00+01:00",
       "records":[{"stay_date":"2027-03-14","demand_index":82}]}'
```

## 3. Ce qui n'est pas fait

- Aucun workflow ne lit directement Topsys, D-EDGE ou Lighthouse : sans API documentée et accord éditeur, n8n ne peut que relayer des fichiers ou des courriels que ces outils envoient déjà.
- Pas d'exécution réelle dans n8n (pas d'instance disponible ici). À faire lors de l'installation pilote, en notant le résultat dans `TEST_REPORT.md`.
- Pas de rôle « intégration » restreint.
- Aucun workflow d'écriture sortante (tarifs, disponibilités) : volontairement absent.
