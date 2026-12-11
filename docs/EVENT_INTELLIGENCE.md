# FLOWTYM RMS — Veille événementielle et intelligence de marché (phase 14)

État au 11/12/2026, branche `feat/flowtym-rms-next-generation`. Validé uniquement sur des cas synthétiques étiquetés : le seul hôtel réel (Folkestone Opéra, Paris) n'a ni historique ni événement scoré.

## 1. Constat avant ce lot (d'où venaient vraiment les événements)

| Élément affiché | Origine réelle constatée | Traitement |
|---|---|---|
| Événements du calendrier et de la veille | Base de données uniquement : impacts `event_hotel_impacts` validés. Mais **aucun chemin d'entrée dans l'application** : les boutons « Ajouter » et « Importer » n'affichaient qu'un toast | Chaîne de propositions sourcées (§3) |
| « Vérification de la source » dans la fiche événement | **Simulée** : « HTTP 200, 99 % de confiance, concordance exacte » sans aucun appel réseau ; badge « Source 2027 Certifiée » en dur | Supprimé ; la fiche montre les preuves réelles et dit qu'aucun crawl automatique n'existe |
| Agent Gemini (`eventIntelligenceAgent.ts`, `/api/agent/search` dans `server.ts`) | Code mort, sans appelant, API payante | Supprimé (la dépendance `@google/genai` reste dans `package.json`) |
| Événements « Paris 2027 », `mockData.ts`, `scraperService.ts` | Valeurs fixes, code mort | Supprimés |
| Vacances scolaires 2027 et 2028 | **Extrapolées** en décalant 2026, étiquetées « officielles » ; dates 2026 zone C fausses (hiver) | Calendrier officiel sourcé (§2) |
| Tension de marché | **Inventée** : bonus en dur au 31/10–02/11, vacances +16 points, taux d'occupation deviné, conseils ADR / durée minimale | Recalculée sur le carnet de l'hôtel (§6) |
| Compteurs de la veille | En dur (57 vacances, « à venir » calculé depuis le 01/10/2026 fixe) | Calculés |
| Signal événement du moteur | Le score brut servait de signal : un événement faible (score 30) **baissait** la demande ; événements annulés et impacts validés après `asOf` non filtrés | Signal v3.2 (§4) |
| Composante « notoriété » du score d'impact | Égale à la fiabilité moyenne des preuves : les preuves comptaient deux fois | Notoriété non mesurée (`null`), fiabilité gardée à part |
| File de validation | Vue existante mais inaccessible depuis le menu | Onglet « File de validation » du calendrier |

## 2. Calendrier officiel (France)

Code : `supabase/functions/revenue-api/_shared/frenchCalendar.ts`.

- **Vacances scolaires** 2025-26, 2026-27, 2027-28, zones A, B, C et Corse, recopiées des textes officiels et vérifiées le 11/12/2026 :
  - education.gouv.fr/calendrier-scolaire et education.gouv.fr/media/119770/download-accessible ;
  - arrêté du 21/07/2026 (Légifrance JORFTEXT000054457294) pour 2027-28.
- Aucune extrapolation : une année non chargée renvoie « calendrier non chargé ». La fin de l'été 2028 est marquée `endDateIsEstimate`.
- **Jours fériés** calculés (Code du travail L3133-1, Pâques par algorithme), Alsace-Moselle en option ; ponts et veilles signalés.
- Zone scolaire dérivée de la ville de l'hôtel (`schoolZoneForCity`, Paris = C).
- Les API data.education.gouv.fr et calendrier.api.gouv.fr sont bloquées depuis l'environnement de développement (403 proxy) : pas de synchronisation automatique, mise à jour manuelle chaque été à la publication de l'arrêté suivant.
- Autres pays (`schoolHolidaysData.ts`) : **non vérifiés**, marqués `isOfficial: false`, 2026 seulement.

Usage dans le moteur : contexte de la nuitée dans la preuve (`calendarContext`) avec un **poids 0**. L'effet des vacances et des fériés sur un hôtel parisien n'est pas mesuré ; il n'influence aucun prix tant qu'un historique ne l'a pas établi.

## 3. Chaîne d'un événement : de la proposition au prix

1. **Proposition sourcée** (`POST events/suggestions`, `eventSuggestion.ts`). Exigences :
   - titre, catégorie (les vacances scolaires sont exclues, elles viennent du calendrier officiel), ville, pays, dates valides (60 jours au plus), statut ;
   - lieu existant ou nom, type et coordonnées ;
   - 1 à 10 preuves, chacune en `https`, typée et datée (`verified_at` non futur) ;
   - les liens vers un assistant génératif (Gemini, ChatGPT, Perplexity, claude.ai…) sont refusés : un événement trouvé avec une IA doit être re-sourcé chez l'organisateur, le lieu ou un média ;
   - statut « confirmé » seulement avec une preuve organisateur officiel ou calendrier du lieu.
2. **Publication au catalogue partagé** par un `super_admin` uniquement (RPC `publish_event_suggestion`, migration `20261211213000`). Elle réutilise l'événement et le lieu s'ils existent déjà (édition suivante), crée l'occurrence (`tentative` si les dates ne sont pas confirmées) et recopie les preuves. Un revenue manager ne peut ni publier ni écrire dans le catalogue (RLS).
3. **Score d'impact par hôtel** (`POST events/score`, modèle `event_impact_v1` à configurer par hôtel) : distance au lieu (Haversine), affluence, durée, capacité, récurrence, adéquation au segment, historique de l'hôtel à mêmes dates N-1 à N-3. Composantes absentes = exclues, avec une couverture minimale de poids exigée. Un grand événement ne crée donc pas de demande pour tous les hôtels de la ville : la proximité et l'adéquation de segment le pondèrent, et sans historique l'impact reste incomplet.
4. **Validation humaine** dans la file de validation. Seuls les impacts `validated` entrent dans le moteur.

Barème de fiabilité des preuves (par type de source, ce n'est pas une mesure) : organisateur 90, lieu 85, agenda de la ville 75, billetterie 70, presse 60.

## 4. Signal événement dans le moteur (`pricing_v3_2_room_type`)

Code : `_shared/eventSignal.ts`, appelé par `pricingEngine.ts`.

- Signal de la nuitée = 50 + score RM × facteur / 2, maximum des événements couvrant la nuitée. Un événement ne fait jamais baisser la demande.
- Fenêtre d'impact : nuits de l'événement (la dernière incluse par défaut) et 0 à 3 nuits avant avec un facteur réduit, à configurer.
- Exclusions, tracées dans `eventsExcluded` : pas de score RM, événement annulé, dates non confirmées, impact validé après `asOf`, confiance sous le minimum.
- Absence d'événement : signal neutre (50) seulement si la veille est récente (dernier impact relu il y a moins de `watch_max_age_days`) **et** si l'hôtel l'a configuré (`absence_is_neutral: true`). Sinon signal inconnu (`no_validated_event` ou `event_watch_stale`), sans valeur inventée.
- La preuve de chaque recommandation liste les événements retenus (titre, score, phase, distance, confiance, nombre de sources, date de relecture) et leur contribution en points.

Configuration `pricing_v1.event_signal` (facultative ; une valeur invalide bloque la génération) :

| Clé | Rôle | Défaut |
|---|---|---|
| `nights_before` | nuits avant l'événement dans la fenêtre (0–3) | 0 |
| `nights_before_factor` | facteur appliqué à ces nuits (obligatoire si `nights_before` > 0) | — |
| `include_end_night` | inclure la nuit du dernier jour | `true` |
| `min_confidence_pct` | confiance minimale de l'impact | aucune |
| `absence_is_neutral` | une veille récente sans événement vaut 50 | `false` |
| `watch_max_age_days` | âge maximal de la veille | 14 |

## 5. Écrans regroupés

Les trois écrans de veille sont réduits à un seul parcours dans le calendrier : vue calendrier, vacances, « File de validation » (propositions en attente et impacts à valider, avec badge). L'entrée « Veille géographique » (écran vide) est retirée du menu. Le bouton du bandeau KPI devient « Proposer un événement ». La page Vacances scolaires lit le calendrier officiel filtré sur la zone de l'hôtel et compare avec les mêmes dates N-1, N-2 et les mêmes vacances de l'année scolaire précédente.

## 6. Tension de marché

`src/utils/marketDemand.ts` : tension = maximum (remplissage de l'hôtel d'après la prévision, à défaut le carnet ; score maximal des événements validés). Seuils : forte ≥ 80, moyenne ≥ 55. Les vacances scolaires n'entrent pas dans la tension. Sans carnet ni prévision, la date est « inconnue » et comptée comme telle ; aucune moyenne n'est inventée. Les conseils de prix ont été retirés de cet écran : la décision tarifaire reste dans Décisions RM.

## 7. Validation

Unitaires (`src/domain/eventIntelligence.test.ts`, 17 tests) : calendrier, ponts et veilles, signal, exclusions, veille périmée, intégration moteur, validation des propositions, tension. SQL (`supabase/tests/event_suggestion_publication.sql`, local) : droits RM / super_admin, double publication refusée, réutilisation de l'événement à l'édition suivante, proposition sans preuve refusée (a révélé un vrai défaut corrigé : `jsonb_typeof(NULL)`). Backtest synthétique : décisions identiques avant et après (252 cellules ; les événements synthétiques ont des scores de 80 à 95, le changement de signal ne les affecte pas).

## 8. Ce qui reste non validé ou non fait

- Aucune donnée réelle : ni événement publié, ni impact scoré pour Folkestone Opéra. Le modèle `event_impact_v1` de l'hôtel n'est pas configuré : `events/score` renvoie 422 tant qu'il ne l'est pas.
- Les échelles, poids et seuils (signal, tension 80/55, barème de fiabilité) sont des conventions, pas des mesures. À calibrer sur l'historique réel.
- Temps de trajet et nuits supplémentaires non calculés ; notoriété non mesurée (aucune source indépendante).
- Effet des vacances et fériés non mesuré (poids 0).
- Vacances hors France non vérifiées.
- Import Excel d'événements non reconstruit ; alimentation des propositions par n8n non branchée.
- Aucun scraping ni API payante : la collecte reste manuelle, sur des sources dont l'usage est permis (sites officiels des organisateurs et des lieux, agendas publics).
- Migration `20261211213000` écrite et testée en local, **non appliquée** ; à appliquer après `20261211190000` et avant de déployer l'Edge Function de ce lot.
- Il faut au moins un compte `super_admin` pour publier au catalogue.
