# Carnet attendu (expected on the books)

État au 11/12/2026. Code : `supabase/functions/revenue-api/_shared/expectedOnTheBooks.ts`
(pur, déterministe), tests `src/domain/expectedOnTheBooks.test.ts` (données synthétiques),
route `GET /hotels/{id}/performance-summary` (bloc `expectedOnTheBooks`), affichage
`src/components/reports/ExpectedOnTheBooksPanel.tsx` (page Rapports).

## 1. Pourquoi

Le premier export D-EDGE réel de l'hôtel pilote (45 chambres) montre jusqu'à 207 chambres
actives une même nuit (21/12/2026), 25 nuits au-dessus de la capacité. Explication de
l'exploitant (11/12/2026) : des réservations faites pour des demandes de visa, annulées vers J-3.
Le carnet brut n'est donc pas une occupation probable. Le moteur tarifaire maintient déjà les
tarifs quand le carnet dépasse la capacité (`otb_exceeds_capacity`, v3.4), mais rien ne disait
combien de ces chambres arriveront vraiment.

## 2. Méthode (version `actuarial_cancellation_by_channel_and_lead_v1`)

1. Délai avant l'arrivée découpé en tranches (jours) : 730→180, 180→90, 90→60, 60→30, 30→14,
   14→7, 7→4, 4→3, 3→2, 2→1, 1→0.
2. Pour une tranche et un canal, chambres **exposées** = réservations qui existaient et
   n'étaient pas annulées au début de la tranche, **dont la tranche est entièrement passée**
   (aujourd'hui, il reste au plus la borne basse avant leur arrivée). Survie de la tranche
   = 1 − chambres annulées pendant la tranche ÷ chambres exposées.
3. Canal avec moins de `minExposed` chambres exposées (20 par défaut) : la tranche reprend la
   survie tous canaux (marquée « tous canaux »). Moins de 20 tous canaux : **pas d'estimation**.
4. Probabilité d'arriver d'une réservation active = produit des survies des tranches qui lui
   restent ; la tranche en cours compte au prorata du temps restant (hasard supposé uniforme
   dans la tranche). Une tranche sans estimation **ne retire rien** : on ne retire que des
   annulations réellement observées, et la réservation est comptée « en plafond ».
5. Carnet attendu d'une nuit = Σ chambres × probabilité (jamais au-dessus du brut). Écart type
   indicatif = √Σ chambres × p × (1 − p) : hasard des annulations seulement, pas l'erreur sur les taux.
6. Le canal est le **partenaire de distribution** D-EDGE (Agoda, Booking.com, Didatravel…).
   Le modèle intégré D-EDGE mappait jusqu'ici « Origine » (Channel Manager / Booking Engine /
   GDS), inutilisable ici : corrigé le 11/12/2026.

Périmètre : la source de référence si elle est configurée (tout l'hôtel) ; sinon la source la
plus fournie, affichée comme **périmètre partiel**. Échantillon d'estimation : réservations
touchant l'année écoulée et la période demandée (état courant).

Ce qui n'est **pas** fait : le moteur tarifaire lit toujours le carnet brut. Brancher le carnet
attendu sur le signal d'occupation changerait les recommandations : à faire seulement après un
backtest (§5).

## 3. Résultat sur l'export réel du 11/12/2026 (agrégats, état à 22:45 Paris)

Survie tous canaux par tranche (chambres exposées / annulées) :

| Tranche | Exposées | Annulées | Survie |
|---|---:|---:|---:|
| J-1 → J-0 | 10 | 0 | non estimée |
| J-2 → J-1 | 23 | 8 | 0,65 |
| J-3 → J-2 | 50 | 23 | 0,54 |
| J-4 → J-3 | 79 | 20 | 0,75 |
| J-7 → J-4 | 143 | 20 | 0,86 |
| J-14 → J-7 | 204 | 8 | 0,96 |
| J-30 → J-14 | 287 | 49 | 0,83 |
| J-60 → J-30 | 135 | 42 | 0,69 |
| J-90 → J-60 | 119 | 31 | 0,74 |
| J-180 → J-90 | 17 | 5 | non estimée |
| J-730 → J-180 | 66 | 27 | 0,59 |

Le constat de l'exploitant se voit dans les données : **Agoda**, tranche J-3 → J-2, 25 chambres
exposées, 19 annulées (survie 0,24). Sur les réservations annulées entre 1 et 4 jours avant
l'arrivée (toutes arrivées confondues), 45 sur 67 sont Agoda ; Expedia 7, Didatravel 4, Booking.com 3, autres 8.
Les grossistes (Didatravel, Miki, Logitravel, SunHotels…) annulent beaucoup, mais surtout à
plus de 14 jours.

Nuit du 21/12 : 207 chambres brutes (Agoda 119, Expedia 22, Didatravel 20, Booking.com 16,
Hotel Trader 5) → **33,8 attendues** (± 5,2, en plafond : la tranche J-1 → J-0 n'est pas estimée).

| Période (11/12/2026 → 11/03/2027) | Nuitées brutes | Nuitées attendues |
|---|---:|---:|
| 11 → 31/12 | 2 405 | 453 |
| Janvier | 1 212 | 152 |
| Février | 469 | 41 |
| 1 → 11/03 | 42 | 3 |

Nuits au-dessus de 45 chambres : 25 en brut, 0 en attendu (maximum attendu 33,8).
Par canal sur la même période : Agoda 2 264 → 224, Booking.com 488 → 134, Didatravel 436 → 80,
Expedia 319 → 64.

Prévision consignée pour contrôle ultérieur (chambres attendues, état du 11/12 22:45) :
15/12 16,9 · 16/12 16,6 · 17/12 17,8 · 18/12 20,1 · 19/12 23,9 · 20/12 31,3 · 21/12 33,8 ·
22/12 30,0 · 23/12 32,2 · 24/12 31,3. Ce sont des chiffres à confronter aux arrivées réelles,
pas des résultats.

## 4. Ce que ce fichier permet, et ce qu'il ne permet pas

- **Une seule photo** : aucun historique de modifications, une réservation modifiée est prise
  dans son état actuel.
- **Arrivées futures seulement** (export filtré sur l'arrivée ≥ aujourd'hui) : les tranches
  courtes ne sont mesurées que sur les arrivées des 11 au 14/12. Ces quatre jours sont en pleine
  vague « visas » : leurs taux, appliqués à janvier-mars, sont **probablement trop pessimistes**.
  Février à 41 nuitées attendues sur 469 n'est pas une prévision crédible, c'est l'effet de ce biais.
- La tranche J-1 → J-0 (10 chambres) et la tranche J-180 → J-90 (17) ne sont pas estimées.
- Les annulations tardives des réservations de fin décembre ne sont **pas encore arrivées** :
  rien ne confirme le modèle avant le passage de ces nuits.
- No-show : aucun statut dans l'export, non mesuré.
- Aucun backtest possible : aucune nuit passée dans le fichier.

Pour estimer correctement :
1. Un export D-EDGE **sans filtre sur l'arrivée**, avec les séjours passés (12 mois) : c'est ce
   qui mesure les annulations tardives sur toutes les saisons.
2. Un nouvel export vers le 23/12 : premier contrôle hors échantillon des chiffres du §3.
3. La liste de réservations Topsys (PMS) pour passer du périmètre D-EDGE à l'hôtel entier.

## 5. Leviers commerciaux par canal (hypothèses à vérifier, pas des recommandations prouvées)

| Canal | Ce que montre le fichier | Levier possible | À vérifier d'abord |
|---|---|---|---|
| Agoda | 119 chambres sur 207 le 21/12 ; annulations concentrées à J-3/J-2 | Avancer la limite d'annulation gratuite (J-7 ou J-14) ou passer en prépayé/non remboursable sur les dates de vague ; signaler les séries suspectes au gestionnaire de compte | La politique d'annulation actuelle des tarifs Agoda (si l'annulation gratuite court jusqu'à J-3, elle explique le motif) ; options de l'extranet Agoda (non vérifiées ici) |
| Booking.com | 45 % d'annulations, surtout à plus de 30 jours | Préautorisation de carte, prépaiement, politique d'annulation, signalement des fausses réservations : prévus par Booking.com ([guide partenaires](https://partner.booking.com/en-us/help/account-and-login/security/identifying-reducing-and-reporting-fake-bookings)) | Effet sur la conversion : à mesurer, pas à supposer |
| Grossistes (Didatravel, Miki, Logitravel, SunHotels, Hotelbeds…) | 51 à 79 % d'annulations, surtout à plus de 14 jours | Contingents avec date de libération (release) avant J-21 ; plafond de chambres par grossiste sur les nuits de forte demande | Contrats (release, garantie, pénalités) ; la marge nette réelle de ces tarifs NET |
| Tous | Hôtel resté en vente avec un carnet à 4× la capacité | Comprendre pourquoi la disponibilité n'a pas été fermée (contingents par canal ? statut non synchronisé ?) | Paramétrage D-EDGE ; c'est la question déjà posée |
| Surréservation pilotée par le carnet attendu | Le carnet attendu de fin décembre reste sous 45 | Laisser en vente une part de la capacité « libérée » par les annulations attendues | **Risque de délogement** : seulement après backtest sur des séjours passés |

## 6. Tests

`src/domain/expectedOnTheBooks.test.ts` (8 tests, jeu fictif) : survie par tranche, censure des
tranches non terminées, repli tous canaux, prorata de la tranche en cours, tranche inconnue
(rien de retiré, signalée), brut/attendu par nuit (annulées exclues, nuit de départ exclue,
attendu ≤ brut), avertissements, annulation sans date, choix du périmètre.
