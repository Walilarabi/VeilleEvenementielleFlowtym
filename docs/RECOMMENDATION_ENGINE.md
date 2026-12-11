# FLOWTYM RMS — Moteur de recommandation tarifaire

Version : `pricing_v3_4_room_type` (11/12/2026) : un carnet supérieur à la capacité de la typologie ou de l'hôtel est un conflit d'inventaire (maintien, motif `otb_exceeds_capacity`), constaté sur l'export D-EDGE réel (`REAL_EXPORTS_VALIDATION.md`). Précédente : `pricing_v3_3_room_type` (11/12/2026) : garde de hiérarchie entre typologies (§5, point 7). Précédente : `pricing_v3_2_room_type` (11/12/2026) : signal événement revu, voir `EVENT_INTELLIGENCE.md` §4 (un événement ne baisse jamais la demande, fenêtre d'impact, exclusions, veille périmée) et contexte calendrier officiel en preuve, de poids 0. Précédente : `pricing_v3_1_room_type`, qui remplaçait `pricing_v3_room_type` (ajout du repli « hôtel entier » et des données importées, voir `IMPORTED_DATA_IN_ENGINE.md`), lui-même successeur de `pricing_v2_room_type`.
Code : `supabase/functions/revenue-api/_shared/pricingEngine.ts` (moteur pur) et `roomTypeRecommendationEngine.ts` (score et garde-fous), appelés par la route `POST /hotels/{id}/recommendations-v2-generate` de l'Edge Function `revenue-api`.
Indicateurs utilisés : `docs/KPI_DICTIONARY.md`.

## 1. Ce que le moteur fait, et ce qu'il ne fait pas

Il propose, pour chaque **nuitée × typologie**, un tarif pour le **plan de référence (BAR public)**, avec une explication, la liste des sources utilisées et manquantes, et un statut de qualité. La décision est toujours humaine dans le RM Decision Center ; rien n'est publié vers un PMS ou un channel manager.

Il ne fait pas :

- **d'optimisation de revenu** au sens d'un RMS à élasticité (maximiser prix × demande attendue) : FLOWTYM n'a ni historique de réservations ni élasticité calibrée pour l'hôtel pilote. Le moteur est un système de règles pondérées, déterministe et explicable ;
- de tarification séparée des plans dérivés (NRF, petit-déjeuner…) : ils suivent le BAR par les règles de `tariffRules.ts` (planning tarifaire) ;
- de prévision : la prévision baseline est un autre endpoint (`forecasts/baseline`) ;
- d'usage d'IA générative pour fixer un prix.

## 2. Pipeline

1. **Configuration** (`parsePricingConfig`) : lecture de `hotel_parameters_profiles.demand_thresholds.pricing_v1` et des bornes (plancher, plafond, variation maximale). Configuration incomplète ou incohérente = génération refusée (422), jamais complétée par des valeurs inventées.
2. **Chargement** (Edge Function) : tarifs BAR observés, inventaire PMS, photos du carnet, tarifs concurrents, demande marché, événements validés, décisions passées ; depuis le 11/12/2026 aussi les réservations détaillées (carnet reconstitué depuis la source PMS de référence), les tarifs concurrents et la demande marché saisis ou importés (`IMPORTED_DATA_IN_ENGINE.md`). L'origine de chaque apport est renvoyée dans `dataProvenance` et recopiée dans la preuve. Une lecture qui atteint la limite de 10 000 lignes est **refusée (413)** plutôt que tronquée en silence.
3. **Moteur pur** (`generateRoomTypeRecommendations(input, config)`) : un instant `asOf` unique pour tout le lot ; aucune observation postérieure à `asOf` n'est lue ; seules les sources `live` et `imported` sont admises en production (`simulation` et `fixture` exclues).
4. **Persistance** : RPC `persist_rm_recommendation_v2`, une ligne en attente par cellule et version.

## 3. Cellules ignorées (aucune recommandation)

| Raison | Cas |
|---|---|
| `base_rate_observation_missing_or_unavailable` | pas de tarif BAR disponible observé pour la cellule |
| `stale_base_rate_observation` | tarif observé plus ancien que `max_rate_age_hours` (par défaut `max_inventory_age_hours`) |
| `current_rate_outside_configured_bounds` | tarif actuel hors plancher/plafond |
| `decision_awaiting_rate_update` | une décision a été prise après la dernière observation du tarif : on attend que le PMS renvoie le nouveau tarif avant de reproposer |
| `already_decided_for_engine_version` | (uniquement tant que la migration `20261211150000` n'est pas appliquée) cellule déjà décidée pour cette version ; la cellule est signalée, le lot continue |

## 4. Signaux (chacun normalisé de 0 à 100, 50 = neutre)

Un signal absent, périmé ou incohérent vaut **inconnu** (`null`) avec une raison (`missingReason`) ; il n'est jamais remplacé par 0 ou 50.

| Signal | Calcul | Raisons d'absence |
|---|---|---|
| **Occupation** | Repli « hôtel entier » sans carnet ni inventaire par typologie (`level: "hotel"`, désactivable par `occupancy_hotel_level_fallback: false`). Avec courbe de montée en charge (`occupancy_pace_curve`) : 50 + 50 × (TO − TO attendu au délai) / `occupancy_pace_scale_points` (20 pts par défaut). Sans courbe : TO brut, **seulement à J-7 ou moins** (`raw_occupancy_max_lead_days`). TO = OTB / capacité de la typologie (sinon dérivé de l'inventaire PMS). | `inventory_reservation_conflict`, `no_fresh_occupancy`, `stay_date_in_past`, `lead_time_beyond_pace_curve`, `occupancy_not_lead_time_adjusted` |
| **Pickup** | Pickup net J-1/J-3/J-7 par **différence de photos horodatées** du carnet ; à défaut, lignes de pickup importées (fenêtres 24/72/168 h, niveau total). Exprimé en % de la capacité de la typologie, comparé au pickup que la courbe de montée en charge prévoit déjà sur la fenêtre ; score = 50 + 50 × (pickup % − attendu %) / échelle de la fenêtre ; moyenne pondérée des fenêtres. | `no_fresh_pickup` |
| **Événements** | 50 + score RM × facteur / 2, maximum des impacts **validés** (avant `asOf`, non annulés, dates confirmées, confiance suffisante) dont la fenêtre d'impact couvre la nuitée ; détail et exclusions dans la preuve. Absence = 50 seulement si la veille est récente et `absence_is_neutral`. Paramètres : `pricing_v1.event_signal` (`EVENT_INTELLIGENCE.md` §4). | `no_validated_event`, `event_watch_stale` |
| **Concurrence** | Médiane des derniers tarifs frais par concurrent (au moins `minimum_compset_hotels`), comparée au tarif de la **typologie de référence** (`compset_reference_room_type_code`, sinon le plus bas BAR de la date) : 50 + 50 × écart % / `compset_gap_scale_pct`. Le même signal s'applique à toutes les typologies. | `no_fresh_competitor_rates`, `not_enough_competitors`, `no_reference_room_type_rate` |
| **Demande marché** | Indice de demande Lighthouse (0–100), dernière observation fraîche pour le canal, la durée et le nombre d'occupants configurés. | `no_fresh_market_demand` |

## 5. Décision

1. Score de demande = moyenne pondérée des signaux **disponibles** (poids renormalisés).
2. **Couverture des sources** = poids couverts / poids totaux × 100. Stockée dans la colonne historique `confidence_score` mais affichée « Couverture » : ce n'est **pas** une confiance statistique.
3. Suffisant si : aucune incohérence d'inventaire, au moins `minimum_sources` signaux et couverture ≥ `minimum_weight_coverage_pct`. Sinon **MAINTENIR** (tarif inchangé) avec la liste des sources manquantes.
4. Palier : faible / normal / élevé / exceptionnel selon `thresholds` ; variation demandée = `rate_adjustments_pct` du palier.
5. Garde-fous : variation bornée par `max_daily_rate_change_pct`, tarif borné par plancher et plafond ; l'explication signale quand la borne a rogné la variation.
7. **Hiérarchie des typologies** (depuis `pricing_v3_3_room_type`) : pour une même nuitée, si une typologie moins chère aujourd'hui recevait une proposition supérieure ou égale à celle d'une typologie plus chère (ex. Standard 100 → 130 EUR quand la Supérieure 120 → 120 EUR), les deux propositions en conflit qui changent le tarif sont ramenées au tarif actuel (`strategyCode: HOLD_ROOM_TYPE_ORDER`), avec l'explication « MAINTENIR : … inverserait la hiérarchie … arbitrage du revenue manager requis » et la preuve `evidence.roomTypeOrder` (proposition avant garde, typologie en conflit). Le moteur ne recalcule pas un tarif « compatible » : il n'a pas d'élasticité pour choisir lequel bouger. Test : scénario 23 de `src/domain/mandatoryScenarios.test.ts`.
6. Blocages : somme des capacités des typologies ≠ capacité de l'hôtel, ou écart entre inventaire PMS et carnet supérieur à `inventory_reservation_tolerance_rooms` (1 par défaut) ⇒ statut `conflicted`, aucune variation.

## 6. Explicabilité

Chaque recommandation persiste dans `evidence` : instant `asOf`, délai, typologie, plan, horodatage de chaque source, valeur, poids, **contribution en points** de chaque signal (leur somme = score), raison de chaque signal manquant, garde-fous appliqués, et une liste `reasons` en français (« Occupation 93,3 % à J-2 pour 70 % attendus », « Médiane concurrente 105 EUR vs 100 EUR (STD), écart +5 % »…). La configuration `pricing_v1` utilisée est copiée dans la preuve.

## 7. Validation

### 7.1 Tests unitaires (exécutés, voir `docs/TEST_REPORT.md` §4)

`src/domain/pricingEngine.test.ts` (15 tests), `src/domain/kpi.test.ts` (10), `src/domain/roomTypeRecommendationEngine.test.ts` (existant). Ils couvrent : déterminisme, absence de lecture du futur, exclusion des sources simulées, ventilation segment/canal, référence concurrentielle, occupation hors délai, courbe interpolée et non extrapolée, pickup normalisé et comparé à l'attendu, conflit d'inventaire, décision en attente de mise à jour PMS, contributions qui somment au score.

### 7.2 Backtest

Harnais : `src/domain/backtest.ts`, commande `npx tsx scripts/backtest.ts --synthetic` ou `--dir <export> --config <config.json>` (format des fichiers dans l'en-tête du script ; `backtest-data/` est ignoré par git, le dépôt étant public).

C'est un backtest **en boucle ouverte** : il rejoue le moteur à des dates passées et compare ses propositions à l'occupation finale réalisée. Il mesure la pertinence directionnelle (hausses sur les nuitées finies pleines, baisses sur celles finies vides), la couverture et la stabilité. **Il ne mesure pas le gain de revenu** : les tarifs proposés n'ayant pas été appliqués, il faudrait une élasticité calibrée ou un test A/B.

Résultat sur le jeu **synthétique** (hôtel fictif 40 chambres, graine 42, 6 dates de calcul × 21 jours × 2 typologies = 252 cellules) :

| Mesure | Valeur |
|---|---|
| Couverture suffisante | 100 % des cellules |
| Hausses proposées | 73 ; occupation finale moyenne 81 %, aucune sous 70 %, 16 au-dessus de 85 % |
| Baisses proposées | 45 ; occupation finale moyenne 44 %, 40 sous 55 % |
| Maintiens | 134 ; occupation finale moyenne 64 % |
| Nuitées finies ≥ 85 % sans hausse | 2 |
| Changements de sens d'une semaine à l'autre | 0 |

Lecture honnête : ce résultat prouve que la mécanique est cohérente, **pas que le moteur est bon sur un marché réel**. Le jeu synthétique suit une courbe de montée en charge proche de celle configurée : le test est en partie circulaire. Le même backtest a d'ailleurs révélé un biais réel corrigé avant livraison : sans comparaison au pickup attendu, le moteur proposait des hausses sur 141 cellules sur 252, avec 12,8 % seulement de nuitées finies au-dessus de 85 %.

### 7.3 Ce qui reste non validé

- **Aucun backtest sur données réelles** : la base ne contient qu'un hôtel réel (Folkestone Opéra, 45 chambres) sans aucune réservation ni historique. Il faut un export du carnet horodaté (D-EDGE ou PMS) et le réalisé sur au moins une saison.
- Les **échelles et seuils** (poids, `compset_gap_scale_pct`, échelles de pickup, courbe de montée en charge) sont des hypothèses de paramétrage. Ils devront être calibrés sur l'historique de l'hôtel (la courbe de montée en charge se déduit directement des photos du carnet de l'année précédente).
- Le pickup sans courbe de montée en charge reste centré sur zéro et donc biaisé à la hausse : configurer une courbe est fortement recommandé (le moteur le signale dans la preuve, champ `signals.pickup.detail.neutral`).
- Événements simultanés : on retient le maximum, choix prudent qui évite le double comptage mais peut sous-estimer deux événements moyens concomitants.
- Délai calculé sur la date UTC de l'instant de calcul ; un calcul entre 0 h et 1 h (heure de Paris) peut décaler le délai d'un jour.
- Comportement sur le projet Supabase réel : non vérifié (le connecteur n'a pas accès au projet `aliploqizujgovnlgjvg`).

## 8. Paramétrage `pricing_v1`

Clés existantes inchangées (`weights`, `thresholds`, `rate_adjustments_pct`, fraîcheurs, `pickup_window_weights`, `pickup_scale_rooms`, `compset_*`, `market_demand_*`, `base_rate_plan_code`, `inventory_reservation_tolerance_rooms`). Nouvelles clés, toutes facultatives :

| Clé | Rôle | Défaut |
|---|---|---|
| `occupancy_pace_curve` | `[{ "lead_days": 0, "expected_occupancy_pct": 90 }, { "lead_days": 30, "expected_occupancy_pct": 35 }, …]`, interpolée linéairement, jamais extrapolée | absente |
| `occupancy_pace_scale_points` | écart en points de TO qui sature le signal | 20 |
| `raw_occupancy_max_lead_days` | délai maximal d'usage du TO brut sans courbe | 7 |
| `pickup_scale_pct_of_capacity` | `{ "24h": 5, "3d": 10, "7d": 20 }` : pickup en % de la capacité de la typologie qui sature le signal ; prioritaire sur `pickup_scale_rooms` | absente |
| `compset_reference_room_type_code` | typologie comparée aux tarifs concurrents | plus bas BAR de la date |
| `max_rate_age_hours` | fraîcheur du tarif BAR observé | `max_inventory_age_hours` |
| `occupancy_hotel_level_fallback` | utiliser le carnet de l'hôtel entier quand la typologie n'en a pas | `true` |
| `reservation_reference_source_system` | source de réservations qui fait foi (ex. `topsys`) ; nécessaire si deux PMS sont importés | l'unique PMS présent |

Rétrocompatibilité : `pickup_scale_rooms` (ancienne échelle en chambres, pensée pour l'hôtel entier) est ramenée à la part de capacité de chaque typologie.

## 9. Migration `20261211150000_recommendation_reproposal_after_decision.sql`

Problème : l'unicité (hôtel, typologie, plan, date, version) couvrait toutes les lignes ; après une première décision, plus aucune proposition n'était possible pour la cellule, et la génération entière échouait au milieu du lot.

Correction : unicité limitée aux lignes **en attente** (index partiel) ; les lignes décidées restent comme historique. Migration additive, idempotente, testée sur PostgreSQL 16 local (`supabase/tests/recommendation_reproposal.sql`, contre-test sur l'ancien schéma qui reproduit l'erreur). **Non appliquée** au Supabase réel : l'appliquer d'abord sur une branche Supabase ou une preprod.

Retour arrière (à exécuter seulement s'il n'existe pas plusieurs lignes pour une même cellule et version) :

```sql
drop index if exists public.ux_daily_rate_intelligence_pending_cell;
alter table public.daily_rate_intelligence
  add constraint daily_rate_intelligence_cell_version_key
  unique (hotel_id, room_type_id, rate_plan_id, stay_date, engine_version);
-- puis rejouer la définition de persist_rm_recommendation_v2 de 20261115140000.
```

L'Edge Function fonctionne avec ou sans cette migration (avant : cellules signalées `already_decided_for_engine_version`).

## 9 bis. Migration `20261211190000_expire_superseded_pending_recommendations.sql`

À l'enregistrement d'une proposition, celle encore en attente d'une **autre version** du moteur pour la même cellule passe à `expired` (historique conservé, décisions passées intactes). Sans elle, chaque changement de version double les propositions en attente. Testée sur PostgreSQL 16 local (`supabase/tests/recommendation_superseded_versions.sql`, contre-test : échoue sans la migration). **Non appliquée** ; à appliquer avant le déploiement de `pricing_v3_1_room_type`. Retour arrière : rejouer la définition de la fonction de `20261211150000`.

## 10. Corrections apportées par rapport à `pricing_v2_room_type`

| Défaut | Effet métier | Correction |
|---|---|---|
| Concurrence comparée au tarif de chaque typologie | une suite à 300 € face à une médiane concurrente de chambres standard à 105 € était jugée trop chère : baisse systématique des typologies hautes | comparaison à la typologie de référence, signal commun |
| Ligne de segment lue comme carnet total | TO et rapprochement faux dès qu'un import est ventilé | somme si ventilation simple, rejet si ambiguë |
| TO brut à tout délai | 20 % à J-60 lu comme demande faible : baisses à tort sur les dates lointaines | courbe de montée en charge, ou pas d'interprétation au-delà de J-7 |
| Pickup centré sur zéro, échelle en chambres commune | hausse quasi systématique ; une suite et une standard jugées sur la même échelle | comparaison au pickup attendu, normalisation par capacité |
| Cellule déjà décidée = erreur 409 pour tout le lot | génération bloquée dès la première décision | cellule signalée, lot poursuivi ; migration §9 |
| Liste des recommandations sans `room_type_id` ni `rate_plan_id` | colonne « Typologie / plan » vide, lignes indistinctes dans le Decision Center | colonnes renvoyées, troncature signalée (`truncated`) |
| Lectures limitées à 10 000 lignes sans contrôle | données anciennes perdues en silence | refus explicite (413) |
| Horloge lue à chaque cellule | lot incohérent, moteur impossible à tester ou rejouer | instant `asOf` unique injecté |
| Champs d'évolution de la demande lus mais jamais sélectionnés | preuve incomplète | colonnes sélectionnées |
