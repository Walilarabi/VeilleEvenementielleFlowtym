# FLOWTYM RMS — Audit de sécurité et d'isolation multi-hôtels (phase 17)

Audit du 11/12/2026, branche `feat/flowtym-rms-next-generation`. Périmètre : le socle (Edge Function `revenue-api`, migrations `supabase/migrations`, frontend `src/`, workflows `n8n/`). La branche `main` n'est pas le périmètre ; ce qu'elle expose est signalé au §5.

**Ce que cet audit a pu prouver, et ce qu'il n'a pas pu.** Tout a été vérifié sur une base PostgreSQL 16 locale qui rejoue la fondation et toutes les migrations, avec une émulation fidèle des rôles Supabase (`anon`, `authenticated`, droits par défaut accordés à `anon` comme sur Supabase). **La base Supabase réelle (`aliploqizujgovnlgjvg`) n'est pas accessible depuis cet environnement** : son état n'est pas vérifié. Le script en lecture seule `scripts/security/live_security_check.sql` permet de le faire en deux minutes (§6). Aucun test intrusif n'a été mené contre un système de production ou tiers.

## 1. Synthèse

| Gravité | Constat | État |
|---|---|---|
| **Critique** | `rm_decision_audit_logs` sans RLS : tout compte connecté, **et toute personne munie de la clé publique du frontend**, peut lire, falsifier, modifier ou effacer le journal des décisions tarifaires de **tous les hôtels de toutes les organisations** | Corrigé sur la branche (migration `20261211230000`), **non appliqué**. Base réelle : probablement protégée (indices §1), à confirmer par la requête 2 du §6 |
| Élevé | Compte technique n8n = revenue manager complet de toute l'organisation (peut décider des tarifs, lire tous les hôtels du groupe) | Corrigé : rôle `integration` (§3) |
| Élevé | Une décision tarifaire peut être écrite par un simple `PATCH` sur `daily_rate_intelligence`, sans passer par `record_rm_decision`, donc sans journal ; une décision peut être supprimée | Corrigé : déclencheur de garde |
| Élevé | Journal RM : un gestionnaire peut insérer une entrée au nom d'un autre utilisateur | Corrigé : `actor_user_id = auth.uid()` imposé |
| Élevé | Nouveau compte Supabase Auth créé en `revenue_manager` (gère tous les hôtels de l'organisation dès qu'on la lui attribue) ; la doc le présentait comme « moindre privilège » | Corrigé : `analyst` par défaut (si le déclencheur existe sur la base) |
| Moyen | Schéma de `main` (USING (true), politiques `anon`) : risque seulement si ses migrations ont été appliquées à la base réelle (l'inspection du 15/11 ne comptait que les 24 migrations du socle) | À confirmer : §6, requêtes 3, 4 et 10 |
| Moyen | Journal des décisions événementielles lisible par toute l'organisation (pas par hôtel) | Corrigé |
| Moyen | Aucune limitation de débit sur l'ingestion | Corrigé pour l'écriture (limite en base, 429) ; lectures non limitées (§4) |
| Moyen | `integration_connections` accepte un secret en clair | Corrigé : contrainte (référence `vault:`/`env:` seulement) |
| Moyen | Pas d'en-têtes de sécurité HTTP (clickjacking possible) | Corrigé : `vercel.json` (sans CSP, voir §4) |
| Moyen | Droits RM uniquement à l'échelle de l'organisation : impossible de donner à un revenue manager 2 hôtels sur 10 | Ouvert (choix de modèle, §4) |
| Moyen | Changements de rôles et de rattachements non journalisés | Ouvert |
| Moyen | Clé Google Maps dans l'historique public de 10 branches | Ouvert : rotation à faire par Wali (connu depuis la phase 1) |
| Moyen | `server.ts` : route `/api/agent/search` sans authentification qui consomme la clé Gemini | Ouvert : non servie par Vercel (build statique), exposée seulement si l'application est lancée par `npm start` sur un serveur |
| Faible | Messages d'erreur PostgreSQL renvoyés au client (`details`) ; CORS `*` ; jeton de session en `localStorage` sans CSP | Ouvert, documenté |
| Faible | Une adresse e-mail réelle figée dans une migration déjà appliquée (`20261113000100`, fin de fichier), dépôt public | Ouvert : ne pas réécrire l'historique ; ne plus en ajouter |

**Reste-t-il une vulnérabilité critique non traitée ?** Dans le code de la branche, non. Sur la base réelle, **probablement pas, mais ce n'est pas prouvé**. Deux indices vont dans ce sens : l'inspection live du 15/11 (`RMS_INTEGRAL_CTO_AUDIT.md`) n'a relevé dans les « advisors » Supabase qu'un avertissement sur les mots de passe compromis, alors que l'advisor signale en niveau ERROR toute table publique sans RLS lisible par `anon` ou `authenticated` (lint `0013_rls_disabled_in_public`, https://supabase.github.io/splinter/0013_rls_disabled_in_public/, consulté le 11/12/2026), ce qui était le cas de cette table ; et la lignée d'authentification fait référence à une fonction `rls_auto_enable`, ce qui suggère que le projet active la RLS automatiquement sur les nouvelles tables. Le défaut, lui, est bien dans les migrations : **tout nouveau projet monté depuis le dépôt (préproduction, branche Supabase, instance client) le reproduit**. Tant que la requête 2 du §6 n'a pas été exécutée sur la base réelle, ce point reste ouvert.

Correctif minimal, non destructif, applicable seul sur la base réelle si la requête 2 renvoie une ligne (à faire par Wali, après lecture) :

```sql
alter table public.rm_decision_audit_logs enable row level security;
revoke all on public.rm_decision_audit_logs from anon;
```

Il rend effectives les politiques déjà présentes (lecture par hôtel, insertion par les gestionnaires) et ne casse pas `record_rm_decision`. Le reste de la migration `20261211230000` doit suivre le circuit normal (branche Supabase ou préproduction d'abord).

## 2. Modèle d'autorisation (état après correctifs)

- **Authentification** : Supabase Auth (e-mail + mot de passe). L'Edge Function `revenue-api` exige un JWT (`verify_jwt = true` et `withSupabase({ auth: "user" })`) et n'utilise que le client de l'utilisateur : **aucune clé `service_role` dans le code du socle**, la RLS s'applique à chaque requête.
- **Locataire** : l'organisation. Chaque table métier porte `hotel_id` et `organization_id` ; une clé étrangère composite `(hotel_id, organization_id) → hotels(id, organization_id)` existe sur **toutes** les tables métier (vérifié sur 39 tables), ce qui interdit de rattacher une ligne de son organisation à l'hôtel d'une autre.
- **Rôles** (`public.users.role`) :

| Rôle | Lecture | Écriture | Portée |
|---|---|---|---|
| `super_admin` | tout | tout | toutes organisations |
| `admin` | tous les hôtels de son organisation | données, décisions, rattachements | organisation |
| `revenue_manager` | idem | données, décisions | organisation |
| `gm`, `analyst` | hôtels rattachés (`hotel_memberships`) | aucune | hôtels rattachés |
| `integration` (nouveau) | ses propres jobs et lignes, référentiels de rapprochement | dépôt de lots par l'API v1 | hôtels rattachés seulement |

- Fonctions : `flowtym_private.can_access_hotel` (lecture), `can_manage_hotel` (écriture), `can_ingest_hotel` (nouveau : gestionnaire ou compte d'intégration rattaché). Toutes en `security invoker`, `search_path` figé.
- Les trois fonctions `security definer` du schéma (`update_hotel_coordinates`, `record_event_impact_decision_internal`, `review_price_experiment_internal`) vérifient `can_manage_hotel` avant toute écriture et ont un `search_path` figé. Les deux dernières sont dans `flowtym_private`, non exposé par l'API de données.
- `anon` : aucun droit sur les tables par hôtel, les profils, les hôtels, les organisations ; aucune écriture nulle part (testé sur 41 tables).

## 3. Rôle `integration` (compte technique n8n, scripts)

Conçu pour qu'un identifiant volé dans n8n ne permette ni de lire la stratégie tarifaire d'un hôtel, ni de décider, ni de toucher un autre hôtel.

- **Portée** : uniquement les hôtels où il a une ligne `hotel_memberships` (jamais toute l'organisation, même si son profil porte l'organisation).
- **Peut** : voir la fiche de ses hôtels ; créer un job `api_import:*` ou `n8n_import:*` **à son nom** ; y écrire par `ingest_normalized_rows` ; clore ce job (`completed`, `partial`, `failed`) ; relire ses propres jobs et les lignes qu'il a écrites (`GET /v1/…/sync-runs`, `connectivity-status`) ; lire typologies, plans tarifaires et concurrents (pour rapprocher les libellés).
- **Ne peut pas** : lire recommandations, journaux, réservations ou données déposées par les humains, connexions fournisseurs ; décider une recommandation ; annuler un import (`revert_ingestion_job` reste une décision humaine) ; créer un job de type fichier ou saisie ; écrire dans un job qui n'est pas le sien ; modifier fiche hôtel, référentiels, planning ; appeler `/v1/…/reconciliation` (403) ou une route métier hors `/v1` (403).
- **Création du compte** (SQL Editor, après invitation de l'utilisateur dans Supabase Auth ; une ligne par hôtel alimenté) :

```sql
update public.users set role = 'integration', organization_id = '<organisation>' where email = '<compte technique>';
insert into public.hotel_memberships (organization_id, hotel_id, user_id, membership_role)
select '<organisation>', '<hôtel>', id, 'integration' from public.users where email = '<compte technique>';
```

Un compte par instance n8n (ou par hôtel pour un intégrateur externe), mot de passe long dans les identifiants chiffrés de n8n, rotation au départ de tout intervenant. Le webhook du workflow 01 reste protégé par un en-tête secret propre ; l'idempotence de l'API neutralise un rejeu.

## 4. Revue par thème

**Autorisations côté serveur.** La RLS est l'autorité ; les contrôles de rôle de l'Edge Function et du frontend ne servent qu'à des messages clairs. Constat corrigé : un `PATCH` direct sur `daily_rate_intelligence` permettait d'accepter un tarif sans journal. Désormais un déclencheur refuse, hors `record_rm_decision`, toute écriture de statut décidé, de tarif ou séjour validé, d'auteur ou de date de décision, toute modification d'une recommandation décidée et sa suppression. L'expiration d'une proposition par `persist_rm_recommendation_v2` reste possible.

**Isolation organisations et hôtels.** Prouvée par `supabase/tests/multi_hotel_isolation.sql` (§7). Limite de conception, non corrigée : `admin` et `revenue_manager` voient et gèrent tous les hôtels de leur organisation ; `hotel_memberships.membership_role` ne donne aucun droit d'écriture. Une société de gestion qui veut un revenue manager limité à certains hôtels doit aujourd'hui créer une organisation par périmètre. Correction possible : droits d'écriture par rattachement (`membership_role = 'revenue_manager'`). C'est un choix de modèle commercial ; recommandé avant la première vente à un groupe.

**Protection de l'API et des webhooks.** JWT obligatoire, hôtel hors droits = 404, lots ≤ 5 000 lignes, `observedAt` dans le futur refusé, données personnelles refusées dans `raw_payload`, idempotence. Ajouts : rôle `integration`, 429 `RATE_LIMITED`. Webhook n8n : en-tête secret ; pas de signature HMAC horodatée (amélioration possible, l'idempotence limite l'effet d'un rejeu).

**Limitation de débit.** Écriture : déclencheur en base sur `data_ingestion_jobs`, fenêtre glissante de 10 minutes, 120 jobs pour un compte d'intégration, 300 pour un humain ; l'API répond 429. Valable quel que soit le nombre d'instances de l'Edge Function. Lectures et génération de recommandations : **aucune limite applicative** ; seules les limites de la plateforme Supabase s'appliquent. Supabase Auth limite les tentatives de connexion (réglage du projet, non vérifié).

**Secrets.** Aucun secret dans l'arbre de la branche (recherche de motifs de clés, jetons, `service_role`, clés privées). Clé publique Supabase et clé Google Maps : publiques par nature dans le bundle ; la clé Maps doit être restreinte par référent HTTP et par API. Clé Maps de l'historique : à régénérer (Wali). Identifiants fournisseurs : `integration_connections.credential_secret_ref` n'accepte plus qu'une référence `vault:<nom>` ou `env:<nom>` ; `settings` refuse toute clé de type mot de passe, secret, jeton, clé d'API. Le chiffrement réel se fera dans Supabase Vault (ou les secrets de l'Edge Function), lu côté serveur par l'adaptateur ; aucun adaptateur n'en lit encore (aucun connecteur au-delà de « simulé »).

**Journalisation des actions sensibles.** Journaux existants et en ajout seul : décisions RM, décisions événementielles, expériences tarifaires, réglages hôtel, planning, imports (`data_ingestion_jobs`, annulations). Manque : attribution et retrait de rôles et de rattachements (qui a donné accès à qui). Recommandé avant commercialisation.

**Sessions.** JWT Supabase (durée du projet, 1 h par défaut), jeton de rafraîchissement, session persistée dans `localStorage` (supabase-js). Aucun `dangerouslySetInnerHTML` dans `src/`. Pas de Content-Security-Policy : une CSP stricte doit être écrite et testée avec Google Maps et Supabase avant d'être activée ; `vercel.json` pose les autres en-têtes (`nosniff`, `DENY` en cadre, `Referrer-Policy`, `Permissions-Policy`). Protection contre les mots de passe compromis et désactivation de l'inscription publique : à vérifier dans le tableau de bord Supabase (§8).

**Données personnelles et RGPD.** Le modèle canonique ne contient aucun nom, e-mail, téléphone ou adresse de client ; l'API refuse une ligne dont `raw_payload` en contient ; l'assistant d'import détecte ces colonnes et ne les enregistre pas ; l'adaptateur Apaleo ne lit pas les champs client. Les réservations sont identifiées par une clé technique. Données personnelles restantes : comptes utilisateurs (e-mail, nom) et l'adresse figée dans une migration. Base légale, registre des traitements, contrat de sous-traitance (DPA) avec les hôtels, durée de conservation et localisation (projet Supabase en région UE) : à formaliser hors code. Contrôle PII en base (et non seulement dans l'API) : non ajouté, car il risquerait de refuser des imports fichiers légitimes (`room_name`) ; à reconsidérer avec des exports réels.

**Sauvegardes et restauration.** Non vérifiables d'ici. Dépend de l'offre Supabase (sauvegardes quotidiennes à partir de l'offre payante, restauration à l'instant « PITR » en option). Toutes les migrations du socle sont additives et rejouables ; les imports sont annulables un par un (`revert_ingestion_job`). À vérifier : offre et rétention du projet, et un essai de restauration sur un projet de test.

## 5. Ce qu'expose la branche `main`

- `server.ts` de `main` : 32 routes Express sans authentification avec la clé `service_role` (cartographié en phase 1). **Vercel ne l'exécute pas** : le projet construit le frontend Vite en statique (pas de dossier `api/`, pas de `vercel.json` sur `main`). Danger réel seulement si quelqu'un lance `npm start` sur un serveur.
- `src/supabase/migrations` de `main` : 66 tables absentes du socle, plusieurs politiques `USING (true)` pour `authenticated` et des lectures `anon`. La CLI Supabase n'applique pas ce dossier et l'inspection live du 15/11 ne comptait que les 24 migrations du socle : elles ne sont probablement pas en base. **Si elles l'étaient**, tout compte connecté de toute organisation lirait et écrirait ces tables. À confirmer : requêtes 3, 4 et 10 du §6.
- Branche de production Vercel : toujours à confirmer par Wali (action ouverte depuis la phase 1).

## 6. Vérifier la base réelle (lecture seule)

`scripts/security/live_security_check.sql`, à coller dans Supabase > SQL Editor. Uniquement des `SELECT`. Résultat vide = rien à signaler. Requêtes : (1) tables sans RLS, (2) journal RM sans RLS, (3) politiques `true` ou ouvertes à `anon`, (4) écritures autorisées à `anon`, (5) profils modifiables par leur titulaire, (6) `security definer` sans `search_path`, (7) répartition des rôles, (8) rôle donné aux nouveaux comptes, (9) secrets en clair dans les connexions, (10) tables du schéma de `main` présentes. Exécuté sur la base locale corrigée : rien à signaler.

## 7. Preuves (tests)

- `supabase/tests/multi_hotel_isolation.sql` (scénario 25 du brief), dans `run_sql_tests.sh` et donc dans la CI (`sql-migrations`). Deux organisations, trois hôtels, sept profils (RM org A, GM et analyste rattachés à A1, intégration rattachée à A1, intégration non rattachée, RM org B, compte Auth sans profil) :
  1. matrice de lecture sur **toutes** les tables et vues portant `hotel_id`, découvertes dynamiquement (287 contrôles table × utilisateur) : zéro ligne hors périmètre ;
  2. visibilité attendue dans le périmètre (le test n'est pas trivial) ;
  3. écritures croisées refusées (insertion, contournement par l'organisation, mise à jour, suppression, décision, annulation d'import, fiche hôtel) ; rôles en lecture sans écriture ;
  4. rôle `integration` : 16 contrôles (5 autorisations attendues, 11 refus) ;
  5. journal et intégrité des décisions ; 6. secrets en clair refusés ; 7. 121e job refusé ; 8. `anon` refusé sur 41 tables et sur la RPC d'ingestion.
- Contre-épreuve : sur la base **avant** la migration `20261211230000`, un revenue manager de l'organisation B lit le journal de l'hôtel A1 (tarif décidé, motif), y insère une fausse décision, et le rôle `anon` lit, modifie et supprime ce journal. Après la migration : 0 ligne lue, insertion refusée par la RLS.
- `src/domain/connectivityApi.contract.test.ts` : rôle `integration` (dépôt 201, suivi 200, rapprochement 403, hôtel non rattaché 404) et 429.
- Non fait : exécution de l'Edge Function contre PostgREST avec un compte `integration` (le harnais local existe, voir `TEST_REPORT.md` §7) ; tests de charge de la limitation de débit ; tests sur la base réelle.

## 8. Actions humaines (Wali)

1. **Dès que possible** : exécuter `scripts/security/live_security_check.sql` ; si la requête 2 renvoie une ligne, appliquer les deux lignes du §1 (correctif minimal) et vérifier qu'aucune entrée suspecte n'est dans `rm_decision_audit_logs`.
2. Envoyer le résultat des requêtes 3, 4, 7 et 10 pour statuer sur le schéma de `main`.
3. Appliquer `20261211230000` après les autres migrations en attente, sur une branche Supabase ou une préproduction d'abord.
4. Tableau de bord Supabase Auth : inscription publique désactivée, protection des mots de passe compromis activée, URL de redirection limitées, limites de connexion par défaut conservées.
5. Régénérer et restreindre la clé Google Maps (référent HTTP + API Maps JavaScript seule).
6. Vérifier l'offre Supabase (sauvegardes, PITR) et faire un essai de restauration sur un projet de test.
7. Décider du modèle de droits par hôtel pour les groupes (§4, isolation).
