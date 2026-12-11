# Planning tarifaire, configuration tarifaire et inventaire : reconstruction sur le socle sécurisé

Date : 11 décembre 2026 — branche `feat/flowtym-rms-next-generation`

## 1. Ce qui a été repris de `main`, et ce qui ne l'a pas été

| Élément AI Studio (`main`) | Décision | Raison |
|---|---|---|
| Interface du planning (`RatePlanningView`, 4 150 lignes) | **Reconstruite** dans `src/components/planning/` en gardant son ADN : accent violet, colonne typologie collante, en-têtes de typologie repliables, badges de rôle (référence violet, indépendant ambre), saisie au double-clic, panneau de détail, modification en masse | Le composant d'origine dépend d'un service de 131 ko qui écrit dans `localStorage` et dans 27 tables absentes du schéma |
| Centre de configuration (`TariffConfigurationCenter`, 12 « domaines ») | **Repris pour les relations entre plans** (référence, dérivé, indépendant, arrondis, bornes, cycles, graphe, simulateur). Petit-déjeuner, FLEX/NRF par saison et par demande, suppléments, héritage groupe : **non repris** | Les domaines non repris n'ont aucune donnée réelle aujourd'hui et ajoutaient des réglages sans effet vérifiable. À rouvrir quand un hôtel en aura besoin |
| Moteur `tariffConfigurationService` | **Réécrit** en module pur testé (`src/domain/tariffRules.ts`) | Défauts constatés : plancher caché à 50 € (`Math.max(50, …)`), plancher à 40 € sur la normalisation, cas particulier codé en dur sur le plan `BB`, formule libre qui retombe silencieusement sur le tarif de référence, écrêtage silencieux aux bornes |
| Inventaire éditable (`inventoryAvailabilityService`) | **Reconstruit** (`InventoryPlanningPanel`) | 14 accès `localStorage`, tables `daily_inventory_*` absentes |
| Envoi des tarifs au PMS / channel manager (`/api/rate-planning/push`) | **Non repris** | Simulation avec accusé de réception fabriqué. L'écran dit explicitement que rien n'est transmis |
| Statuts de synchronisation (`queued`, `synced`, `conflict`…) | **Non repris** | Sans connecteur réel, ces statuts seraient faux |

## 2. Données et sécurité

Migration additive `supabase/migrations/20261211120000_rate_planning_configuration_inventory.sql` (**écrite, non appliquée** sur le Supabase réel) :

| Table | Rôle |
|---|---|
| `hotel_rate_plan_rules` | Règle d'un plan : nature, plan de référence, mode et valeur, arrondi, plancher et plafond, relation active |
| `hotel_rate_calendar_entries` | Tarif et restrictions décidés dans Flowtym (date × typologie × plan), origine, version |
| `hotel_inventory_overrides` | Ajustements d'inventaire saisis (capacité ouverte, hors service, fermeture, note), version |
| `hotel_planning_audit_logs` | Journal avant/après de chaque cellule, en ajout seul (UPDATE et DELETE révoqués) |

- Lecture : `can_access_hotel`. Écriture : `can_manage_hotel` (admin, revenue manager), anonyme sans aucun droit.
- Écritures par trois RPC `SECURITY INVOKER` (la RLS s'applique aussi) : `save_rate_plan_rule`, `save_rate_calendar_entries`, `save_inventory_overrides`. Chaque lot est atomique, contrôle la version lue par l'écran (deux utilisateurs ne s'écrasent pas), refuse un tarif hors bornes au lieu de l'écrêter, refuse un cycle entre plans et une capacité supérieure au parc physique, et écrit le journal dans la même transaction.
- Les modifications de règles sont journalisées dans `hotel_settings_audit_logs`, existante.
- Aucun repli `localStorage` : si la migration manque, l'écran l'annonce et reste vide.

Choix d'architecture : les écritures passent par des RPC sous RLS plutôt que par de nouvelles routes de l'Edge Function `revenue-api`. Le contrôle d'accès est identique (JWT de l'utilisateur, RLS), la transaction et l'audit sont garantis par la base, et aucun redéploiement de l'Edge Function n'est nécessaire.

## 3. Ce que l'écran affiche

- **Tarif Flowtym** (gras) quand il existe, sinon **dernier tarif observé à l'import PMS** (italique gris), sinon rien. Les marqueurs PMS « complet » ou « fermé » ne sont jamais affichés comme un prix.
- **Écart Flowtym / PMS** sur chaque cellule. Tant qu'aucun connecteur n'existe, cet écart est la seule preuve de ce que le PMS affiche réellement.
- Recommandations en attente (`daily_rate_intelligence`) signalées par un point. La décision reste dans le Centre de décision RM, qui l'historise : le planning ne change pas leur statut.
- Inventaire : capacité, hors service, vendues, reste à vendre. Le reste à vendre n'est jamais écrêté : une valeur négative signale une surréservation.
- Utilisateur sans droit de gestion : lecture seule (et refus côté base s'il tente quand même).

## 4. Preuves

Voir `docs/TEST_REPORT.md` §3 : tests métier, tests SQL sur PostgreSQL 16 avec contrôle par mutation, et parcours navigateur de bout en bout sur PostgreSQL + PostgREST locaux.

## 5. Limites et suites

1. **Migration non appliquée** sur `aliploqizujgovnlgjvg` : à faire d'abord sur une branche Supabase ou une preprod, puis en production après validation de Wali.
2. **Aucune donnée réelle** dans ces tables : l'écran est vide tant que le planning Topsys n'est pas importé (les typologies et plans viennent de cet import) et que personne n'a saisi de tarif.
3. **Pas d'envoi au PMS ni au channel manager**. Prérequis : un connecteur réel (phases 8–9) et une décision explicite de Wali.
4. Les plans tarifaires propres à une typologie (`room_type_id` renseigné) sont pris en compte. La règle de dérivation reste unique par plan, quelle que soit la typologie.
5. Les tests vitest de `main` (24) et sa recette tarifaire (13/20) portent sur des services non repris : ils n'ont pas été portés. Les cas utiles sont couverts par les nouveaux tests.
6. La modification en masse est limitée à la fenêtre affichée et à 3 000 cellules, pour disposer des versions et rester dans une seule transaction.
