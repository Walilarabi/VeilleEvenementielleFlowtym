# FLOWTYM RMS — Audit produit page par page (phase 2)

Date : 11/12/2026. Branche : `feat/flowtym-rms-next-generation`. Auteur : fil « audit produit ».

## 1. Méthode et limites

- Application lancée **en local** sur des données **synthétiques étiquetées** (« Hôtel Synthétique Démo », 40 chambres, 3 typologies, concurrents « Concurrent Fictif Alpha… Delta », 365 jours de réalisé, carnet OTB 90 jours, 3 événements fictifs). Aucune donnée hôtelière réelle, aucun appel au Supabase réel.
- Pile locale : PostgreSQL 16 avec toutes les migrations du dépôt, PostgREST 12.2.12, l'Edge Function `revenue-api` du dépôt servie par Deno 2.9.9 (seule l'authentification est émulée par un petit proxy local qui signe des JWT), Vite. Le harnais et le jeu de données restent hors dépôt.
- Parcours Playwright des 12 écrans (rôle revenue manager et rôle lecteur), à 1440 px, 1280 px et 390 px ; relevé des erreurs console et des réponses HTTP ≥ 400 ; chiffres affichés recoupés par requête SQL.
- Non vérifié : comportement sur le projet Supabase réel, données réelles, tablette (768 px) écran par écran, accessibilité au lecteur d'écran, performances réseau réelles.
- Captures avant/après : dossier de projet `audit-produit/` (préfixe `test-local-donnees-synthetiques-`).

## 2. Verdict franc

L'application a progressé (moteur unique, référentiel KPI, planning reconstruit, import), mais avant cet audit **plusieurs écrans mentaient encore** à l'utilisateur, et le cœur du produit (recommandation → décision) **ne pouvait pas fonctionner** :

1. **Aucune recommandation ne pouvait s'afficher** : les routes GET `recommendations-v2-status`, `recommendations-v2` et `historical-import-v2-status` étaient placées après la garde « POST uniquement » de l'Edge Function, donc toujours en 404. L'écran Pricing affichait en permanence « l'Edge Function v2 n'est pas encore déployée ».
2. **La génération échouait** : jointure PostgREST ambiguë `event_hotel_impacts` → `event_occurrences` (deux clés étrangères depuis la migration `20261113000400`).
3. **Le compteur mentait** : « ✓ 90 recommandations calculées et enregistrées » alors que 0 ligne était écrite (toutes ignorées).
4. **Pages entièrement fictives présentées comme réelles** : vacances scolaires (« 88,5 % », « 187 992 € », marchés émetteurs, mention « Sources PMS Night Audit clôturées (Opera / Protel) », identiques pour tout hôtel) ; Rapports (bandeau « démonstration » mais badges « EN DIRECT · AUJOURD'HUI », « RÉALISÉ », 42 ch. vendues sur 44 pour un hôtel de 40) ; Prévisions (« l'hôtel ne dispose pas d'historique » affiché même avec 365 jours importés).
5. **Mono-hôtel déguisé** : « Grand Hôtel Folkestone Opéra · 45 chambres », « Capacité totale : 45 chambres », date d'observation figée au 04/11/2026 et badge vert « D-EDGE CRS & Lighthouse connectés (5 concurrents) » affichés pour n'importe quel hôtel, alors que la page Connectivité dit « aucune intégration ».
6. **Le Centre de décisions RM, seul écran où l'on accepte ou rejette un tarif, n'était pas dans le menu** (accessible uniquement par un bouton du Flowboard ou la palette de commandes).

Les points 1 à 3 relevaient de la couche API : signalés au fil moteur/données, corrigés par lui (`a93ed1a`, `900f1c9`, `9938fa4`) et revérifiés sur le harnais. Les points 4 à 6 sont corrigés dans ce lot.

## 3. Matrice

États : ✅ conforme · 🟡 utilisable avec réserves · 🔴 trompeur ou cassé · ⚪ vide/placeholder honnête.

| Page | Fonctionnalité | État avant | Anomalies | Amélioration (fait = ✔) | Tests |
|---|---|---|---|---|---|
| Global | En-tête (sélecteur d'hôtel, recherche, thème, profil) | 🔴 | Débordement horizontal de 170 px à 1440 px et 1280 px (page plus large que l'écran sur **tous** les écrans) ; 490 px à 390 px ; libellé « Event Intelligence » pour un RMS ; nom par défaut « Wali Larabi » si l'utilisateur n'a pas de nom ; cloche sans nom accessible | ✔ Sélecteur tronqué, bloc segment/ADR et libellé du thème réservés aux très grands écrans, marque masquée sous 640 px ; libellé « RMS » ; nom par défaut neutre ; `aria-label` | Largeur de défilement = largeur d'écran à 1440, 1280 et 390 px sur les 12 écrans |
| Global | Menu latéral | 🔴 | Centre de décisions absent ; ordre sans logique métier ; libellés anglais (« Demand Forecast », « Reports ») ; nom par défaut « Nabil Amrani » | ✔ « Décisions RM » ajouté en 2ᵉ position ; ordre = journée du RM (situation, décisions, tarifs, prévision, marché, données, administration) ; libellés français | Parcours des 12 entrées |
| Flowboard | Accueil | 🟡 | Ne montre que des compteurs d'événements **validés** : un RMS dont l'accueil n'affiche ni carnet, ni TO, ni pickup, ni recommandations en attente ; 3 impacts « à revoir » invisibles | Non fait (priorité design n° 1, §5) | Capture |
| Décisions RM | Liste et décision | 🟡 | Fonctionne (90 recommandations, Valider/Modifier/Rejeter, preuves) ; colonne Actions coupée à droite ; codes techniques bruts montrés à l'hôtelier (`no_fresh_pickup`, `HOLD_INSUFFICIENT_DATA`) ; dates ISO ; 90 lignes à plat sans regroupement par date ni pagination | ✔ Accessible depuis le menu. Reste : libellés métier, regroupement par date, actions collantes | Lecture API OK (RM et lecteur) ; doublons de version expirés (`900f1c9`) vérifiés : 90 en attente, 90 expirées |
| Pricing Intelligent | En-tête et sources | 🔴 | Badge « connectés » faux ; 45 chambres et Folkestone codés en dur ; date d'observation figée | ✔ Badge calculé (connexions actives, concurrents suivis), dernier relevé concurrentiel réel, capacité de l'hôtel ou « non renseignée » | Capture avant/après |
| Pricing Intelligent | Recommandations persistées | 🔴 → 🟡 | Jamais affichées (404) ; toast mensonger ; **doublon** avec le Centre de décisions (même liste, mêmes boutons, deux écrans) ; page de 17 000 px de haut | Correctifs API par l'autre fil ; affichage `generated` réel. Reste : supprimer la liste en double ici, garder un résumé + lien | Génération : 90 enregistrées = 90 cellules |
| Pricing Intelligent | Grille « 21 colonnes », Apprentissage, Backtesting | ⚪ | Grille alimentée par l'ancien stockage local, vide ; onglets « (0) » ; titre sur 3 lignes | Non fait : à fusionner avec le planning tarifaire | — |
| Pricing › Veille Lighthouse | Analyse d'import | 🟡 | Libellés « Folkestone Opéra » pour tout hôtel ; onglet « Recommandations IA » et bouton « Appliquer » morts (générateur retiré), qui enregistraient la décision au nom codé en dur « Wali Larabi » | ✔ Libellés = hôtel sélectionné ; onglet et bouton morts retirés (les recommandations vivent dans Décisions RM). Reste : liste de compset `FOLKESTONE_PRIMARY_COMPSET_NAMES` codée en dur | tsc, build |
| Planning tarifaire | Planning, configuration, inventaire | ✅ | Reconstruit précédemment (voir `RATE_PLANNING_REBUILD.md`) ; onglets débordaient à 390 px | ✔ Onglets défilables | Mobile 390 px |
| Prévisions de demande | Prévision | 🔴 | Écran statique affirmant l'absence d'historique, même avec 365 jours importés ; route `forecasts/baseline` existante mais jamais appelée | ✔ Écran reconstruit : prévision P10/P50/P90 par méthode, carnet OTB superposé, « prévision − carnet », bouton de calcul (RM), « Lecture seule » (lecteur), état vide honnête | 60 dates calculées ; capture RM et lecteur. **Limite** : la baseline ignore le carnet (61 % prévus sur des dates déjà à 82 %), signalée à l'autre fil |
| Analyse du marché | Calendrier de tension | 🟡 | « TO Prévisionnel 48 % » alors que c'est une heuristique d'événements ; 90 jours « faible demande / opportunité » alors que le carnet de l'hôtel est à 85 % ; graphique vide ; bouton « Aujourd'hui (Nov. 2026 – Janv. 2027) » figé | ✔ « TO indicatif (heuristique) » + mention « ce n'est pas une prévision » ; bouton « Revenir à aujourd'hui ». ✔ (phase 14) tension = max(remplissage prévision sinon carnet ; événements validés), dates sans donnée « inconnues » | Capture, tests unitaires |
| Analyse du marché | Vacances scolaires | 🔴 | Chiffres, segments, marchés émetteurs et sources entièrement inventés, identiques pour tout hôtel | ✔ Reconstruit : réalisé importé par période de vacances (calendrier officiel du dépôt), comparé aux mêmes dates N-1 et N-2, jours couverts, export CSV ; segments non affichés sans donnée segmentée | Toussaint : 51,3 % / ADR 140,36 €, identique au SQL |
| Veille événementielle | Liste, calendrier, imports | 🟡 | Badge « Base de démonstration » fixe alors que les données viennent de la base ; compteurs contradictoires (« 0 Total événements », « Tous 11 », « 57 événements affichés ») ; les impacts « à revoir » n'apparaissent nulle part dans la liste | ✔ Badge retiré. ✔ (phase 14) compteurs calculés, onglet « File de validation » avec badge, faux vérificateur de source supprimé (`EVENT_INTELLIGENCE.md`) | Capture, tests unitaires |
| Veille géographique | Carte | ⚪ | Placeholder honnête mais entrée de menu sans fonction | ✔ (phase 14) entrée de menu retirée | tsc |
| Données & Inventaire | Imports et saisie | ✅ | Testé précédemment (`MANUAL_DATA_INGESTION.md`) | — | Pas d'erreur console |
| Connectivité | Connexions | ⚪ | Honnête (« aucune intégration ») | — | — |
| Rapports | Rapport d'activité | 🔴 | 1 200 lignes de chiffres figés badgés « en direct » ; exports CSV de données fictives annoncés « 100 % opérationnels » ; décisions attribuées à « Nabil Amrani » | ✔ Reconstruit sur `performance-summary` (réalisé, carnet, budget) et le journal réel des décisions ; périodes 30 j / mois / mois précédent / 30 j à venir ; N-1 ; exports CSV des vraies données ; PDF et envois automatiques déclarés indisponibles | 30 derniers jours : 693 nuitées / 1 200, TO 57,75 %, ADR 151,85 €, RevPAR 87,69 €, identiques au SQL et à l'API |
| Paramètres | Fiche hôtel | 🔴 | Formulaire vide à l'ouverture ; enregistrer obligeait à tout ressaisir et **effaçait catégorie et nombre de chambres** | ✔ Pré-rempli depuis la fiche enregistrée | Capture avant/après |
| Paramètres | Revenue Management (`pricing_v1`) | 🟡 | Configuration du moteur saisie en **JSON brut** dans une zone de texte : inutilisable par un hôtelier, sans validation champ par champ | Reste : formulaire guidé avec valeurs par défaut expliquées (priorité design n° 2) | Enregistrement via API testé |

## 4. Code mort ou fictif encore présent (non monté, à supprimer)

- `src/data/schoolHolidaysHistoricalData.ts` (chiffres de vacances inventés, plus utilisé), `src/data/mockData.ts` (non importé), `src/data/hotelRoomTypologies.ts` (profil « Folkestone » appliqué par défaut à **tout** hôtel par `getHotelInventoryProfile`, encore utilisé par `SchoolHolidayDetailModal` et `schoolHolidaysImpactEngine` : historique d'occupation en vacances inventé).
- `src/services/rmDecisionService.ts` (alertes initiales fictives, décideur par défaut « Wali Larabi »), `historicalDataService.ts` (`importedBy: 'Wali Larabi'`), `components/reports/MonthlyOwnerReportView.tsx`, `automations/WeeklyMondayDigestConfigModal.tsx`, `automations/SlackParityMonitorModal.tsx` (plus importés).
- `HotelDataExcelUploadSection.tsx` : en-tête d'export « Folkestone Opéra ».

## 5. Ce qui reste à faire côté design et ergonomie (priorisé)

> Mise à jour 11/12 : priorités 1, 2 et 3 faites, 4 en partie, 10 en partie (composants communs `src/components/ui/primitives.tsx`). Détail dans `docs/REVENUE_COCKPIT.md`.

1. **[Fait]** **Flowboard = cockpit RMS** : carnet et TO des 7/30 prochains jours, pickup J-1/J-7, recommandations en attente (lien Décisions RM), écart au budget, alertes de données périmées ; les événements deviennent un bloc parmi d'autres. Aujourd'hui l'accueil d'un RMS ne parle que d'événements.
2. **[Fait, sans valeurs par défaut inventées]** **Configuration du moteur sans JSON** : formulaire guidé (poids, seuils, bornes, courbe de montée en charge) avec valeurs par défaut justifiées et aperçu de l'effet.
3. **[Fait]** **Décisions RM** : libellés métier à la place des codes, regroupement par date (une ligne par nuit, typologies dépliables), actions collantes, filtres par écart et par confiance, décision par lot (« valider toutes les SUP du week-end »).
4. **[En partie : liste Pricing et Heatmap faits ; grille 21 colonnes masquée quand vide ; veille géographique retirée en phase 14 ; Analyse du marché (demande) et Veille événementielle (catalogue et validation) gardées séparées]** **Supprimer les doublons** : liste de recommandations en double dans Pricing ; grille « 21 colonnes » vide à fusionner dans le planning tarifaire ; trois entrées « veille » (marché, événementielle, géographique) à regrouper en une « Demande & marché ».
5. **[Fait, phase 14]** **Tension de marché branchée sur l'hôtel** : intégrer carnet et prévision ; aujourd'hui un hôtel plein à 85 % voit « faible demande, opportunité » sur 90 jours.
6. **[Fait, phase 14]** **Compteurs cohérents** dans Veille événementielle et file « impacts à valider » visible.
7. **Densité et hiérarchie** : titres sur 3 lignes (Pricing), badges « NOUVEAU / 5 ONGLETS » sans valeur, pages de 17 000 px ; pagination ou virtualisation des tableaux, états de chargement squelettes au lieu de textes.
8. **Mobile et tablette** : plus de débordement, mais les tableaux larges restent à défilement horizontal ; prévoir une vue carte pour Décisions RM sur téléphone. Tablette (768 px) non auditée écran par écran.
9. **Accessibilité** : de nombreux boutons-icônes sans nom accessible hors menu, contrastes des textes gris 10–11 px à vérifier (audit WCAG dédié).
10. **Design system** : 4 variantes de cartes KPI différentes selon les pages ; extraire un composant `Kpi`, une `EmptyState`, une `PageHeader` communs (les écrans Prévisions, Rapports et Vacances en posent la base).

## 6. Signalé à la couche données/moteur (fil parallèle)

Corrigé par ce fil, revérifié sur le harnais : routes GET en 404 (`a93ed1a`), jointure ambiguë (`a93ed1a`), compteur `generated` (`a93ed1a`), doublons de propositions après changement de version (`900f1c9`, migration `20261211190000` non appliquée en réel), réalisé importé absent de `performance-summary` (`900f1c9`), statut `real` ignoré (`9938fa4`).

Ouvert : ~~prévision baseline qui ignore le carnet~~ (corrigé le 11/12, plancher au carnet)  ; ~~tension de marché sans le carnet~~ (corrigé en phase 14) ; `FOLKESTONE_PRIMARY_COMPSET_NAMES` ; profil d'inventaire « Folkestone » par défaut (§4).
