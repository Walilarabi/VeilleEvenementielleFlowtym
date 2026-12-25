# RMS / Super Admin Flowtym — lot 1 (préparation uniquement)

L'identifiant de catalogue est `rms`. Ne pas considérer le RMS disponible parce qu'il est visible dans le Super Admin. La préversion existe, mais aucun déploiement de production n'est démontré. Les sources de la branche actuelle de nouvelle génération correspondent au projet Supabase RMS actif ; le main historique utilise un autre schéma.

## Contrat interne
Uniquement depuis un serveur d'administration de confiance et après validation des identifiants canoniques : appeler `flowtym_rms_register_hotel_link` avec `p_central_organization_id`, `p_central_hotel_id`, `p_rms_organization_id`, `p_rms_hotel_id` (UUID). L'appel exige service_role et ne crée ni hôtel ni membre ; il est idempotent, les correspondances sont bijectives, et un conflit ou une discordance d'organisation est refusé. Ne jamais matcher par nom ou adresse. Lecture via `flowtym_rms_hotel_link_status` (même organisation centrale et hôtel). État `unmapped`, `mapped_unverified` ou `mapping_invalid`, toujours `enabled:false`. Aucun droit accordé ou retiré. Pas de donnée opérationnelle copiée. La base du RMS reste distincte.

## Avant activation commerciale
Un second lot doit ajouter le provisioning idempotent pour nouveaux hôtels, appliquer l'activation/version et les révocations au contrôle d'accès serveur, adapter toutes les politiques RLS et RPC hotel-scoped (l'actuel accès d'administrateurs/revenue managers par organisation ne vérifie pas is_active), vérifier accès temps réel et tests d'isolation des hôtels avec comptes synthétiques. Ne pas utiliser is_active seul ni une logique d'interface comme garde d'accès. Conserver les anciens accès RMS inchangés jusqu'à validation. Pas d'appel en production, d'accès ajouté ni de migration appliquée par ce lot.

## Tests isolés
`node supabase/tests/rms_central_hotel_registry.test.cjs` avec `@electric-sql/pglite` installé dans un environnement de test. Vérifie la correspondance, l'idempotence, les refus d'organisation et de doublon, accès ni anon/authenticated, et absence de modification des hôtels. 14 assertions validées en base PostgreSQL embarquée synthétique. La suite intégrée d'application reste nécessaire.
