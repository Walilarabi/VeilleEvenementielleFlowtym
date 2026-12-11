# FLOWTYM RMS — Plan de retour arrière

Complète `REVENUE_BACKEND_ROLLBACK.md` (socle de novembre, toujours valable) pour le lot du 11/12/2026. **Non exercé** : aucun de ces lots n'a été déployé, donc aucun retour arrière n'a été joué en conditions réelles. Le retour arrière de l'Edge Function et du frontend a été raisonné, pas testé ; celui des données repose sur les RPC d'annulation testées en SQL local.

## 1. Principe

Toutes les migrations sont **additives** (nouvelles tables, colonnes, fonctions, politiques). On ne supprime jamais une table ni une donnée pour revenir en arrière : on revient au code précédent, et si une migration elle-même pose problème, on applique une **migration corrective** relue. Les tables créées par le lot peuvent rester en place, vides ou non, sans effet sur l'ancien code (qui ne les lit pas).

## 2. Par couche, du plus rapide au plus lourd

| Couche | Symptôme | Retour arrière | Délai |
|---|---|---|---|
| Frontend (Vercel) | Écran cassé, régression visuelle | Vercel > Deployments > déploiement précédent > « Instant Rollback » (ou « Promote to Production ») | Minutes |
| Edge Function | Erreurs 5xx, propositions aberrantes | Redéployer `index.ts`, `deno.json` et `_shared/` du dernier commit sain : `git checkout <commit> -- supabase/functions/revenue-api && supabase functions deploy revenue-api`. Vérifier `verify_jwt = true`. En urgence : désactiver la fonction dans le tableau de bord (l'interface affiche alors l'absence de recommandations, sans rien inventer) | Minutes |
| Propositions du moteur | Mauvaises recommandations générées | Elles restent « en attente » tant que personne ne décide : rien n'est appliqué. Les refuser dans Décisions RM, ou les laisser expirer à la génération suivante avec un moteur corrigé (`20261211190000`). Aucun tarif n'a été envoyé à un PMS | Immédiat |
| Import de données erroné | Mauvais fichier importé | Historique des imports > « Annuler » avec motif (RPC `revert_ingestion_job`, auditée) : l'état antérieur est restauré, le fichier redevient importable | Immédiat |
| Migration | Échec ou comportement inattendu | Voir §3 | Heures |

## 3. Migrations du 11/12/2026

L'ancien code (Edge Function v17 et frontend antérieur) fonctionne avec les 6 migrations appliquées : elles ajoutent des objets que l'ancien code ignore. Deux exceptions à connaître :

- **`20261211230000` (sécurité)** : après elle, une décision tarifaire ne peut plus être écrite que par `record_rm_decision`, et les nouveaux comptes Auth reçoivent le rôle `analyst`. Si un ancien écran écrivait une décision directement dans `daily_rate_intelligence`, il échouera : c'est voulu (garde-fou). Forward-fix possible si un usage légitime est bloqué : relire la garde (`flowtym.decision_rpc`) plutôt que la supprimer. Ne pas désactiver la RLS du journal des décisions pour « débloquer ».
- **`20261211190000`** : expire (statut `expired`) les propositions en attente d'une version précédente du moteur quand une nouvelle version propose. Ce n'est pas réversible ligne à ligne, mais aucune donnée n'est perdue (ligne conservée, statut changé) et aucune décision humaine n'est touchée.

Échec en cours d'application d'une migration : les fichiers du 11/12 sont encadrés par `begin; … commit;`, donc un échec n'applique rien ; corriger la cause (par exemple doublons de photos de carnet pour `170000`) et relancer le même fichier, idempotent.

Retrait complet d'un objet (exceptionnel) : migration relue, nommée `…_revert_<objet>.sql`, qui retire uniquement les politiques ou fonctions fautives. Jamais de `drop table` sur des tables contenant des données saisies ou importées.

- **`20261212090000` (lecture compacte des réservations)** : additive. Retour arrière sans perte : `drop function public.reservation_events_engine_window(uuid,date,date,timestamptz,timestamptz); drop index if exists public.hotel_reservation_events_export_idx;` L'Edge Function bascule alors d'elle-même sur la lecture paginée de repli (signalée dans la preuve).

## 4. Après un retour arrière

- `scripts/security/live_security_check.sql` : résultat vide.
- Fonction `revenue-api` ACTIVE, `verify_jwt = true`.
- Un compte lecteur ne voit pas de bouton de décision ; un compte d'un autre hôtel ne voit rien de l'hôtel concerné (contrôle manuel, deux comptes).
- Consigner l'incident et la version restaurée dans `docs/MISSION_TRACKING.md`.
