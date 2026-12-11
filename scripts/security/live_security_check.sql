-- FLOWTYM — contrôle de sécurité en LECTURE SEULE de la base Supabase réelle.
-- À coller dans Supabase > SQL Editor. Ne modifie rien (uniquement des SELECT).
-- Chaque requête renvoie les anomalies ; un résultat vide = rien à signaler.
-- Détail et interprétation : docs/SECURITY_AUDIT.md §6.

-- 1. CRITIQUE si non vide : tables exposées sans RLS (lisibles et modifiables avec la clé publique).
select n.nspname as schema, c.relname as table_sans_rls
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where c.relkind in ('r','p') and n.nspname = 'public' and not c.relrowsecurity
order by 2;

-- 2. CRITIQUE si non vide : le journal des décisions RM sans RLS (défaut connu du socle).
select relname, relrowsecurity as rls_active
from pg_class where oid = 'public.rm_decision_audit_logs'::regclass and not relrowsecurity;

-- 3. ÉLEVÉ si non vide : politiques ouvertes à tous (USING true / WITH CHECK true) ou à anon.
select tablename, policyname, cmd, roles::text, qual, with_check
from pg_policies
where schemaname = 'public'
  and (coalesce(qual, '') ~* '^\(?\s*true\s*\)?$' or coalesce(with_check, '') ~* '^\(?\s*true\s*\)?$'
       or roles::text ~ 'anon|public')
order by 1, 2;

-- 4. ÉLEVÉ si non vide : droits d'écriture du rôle anon sur des tables.
select table_name, string_agg(privilege_type, ',' order by privilege_type) as droits_anon
from information_schema.role_table_grants
where grantee = 'anon' and table_schema = 'public' and privilege_type in ('INSERT','UPDATE','DELETE','TRUNCATE')
group by 1 order by 1;

-- 5. ÉLEVÉ si non vide : profils modifiables par leur titulaire (élévation de rôle).
select policyname, cmd, qual, with_check from pg_policies
where schemaname = 'public' and tablename = 'users' and cmd in ('UPDATE','INSERT','ALL','DELETE');

-- 6. MOYEN si non vide : fonctions SECURITY DEFINER exposées sans search_path figé.
select n.nspname, p.proname
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where p.prosecdef and n.nspname = 'public'
  and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) c where c like 'search_path=%');

-- 7. Répartition des rôles (vérifier qu'aucun compte inattendu n'est super_admin / admin / revenue_manager).
select role, count(*) as comptes, count(*) filter (where organization_id is null) as sans_organisation
from public.users group by role order by role;

-- 8. Profil attribué aux nouveaux comptes par le déclencheur Auth (attendu après correctif : 'analyst').
select pg_get_functiondef(p.oid) ilike '%''revenue_manager''%' as nouveau_compte_revenue_manager
from pg_proc p where p.oid = to_regprocedure('public.handle_new_auth_user()');

-- 9. MOYEN si non vide : valeur ressemblant à un secret stockée en clair dans integration_connections.
select id, provider, connection_name
from public.integration_connections
where (credential_secret_ref is not null and credential_secret_ref !~ '^(vault|env):')
   or settings::text ~* '"[a-z_]*(password|passwd|secret|api_?key|apikey|access_?token|refresh_?token|private_?key|bearer)[a-z_]*"\s*:';

-- 10. ÉLEVÉ si une de ces tables existe : tables créées par les migrations de la branche main
--     (src/supabase/migrations, schéma AI Studio, plusieurs en USING (true) ou ouvertes à anon).
--     Pour chacune, relire les requêtes 1, 3 et 4.
select c.relname as table_issue_de_main, c.relrowsecurity as rls_active
from pg_class c
where c.relnamespace = 'public'::regnamespace and c.relkind = 'r'
  and c.relname in (
    'ari_push_jobs','audit_logs','competitive_rate_snapshots','competitors','daily_inventory','daily
    _inventory_history','daily_inventory_states','daily_rate_recommendations','daily_rates','daily_r
    estrictions','dedge_inventory_days','distribution_channels','event_proposals','hotel_connectivit
    y_configs','hotel_geo_settings','hotel_rms_configs','hotel_venue_distances','import_errors','imp
    ort_jobs','import_mappings','integration_capabilities','integration_mappings','integrations','le
    arned_calibration_rules','lighthouse_rates','major_event_email_alert_configs','major_event_email
    _alert_logs','market_segments','meal_plan_settings','otb_pace_snapshots','pricing_guardrails','r
    ate_calendar_cells','rate_cell_audit_history','rate_change_history','rate_import_items','rate_im
    port_jobs','rate_parity_checks','rate_plan_conditions','rate_plan_external_mappings','rate_plan_
    mappings','rate_plan_relations','rate_plan_rules','rate_plans','rate_recommendations_ledger','ra
    te_reference_settings','rate_restrictions','rate_shop_batches','rate_supplements','rate_sync_con
    flicts','rate_sync_operations','reservation_stay_nights','reservations','rm_alerts','rm_decision
    _records','room_type_external_mappings','room_type_mappings','room_types','scheduled_rate_change
    s','season_calendars','synchronization_conflicts','synchronization_jobs','synchronization_logs',
    'system_admin_configs','system_operation_logs','tariff_config_snapshots','user_hotel_access'
  )
order by 1;
