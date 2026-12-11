# FLOWTYM RMS — Dictionnaire des indicateurs (référentiel KPI)

Dernière mise à jour : 11/12/2026, branche `feat/flowtym-rms-next-generation`.

## 1. Règle d'or

Une seule implémentation : `supabase/functions/revenue-api/_shared/kpi.ts`.

- L'Edge Function `revenue-api` l'importe directement (Deno).
- Le frontend l'importe via `src/domain/revenueMetrics.ts`, qui ne fait que la réexporter.
- Aucun composant ni service ne doit réécrire une formule. Toute modification d'une définition passe par ce fichier, ce document et `src/domain/kpi.test.ts`.

Conventions communes :

| Convention | Règle |
|---|---|
| Valeur inconnue | `null` (dénominateur nul, donnée absente, incohérente). Zéro est une valeur observée. On n'affiche jamais 0 à la place de `null`. |
| Horloge | Aucune fonction ne lit l'heure. L'instant de référence `asOf` est un paramètre : tout calcul est rejouable. |
| Agrégation | Sur plusieurs jours, typologies ou hôtels : on somme numérateurs et dénominateurs, puis on divise. Moyenner des ADR ou des TO journaliers est faux dès que les volumes diffèrent (`summarizePerformance`). |
| Ligne invalide | Elle invalide l'agrégat (`null`) au lieu d'être ignorée en silence. |
| Chiffre d'affaires | Hébergement **net** : hors TVA, hors petit-déjeuner et prestations annexes, hors taxe de séjour, après remises. Les chambres gratuites (complimentary) et à usage interne sont exclues des chambres vendues. |
| Dates | Nuitée = date d'arrivée de la nuit (une réservation du 10 au 12 compte deux nuitées : 10 et 11). |

## 2. Capacité

| Indicateur | Formule | Fonction | Remarques |
|---|---|---|---|
| Chambres-nuits physiques | parc × nombre de nuits | — | Parc déclaré dans `hotels.room_count` ; doit égaler la somme des `hotel_room_types.rooms_count`, sinon le moteur bloque toute variation. |
| Chambres-nuits disponibles | physiques − hors service (OOO) | `calculateAvailableRoomNights` | Les chambres OOS (hors commercialisation temporaire) restent au dénominateur. Inconnu si OOO > parc. |

## 3. Performance

| Indicateur | Formule | Fonction | Unité |
|---|---|---|---|
| Taux d'occupation (TO) | chambres-nuits vendues / chambres-nuits disponibles × 100 | `calculateOccupancyPct` | % ; inconnu si vendues > disponibles |
| ADR (prix moyen) | CA hébergement net / chambres-nuits vendues | `calculateAdr` | devise |
| RevPAR | CA hébergement net / chambres-nuits disponibles | `calculateRevpar` | devise |
| TRevPAR | CA total net (hébergement + annexes) / chambres-nuits disponibles | `calculateTrevpar` | devise ; inconnu si le CA total manque sur une ligne |
| Cohérence RevPAR | RevPAR = TO × ADR / 100 (tolérance 0,05) | `isRevparConsistent` | sert à rejeter un import dont les trois valeurs déclarées se contredisent |
| Durée moyenne de séjour (ALOS) | chambres-nuits / nombre de séjours | `calculateAlos` | nuits |
| Taux d'annulation | chambres-nuits annulées / chambres-nuits réservées brutes × 100 | `calculateCancellationRatePct` | % ; sur la même période de réservation |
| Délai de réservation moyen | Σ(délai × chambres-nuits) / Σ chambres-nuits | `calculateWeightedLeadTimeDays` | jours ; pondéré, pas une moyenne simple par réservation |
| Agrégat de période | sommes puis ratios | `summarizePerformance` | renvoie TO, ADR, RevPAR, TRevPAR |

Exemple de piège évité (test `multi-day ADR…`) : 40 chambres à 200 € puis 5 chambres à 100 €. ADR de la période = 8 500 / 45 = **188,89 €**, et non (200 + 100) / 2 = 150 €.

## 4. Carnet (OTB), pickup et variations

### 4.1 Photo du carnet

Une photo (`OtbSnapshot`) est l'état du carnet d'une nuitée (et d'une typologie) à un instant horodaté `snapshotAt` : chambres OTB et, si connu, CA OTB. En base : lignes de `hotel_reservation_snapshots` dont `pickup_window_hours` est vide.

`otbAsOf(photos, asOf, âgeMax)` = dernière photo prise **au plus tard** à `asOf` et datant de moins de `âgeMax` heures. Une photo postérieure à `asOf` n'est jamais lue (pas de fuite d'information future).

Photos ventilées : si une photo ne contient pas de ligne totale (segment et canal vides), le moteur somme les lignes **uniquement** si elles sont ventilées selon une seule dimension (segment seul ou canal seul), sans doublon. Une ventilation croisée est ambiguë et ignorée (`reservationTotalsBySnapshot`).

### 4.2 Pickup

| Indicateur | Définition | Fonction |
|---|---|---|
| Pickup net J-k | OTB connu à `asOf` − OTB connu à `asOf − k jours` | `calculatePickupWindow`, `calculateStandardPickups` (J-1, J-3, J-7) |
| Pickup net (mouvements) | nouvelles − annulées + déplacées vers la nuitée − déplacées hors de la nuitée | `calculateNetPickupFromMovements` |
| Pickup brut | nouvelles chambres réservées dans la fenêtre, avant annulations | `calculateGrossPickup` |
| Pickup de CA | CA OTB(courant) − CA OTB(référence) | champ `revenuePickup` de `calculatePickupWindow` |

Règles du pickup par photos :

- La photo de référence doit dater de moins de `toleranceHours` avant l'instant de référence. Sinon la valeur est inconnue, avec la raison `no_reference_snapshot` : on ne compare jamais une photo de J-9 à une fenêtre J-7.
- Le pickup net intègre déjà annulations, modifications et no-show retirés du carnet. Le pickup brut exige des mouvements de réservation (nouvelles, annulées), pas seulement des photos.
- Avant ce référentiel, deux fonctions portaient le même nom `calculateNetPickup` avec deux définitions différentes (différence d'OTB d'un côté, mouvements de l'autre). Elles sont désormais nommées distinctement ; l'alias historique de `forecast.ts` pointe vers `calculateNetPickupFromMovements`.

### 4.3 Variations et pace

| Indicateur | Définition | Fonction |
|---|---|---|
| Variation relative | (actuel − référence) / \|référence\| × 100 | `calculateVariationPct` ; inconnue si référence = 0 |
| Variation absolue | actuel − référence | `calculateVariationPoints` ; **obligatoire pour un TO** : 65 % → 70 % = +5 pts, jamais « +7,7 % » |
| Délai | jours entre la date d'`asOf` (UTC) et la nuitée | `calculateLeadDays` ; négatif = nuitée passée |
| Pace | OTB actuel − OTB de référence au même délai (STLY ou budget de montée en charge) | `calculatePace` |

Variations J-1 / J-3 / J-7 d'un indicateur : on calcule l'indicateur sur la photo à `asOf` et sur la photo à `asOf − k jours` (mêmes règles de tolérance), puis la variation. Pas de photo de référence = variation inconnue.

## 5. Concurrence et marché

| Indicateur | Définition | Fonction |
|---|---|---|
| Synthèse compset | médiane, moyenne, min, max des tarifs publics **comparables** (même devise, typologie, plan, durée, occupants, observation fraîche) ; concurrents complets comptés à part, hors médiane | `calculateCompsetSummary` |
| Indice de prix publié | tarif public de l'hôtel / médiane compset × 100 (100 = aligné) | `calculatePublishedRateIndex` |

Indicateurs **non calculables aujourd'hui**, et donc à ne jamais afficher :

- **ARI, MPI, RGI** au sens STR : ils exigent l'ADR, le TO et le RevPAR réalisés du compset (données de benchmark type STR/CoStar). FLOWTYM ne dispose que de tarifs publiés (Lighthouse). L'indice de prix publié ci-dessus n'est pas un ARI.
- **Part de marché** : idem.

## 6. Prévision : métriques d'erreur

| Métrique | Formule | Fonction |
|---|---|---|
| WAPE | Σ\|réel − prévu\| / Σ\|réel\| | `calculateWape` |
| Biais | Σ(prévu − réel) / Σ réel × 100 ; positif = surprévision | `calculateBiasPct` |
| MAE | moyenne des écarts absolus | `calculateMae` |
| RMSE | racine de la moyenne des écarts au carré | `calculateRmse` |

## 6 bis. Indicateurs tirés des réservations importées

Carnet, CA net, ADR, TO, durée moyenne de séjour, taux d'annulation, délai moyen et écart au budget, calculés par les fonctions de ce référentiel sur la source de réservations de référence (le PMS), jamais sur une source partielle : `GET /hotels/{id}/performance-summary`. Règles détaillées : `IMPORTED_DATA_IN_ENGINE.md` §2 et §5.

## 7. Calculs hors référentiel encore présents dans le code (inventaire du 11/12/2026)

| Emplacement | Constat | Statut |
|---|---|---|
| `src/components/reports/ReportsAndAutomationsHub.tsx` | Tableaux et exports figés (novembre 2026) présentés comme « données réelles en base » | **Corrigé** : bandeau « Démonstration : données fictives », toasts et libellés honnêtes. Page à reconstruire sur les données importées (phase 2). |
| `src/components/market/MarketCalendarView.tsx` | ADR « suggéré » = ADR de base × multiplicateur d'intensité, ADR compset = ce montant × 1,06 : valeurs inventées | **Corrigé** : supprimés, renvoi au RM Decision Center |
| `src/utils/marketDemand.ts` (TO « prévisionnel ») | TO dérivé de l'intensité événementielle par paliers codés en dur | **Requalifié** en « TO indicatif (heuristique) » partout où il s'affiche. Ce n'est pas une prévision ; à remplacer par la prévision baseline quand l'historique existera. |
| `src/services/predictiveRevenueEngine.ts` (+ bouton de `RateIntelligenceView`) | Second moteur de prix, poids 50/30/20 et valeurs par défaut inventées (`|| 36` chambres, `|| 6` pickup, ADR projeté × 0,94) | **Supprimé** le 11/12/2026 avec son tiroir et son bouton : un seul moteur, celui de l'Edge Function. |
| `src/services/rateIntelligenceService.ts` (`computeDEdgeReservations`, `computeDEdgePickup`), `lighthouseApiService.getLighthouseRatesForDate`, `dedgeConnectivityService.getDEdgeInventoryForDate` | Indicateurs « D-EDGE » et tarifs « Lighthouse » fabriqués à partir d'une graine de date | **Supprimés** le 11/12/2026 (aucun appelant). Les vrais indicateurs de réservation viennent de `GET performance-summary` (`IMPORTED_DATA_IN_ENGINE.md` §5). |
| `src/components/intelligence/RMPerformanceTrendChart.tsx` | Moyenne des ADR et RevPAR journaliers (faux) | **Supprimé** (non monté). |
| `src/components/forecast/ActualVsForecastRoomTypeChart.tsx` | Réalisé et prévision entièrement générés (sinus, bonus d'événement +55 €) | **Supprimé** (non monté). |
| `src/services/lighthouseAnalysisEngine.ts` (`generateLighthouseAIAlerts`) | Troisième générateur de prix : règles codées en dur (BAR + 25 €, + 45 €, médiane − 5 €), avec un bouton « appliquer au RMS » dans la vue Lighthouse | **Supprimé** le 11/12/2026 : l'import Lighthouse ne produit plus d'alerte tarifaire. Le panneau d'alertes de la vue Lighthouse est désormais vide (retrait de l'écran par le fil d'audit produit). |
| `src/components/intelligence/RevPARImpactSimulator.tsx` | ADR et scénario recalculés localement | Simulateur explicite ; à brancher sur `calculateAdr` / `calculateRevpar` lors de l'audit de page. |
| `src/services/historicalDataService.ts` | ADR et RevPAR recalculés à l'import ; ADR mis à 0 quand aucune chambre n'est vendue | **Corrigé** : `calculateAdr` / `calculateRevpar` du référentiel ; ADR inconnu (affiché « — ») sans chambre vendue. |
