# Cockpit Revenue (Flowboard) et écrans de décision

Mise à jour : 11/12/2026. Phase 3 (design) appliquée aux priorités 1 à 4 de `docs/PRODUCT_AUDIT.md` §5, et phase 15 (Revenue Cockpit).
Tout a été vérifié **uniquement sur des données synthétiques locales** (« Hôtel Synthétique Démo », 40 chambres). Aucune donnée réelle, aucune migration, aucun changement du moteur.

## 1. Principe

Le cockpit n'affiche que ce que le référentiel KPI (`supabase/functions/revenue-api/_shared/kpi.ts`) et le moteur existant calculent déjà. Quand une donnée manque, la tuile dit « Indisponible » et pourquoi ; elle ne montre jamais 0 à la place d'une absence.

Sources consommées (aucune route nouvelle) :

| Bloc | Route | Calcul |
|---|---|---|
| Remplissage 7 j / 30 j, prix moyen en carnet | `GET performance-summary` (aujourd'hui → J+29) | `calculateOccupancyPct`, `calculateAdr` |
| Budget du mois | `GET performance-summary` (mois civil en cours, exigé par la comparaison budget) | variance CA hébergement et TO, réalisé + carnet contre objectif. **Ce n'est pas une projection de fin de mois**, c'est écrit sur la tuile. |
| Pickup net 7 jours | `GET recommendations-v2` (preuves du moteur, `signals.pickup.detail.pickups.7d`) | niveau hôtel s'il existe, sinon somme des typologies seulement si toutes sont connues ; sinon indisponible |
| Dates à surveiller, recommandations prioritaires, décisions à prendre | `GET recommendations-v2` (J → J+89) | règles de `src/domain/cockpit.ts` |
| Pression concurrentielle | preuves `compset` du moteur | médiane via `calculateMedian` |
| Carnet 30 j (graphique) | `performance-summary` + `GET forecasts` | prévision affichée si elle existe, budget journalier en ligne de référence |
| État des données | `performance-summary.sources`, dates de génération, `market_demand.observedAt` | périmé au-delà de 48 h |

## 2. Règles des « dates à surveiller » (`COCKPIT_RULES`)

Horizon 30 jours, propositions en attente seulement. Une nuit est signalée si : demande « forte/exceptionnelle » ou « faible » à moins de 21 jours ; score de pickup ≥ 80 ou ≤ 20 ; écart à la médiane concurrente ≥ 10 % dans un sens ou l'autre ; événement validé ; ou proposition bloquée par les données. Priorités = |variation| × urgence (×3 à 7 jours, ×2 à 14 jours). Les règles sont visibles dans l'écran (bouton « Règles »). Ce sont des seuils de lecture, pas de calcul tarifaire : à recalibrer sur l'historique réel.

## 3. Ce qui a changé par écran

- **Flowboard** devient l'accueil par défaut et un cockpit : 6 indicateurs, dates à surveiller, recommandations prioritaires, carnet 30 j, pression concurrentielle, état des données avec liens de correction (import, prévisions, paramètres), événements validés à venir.
- **Décisions RM** : libellés hôteliers (`src/domain/engineLabels.ts`, un code inconnu s'affiche « Code non traduit : X » au lieu d'être masqué), une section par nuit, filtres statut/sens/typologie, panneau « Pourquoi » (signaux utilisés et manquants, garde-fous, JSON technique replié pour l'audit), validation par lot des seules propositions fiables, décisions réservées aux rôles admin et revenue manager.
- **Paramètres → configuration du moteur** : formulaire guidé (`PricingConfigForm.tsx`) qui écrit le même JSON `pricing_v1`, validé dans le navigateur par la fonction du moteur (`parsePricingConfig`). Clés inconnues conservées. Mode expert JSON toujours disponible.
- **Doublons** : la liste de recommandations de Pricing Intelligent devient un résumé avec lien vers Décisions RM (un seul endroit pour décider) ; la grille 21 colonnes vide masque ses indicateurs à 0 € ; l'onglet « Heatmap » de la Veille événementielle renvoie vers Analyse du marché au lieu d'en afficher une copie.

## 4. Limites assumées

- Aucune valeur par défaut n'est pré-remplie dans le formulaire : l'audit demandait des « valeurs par défaut justifiées », mais la doctrine du moteur refuse toute valeur inventée tant qu'aucun historique réel ne la justifie. Les seuls défauts sont ceux déjà documentés par le moteur.
- Sur les données synthétiques, le moteur signale beaucoup de dates (180 propositions en attente sur 90 jours) : le cockpit les trie, il ne les filtre pas.
- Non traités : regroupement des trois entrées « veille » en une seule, tension de marché sans carnet, compteurs de la Veille événementielle (`holidaysCount` codé en dur), file des impacts d'événements à valider, Veille géographique toujours vide, vue carte mobile de Décisions RM, grille 21 colonnes à migrer.
