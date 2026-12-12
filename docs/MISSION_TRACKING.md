# FLOWTYM RMS — Suivi de mission

Fichier de reprise : toute session qui reprend la mission lit ce fichier en premier.

## Cadre

- Branche de travail : `feat/flowtym-rms-next-generation` (créée le 11/12/2026 depuis `a849c3c`).
- Interdits : fusion dans `main`, déploiement production, migration destructive ou migration sur la base live, achat, envoi de tarifs réels vers PMS/Channel Manager, suppression de branche, force push, secret dans GitHub, bouton factice, donnée fictive présentée comme réelle, intégration déclarée opérationnelle sans preuve, résultat de test inventé.
- Déploiement : le projet Vercel `mon-flowtym-rms` crée une preview protégée par SSO à chaque push de branche. La CI `revenue-backend-ci.yml` ne déploie rien.
- Le dépôt est **public** : aucune donnée hôtelière réelle, aucun export client, aucun e-mail personnel ne doit y être commité.

## Avancement par phase

| Phase | État | Référence |
|---|---|---|
| 1. Récupération Google AI Studio et consolidation | **Socle établi, récupération partielle** | `docs/GOOGLE_AI_STUDIO_RECOVERY.md` |
| 2. Audit produit exhaustif | **Fait (11/12), 12 écrans, données synthétiques locales ; 9 écrans corrigés, priorités design listées** | `docs/PRODUCT_AUDIT.md` |
| 3. Design premium | **Priorités 1 à 3 de l'audit faites, 4 en partie (11/12), synthétique uniquement** | `docs/REVENUE_COCKPIT.md` |
| 4. Moteur de recommandation | **Refondu (pricing_v3_room_type, 11/12), validé sur synthétique uniquement** | `docs/RECOMMENDATION_ENGINE.md` |
| 5–7. Recherche connectivité Lighthouse, D-EDGE, PMS | **Fait (documentaire, 11/12)** | `docs/LIGHTHOUSE_INTEGRATION.md`, `docs/DEDGE_INTEGRATION.md`, `docs/PMS_INTEGRATION_MATRIX.md` |
| 8–9. Connectivity Hub, UI connectivité | **Hub fait côté serveur (11/12) : ports & adapters, registre à maturité prouvée, API v1 + OpenAPI, adaptateur Apaleo en lecture simulé.** Aucun connecteur au-delà de « simulé ». UI connectivité (phase 9) non faite | `docs/CONNECTIVITY_ARCHITECTURE.md`, `docs/API_REFERENCE.md` |
| 10. Import de fichiers et saisie manuelle | **Fait (11/12), testé sur synthétique ; formats réels Topsys réservations et D-EDGE à valider** | `docs/MANUAL_DATA_INGESTION.md` |
| 11–12. n8n, réconciliation | **Préparé (11/12)** : 3 workflows n8n importables jamais exécutés dans n8n ; réconciliation réservations / carnet / tarifs concurrents testée sur synthétique | `docs/N8N_WORKFLOWS.md`, `docs/DATA_RECONCILIATION.md` |
| 13. Référentiel KPI | **Référentiel unique établi (11/12)** ; branché sur les réservations importées et le budget (`performance-summary`) ; second moteur et KPI fabriqués sans appelant supprimés | `docs/KPI_DICTIONARY.md`, `docs/IMPORTED_DATA_IN_ENGINE.md` |
| 14. Veille événementielle et intelligence de marché | **Fait (11/12), synthétique uniquement** : origine réelle des événements établie, vérification de source simulée et agent Gemini supprimés, calendrier scolaire officiel (plus d'extrapolation), chaîne de propositions sourcées + publication super_admin, signal v3.2, tension sur le carnet. Migration `20261211213000` **non appliquée** | `docs/EVENT_INTELLIGENCE.md` |
| 15. Revenue Cockpit | **Flowboard transformé en cockpit (11/12)** | `docs/REVENUE_COCKPIT.md` |
| 16. Performance et qualité | **Fait (11/12)** : bancs reproductibles, carnet 2,55 s → 0,59 s ; plafond de volume B1 identifié, non corrigé | `docs/TEST_REPORT.md` §12.5, `docs/RMS_ARCHITECTURE.md` §7 |
| 17. Sécurité et architecture multi-hôtels | **Audit fait et correctifs écrits (11/12)** : 1 défaut critique dans les migrations (journal des décisions sans RLS), rôle `integration`, garde des décisions, limitation de débit, secrets ; scénario 25 prouvé en local. Migration `20261211230000` **non appliquée** ; base réelle non vérifiée | `docs/SECURITY_AUDIT.md` |
| 18. Tests et validation | **Fait (11/12)** : 25 scénarios obligatoires au vert (203/203), 2 défauts corrigés (hiérarchie des typologies, réservation fantôme) | `docs/TEST_REPORT.md` §12 |
| 19. Documentation et rapport final | **Fait (11/12)** : architecture, déploiement, rollback, guide utilisateur (dans l'application et `docs/USER_GUIDE.md`), rapport final en 31 points, **NO GO commercial** | `docs/FINAL_REPORT.md`, `docs/GO_NO_GO.md` |

## Journal

### 11/12/2026 — Phase 1
- 11 branches et 8 PR ouvertes cartographiées : trois lignées divergentes (voir le document de récupération).
- Socle retenu : lignée sécurisée `a849c3c` (Edge Function JWT + RLS testée), pas `main`.
- Corrigé : clé Google Maps codée en dur retirée du code ; notification d'opportunités fictives démontée ; toast « tarif appliqué » mensonger retiré ; CI étendue à la branche ; e-mails personnels retirés de la doc.
- Référence de tests : socle 30/30, tsc et build OK ; `main` recette tarifaire 13/20.
- CI GitHub verte sur la branche (run 48840965540, commit `1792127`), y compris `deno check` et `npm audit`.

### 11/12/2026 — Phases 5 à 7 (recherche connectivité, aucun code de connecteur)
- Lighthouse : API v3 publique et documentée, mais réservée au « reporting » ; affichage commercial dans FLOWTYM soumis à accord écrit de Lighthouse (bloquant). Quota 20 requêtes/endpoint/jour. L'import fichier reste le mode principal.
- D-EDGE : aucune documentation publique ; partenariat, sandbox, certification et pilote 3–5 hôtels obligatoires. Lecture des réservations par un RMS non confirmée publiquement.
- PMS : seuls Mews, Apaleo, Cloudbeds et OPERA Cloud (OHIP) ont une API publique. Medialog, THAÏS, Septeo : aucune doc publique, partenariat à négocier.
- Code simulé repéré, sans appelant : `getLighthouseRatesForDate` et `getDEdgeInventoryForDate` (à supprimer dans le chantier Hub) ; l'en-tête de `dedgeConnectivityService.ts` cite des noms d'API D-EDGE non vérifiables.

### 11/12/2026 — Reconstruction planning tarifaire / configuration / inventaire
- Écrans AI Studio de `main` reconstruits sur le socle (onglet « Planning tarifaire ») ; backend de `main` non repris. Détail : `docs/RATE_PLANNING_REBUILD.md`.
- Migration additive `20261211120000_rate_planning_configuration_inventory.sql` : 4 tables, RLS par hôtel, écritures uniquement via RPC versionnées et auditées. **Écrite et testée en local, non appliquée** au Supabase réel.
- Aucun envoi vers PMS ou channel manager ; la décision sur les recommandations reste dans le RM Decision Center.
- Tests : 50/50, test SQL RLS + contre-tests, parcours navigateur (voir `docs/TEST_REPORT.md` §3).

### 11/12/2026 — Phases 4 et 13 (moteur de recommandation, référentiel KPI)
- Référentiel KPI unique `supabase/functions/revenue-api/_shared/kpi.ts`, partagé Edge Function et frontend : pickup J-1/J-3/J-7 par photos horodatées, brut/net, agrégats sans moyenne de ratios.
- Moteur extrait en fonction pure rejouable (`pricingEngine.ts`), 9 défauts corrigés dont 3 à fort impact métier : concurrence comparée au tarif de chaque typologie (baisse systématique des suites), TO brut lointain lu comme demande faible, génération bloquée après la première décision.
- Migration additive `20261211150000_recommendation_reproposal_after_decision.sql` : **écrite et testée en local, non appliquée**.
- Harnais de backtest en boucle ouverte + jeu synthétique étiqueté ; aucun backtest réel possible (aucune réservation en base).
- KPI fabriqués retirés ou requalifiés : page Rapports (données figées présentées comme réelles), calendrier marché (ADR et ADR compset inventés, TO heuristique).

### 11/12/2026 — Phase 10 (import de fichiers et saisie manuelle)
- Assistant d'import générique (Excel, CSV, JSON) : détection et mapping des colonnes, contrôle avant écriture, doublons, incohérences, modèles réutilisables, rapport d'anomalies, historique, annulation auditée d'un import. Imports dédiés Topsys planning et Lighthouse conservés.
- Saisie manuelle en tableau : performance journalière, tarifs concurrents, demande marché, objectifs budgétaires ; recopie, collage Excel. Pickup non saisissable (calculé).
- Migration additive `20261211170000_manual_data_ingestion.sql` (renommée : collision de version avec `20261211150000`) : **écrite et testée en local, non appliquée**.
- Colonnes de données personnelles détectées et jamais stockées.
- Défaut préexistant corrigé : portefeuille hôtelier non rechargé après connexion.
- Limite : le moteur et les KPI ne lisent pas encore les réservations détaillées, tarifs concurrents saisis, demande et budget.

### 11/12/2026 — Données importées branchées sur le moteur et les KPI (phases 4, 12, 13)
- Constat : un import ne changeait aucune recommandation. Les tables d'import n'étaient pas lues, et la performance journalière (niveau hôtel) était ignorée par le moteur, qui ne lisait que des lignes par typologie.
- Moteur `pricing_v3_1_room_type` : carnet et pickup reconstitués des réservations détaillées, lus dans une seule source PMS de référence (D-EDGE jamais additionné, seulement rapproché par référence canal) ; repli « hôtel entier » étiqueté ; tarifs concurrents et demande marché saisis fusionnés avec Lighthouse par concurrent. Origine de chaque apport dans `dataProvenance` et dans la preuve.
- Nouvelle route `GET performance-summary` : indicateurs de réservation et écart au budget via le référentiel KPI ; rien de global sans source complète. Aucun écran ne la consomme encore.
- Supprimés : second moteur `predictiveRevenueEngine.ts` (et son bouton), troisième générateur de prix dans l'import Lighthouse (`generateLighthouseAIAlerts`, BAR + 25 € codé en dur), générateurs D-EDGE/Lighthouse fictifs, deux graphiques non montés à données inventées.
- Corrigés (signalés par le fil d'audit produit) : 3 routes GET toujours en 404, génération en échec sur jointure ambiguë, compteur `generated` faux.
- Migration additive `20261211190000_expire_superseded_pending_recommendations.sql` (doublons de propositions après changement de version) : **écrite et testée en local, non appliquée** ; à appliquer avant de déployer l'Edge Function.
- ~~Ouvert : la prévision baseline ignore le carnet~~ : **corrigé le 11/12** (plancher au carnet confirmé, voir `docs/CONNECTIVITY_ARCHITECTURE.md` §10). Reste : un modèle pickup additif, qui exige des photos de carnet historiques.
- Détail : `docs/IMPORTED_DATA_IN_ENGINE.md`, tests `docs/TEST_REPORT.md` §6.

### 11/12/2026 — Phase 2 (audit produit page par page)
- Harnais local complet : PostgreSQL 16 + toutes les migrations, PostgREST, Edge Function servie par Deno, Vite ; données synthétiques étiquetées ; parcours Playwright des 12 écrans (RM et lecteur, 1440/1280/390 px).
- Trouvé côté API et corrigé par le fil moteur : routes GET en 404 (aucune recommandation affichable), génération en échec (jointure ambiguë), compteur « générées » faux, doublons de version, réalisé importé ignoré.
- Corrigé côté écrans : débordement horizontal sur toutes les pages, Décisions RM ajouté au menu, en-tête Pricing (faux badge « connectés », 45 ch. et Folkestone codés en dur, date figée), fiche hôtel vide qui effaçait catégorie et capacité, Prévisions reconstruite sur l'API, Rapports et Vacances scolaires reconstruits sur le réalisé réel (chiffres inventés retirés), onglet « Recommandations IA » mort retiré, libellés TO heuristique.
- Reste : Flowboard sans indicateurs RMS, configuration moteur en JSON brut, doublons d'écrans ; voir `docs/PRODUCT_AUDIT.md` §5.

### 11/12/2026 — Phases 3 et 15 (cockpit et écrans de décision)
- Flowboard devenu cockpit RMS et page d'accueil ; Décisions RM en langage hôtelier groupé par nuit avec panneau « Pourquoi » et validation par lot ; configuration du moteur en formulaire guidé validé par le moteur ; doublons Pricing et Heatmap regroupés.
- Aucune route, migration ou règle du moteur modifiée. Captures avant/après sur données synthétiques hors dépôt.
- Reste : regrouper les trois veilles, tension de marché avec carnet, compteurs Veille événementielle, vue mobile carte de Décisions RM.

### 11/12/2026 — Phases 8, 11 et 12 (Connectivity Hub, API v1, n8n, réconciliation)
- Hub en Ports & Adapters dans `supabase/functions/revenue-api/_shared/connectivity/` : modèle canonique (5 jeux), registre de 15 connecteurs avec maturité prouvée (prévu, préparé, simulé, testé en sandbox, validé en réel), priorité des sources par jeu, réconciliation, historique unifié sur `data_ingestion_jobs`. Import de fichier et saisie manuelle déclarés comme adaptateurs, non réécrits.
- API d'intégration v1 entrante uniquement (`/v1/…`) : dépôt idempotent (clé ou empreinte), historique, fraîcheur par flux, réconciliation. Spec OpenAPI 3.1 générée du code, validée par Redocly, tests de contrat.
- Adaptateur Apaleo en lecture (réservations) : **simulé**, construit d'après un client tiers car la doc Apaleo n'était pas joignable d'ici ; non testé en sandbox.
- 3 workflows n8n importables (dépôt par webhook, tarifs concurrents par courriel CSV, alerte de fraîcheur), jeton utilisateur, aucun secret.
- Prévision baseline : plancher au carnet confirmé (défaut 61 % prévu / 82 % OTB corrigé).
- Aucune migration ajoutée ; Edge Function non déployée ; aucune route exécutée contre une vraie base. `src/services/dedgeConnectivityService.ts` (sans importeur) supprimé.

### 11/12/2026 — Phase 17 (sécurité et isolation multi-hôtels)
- Critique, dans les migrations : `rm_decision_audit_logs` n'a jamais eu la RLS activée ; avec la clé publique, n'importe qui pouvait lire, falsifier ou effacer le journal des décisions de tous les hôtels. Base réelle probablement protégée (advisor du 15/11 sans erreur RLS), à confirmer par `scripts/security/live_security_check.sql`.
- Migration additive `20261211230000_security_hardening_integration_role.sql` : RLS du journal, rôle `integration` (compte n8n limité à l'ingestion, sur ses hôtels rattachés), décisions tarifaires impossibles hors `record_rm_decision`, journal au nom de l'appelant, limitation de débit des jobs (429), secrets en clair refusés dans `integration_connections`, journal événementiel isolé par hôtel, `anon` sans droit, nouveaux comptes Auth en `analyst`. **Écrite et testée en local, non appliquée.**
- Edge Function : compte `integration` limité à `/v1`, réconciliation refusée, 429. `vercel.json` : en-têtes de sécurité (sans CSP).
- Preuve du scénario 25 : `supabase/tests/multi_hotel_isolation.sql` (dans la CI).
- Ouvert : droits par hôtel pour les revenue managers de groupes, journal des changements de rôles, CSP, limites de lecture, sauvegardes non vérifiées.

### 11/12/2026 — Phase 14 (veille événementielle et intelligence de marché)
- Constat : aucun chemin d'entrée des événements dans l'application (boutons factices), vérification de source simulée (« HTTP 200, 99 % »), agent Gemini et événements Paris 2027 en code mort, vacances 2027-28 extrapolées et dates 2026 zone C fausses, tension de marché inventée, signal événement qui pouvait baisser la demande. Détail : `docs/EVENT_INTELLIGENCE.md` §1.
- Fait : calendrier officiel FR sourcé, propositions d'événements avec preuves obligatoires (liens d'IA générative refusés), publication par `super_admin` (RPC, migration `20261211213000`), signal événement `pricing_v3_2_room_type` avec fenêtre d'impact et exclusions, écrans de veille regroupés avec une file de validation, tension calculée sur prévision/carnet.
- Non validé : aucune donnée réelle, échelles conventionnelles, effet vacances non mesuré, temps de trajet non calculé, import Excel d'événements non reconstruit.

### 11/12/2026 — Phases 16, 18 et 19 (campagne finale, rapport)
- État de référence rejoué : 178/178, SQL 6/6, CI verte sur `64d3afc`. Non reproductibles : parcours navigateur antérieurs (harnais disparu), import Lighthouse « sur le vrai fichier ».
- 25 scénarios obligatoires en une suite (`src/domain/mandatoryScenarios.test.ts`) : 203/203. Deux défauts réels corrigés : inversion de hiérarchie entre typologies (moteur `pricing_v3_3_room_type`, maintien + arbitrage RM) et réservation fantôme après modification.
- Performance mesurée : moteur 2 920 cellules en 82 ms ; carnet 8 000 résas × 30 exports 2,55 s → 0,59 s ; planning 365 × 10 rendu en 398 ms ; JS initial 92,7 kB gzip.
- Bloquant identifié, non corrigé : plafond de 10 000 lignes de réservations par génération (B1), franchi en 2 à 4 semaines d'exports quotidiens.
- Documents : `RMS_ARCHITECTURE`, `DEPLOYMENT_GUIDE`, `ROLLBACK_PLAN`, `GO_NO_GO`, `USER_GUIDE`, `FINAL_REPORT`. Verdict : NO GO commercial, socle prêt pour un pilote en préproduction sous conditions.

### 12/12/2026 — Plafond de lecture des réservations (B1) et troncatures silencieuses
- Constat : le plafond réel était **1 000 lignes sans erreur** (réglage « Max rows » de Supabase), pas 10 000 ; le contrôle 413 ne se déclenchait jamais. Même troncature silencieuse dans une trentaine d'autres lectures (recommandations, prévisions, historique 3 ans, grille de saisie, rapprochement…). Défauts trouvés en chemin : fantôme d'une réservation déplacée hors période ; CA reconstitué dépendant de l'ordre de lecture (± 0,01 €).
- Fait : fonction SQL `reservation_events_engine_window` (migration `20261212090000`, additive, **non appliquée**) qui ne transmet que l'état initial, les changements et la couverture des exports ; `readAllPages` (pagination robuste, plafond explicite, 413 nommé) sur toutes les lectures concernées ; libellé du rapport d'anomalies tronqué.
- Preuves (synthétiques) : 218/218, SQL 7/7, carnet identique à l'historique brut jusqu'à 480 527 observations en PostgreSQL local, Excel de 60 000 réservations lu et écrit en entier (`TEST_REPORT.md` §13).
- Reste : stockage en réservations × exports (lecture côté base linéaire, ≈ 1,5 s à 275 000 observations parcourues) ; dédoublonnage à l'import à concevoir sur de vrais exports ; rien mesuré sur Supabase.

### 11/12/2026 (soir) — Premiers exports réels : D-EDGE BookingExport et Lighthouse
- Reçus de Wali : export réservations D-EDGE (1 616 lignes, arrivées du 11/12/2026 au 13/12/2027, aucune nuit passée) et export Lighthouse (91 nuits, compset de 10). Fichiers jamais versionnés (données personnelles) ; analyse en agrégats seulement : `docs/REAL_EXPORTS_VALIDATION.md`.
- Défauts réels trouvés et corrigés : 1 615/1 616 lignes D-EDGE rejetées (mauvaise colonne prise pour le numéro) ; toutes les dates Excel reculées d'un jour à Paris (dérive SheetJS) ; évolutions Lighthouse = tarif au lieu de l'écart ; « LOS2 » lu comme 2 € ; moteur qui baissait de 5 % des nuits dont le carnet dépasse la capacité (garde-fou, `pricing_v3_4_room_type`). Modèle d'import D-EDGE fourni.
- Anomalie de données, non résolue : D-EDGE porte jusqu'à 207 chambres actives par nuit pour 45 chambres, alors que l'hôtel est encore en vente ce jour-là. Question posée à Wali.
- Backtest : impossible (aucune nuit passée, aucun réalisé). Preuves : 225/225 ; tests de format sur fixtures synthétiques reproduisant la structure exacte, en heure de Paris.

### 11/12/2026 (nuit) — Carnet attendu (réservations « visa » annulées à J-3)
- Wali confirme l'anomalie : réservations pour visas, annulées vers J-3. Ajout d'un carnet attendu déterministe (survie par canal et par délai avant l'arrivée, estimée sur les annulations observées), affiché à côté du carnet brut dans Rapports, avec méthode et limites : `docs/EXPECTED_ON_THE_BOOKS.md`.
- Sur l'export réel : nuit du 21/12, 207 chambres brutes → 33,8 attendues (en plafond) ; Agoda porte 119 des 207 et 45 des 67 annulations à 1-4 jours de l'arrivée. Biais majeur déclaré : taux des tranches courtes mesurés sur 4 jours d'arrivées en pleine vague, probablement trop pessimistes pour janvier-mars.
- Correctif : canal du modèle D-EDGE = « Partenaire de distribution ». Le moteur lit toujours le carnet brut (branchement seulement après backtest). Leviers par canal listés comme hypothèses.

### 11/12/2026 (nuit) — Rapport Topsys « NUMEROS » (PDF)
- Planning chambres Topsys 11/12-07/01, lu hors produit (coordonnées des caractères), contrôlé 28/28 nuits contre la ligne « Libres ». 21/12 : 21 chambres réelles occupées au PMS, 24 lignes fictives, 207 actives D-EDGE, 33,8 attendues. Occupation réelle 15-31/12 : 46,8 %. PDF non importable de façon fiable (noms, aucun identifiant) : demander l'export Excel/CSV. `docs/REAL_EXPORTS_VALIDATION.md` §6.

### 12/12/2026 (nuit) — Moteur `pricing_v3_5` : revue critique, tests par propriétés, carnet attendu, restrictions, calibration

- Revue critique (`RECOMMENDATION_ENGINE.md` §0) : 9 défauts corrigés (sources redondantes comptées deux fois, renormalisation qui durcit la proposition quand une source manque, variation « journalière » non journalière, baisse sous le marché par réflexe, carnet gonflé de fantômes, délai UTC, ordre de lecture, NRF égal au flexible après arrondi, garde-fou qui pouvait créer une baisse), 7 fragilités déclarées ou bornées.
- Carnet attendu branché en garde-fou prudent (ne peut que modérer), restrictions de séjour proposées sur profils significatifs (Wilson), déclaration `knowledge` (maturité `cold_start`), protocole de calibration avec critères de rejet écrits d'avance et script `scripts/calibration/prepare.ts`.
- 31 tests nouveaux, synthétiques ; aucun gain de chiffre d'affaires revendiqué. Rien appliqué au Supabase réel, aucune migration.

## Prochains chantiers recommandés (par priorité)

1. ~~Planning tarifaire et configuration tarifaire~~ : **fait le 11/12 (reconstruit, pas porté ; les 7 tests en échec de la recette de `main` portaient sur du code non repris)**. Restent : application de la migration sur un environnement isolé, domaines de configuration de `main` non repris (saisons, segments, canaux), envoi PMS volontairement absent.
2. **Ingestion des données réelles** de Folkestone Opéra (planning Topsys, Lighthouse, puis D-EDGE réservations) dans un environnement Supabase isolé (branche ou preprod), pour disposer enfin de données exploitables.
3. ~~Moteur de recommandation~~ : **refondu le 11/12**. Restent : calibrage sur l'historique réel (courbe de montée en charge, échelles), suppression du second moteur `predictiveRevenueEngine.ts`, reconstruction de la page Rapports sur les données importées.
4. ~~Audit produit page par page~~ : **fait le 11/12** ; suite = priorités design de `docs/PRODUCT_AUDIT.md` §5 (Flowboard cockpit RMS en premier).
5. ~~Connectivity Hub~~ : **fait côté serveur le 11/12**. Reste la page connectivité (phase 9) branchée sur `/v1/connectors`, `connectivity-status` et `reconciliation`, sans reprendre les états simulés de `main`.

## Actions humaines en attente

Liste consolidée et ordonnée : `docs/FINAL_REPORT.md` §27 (vos actions) et §26 (partenaires). Le détail historique ci-dessous reste valable.


- **Carnet attendu** : envoyer un export D-EDGE sans filtre d'arrivée (12 mois de séjours passés) et un nouvel export vers le 23/12 pour confronter la prévision consignée dans `docs/EXPECTED_ON_THE_BOOKS.md` §3 aux arrivées réelles ; vérifier la politique d'annulation des tarifs Agoda.

- **Phase 10** : fournir un export réel anonymisé (sans noms clients) de la liste des réservations Topsys et de D-EDGE, et le fichier de budget de l'hôtel, pour valider les formats. Ne pas les déposer dans le dépôt GitHub (public). Appliquer `20261211170000_manual_data_ingestion.sql` sur la même branche Supabase/preprod que les autres migrations, après avoir vérifié l'absence de doublons dans les snapshots (`docs/MANUAL_DATA_INGESTION.md` §9, point 5).

- Appliquer `20261211120000_rate_planning_configuration_inventory.sql` d'abord sur une branche Supabase ou une preprod (jamais directement en production), puis vérifier l'onglet Planning avec le planning Topsys importé.

- Connectivity Hub : ouvrir un compte développeur Apaleo (gratuit) pour tester l'adaptateur en sandbox ; décider de la création d'un rôle « intégration » limité à l'ingestion avant de brancher n8n (aujourd'hui un compte technique n8n est un revenue manager complet).

- Connectivité (détail dans `docs/PMS_INTEGRATION_MATRIX.md` §5) : savoir si le Topsys du pilote est la version « My apaleo » ; demander l'accord écrit d'affichage et le prix de l'add-on API à Lighthouse ; ouvrir une demande de partenariat RMS D-EDGE ; contacter Medialog, THAÏS et Septeo.

- Appliquer `20261211190000_expire_superseded_pending_recommendations.sql` (après `20261211150000`) avant de déployer l'Edge Function `revenue-api` de ce lot ; sinon les propositions `pricing_v3_room_type` en attente restent à côté des nouvelles.
- Appliquer `20261211150000_recommendation_reproposal_after_decision.sql` sur la même branche Supabase/preprod, puis renseigner dans `pricing_v1` une courbe `occupancy_pace_curve` et `pickup_scale_pct_of_capacity` (voir `docs/RECOMMENDATION_ENGINE.md` §8).
- Restreindre ou régénérer la clé Google Maps exposée dans l'historique public, puis la fournir via `VITE_GOOGLE_MAPS_API_KEY` dans Vercel.
- Vérifier dans Vercel quelle branche est configurée comme production pour `mon-flowtym-rms`.
- Appliquer `20261212090000_reservation_engine_window.sql` (après `20261211170000`) sur la même branche Supabase/preprod avant de déployer l'Edge Function ; relever *Project Settings > API > Max rows*.
- Export D-EDGE quotidien : se limiter aux séjours à venir et aux réservations modifiées récemment ; l'historique complet ne s'importe qu'une fois (le stockage croît en réservations × exports, `TEST_REPORT.md` §13.4).
- Activer la protection contre les mots de passe compromis dans Supabase Auth.
- **Sécurité (phase 17)** : exécuter `scripts/security/live_security_check.sql` dans le SQL Editor (lecture seule) et transmettre le résultat ; si la requête 2 renvoie une ligne, appliquer le correctif minimal de `docs/SECURITY_AUDIT.md` §1. Appliquer `20261211230000` après les autres migrations, sur branche ou préproduction d'abord. Vérifier l'inscription publique désactivée, l'offre de sauvegarde, et décider des droits par hôtel pour les groupes (`SECURITY_AUDIT.md` §8).
- ~~Fournir l'export D-EDGE réservations~~ : reçu le 11/12 (`REAL_EXPORTS_VALIDATION.md`). Reste : expliquer le carnet D-EDGE supérieur à la capacité (207 chambres pour 45), fournir la liste Topsys (12 mois passés + futur, sans noms), le réalisé quotidien 12-24 mois, un export D-EDGE incluant les arrivées passées, et la base des montants D-EDGE (TTC, commission).
- Donner accès au projet Supabase `aliploqizujgovnlgjvg` au connecteur, ou créer une branche/preprod, pour vérifier l'état live et tester les migrations hors production.
- **Phase 14** : appliquer `20261211213000_event_suggestion_publication.sql` après `20261211190000` (même branche/preprod) ; désigner au moins un compte `super_admin` pour publier les événements ; configurer `event_impact_v1` et, si souhaité, `pricing_v1.event_signal` pour Folkestone Opéra.
