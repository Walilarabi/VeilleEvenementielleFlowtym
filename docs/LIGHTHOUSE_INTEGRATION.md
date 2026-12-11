# Intégration Lighthouse : ce qui est réellement accessible

Phase 5 de la mission. Recherche documentaire du 11/12/2026. Aucun appel à l'API Lighthouse n'a été fait, aucun compte n'a été créé, aucun contact n'a été pris.

Légende utilisée dans tout le document :

- **[DOC]** : écrit dans la documentation publique officielle de Lighthouse, lien fourni.
- **[CONTRAT]** : documenté, mais exige un abonnement, un add-on payant ou un accord écrit.
- **[NON CONFIRMÉ]** : ni la documentation publique ni une source fiable ne permet de l'affirmer.

## 1. Verdict

1. **L'API existe et elle est publiquement documentée** : `https://api.mylighthouse.com`, version de doc 3.2 mise à jour le 12/11/2026 [DOC].
2. **Le vrai blocage n'est pas technique, il est contractuel.** La documentation dit que l'API « is only intended to be used for reporting purposes » et que toute visualisation commerciale des données pour des utilisateurs finaux exige l'accord écrit préalable de Lighthouse [DOC]. Afficher les tarifs concurrents Lighthouse dans FLOWTYM, un logiciel vendu à des hôtels, c'est exactement ce cas. **Sans accord écrit, une intégration API Lighthouse dans FLOWTYM n'est pas exploitable commercialement, même si l'hôtel paie l'add-on API.**
3. **Lighthouse est un concurrent direct.** Il vend son propre RMS (Lighthouse Pricing, ex-Pricing Manager) ([page produit](https://www.mylighthouse.com/platform/pricing)). Un partenariat n'est pas exclu (Lighthouse a un programme « integration partners » qui cite les RMS), mais il ne faut pas bâtir le produit en supposant qu'on l'obtiendra.
4. **Le chemin réel aujourd'hui est l'import de fichier**, déjà présent et testé dans le dépôt (`src/services/lighthouseImportService.ts`, testé sur le vrai classeur de l'hôtel pilote). Il reste le mode principal tant qu'aucun accord n'est signé.

## 2. Fiche fournisseur

| Rubrique | Constat | Statut |
|---|---|---|
| Nom | Lighthouse (anciennement OTA Insight) | |
| Documentation | [api.mylighthouse.com](https://api.mylighthouse.com/) (doc v3.2, 12/11/2026) | [DOC] |
| URL de base | `https://api.mylighthouse.com`, chemins en `/v3/...` | [DOC] |
| Authentification | Jeton d'API dans l'en-tête `X-Oi-Authorization`, ou OAuth 2 client credentials (`POST /oauth/token/`, puis `Authorization: Bearer`), ajouté le 17/09/2026 | [DOC] |
| Portée du jeton | Lié au compte, couvre tous les abonnements du compte | [DOC] |
| Modèle d'accès | Un abonnement par établissement avec l'add-on API ; les API et OTA disponibles dépendent des `subscribed_features` de chaque hôtel | [CONTRAT] |
| Prix de l'add-on | Non publié | [NON CONFIRMÉ] |
| Usage autorisé | « Reporting purposes » ; visualisation commerciale pour utilisateurs finaux soumise à accord écrit préalable | [DOC] → [CONTRAT] |
| Limites | 20 requêtes par endpoint, par abonnement, par 24 h ; 120 requêtes/minute tous endpoints confondus ; HTTP 429 au-delà ; plus de volume sur accord écrit | [DOC] |
| Sandbox | Aucun environnement de test public documenté. Les abonnements d'essai n'ont pas accès aux endpoints historiques | [DOC] / [NON CONFIRMÉ] pour la sandbox |
| Écriture | Aucune : l'API est en lecture seule. Le compset ne se configure que dans l'application, pas par l'API | [DOC] |
| Webhooks / temps réel | Aucun webhook documenté. Le « live rateshopping » existe mais exige un jeton spécifique | [DOC] / [CONTRAT] |
| Programme partenaire | Trois voies : integration, data, referral partners. Formulaire de contact uniquement, sans critères publiés ([page partenaires](https://www.mylighthouse.com/lp/partner/request-contact-partner-integration-api)) | [CONTRAT] |

## 3. Endpoints documentés

Tous lus sur [api.mylighthouse.com](https://api.mylighthouse.com/) le 11/12/2026. Je ne liste que ce qui y figure.

| Endpoint | Données | Intérêt pour FLOWTYM |
|---|---|---|
| `GET /v3/hotels` | Hôtels clients, concurrents, compsets, fonctionnalités souscrites | Découverte du compset et des droits |
| `POST /apigateway/v1/internal/enterprise/hotels/search` | Recherche d'hôtels par nom, ville, pays | Faible (onboarding) |
| `GET /v3/markets` | Marchés et abonnements | Moyen |
| `GET /v3/rates` | Tarif le plus bas par date d'arrivée ; `los` 1–45 (défaut 1), `compsetIds` (défaut 1), `mealType` | **Cœur : tarifs concurrents** |
| `GET /v3/roomtyperates` | Tarif le plus bas par type de chambre ; filtre `roomType` (mapping fait dans l'application) | Élevé : comparaison par typologie |
| `GET /v3/historic/rates`, `/v3/historic/roomtyperates` | Tarifs tels qu'extraits à une date donnée, `extractDate` jusqu'à 365 jours en arrière | **Élevé : backtests, pickup concurrent** |
| `GET /v3/demand` | Demande de marché prévue par date d'arrivée ; 352 jours avec Market Insight, 61 sans | Élevé : signal de demande |
| `GET /v3/marketinsight`, `/v3/marketinsight/searches` | Synthèses de demande sur 351 jours, volumes de recherche, LOS la plus cherchée, pays d'origine (top 10) | Élevé si Market Insight souscrit |
| `GET /v3/ranking`, `/v3/rankingsummaries` | Position de l'hôtel dans la recherche OTA | Moyen |
| `GET /v3/reviews` | Notes d'avis par semaine ou mois | Faible pour le pricing |
| `GET /v3/parities`, `/v3/parityinsight` | Parité par OTA ; paramètres `los` (1–7), `pos`, `channel`, `mealtype`, `rate_type`, `platform` | Moyen : parité |

Point d'attention : `/v3/rates` n'expose pas de paramètre `pos` visible dans la doc. Le point de vente n'est filtrable que sur `parityinsight` [DOC]. Le classeur importé aujourd'hui est un export Booking.com : il faudra vérifier que l'API rend la même vue.

**Conséquence pratique des limites** : 20 appels par endpoint et par jour suffisent pour un relevé quotidien d'un hôtel (un appel `rates` couvre de nombreuses dates), mais interdisent tout rafraîchissement « temps réel » à la demande depuis l'interface. Il faut une collecte serveur planifiée et un cache en base, jamais un appel déclenché par le navigateur.

## 4. Ce qui existe dans le dépôt

| Élément | Réel ou simulé | Commentaire |
|---|---|---|
| `src/services/lighthouseImportService.ts` + `src/domain/lighthouseImport.test.ts` | **Réel** | Import de classeur Lighthouse testé sur le vrai fichier (en-têtes ligne 5, demande 0–1, « Épuisé » distinct de 0 €). Écrit dans `hotel_market_observations` via migrations `20261115130000` et `20261115150000`. |
| `src/services/lighthouseApiService.ts` → `testLighthouseConnection` | Honnête | Ne fait aucun appel et le dit. |
| `src/services/lighthouseApiService.ts` → `getLighthouseRatesForDate` | **Simulé** | Génère des tarifs pseudo-aléatoires à partir de la date. Étiqueté « SIMULATION ». Aucun appelant dans `src/` au 11/12/2026 : code mort à supprimer dans le chantier Connectivity Hub. |
| Commentaire d'en-tête de `lighthouseApiService.ts` | Partiellement juste | Les quatre chemins cités existent bien dans la doc ; l'en-tête « spécification officielle » doit renvoyer à la doc datée et mentionner la clause « reporting purposes ». |
| `integration_connections` (migration `20261113000100`) | Réel, vide | `provider = 'lighthouse'` prévu, secret référencé par `credential_secret_ref`, jamais stocké en clair. Bon modèle. |
| Secrets dans le navigateur | Corrigé | `saveLighthouseConfig` efface la clé avant stockage local. |

## 5. Architecture cible (pour le Connectivity Hub, sans code ici)

1. **Mode A, actuel et prioritaire** : import de fichier Lighthouse (manuel ou via n8n qui dépose le fichier exporté), traçé dans `data_ingestion_jobs`.
2. **Mode B, après accord écrit** : Edge Function planifiée (une fois par jour, plus une fois en début d'après-midi si le quota le permet), jeton en secret Supabase, écriture dans la même table que le mode A avec `source_system = 'lighthouse_api'`, horodatage d'extraction et devise. Même modèle de données pour les deux modes, pour que le moteur ne sache pas d'où vient la donnée.
3. **Jamais** : appel depuis le navigateur, jeton dans `localStorage`, affichage d'une donnée simulée comme relevé Lighthouse.

## 6. Démarches à entreprendre (par Wali, rien n'a été lancé)

1. Demander à Lighthouse, via le [formulaire partenaire](https://www.mylighthouse.com/lp/partner/request-contact-partner-integration-api), **un accord écrit autorisant l'affichage des données Lighthouse d'un hôtel client dans FLOWTYM RMS**, et les conditions d'un statut « integration partner ».
2. Demander le **prix de l'add-on API** pour Folkestone Opéra et ce que couvre l'abonnement actuel de l'hôtel (Market Insight ? historique ? quels OTA ?).
3. Demander si une **sandbox** ou un abonnement de test avec historique est possible pour un éditeur.
4. En attendant : continuer à exporter le classeur Lighthouse à fréquence fixe (idéalement quotidienne) pour constituer un historique, puisque l'API historique ne remonte qu'à 365 jours.

## 7. Risques

- **Juridique** : brancher l'API sans accord expose l'hôtel (titulaire du contrat) et FLOWTYM à une violation des conditions d'usage. Bloquant.
- **Dépendance** : Lighthouse peut refuser ou retirer l'accès à un concurrent. FLOWTYM doit rester utilisable sans Lighthouse (import d'autres sources de tarifs concurrents, saisie manuelle). C'est cohérent avec l'exigence « indépendance vis-à-vis d'un fournisseur unique » du brief.
- **Quota** : 20 requêtes par endpoint et par jour, collecte serveur obligatoire.

## Sources (consultées le 11/12/2026)

- Documentation API Lighthouse : https://api.mylighthouse.com/
- Programme partenaires Lighthouse : https://www.mylighthouse.com/lp/partner/request-contact-partner-integration-api
- Annuaire des intégrations Lighthouse : https://marketplace.mylighthouse.com/s/rest-api
- Produit RMS de Lighthouse : https://www.mylighthouse.com/platform/pricing
