# FLOWTYM RMS — Phase 1 : cartographie des branches et récupération Google AI Studio

Date : 11 décembre 2026
Branche de travail créée : `feat/flowtym-rms-next-generation`
Socle : `integration/google-ai-studio-consolidation` @ `a849c3c` (identique à `feat/rms-data-inventory-hybrid-ingestion`)

Ce document est la trace de la consolidation. Il dit ce qui a été comparé, ce qui a été retenu, ce qui a été écarté et pourquoi. Aucune branche n'a été supprimée, aucune fusion dans `main`, aucun force push, aucune migration lancée sur une base Supabase.

## 1. Constat général

Le dépôt ne contient pas une histoire linéaire mais **trois lignées divergentes** depuis le commit `5c6a0af` (12/11/2026), plus une branche isolée :

| Lignée | Branches | Nature du travail | Architecture |
|---|---|---|---|
| A. Chaîne « socle sécurisé » | `feat/supabase-auth-protected-app` → `feat/hoptym-revenue-backend` (= `feat/revenue-ui-api-integration`) → `feat/google-ai-studio-recovery` → `feat/rms-integral-cto-rebuild` → `feat/rms-data-inventory-hybrid-ingestion` (= `integration/google-ai-studio-consolidation`) | Authentification Supabase, Edge Function `revenue-api`, 26 migrations versionnées, tests SQL RLS, moteur de recommandation par catégorie, imports Lighthouse et planning PMS idempotents, suppression des données de démonstration | Vite SPA + Supabase (RLS, RPC, Edge Function JWT) |
| B. `main` (Google AI Studio) | `main`, et partiellement `feat/hoptym-data-connectivity-foundation` | Trois très gros commits AI Studio après le 13/11 : `8b686eb` (+15 k lignes), `07c343c` (+30 k), `b1f38ad` (+23 k). Planning tarifaire, centre de configuration tarifaire, connecteurs, inventaire éditable, référentiel de tarifs concurrents | Serveur Express `server.ts` + écriture directe navigateur → Supabase + `localStorage`/fichier disque |
| C. UI branchée sur l'API | `feat/hoptym-revenue-ui-integration` | 107 commits : composants `Revenue*Workspace` parallèles aux vues AI Studio, branchés sur `revenue-api` | Même backend que A, UI dupliquée |
| D. Skill | `feat/flowtym-revenue-intelligence-skill` | 1 commit : skill Claude Code | Sans impact applicatif |

PR ouvertes (aucune fusionnée) : #1 skill → main, #2 auth → main, #3 backend → auth, #4 ui-integration → backend, #5 main → revenue-ui-api-integration, #6 recovery → revenue-ui-api-integration, #7 data-foundation → main, #8 cto-rebuild → revenue-ui-api-integration.

## 2. Cartographie détaillée

| Branche | Tip | Date | Commits hors `main` | Retard sur `main` | Contenue dans le socle ? |
|---|---|---|---:|---:|---|
| `main` | `b1f38ad` | 21/11 | — | — | Non : 26 commits AI Studio absents du socle |
| `feat/supabase-auth-protected-app` | `9f41b05` | 13/11 | 4 | 26 | Oui |
| `feat/hoptym-revenue-backend` | `054f347` | 13/11 | 157 | 26 | Oui |
| `feat/revenue-ui-api-integration` | `054f347` | 13/11 | 157 | 26 | Oui (même commit que backend) |
| `feat/google-ai-studio-recovery` | `bb52a39` | 14/11 | 280 | 26 | Oui |
| `feat/rms-integral-cto-rebuild` | `ba67f7e` | 15/11 | 410 | 26 | Oui |
| `feat/rms-data-inventory-hybrid-ingestion` | `a849c3c` | 15/11 | 411 | 26 | Socle |
| `integration/google-ai-studio-consolidation` | `a849c3c` | 15/11 | 411 | 26 | Socle (même commit) |
| `feat/hoptym-revenue-ui-integration` | `866f0d5` | 13/11 | 264 | 26 | Non : 107 commits propres |
| `feat/hoptym-data-connectivity-foundation` | `c8d521d` | 14/11 | 94 | 3 | Non : 117 commits propres (dont 26 de `main`) |
| `feat/flowtym-revenue-intelligence-skill` | `382919e` | 13/11 | 1 | 26 | Oui (fichier `SKILL.md` identique) |

Tous les commits portent le même auteur ; l'origine AI Studio se reconnaît aux messages génériques (« feat: implement core services and add testing setup ») et à la taille des commits.

## 3. Choix du socle et justification

**Retenu : lignée A, tip `a849c3c`.** Ce n'est ni la branche la plus récente (`main`, 21/11) ni la plus volumineuse. Raisons vérifiées :

1. **Isolation multi-hôtels.** Le socle passe par une Edge Function `revenue-api` avec `verify_jwt = true`, un client Supabase au nom de l'utilisateur et des politiques RLS `flowtym_private.can_access_hotel` / `can_manage_hotel`, avec tests SQL (`supabase/tests/revenue_backend_rls.sql`). `main` expose au contraire **32 routes Express sans aucune authentification** qui utilisent la clé `SUPABASE_SERVICE_ROLE_KEY` côté serveur : n'importe quel appelant peut lire ou écrire les données de n'importe quel hôtel en passant un `hotelId`.
2. **RLS de `main` non conforme.** Les migrations AI Studio (`src/supabase/migrations/00…10`) contiennent 18 politiques `USING (true)`, dont `03_rate_configuration_center.sql` qui donne `FOR ALL TO authenticated USING (true) WITH CHECK (true)` sur toutes les tables de configuration tarifaire.
3. **Schéma parallèle jamais aligné.** Le code AI Studio de `main` lit et écrit 27 tables qui n'existent pas dans les migrations du socle (`rate_calendar_cells`, `rate_sync_operations`, `rate_plan_relations`, `daily_inventory_states`, `hotel_rms_configs`, `user_hotel_access`…). Ses migrations sont rangées dans `src/supabase/migrations`, que la CLI Supabase n'applique pas. L'audit live du 15/11 (dans `RMS_INTEGRAL_CTO_AUDIT.md`) comptait 24 migrations appliquées, celles du socle. En pratique, les écrans AI Studio retombent donc sur `localStorage` ou sur un fichier disque du serveur Express.
4. **Fausse connectivité dans `main`.** `POST /api/rate-planning/push` « transmet » des tarifs à un registre en mémoire avec une latence artificielle de 120 ms et un ACK fabriqué ; le coffre de secrets utilise par défaut la clé `flowtym-dev-vault-key-change-in-production-v1` ; l'acteur par défaut est codé en dur. Sur Vercel (framework Vite), `server.ts` n'est de toute façon pas exécuté : ces routes n'existent pas en preview.
5. **Fiabilité.** Socle : 30/30 tests métier, `tsc` sans erreur, build OK. `main` : `npm install` échoue (conflit de dépendances `esbuild`/`vite`), il faut `bun` ; sa propre recette tarifaire `scripts/run-tariff-tests.ts` donne **13/20** et n'est branchée ni sur `npm test` ni sur une CI (voir `TEST_REPORT.md`).
6. **Sécurité des dépendances.** Socle : SheetJS 0.20.3 vérifié en CI. `main` : `xlsx` 0.18.5, version affectée par des vulnérabilités publiées (prototype pollution, ReDoS).

Ce que `main` fait mieux et qu'il faut récupérer : la profondeur fonctionnelle et visuelle du **planning tarifaire** (onglet `planning` absent du socle), le **centre de configuration tarifaire** (plans dérivés, FLEX/NRF, arrondis, petit-déjeuner, détection de dépendances circulaires), l'**édition inline de l'inventaire**, le **mapping des chambres**, l'**import Excel intelligent**, les favoris. Ces modules ne sont pas portables tels quels (voir §5).

## 4. Ce qui a été récupéré ou corrigé dans ce lot

| Élément | Origine | Action | Commit |
|---|---|---|---|
| Suppression de la clé Google Maps codée en dur | Correctif présent sur `main` (`b1f38ad`) | Porté : le chargeur échoue proprement sans `VITE_GOOGLE_MAPS_API_KEY` | `fix(security)` |
| Notification push d'opportunités fictives | Présente dans toutes les branches | Retirée du montage : elle affichait « SIAL Paris +120 € » 1,8 s après connexion, envoyait une notification navigateur, et son bouton « Appliquer » n'appliquait rien | `fix(security)` |
| Callback « tarif validé et appliqué » de la modale date | Socle | Retiré (toast mensonger, la modale l'ignorait déjà) | `fix(security)` |
| CI sur la branche de travail | Socle | `feat/flowtym-rms-next-generation` ajoutée aux déclencheurs push et PR, permissions en lecture seule. La CI ne déploie rien | `ci` |
| Documentation AI Studio et data-foundation | `main`, `feat/hoptym-data-connectivity-foundation` | Archivée dans `docs/archive/` comme référence, sans valeur normative | `docs` |
| E-mails personnels dans un document public | Socle | Remplacés par les rôles (minimisation RGPD) | `docs` |

## 5. Matrice de récupération : éléments non portés et décision

| Élément | Origine (commit) | Décision | Raison |
|---|---|---|---|
| `RatePlanningView` (4 150 l.), onglet `planning` | `main` `07c343c`, `b1f38ad` | **À reconstruire en priorité 1** sur le socle | Dépend de `ratePlanningSyncService` (Express, `localStorage`, tables absentes du schéma). Reprendre l'UI, réécrire la persistance via une migration RLS et `revenue-api` |
| `TariffConfigurationCenter`, `RateRelationsDashboard`, `tariffConfigurationService` | `main` `07c343c` | **À reprendre (priorité 1)** après correction | Logique métier utile (plans dérivés, FLEX/NRF, arrondis). 7 tests sur 20 de sa propre recette échouent : corriger avant reprise |
| `inventoryAvailabilityService`, édition inline d'inventaire | `main` `b1f38ad` | À reconstruire (priorité 2) | 14 accès `localStorage`, tables `daily_inventory_*` absentes du socle. Le socle a `hotel_inventory_snapshots` |
| `competitiveRateRepository`, `lighthouseAnalysisEngine` version `main` | `main` `b1f38ad` | À comparer fonction par fonction (priorité 2) | Le socle a un import Lighthouse testé sur le vrai classeur (en-têtes ligne 5, demande 0–1, « Épuisé » ≠ 0 €) |
| `RoomMappingEditor`, `SmartExcelImportModal`, `SyncControlCenterModal`, `UniversalConnectorCenter`, `connectorRegistry`, `connectivity/*` | `main` `07c343c` | Reprendre l'UI dans la phase Connectivity Hub | Les états de connexion reposent sur `sandbox_simulation` et les routes Express non authentifiées |
| `dedgeExcelImportEngine` | `main` `07c343c` | À évaluer à la réception d'un vrai export D-EDGE | Testé uniquement sur données synthétiques |
| `rmsMetricsEngine`, `hoptymMetrics` | `main`, data-foundation | **Écartés** | Doublons du référentiel `src/domain/revenueMetrics.ts`. `hoptymMetrics.calculateNetPickup` remplace les inconnues par 0 et l'occupation est plafonnée à 100 % (masque les surréservations) |
| `hoptymImportUtils` (parseurs) | data-foundation | Écarté | Le socle a ses propres parseurs testés et l'empreinte SHA-256 ; le parseur numérique transforme `0,125` en `125` |
| `PasswordRecoveryPage` | data-foundation | Écarté | Équivalent déjà présent dans le socle (`AuthProvider` + `LoginPage`, 12 caractères minimum) |
| `Revenue*Workspace` (12 composants), `useRevenueWorkspace` | `feat/hoptym-revenue-ui-integration` | Écartés | UI parallèle qui remplace les vues AI Studio, contraire à la consigne de conserver l'ADN visuel. Le socle branche les vues d'origine sur `revenue-api` |
| `historicalDataService` de `main` | `main` | Écarté | Génère des chambres hors service et offertes avec `Math.random()` |
| `FavoritesModal`, `RevPARImpactView`, `demandForecastPdfExport` | `main` | À reprendre dans la phase design | Composants d'UI sans dépendance backend critique, à vérifier écran par écran |
| Tests vitest de `main` (24 tests) | `main` `b1f38ad` | À reprendre avec les modules qu'ils couvrent | Ils testent des services non portés |

Tout ce code reste intact sur `main` et sur les branches d'origine.

## 6. Données réelles ou simulées ?

- **Hôtel réel** dans le Supabase live (`aliploqizujgovnlgjvg`, audit du 15/11) : Folkestone Opéra, Paris, 45 chambres, 10 concurrents enregistrés. Coordonnées GPS absentes.
- **Aucune donnée d'exploitation en base** au 15/11 : 0 réservation, 0 OTB, 0 historique journalier, 0 snapshot d'inventaire, 0 observation Lighthouse, 0 prévision.
- Deux **fichiers réels** ont été fournis lors d'une session précédente (planning Topsys 413 dates × 8 typologies ; benchmark Lighthouse Booking.com 366 dates × 10 concurrents). Ils ne sont pas dans le dépôt, ce qui est correct pour un dépôt public. Ils contiennent de l'inventaire restant et des prix, **pas de réservations, d'annulations, de CA ni d'historique N-1**.
- Le fichier D-EDGE réservations est toujours attendu.
- Je n'ai pas pu revérifier l'état live aujourd'hui : le connecteur Supabase de cette session n'a pas accès à ce projet.

Conséquence directe : aucun backtest du moteur, aucune mesure de précision de prévision et aucun pickup réel ne sont possibles tant qu'un historique de réservations n'est pas importé.

## 7. Risques ouverts constatés pendant l'audit

1. **Clé Google Maps exposée publiquement** dans l'historique de 10 branches d'un dépôt public. La retirer du code ne suffit pas : il faut la restreindre (référents HTTP, API Maps JS uniquement) ou la régénérer dans Google Cloud.
2. **Projet Vercel `mon-flowtym-rms`** relié au dépôt : chaque push crée un déploiement preview protégé par SSO. Le seul déploiement « production » connu vient de `feat/supabase-auth-protected-app` (annulé), ce qui suggère que la branche de production a été modifiée à un moment. À vérifier dans les réglages Vercel avant toute fusion.
3. `main` ne se construit pas avec `npm install` : un déploiement de `main` avec npm échouerait.
4. Protection contre les mots de passe compromis désactivée dans Supabase Auth (advisor du 15/11).
