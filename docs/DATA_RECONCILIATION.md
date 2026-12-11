# Réconciliation des données entre sources

État : **simulé**. Fonctions pures testées sur données synthétiques (`src/domain/connectivityHub.test.ts`). La route `GET /v1/hotels/{id}/reconciliation` n'a jamais tourné contre une vraie base, et aucun export réel Topsys, D-EDGE ou Lighthouse n'a encore été rapproché : les seuils ci-dessous sont des choix de départ, à recaler sur les premiers vrais écarts.

Code : `supabase/functions/revenue-api/_shared/connectivity/reconciliation.ts` (contrôles), `sourcePriority.ts` (politique), `supabaseIntegrationStore.ts` (chargement), `_shared/importedData.ts` (choix de la source de référence, déjà utilisé par le moteur).

## 1. Principe : contrôler, jamais fusionner en silence

Deux mécanismes distincts, à ne pas confondre :

1. **La politique de priorité** décide quelle donnée le moteur et les KPI utilisent quand plusieurs sources disent des choses différentes. Elle est appliquée à chaque calcul, sans intervention.
2. **La réconciliation** montre les désaccords à un humain. Elle ne corrige rien, ne supprime rien, ne recalcule rien. Un écart est une question : « qui a raison ? ».

Si la réconciliation corrigeait automatiquement, une erreur de mapping (un D-EDGE qui renvoie un statut mal traduit) écraserait la vérité du PMS sans que personne ne le voie.

## 2. Politique de priorité par jeu de données

| Jeu | Règle | Appliquée par |
|---|---|---|
| Réservations | Une seule source complète fait foi : `pricing_v1.reservation_reference_source_system`, sinon l'unique PMS présent, sinon aucune. Un channel manager ou CRS (D-EDGE) n'est **jamais additionné** : rapproché par référence canal, les introuvables signalés. | `importedData.buildReservationSourceReport` |
| Performance du jour | Le carnet reconstitué depuis les réservations de la source de référence remplace les photos de carnet importées. Entre photos de sources différentes : PMS > channel manager > autre, parmi les observations fraîches. | `selectReservationSnapshotOrigin`, `resolveBySourcePriority` |
| Tarifs concurrents | Par concurrent et nuitée, dernier relevé frais toutes sources confondues ; un concurrent n'est jamais compté deux fois. | `selectComparableCompetitorRates` + moteur |
| Demande marché | Seul un indice numérique 0-100 sert ; un niveau qualitatif n'est jamais converti. Plus récente observation par date. | `selectMarketDemandObservations` |
| Budget | Dernière version de chaque objectif ; un budget mensuel n'est jamais réparti par jour. | `currentBudgetTargets` |

`resolveBySourcePriority` : pour une clé donnée, on garde les observations prises au plus 24 h avant la plus récente, puis la famille la plus prioritaire, puis la plus récente. Conséquence voulue : une photo PMS vieille de trois jours ne masque pas une saisie faite ce matin.

Familles : `pms` (topsys, mews, apaleo, medialog, other_pms), `channel_manager` (dedge, other_channel_manager), `rate_shopper` (lighthouse, other_rate_shopper), `other`. Liste dans `sourceSystems.ts`.

## 3. Les trois contrôles

Tous lisent l'état **à l'instant `asOf`** (l'heure de l'appel) : un événement reçu après n'est pas vu.

### 3.1 Réservations : channel manager contre PMS de référence

Pour chaque réservation d'une source non de référence, on cherche dans la source de référence une réservation dont la référence canal égale le numéro ou la référence canal de la partielle (même règle que le moteur ; un test vérifie que les deux comptent les mêmes rapprochements).

| Écart | Gravité | Lecture |
|---|---|---|
| `missing_in_reference` | haute | Réservation active chez D-EDGE, introuvable dans le PMS. Soit elle n'est pas descendue dans le PMS (perte de réservation, risque de surbooking), soit la référence canal n'est pas renseignée dans l'export PMS. Une annulation introuvable n'est pas signalée. |
| `status_conflict` | haute | Active d'un côté, annulée ou no-show de l'autre. |
| `dates_conflict` | haute si les deux sont actives, basse sinon | Dates d'arrivée ou de départ différentes. |
| `rooms_conflict` | moyenne | Nombre de chambres différent. |

Sans source de référence (aucun PMS, ou plusieurs PMS sans réglage), rien n'est comparé : `referenceSource: null`.

### 3.2 Carnet (OTB) : réservations du PMS contre photos d'une autre source

Le carnet de référence est reconstitué nuitée par nuitée à partir des réservations de la source de référence. Il est comparé à la dernière photo de carnet de chaque autre source (planning Topsys importé, saisie manuelle…), niveau hôtel uniquement.

- Comparaison seulement si les deux photos sont espacées de **moins de 24 h**. Au-delà, l'écart peut être du pickup réel, pas une erreur.
- Tolérance : **max(1 chambre, 2 % de la capacité)**. Gravité haute au-delà de 3 fois la tolérance.
- Sans source de référence : `status: "no_reference_source"`.

### 3.3 Tarifs concurrents : Lighthouse contre imports

Même concurrent, même nuitée, deux sources, relevés à moins de 24 h d'écart : écart de prix au-delà de **10 %** signalé (haute au-delà de 30 %).

On ne compare que ce qui est comparable : seuls les relevés aux dimensions du compset configuré (`pricing_v1.compset_los`, `compset_pos`, `compset_room_type`, `compset_rate_plan`, `compset_channel`) et dans la devise de l'hôtel entrent. Sans compset configuré : `status: "compset_not_configured"`, aucune comparaison. Comparer un tarif 1 nuit / 2 personnes / remboursable à un 2 nuits / 1 personne / non remboursable produirait de faux écarts.

## 4. Réponse de la route

`GET /v1/hotels/{id}/reconciliation?from=AAAA-MM-JJ&to=AAAA-MM-JJ` (92 jours au plus) :

```json
{
  "ok": true, "apiVersion": "v1", "hotelId": "…", "from": "…", "to": "…", "asOf": "…",
  "importedTables": "available",
  "reservationSources": { "referenceSource": "topsys", "…": "…" },
  "reservations": { "referenceSource": "topsys", "partialReservations": 120, "matched": 117, "discrepancies": [ … ] },
  "onTheBooks": { "status": "compared", "discrepancies": [ … ] },
  "competitorRates": { "status": "compared", "discrepancies": [ … ] }
}
```

- `importedTables: "absent_migration_20261211170000_not_applied"` : la migration d'import n'est pas appliquée sur cette base ; les contrôles portent alors sur des tables vides.
- Si une table atteint 10 000 lignes sur la période, la route refuse (« réduire l'intervalle ») plutôt que de rapprocher un échantillon tronqué.

## 5. Que faire d'un écart

| Écart | Action humaine attendue |
|---|---|
| Réservation D-EDGE absente du PMS | Vérifier dans le PMS. Si elle manque : la créer dans le PMS (jamais depuis FLOWTYM). Si elle existe : vérifier que l'export PMS contient la référence canal. |
| Statut ou dates en conflit | Le PMS fait foi pour le moteur. Corriger la source fautive ; réimporter. |
| Carnet en écart | Vérifier l'heure des deux extractions et le périmètre (chambres hors service, options). Si l'import planning est faux, annuler le job dans l'historique des imports. |
| Tarif concurrent en écart | Vérifier les dimensions (petit-déjeuner, remboursable) côté source d'import ; si le mapping est faux, annuler le job. |

## 6. Limites connues

- Les seuils (24 h, 2 %, 10 %) sont arbitraires tant qu'aucun vrai export n'a été rapproché.
- La couverture des exports n'est pas déclarée : un export D-EDGE de 30 jours comparé à un PMS complet ne produit pas d'écart hors de ces 30 jours, mais un export PMS partiel produirait de faux `missing_in_reference`.
- Pas encore d'écran : la page Connectivité (phase 9) doit afficher ces écarts.
- Pas d'historique des écarts : chaque appel recalcule à l'instant `asOf`.
