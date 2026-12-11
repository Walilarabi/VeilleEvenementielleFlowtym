# Intégration D-EDGE : ce qui est réellement accessible

Phase 6 de la mission. Recherche documentaire du 11/12/2026. Aucun appel à D-EDGE, aucun compte développeur créé, aucun contact pris.

Légende : **[DOC]** documenté publiquement par D-EDGE ; **[CONTRAT]** exige un accord de partenariat, une certification ou l'autorisation de l'hôtel ; **[MARCHÉ]** déduit d'intégrations publiquement annoncées par d'autres éditeurs, pas de la doc D-EDGE ; **[NON CONFIRMÉ]** impossible à affirmer avec les sources publiques.

## 1. Verdict

1. **Il n'existe pas de documentation API D-EDGE publique.** Le portail développeur ([developers.portal.d-edge.com](https://developers.portal.d-edge.com/get-started)) n'affiche aucune spécification sans compte ; l'annuaire apis.io note que la documentation est derrière une authentification et qu'aucun contrat public n'a été trouvé ([apis.io](https://apis.io/providers/d-edge/)). **Je ne peux donc confirmer aucun endpoint, aucun format, aucune méthode d'authentification.**
2. **L'accès passe par un accord de partenariat formel**, puis une sandbox, une certification et un pilote sur 3 à 5 hôtels choisis avec D-EDGE, de préférence déjà clients D-EDGE [DOC, [Get Started](https://developers.portal.d-edge.com/get-started)].
3. **Le schéma « RMS → D-EDGE » est établi sur le marché** : LodgIQ (annonce du 25/09/2025, [Hospitality Net](https://www.hospitalitynet.org/news/4129064.html)) et RoomPriceGenie ([page intégration](https://roompricegenie.com/integrations/d-edge/)) poussent tarifs et disponibilités vers les canaux via D-EDGE [MARCHÉ]. D-EDGE annonce des connexions avec « les principaux RMS » et 150+ PMS ([page connectivité](https://d-edge.com/product_family/connectivity)). **Ce qui n'est pas démontré publiquement, c'est l'accès d'un RMS au flux de réservations D-EDGE** : aucune des sources lues ne le décrit [NON CONFIRMÉ].
4. **Pour l'hôtel pilote, le chemin réaliste à court terme est l'export de réservations D-EDGE**, déjà attendu dans `docs/MISSION_TRACKING.md`. Le connecteur API est un chantier de plusieurs mois, conditionné à un accord.
5. **Écriture tarifaire** : techniquement le cas d'usage le plus courant chez D-EDGE, mais interdite par le cadre de la mission tant que la validation humaine, la certification et l'accord de l'hôtel ne sont pas réunis.

## 2. Fiche fournisseur

| Rubrique | Constat | Statut |
|---|---|---|
| Société | D-EDGE Hospitality Solutions, filiale technologique d'Accor ; Accor l'a retenu comme CRS de ses hôtels ([Hospitality Net](https://hospitalitynet.org/news/4109669.html)) | [DOC] presse |
| Produits pertinents | CRS, channel manager, moteur de réservation, Connectivity Hub ; distribution vers 300+ OTA et tour-opérateurs | [DOC] site |
| APIs nommées publiquement | Registre HTNG : « D-EDGE Web Services » (données de planning, de contenu et de réservation en temps réel pour agences web, outils marketing et CRM) et « D-EDGE Distributor Connect » ([registre HTNG](https://apiregistry.htng.org/api/d-edge-hospitality-solutions~d-edge-web-services)). Fiches non renseignées sur l'architecture et l'authentification | [DOC] partiel |
| Protocole (OTA XML, REST…) | Non publié | [NON CONFIRMÉ] |
| Authentification | Non publiée | [NON CONFIRMÉ] |
| Sandbox | Oui, fournie après accord de partenariat | [CONTRAT] |
| Certification | Obligatoire avant production, avec pilote 3–5 hôtels | [CONTRAT] |
| Coût partenaire | Non publié | [NON CONFIRMÉ] |
| Autorisation de l'hôtel | Non décrite publiquement ; en pratique l'hôtel doit activer la connexion dans son extranet D-EDGE | [NON CONFIRMÉ] |
| Lecture disponibilités / tarifs publiés | Probable via les API de planning (« planning and content data ») | [NON CONFIRMÉ] |
| Lecture réservations / annulations | « Booking details » cité pour D-EDGE Web Services ; périmètre et accès pour un RMS non décrits | [NON CONFIRMÉ] |
| Écriture tarifs / restrictions | Pratiquée par des RMS concurrents | [MARCHÉ] + [CONTRAT] |
| Temps réel / webhooks | Non publié | [NON CONFIRMÉ] |

## 3. Les quatre familles de données dont FLOWTYM a besoin

| Besoin | Disponible chez D-EDGE ? | Mode réaliste aujourd'hui |
|---|---|---|
| Disponibilités et restrictions par typologie | Probable, non confirmé | Export planning du PMS (Topsys, import déjà en place) |
| Tarifs publiés par plan tarifaire | Probable, non confirmé | Idem |
| Réservations, modifications, annulations (pickup) | **Non confirmé pour un RMS** | **Export D-EDGE réservations, à demander à l'hôtel** |
| Publication de tarifs | Établi sur le marché, sous certification | **Désactivé** (interdit par la mission) |

## 4. Ce qui existe dans le dépôt

| Élément | Réel ou simulé | Commentaire |
|---|---|---|
| `src/services/dedgeConnectivityService.ts` → `testDEdgeConnection` | Honnête | Aucun appel réseau, le message le dit. |
| `src/services/dedgeConnectivityService.ts` → `getDEdgeInventoryForDate` | **Simulé** | OTB, pickup 24 h/72 h/7 j, BAR, min stay calculés à partir d'un hash de la date. Étiqueté « SIMULATION ». Aucun appelant dans `src/` au 11/12/2026 : code mort à supprimer. |
| Commentaire d'en-tête « Les 4 Piliers Techniques » | **Non vérifiable** | Cite une « Best Price API », une « Daily Rates API », des « Guest Management APIs » et `https://docs.d-edge.com`. Aucun de ces noms d'API n'apparaît dans les sources publiques consultées. À réécrire pour renvoyer à ce document. Le chiffre de 300+ canaux, lui, est cohérent avec le site D-EDGE. |
| `DEDGE_ARCHITECTURE_SPEC` | Honnête | Tout est marqué « à confirmer », aucun endpoint présumé. |
| `dedgeExcelImportEngine` (branche `main`, commit `07c343c`) | Non validé | Testé uniquement sur données synthétiques (voir `docs/GOOGLE_AI_STUDIO_RECOVERY.md`). À évaluer à réception d'un vrai export. |
| Route `POST /api/rate-planning/push` (branche `main`) | **Factice** | ACK fabriqué avec latence artificielle ; non repris dans le socle. Ne jamais le réintroduire. |

## 5. Démarches à entreprendre (par Wali, rien n'a été lancé)

1. **Immédiat, sans coût** : demander à Folkestone Opéra un export des réservations D-EDGE (création, arrivée, départ, typologie, plan tarifaire, canal, montant, statut, date d'annulation) sur au moins 12 mois glissants, plus le futur on-the-books. C'est le seul moyen à court terme d'avoir du pickup réel.
2. Demander à l'hôtel **quelle brique D-EDGE il utilise** (channel manager seul, CRS, moteur de réservation) et si le PMS Topsys lui envoie les réservations : le flux de réservations est peut-être plus accessible côté PMS que côté D-EDGE.
3. Créer un compte sur le [portail développeur](https://developers.portal.d-edge.com/signup) et demander un **accord de partenariat RMS** : périmètre (lecture réservations ? lecture ARI ? écriture ?), protocole, coût, délai de certification, nombre d'hôtels pilotes exigé. L'hôtel pilote étant client D-EDGE, il peut servir de pilote.
4. Poser la question explicite : **un RMS partenaire peut-il lire les réservations et annulations**, ou seulement pousser des tarifs ? La réponse conditionne la valeur du connecteur.

## 6. Risques

- **Délai** : partenariat + sandbox + certification + pilote, typiquement plusieurs mois [NON CONFIRMÉ, ordre de grandeur courant du secteur].
- **Asymétrie** : si D-EDGE n'ouvre que l'écriture tarifaire à un RMS, FLOWTYM aura besoin du PMS pour l'historique et l'OTB.
- **Écriture** : une erreur de publication touche immédiatement tous les canaux. Le futur connecteur devra imposer validation humaine, plafonds, journal et retour arrière, et rester désactivé par défaut.

## Sources (consultées le 11/12/2026)

- Portail développeur D-EDGE : https://developers.portal.d-edge.com/get-started
- Registre HTNG, D-EDGE Web Services : https://apiregistry.htng.org/api/d-edge-hospitality-solutions~d-edge-web-services
- Registre HTNG, D-EDGE Distributor Connect : https://apiregistry.htng.org/api/d-edge-hospitality-solutions~d-edge-distributor-conenct
- apis.io, fiche D-EDGE : https://apis.io/providers/d-edge/
- Page connectivité D-EDGE : https://d-edge.com/product_family/connectivity
- LodgIQ × D-EDGE (25/09/2025) : https://www.hospitalitynet.org/news/4129064.html
- RoomPriceGenie × D-EDGE : https://roompricegenie.com/integrations/d-edge/
- Accor choisit D-EDGE comme CRS : https://hospitalitynet.org/news/4109669.html
