# FLOWTYM RMS — Rapport final de mission (11/12/2026)

Branche : `feat/flowtym-rms-next-generation` (miroir `claude/project-thread-6zsigm`), partie de `a849c3c`. Rien n'est fusionné dans `main`, rien n'est déployé, aucune migration n'est appliquée sur la base Supabase réelle.

Toutes les preuves citées sont dans le dépôt et se rejouent avec les commandes indiquées. Quand une affirmation d'un document antérieur n'a pas pu être reproduite, c'est écrit (§20).

**Échelle d'état utilisée partout** : Non commencé · Analysé · Architecture préparée · Implémenté · Testé avec simulation · Validé en sandbox · Validé avec données réelles · Prêt pour commercialisation.

---

## 1. Résumé exécutif

**Verdict : NO GO commercial, socle technique prêt pour un pilote en préproduction sous conditions** (§31, `GO_NO_GO.md`).

Le travail a produit un socle sérieux : un seul moteur de recommandation, pur, déterministe et rejouable ; un référentiel KPI unique partagé entre serveur et écrans ; l'inconnu n'est jamais remplacé par zéro ; un Connectivity Hub en Ports & Adapters avec API d'intégration v1 documentée en OpenAPI ; import de fichiers et saisie manuelle annulables ; isolation multi-hôtels prouvée par 287 contrôles SQL ; 203 tests métier, 6 suites SQL et les 25 scénarios obligatoires au vert.

Ce que ce socle n'a **jamais** vu : une donnée réelle d'hôtel. L'unique hôtel réel (Folkestone Opéra, 45 chambres) n'a ni réservation ni historique en base. Aucun connecteur ne dépasse « testé avec simulation ». Les poids du moteur sont des hypothèses non calibrées : sur le jeu synthétique, seules 16 hausses sur 73 tombent sur une nuitée qui finit à 85 % ou plus. Et une limite de volume (10 000 lignes de réservations lues par génération) rendrait la génération inutilisable après 2 à 4 semaines d'exports quotidiens. *Mise à jour du 12/12 : ce plafond était en fait de 1 000 lignes, sans erreur ; il est levé en lecture (B1, `TEST_REPORT.md` §13), sur données synthétiques.*

Vendre ce produit aujourd'hui reviendrait à vendre une promesse d'intelligence tarifaire que rien ne démontre. Le chemin vers un GO est court techniquement, mais il passe par vous : données réelles, vérification de la base, accords partenaires (§27).

## 2. État initial du produit

Constat au 11/12/2026 avant consolidation (`GOOGLE_AI_STUDIO_RECOVERY.md`, `PRODUCT_AUDIT.md`) :

- **Trois lignées divergentes** dans le dépôt : `main` (gros commits Google AI Studio, serveur Express non authentifié avec clé `service_role`, RLS `USING(true)`, 27 tables absentes du socle sécurisé) ; la lignée sécurisée (Edge Function avec JWT, RLS testée) ; des branches d'expérimentation.
- **Données fictives présentées comme réelles** sur de nombreux écrans : badge « connecté » factice, Folkestone et 45 chambres codés en dur, page Rapports figée, ADR concurrentiel inventé, vérification de source simulée (« HTTP 200, 99 % »), événements Paris 2027 en code mort, vacances scolaires extrapolées et fausses.
- **Deux moteurs de prix concurrents** plus un troisième générateur caché dans l'import Lighthouse (BAR + 25 € codé en dur).
- **Défaut critique de sécurité** dans les migrations : le journal des décisions RM n'a jamais eu de RLS.
- **Clé Google Maps codée en dur** (retirée du code, toujours dans l'historique public).
- Référence de tests : socle 30/30 ; recette tarifaire de `main` 13/20.

## 3. Cartographie des branches analysées

11 branches et 8 Pull Requests ouvertes cartographiées, détail dans `GOOGLE_AI_STUDIO_RECOVERY.md` (matrice de récupération par fonctionnalité). Résumé :

| Lignée | Branches | Décision |
|---|---|---|
| A. Sécurisée (socle retenu) | `feat/supabase-auth-protected-app` → `feat/hoptym-revenue-backend` → `feat/google-ai-studio-recovery` → `feat/rms-integral-cto-rebuild` → `feat/rms-data-inventory-hybrid-ingestion` = `integration/google-ai-studio-consolidation` (`a849c3c`) | Base de `feat/flowtym-rms-next-generation` |
| B. `main` (Google AI Studio) | `main` @ `b1f38ad` | Écrans reconstruits sur le socle, backend non repris |
| C. Expérimentations | `feat/hoptym-data-connectivity-foundation`, `feat/hoptym-revenue-ui-integration`, `feat/revenue-ui-api-integration`, `feat/flowtym-revenue-intelligence-skill` | Idées reprises au cas par cas, aucune fusion |

PR #1 à #8 : toutes ouvertes, aucune fusionnée par cette mission. Aucune branche supprimée, aucun force push.

## 4. Travail Google AI Studio récupéré

| Élément de `main` | Traitement | État |
|---|---|---|
| Planning tarifaire (`RatePlanningView`), centre de configuration tarifaire, inventaire avec édition en ligne | Reconstruits sur le socle (onglet « Planning tarifaire »), RPC versionnées et auditées | Testé avec simulation |
| Identité visuelle (couleurs, typographies, cartes) | Conservée, factorisée dans `src/components/ui/primitives.tsx` | Implémenté |
| Configuration saisons, segments, canaux | Non reprise (dépend du backend non sécurisé) | Analysé |
| Envoi des tarifs vers le PMS | Volontairement non repris (interdit par le brief) | Analysé |
| Serveur Express, clé `service_role`, RLS `USING(true)` | Rejetés | — |

## 5. Fonctionnalités consolidées

Le tableau suivant donne l'état réel de chaque fonctionnalité. « Testé avec simulation » signifie : tests automatisés au vert sur données synthétiques, jamais sur données réelles ni sur un environnement déployé.

| Fonctionnalité | État | Preuve |
|---|---|---|
| Authentification Supabase, rôles, RLS par hôtel | Testé avec simulation (version de la branche) | `multi_hotel_isolation.sql`, CI `sql-migrations` |
| Référentiel KPI unique (ADR, RevPAR, TO, pickup brut/net J-1/J-3/J-7, LOS, lead time, annulations) | Testé avec simulation | `kpi.test.ts`, `KPI_DICTIONARY.md` |
| Moteur de recommandation `pricing_v3_3_room_type` | Testé avec simulation (non calibré) | `pricingEngine.test.ts`, scénarios 1–9, 23 |
| Backtest en boucle ouverte | Testé avec simulation (jeu synthétique uniquement) | `scripts/backtest.ts` |
| Import de fichiers (Excel, CSV, JSON), modèles, annulation | Testé avec simulation | `manualIngestion.test.ts`, `MANUAL_DATA_INGESTION.md` |
| Saisie manuelle en tableau (performance, concurrents, demande, budget) | Testé avec simulation | idem |
| Données importées lues par le moteur et les KPI, route `performance-summary` | Testé avec simulation ; aucun écran ne consomme encore la route | `importedData.test.ts` |
| Planning tarifaire (grille, édition directe, masse, restrictions, plans dérivés) | Testé avec simulation, horizon 60 jours | `RATE_PLANNING_REBUILD.md` |
| Flowboard = cockpit RMS | Testé avec simulation | `REVENUE_COCKPIT.md`, `cockpit.ts` |
| Décisions RM (groupées par nuit, « Pourquoi », validation par lot, journal) | Testé avec simulation | idem |
| Configuration guidée du moteur | Testé avec simulation | idem |
| Prévisions baseline avec plancher au carnet | Testé avec simulation ; pas de modèle pickup ; scénarios prudent/central/optimiste et mesure de précision absents | `forecastBaselines.test.ts` |
| Veille événementielle sourcée, publication `super_admin`, signal événement | Testé avec simulation | `EVENT_INTELLIGENCE.md` |
| Calendrier officiel vacances / fériés FR | Implémenté depuis les sources officielles, testé | `EVENT_INTELLIGENCE.md` §2 |
| Connectivity Hub (modèle canonique, registre, priorités, réconciliation) | Testé avec simulation | `connectivityHub.test.ts` |
| API d'intégration v1 + OpenAPI 3.1 | Testé avec simulation (jamais exécutée contre PostgREST réel) | `connectivityApi.contract.test.ts` |
| Rôle `integration`, garde des décisions, limitation de débit | Testé avec simulation | `SECURITY_AUDIT.md` |
| Guide utilisateur intégré | Implémenté | menu « Guide d'utilisation », `USER_GUIDE.md` |
| Page Connectivité (phase 9) | Architecture préparée (routes serveur prêtes, aucun écran) | — |
| Vues sauvegardées, colonnes personnalisables, comparaison de périodes | Non commencé | — |
| Vue mobile en cartes de Décisions RM | Non commencé | `PRODUCT_AUDIT.md` §5 |
| Revenue Opportunity Center (centre dédié) | Non commencé (priorisation partielle dans le Flowboard) | — |
| Revenue Simulator | Non commencé | — |
| Revenue Autopilot | Non commencé (hors périmètre de la mission par le brief) | — |
| FLOWTYM AI Revenue Assistant | Non commencé | — |
| Envoi de tarifs vers PMS / channel manager | Analysé, volontairement absent | `DEDGE_INTEGRATION.md` |

**Aucune fonctionnalité n'atteint « Validé en sandbox » ni au-delà.**

## 6. Anomalies identifiées

Classées par gravité ; le détail est dans le document cité.

| Gravité | Anomalie | Source |
|---|---|---|
| Critique | Journal des décisions sans RLS dans les migrations (lecture, falsification, effacement possibles avec la clé publique) | `SECURITY_AUDIT.md` §1 |
| Critique | Données inventées présentées comme réelles sur 9 écrans | `PRODUCT_AUDIT.md` §4 |
| Haute | Concurrence comparée au tarif de chaque typologie : baisse systématique des suites | `RECOMMENDATION_ENGINE.md` §10 |
| Haute | TO brut lointain lu comme demande faible ; génération bloquée après la première décision | idem |
| Haute | Un import ne changeait aucune recommandation (tables non lues) | `IMPORTED_DATA_IN_ENGINE.md` |
| Haute | Routes GET en 404, génération en échec (jointure ambiguë), compteur faux | `TEST_REPORT.md` §6 |
| Haute | Prévision sous le carnet confirmé (61 % prévus pour 82 % déjà réservés) | `CONNECTIVITY_ARCHITECTURE.md` §10 |
| Haute | Signal événement pouvant baisser la demande ; vérification de source simulée | `EVENT_INTELLIGENCE.md` §1 |
| Haute | Hiérarchie des typologies non protégée (Standard au-dessus de la Supérieure) | `TEST_REPORT.md` §12.4 |
| Haute | Réservation fantôme après modification ou déplacement | idem |
| Haute | Reconstitution du carnet à 2,55 s pour 8 000 réservations × 30 exports (limite Edge : 2 s CPU) | `TEST_REPORT.md` §12.5 |
| **Corrigée en lecture le 12/12 (synthétique), suivi ouvert** | Plafond de lecture des réservations (B1) : en réalité 1 000 lignes sans erreur ; levé, croissance du stockage restante | `GO_NO_GO.md`, `TEST_REPORT.md` §13 |
| Haute, ouverte | Clé Google Maps dans l'historique public | `GOOGLE_AI_STUDIO_RECOVERY.md` |
| Moyenne, ouverte | Planning : toutes les observations PMS chargées ; horizon 60 jours | `RMS_ARCHITECTURE.md` §7 |
| Moyenne, ouverte | Droits RM et admin à l'échelle de l'organisation (pas par hôtel) | `SECURITY_AUDIT.md` |
| Moyenne, ouverte | Pas de CSP, pas de limite de lecture, sauvegardes non vérifiées | idem |
| Faible, ouverte | Trois entrées « veille » à regrouper ; compteurs d'événements discordants ; profil Folkestone en repli dans `hotelRoomTypologies` ; noms du compset Folkestone codés en dur ; fichiers morts avec données fictives | `PRODUCT_AUDIT.md` §5 |

## 7. Anomalies corrigées

Toutes les lignes « Critique » et « Haute » du §6 sauf celles marquées « ouverte ». Commits principaux : `64299e2` (clé Maps retirée du code, opportunités fictives), `a447b10` et `c5c82a9` (KPI et écrans fictifs), `0faa326` et `abb756e` (moteur unique, second moteur supprimé), `a93ed1a`, `900f1c9`, `9938fa4` (données importées, doublons de propositions), `f3621b6` (plancher de prévision), `cab396e` et `fb2a5a8` (RLS du journal, rôle `integration`), `8d55283` (veille sourcée), `5619273` (hiérarchie, réservation fantôme), `b10134b` (performance du carnet). Liste complète : §28.

## 8. Nouvelles fonctionnalités développées

Planning tarifaire reconstruit ; import de fichiers générique et saisie manuelle ; harnais de backtest ; Flowboard cockpit ; Décisions RM lisibles avec validation par lot ; configuration guidée du moteur ; route `performance-summary` ; Connectivity Hub et API v1 ; 3 workflows n8n ; chaîne de propositions d'événements sourcées ; rôle `integration` ; garde de hiérarchie des typologies ; guide utilisateur intégré ; bancs de performance reproductibles.

## 9. Améliorations UX/UI

Débordement horizontal supprimé sur toutes les pages (vérifié à 1440, 1280 et 390 px) ; Flowboard devenu page d'accueil décisionnelle ; libellés de stratégie du moteur en langage hôtelier (`engineLabels.ts`) ; décisions groupées par nuit avec panneau « Pourquoi » ; formulaire guidé sans valeurs pré-remplies au lieu du JSON brut ; grille vide de 21 colonnes masquée ; doublons Pricing et Heatmap regroupés ; états de chargement, d'erreur et d'absence de données sur les écrans reconstruits ; primitives partagées (`PageHeader`, `Panel`, `Badge`…).

Non fait : vues sauvegardées, colonnes personnalisables, comparaison de périodes, vue mobile de Décisions RM, horizon > 60 jours dans le planning. Aucune revue design indépendante ni test utilisateur.

## 10. Captures avant/après

Toutes sur données synthétiques étiquetées, harnais local, dans le dossier du projet (pas dans le dépôt public) :

- `audit-produit/` : 14 captures (en-tête 1440 px avant/après, Pricing, fiche hôtel, Prévisions, Rapports, Vacances scolaires, menu Décisions RM, Pricing mobile).
- `cockpit-rms/` : 11 captures (Flowboard avant/après et mobile, Décisions avant/après, « Pourquoi », vue lecteur, Paramètres RM avant/après, Pricing).
- `planning-rebuild/` : 4 captures (planning, cycle bloqué, tiroir d'édition, inventaire).

## 11. Architecture technique finale

`RMS_ARCHITECTURE.md`. En bref : SPA Vite + React 19 sur Vercel ; Supabase (PostgreSQL + RLS, RPC `security definer` versionnées, Edge Function Deno `revenue-api` avec JWT obligatoire et sans clé `service_role`) ; modules purs partagés dans `supabase/functions/revenue-api/_shared/` (KPI, moteur, données importées, signal événement, Hub) ; 32 migrations dont 6 nouvelles non appliquées ; CI GitHub (tests, lint, build, `deno check`, `npm audit`, toutes les migrations sur un PostgreSQL jetable).

## 12. Architecture du moteur de recommandation

`RECOMMENDATION_ENGINE.md`. Système de règles pondérées, déterministe, rejouable, un instant `asOf` unique sans lecture du futur. Cinq signaux normalisés 0–100 (occupation vs courbe de montée en charge, pickup J-1/J-3/J-7, événements validés, concurrence sur typologie de référence, demande marché) ; signal absent = inconnu, jamais 0 ou 50 ; couverture des sources affichée comme telle (ce n'est pas une confiance statistique) ; paliers de variation configurés par l'hôtel ; garde-fous plancher, plafond, variation maximale, cohérence inventaire/carnet, hiérarchie des typologies. Chaque proposition stocke la contribution en points de chaque signal (somme = score). L'IA générative ne fixe aucun prix.

Ce qu'il ne fait pas : optimisation sous élasticité, impact CA estimé, scénarios alternatifs (refusés tant qu'aucune élasticité n'est calibrée), tarification séparée des plans dérivés (règles du planning).

## 13. Résultats des backtests

`npx tsx scripts/backtest.ts --synthetic` (jeu synthétique étiqueté, 252 cellules) :

| Mesure | Résultat |
|---|---|
| Hausses proposées | 73, dont 16 sur une nuitée finie ≥ 85 % (21,9 %) ; les 73 finissent toutes au-dessus de 70 % |
| Baisses proposées | 45, dont 40 sur une nuitée finie sous le seuil bas (88,9 %) |
| Fortes demandes manquées | 2 |
| Inversions de sens | 0 |

Limites : test en partie circulaire (le jeu est généré avec des hypothèses proches de celles du moteur) ; aucune comparaison à des stratégies naïves sur données réelles ; aucun WAPE ni biais de prévision réel. **Aucun backtest réel n'est possible : la base ne contient aucune réservation.** Aucune hausse de chiffre d'affaires n'est revendiquée.

## 14. État de la connectivité Lighthouse

`LIGHTHOUSE_INTEGRATION.md`. API v3 publique documentée mais réservée au « reporting » ; tout affichage commercial des données Lighthouse dans FLOWTYM exige un accord écrit (bloquant) ; quota 20 requêtes par endpoint et par jour ; prix de l'add-on API inconnu.

| Mode | État |
|---|---|
| Import du fichier d'export Lighthouse | Testé avec simulation (le test « sur le vrai fichier » d'un document antérieur n'est pas reproductible ici) |
| API Lighthouse | Analysé |
| Historique J-1…J-30 constitué par snapshots FLOWTYM | Implémenté (observations horodatées conservées) |

## 15. État de la connectivité D-EDGE

`DEDGE_INTEGRATION.md`. Aucune documentation publique ; partenariat, sandbox, certification et pilote de 3 à 5 hôtels obligatoires ; lecture des réservations par un RMS non confirmée publiquement. D-EDGE n'est jamais lu comme carnet de l'hôtel (source partielle), seulement rapproché du PMS par la référence canal.

| Mode | État |
|---|---|
| Import d'un export de réservations D-EDGE | Testé avec simulation (format réel jamais vu : export non fourni) |
| API D-EDGE (entrante) | Analysé |
| Envoi de tarifs vers D-EDGE | Analysé, volontairement non construit |

## 16. Matrice de connectivité PMS

`PMS_INTEGRATION_MATRIX.md` (fiche par fournisseur, liens officiels, date de consultation). État dans le registre du Hub (`connectivity/registry.ts`) :

| Connecteur | État | Note |
|---|---|---|
| Import de fichiers, saisie manuelle | Testé avec simulation | Rang 1 de la priorisation |
| Planning Topsys (fichier) | Testé avec simulation | PMS du pilote |
| API d'intégration FLOWTYM v1 (n8n, partenaires) | Testé avec simulation | |
| Apaleo (lecture des réservations) | Testé avec simulation | Construit d'après un client tiers ; doc officielle non joignable d'ici ; jamais en sandbox |
| Mews, Cloudbeds, OPERA Cloud (OHIP) | Architecture préparée | API publiques documentées |
| D-EDGE API, Lighthouse API | Analysé | Partenariat / accord écrit |
| Medialog, THAÏS, Septeo, protel, RoomRaccoon, Hotelogix, OPERA 5 | Analysé | Aucune doc publique ou portail partenaire |
| FLOWTYM PMS | Analysé | Interne, données démo seulement |

Priorisation (valeur × faisabilité × coût) : 1. fichiers + n8n ; 2. Apaleo (surtout si le Topsys du pilote est « My apaleo ») ; 3. Mews ; 4. D-EDGE ; 5. Medialog ; 6. Cloudbeds ; 7. THAÏS, Septeo ; 8. Lighthouse API.

## 17. Architecture du Connectivity Hub

`CONNECTIVITY_ARCHITECTURE.md`, `API_REFERENCE.md`, `DATA_RECONCILIATION.md`. Ports & Adapters dans `_shared/connectivity/` : modèle canonique (réservations, carnet, tarifs concurrents, demande, performance), registre de 15 connecteurs avec maturité prouvée (un test interdit toute maturité au-delà de « simulé » sans preuve), politique de priorité des sources par jeu de données (le transport ne détermine pas la fiabilité), réconciliation, historique unifié sur `data_ingestion_jobs`. API v1 entrante uniquement : dépôt idempotent (clé `Idempotency-Key` ou empreinte), historique, fraîcheur par flux, réconciliation. Spec OpenAPI 3.1 générée depuis le code (`npx tsx scripts/generate-openapi.ts`), validée par Redocly, test de dérive dans la CI.

## 18. Workflows n8n réalisés

`N8N_WORKFLOWS.md`, fichiers dans `n8n/workflows/` :

| Workflow | État |
|---|---|
| 01 Dépôt par webhook vers l'API v1 | Testé avec simulation (exécuté de bout en bout dans un vrai n8n 2.50.9 local contre une API simulée) |
| 02 Tarifs concurrents reçus par courriel (CSV, IMAP) | Implémenté, jamais exécuté |
| 03 Alerte de fraîcheur | Testé avec simulation (même conditions que 01) |

Jeton utilisateur du rôle `integration`, aucun secret dans les fichiers. Non faits : workflows dédiés export PMS / D-EDGE / Lighthouse (le 01 accepte tout jeu canonique), relance automatique au-delà de celle de n8n.

## 19. Fonctionnement du mode manuel et hybride

`MANUAL_DATA_INGESTION.md`. Quatre modes : API native (aucune active), n8n (via API v1), import de fichiers, saisie manuelle. Le carnet de l'hôtel ne vient que d'une source PMS de référence ; D-EDGE est rapproché, jamais additionné ; une saisie manuelle récente prime sur un export périmé mais jamais sur un export frais ; la dernière donnée valide reste utilisée avec son horodatage quand une source tombe ; aucune donnée inconnue n'est mise à zéro ; un import s'annule par RPC auditée. Scénarios 10 à 13, 18 et 21 au vert (synthétique).

## 20. Résultats des tests

`TEST_REPORT.md` §12 (campagne finale) :

| Contrôle | Résultat |
|---|---|
| `npm test` | **203/203** (dont 25 scénarios obligatoires, `src/domain/mandatoryScenarios.test.ts`) |
| `npm run lint`, `npx vite build`, `deno check` | OK |
| Suites SQL locales (`supabase/tests/local/run_sql_tests.sh`) | 6/6, dont isolation multi-hôtels 287 contrôles |
| Backtest synthétique | Inchangé (§13) |
| Spec OpenAPI | Sans dérive |
| CI GitHub | Verte jusqu'à `64d3afc` (run 48869860308) ; les commits de ce lot sont vérifiés en local, CI à consulter sur la branche |

25 scénarios : tous couverts, deux défauts réels trouvés et corrigés (hiérarchie des typologies, réservation fantôme). Scénario 21 interprété comme déconnexion d'une source.

**Non reproductible dans ce conteneur** : les parcours navigateur des phases précédentes (harnais complet supprimé avec son conteneur) et l'import Lighthouse « testé sur le vrai fichier ». **Jamais exécuté** : tests end-to-end sur un environnement déployé, tests contre la base réelle, tests visuels automatisés en CI.

## 21. Résultats de l'audit de sécurité

`SECURITY_AUDIT.md`. Un défaut critique dans les migrations (journal des décisions sans RLS), corrigé dans `20261211230000` ; la base réelle est probablement protégée (advisor Supabase du 15/11 sans erreur RLS) mais **ce n'est pas prouvé** : le script en lecture seule `scripts/security/live_security_check.sql` doit être exécuté par vous. Ajouts : rôle `integration` limité à l'ingestion sur ses hôtels, décisions tarifaires impossibles hors `record_rm_decision`, journal au nom de l'appelant, limitation de débit des imports (429), secrets en clair refusés, `anon` révoqué, en-têtes de sécurité Vercel. Données personnelles des clients jamais stockées.

Ouvert : droits RM par hôtel, journal des changements de rôles, CSP, limites de lecture, sauvegardes non vérifiées par restauration, route Gemini non authentifiée dans `server.ts` (non servie par Vercel), clé Maps dans l'historique.

## 22. Mesures de performance

`TEST_REPORT.md` §12.5, commandes `npx tsx scripts/perf/computeBench.ts` et `node scripts/perf/planningGridBench.mjs` :

- Moteur : 2 920 cellules (365 nuits × 8 typologies × 15 concurrents) en 82 ms.
- Carnet reconstruit (8 000 réservations × 30 exports) : 2 551 ms → **589 ms** après correctif.
- Planning, vrai composant dans Chromium : 60 × 5 (horizon de l'interface) 75 ms ; 365 × 10 (14 600 cellules) 398 ms, 52 893 nœuds DOM.
- Build : JS initial 302 kB (92,7 kB gzip), CSS 155 kB (21 kB gzip), écrans en chargement différé ; 2 970 kB de JS au total (870 kB gzip).

Non mesuré : latence réelle Supabase, Core Web Vitals déployés, mémoire de l'Edge Function, charge concurrente.

## 23. Coûts d'exploitation estimés

Tarifs publics consultés le 11/12/2026, hors taxes, à confirmer à la souscription :

| Poste | Coût | Note |
|---|---|---|
| Supabase Pro | 25 $/mois (inclut 10 $ de crédit calcul) | Sauvegardes quotidiennes 7 jours ; PITR à partir de 100 $/mois ; offre Team 599 $/mois si exigences de conformité |
| Vercel Pro | 20 $/mois de frais de plateforme (inclut 20 $ d'usage) | L'offre gratuite Hobby est réservée à un usage non commercial |
| n8n | Cloud Starter 20 $/mois, Pro 50 $/mois (facturation annuelle), ou auto-hébergement | Optionnel |
| Lighthouse API | Inconnu | Add-on à demander |
| D-EDGE, Medialog, THAÏS, Septeo | Inconnu | Partenariats |
| Oracle OPN (OPERA 5) | ≈ 500 $/an + frais de validation | Source tierce |

Ordre de grandeur pour un pilote : 45 à 100 $/mois d'infrastructure, hors partenariats et hors temps humain.

## 24. Dépendances externes

Supabase (base, authentification, Edge Functions), Vercel (hébergement du frontend), GitHub (code, CI), SheetJS servi depuis `cdn.sheetjs.com` (bloqué dans certains environnements : `npm install` échoue sans contournement local), n8n (optionnel), Lighthouse et le PMS de l'hôtel comme sources de fichiers, Google Maps (clé à régénérer), Gemini (uniquement dans `server.ts`, non servi). Aucune dépendance runtime à une IA générative pour les prix.

## 25. Blocages restants

Les anomalies bloquantes B1 à B7 de `GO_NO_GO.md` : plafond de volume, base réelle non vérifiée, aucune donnée réelle, moteur non calibré, rien de déployé, clé Maps exposée, aucun connecteur au-delà de « simulé ». Plus : page Connectivité absente, droits par hôtel absents pour les groupes.

## 26. Démarches partenaires à entreprendre

| Partenaire | Démarche | Pourquoi |
|---|---|---|
| Topsys | Confirmer si l'hôtel pilote utilise la version « My apaleo » | Débloquerait une connexion API via Apaleo |
| Apaleo | Ouvrir un compte développeur (gratuit) | Tester l'adaptateur en sandbox |
| Lighthouse | Accord écrit d'affichage des données dans FLOWTYM et prix de l'add-on API | Sans accord, seul l'usage interne est permis |
| D-EDGE | Demande de partenariat technique RMS | Seule voie vers les réservations D-EDGE par API |
| Medialog, THAÏS, Septeo | Premier contact commercial et technique | Forte présence chez les indépendants français, aucune doc publique ; cycles longs |
| Mews | Certification Marketplace (quand un client Mews est en vue) | API publique complète |

## 27. Interventions nécessitant votre action

Par ordre d'urgence. Les cinq premières ne coûtent rien et débloquent tout le reste.

1. **Exécuter `scripts/security/live_security_check.sql`** dans l'éditeur SQL Supabase (lecture seule) et me transmettre le résultat ; si la requête 2 renvoie une ligne, appliquer le correctif minimal de `SECURITY_AUDIT.md` §1.
2. **Régénérer et restreindre la clé Google Maps** exposée dans l'historique public, puis la placer dans `VITE_GOOGLE_MAPS_API_KEY` sur Vercel.
3. **Vérifier la branche de production** du projet Vercel `mon-flowtym-rms` (elle doit rester celle d'aujourd'hui tant que le GO n'est pas donné).
4. **Créer une branche Supabase ou une préproduction**, ou donner au connecteur l'accès au projet `aliploqizujgovnlgjvg`, pour appliquer les 6 migrations hors production.
5. **Fournir des exports anonymisés** (sans noms clients) : liste des réservations Topsys, réservations D-EDGE, budget de l'hôtel. À envoyer dans la conversation, jamais dans GitHub (dépôt public).
6. Dans Supabase Auth : activer la protection contre les mots de passe compromis ; vérifier que l'inscription publique est désactivée.
7. Désigner au moins un compte `super_admin` (publication des événements).
8. Créer le compte technique n8n avec le rôle `integration` (jamais `revenue_manager`), après application de `20261211230000`.
9. Décider si un revenue manager de groupe doit avoir des droits limités à certains hôtels (décision produit avant de vendre à des groupes).
10. Renseigner pour Folkestone Opéra la courbe de montée en charge et les paramètres du moteur (`RECOMMENDATION_ENGINE.md` §8), idéalement avec le revenue manager.
11. Lancer les démarches partenaires du §26.

## 28. Liens vers les commits et Pull Requests

Commits de la mission sur `feat/flowtym-rms-next-generation` (du plus récent au plus ancien), base `https://github.com/Walilarabi/VeilleEvenementielleFlowtym/commit/` :

| Commit | Objet |
|---|---|
| `4bb1f54` | docs : rapport final, GO/NO GO, guide utilisateur, rapport de tests §12 |
| `2f7c871` | docs : architecture, déploiement, rollback ; guide intégré |
| `b10134b` | perf : bancs reproductibles, carnet en un passage |
| `5619273` | tests : 25 scénarios ; correctifs hiérarchie et réservation fantôme |
| `64d3afc`, `8d55283` | veille événementielle, signal v3.2 |
| `3a602b6`, `fb2a5a8`, `cab396e` | sécurité phase 17 |
| `ce2fb9b`, `2c6ce4e`, `bbc579b` | Connectivity Hub, API v1, n8n |
| `f3621b6` | plancher de prévision |
| `1f9045a`, `c5c82a9` | cockpit, audit produit |
| `9938fa4`, `900f1c9`, `a93ed1a`, `abb756e` | données importées dans le moteur, suppression du second moteur |
| `63bca79`, `a6b315a`, `71dead5`, `8a32ae8` | import de fichiers et saisie manuelle |
| `4a3147e`, `a447b10`, `00bd6fa`, `1f90327`, `0faa326`, `181a23c` | moteur v3, KPI, backtest |
| `457dadc` … `73fba38` | planning tarifaire |
| `34ec6ba` | recherche connectivité |
| `0c5fa49`, `1792127`, `558fddb`, `64299e2` | phase 1 |

Historique complet : `git log --oneline a849c3c..feat/flowtym-rms-next-generation`. Pull Request de revue : [PR #15](https://github.com/Walilarabi/VeilleEvenementielleFlowtym/pull/15), brouillon vers `main`, à ne pas fusionner sans votre décision. Version partageable de ce rapport : document Claude « FLOWTYM RMS — Rapport final et décision GO / NO GO ».

## 29. Procédure de déploiement

`DEPLOYMENT_GUIDE.md`. Ordre impératif : **base → Edge Function → frontend**, d'abord sur une branche Supabase ou une préproduction.

1. Lecture seule : liste des migrations appliquées (`select version from supabase_migrations.schema_migrations`), `live_security_check.sql`, contrôle des doublons de snapshots (`MANUAL_DATA_INGESTION.md` §9 point 5), sauvegarde récente vérifiée.
2. Migrations du socle manquantes, puis dans cet ordre : `20261211120000` (planning) → `20261211150000` (reproposition) → `20261211170000` (import manuel) → **`20261211190000` (expiration des propositions remplacées, obligatoire avant l'Edge Function)** → `20261211213000` (publication des événements) → `20261211230000` (sécurité, en dernier). Toutes additives, idempotentes, dans une transaction.
3. Déployer `revenue-api` ; contrôler `recommendations-v2-status` → `{"ok":true,"version":2}`.
4. Brancher une preview Vercel sur la préproduction ; parcours bout en bout à deux comptes et deux hôtels.

## 30. Procédure de rollback

`ROLLBACK_PLAN.md` (complète `REVENUE_BACKEND_ROLLBACK.md`). Frontend : Instant Rollback Vercel. Edge Function : redéployer la version du commit précédent. Données importées : `revert_ingestion_job`. Propositions : expirer les propositions en attente de la version fautive. Base : **correctif en avant uniquement**, jamais de `drop table` ; points d'attention sur `20261211230000` (garde des décisions via `flowtym.decision_rpc`, nouveaux comptes en `analyst`) et `20261211190000` (statut `expired`). Ces procédures n'ont jamais été exercées.

## 31. Décision finale GO / NO GO

**NO GO pour la commercialisation. NO GO pour une mise en production, même en pilote, tant que les conditions A de `GO_NO_GO.md` ne sont pas remplies.**

Justification mesurable (détail et critères du §25 du brief dans `GO_NO_GO.md`) : fiabilité des calculs atteinte sur 100 % des cas de référence **synthétiques** ; isolation multi-hôtels 100 % **en local** ; continuité de service atteinte **sur synthétique** ; moteur non atteint (21,9 % de hausses justes, aucun backtest réel) ; sécurité non atteinte tant que B2 et B6 restent ouvertes ; stabilité non atteinte (B1) ; design, UX et pertinence métier non mesurables faute de tests utilisateurs et de revenue manager sur données réelles.

Pour passer à **GO pilote** : B2 et B6 levées, 6 migrations et Edge Function en préproduction, exports réels importés sans anomalie inexpliquée, parcours bout en bout à deux hôtels, B1 corrigée ou horizon limité. Pour passer à **GO commercial** : en plus, backtest sur une saison réelle meilleur que deux stratégies naïves, pilote de 4 semaines avec un revenue manager, un connecteur validé avec données réelles et la page Connectivité, sécurité complétée, accords Lighthouse et D-EDGE si leurs données sont mises en avant.
