# FLOWTYM RMS — Rapport de tests

Ce rapport ne contient que des résultats réellement exécutés. Chaque section indique la commande, l'environnement et le commit.

## 1. État de référence avant modification (11/12/2026)

Environnement : conteneur Linux, Node 22.23.5, npm 10.9.9, Bun 1.4.4. Deno indisponible.

### Socle `integration/google-ai-studio-consolidation` @ `a849c3c`

| Contrôle | Commande | Résultat |
|---|---|---|
| Installation | `npm install` | Échec local : `cdn.sheetjs.com` est bloqué par le réseau de ce conteneur. Contournement **local uniquement** (non commité) : `xlsx` 0.18.5 pour exécuter les tests. La CI GitHub, elle, installe 0.20.3 et le vérifie |
| Tests métier | `npm test` (`tsx --test src/domain/*.test.ts`) | **30/30 réussis** |
| TypeScript | `npm run lint` (`tsc --noEmit`) | **0 erreur** |
| Build | `npm run build` (Vite) | **OK**, avertissement : 2 chunks > 500 kB (`LighthouseCompetitiveIntelligenceView` 527 kB, `lighthouseAnalysisEngine` 448 kB) |
| Edge Function | `deno check supabase/functions/revenue-api/index.ts` | **Non exécuté** (Deno absent). Dernier succès connu en CI : 15/11 sur `ba67f7e` |
| Tests SQL RLS | `supabase/tests/*.sql` | **Non exécutés** : nécessitent une base Postgres/Supabase isolée, non disponible ici |

### `main` @ `b1f38ad` (dernier état Google AI Studio)

| Contrôle | Commande | Résultat |
|---|---|---|
| Installation | `npm install` | **Échec** : `ERESOLVE`, `esbuild@^0.25` en devDependency contre le peer `^0.27 \|\| ^0.28` de `vite@8.4` |
| Installation | `bun install --frozen-lockfile` | OK |
| Tests | `vitest run src/services/__tests__` | **24/24 réussis** (4 fichiers) |
| Recette tarifaire | `tsx scripts/run-tariff-tests.ts` | **13/20** : tests 01, 02, 08, 10, 11, 14, 19 en échec (`Cannot read properties of undefined (reading 'currentRateEur')`, cellule non matérialisée, recommandation absente, copie de période). Cette recette n'est appelée ni par `npm test` ni par une CI |
| Suite connecteurs/import | `runUniversalConnectorsAndImportSuite()` | **6/8** : les 2 échecs exigent le serveur Express lancé (`fetch failed`), ce n'est pas une preuve de défaut fonctionnel |
| TypeScript | `tsc --noEmit` | 0 erreur |
| Build | `vite build` | OK |

## 2. Après le lot de consolidation (branche `feat/flowtym-rms-next-generation`)

| Contrôle | Résultat |
|---|---|
| `npm test` | 30/30 réussis |
| `npm run lint` | 0 erreur |
| `npm run build` | OK |
| CI GitHub, run 48840965540 sur `1792127` | **Succès** : npm install (SheetJS 0.20.3 vérifié), `npm audit --audit-level=high`, 30 tests métier, `tsc`, `deno check` de l'Edge Function `revenue-api`, build Vite |

Aucun test n'a été supprimé ni désactivé.

## 3. Reconstruction du planning tarifaire, de la configuration tarifaire et de l'inventaire (11/12/2026)

Toutes les vérifications ci-dessous ont été exécutées localement le 11/12/2026, sur données **synthétiques** (aucune donnée hôtelière réelle). La migration n'a **pas** été appliquée au projet Supabase réel.

| Contrôle | Résultat |
|---|---|
| `npm test` | 50/50 réussis (30 existants + 20 nouveaux : règles tarifaires, assemblage de la grille, propagation des modifications) |
| `tsc --noEmit` | OK |
| `npm run build` | OK |
| Base vierge PostgreSQL 16 + les 27 migrations | Appliquées sans erreur ; la nouvelle migration rejouée une seconde fois est idempotente |
| `supabase/tests/rate_planning_rls.sql` | `RATE_PLANNING_RLS_OK` |
| Contre-test : politique de lecture remplacée par `USING (true)` | Détecté : « T3 fuite planning inter-organisation » |
| Contre-test : contrôle de cycle retiré de `save_rate_plan_rule` | Détecté : « T1 cycle non détecté » |
| Appel RPC direct (PostgREST) avec un rôle viewer | Refusé : `HOTEL_SCOPE_FORBIDDEN` |
| Appel RPC direct en anonyme | Refusé : `permission denied for function` |

### Parcours navigateur (Playwright, PostgREST 12.2.3 local, pagination serveur volontairement limitée à 100 lignes)

- Revenue manager : règles saisies dans l'UI, cycle refusé ; BAR passé à 200 en édition directe → NRF recalculé à 180, BB à 198 ; modification de masse +10 % → 120 cellules écrites, 2 ignorées (pas de base connue) ; indicateurs sur 60 jours (720 cellules, 120 Flowtym, 160 import PMS, 440 sans tarif) identiques aux comptages SQL ; inventaire à 25 refusé (« supérieur au parc physique (18) »), 16 enregistré ; lignes d'audit présentes en base. Aucune erreur console.
- Viewer : pas de bouton de modification de masse, mention « Lecture seule ».

### Défauts trouvés et corrigés pendant ces tests

- Pagination : avec un plafond serveur inférieur à la taille de page, la lecture s'arrêtait trop tôt et les tarifs Flowtym disparaissaient après une modification de masse. Corrigé (avance au nombre de lignes reçues, arrêt sur page vide).
- Panneau de cellule : état de formulaire périmé après enregistrement. Corrigé.
- Propagation en masse : un plan dérivé pouvait être recalculé par un chemin caché au lieu de la valeur explicite. Corrigé et couvert par un test.

CI GitHub verte sur `228a389` (run 48846372785) : jobs `validate` et `sql-migrations` réussis, le log affiche `RATE_PLANNING_RLS_OK`.

Non vérifié : comportement sur le projet Supabase réel, données réelles.

## 4. Moteur de recommandation `pricing_v3_room_type` et référentiel KPI (11/12/2026)

Vérifications exécutées localement le 11/12/2026, uniquement sur données **synthétiques** clairement étiquetées. Aucune donnée hôtelière réelle, aucun appel au Supabase réel.

| Contrôle | Résultat |
|---|---|
| `npm test` | **78/78** réussis (50 existants + 10 référentiel KPI + 15 moteur + 3 backtest) |
| `tsc --noEmit` | OK |
| `npm run build` | OK |
| `deno check supabase/functions/revenue-api/index.ts` (Deno 2.9.9, exécuté localement pour la première fois) | OK |
| Base vierge PostgreSQL 16 + 28 migrations | Appliquées sans erreur ; `20261211150000` rejouée une seconde fois : idempotente |
| `supabase/tests/rate_planning_rls.sql` | `RATE_PLANNING_RLS_OK` (non régression) |
| `supabase/tests/recommendation_reproposal.sql` | `RECOMMENDATION_REPROPOSAL_OK` |
| Contre-test : même test SQL sans la migration `20261211150000` | Échec attendu : « A recommendation for this room type, rate plan and date has already been decided » (le défaut corrigé est bien reproduit) |
| Contre-test : index partiel, second insert direct en attente pour une même cellule | Refusé (`unique_violation`) |
| Backtest synthétique `npx tsx scripts/backtest.ts --synthetic` | 252 cellules ; voir les chiffres et leur limite dans `docs/RECOMMENDATION_ENGINE.md` §7.2 |
| CI GitHub, run 48850090239 sur `a447b10` | **Succès** : `validate` (78 tests, tsc, deno check, build, audit) et `sql-migrations` (`RATE_PLANNING_RLS_OK`, `RECOMMENDATION_REPROPOSAL_OK`) |

Non vérifié : génération réelle via l'Edge Function déployée (la route n'a été exercée qu'au travers du moteur pur et de `deno check`), comportement sur le projet Supabase réel, backtest sur données réelles (inexistantes à ce jour). Aucun test n'a été supprimé ni désactivé.

## 5. Import de fichiers et saisie manuelle (11/12/2026)

Exécuté localement le 11/12/2026 sur données **synthétiques** uniquement (`docs/examples/ingestion/`, hôtel fictif « Hôtel Synthétique Démo »). Migration `20261211170000_manual_data_ingestion.sql` **non appliquée** au Supabase réel.

| Contrôle | Résultat |
|---|---|
| `npm test` (après fusion du travail moteur/KPI) | **92/92** réussis, dont 14 tests d'ingestion (`src/domain/manualIngestion.test.ts`) |
| `tsc --noEmit`, `npm run build` | OK |
| Base vierge PostgreSQL 16, toutes migrations | Appliquées sans erreur ; migration d'ingestion rejouée deux fois : idempotente |
| `supabase/tests/manual_data_ingestion_rls.sql` | `MANUAL_INGESTION_RLS_OK` : annulation tardive reste l'état courant, doublons refusés, annulation d'import restaure l'état antérieur, versions de budget, lecteur en lecture seule, isolation entre hôtels, RPC idempotente, inconnu reste NULL, date future et job clos refusés |
| Non-régression SQL | `RATE_PLANNING_RLS_OK`, `RECOMMENDATION_REPROPOSAL_OK` |

### Parcours navigateur (Playwright, PostgREST 12.2.12 + proxy d'authentification local + Vite)

| Parcours | Résultat observé |
|---|---|
| Réservations CSV (7 lignes dont 1 doublon, 1 départ avant arrivée, colonne « Nom client ») | 5 écrites, 1 doublon ignoré, 1 rejetée ; « Nom client » absent de la base, y compris de `raw_payload` |
| Même fichier réimporté | « déjà importé, rien n'a été réécrit » |
| Performance journalière CSV | 4 écrites, 1 rejetée |
| Tarifs concurrents format large | 11 écrites ; « Complet » stocké `sold_out` sans prix ; concurrents inconnus gardés par nom |
| Demande marché JSON, budget mensuel CSV | 3 et 3 écrites |
| Saisie manuelle : 1 jour saisi + « recopier la semaine précédente » | Session enregistrée (2 jours), valeurs relues avec leur provenance |
| Historique : annulation de l'import réservations avec motif | Job `cancelled`, 5 lignes retirées, ligne d'audit `ingestion_job_reverted` ; le fichier est ensuite réimportable |
| Modèle d'import enregistré puis fichier rechargé | Modèle réappliqué automatiquement |
| Erreurs console / HTTP ≥ 400 pendant les parcours | Aucune |

### Défauts trouvés et corrigés pendant ces tests

1. **Portefeuille hôtelier vide après connexion** (défaut préexistant dans `App.tsx`) : la liste des hôtels était chargée une seule fois au démarrage, avec la session anonyme ; après une connexion fraîche, l'écran « Portefeuille hôtelier indisponible » s'affichait jusqu'au rechargement de la page. Corrigé : rechargement quand l'utilisateur change.
2. **Tarifs concurrents au format large proposés comme « performance journalière »** : un intitulé « Hôtel Fictif Delta » était pris pour la colonne des noms de concurrents. Corrigé (`detectWideCompetitorColumns`) et couvert par un test.
3. **Collision de version de migration** avec le travail moteur (`20261211150000` créé deux fois) : la migration d'ingestion est renommée `20261211170000`.

Non vérifié : formats d'export réels Topsys (réservations) et D-EDGE (jamais fournis), comportement sur le projet Supabase réel, interface en rôle lecteur (la RLS lecteur est testée en SQL, pas l'écran). Aucun test n'a été supprimé ni désactivé.


## 6. Données importées branchées sur le moteur et les indicateurs (11/12/2026)

Exécuté localement le 11/12/2026, données **synthétiques** uniquement (tests `src/domain/importedData.test.ts`, hôtel fictif 25 chambres). Aucune migration nouvelle.

| Contrôle | Résultat |
|---|---|
| `npm test` | **111/111** réussis (92 avant + 19 nouveaux) |
| Base vierge PostgreSQL 16, toutes migrations, tests SQL | `RATE_PLANNING_RLS_OK`, `RECOMMENDATION_REPROPOSAL_OK`, `MANUAL_INGESTION_RLS_OK`, `SUPERSEDED_VERSIONS_OK` ; contre-test : sans la migration `20261211190000`, le test échoue (« ancienne proposition non expirée ») |
| Harnais du fil d'audit (PostgREST 12.2.12 + Deno, toutes migrations, auth émulée) sur `a93ed1a` | OK : 3 routes GET, GET events, génération (`generated` 90 = `cells` 90, `dataProvenance` présent), `performance-summary` en RM et en lecteur. A révélé les doublons de version (corrigés par la migration `20261211190000`) et l'absence du réalisé importé dans `performance-summary` (ajouté, bloc `realised`) |
| `tsc --noEmit`, `npm run build` | OK |
| `deno check supabase/functions/revenue-api/index.ts` (Deno 2.9.9) | OK |
| Backtest synthétique (`npx tsx scripts/backtest.ts --synthetic`) | Identique à avant le lot : 252 cellules, 73 hausses (16 justes), 45 baisses (40 justes), 2 nuitées pleines sans hausse, 0 changement de sens |
| Propriété d'équivalence (60 séjours, graine 42, 4 exports, ~20 % d'annulations) | Décisions du moteur identiques entre carnet reconstitué des réservations et carnet compté directement ; inchangées après duplication de la moitié des séjours côté D-EDGE (rapprochés, aucun non retrouvé) |

Ce que couvrent les 19 tests : choix de la source de référence (PMS, D-EDGE seul, deux PMS, source configurée, source future invisible) ; carnet par export, zéro seulement dans la couverture, export postérieur ignoré ; annulation tardive ; typologie non reconnue ; CA réparti par nuit, inconnu si TTC ou autre devise ; dédoublonnage PMS/D-EDGE par référence canal, jamais par numéro interne ; source partielle seule = aucun indicateur ni budget ; taux d'annulation, durée de séjour, délai pondéré, délai inconnu si date de réservation absente ; budget (dernière version, jour, mois complet seulement) ; réalisé importé (nuitées passées seulement, sommes puis ratios, simulation exclue, CA inconnu propagé, budget mensuel sur réalisé) ; tarifs concurrents saisis (dimensions vides comptées, écarts et hors compset exclus) ; demande qualitative non convertie ; une origine de carnet par cellule ; moteur nourri par les réservations avec source dans la preuve ; repli hôtel entier et sa désactivation ; nuitée hors export inconnue et non 0 % ; fusion Lighthouse + saisie par concurrent.

### Défauts corrigés dans ce lot

1. **Les imports ne changeaient aucune recommandation** : nouvelles tables non lues, et performance journalière (niveau hôtel) ignorée par un moteur qui ne lisait que des lignes par typologie.
2. **Routes GET `recommendations-v2`, `recommendations-v2-status`, `historical-import-v2-status` toujours en 404** (placées après la garde POST) : l'écran Pricing annonçait l'Edge Function « non déployée » et n'affichait jamais les recommandations enregistrées. Signalé par le fil d'audit produit (vérifié par lui sur PostgREST local) ; corrigé ici.
3. **Génération en échec sur PostgREST** : jointure `event_occurrences` ambiguë (deux clés étrangères depuis la migration `20261113000400`). Signalé par le fil d'audit ; corrigé en nommant la relation. Le filtre de dates excluait aussi les événements chevauchant le début ou la fin de la période : corrigé.
4. **`generated` comptait les cellules ignorées** (90 « générées » pour 0 enregistrée) : `generated` = enregistrées, `cells` = total.
5. **ADR = 0 sans chambre vendue** dans l'import historique : désormais inconnu.
6. **Doublons de propositions après changement de version du moteur** : migration `20261211190000`.
7. **`performance-summary` ignorait l'historique réalisé importé** (« aucune source » malgré 365 jours importés) : bloc `realised`.

Non vérifié : formats réels Topsys et D-EDGE, projet Supabase réel, et le bloc `realised` contre PostgREST (ajouté après le passage du harnais). Aucun test supprimé ni désactivé.

## 7. Audit produit page par page (11/12/2026)

Exécuté localement sur données **synthétiques** (hôtel « Hôtel Synthétique Démo »), harnais hors dépôt : PostgreSQL 16 + toutes les migrations, PostgREST 12.2.12, Edge Function `revenue-api` du dépôt servie par Deno 2.9.9 (authentification émulée), Vite. Aucun appel au Supabase réel.

| Contrôle | Résultat |
|---|---|
| `npm test` | 111/111 réussis (dont tests du fil moteur) |
| `tsc --noEmit`, `npm run build` | OK |
| Parcours Playwright des 12 écrans, rôle revenue manager | Aucune erreur console, aucune réponse HTTP ≥ 400 |
| Largeur de défilement = largeur d'écran | 12/12 écrans à 1440, 1280 et 390 px (avant : 1610 px à 1440 px sur tous les écrans) |
| Rapports, 30 derniers jours | 693 nuitées / 1 200, TO 57,75 %, ADR 151,85 €, RevPAR 87,69 € : identiques au contrôle SQL et à la réponse API |
| Vacances scolaires, Toussaint 2026 | TO 51,3 %, ADR 140,36 € : identiques au SQL |
| Prévisions | 4 méthodes × 60 dates calculées via `forecasts/baseline` ; rôle lecteur : « Lecture seule », pas de bouton de calcul |
| Fiche hôtel | Formulaire pré-rempli (nom, ville, pays, adresse, 4 étoiles, 40 chambres) |
| API revérifiée après correctifs du fil moteur (`a93ed1a`, `900f1c9`, `9938fa4`) | GET recommandations : 200 ; GET événements : 3 ; génération : 90 enregistrées = 90 cellules ; doublons de version : 90 expirées ; `performance-summary` : réalisé lu |

Non vérifié : Supabase réel, données réelles, tablette écran par écran, lecteur d'écran. Aucun test n'a été supprimé ni désactivé.

## 8. Cockpit RMS et écrans de décision (11/12/2026)

Données synthétiques locales uniquement (harnais décrit au §7). Aucune donnée réelle, aucune migration appliquée.

- `npx tsc --noEmit` : aucune erreur.
- `npm test` : 118 tests, 118 réussis, 0 échec (dont 7 nouveaux dans `src/domain/cockpit.test.ts` : synthèse des décisions, écart concurrent, pickup hôtel, dates à surveiller, pression concurrentielle, fraîcheur, libellés inconnus).
- `npx vite build` : réussi.
- Parcours Playwright (rôle revenue manager et rôle lecteur) : Flowboard, Décisions RM (avec panneau « Pourquoi » déplié), Paramètres onglet moteur, Pricing Intelligent ; aucune erreur console, aucune réponse HTTP ≥ 400, aucun débordement horizontal à 1440 px et 390 px (un débordement à 390 px dû à un libellé `sr-only` hors du conteneur défilant a été trouvé et corrigé).
- Rôle lecteur : aucun bouton de décision, badge « À examiner » à la place.
- Non testé : tablette 768 px, thème sombre écran par écran, validation par lot contre une vraie base Supabase, lecteur d'écran.

## 9. Connectivity Hub, API d'intégration v1, n8n, plancher de prévision (11/12/2026)

Données synthétiques uniquement. Aucune migration ajoutée ni appliquée, Edge Function non déployée, aucune route exécutée contre une vraie base Supabase.

- `npm test` : 159 tests, 159 réussis, 0 échec. Nouveaux : `forecastBaselines.test.ts` (+4, plancher au carnet : relève P10/P50/P90 à l'OTB, plafond 100 %, capacité ou OTB inconnus = pas de plancher), `connectivityHub.test.ts` (14 : validation canonique, données personnelles, empreinte indépendante de l'ordre, priorité des sources, trois réconciliations, fraîcheur, registre sans connecteur au-delà de « simulé »), `apaleoAdapter.test.ts` (4, sur réponses Apaleo fabriquées d'après un client tiers, la doc officielle n'étant pas joignable d'ici), `connectivityApi.contract.test.ts` (11 : rejeu idempotent avec et sans clé, clé vide, 409, 422 sans écriture, `skip_invalid`, `dryRun`, droits, échec d'écriture jamais présenté comme un succès, dérive de la spec OpenAPI), `n8nWorkflows.test.ts` (8).
- `npm run lint` (tsc) : aucune erreur. `npx vite build` : réussi. `deno check supabase/functions/revenue-api/index.ts` (Deno 2.9.9) : réussi.
- Spec `docs/api/flowtym-integration-v1.openapi.json` : validée par Redocly CLI (`lint`, aucune erreur).
- n8n 2.50.9 local (Node 24.24.0, SQLite, hors dépôt) : import des 3 workflows réussi. Workflow 01 publié, serveur démarré : sans en-tête d'accès → 403 ; avec en-tête, 1 500 lignes `market_demand` → 2 envois de 1 000 et 500 au faux FLOWTYM, jeton demandé une fois, en-têtes `Authorization: Bearer`, `X-Flowtym-Client: n8n`, `Idempotency-Key` `essai-local-01-market_demand-0` puis `-1`, options réduites à `dryRun` (une option non prévue a été écartée), réponse 200 avec le résultat des deux lots ; jeu de données inconnu → 500 « Error in workflow ». Workflow 03 exécuté (copie avec un déclencheur de test) : jeton, `GET connectivity-status`, un seul flux en retard sur deux → un courriel reçu par le faux SMTP avec la bonne ligne. Défaut trouvé et corrigé : n8n ajoutait sa signature publicitaire au courriel d'alerte (`appendAttribution: false`).
- Non testé : workflow 02 (IMAP), API v1 contre PostgREST et la vraie RPC `ingest_normalized_rows`, adaptateur Apaleo en sandbox, plancher de prévision sur la route déployée.


## 10. Sécurité et isolation multi-hôtels, phase 17 (11/12/2026)

Base PostgreSQL 16 locale jetable (fondation + 31 migrations), données synthétiques. Rien n'a été exécuté contre la base Supabase réelle. Détail des constats : `docs/SECURITY_AUDIT.md`.

- Émulation Supabase rendue plus fidèle : `supabase_auth_shim.sql` accorde désormais aussi à `anon` les droits par défaut sur `public`, comme Supabase. Les quatre tests SQL existants restent verts avec ce changement.
- `supabase/tests/multi_hotel_isolation.sql` (scénario 25), ajouté à `run_sql_tests.sh` : **réussi** (`MULTI_HOTEL_ISOLATION_OK`). 287 contrôles de lecture table × utilisateur (7 profils, 2 organisations, 3 hôtels, toutes les tables et vues portant `hotel_id`), écritures croisées, rôle `integration` (16 contrôles), intégrité des décisions, secrets en clair, limitation de débit (121e job refusé), `anon` refusé sur 41 tables.
- Contre-épreuve sur la base **sans** la migration `20261211230000` : un revenue manager de l'organisation B lit le journal des décisions de l'hôtel A1 (tarif et motif), y insère une fausse décision ; `anon` lit, modifie et supprime ce journal. Avec la migration : 0 ligne lue, insertion refusée.
- Migration `20261211230000` rejouée deux fois de suite sans erreur (idempotente). Déclencheur Auth redéfini testé : un nouveau compte reçoit `analyst`.
- `scripts/security/live_security_check.sql` exécuté sur la base locale corrigée : aucune anomalie.
- `npm test` : 161 tests, 161 réussis (+2 : rôle `integration` sur l'API v1, 429). `npm run lint` : aucune erreur. `deno check` (Deno 2.9.9) : réussi. `npx vite build` : réussi. Spec OpenAPI régénérée (429 sur le dépôt, 403 sur la réconciliation).
- Non testé : Edge Function contre PostgREST avec un compte `integration`, en-têtes `vercel.json` sur une preview, base réelle.

## 11. Veille événementielle et intelligence de marché, phase 14 (11/12/2026)

Données synthétiques uniquement ; rien n'a été exécuté contre la base Supabase réelle. Exécuté après fusion avec le lot sécurité (`3a602b6`).

- `npm test` : 178 tests, 178 réussis (dont 17 dans `src/domain/eventIntelligence.test.ts` : calendrier officiel, ponts et veilles, signal événement, exclusions, veille périmée, intégration moteur, validation des propositions, tension de marché).
- `npm run lint` (tsc) : aucune erreur. `npx vite build` : réussi. `deno check supabase/functions/revenue-api/index.ts` : réussi.
- Suite SQL locale (PostgreSQL 16, fondation + migrations dont `20261211213000` et `20261211230000`) : `RATE_PLANNING_RLS_OK`, `RECOMMENDATION_REPROPOSAL_OK`, `MANUAL_INGESTION_RLS_OK`, `SUPERSEDED_VERSIONS_OK`, `EVENT_SUGGESTION_PUBLICATION_OK`, `MULTI_HOTEL_ISOLATION_OK`.
- Défaut trouvé par le test SQL et corrigé : une proposition sans preuve était publiée (`jsonb_typeof(NULL)` renvoie NULL).
- Backtest synthétique (`npx tsx scripts/backtest.ts --synthetic`) avant / après le signal v3.2 : identique (252 cellules ; hausses 73 dont 16 justes, baisses 45 dont 40 justes, 2 fortes demandes manquées, 0 inversion). Les événements synthétiques ont des scores de 80 à 95 : ce backtest ne teste pas le cas des événements faibles, couvert par les tests unitaires.
- Non testé : parcours navigateur de la file de validation et du formulaire de proposition, Edge Function contre PostgREST, base réelle.


## 12. Campagne finale, 25 scénarios obligatoires et performance, phases 16 et 18 (11/12/2026)

Environnement : conteneur Linux, Node 22.23.5, Deno 2.9.9, PostgreSQL 16 local jetable. Données synthétiques uniquement ; rien n'a été exécuté contre la base Supabase réelle ni contre une Edge Function déployée.

### 12.1 Référence avant modification (commit `64d3afc`), reproduite

| Contrôle | Résultat |
|---|---|
| `npm test` | 178/178 (identique au §11) |
| `npm run lint` | 0 erreur |
| `npx vite build` | OK |
| `deno check supabase/functions/revenue-api/index.ts` | OK |
| `supabase/tests/local/run_sql_tests.sh` | 6/6 : `RATE_PLANNING_RLS_OK`, `RECOMMENDATION_REPROPOSAL_OK`, `MANUAL_INGESTION_RLS_OK`, `SUPERSEDED_VERSIONS_OK`, `EVENT_SUGGESTION_PUBLICATION_OK`, `MULTI_HOTEL_ISOLATION_OK` |
| CI GitHub run 48869860308 sur `64d3afc` | Succès |

Affirmations des documents précédents **non reproductibles ici** : l'import Lighthouse « testé sur le vrai fichier » (`LIGHTHOUSE_INTEGRATION.md`) et les parcours navigateur des §3 à §8 (le harnais complet PostgREST + Deno + Vite était hors dépôt et n'existe plus dans ce conteneur). Ils ne sont pas contredits, seulement non revérifiés.

### 12.2 Après ce lot

| Contrôle | Résultat |
|---|---|
| `npm test` | **203/203** (178 + 25 scénarios) |
| `npm run lint`, `npx vite build`, `deno check` | OK |
| Suite SQL locale | 6/6 |
| Backtest synthétique | Inchangé : 252 cellules, hausses 73 (16 justes), baisses 45 (40 justes), 2 fortes demandes manquées, 0 inversion |
| Spec OpenAPI régénérée | Identique (test de dérive vert) |

### 12.3 Les 25 scénarios

Fichier : `src/domain/mandatoryScenarios.test.ts` (un test par scénario, `S01` à `S25`). Résultat : **25/25**, après correction de deux défauts trouvés par ces tests (§12.4).

| # | Scénario | Preuve exécutée | Couverture complémentaire |
|---|---|---|---|
| 1 | Hôtel complet | Aucune baisse, hausse ≤ variation maximale, 0 chambre restante | backtest synthétique |
| 2 | Faible occupation | Baisse, plancher respecté | `pricingEngine.test.ts` |
| 3 | Sans historique | Maintien explicite, pickup inconnu, manques listés | `forecastBaselines.test.ts` |
| 4 | Forte demande | Niveau exceptionnel, hausse plafonnée et signalée | `pricingEngine.test.ts` |
| 5 | Annulations massives | Pickup J-1 = -15, aucune hausse | `kpi.test.ts` |
| 6 | Hausse rapide des concurrents | +45 % chez les concurrents visible mais **aucune hausse sans demande propre** | — |
| 7 | Baisse soudaine de la demande | Baisse, indice marché dans la preuve | — |
| 8 | Événement exceptionnel | Score et tarif supérieurs avec l'événement | `eventIntelligence.test.ts` (exclusions) |
| 9 | Données de marché indisponibles | Moteur sur occupation et pickup, manques nommés, rien à zéro | `roomTypeRecommendationEngine.test.ts` |
| 10 | PMS déconnecté | Tarif périmé : aucune proposition ; carnet périmé : occupation inconnue ; flux « late », dernier succès conservé | `connectivityHub.test.ts` |
| 11 | D-EDGE indisponible | PMS reste la référence ; D-EDGE seul = source partielle ; flux sans succès non déclaré | `importedData.test.ts` |
| 12 | Lighthouse indisponible | Tarifs périmés écartés ; saisie manuelle fraîche reprise, source tracée | `importedData.test.ts` |
| 13 | Import manuel de secours | Saisie récente prioritaire sur export PMS périmé, jamais sur un export frais | `connectivityHub.test.ts` |
| 14 | Même réservation reçue plusieurs fois | Comptée une fois | `connectivityApi.contract.test.ts` (rejeu idempotent) |
| 15 | Modification d'une réservation | Nuitée déplacée | **défaut corrigé** (§12.4) |
| 16 | Annulation après modification | 0 sur l'ancienne et la nouvelle date | **défaut corrigé** (§12.4) |
| 17 | Événements dans le désordre | Carnet identique pour 3 ordres d'arrivée | `importedData.test.ts` |
| 18 | Réconciliation après panne | Écart saisie/PMS signalé (-6), PMS frais repris, saisie non écrasée | `connectivityHub.test.ts` |
| 19 | Plusieurs hôtels, PMS différents | Une source de référence par hôtel ; deux PMS dans un hôtel exigent un choix explicite | — |
| 20 | Données incomplètes ou incohérentes | Rejet avant écriture, CA absent jamais 0, capacités incohérentes = maintien | `manualIngestion.test.ts` |
| 21 | Persistance après déconnexion d'une source | Dernière donnée valide utilisée avec son horodatage | `manual_data_ingestion_rls.sql` |
| 22 | J-1, J-3, J-7 | Différences de photos horodatées ; photo manquante = inconnu | `kpi.test.ts`, `revenueMetrics.test.ts` |
| 23 | Cohérence entre catégories | Aucune inversion de hiérarchie | **défaut corrigé** (§12.4) |
| 24 | Réservation PMS + D-EDGE | Comptée une fois, rapprochée par la référence canal | `importedData.test.ts` (propriété sur 60 séjours) |
| 25 | Isolation entre deux hôtels | Le test vérifie que la preuve SQL est branchée (suite locale + CI) | `multi_hotel_isolation.sql` : 287 contrôles, 6/6 au vert |

Interprétation retenue pour le scénario 21 : persistance des données quand une **source** se déconnecte. La persistance après **déconnexion de l'utilisateur** n'a pas de test dédié : tout l'état métier est en base (aucun `localStorage` dans les écrans du socle), mais le parcours navigateur n'a pas été rejoué dans ce lot.

### 12.4 Défauts trouvés et corrigés

1. **Hiérarchie entre typologies non protégée** (brief §7.5). Chaque typologie était recommandée avec ses propres signaux : une Standard presque complète relevée à 115 € pouvait passer au-dessus d'une Supérieure vide baissée à 104,50 €. Moteur `pricing_v3_3_room_type` : une proposition qui inverserait l'ordre actuel des tarifs d'une nuit est maintenue au tarif actuel avec le code `HOLD_ROOM_TYPE_ORDER`, l'explication et la proposition initiale dans la preuve ; le moteur ne fabrique pas de compromis.
2. **Réservation fantôme après une modification.** La couverture d'un export était déduite des séjours qu'il contient : une nuitée vidée par une modification ou un déplacement restait hors couverture et le moteur relisait l'export précédent, qui comptait encore la réservation. Les anciennes nuitées d'une réservation modifiée sont désormais couvertes par l'export qui rapporte la modification.

### 12.5 Performance (phase 16)

Commandes : `npx tsx scripts/perf/computeBench.ts` (médiane de 5 exécutions) et `node scripts/perf/planningGridBench.mjs` (vrai composant `RatePlanningGrid`, Chromium sans écran, médiane de 3 chargements, 1440 × 900).

| Calcul | Avant | Après |
|---|---|---|
| Moteur, 90 nuits × 4 typologies × 10 concurrents | 10,9 ms | — |
| Moteur, 365 × 4 × 10 | 39,4 ms | — |
| Moteur, 365 × 8 × 15 (2 920 cellules) | 82,4 ms | — |
| Carnet reconstruit, 2 000 réservations × 7 exports | 70,6 ms | 39,5 ms |
| Carnet reconstruit, 8 000 réservations × 30 exports (125 281 lignes) | **2 550,9 ms** | **588,6 ms** |
| Grille du planning, 365 × 5 × 4 (7 300 cellules) | 3,7 ms | — |

Le premier chiffre à 2,55 s dépassait la limite de 2 s de CPU d'une Edge Function Supabase (https://supabase.com/docs/guides/functions/limits, consulté le 11/12/2026). Correctif : états des réservations tenus à jour en un seul passage chronologique au lieu d'être recalculés à chaque export, nuitées mises en cache ; résultats identiques (203/203).

| Rendu du planning | Cellules | Premier affichage | Nœuds DOM | Clic → affichage suivant* |
|---|---:|---:|---:|---:|
| 60 nuits × 5 typologies (horizon maximal de l'interface) | 1 200 | 75 ms | 4 633 | 65 ms |
| 180 × 5 | 3 600 | 111 ms | 13 513 | 91 ms |
| 365 × 5 | 7 300 | 186 ms | 27 203 | 114 ms |
| 365 × 10 | 14 600 | 398 ms | 52 893 | 176 ms |

\* Inclut l'aller-retour de Playwright ; c'est un majorant.

Taille du build (`npx vite build`, SheetJS 0.18.5 en local, 0.20.3 en CI) : JS initial 302 kB (92,7 kB gzip), CSS 155 kB (21 kB gzip), 101 morceaux JS pour 2 970 kB au total (870 kB gzip), tous les écrans en chargement différé. Plus gros morceaux différés : module d'analyse Lighthouse 445 kB (SheetJS), plugin PDF 429 kB, graphiques Recharts 419 kB.

Non mesuré : temps de chargement réel des données (PostgREST/Supabase), Core Web Vitals sur un déploiement, consommation mémoire de l'Edge Function, charge concurrente.

### 12.6 Limites de volume constatées à la lecture du code (non corrigées)

- Génération : 10 000 observations de réservations au plus pour la période (HTTP 413 au-delà) et tout l'historique des exports est relu. Bloquant pour des exports quotidiens (`GO_NO_GO.md`, B1).
- Planning : toutes les observations PMS de la période sont chargées (pas seulement la dernière par cellule).

## 13. Plafond de lecture des réservations (B1) et troncatures silencieuses (12/12/2026)

Environnement : conteneur Linux, Node 22.23.5, Deno 2.9.9, PostgreSQL 16 local jetable, SheetJS 0.18.5 en local (0.20.3 en CI : `cdn.sheetjs.com` est bloqué dans ce conteneur). **Données synthétiques uniquement** (`src/domain/syntheticReservationHistory.ts`, identifiants `SYNTH-`). Rien n'a été exécuté contre le Supabase réel ni contre une Edge Function déployée ; aucune requête n'est passée par un vrai PostgREST.

### 13.1 Constat

Le plafond réel n'était pas de 10 000 lignes mais de **1 000, sans erreur**. Supabase coupe chaque réponse PostgREST au réglage « Max rows » du projet, 1 000 par défaut ([documentation `select`](https://supabase.com/docs/reference/javascript/select), confirmé par [supabase/discussions#3765](https://github.com/orgs/supabase/discussions/3765)). Un `.limit(10000)` renvoyait donc 1 000 lignes et le contrôle `rows.length >= 10000` (HTTP 413) ne se déclenchait jamais. Le réglage du projet réel n'a pas pu être vérifié d'ici (voir `MISSION_TRACKING.md`, actions humaines).

Lectures concernées (toutes corrigées dans ce lot) :

| Lecture | Avant | Effet silencieux |
|---|---|---|
| Réservations importées (génération, prévision, `performance-summary`, rapprochement `/v1`) | `.limit(10000)`, et en plus toutes les réobservations de chaque export | Observations les plus anciennes perdues ; en prévision, une lecture en échec retombait sur les photos importées sans le dire |
| Sources de la génération (tarifs, inventaire, carnet, concurrents, marché, décisions, impacts d'événements) | `.limit(10000)` / sans borne | Observations perdues au-delà de 1 000 |
| `GET recommendations-v2` | `.limit(5001)` avec `truncated: rows.length > 5000` | 6 typologies × 180 jours = 1 080 lignes : coupé à 1 000 avec `truncated: false` |
| `GET recommendations`, `GET forecasts`, élasticité d'expérience | sans borne | coupés à 1 000 |
| Prévision et backtest : historique journalier 3 ans, courbes de demande | `.limit(5000)` à `.limit(20000)` | 1 095 nuits d'historique : les plus anciennes perdues |
| Historique pour l'impact d'un événement | `.limit(5000)` trié par date croissante | les nuits les **plus récentes** perdues |
| Grille de saisie manuelle (inventaire, carnet, concurrents, demande) | `.limit(5000)` / `.limit(10000)` | une valeur saisie une fois (ex. parc total) disparaissait après quelques dizaines d'exports |
| Écran Historique (rechargement), écran Prévisions (carnet) | `.limit(5000)` | coupés à 1 000 |
| Rapport d'anomalies retéléchargé depuis l'historique des imports | 500 premières anomalies conservées, sans le dire | libellé corrigé (« 500 premières sur N ») |

Défaut supplémentaire trouvé en chemin : la lecture ne prenait que les observations dont le séjour touche la période. Une réservation **déplacée hors de la période** restait donc comptée à ses anciennes dates (réservation fantôme). Corrigé : toutes les observations d'une réservation qui a touché la période sont prises.

Défaut supplémentaire trouvé par le test de volume : le CA reconstitué arrondi au centime dépendait de l'ordre de lecture des lignes (écarts de 0,01 €). Corrigé : sommation dans un ordre fixe (clé de réservation).

### 13.2 Correctif

- Migration **`20261212090000_reservation_engine_window.sql`** (additive : une fonction, un index ; non appliquée au Supabase réel) : `reservation_events_engine_window(hotel, début, fin, asOf, since)` renvoie **une seule valeur jsonb** (non soumise au plafond de lignes) : état de chaque réservation juste avant `since`, seules observations qui changent quelque chose ensuite, couverture de chaque export, statistiques par source, effectifs de contrôle. `security invoker` : la RLS s'applique.
- `_shared/reservationWindow.ts` : appel, validation des effectifs (incohérence = erreur, jamais résultat partiel), voie de repli paginée si la migration n'est pas appliquée (signalée par `mode`), même compactage en TypeScript.
- `_shared/pagedRead.ts` (`readAllPages`) : pagination `.range()` qui avance du nombre de lignes reçues (robuste à un plafond serveur plus bas que la page), tri total terminé par `id`, dédoublonnage par `id`, plafond **explicite** (200 000 lignes par source, 50 000 pour l'historique) au-delà duquel la route répond 413 avec la source nommée. Utilisé par toutes les lectures du tableau ci-dessus, côté Edge Function et côté navigateur.
- `deriveReservationSnapshots` et `buildReservationSourceReport` acceptent la couverture des exports et les statistiques calculées en base.

### 13.3 Résultats

| Contrôle | Résultat |
|---|---|
| `npm test` | **218/218** (203 + 15) |
| `npm run lint`, `npx vite build`, `deno check supabase/functions/revenue-api/index.ts` | OK |
| Suite SQL locale (`run_sql_tests.sh`) | **7/7** : les 6 précédents + `RESERVATION_ENGINE_WINDOW_OK` (compactage, déplacement hors période, couverture, état courant, `asOf`, RLS inter-organisation, `anon` refusé) |
| `pagedRead.test.ts` (5 tests) | `.limit(10000)` sous plafond de 1 000 → 1 000 lignes sans erreur (constat) ; `readAllPages` lit 25 000 lignes sous des plafonds serveur de 1 000, 500 et 137 ; insertion concurrente : ni perte ni doublon ; au-delà du plafond : `truncated`, aucune ligne rendue |
| `reservationWindow.test.ts` (8 tests) | 128 893 observations (4 000 réservations × 30 exports) : carnet reconstitué **identique** sur l'historique brut et la fenêtre compacte (tout l'historique et fenêtre pickup), rapport de sources et indicateurs identiques, fantôme de déplacement corrigé, réponse SQL incohérente refusée, voie de repli complète sous plafond de 1 000 |
| `importVolume.test.ts` (2 tests) | Excel synthétique de **60 000 réservations** : 60 000 lignes lues, 60 000 enregistrements contrôlés, 60 lots de 1 000 envoyés à la RPC (tous ≤ 5 000), job « completed » avec 60 000 écrites ; génération 3,4 s, lecture 2,0 s, contrôle 0,5 s, écriture simulée 0,3 s. Fichier de 100 001 lignes : refus explicite |

Volume contre PostgreSQL (`scripts/perf/reservationWindowVolume.ts`, horizon 180 jours = maximum du moteur, sorties copiées telles quelles) :

| Historique synthétique | Ancienne lecture devait lire | Appel | Fonction SQL | Réponse | Observations transmises | Carnet |
|---|---|---|---|---|---|---|
| 6 000 résas × 30 exports (193 554 obs.) | 150 377 | fenêtre pickup | 854 ms | 4,08 Mo | 6 563 (5 464 états + 1 099 changements) | 2 264 lignes identiques |
| | | tout l'historique | 892 ms | 5,23 Mo | 8 425 | 7 643 lignes identiques |
| | | état courant (indicateurs) | 919 ms | — | 5 636 | indicateurs identiques |
| 6 000 résas × 90 exports (480 527 obs.) | 251 990 | fenêtre pickup | 1 539 ms | 2,87 Mo | 4 591 | 5 420 lignes identiques |
| | | tout l'historique | 1 610 ms | 5,40 Mo | 8 648 | 50 634 lignes identiques |
| | | état courant | 1 545 ms | — | 4 042 | indicateurs identiques |

### 13.4 Ce qui reste (honnêtement)

- **Le stockage croît toujours en réservations × exports** : chaque export complet réinsère chaque réservation. La fonction lit ce volume côté base (≈ 0,85 s pour 154 000 observations parcourues, ≈ 1,5 s pour 275 000, croissance linéaire) mais ne le transmet plus. Projection non mesurée : un an d'exports quotidiens « toutes réservations » atteindrait plusieurs millions de lignes par hôtel et plusieurs secondes par appel. Mesure à prendre côté exploitation : export quotidien limité aux séjours à venir et aux réservations modifiées récemment ; l'historique complet n'est importé qu'une fois. Le dédoublonnage à l'import (ne pas réécrire une réservation inchangée) est le correctif de fond, mais il casse l'import de fichiers dans le désordre et l'annulation d'import tels qu'ils sont conçus : chantier à part, à faire sur de vrais exports.
- Temps mesurés en local (PostgreSQL 16, `work_mem` 4 Mo, conteneur partagé) : pas sur Supabase.
- Le comportement du plafond PostgREST est reproduit par un faux client, pas mesuré sur un vrai PostgREST.
- Lighthouse : l'import refuse toujours au-delà de 10 000 observations par extraction ; c'est un refus explicite, pas une troncature.

## 14. Premiers exports réels D-EDGE et Lighthouse (11/12/2026)

Environnement : conteneur Linux, Node 22.23.5, SheetJS 0.18.5 en local (0.20.3 en CI). Fichiers réels lus **en local uniquement**, jamais versionnés ; rien n'a été écrit sur le Supabase réel. Agrégats et constats : `docs/REAL_EXPORTS_VALIDATION.md`.

| Vérification | Avant | Après |
|---|---|---|
| Export D-EDGE dans l'import générique (Paris) | 1 / 1 616 lignes acceptées, 1 572 « numéro manquant », 43 contradictions | 1 616 / 1 616, 0 anomalie |
| Dates D-EDGE (Paris, UTC, New York) | arrivée la plus tôt lue le 10/12 à Paris (fichier : 11/12) | identiques au fichier dans les trois fuseaux |
| Lighthouse : date de la première nuit | 10/12 « Jeudi » à Paris (fichier : vendredi 11/12) | 11/12 « Vendredi » dans les trois fuseaux |
| Lighthouse : évolution J-1 de l'hôtel, 11/12 | 207 (le tarif) | −32 (fichier : −32) |
| Lighthouse : tarif de l'hôtel les nuits « LOS2 » | 2 € | aucun tarif |
| Moteur, carnet > capacité (essai à blanc, 30 nuits) | 14 baisses de 5 % sur des nuits « surréservées » | maintien, motif `otb_exceeds_capacity` |

Nouveaux tests (fixtures synthétiques, structure exacte des fichiers réels, fuseau forcé à Paris avant le chargement de SheetJS) : `src/domain/realExportFormats.test.ts` (5), `mandatoryScenarios.test.ts` S20-bis, `importedData.test.ts` (nuits au-delà de la capacité). Chaque nouveau test a été vérifié en échec sur le code antérieur. Suite complète : **225/225** (UTC et Europe/Paris), `tsc --noEmit` sans erreur ; CI verte sur `3475683` avec SheetJS 0.20.3 (un premier passage rouge sur `3c6d161` : la 0.20 réinterprète les objets Date, d’où des dates stockées en chaînes ISO).

Non fait : backtest (aucune nuit passée dans l'export, aucun réalisé) ; import réel dans une base (migrations non appliquées) ; vérification avec SheetJS 0.20.3 en local (CI uniquement).

## 15. Carnet attendu (11/12/2026)

Environnement : identique au §14. Fichier réel lu en local uniquement ; rien n'a été écrit sur le Supabase réel.

- `src/domain/expectedOnTheBooks.test.ts` : 8 tests sur jeu fictif (survie par tranche, censure, repli tous canaux, prorata, tranche non estimée, brut/attendu par nuit, avertissements, annulation sans date, périmètre). Tous passent.
- Suite complète : **233/233**, `tsc --noEmit` sans erreur. `deno check` de la route : en CI seulement (Deno absent du conteneur).
- Rendu du panneau (React, rendu serveur local sur l'export réel) : s'affiche sans erreur ; aucun test navigateur.
- Passage sur l'export réel : chiffres agrégés dans `docs/EXPECTED_ON_THE_BOOKS.md` §3. Aucune validation : pas de nuit passée, donc pas de backtest. La prévision des nuits du 15 au 24/12 y est consignée pour un contrôle hors échantillon.
- Rapport Topsys PDF (11/12) : lecture locale ponctuelle par coordonnées, chambres typées occupées = 45 − « Libres » sur 28 nuits sur 28. Aucun code produit, aucun test : ce n'est pas un import.

## 16. Durcissement du moteur `pricing_v3_5_room_type` (12/12/2026)

Données : uniquement synthétiques (générateur à graine fixe). Détail des constats : `RECOMMENDATION_ENGINE.md` §0.

| Fichier | Tests | Ce qui est vérifié |
|---|---:|---|
| `src/domain/pricingEngineProperties.test.ts` | 18 | monotonie (occupation, tarifs concurrents, demande marché), plancher/plafond/variation, variation journalière entre deux calculs, source absente = neutre, source périmée = absente, indépendance à l'ordre des lignes, hiérarchie des typologies (250 cas), absence d'inversion de sens sur 20 jours, avertissements de paramétrage, garde-fou carnet attendu jamais plus agressif (500 cas), source différente non appliquée, pas de baisse sous le marché sans marché faible, familles de sources, délai en jour local, déclaration `knowledge` |
| `src/domain/restrictionAdvisor.test.ts` | 7 | intervalle de Wilson, profil 7 nuits et plus détecté et chiffré, population jugée, aucune proposition sans différence significative, petit échantillon, canal jamais proposé à la fermeture |
| `src/domain/calibration.test.ts` | 4 | carnet reconstitué à un instant passé, courbe de montée en charge (médiane, monotonie, échelle, avertissements), pas de nuit future, fichiers de backtest |
| `src/domain/tariffRules.test.ts` | +2 | NRF strictement sous le flexible ou refusé (2 000 cas), tarif dérivé croissant avec la référence |
| `src/domain/pricingEngine.test.ts`, `mandatoryScenarios.test.ts` | modifiés | contributions = score brut ; score effectif réduit par la couverture ; S09 : carnet seul = une famille, maintien expliqué, `minimum_sources: 1` pour piloter sur le carnet |

Exécution locale (12/12/2026, `npx tsx --test src/domain/*.test.ts`) : 256 tests, 238 réussis, 18 en échec. Les 18 échecs sont **tous** les tests qui chargent la bibliothèque Excel `xlsx` (importVolume, lighthouseImport, manualIngestion, pmsPlanningImport, realExportFormats, flowtymImportModel) : le paquet est servi par `cdn.sheetjs.com`, inaccessible depuis l'environnement de développement de ce lot ; aucun de ces fichiers n'est touché par le lot. La CI GitHub (qui installe `xlsx`) fait foi pour eux. **CI GitHub verte sur `11293c6`** (run 48904390689 : jobs `validate` — `npm test` complet avec `xlsx`, `tsc`, `deno check` de l'Edge Function, build — et `sql-migrations`). Tous les tests du moteur, des KPI, du backtest, des scénarios obligatoires, du planning et du cockpit passent.

Backtest synthétique (`npx tsx scripts/backtest.ts --synthetic`), avant → après : hausses 73 → 62 (réussite 21,9 % → 24,2 %), baisses 45 → 36 (88,9 % → 97,2 %), nuits ≥ 85 % sans hausse 2 → 3, variation absolue moyenne 2,87 % → 2,26 %, inversions 0 → 0, maintiens pour données insuffisantes 0 → 2. Jeu en partie circulaire : aucune conclusion sur un marché réel.

Non testé : la route Edge Function avec le carnet attendu (pas de Deno ni de base locale dans ce lot ; `deno check` en CI), l'affichage des propositions de restriction et de `knowledge` dans le navigateur.
