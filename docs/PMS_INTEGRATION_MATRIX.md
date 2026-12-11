# Matrice d'intégration PMS et ordre de connexion recommandé

Phase 7 de la mission. Recherche documentaire du 11/12/2026. Aucun compte partenaire créé, aucun éditeur contacté, aucun appel d'API effectué. Compléments : `docs/LIGHTHOUSE_INTEGRATION.md`, `docs/DEDGE_INTEGRATION.md`.

Légende : **[DOC]** documentation officielle publique de l'éditeur ; **[CONTRAT]** exige partenariat, certification, abonnement ou autorisation ; **[TIERS]** source secondaire (annuaire, agrégateur, presse) ; **[NON CONFIRMÉ]** impossible à affirmer.

## 1. Ce qu'il faut retenir

1. **Seuls quatre PMS de la liste ont une API documentée publiquement et lisible sans contrat** : Mews, Apaleo, Cloudbeds et Oracle OPERA Cloud (via OHIP). Ce sont les seuls sur lesquels on peut commencer à développer sans signer d'abord.
2. **Les PMS français qui dominent le cœur de cible (Medialog, THAÏS, Septeo/Asterio) n'ont aucune documentation API publique.** Des intégrations RMS existent (IDeaS–Medialog en 2025, RoomPriceGenie–Thaïs, RoomPriceGenie–Septeo), ce qui prouve qu'un accès partenaire existe, mais tout passe par une demande commerciale. C'est le principal angle mort du brief : « connectivité universelle » avec les PMS français veut dire une série de négociations, pas du développement.
3. **Le PMS de l'hôtel pilote est Topsys**, absent de la liste du brief. Topsys commercialise une offre « My apaleo » présentée comme bâtie sur l'approche API d'Apaleo ([Tendance Hôtellerie, 2021](https://www.tendancehotellerie.fr/articles-breves/publireportages/15611-article/topsys-my-apaleo-une-nouvelle-facon-de-penser-votre-pms-l-approche-api-first)). **Si Folkestone Opéra est sur « My apaleo », l'API Apaleo est le chemin le plus rapide vers des données PMS réelles.** C'est la première question à poser à l'hôtel.
4. **FLOWTYM PMS n'expose pas d'API aujourd'hui.** D'après la note d'architecture interne de l'utilisateur (non vérifiée dans ce dépôt, le code du PMS n'y est pas), c'est un monolithe HTML/JS avec Supabase partiellement branché et des réservations encore en données de démonstration. Le connecteur « maison » est stratégique mais dépend d'abord de la maturité du PMS lui-même.
5. **Aucune écriture vers un PMS ou un channel manager ne doit être activée** dans le cadre actuel de la mission. Les capacités d'écriture sont listées pour la conception, pas pour l'usage.

## 2. Matrice

Colonnes : **Docs** = documentation publique lisible sans compte ; **Accès prod** = ce qu'il faut pour se connecter à un vrai hôtel ; **Résas** = lecture réservations/annulations ; **ARI** = lecture disponibilités, tarifs, restrictions ; **Écriture** = mise à jour tarifs/restrictions ; **Temps réel** = webhooks, websockets ou flux d'événements.

| PMS | Docs | Accès prod | Auth | Résas | ARI | Écriture | Temps réel | Sandbox | Coût connu |
|---|---|---|---|---|---|---|---|---|---|
| **FLOWTYM PMS** | Non (interne) | Interne | À définir | Pas encore (données démo) | Pas encore | — | Supabase Realtime possible | — | Interne |
| **Mews** | **Oui** [DOC] | Certification + listing Marketplace [CONTRAT] | `ClientToken` (éditeur) + `AccessToken` (hôtel) [DOC] | Oui : Get all reservations, order items [DOC] | Oui : rates, rate pricing, restrictions, resource blocks [DOC] | Oui : Update rate price, Set/Clear restrictions [DOC] | Webhooks + WebSockets (`Reservation`, `PriceUpdate`) [DOC] | Oui, démo publique [DOC] | Non publié |
| **Apaleo** | **Oui** [DOC] | Compte développeur gratuit ; certification pour l'Apaleo Store [DOC]/[TIERS] | OAuth 2 : authorization code (marketplace) ou client credentials (intégration privée) [DOC] | Oui : Booking API [DOC] | Oui : ARI, abonnements ARI [DOC] | Oui (guide Revenue Management) [DOC] | Webhooks [DOC] | Oui (compte dev) [TIERS] | « Free to start » [TIERS] |
| **Cloudbeds** | **Oui** [DOC] | Compte partenaire activé par Cloudbeds ; exigences de certification RMS [DOC] | Clé API ou OAuth 2 [DOC] | Oui : getReservations, getReservationsWithRateDetails [DOC] | Oui : getRatePlans, getRoomTypes, getRoomBlocks [DOC] | Oui : patchRate (asynchrone, 30 intervalles/appel) [DOC] | Webhooks réservations, tarifs, blocs [DOC] | Sur demande [DOC] | Accès API parfois en option payante côté hôtel [DOC] |
| **Oracle OPERA Cloud (OHIP)** | **Oui** [DOC] | Oracle PartnerNetwork (niveau base) + listing Marketplace, ou accès au portail d'un client unique [DOC] | Clé d'application + en-tête `x-hotelid` [DOC] | Oui (APIs de données) [DOC] | Oui [DOC] | Oui [NON CONFIRMÉ en détail] | Streaming WebSocket (rétention 7 j) ou polling [DOC] | Sandboxes partagées, **facturées** [DOC] | Pay-as-you-go : plan 10 000 appels/mois puis ~20 USD par 10 000 ; payé par le titulaire de la clé [DOC] |
| **Oracle OPERA 5** (on-premise) | Partielle | OPN + piste « License & Hardware » + validation Oracle [TIERS] | SOAP (OWS) / OXI (XML HTNG/OTA) [TIERS] | Oui via OXI [TIERS] | Oui via OXI [TIERS] | Oui via OXI [TIERS] | Messages asynchrones [TIERS] | Non sur prod [TIERS] | ~500 USD/an OPN + ~3 000 USD/an + 7 000–15 000 USD de validation [TIERS, AltexSoft] |
| **Medialog** | Non | Partenariat (IDeaS bidirectionnel annoncé le 02/04/2025) [TIERS] | [NON CONFIRMÉ] | [NON CONFIRMÉ] | [NON CONFIRMÉ] | [NON CONFIRMÉ] | [NON CONFIRMÉ] | [NON CONFIRMÉ] | [NON CONFIRMÉ] |
| **protel** (Planet) | Non (portail partenaire) | Software Partner Program + certification [DOC] | [NON CONFIRMÉ] | [NON CONFIRMÉ] | [NON CONFIRMÉ] | [NON CONFIRMÉ] | Bus d'intégration protel I/O, standards HTNG/OTA + JSON [DOC] | Sandbox partenaire [TIERS] | [NON CONFIRMÉ] |
| **THAÏS** | Non | Via éditeur ou agrégateur (Chift : instance démo) [TIERS] | [NON CONFIRMÉ] | Oui via Chift (réservations, factures) [TIERS] | [NON CONFIRMÉ] | [NON CONFIRMÉ] (RoomPriceGenie intégré) | [NON CONFIRMÉ] | Démo via Chift [TIERS] | [NON CONFIRMÉ] |
| **Septeo Hospitality** (Asterio, Ulyses, Misterbooking) | Non | Module « Marketplace & API » annoncé, sans doc publique [TIERS] | [NON CONFIRMÉ] | [NON CONFIRMÉ] | [NON CONFIRMÉ] | [NON CONFIRMÉ] (RoomPriceGenie intégré) | [NON CONFIRMÉ] | [NON CONFIRMÉ] | [NON CONFIRMÉ] |
| **RoomRaccoon** | Non (OpenAPI remise après onboarding) | Formulaire connectivité + appel de certification [TIERS] | Clé API statique + Hotel ID [TIERS] | [NON CONFIRMÉ] | [NON CONFIRMÉ] | [NON CONFIRMÉ] | Webhooks annoncés [TIERS] | [NON CONFIRMÉ] | [NON CONFIRMÉ] |
| **Hotelogix** | Non | Programme partenaire, clés sur demande [TIERS] | [NON CONFIRMÉ] | Utilisé par des RMS (BEONx, Lybra…) [DOC marketplace] | [NON CONFIRMÉ] | [NON CONFIRMÉ] | [NON CONFIRMÉ] | Endpoints démo cités [TIERS] | [NON CONFIRMÉ] |
| **Topsys** (pilote) | Non | Éditeur ; offre « My apaleo » [TIERS] | [NON CONFIRMÉ] | [NON CONFIRMÉ] | Export planning exploité aujourd'hui (fichier) | — | [NON CONFIRMÉ] | — | [NON CONFIRMÉ] |

Détails documentés notables :

- **Mews** recommande pour un RMS une synchronisation des réservations toutes les 30 minutes, un chargement initial par lots hebdomadaires, et de lire réservations et revenus avant les tarifs ([cas d'usage RMS](https://docs.mews.com/connector-api/use-cases/revenue-management)). URL démo : `https://api.mews-demo.com/api/connector/v1/` ([getting started](https://docs.mews.com/connector-api/getting-started)).
- **Cloudbeds** limite `patchRate`/`putRate` à 2 500 requêtes par 15 minutes ; seuls les tarifs non dérivés sont modifiables ([guide RMS](https://developers.cloudbeds.com/docs/revenue-management-system-rms)).
- **OHIP** : pas de certification obligatoire (revue optionnelle), mais une sandbox facturée et un coût par appel qui pèse si FLOWTYM sert beaucoup d'hôtels ([FAQ OHIP](https://docs.oracle.com/en/industries/hospitality/integration-platform/ohipu/c_faqs.htm)). Une source tierce cite 10 USD par 10 000 transactions ; la FAQ Oracle dit ~20 USD par 10 000 au-delà du plan : je retiens Oracle.

## 3. Classement

Notes de 1 (faible) à 5 (fort). **Valeur** = poids dans la cible (indépendants 20–150 chambres en France puis Europe) et utilité des données. **Faisabilité** = documentation, accès sans contrat, qualité de l'API. **Coût** = 5 si quasi gratuit, 1 si cher ou très long.

| Rang | Intégration | Valeur | Faisabilité | Coût | Justification |
|---|---|---|---|---|---|
| 1 | **Import de fichiers** (Lighthouse, planning PMS, export réservations) + dépôt via n8n | 5 | 5 | 5 | Déjà en place pour Lighthouse et Topsys ; seul moyen d'avoir des données réelles cette semaine. À fiabiliser avant tout connecteur. |
| 2 | **Apaleo** | 3 (4 si Topsys = My apaleo) | 5 | 5 | API ouverte, OAuth, compte gratuit ; débloque peut-être le pilote. |
| 3 | **Mews** | 4 | 4 | 4 | API publique complète avec temps réel ; forte présence en Europe ; certification à passer. |
| 4 | **D-EDGE** | 5 (pilote + France) | 2 | 2 | Le channel manager du pilote et de nombreux indépendants français ; aucun doc public, partenariat obligatoire. |
| 5 | **Medialog** | 5 (≈1 400 établissements, surtout en France [TIERS]) | 1 | 2 | Énorme pour la cible, zéro doc publique : démarche commerciale à lancer tôt car longue. |
| 6 | **Cloudbeds** | 2 (peu présent chez les indépendants français) | 5 | 4 | Facile techniquement ; utile pour l'international. |
| 7 | **THAÏS**, **Septeo** | 4 | 1 | 2 | Même logique que Medialog. |
| 8 | **Lighthouse API** | 4 | 4 | 2 | Techniquement simple, juridiquement bloqué sans accord écrit (voir doc dédiée). |
| 9 | **FLOWTYM PMS** | 3 aujourd'hui, 5 à terme | 2 | 4 | Interne donc gratuit, mais le PMS n'a pas encore de données réelles. Définir le contrat de données maintenant, brancher plus tard. |
| 10 | **OPERA Cloud (OHIP)** | 2 (groupes, hors cœur de cible) | 4 | 2 | Bonne API, coût à l'appel. Pour la phase « groupes ». |
| 11 | **protel, RoomRaccoon, Hotelogix** | 2 | 2 | 3 | Partenariats à ouvrir selon la demande commerciale réelle. |
| 12 | **OPERA 5** | 1 | 1 | 1 | Legacy, coûteux, Oracle pousse vers OPERA Cloud. À éviter. |

## 4. Ordre d'intégration recommandé pour le Connectivity Hub

Le Hub doit être conçu autour d'**un modèle de données canonique unique** (réservations, inventaire, tarifs observés, tarifs concurrents, demande), alimenté par des adaptateurs interchangeables. Chaque adaptateur écrit les mêmes tables, trace son passage dans `data_ingestion_jobs`, référence son secret par `integration_connections.credential_secret_ref`, et n'est déclaré « connecté » qu'après un vrai succès horodaté.

1. **Étape 0, maintenant** : fiabiliser les imports fichiers et ajouter l'import de l'export D-EDGE réservations dès réception. Prévoir un dépôt automatisé (n8n ou boîte e-mail dédiée) vers un endpoint serveur authentifié.
2. **Étape 1** : contrat de données canonique et premier adaptateur API en **lecture seule** sur **Apaleo** (si le pilote est sur My apaleo) sinon **Mews** en démo. Objectif : prouver la chaîne complète sur une API ouverte avant toute négociation.
3. **Étape 2** : lancer en parallèle les démarches longues : D-EDGE (partenariat RMS), Medialog, THAÏS, Septeo, Lighthouse (accord écrit). Ces délais ne dépendent pas du code.
4. **Étape 3** : adaptateurs Mews et Cloudbeds en production après certification.
5. **Étape 4** : écriture tarifaire, uniquement après validation humaine dans l'UI, plafonds, journal d'audit, retour arrière, certification du partenaire et accord explicite de l'hôtel. Hors périmètre de la mission actuelle.
6. **Étape 5** : OHIP pour les groupes ; FLOWTYM PMS dès qu'il a des données réelles.

## 5. Démarches partenaires (aucune n'a été lancée)

| Priorité | Démarche | Interlocuteur | Question clé |
|---|---|---|---|
| 1 | Identifier la version Topsys du pilote (classique ou My apaleo) et ses exports | Folkestone Opéra / Topsys | Accès API possible ? Export réservations disponible ? |
| 2 | Obtenir l'export réservations D-EDGE | Folkestone Opéra | 12 mois + OTB, avec annulations |
| 3 | Partenariat RMS D-EDGE | [Portail développeur](https://developers.portal.d-edge.com/signup) | Lecture des réservations possible pour un RMS ? |
| 4 | Accord écrit d'affichage + prix add-on API | [Lighthouse partenaires](https://www.mylighthouse.com/lp/partner/request-contact-partner-integration-api) | Visualisation commerciale autorisée ? |
| 5 | Ouvrir un compte développeur Apaleo et l'environnement démo Mews | apaleo.dev, docs.mews.com | Aucune (accès libre) |
| 6 | Contacter Medialog, THAÏS, Septeo Hospitality | Services partenaires des éditeurs | Existence d'une API RMS, coût, certification |
| 7 | Plus tard : Cloudbeds, protel, RoomRaccoon, Hotelogix, OPN Oracle | Programmes partenaires | Selon la demande commerciale |

## Sources (consultées le 11/12/2026)

- Mews, cas d'usage RMS : https://docs.mews.com/connector-api/use-cases/revenue-management
- Mews, démarrage : https://docs.mews.com/connector-api/getting-started
- Apaleo, index de la documentation : https://apaleo.dev/llms.txt
- Apaleo, guide Revenue Management : https://apaleo.dev/guides/business-cases/revenue-management/overview.md
- Cloudbeds, guide RMS : https://developers.cloudbeds.com/docs/revenue-management-system-rms
- Cloudbeds, accès API propriété : https://developers.cloudbeds.com/docs/property-and-group-account-api-access
- Oracle OHIP, FAQ : https://docs.oracle.com/en/industries/hospitality/integration-platform/ohipu/c_faqs.htm
- OPERA 5 (source tierce) : https://www.altexsoft.com/blog/opera-pms-integration
- Oracle, interfaces tierces certifiées OPERA 5 : https://docs.oracle.com/cd/E53533_01/docs/Certified%20Third-Party%20Interfaces%20-%20OPERA%205.pdf
- protel I/O : https://confluence.protel.net/x/oSYJB
- IDeaS × Medialog (02/04/2025) : https://www.tendancehotellerie.fr/articles-breves/communique-de-presse/24092-article/ideas-et-medialog-annoncent-un-partenariat-d-integration-technologique
- THAÏS via Chift : https://docs.chift.eu/connectors/pms/thais
- RoomPriceGenie × Thaïs : https://roompricegenie.com/integrations/thais/
- RoomPriceGenie × Septeo : https://roompricegenie.com/integrations/septeo-hospitality/
- Septeo Hospitality, Ulyses Suite : https://www.tendancehotellerie.fr/annuaire/logiciel-de-gestion-hoteliere-et-spa-pms-crm-fidelisation-emailing-rms-yield-pos/25538-article/ulyses-suite-la-plateforme-cloud-unifiee-pour-les-professionnels-de-l-hospitality
- RoomRaccoon (source tierce) : https://supergood.ai/api-report-card/roomraccoon
- Hotelogix marketplace : https://www.hotelogix.com/marketplace/product
- Comparatif d'ouverture des API PMS (tiers, juin 2026) : https://rapideyeinspections.com/blog/hotel-pms-open-api-comparison/
- Topsys My apaleo : https://www.tendancehotellerie.fr/articles-breves/publireportages/15611-article/topsys-my-apaleo-une-nouvelle-facon-de-penser-votre-pms-l-approche-api-first
