# Données importées dans le moteur et les indicateurs

État au 11/12/2026, branche `feat/flowtym-rms-next-generation`. Code : `supabase/functions/revenue-api/_shared/importedData.ts` (fonctions pures), appelé par l'Edge Function `revenue-api`. Tests : `src/domain/importedData.test.ts`.

## 1. Ce qui change

Avant ce lot, l'import de fichiers et la saisie manuelle (`MANUAL_DATA_INGESTION.md`) écrivaient dans des tables que le moteur ne lisait pas. Pire qu'annoncé : même la performance journalière n'atteignait pas le moteur, parce qu'elle est enregistrée au niveau de l'hôtel (sans typologie) et que le moteur ne lisait que des lignes par typologie. **Un import ne changeait donc aucune recommandation.**

| Donnée importée ou saisie | Table | Lue par | Comment |
|---|---|---|---|
| Réservations détaillées | `hotel_reservation_events` | moteur (occupation, pickup) et `GET performance-summary` | carnet reconstitué à chaque export de la source de référence, §2 |
| Performance journalière (niveau hôtel) | `hotel_reservation_snapshots` sans typologie | moteur | repli « hôtel entier », étiqueté, §3 |
| Tarifs concurrents | `hotel_competitor_rate_observations` | moteur (concurrence) | fusionnés avec Lighthouse par concurrent, §4 |
| Demande marché | `hotel_market_demand_observations` | moteur (demande marché) | indice 0–100 seulement, §4 |
| Budget | `hotel_budget_targets` | `GET performance-summary` | écart carnet / objectif, §5 |

Si la migration `20261211170000` n'est pas appliquée, ces tables n'existent pas : la génération continue sans elles et le dit (`dataProvenance.importedTables = "absent_migration_20261211170000_not_applied"`).

## 2. Réservations : une seule source fait foi

**Source de référence.** Le carnet est lu dans une seule source complète :

1. celle configurée dans `pricing_v1.reservation_reference_source_system` (ex. `"topsys"`), si elle a des données ;
2. sinon l'unique source PMS présente (Topsys, Mews, Apaleo, Medialog, autre PMS) ;
3. sinon aucune : deux PMS (ambigu, à configurer) ou seulement des sources partielles.

Un channel manager ou CRS (D-EDGE) ne voit qu'une partie des réservations : **il n'est jamais lu comme carnet de l'hôtel**. Sans PMS, le moteur n'a pas d'occupation tirée des réservations, et `performance-summary` répond `partial: true` sans aucun indicateur global.

**Dédoublonnage.** Une réservation vue par le PMS et par D-EDGE n'est comptée qu'une fois, puisque seul le PMS est additionné. Le rapprochement sert au contrôle : une réservation D-EDGE est « retrouvée » si son numéro ou sa référence canal égale la référence canal d'une réservation PMS. Deux numéros internes de systèmes différents ne sont jamais comparés (collisions de numéros). Les réservations D-EDGE introuvables dans le PMS sont **comptées et signalées** (`partialUnmatchedNotCounted`), jamais ajoutées : retard d'intégration PMS, annulation, ou erreur de rapprochement, c'est à vérifier humainement.

**Carnet à chaque export.** À l'instant E d'un export, l'état de chaque réservation est sa dernière observation au plus tard à E (exports complets et différentiels gérés ; un fichier ancien importé tardivement ne ressuscite pas une réservation annulée depuis). Sont dans le carnet : `confirmed` et `checked_out`. En sont exclus : `tentative` (comptée à part), `cancelled`, `no_show`.

**Inconnu ≠ zéro.** Une nuitée sans réservation vaut 0 seulement si elle est dans la période couverte par l'export (de la première arrivée au dernier départ de cet export). Hors de cette période : aucune valeur.

**Nuits libérées (corrigé le 11/12/2026, scénarios 15 et 16).** Quand un export contient une réservation modifiée ou annulée, les nuits de son état précédent sont aussi couvertes par cet export, même hors de sa période. Avant le correctif, une réservation décalée du 12 au 20 mars restait comptée le 12 dans le dernier export (« réservation fantôme ») si plus aucune autre réservation de cet export ne touchait le 12.

**Performance.** La reconstitution parcourt les observations une seule fois dans l'ordre chronologique (état courant mis à jour au fil des exports) au lieu de recalculer l'état de toutes les réservations à chaque export : 8 000 réservations × 30 exports passent de 2,55 s à 0,59 s (`scripts/perf/computeBench.ts`, `TEST_REPORT.md` §12.5). 

**Lecture des réservations (12/12/2026, B1).** Les réservations ne sont plus lues ligne à ligne par PostgREST (plafonné à 1 000 lignes par Supabase, sans erreur) : la fonction SQL `reservation_events_engine_window` (migration `20261212090000`) renvoie en une valeur jsonb l'état de chaque réservation avant le début de la fenêtre, les seules observations qui changent quelque chose, et la couverture de chaque export (calculée sur toutes les réservations de l'export). Le résultat est identique à celui obtenu sur l'historique brut (tests et script de volume, `TEST_REPORT.md` §13). Fenêtres utilisées : génération = pickup J-7 + tolérance ; prévision et rapprochement = tout l'historique compacté ; `performance-summary` = état courant. Une réservation est prise avec toutes ses observations dès qu'une d'elles touche la période : un déplacement hors période n'y laisse plus de fantôme. Sans la migration, voie de repli paginée (plafond explicite de 300 000 observations, `mode: paged_fallback_migration_not_applied` dans la preuve) avec l'ancienne limite du fantôme. Limite restante : le stockage croît en réservations × exports (§13.4 du rapport de tests).

**Typologie non reconnue.** Si une réservation active d'une nuitée a un libellé de typologie inconnu, la ventilation par typologie de cette nuitée est incomplète : seule la ligne hôtel est produite pour cette nuitée.

**CA.** Le CA d'un séjour est réparti également entre ses nuits, uniquement s'il est déclaré hors taxes (`net_of_tax`) dans la devise de l'hôtel ; sinon il est inconnu.

**Une origine par cellule.** Si le carnet d'une cellule (typologie × nuitée, ou hôtel × nuitée) peut être reconstitué des réservations, il remplace pour cette cellule les autres photos de carnet. Mélanger deux origines dans un même pickup fabriquerait un écart.

Le pickup J-1/J-3/J-7 se calcule alors par différence de photos (règles inchangées, `KPI_DICTIONARY.md` §4.2) : il faut au moins deux exports espacés de la fenêtre (à la tolérance près). Un seul export ne donne pas de pickup.

## 3. Repli « hôtel entier » dans le moteur

Sans carnet ni inventaire par typologie, le moteur utilise le carnet de l'hôtel entier (performance journalière saisie, réservations sans typologie reconnue) : occupation = chambres vendues / parc de l'hôtel, pickup rapporté au parc. Le signal porte `level: "hotel"` et l'explication le dit (« hôtel entier, pas de carnet par typologie »). Il ne remplace jamais une occupation par typologie disponible et n'est pas appliqué en cas de conflit d'inventaire. Désactivable : `pricing_v1.occupancy_hotel_level_fallback = false`.

C'est une approximation assumée : une suite et une chambre standard reçoivent le même signal d'occupation. Elle vaut mieux que l'absence de signal pour un hôtel qui ne fournit que des totaux, et elle est visible dans la preuve.

Version du moteur : `pricing_v3_1_room_type` (le repli change des résultats).

**Ordre de déploiement.** Changer de version laissait les propositions en attente de l'ancienne version à côté des nouvelles (doublons contradictoires dans le RM Decision Center, constaté en local par le fil d'audit : 180 propositions en attente pour 90 cellules). La migration `20261211190000_expire_superseded_pending_recommendations.sql` expire, à l'enregistrement, la proposition en attente d'une autre version pour la même cellule. **Elle doit être appliquée avant de déployer cette Edge Function**, après `20261211150000`.

## 4. Tarifs concurrents et demande marché

**Concurrents.** Une ligne saisie ou importée est retenue si : disponible avec un prix, concurrent déclaré dans le compset (`competitor_hotels`), même devise, et chaque dimension renseignée (durée, occupants, typologie, plan, canal) égale à la configuration `compset_*`. Une dimension vide est acceptée (relevé manuel que l'hôtelier déclare comparable) et comptée (`unspecifiedDimensions`). Pour chaque concurrent, le moteur garde le **dernier relevé frais toutes sources confondues** (Lighthouse ou saisie) : un concurrent n'est jamais compté deux fois. La preuve donne la répartition par source (`ratesBySource`).

**Demande marché.** Seul un indice numérique 0–100 est utilisé. Un niveau qualitatif (« élevée ») ou un TO marché seul n'est **pas converti** en indice : ce serait inventer une valeur. Ces lignes sont comptées (`withoutIndexIgnored`).

## 5. Indicateurs et budget : `GET /hotels/{id}/performance-summary?from=&to=`

Quatre blocs, chacun avec sa source :

- `performance` : indicateurs tirés des réservations détaillées (carnet à l'instant de l'appel) ;
- `realised` : réalisé des nuitées **passées**, lu dans l'historique journalier importé (`hotel_historical_daily`, import historique) ; chambres disponibles = disponibles déclarées, sinon parc − hors service ; agrégat par sommes puis ratios ; dates passées sans réalisé listées (`missingDates`) ;
- `budget` : écart à l'objectif, sur le réalisé pour une nuitée passée, sinon sur le carnet de la source de référence (`basis` : `realised`, `on_the_books` ou `mixed`).
- `expectedOnTheBooks` (11/12/2026) : carnet brut et carnet attendu par nuit future et par canal, sur la source de référence, sinon sur la source la plus fournie avec `perimeter: "partial_source"` ; taux estimés sur les réservations de l'année écoulée (deuxième lecture de fenêtre ; en échec, `status: "unavailable"` sans faire échouer la route). Méthode et limites : `docs/EXPECTED_ON_THE_BOOKS.md`.

Indicateurs de `performance`, calculés avec le référentiel KPI unique, sur la source de référence, à l'état connu au moment de l'appel : par nuitée, chambres OTB, CA net, ADR, TO, annulées, options ; sur la période, ADR, TO, durée moyenne de séjour, taux d'annulation (nuitées annulées / nuitées réservées brutes), délai moyen pondéré (inconnu si une réservation n'a pas de date de réservation).

Budget : dernière version de chaque objectif. Objectif journalier comparé au jour ; objectif mensuel comparé **seulement si chaque jour du mois a une valeur** (réalisé ou carnet de référence). Un budget mensuel n'est jamais réparti par jour (ce serait inventer une saisonnalité). Un carnet D-EDGE seul n'est jamais comparé au budget.

Paramètre facultatif `referenceSource` pour forcer la source. Consommée par la page Rapports.

## 6. Traçabilité

Chaque génération renvoie `dataProvenance`, recopié dans la preuve de chaque recommandation : source de réservations retenue et pourquoi, sources vues (portée, dernier export, nombre de réservations), réservations partielles retrouvées / non comptées, typologies non reconnues, exports utilisés, cellules lues depuis les réservations, tarifs concurrents saisis utilisés et exclus par motif, demandes marché ignorées. Chaque signal porte sa source (`signals.occupancy.detail.source`, `signals.compset.detail.ratesBySource`, `signals.market_demand.detail.sourceSystem`).

## 7. Validé, et non validé

Validé sur jeux **synthétiques** étiquetés (`importedData.test.ts`, 19 tests), dont une propriété : sur 60 séjours pseudo-aléatoires (graine 42, 4 exports, annulations), les décisions du moteur sont **identiques** que le carnet soit reconstitué des réservations ou compté directement, et restent identiques quand la moitié des séjours est dupliquée côté D-EDGE. Le backtest synthétique existant donne exactement les mêmes chiffres qu'avant (73 hausses, 45 baisses, 134 maintiens).

Non validé :

- **aucun export réel** Topsys ou D-EDGE n'a été vu : statuts, une ligne par chambre ou par réservation, HT/TTC, présence de la référence canal dans le PMS restent des hypothèses ;
- la couverture d'un export est déduite de ses dates (première arrivée, dernier départ). Un export filtré autrement (par date de réservation par exemple) fausserait les zéros. Il faudrait déclarer la période couverte à l'import ;
- un export complet qui omet une réservation supprimée sans statut d'annulation la laisse dans le carnet ;
- les changements de dates d'un séjour ne sont visibles qu'entre deux exports ;
- ~~la prévision baseline ignorait le carnet~~ : corrigé le 11/12 par un plancher au carnet confirmé (`docs/CONNECTIVITY_ARCHITECTURE.md` §10) ;
- la route `performance-summary` et les nouvelles lectures de la génération n'ont pas été exécutées contre PostgREST ici (vérification `deno check` seulement) ; un harnais local Deno + PostgREST existe dans le fil d'audit produit.
