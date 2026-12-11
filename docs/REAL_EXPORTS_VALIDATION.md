# Validation sur les premiers exports réels (Folkestone Opéra, 11/12/2026)

Deux fichiers réels ont été fournis le 11/12/2026 : un export de réservations D-EDGE
(« BookingExport ») et un export Lighthouse (tarif flex le plus bas, Booking.com, LOS 1,
2 personnes). Ce document ne contient **que des agrégats** : les fichiers contiennent des noms,
e-mails et téléphones de clients ; ils n'ont été ni versionnés, ni recopiés, ni utilisés comme
fixtures. Les tests reproduisent leur structure exacte sur des valeurs inventées
(`src/domain/realExportFormats.test.ts`).

Tout a été exécuté **en local** (rien n'a été écrit sur le Supabase réel). SheetJS local :
0.18.5 (le CDN de SheetJS est bloqué dans cet environnement ; la CI vérifie la 0.20.3 épinglée).

## 1. Export D-EDGE « BookingExport »

| Élément | Constat |
|---|---|
| Structure | 1 feuille, 57 colonnes (dont une vide), 1 616 lignes, une ligne par réservation |
| Dates | Numéros de série Excel au format date (`m/d/yy`, `m/d/yy h:mm`), heure murale de Paris sans fuseau |
| Montants | Nombres, EUR uniquement |
| Période d'arrivée | du 11/12/2026 au 13/12/2027 : **aucune arrivée passée**. L'export est filtré sur « arrivée ≥ aujourd'hui » |
| Période de réservation | 28/08/2025 → 11/12/2026, dont 837 créées en novembre 2026 et 367 en décembre |
| Statuts | Annulée 810 (50 %), Validée 685, Modifiée 121. Aucun no-show, aucune option |
| Cohérence interne | Nuits = départ − arrivée sur 100 % des lignes ; aucune date d'annulation sur une réservation active ; aucune référence ni référence partenaire en double |
| Produit | Channel Manager 1 572, moteur de réservation (BE) 43, GDS 1 |
| Canaux (actives / total) | 20 partenaires : Agoda 595, Didatravel 256, Booking.com 231, Expedia 226, site web 43, Hotelbeds 43, Miki 42, Logitravel 39, SunHotels 36… |
| Taux d'annulation par canal | Agoda 31 %, Booking.com 45 %, Expedia 70 %, Didatravel 74 %, Miki 71 %, Logitravel 79 %, site web 21 % |
| Plans tarifaires | 40 codes : OTA 832, TO (grossistes, tarifs « NET ») 470, PKG-EXP 188, BEST-RATE (site) 32… ; 512 avec petit-déjeuner, 37 non remboursables |
| Typologies | 8 typologies + 8 lignes multi-typologies (« Double Classique / Twin Classique ») |
| Séjour | Médiane 7 nuits ; délai médian 43 jours |
| Données personnelles | Prénom, Nom, E-Mail (72 %), Téléphone (29 %), Pays, Code postal, Commentaire client : jamais mappées ni stockées |
| Absent | Segment de marché, détail par nuit, commission, base HT/TTC, taxe de séjour, statut no-show, réservations saisies seulement dans le PMS |

### Anomalie majeure : le carnet D-EDGE dépasse la capacité de l'hôtel

En comptant les réservations actives (Validée et Modifiée), la nuit du 21/12/2026 porte
**207 chambres** (203 réservations) pour un hôtel de 45 chambres ; 25 nuits dépassent 45
chambres (décembre : 2 405 nuitées pour 1 395 disponibles, soit 172 %). Le même jour, Lighthouse
montre l'hôtel **encore en vente** sur Booking.com à 218 € et une demande de marché faible (21/100).

Le rythme reconstitué à partir des horodatages (réservation, annulation) montre un carnet qui se
vide à l'approche de la date : nuit du 15/12 : 127 chambres à J-14, 49 aujourd'hui ; nuit du
21/12 : 228 à J-7, 207 aujourd'hui. Les grossistes et agences (Didatravel, Expedia, Miki,
Logitravel) annulent 70 à 79 % de leurs réservations.

Ce fichier **ne peut pas** être lu comme le carnet de l'hôtel. Hypothèses à vérifier avec
l'hôtel, aucune n'est établie : réservations spéculatives de grossistes jamais honorées, statut
D-EDGE non mis à jour après annulation dans le PMS, surréservation contractuelle, capacité
déclarée erronée, ou réservations d'un autre établissement sous le même identifiant D-EDGE.

**Explication de l'exploitant (11/12/2026)** : réservations faites pour des demandes de visa,
annulées vers J-3. Les données la confirment en partie (annulations tardives concentrées sur
Agoda). Réponse produit : carnet attendu affiché à côté du brut, `docs/EXPECTED_ON_THE_BOOKS.md`.
Le modèle intégré prend désormais le canal dans « Partenaire de distribution » (et non plus
« Origine », qui ne distingue que Channel Manager / Booking Engine / GDS).

### Couverture : D-EDGE n'est pas tout l'hôtel

Le site web ne représente que 43 réservations (2,7 %) et il n'y a aucune réservation directe
(téléphone, e-mail, comptoir, sociétés). Les chiffres ci-dessus sont ceux de la **distribution
en ligne**, pas la performance de l'hôtel. Par construction, FLOWTYM refuse d'en tirer des
indicateurs globaux tant qu'aucune source PMS complète n'est importée (`partial_sources_only`).

## 2. Export Lighthouse « Tarif flex le plus bas »

| Élément | Constat |
|---|---|
| Structure | 5 onglets (Aperçu, Tarifs, vs. Hier, vs. 3 jours, vs. 7 jours) ; colonne A vide, titre et métadonnées sur 4 lignes |
| Périmètre | Booking.com, LOS 1, 2 personnes, tarif flexible le plus bas, EUR, compset principal de 10 hôtels |
| Période | 91 nuits, du 11/12/2026 au 11/03/2027 ; mis à jour le 11/12 à 01:46 (Paris) |
| Demande du marché | 61 nuits sur 91 (jusqu'au 09/02/2027), de 10,9 à 98,2 /100 (pic le 31/12) |
| Statuts non tarifaires | « Pas de flex » 29 cellules, « Épuisé » 17, « LOS2 » 18 (dont l'hôtel du 28/12 au 01/01), « 1 pax seulement » 12 |
| Concurrents comparables par nuit | 9,2 en moyenne, une seule nuit sous 3 |
| Positionnement de l'hôtel | Sous la médiane du compset 74 nuits sur 91 ; écart moyen −21,5 % en décembre, −12 % en janvier, −7 % en février et mars |
| Évolutions | J-1, J-3, J-7 seulement (pas de J-14 ni J-30) ; un seul instantané, donc aucun historique |
| Absent | Tarifs non remboursables, petit-déjeuner, autres canaux, autres durées de séjour, occupation du marché |

Le positionnement « −21,5 % en décembre » compare un tarif flex Booking.com à d'autres tarifs
flex Booking.com : c'est comparable. Il ne dit pas que l'hôtel est trop bas : sans le carnet
réel, impossible de savoir si ce prix remplit l'hôtel.

## 3. Ce que l'import faisait de ces fichiers, et ce qui a été corrigé

| # | Défaut constaté sur fichier réel | Effet | Correctif |
|---|---|---|---|
| 1 | « Moteur de réservation » (rempli sur 3 % des lignes) pris pour le numéro de réservation | **1 615 lignes sur 1 616 rejetées** | Un champ obligatoire exige une colonne remplie à 90 % ; synonymes « Référence », « Date d'achat » |
| 2 | Dates Excel lues 21 s avant minuit à Paris (dérive SheetJS) | **Toutes les dates d'arrivée, de départ et de séjour Lighthouse reculées d'un jour** pour un utilisateur en France | Dates reconstruites depuis le numéro de série exact (`excelDates.ts`) |
| 3 | Onglets d'évolution Lighthouse : colonne nommée = valeur, colonne vide suivante = écart | L'évolution valait le tarif lui-même (207 au lieu de −32) ; évolution de la demande toujours vide | Lecture de la colonne d'écart ; écart de demande ramené sur 0-100 |
| 4 | « LOS2 » lu comme un tarif de 2 €, « 1 pax seulement » comme 1 € | Tarif de l'hôtel à 2 € du 28/12 au 01/01, persisté à l'import | Libellé retiré avant extraction du montant |
| 5 | Carnet supérieur à la capacité | Moteur : signal d'occupation abandonné en silence et **baisse de 5 % proposée sur 14 nuits** que D-EDGE dit surréservées ; indicateurs : occupation nulle sans explication | Conflit d'inventaire : maintien, motif `otb_exceeds_capacity` (moteur `pricing_v3_4_room_type`) ; nuits signalées dans les indicateurs et la page Rapports |

Modèle d'import fourni : « D-EDGE — export Réservations (BookingExport) »
(`src/domain/ingestion/builtinTemplates.ts`), appliqué automatiquement quand les en-têtes
correspondent. Base de CA déclarée **inconnue** : « Montant total » mélange prix de vente OTA
(commission non déduite) et tarifs nets grossistes, sans précision HT/TTC ni taxe de séjour ;
le moteur n'additionne donc pas ce CA. Lighthouse n'a pas de modèle générique : il est reconnu
par `detectSpecializedFormat` et lu par l'import dédié.

Résultat après correctifs : D-EDGE 1 616 lignes acceptées sur 1 616, dates identiques au
fichier dans trois fuseaux (Paris, UTC, New York) ; Lighthouse 91 nuits, dates, tarifs et
écarts identiques au fichier.

## 4. Indicateurs et moteur sur ces données

- **Sans source de référence** (comportement par défaut) : statut `partial_sources_only`, aucun
  indicateur global. C'est le bon comportement.
- **D-EDGE forcé comme référence** (ce qu'il ne faut pas faire) : 4 128 nuitées au carnet sur
  91 nuits, taux d'annulation 54 %, séjour moyen 5,5 nuits, délai moyen 54 jours ; 25 nuits
  au-dessus de la capacité ; occupation et CA non calculés.
- **Essai à blanc du moteur** sur 30 nuits, niveau hôtel, configuration des tests (poids non
  calibrés), tarif de l'hôtel et compset Lighthouse, carnet D-EDGE reconstitué : avant le
  garde-fou, 14 baisses et 11 maintiens ; après, 3 baisses (12-14/12, carnet faible et demande
  faible), 2 maintiens, 20 maintiens pour donnée impossible, 5 nuits sans tarif (LOS2).
  Lighthouse seul : 25 maintiens pour couverture insuffisante.

### Backtest : impossible, et pourquoi

Le harnais de backtest compare les recommandations passées à l'occupation **finale** des nuits.
L'export ne contient **aucune nuit passée** (filtre « arrivée ≥ aujourd'hui ») et aucun réalisé
n'a été fourni. Il n'existe donc aucune issue à laquelle comparer quoi que ce soit : aucun
chiffre de backtest n'est produit. Même avec des nuits passées, l'anomalie de capacité rendrait
toute occupation tirée de D-EDGE fausse.

Ce que l'export permet malgré tout : reconstituer le rythme de réservation des nuits futures à
partir des dates d'achat et d'annulation (hors réservations modifiées, dont seul l'état actuel
est connu). Ce n'est pas encore branché dans le moteur, qui ne lit le pickup que d'un export à
l'autre.

## 5. Ce qui manque pour calibrer

1. **Explication de l'anomalie de capacité** (207 chambres pour 45) par l'hôtel : sans elle,
   aucun export D-EDGE n'est exploitable.
2. **Liste des réservations Topsys** (la source complète), au moins 12 mois passés et le carnet
   futur, sans noms : pour rapprocher D-EDGE (référence partenaire = référence OTA) et mesurer
   ce que D-EDGE ne voit pas.
3. **Réalisé quotidien** (chambres vendues, CA hébergement HT par nuit) sur 12 à 24 mois : c'est
   l'issue du backtest et la base de la courbe de montée en charge.
4. **Export D-EDGE incluant les arrivées passées** (même période), une fois, puis un export
   quotidien des séjours à venir : chaque export devient un instantané du carnet.
5. **Lighthouse quotidien** sur plusieurs semaines (un instantané par jour) : l'historique des
   tarifs concurrents n'existe que si FLOWTYM le constitue.
6. **Budget** mensuel (nuitées, ADR, CA).
7. La base des montants D-EDGE (TTC ? commission incluse ?) et la liste des plans nets.

## 6. Rapport Topsys « NUMEROS » (planning chambres), reçu le 11/12/2026

**Ce que c'est.** PDF de 3 pages produit par Topsys v8.5.72, imprimé le 11/12/2026 à 17:59 :
planning chambre par chambre du 11/12/2026 au 07/01/2027 (28 nuits). Chaque ligne est une
chambre, chaque séjour une barre portant le **nom du client** (donnée personnelle : jamais
recopiée, fichier jamais versionné). En tête : une ligne « Libres » (chambres libres par nuit),
« Lib-Allot » (identique), des lignes « Saisons », « Prix-réf. » (71 partout) et « Scénarios »
sans valeur exploitable. Aucune référence de réservation, aucun canal, aucun tarif, aucun montant.

**Lignes.** 44 chambres typées (DCAD 13, DCLA 13, TCLA 8, DDLX 5, TDLX 2, TRCL 2, TRDL 1) et
46 lignes « FICT » ou sans type (chambres fictives : non comptées dans « Libres »). La ligne
« Libres » vaut 45 − chambres typées occupées sur les 28 nuits : une chambre du parc n'apparaît
pas comme ligne (non expliqué).

**Lecture.** Faite hors produit, en local, par les coordonnées des caractères du PDF (colonnes
de dates à pas constant). Contrôle interne : chambres typées occupées = 45 − « Libres » sur les
**28 nuits sur 28**. Agrégats seulement.

| Nuit | Chambres réelles occupées (PMS) | Lignes fictives occupées | D-EDGE actives (export 22:41) | D-EDGE attendues |
|---|---:|---:|---:|---:|
| 11/12 | 35 | 0 | 13 | 13 |
| 15/12 | 24 | 0 | 49 | 16,9 |
| 18/12 | 19 | 6 | 94 | 20,1 |
| 21/12 | 21 | 24 | 207 | 33,8 |
| 24/12 | 21 | 29 | 202 | 31,3 |
| 28/12 | 19 | 21 | 129 | 19,7 |
| 31/12 | 12 | 19 | 94 | 13,7 |
| 03/01 | 5 | 17 | 70 | 10,1 |
| 07/01 | 4 | 9 | 57 | 7,7 |

Du 15/12 au 07/01 (24 nuits ; les 11-14/12 sont écartées car l'export D-EDGE ne contient pas les
séjours arrivés avant le 11/12) : 376 nuitées réelles au PMS, 394 sur lignes fictives,
**2 854 actives sur D-EDGE**, 468 attendues par le carnet attendu. Occupation réelle PMS
15-31/12 : 46,8 % ; 01-07/01 : 12 %.

**Ce que cela dit, et ne dit pas.**
- L'écart D-EDGE moins PMS (environ 2 480 nuitées, lignes fictives exclues) mesure les
  réservations que l'hôtel n'a pas mises en chambre. Il dépasse largement les seuls séjours de
  7 nuits : le 21/12, D-EDGE compte encore 78 chambres actives hors séjours de 7 nuits pour
  21 chambres réelles occupées au PMS.
- Le carnet attendu (33,8 le 21/12) est au-dessus des chambres réelles du PMS (21), alors que le
  PMS contient aussi des réservations hors D-EDGE : soit le carnet attendu est trop optimiste,
  soit le tri manuel écarte des réservations qui viendront. Impossible à trancher sans
  rapprochement réservation par réservation.
- Les lignes fictives (jusqu'à 29 chambres le 24/12, séjours souvent longs : 13 à 18 nuits pour
  11 des 33 séjours complets visibles) : leur rôle est inconnu (réservations suspectes saisies
  à part ? non affectées ? groupes ?). Question posée à l'exploitant.
- Lighthouse : avec 21 chambres réelles sur 45 le 21/12 et un tarif déjà 21,5 % sous la médiane
  du compset en décembre, l'hôtel est réellement à moitié vide en fin d'année. Rien dans ces
  données ne mesure l'effet d'une baisse de prix (aucune élasticité observée).

**Import produit : non.** Ce PDF n'est pas importable de façon fiable : mise en page dépendante
de la version Topsys, noms de clients mêlés aux occupations, aucun identifiant de réservation
pour le rapprochement, convention de dessin (« > » = dernière nuit) déduite et non documentée.
La lecture ci-dessus est un contrôle ponctuel, pas un parseur. À demander en Excel ou CSV :
la liste des réservations Topsys (référence, référence canal, canal, dates, chambres, statut,
montant, sans nom) et l'état d'occupation journalier.

