# FLOWTYM RMS — Guide de déploiement

**Rien de ce qui suit n'a été exécuté.** Aucune migration de la branche n'est appliquée au Supabase réel, l'Edge Function de la branche n'est pas déployée et aucun déploiement Vercel de production n'a été lancé. Ce guide est la procédure à suivre, dans l'ordre, par une personne ayant les droits sur Supabase et Vercel. Le retour arrière est dans `ROLLBACK_PLAN.md`.

## 0. Règles

- Toujours d'abord sur une **branche Supabase ou un projet de préproduction**, jamais directement sur `aliploqizujgovnlgjvg`.
- Ne jamais fusionner dans `main` sans décision explicite de Wali : selon le réglage Vercel (non vérifié, voir §6), une fusion dans la branche de production déclenche un déploiement de production.
- Ordre impératif : **base → Edge Function → frontend**. L'inverse casse des écrans (routes ou RPC absentes).

## 1. Prérequis

| Élément | Valeur | Vérifié ? |
|---|---|---|
| Projet Supabase | `aliploqizujgovnlgjvg` (`supabase/config.toml`) | Non joignable depuis la session de travail |
| Edge Function | `revenue-api`, `verify_jwt = true` | Version déployée connue au 15/11 : 17 (`REVENUE_BACKEND_ROLLBACK.md`) |
| Projet Vercel | `mon-flowtym-rms` (équipe `walis-projects`), lié au dépôt GitHub | Branche de production **non vérifiée** |
| Variables Vercel | `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY`, `VITE_GOOGLE_MAPS_API_KEY` (nouvelle clé, restreinte par référent) | À faire |
| Outils | Supabase CLI, accès SQL Editor, Node 22 | — |

## 2. Préparer (lecture seule)

1. Lister les migrations déjà appliquées :
   ```sql
   select version from supabase_migrations.schema_migrations order by version;
   ```
   L'inspection du 15/11 en comptait 24 ; le dépôt en contient 26 antérieures au 11/12. Toute migration du socle absente doit être appliquée **avant** celles du 11/12, dans l'ordre des horodatages.
2. Exécuter `scripts/security/live_security_check.sql` (SELECT uniquement). Si la requête 2 renvoie une ligne (journal des décisions sans RLS), appliquer immédiatement le correctif minimal de `SECURITY_AUDIT.md` §1.
3. Vérifier qu'il n'existe pas de doublons dans les photos de carnet (`MANUAL_DATA_INGESTION.md` §9, point 5), condition de l'index unique de `20261211170000`.
4. Noter le réglage *Project Settings > API > Max rows* (1 000 par défaut). Le code ne dépend plus de sa valeur (pagination), mais une valeur différente explique d'éventuels écarts avec les tests.
5. Sauvegarde : confirmer le plan Supabase (Pro : sauvegardes quotidiennes conservées 7 jours ; PITR en option payante) et noter l'heure de la dernière sauvegarde.

## 3. Migrations (branche Supabase ou préproduction d'abord)

Dans cet ordre exact, une à une, en vérifiant l'absence d'erreur après chacune :

| # | Migration | Ce qu'elle apporte | Dépendance |
|---|---|---|---|
| 1 | `20261211120000_rate_planning_configuration_inventory.sql` | Planning tarifaire, règles, ajustements d'inventaire (4 tables, RPC auditées) | Socle complet |
| 2 | `20261211150000_recommendation_reproposal_after_decision.sql` | Nouvelle proposition possible après une décision | Rejoue `persist_rm_recommendation_v2` de `20261115140000` |
| 3 | `20261211170000_manual_data_ingestion.sql` | Tables d'import (réservations, tarifs concurrents, demande, budget), RPC `ingest_normalized_rows`, annulation d'import | Index unique sur les photos de carnet (§2.3) |
| 4 | `20261211190000_expire_superseded_pending_recommendations.sql` | Expire les propositions en attente d'une ancienne version du moteur | **Doit précéder le déploiement de l'Edge Function** (sinon doublons de propositions) ; après n°2 |
| 5 | `20261211213000_event_suggestion_publication.sql` | Propositions d'événements sourcées, publication par `super_admin` | Après n°4 |
| 6 | `20261211230000_security_hardening_integration_role.sql` | RLS du journal des décisions, rôle `integration`, garde des décisions, limitation de débit, secrets | Après n°5 |
| 7 | `20261212090000_reservation_engine_window.sql` | Fonction `reservation_events_engine_window` (lecture compacte des réservations, sans plafond de lignes) et un index | Après n°3 ; à appliquer avant de déployer l'Edge Function (sinon voie de repli paginée, plus lente, avec l'ancienne limite du déplacement hors période) |

Commande (CLI, sur la cible choisie) : `supabase db push` depuis la branche, ou coller chaque fichier dans le SQL Editor dans l'ordre. Chaque fichier est idempotent : le rejouer ne casse rien.

Contrôles après migrations, sur la même cible :
- `scripts/security/live_security_check.sql` : résultat vide attendu.
- Les tests SQL autonomes de `supabase/tests/` créent puis annulent leurs données ; ils sont prévus pour une base jetable. Ne les lancer sur une préproduction que si elle est jetable.

## 4. Edge Function

```bash
supabase functions deploy revenue-api --project-ref <ref de la cible>
```
Puis vérifier : fonction ACTIVE, `verify_jwt` toujours vrai ; `GET .../revenue-api/recommendations-v2-status` avec un JWT utilisateur répond 200 `{"ok":true,"version":2}` ; sans JWT, la passerelle refuse (401). Le moteur déployé s'identifie `pricing_v3_3_room_type`.

Avant la première génération réelle : paramétrer `pricing_v1` de l'hôtel (plancher, plafond, variation maximale, poids, courbe de montée en charge ; `RECOMMENDATION_ENGINE.md` §8), sinon la génération refuse de calculer, ce qui est voulu.

## 5. Frontend (Vercel)

1. Renseigner les trois variables d'environnement pour l'environnement visé (Preview d'abord).
2. Chaque push de branche crée une preview protégée par SSO : vérifier la preview de `feat/flowtym-rms-next-generation` contre la préproduction (connexion, Flowboard, import d'un fichier synthétique, génération, décision, annulation d'import).
3. La mise en production n'a lieu qu'à la fusion dans la branche de production Vercel, **sur décision de Wali**. Une PR en brouillon vers `main` ne déploie rien en production.

## 6. Vérifications manquantes avant une mise en production

- Branche de production Vercel (Paramètres du projet > Git) : non vérifiée.
- Protection contre les mots de passe compromis dans Supabase Auth : désactivée au 15/11.
- Inscription publique : à désactiver si l'outil n'est pas en libre-service.
- Compte n8n : créer un utilisateur de rôle `integration`, jamais `revenue_manager` (`N8N_WORKFLOWS.md`).
- Clé Google Maps : l'ancienne est dans l'historique public ; la régénérer et restreindre la nouvelle.
