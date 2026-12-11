# API d'intégration FLOWTYM v1 — référence

État : **simulé**. Le code est testé par des tests de contrat sur un magasin en mémoire (`src/domain/connectivityApi.contract.test.ts`). L'Edge Function qui porte ces routes n'est **pas déployée** et aucune route n'a été appelée contre une vraie base Supabase. Ne pas annoncer cette API à un partenaire avant ce test.

- Spécification machine : [`docs/api/flowtym-integration-v1.openapi.json`](api/flowtym-integration-v1.openapi.json) (OpenAPI 3.1, générée par `npx tsx scripts/generate-openapi.ts` à partir des schémas canoniques ; un test échoue si le fichier dérive du code).
- Code : `supabase/functions/revenue-api/_shared/connectivity/integrationApi.ts` (routes), `canonical.ts` (schémas), `supabaseIntegrationStore.ts` (accès base).
- Architecture : [CONNECTIVITY_ARCHITECTURE.md](CONNECTIVITY_ARCHITECTURE.md). Rapprochement : [DATA_RECONCILIATION.md](DATA_RECONCILIATION.md). n8n : [N8N_WORKFLOWS.md](N8N_WORKFLOWS.md).

## 1. Principes

- **Entrant uniquement.** Aucune route n'écrit un tarif, une disponibilité ou une restriction vers un PMS ou un channel manager. `GET /v1/connectors` le rappelle (`outboundRateWrite: "absent"`).
- **Une seule porte d'écriture** : la RPC `ingest_normalized_rows`, la même que l'import de fichiers et la saisie manuelle. Mêmes contrôles RLS, même historique (`data_ingestion_jobs`), même annulation (`revert_ingestion_job`).
- **Aucune donnée personnelle** : un champ dont le nom évoque un client (nom, courriel, téléphone, adresse…) fait refuser la ligne (`personal_data`).
- **Inconnu = absent.** Un champ non fourni reste NULL ; rien n'est déduit ni complété.
- Versionnement dans le chemin (`/v1/`). Une évolution cassante ouvrira `/v2/` ; `/v1/` restera servie pendant la transition.

## 2. Accès

URL de base : `https://<projet>.supabase.co/functions/v1/revenue-api`

| En-tête | Obligatoire | Rôle |
|---|---|---|
| `Authorization: Bearer <jeton utilisateur Supabase>` | oui | Jeton d'un compte FLOWTYM. Jamais la clé `service_role`. |
| `apikey: <clé anon>` | selon la passerelle | Clé publique du projet. |
| `Content-Type: application/json` | POST | |
| `Idempotency-Key` | non | 8 à 128 caractères `A-Z a-z 0-9 _ . : -`. Vide = absent. |
| `X-Flowtym-Client: n8n` | non | Classe le job en `n8n_import:*` au lieu de `api_import:*`. |

Droits : lecture pour tout utilisateur ayant accès à l'hôtel (RLS) ; écriture (`POST …/ingest/*`) réservée aux rôles `super_admin`, `admin`, `revenue_manager` et `integration`. Le rôle **`integration`** (migration `20261211230000`, détail `SECURITY_AUDIT.md` §3) est celui à donner à un compte technique (n8n, script) : rattaché aux seuls hôtels qu'il alimente, il dépose des lots et suit **ses propres** envois (`sync-runs`, `connectivity-status`), mais ne lit ni recommandations ni données des humains, ne décide rien, n'annule pas un import et reçoit 403 sur `reconciliation` et sur toute route hors `/v1`. Débit : 120 jobs par fenêtre glissante de 10 minutes pour un compte d'intégration, 300 pour un humain, au-delà 429 `RATE_LIMITED`.

Toutes les réponses portent `ok` et `apiVersion: "v1"`. Une erreur porte `error` (code stable) et `message` (français, pour humain).

## 3. Routes

| Méthode | Chemin | Usage |
|---|---|---|
| GET | `/v1/connectors` | Registre des connecteurs, niveaux de maturité, systèmes sources, politique de priorité. |
| POST | `/v1/hotels/{hotelId}/ingest/{dataset}` | Dépôt d'un lot canonique. |
| GET | `/v1/hotels/{hotelId}/sync-runs` | Historique (`dataset`, `sourceSystem`, `status`, `limit` ≤ 200, défaut 50). |
| GET | `/v1/hotels/{hotelId}/sync-runs/{jobId}` | Détail d'un job, avec les anomalies (500 au plus). |
| GET | `/v1/hotels/{hotelId}/connectivity-status` | Fraîcheur par flux (dataset × source), sur les 200 derniers jobs. |
| GET | `/v1/hotels/{hotelId}/reconciliation?from=&to=` | Écarts entre sources, 92 jours au plus. |

`dataset` ∈ `reservations`, `daily_performance`, `competitor_rates`, `market_demand`, `budget_targets`.

## 4. Dépôt d'un lot

```json
POST /v1/hotels/{hotelId}/ingest/market_demand
{
  "sourceSystem": "other_market_feed",
  "observedAt": "2026-12-11T06:00:00+01:00",
  "records": [ { "stay_date": "2027-03-14", "demand_index": 82, "demand_level": "elevee" } ],
  "options": { "onInvalid": "reject_batch", "dryRun": false }
}
```

- `sourceSystem` : identifiant `[a-z0-9_]{2,40}` (ex. `topsys`, `dedge`, `lighthouse`, `apaleo`). `manual` est réservé à l'application.
- `observedAt` : date-heure ISO 8601 **avec fuseau** de l'extraction dans la source (pas l'heure d'envoi). Refusé si dans le futur (+5 min de tolérance).
- `records` : 1 à 5 000 lignes. Au-delà, découper (le workflow n8n 01 découpe par 1 000).
- `options.onInvalid` : `reject_batch` (défaut : une seule ligne invalide refuse tout, rien n'est écrit) ou `skip_invalid` (les lignes valides sont écrites, les autres listées).
- `options.dryRun: true` : valide et renvoie l'empreinte sans rien écrire ni créer de job.
- `connectorId` : facultatif, `integration_api_v1` par défaut.

### Champs canoniques

Les types, bornes et descriptions exacts sont dans la spec OpenAPI. Résumé :

| Dataset | Obligatoires | Autres champs |
|---|---|---|
| `reservations` | `reservation_key`, `external_reservation_id`, `status`, `arrival_date`, `departure_date` | `channel_reference`, `booked_at`, `source_updated_at`, `cancelled_at`, `rooms_count`, `guests_count`, `room_type_label`, `rate_plan_label`, `channel`, `segment`, `room_revenue`, `revenue_basis`, `currency` |
| `daily_performance` | `stay_date` + au moins une mesure | `total_rooms`, `out_of_order_rooms`, `rooms_available`, `rooms_sold`, `room_revenue`, `adr`, `occupancy_pct`, `current_bar` |
| `competitor_rates` | `competitor_name`, `stay_date`, `availability_status` | `rate_amount`, `room_type_label`, `rate_plan_label`, `los_nights`, `guests_count`, `breakfast_included`, `refundable`, `channel`, `currency` |
| `market_demand` | `stay_date` + au moins une mesure | `demand_index`, `demand_level`, `market_occupancy_pct`, `note` |
| `budget_targets` | `granularity`, `period_start` + au moins une mesure | `rooms_sold_target`, `occupancy_target_pct`, `adr_target`, `room_revenue_target` |

Énumérations : `status` ∈ confirmed, tentative, cancelled, no_show, checked_out ; `availability_status` ∈ available, sold_out, closed, unknown, not_comparable ; `demand_level` ∈ tres_faible, faible, normale, elevee, tres_elevee ; `granularity` ∈ day, month.

Contrôles croisés (code d'anomalie entre parenthèses) : départ après arrivée (`departure_not_after_arrival`), 365 nuits au plus (`stay_too_long`), `cancelled_at` seulement si annulée (`cancelled_at_without_cancellation`), hors service ≤ total (`ooo_above_total`), disponibles ≤ vendables (`available_above_sellable`), revenu sans vente (`revenue_without_sale`), `available` exige un tarif et les autres statuts n'en portent pas (`available_without_rate`, `rate_with_unavailable_status`), budget mensuel au 1er du mois (`month_not_first_day`), doublon de clé naturelle dans le lot (`duplicate_in_batch`), champ inconnu (`unknown_field`), donnée personnelle (`personal_data`), `raw_payload` > 8 Ko (`raw_payload_too_large`).

### Réponses

| Statut | `error` | Signification |
|---|---|---|
| 201 | — | Lot écrit. `jobId`, `received`, `accepted`, `rejected`, `inserted`, `alreadyPresent`, `issues`. |
| 200 | — | `replayed: true` : même contenu déjà reçu et terminé, rien n'est réécrit. Ou `dryRun: true`. |
| 400 | `INVALID_JSON`, `INVALID_BODY`, `INVALID_SOURCE_SYSTEM`, `INVALID_OBSERVED_AT`, `INVALID_RECORDS`, `INVALID_OPTIONS`, `INVALID_CONNECTOR`, `INVALID_IDEMPOTENCY_KEY` | Requête mal formée. |
| 403 | `FORBIDDEN` | Rôle sans droit d'écriture, ou compte d'intégration sur `reconciliation`. |
| 404 | `HOTEL_NOT_FOUND`, `UNKNOWN_DATASET`, `ROUTE_NOT_FOUND`, `SYNC_RUN_NOT_FOUND` | Un hôtel hors de vos droits répond aussi 404. |
| 409 | `IDEMPOTENCY_KEY_REUSED` | Même clé, contenu différent. |
| 409 | `IN_PROGRESS` | Envoi identique en cours. Réessayer plus tard. |
| 409 | `PREVIOUS_ATTEMPT_NOT_COMPLETED` | Envoi identique terminé en `failed`/`partial` : annuler ce job dans l'historique des imports, puis renvoyer. |
| 413 | `TOO_MANY_RECORDS` | Plus de 5 000 lignes. |
| 429 | `RATE_LIMITED` | Trop de jobs créés par ce compte en 10 minutes ; regrouper les lignes et réessayer (`retryAfterSeconds`). Rien n'a été écrit. |
| 422 | `VALIDATION_FAILED` | Rien n'a été écrit ; `issues` liste index, champ, code. |
| 500 | `WRITE_FAILED` | Écriture interrompue après `inserted` lignes : job `partial`, l'annuler puis renvoyer. |
| 502 | `WRITE_FAILED` | Rien n'a été écrit : job `failed`. |

## 5. Idempotence

- Avec `Idempotency-Key` : la clé est propre à l'hôtel et au transport. Réutilisée avec le même contenu → rejeu ; avec un autre contenu → 409.
- Sans clé : FLOWTYM calcule une empreinte SHA-256 du contenu (dataset, source, `observedAt`, lignes valides, ordre des lignes et des clés indifférent). Le même lot renvoyé est un rejeu, pas un doublon.
- Annuler un job (`revert_ingestion_job`) libère sa clé : le même lot peut être renvoyé.

## 6. Lecture

`sync-runs` renvoie pour chaque job : `id`, `sourceSystem`, `dataset`, `transport` (file, manual, api, n8n, pull, dedicated_import), `connectorId`, `status`, `observedAt`, `createdAt`, `finishedAt`, `recordsRead`, `recordsWritten`, `recordsRejected`, `alreadyPresent`, `errorSummary`, `reverted`.

`connectivity-status` renvoie un flux par couple dataset × source ayant au moins un succès : dernier succès (job terminé, non annulé), dernier échec postérieur, âge de la dernière extraction en heures et `freshness` (`fresh`, `late`, `no_sla`, `unknown` si `observedAt` manque). Seuils : 26 h pour réservations, performance et tarifs concurrents ; 50 h pour la demande ; aucun pour le budget. Un flux qui n'a jamais réussi n'apparaît pas : son absence est l'information.

`reconciliation` : voir [DATA_RECONCILIATION.md](DATA_RECONCILIATION.md).

## 7. Exemple curl (synthétique)

```bash
curl -sS -X POST "$FLOWTYM_URL/v1/hotels/$HOTEL_ID/ingest/market_demand" \
  -H "Authorization: Bearer $JETON" -H "apikey: $ANON_KEY" \
  -H "Content-Type: application/json" -H "Idempotency-Key: demo-2026-12-11-01" \
  -d '{"sourceSystem":"other_market_feed","observedAt":"2026-12-11T06:00:00+01:00","records":[{"stay_date":"2027-03-14","demand_index":82}]}'
```

Le jeton s'obtient par `POST https://<projet>.supabase.co/auth/v1/token?grant_type=password` avec `{"email","password"}` d'un compte dédié. Ne jamais mettre ces valeurs dans un dépôt.
