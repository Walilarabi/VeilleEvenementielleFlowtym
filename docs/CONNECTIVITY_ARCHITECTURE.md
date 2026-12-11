# FLOWTYM Connectivity Hub — architecture

Phases 8 et 11 de la mission. État au 11/12/2026, branche `feat/flowtym-rms-next-generation`.
Code : `supabase/functions/revenue-api/_shared/connectivity/`. Tests : `src/domain/connectivityHub.test.ts`, `connectivityApi.contract.test.ts`, `apaleoAdapter.test.ts`, `n8nWorkflows.test.ts`.

## 1. Ce qui est vrai aujourd'hui

- **Aucun connecteur n'est opérationnel sur un hôtel réel.** Le niveau le plus élevé atteint est « testé sur simulation ». Aucun appel n'a été fait à une API d'éditeur, aucune sandbox éditeur n'a été utilisée.
- **Les seuls canaux réellement utilisables** pour alimenter FLOWTYM restent l'import de fichiers et la saisie manuelle (déjà livrés, phase 10), plus, une fois l'Edge Function déployée, l'API d'intégration v1 (n8n, scripts).
- **Aucune écriture sortante.** Le Hub n'a pas de port pour envoyer tarifs, restrictions ou inventaire vers un PMS ou un channel manager. Ce n'est pas une option désactivée : le code n'existe pas.
- **Pas de nouvelle migration.** Le Hub réutilise les tables de la migration `20261211170000_manual_data_ingestion.sql` (toujours **non appliquée** au Supabase réel) : sans elle, l'API répond que le schéma d'ingestion est absent.

## 2. Ports & Adapters

```
                    ┌──────────────────── Adaptateurs de source ─────────────────────┐
 Fichier Excel/CSV ─┤ file_import (navigateur)            transport file             │
 Saisie en tableau ─┤ manual_entry (navigateur)           transport manual           │
 n8n, scripts      ─┤ integration_api_v1 (Edge Function)  transport api / n8n        │
 API Apaleo        ─┤ apaleo_pms_read (PullSourcePort)    transport pull — simulé    │
 Mews, Cloudbeds…  ─┤ préparés, sans code                                            │
                    └───────────────┬────────────────────────────────────────────────┘
                                    │ enregistrements canoniques (canonical.ts)
                                    ▼
                    ┌──────────────────── Port d'entrée unique ──────────────────────┐
                    │ RPC ingest_normalized_rows(job, dataset, observedAt, rows)       │
                    │ security invoker : RLS de l'appelant, aucune clé service         │
                    └───────────────┬────────────────────────────────────────────────┘
                                    ▼
        hotel_reservation_events · hotel_inventory_snapshots / hotel_reservation_snapshots
        hotel_competitor_rate_observations · hotel_market_demand_observations · hotel_budget_targets
                                    │  chaque ligne : source_system, observed_at, ingestion_job_id
                                    ▼
        data_ingestion_jobs = historique de synchronisation de TOUS les transports
                                    │
                                    ▼
        Lecture : moteur (importedData.ts), KPI, prévisions, réconciliation, état des flux
```

**Port d'entrée.** Un seul : la RPC `ingest_normalized_rows`. L'import de fichiers et la saisie manuelle l'utilisaient déjà ; ils deviennent des adaptateurs du Hub sans réécriture (même RPC, même table de jobs, mêmes règles d'idempotence et d'annulation). L'API v1 et tout futur connecteur passent par le même port.

**Modèle canonique** (`canonical.ts`) : cinq jeux de données (`reservations`, `daily_performance`, `competitor_rates`, `market_demand`, `budget_targets`). Un enregistrement canonique a exactement la forme d'une ligne de la RPC. Les contraintes de la base (CHECK) sont reprises dans le validateur pour refuser une ligne avant écriture avec un message lisible. La spécification OpenAPI est générée de ces descripteurs : ils font foi.

**Ports de source** (`ports.ts`) : `PushSourcePort` implicite (la source dépose : fichier, saisie, API) et `PullSourcePort` (le Hub va chercher). Un adaptateur tiré produit des `CanonicalBatch` et un curseur de reprise ; il ne touche jamais la base lui-même.

**Pas de port sortant.** L'écriture tarifaire exigera validation humaine dans l'interface, plafonds, journal d'audit, retour arrière, certification du partenaire et accord écrit de l'hôtel (`PMS_INTEGRATION_MATRIX.md` §4, étape 4). Un test échoue si un connecteur du registre déclare une écriture active.

## 3. Registre et maturité prouvée

`registry.ts`, exposé par `GET /v1/connectors`. Un connecteur ne monte d'un niveau que sur preuve datée, citée dans le champ `evidence`.

| Niveau | Signification |
|---|---|
| `planned` | Aucun code ; documentation publique absente ou accord à obtenir |
| `prepared` | Contrat et capacités décrits, aucun échange codé |
| `simulated` | Code écrit et testé sur données simulées uniquement |
| `sandbox_tested` | Exécuté contre l'environnement de test officiel de l'éditeur |
| `validated_live` | Exécuté sur un hôtel réel, résultat vérifié par un humain |

| Connecteur | Niveau | Ce qui bloque le niveau suivant |
|---|---|---|
| Import de fichiers | simulated | Aucun export réel Topsys réservations, D-EDGE ou budget reçu |
| Saisie manuelle | simulated | Migration 20261211170000 non appliquée sur la base réelle |
| Export Lighthouse, planning Topsys (imports dédiés) | simulated | Pas de preuve d'import d'un fichier réel dans le dépôt |
| API d'intégration v1 (n8n) | simulated | Edge Function non déployée ; testée sur stockage en mémoire, pas contre PostgREST |
| Apaleo (lecture réservations) | simulated | Pas de compte développeur ; modèle lu sur une source secondaire ; Topsys du pilote = My apaleo ? |
| Mews, Cloudbeds, OPERA Cloud | prepared | Aucun code ; certification ou sandbox (facturée pour OHIP) |
| D-EDGE API, Lighthouse API | planned | Partenariat D-EDGE ; accord écrit Lighthouse |
| Medialog, THAÏS, Septeo, FLOWTYM PMS | planned | Aucune documentation publique ; PMS interne sans API |

Un test vérifie qu'aucun connecteur n'est déclaré au-delà de `simulated` sans preuve, que chaque connecteur `simulated` cite sa preuve, et que chaque autre niveau explique son blocage.

## 4. Capacités

Pour chaque connecteur : jeux de données lus (`reads`), transport, authentification, temps réel (`none`, `polling`, `webhook_documented`), écriture tarifaire (`absent` ou `documented_not_implemented` : l'éditeur la documente, FLOWTYM ne l'implémente pas).

## 5. Idempotence

Trois niveaux, cumulés :

1. **Job** : `data_ingestion_jobs.idempotency_key` est unique par organisation. Fichier et saisie : `transport:dataset:source:hotel:sha256(contenu normalisé)`. API : `Idempotency-Key` fournie par l'appelant (`api:key:hotel:clé`), sinon l'empreinte du contenu (`api:dataset:source:hotel:empreinte`).
2. **Empreinte** (`batchFingerprint`) : SHA-256 du lot, indépendante de l'ordre des lignes et des clés, normalisée sur l'instant `observedAt`. Même clé + même empreinte = rejeu sans écriture (200, `replayed: true`). Même clé + empreinte différente = 409 `IDEMPOTENCY_KEY_REUSED`.
3. **Ligne** : contraintes uniques en base (`ON CONFLICT DO NOTHING`) ; un lot qui recoupe un envoi précédent n'écrit que le nouveau (`alreadyPresent`).

Une requête concurrente sur la même clé reçoit 409 `IN_PROGRESS`. Un envoi interrompu (job `failed` ou `partial`) bloque la clé jusqu'à son annulation depuis l'historique des imports (`revert_ingestion_job` libère la clé) : on ne réécrit jamais par-dessus un envoi à moitié fait sans décision humaine.

## 6. Historique de synchronisation

Une seule table, `data_ingestion_jobs`, pour tous les transports (`job_type` : `file_import:*`, `manual_entry:*`, `api_import:*`, `n8n_import:*`, `pms_planning_import`, `rate_shop_import`, et `pull_sync:*` réservé aux futurs connecteurs tirés). Chaque job porte source, transport, connecteur, version d'API, instant d'extraction, empreinte, compteurs (lus, écrits, déjà présents, rejetés) et les 500 premières anomalies. L'écran d'historique des imports existant l'affiche (transport « API » ajouté) et permet l'annulation.

`GET /v1/hotels/{id}/connectivity-status` résume chaque flux (source × jeu de données) : dernier succès, âge de la dernière extraction, fraîcheur attendue (26 h pour réservations, performance et tarifs concurrents ; 50 h pour la demande ; aucune pour le budget), dernier échec postérieur. **Un flux sans succès horodaté n'apparaît pas** : rien n'est déclaré « connecté » sans preuve.

## 7. Politique de priorité des sources

On ne fusionne jamais deux sources en additionnant leurs valeurs. Une règle par donnée désigne la source qui fait foi ; les autres servent au contrôle (`DATA_RECONCILIATION.md`). Détail dans `sourcePriority.ts` (`SOURCE_POLICIES`) :

| Donnée | Source qui fait foi |
|---|---|
| Réservations | Une seule source complète : la source configurée, sinon l'unique PMS. Un channel manager n'est jamais additionné. |
| Carnet par nuitée | Carnet reconstitué des réservations de la source de référence, sinon photos importées. Entre photos de sources différentes : PMS > channel manager > autre parmi les observations de moins de 24 h d'écart avec la plus récente, sinon la plus récente. |
| Tarifs concurrents | Dernier relevé frais par concurrent, toutes sources ; jamais compté deux fois. |
| Demande marché | Indice 0-100 seulement ; un niveau qualitatif n'est jamais converti. |
| Budget | Dernière version de chaque objectif. |

## 8. Premier adaptateur en lecture : Apaleo (simulé)

`adapters/apaleo.ts`. Choisi parce que l'API Apaleo est publique, en OAuth 2, avec compte développeur gratuit, et que le PMS du pilote (Topsys) commercialise une offre « My apaleo ».

- Lecture seule : `GET /booking/v1/reservations` (filtre `Stay` au chargement initial, `Modification` en incrémental), pagination, `expand=timeSlices` pour le CA hors taxes par nuit. Jeton OAuth 2 client credentials. Aucune méthode d'écriture.
- Conversion : statuts `Confirmed`/`InHouse` → `confirmed`, `CheckedOut` → `checked_out`, `Canceled` → `cancelled`, `NoShow` → `no_show` ; statut inconnu ou day-use : ligne écartée et listée, jamais devinée. CA hors taxes si chaque nuit en a un, sinon TTC marqué `gross` (non utilisé pour l'ADR). `externalCode` → référence canal (rapprochement D-EDGE).
- Données personnelles : client, réservant, société, paiement, commentaires jamais lus.
- **Limites honnêtes** : le modèle de réservation a été lu dans un client communautaire généré depuis le swagger Apaleo (le swagger officiel n'était pas lisible depuis l'environnement), et les valeurs de `dateFilter` dans une documentation tierce. Aucune route ne déclenche l'adaptateur ; il sera branché (job `pull_sync:reservations`, secret dans les secrets Supabase référencé par `integration_connections.credential_secret_ref`) seulement après un test sur la sandbox Apaleo.

## 9. Sécurité

- Toutes les écritures passent par la RPC avec le jeton de l'appelant : la RLS (`can_manage_hotel`) s'applique. Lecture : `can_access_hotel`.
- n8n s'authentifie avec un **compte d'intégration dédié** de rôle `integration` (migration `20261211230000`), jamais avec la clé service : hôtels rattachés seulement, dépôt et suivi de ses propres envois, aucune lecture des recommandations ni décision. Détail et preuves : `SECURITY_AUDIT.md` §3 et §7.
- Données personnelles : une ligne dont `raw_payload` contient une clé évoquant une donnée personnelle (nom, e-mail, téléphone, adresse, passeport, carte, IBAN, naissance…) est **refusée**, pas nettoyée en silence.
- Aucun secret dans le dépôt ni dans les workflows n8n (test).

## 10. Prévision : plancher au carnet

Corrigé dans le même lot car il touche la même couche : la prévision de référence (`POST forecasts/baseline`) ignorait le carnet et a prévu 61 % d'occupation sur des nuits déjà réservées à 82 % (harnais du fil d'audit produit). Désormais chaque quantile (P10, P50, P90) est relevé au niveau de l'OTB hôtel confirmé, plafonné à 100 % ; le RevPAR est recalculé (ADR médian × occupation) quand l'occupation est relevée. Carnet : dernière photo « hôtel entier » antérieure à l'instant de la prévision, remplacée par le carnet reconstitué des réservations de la source de référence quand il existe (même règle que le moteur). Capacité : dernière capacité vendable déclarée pour la nuit, sinon le parc de l'hôtel. Chaque ligne de prévision porte un `driver` `on_the_books_floor` (appliqué ou non, OTB, capacité, source). **Ce n'est pas un modèle de pickup** : la prévision reste prudente (elle n'ajoute pas le pickup résiduel attendu). Un modèle additif OTB + pickup résiduel historique exige des photos de carnet historiques, absentes aujourd'hui.

## 11. Reste à faire

1. Appliquer `20261211170000` (et les migrations précédentes) sur une branche Supabase ou une préproduction, déployer l'Edge Function, puis exécuter les routes `/v1` contre PostgREST (harnais local du fil d'audit).
2. Ouvrir un compte développeur Apaleo et tester l'adaptateur en sandbox ; savoir si le Topsys du pilote est « My apaleo ».
3. ~~Créer le rôle `integration` (ingestion seule)~~ : fait le 11/12 (phase 17), migration `20261211230000` non appliquée.
4. Page Connectivité (phase 9) : afficher `/v1/connectors`, `/v1/hotels/{id}/connectivity-status` et `/v1/hotels/{id}/reconciliation` ; l'écran actuel `HotelConnectivityHub` lit `integration_connections`, vide aujourd'hui.
5. Fait dans ce lot : `src/services/dedgeConnectivityService.ts` supprimé (aucun importeur, en-tête citant des API D-EDGE invérifiables). Les fonctions simulées `getLighthouseRatesForDate` et `getDEdgeInventoryForDate` avaient déjà disparu.
