# FLOWTYM RMS — Moteur de recommandation tarifaire

Version : `pricing_v3_5_room_type` (12/12/2026) : durcissement après revue critique et tests par propriétés (§0 et §11), carnet attendu en garde-fou, propositions de restriction de séjour (§12), protocole de calibration (§13), démarrage sans historique (§14). **Toujours validé sur données synthétiques seulement : plus solide, pas plus juste.**
Précédente : `pricing_v3_4_room_type` (11/12/2026) : un carnet supérieur à la capacité de la typologie ou de l'hôtel est un conflit d'inventaire (maintien, motif `otb_exceeds_capacity`), constaté sur l'export D-EDGE réel (`REAL_EXPORTS_VALIDATION.md`). Précédente : `pricing_v3_3_room_type` (11/12/2026) : garde de hiérarchie entre typologies (§5, point 7). Précédente : `pricing_v3_2_room_type` (11/12/2026) : signal événement revu, voir `EVENT_INTELLIGENCE.md` §4 (un événement ne baisse jamais la demande, fenêtre d'impact, exclusions, veille périmée) et contexte calendrier officiel en preuve, de poids 0. Précédente : `pricing_v3_1_room_type`, qui remplaçait `pricing_v3_room_type` (ajout du repli « hôtel entier » et des données importées, voir `IMPORTED_DATA_IN_ENGINE.md`), lui-même successeur de `pricing_v2_room_type`.
Code : `supabase/functions/revenue-api/_shared/pricingEngine.ts` (moteur pur) et `roomTypeRecommendationEngine.ts` (score et garde-fous), appelés par la route `POST /hotels/{id}/recommendations-v2-generate` de l'Edge Function `revenue-api`.
Indicateurs utilisés : `docs/KPI_DICTIONARY.md`.

## 0. Revue critique du 12/12/2026 : ce qui était faux, ce qui reste hypothèse

Revue menée comme un revenue manager senior et un ingénieur sceptique, sur le code de `pricing_v3_4` et ses tests, puis par 18 tests par propriétés (`src/domain/pricingEngineProperties.test.ts`, générateur à graine fixe, jeux synthétiques). Classement : **faux** = défaut corrigé ; **fragile** = comportement défendable mais non déclaré, désormais déclaré ou borné ; **hypothèse** = non vérifiable sans données réelles.

| # | Constat | Classement | Effet métier | Traitement (v3.5) |
|---|---|---|---|---|
| 1 | `minimum_sources = 2` satisfait par occupation + pickup, qui viennent **du même carnet** | faux | un carnet erroné (doublons, fantômes) se « confirme » lui-même et suffit à bouger le prix | `minimum_sources` compte des **familles** indépendantes (carnet, concurrence, marché, événements) ; ancienne règle disponible par `independent_sources_rule: "signals"` |
| 2 | Une source qui disparaît renormalise les poids : la proposition peut devenir **plus forte** quand on sait moins (occupation 90 + concurrence 20 → normal ; concurrence périmée → exceptionnel) | faux | hausse maximale déclenchée par une panne Lighthouse | score effectif = 50 + (score − 50) × couverture effective (`score_shrinkage: "coverage"`) ; propriété P6 : une source absente pèse exactement comme une source neutre |
| 3 | La « variation maximale journalière » ne bornait que chaque calcul : deux calculs validés dans la journée = deux variations maximales | faux | dérive non voulue (+30 % en un jour pour un plafond de 15 %) | borne supplémentaire par rapport au tarif observé il y a 24 h, sans jamais forcer un retour (P5) |
| 4 | Occupation basse ⇒ baisse, même quand l'hôtel est **déjà sous la médiane concurrente** | faux (au regard du constat réel : 47 % d'occupation, déjà ~21 % sous le marché) | baisse sans preuve qu'elle remplira | pas de baisse sous la médiane concurrente sans source externe montrant un marché faible ; maintien `HOLD_CUT_ALREADY_BELOW_MARKET` expliqué (P15) ; levable par `allow_cut_below_compset_median: true` |
| 5 | Carnet brut gonflé de réservations qui ne viendront pas (vague « visas ») sous la capacité : lu comme une demande forte | faux | hausse et pickup haussier injustifiés, puis pickup très négatif à J-3 quand elles s'annulent | garde-fou carnet attendu (§11.2, P12-P14) |
| 6 | Garde-fou carnet attendu, première version : ramener le pickup vers 50 pouvait, par agrégation, transformer un maintien en **baisse** | faux (trouvé par P12 avant livraison) | baisse créée par un garde-fou censé rendre prudent | décision gardée = la moins éloignée du tarif actuel entre lecture brute et lecture attendue ; sens opposés ⇒ maintien `HOLD_PHANTOM_BOOKINGS` |
| 7 | Délai calculé sur la date UTC | faux | entre 0 h et 1 h (2 h l'été) à Paris, J-2 lu J-1 : seuils et courbe décalés | délai en jour local de l'hôtel (`hotels.timezone`) (P17) |
| 8 | Deux observations au même horodatage : la première lue gagnait | faux | deux ordres de lecture, deux résultats ; rejeu non garanti | départage stable ; photo de carnet à deux totaux divergents ignorée (P8) |
| 9 | Remise NRF annulée par l'arrondi (BAR 100 €, NRF −2 % aux 5 € = 100 €) | faux | NRF au prix du flexible, sans alerte | refus `rounding_cancels_variation` (`tariffRules.ts`, test par propriété) |
| 10 | Signal concurrence calculé avec **notre** tarif du jour : il réagit immédiatement à nos propres changements | fragile | convergence vers la médiane plutôt que vers la demande ; oscillation possible si son poids est fort et la zone neutre étroite | avertissement de paramétrage chiffré (`configWarnings`) ; P10 : aucune inversion de sens sur 20 jours quand la configuration n'est pas signalée |
| 11 | Paliers en escalier (64,9 → 0 % ; 65 → +5 %) | fragile | sensibilité au bruit autour des seuils | assumé (lisible pour l'hôtelier) ; zone neutre obligatoire recommandée, `normal ≠ 0` signalé |
| 12 | Événements **et** indice de demande Lighthouse pondérés ensemble | hypothèse | l'indice reflète déjà en partie les événements connus : double comptage possible | avertissement ; à mesurer au backtest (§13) |
| 13 | Absence d'événement « constatée » (veille récente) comptait comme une source | fragile | une non-observation suffisait à atteindre le minimum de sources | compte dans le score, plus dans les sources indépendantes |
| 14 | Concurrents complets (sans tarif) exclus de la médiane | hypothèse | tension du marché sous-estimée, biais à la baisse | déclaré dans `knowledge.unknowns` ; correction possible quand Lighthouse fournit le statut complet de chaque concurrent |
| 15 | Poids, seuils, échelles, amplitudes des paliers | hypothèse | non calibrés | inchangés ; protocole de calibration §13 ; `knowledge.maturity = "cold_start"` affiché |
| 16 | Le moteur ne vérifie pas que le BAR proposé laisse des plans dérivés valides (plancher d'un NRF) | fragile, non traité | une baisse de BAR peut rendre un plan dérivé invalide, signalé seulement au planning | à traiter quand les règles de plans seront chargées par la route |

Ce qui est **vérifié** : les invariants ci-dessus, par tests (déterminisme, monotonie en occupation, en tarifs concurrents et en demande marché, bornes, variation journalière, hiérarchie des typologies sur 250 cas aléatoires, absence d'oscillation, prudence du garde-fou). Ce qui ne l'est **pas** : que les tarifs proposés soient les bons pour un hôtel réel. Aucun gain de chiffre d'affaires n'est estimé ni revendiqué.

Effet sur le backtest synthétique (§7.2, même jeu, même graine) : hausses 73 → 62 (taux de réussite 21,9 % → 24,2 %), baisses 45 → 36 (88,9 % → 97,2 % finies sous 55 %), nuitées finies ≥ 85 % sans hausse 2 → 3, variation absolue moyenne 2,87 % → 2,26 %, 2 maintiens pour données insuffisantes. Le moteur bouge moins et se trompe un peu moins sur ce jeu ; ce jeu étant en partie circulaire, ce n'est pas une preuve.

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

1. Score brut = moyenne pondérée des signaux **disponibles** (poids renormalisés) ; les contributions affichées somment à ce score brut.
2. **Couverture effective** = Σ poids × fiabilité des signaux disponibles / poids totaux × 100 (fiabilité 1, sauf carnet douteux : §11.2). Stockée dans la colonne historique `confidence_score`, affichée « Couverture » : ce n'est **pas** une confiance statistique.
2 bis. Score effectif = 50 + (score brut − 50) × couverture effective (v3.5, `score_shrinkage`). C'est lui qui fixe le palier.
3. Suffisant si : aucune incohérence d'inventaire, au moins `minimum_sources` **familles indépendantes** (v3.5) et couverture ≥ `minimum_weight_coverage_pct`. Sinon **MAINTENIR** (tarif inchangé) avec la liste des sources manquantes et le décompte des familles.
4. Palier : faible / normal / élevé / exceptionnel selon `thresholds` ; variation demandée = `rate_adjustments_pct` du palier.
5. Garde-fous : variation bornée par `max_daily_rate_change_pct` par rapport au tarif actuel **et** au tarif observé il y a 24 h (v3.5), tarif borné par plancher et plafond ; l'explication signale quand la borne a rogné la variation. Puis : pas de baisse sous la médiane concurrente sans marché faible (§11.3), garde-fou carnet attendu (§11.2).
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
- ~~Délai calculé sur la date UTC~~ : corrigé en v3.5 (jour local de l'hôtel).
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

## 11. Durcissement `pricing_v3_5_room_type` (12/12/2026)

### 11.1 Nouvelles clés `pricing_v1` (toutes facultatives, défauts prudents)

| Clé | Rôle | Défaut |
|---|---|---|
| `independent_sources_rule` | `families` : `minimum_sources` compte des familles (carnet = occupation + pickup) ; `signals` : ancienne règle | `families` |
| `score_shrinkage` | `coverage` : écart du score à 50 réduit au prorata de la couverture ; `none` : ancien calcul | `coverage` |
| `expected_otb_guard` | utiliser le carnet attendu comme garde-fou quand il est disponible | `true` |
| `allow_cut_below_compset_median` | autoriser une baisse quand le tarif est déjà sous la médiane concurrente sans marché faible | `false` |
| `calibration` | `{ calibrated_at, protocol_version, dataset_label }` : déclaration de calibration (§13) ; absente = `cold_start` | absente |
| `occupancy_pace_curve_source` | `hotel_assumption` ou `calibrated_on_history` | non déclarée (= hypothèse) |

Conséquence assumée : avec `minimum_sources = 2` et ni concurrence, ni demande marché, ni événement validé, le moteur **maintient** et dit pourquoi (scénario S09 modifié). Un hôtel qui veut piloter sur son seul carnet le déclare (`minimum_sources: 1`).

Nouveaux motifs de maintien : `HOLD_CUT_ALREADY_BELOW_MARKET`, `HOLD_PHANTOM_BOOKINGS`. Nouveaux champs de preuve : `rawScore`, `effectiveScore`, `independentFamilies`, `guardrails.dailyReferenceBar` / `dailyCapApplied`, `phantomGuard`, `phantomHeld`, `cutHeldBelowMarket`, `compsetGapPct`, `knowledge` (§14), `configWarnings`, `hardening`, `timeZone`.

### 11.2 Carnet attendu en garde-fou (réservations fantômes)

Source : `expectedOnTheBooks.ts` (`docs/EXPECTED_ON_THE_BOOKS.md`), lu par la route de génération sur 12 mois d'historique. Il n'est appliqué que s'il porte sur **la même source** que le carnet lu par le moteur (sinon `phantomGuard.applied = false`, motif `expected_otb_other_source`, et c'est dit dans `knowledge`). Pour chaque nuit, fiabilité r = attendu / brut (niveau hôtel, appliquée à chaque typologie : hypothèse d'une même part de fantômes par typologie).

1. Occupation : on calcule le signal sur le carnet brut et sur le carnet attendu (occupation × r) ; on retient la valeur de cet intervalle **la plus proche de 50**. Des réservations qui ne viendront pas ne justifient pas une hausse ; un modèle d'annulation encore biaisé (il l'est : `EXPECTED_ON_THE_BOOKS.md` §4) ne justifie pas une baisse.
2. Pickup : ramené vers 50 au prorata de r (il compte les arrivées puis les annulations des fantômes).
3. Couverture : poids de l'occupation et du pickup multipliés par r. Un écart brut/attendu important fait donc **baisser la couverture affichée** et peut conduire au maintien.
4. Décision : entre la décision brute et la décision gardée, on retient la moins éloignée du tarif actuel ; sens opposés ⇒ maintien `HOLD_PHANTOM_BOOKINGS`.

Propriété vérifiée (P12, 500 cas) : avec le garde-fou, la proposition est de même sens ou maintenue, d'amplitude inférieure ou égale, de couverture inférieure ou égale. Pourquoi c'est branché sans backtest : par construction le garde-fou ne peut que modérer ; il ne fabrique jamais de mouvement. Le carnet attendu n'est **pas** utilisé pour pousser une hausse ni pour surréserver.

Inchangé : un carnet brut **au-dessus de la capacité** reste un conflit de données (maintien `otb_exceeds_capacity`) ; avec Topsys comme source de référence (les réservations écartées par l'hôtel n'y figurent pas), ce cas ne devrait plus se produire.

### 11.3 Pas de baisse « par réflexe »

Quand la proposition est une baisse, que la médiane concurrente est **au-dessus** du tarif de la typologie de référence, et que la demande marché n'est pas mesurée sous le seuil « normal » (inconnue ou plus haute) : maintien, avec l'explication « Rien ne prouve qu'une baisse remplirait l'hôtel : vérifier visibilité, distribution, conditions et restrictions avant de toucher au prix ». Une baisse reste possible au-dessus du marché, ou quand une source externe montre un marché faible (P15). Ce n'est pas une règle de « suivi » des concurrents : le moteur ne s'aligne jamais sur eux, il refuse seulement de baisser sans preuve.

### 11.4 Ce qui reste fragile après v3.5

- La fiabilité r est une moyenne par nuit, appliquée uniformément aux typologies.
- Le seuil « marché faible » réutilise le seuil `normal` du score : non calibré.
- Le signal concurrence reste auto-référent (#10) : la seule protection est l'avertissement de paramétrage et la zone neutre.

## 12. Propositions de restriction de séjour (brief §7.2)

Code : `supabase/functions/revenue-api/_shared/restrictionAdvisor.ts`, tests `src/domain/restrictionAdvisor.test.ts`. Exposé dans `GET /hotels/{id}/performance-summary` (bloc `expectedOnTheBooks.restrictionAdvice`), affiché dans le panneau « Carnet brut et carnet attendu » de la page Rapports.

- Population jugée : arrivées **passées**, réservations faites avant J-4 et encore actives à J-4. Issue : annulée dans les 4 derniers jours ou non (`lateWindowDays`, 4 par défaut, choisi d'après le constat réel J-3 ; paramètre déclaré).
- Profils : durée de séjour (1, 2-3, 4-6, 7, 8+ nuits) et règles « N nuits et plus » (N = 4 à 8). Le canal est calculé pour information, **jamais proposé à la fermeture** (déplacement constaté entre canaux).
- Critère : au moins 20 chambres jugées dans le profil et dans le reste, et borne basse de Wilson à 95 % du profil > borne haute du reste. Pour « N nuits et plus », chaque tranche à partir de N doit aussi dépasser les séjours de moins de N nuits. Sans différence significative : **aucune** proposition.
- Chaque proposition chiffre la part des annulations tardives visées, la part des séjours honorés qui auraient été touchés (coût en vrais clients, non convertible en euros sans élasticité), et les réservations actives à venir concernées ; options (conditions renforcées sur ce profil, durée maximale sur tarifs flexibles, essai limité dans le temps) et risques (fuite vers 6 nuits, capacités du channel manager non vérifiées).
- Statut `proposal`, `requiresHumanValidation: true`, `sentExternally: false` : rien n'est appliqué ni transmis.

Non fait : protection des dernières chambres par restriction (MinLOS, fermeture des plans remisés) et détection d'anomalie concurrentielle. Le premier demande une prévision de demande non contrainte que FLOWTYM n'a pas ; le second, des snapshots Lighthouse quotidiens. Sur les données réelles du 11/12, l'analyse manuelle (`EXPECTED_ON_THE_BOOKS.md` §5 bis) désignait les séjours de 7 nuits ; ce module rend ce calcul reproductible mais n'a pas été exécuté sur le fichier réel dans ce lot (fichier non conservé, dépôt public).

## 13. Protocole de calibration (à dérouler dès réception des données)

But : que l'arrivée des données prenne des heures, pas des jours, et qu'aucun paramètre ne soit adopté sans critère de rejet écrit **avant** de voir le résultat.

### 13.1 Données nécessaires (anonymisées, jamais commitées)

| # | Donnée | Pourquoi | Indispensable |
|---|---|---|---|
| D1 | Liste de réservations **Topsys** (PMS, source de référence) sur 12 à 24 mois **y compris séjours passés** : référence, statut, date de création, date d'annulation, arrivée, départ, chambres, typologie, canal, montant | carnet reconstitué à toute date passée, courbe de montée en charge, réalisé, annulations | oui |
| D2 | Même extraction **D-EDGE sans filtre sur l'arrivée** | rapprochement D-EDGE / PMS (réservations écartées par l'hôtel), annulations par canal | oui |
| D3 | Historique des **tarifs BAR** publiés par typologie et date (export planning ou channel manager, horodaté) | rejouer le moteur avec le tarif réellement en vente | oui pour le backtest de décision |
| D4 | Snapshots Lighthouse **quotidiens** (tarifs concurrents, indice de demande) sur la même période | poids concurrence/marché, double comptage événements | souhaitable |
| D5 | Capacité réelle par nuit (hors service, chambres fictives Topsys) | dénominateur exact | oui |
| D6 | Budget mensuel | lecture des écarts, pas de calibration | non |

### 13.2 Exécution (environ une demi-journée)

1. Anonymiser D1 au format de `scripts/calibration/prepare.ts` (le script refuse toute colonne nominative), le déposer sous `backtest-data/<hotel>/` (ignoré par git).
2. `npx tsx scripts/calibration/prepare.ts --reservations … --capacity … --room-types … --as-of … --from … --to … --out backtest-data/<hotel>` : produit `pace_curve.json` (courbe observée, toutes nuits, vendredi-samedi, dimanche-jeudi), `cancellation_curves.json`, `restriction_advice.json`, `otb.csv`, `actuals.csv`, `room_types.csv`.
3. Ajouter `rates.csv` (D3) et, si disponible, `competitors.csv` (D4) ; écrire `config.json` avec la courbe proposée.
4. Découpage temporel **figé avant calcul** : les 9 premiers mois pour estimer (courbe, échelles), les 3 derniers pour juger. Aucun réglage n'est retouché après lecture des résultats de la période de test ; un réglage retouché impose une nouvelle période de test.
5. `npx tsx scripts/backtest.ts --dir backtest-data/<hotel> --config …` sur la période de test, avec l'ancienne configuration (référence), la nouvelle, et deux stratégies naïves : « ne jamais bouger » et « suivre la médiane concurrente ».
6. Contrôle hors échantillon du carnet attendu : prévision consignée le 11/12 22:45 (15 → 24/12) contre arrivées réelles.

### 13.3 Mesures

- Courbe : erreur absolue médiane entre occupation au carnet à J-d et occupation attendue, par délai, sur la période de test ; dispersion (p25-p75).
- Direction : part des hausses sur des nuits finies ≥ 85 %, des baisses sur des nuits finies < 55 %, nuits pleines sans hausse, hausses sur nuits finies < 55 %.
- Stabilité : inversions de sens d'un calcul à l'autre, variation absolue moyenne.
- Carnet attendu : biais (attendu − réalisé) et erreur absolue par délai et par canal ; couverture des intervalles ± 2 écarts types.
- Restrictions : sur la période de test, les profils proposés sur la période d'estimation restent-ils significatifs ?

### 13.4 Critères de rejet (une seule condition suffit à ne pas adopter)

- La nouvelle configuration fait moins bien que « ne jamais bouger » sur la part de mouvements dans le bon sens.
- Hausses sur des nuits finies < 55 % : plus de 5 % des hausses.
- Inversions de sens d'un jour à l'autre : plus de 2 % des cellules.
- Courbe : erreur absolue médiane à J-7 supérieure à 10 points d'occupation, ou courbe estimée sur moins de 180 nuits.
- Carnet attendu : biais à J-7 au-delà de ± 15 % du réalisé, ou moins de 80 % des nuits dans ± 2 écarts types.
- Un profil de restriction n'est conservé que s'il reste significatif sur la période de test.

Adoption : écrire `calibration` (`calibrated_at`, `protocol_version: "calibration_v1"`, `dataset_label`) et `occupancy_pace_curve_source: "calibrated_on_history"` dans `pricing_v1` ; consigner les mesures dans `TEST_REPORT.md`. Même après adoption, le backtest reste en boucle ouverte : **aucun gain de chiffre d'affaires** ne peut être affirmé sans test contrôlé (périodes ou typologies tirées au sort).

## 14. Démarrage sans historique et déclaration de ce que le moteur ne sait pas

Chaque recommandation porte `evidence.knowledge` :

- `maturity` : `cold_start` (aucune calibration déclarée, cas actuel), `partially_calibrated` (courbe mesurée seulement), `calibrated`.
- `unknowns` : phrases affichables, par exemple « Poids, seuils et amplitudes non calibrés », « Élasticité prix inconnue : l'amplitude de la variation est bornée, pas optimisée ; aucun gain de chiffre d'affaires n'est estimé », « Pas de courbe de montée en charge : l'occupation n'est interprétée qu'à J-7 ou moins », « Annulations futures non estimées », « Carnet attendu calculé sur une source partielle », « Concurrents complets non comptés ».

Stratégie de démarrage (ce qui est implémenté, pas une promesse) :

1. Sans courbe de montée en charge, l'occupation n'est lue qu'à J-7 ou moins ; au-delà, seuls les signaux externes (concurrence, marché, événements validés) et le pickup comparé à zéro parlent, et deux familles indépendantes sont exigées.
2. Une source manquante pèse comme neutre et fait baisser la couverture ; sous le minimum, maintien expliqué.
3. Pas de baisse sous le marché sans marché faible ; variation journalière bornée ; hiérarchie des typologies préservée.
4. Dès qu'une liste de réservations avec séjours passés existe, la courbe se mesure (§13) : c'est le premier pas pour sortir de `cold_start`.

Ce que l'interface doit encore faire : afficher `knowledge.unknowns` dans le lecteur de recommandation du Decision Center (non fait dans ce lot).
