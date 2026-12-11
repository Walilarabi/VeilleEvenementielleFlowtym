-- Phase 17 — Durcissement sécurité et rôle « integration » (docs/SECURITY_AUDIT.md).
-- Additive et rejouable : aucune donnée supprimée, aucune table supprimée.
-- À appliquer après 20261211190000, sur une branche Supabase ou une préproduction d'abord.
--
-- 1. rm_decision_audit_logs : RLS activée (elle ne l'était pas : les politiques existantes étaient
--    inertes), lecture par hôtel, insertion seulement au nom de l'appelant.
-- 2. Rôle « integration » (compte technique n8n / scripts) : aucun accès à l'échelle de
--    l'organisation, uniquement les hôtels rattachés par hotel_memberships ; il peut créer ses jobs
--    d'ingestion et y écrire via ingest_normalized_rows, relire ses propres jobs et lignes, lire les
--    référentiels nécessaires au rapprochement (typologies, plans, concurrents). Il ne peut ni lire
--    les recommandations, ni décider, ni annuler un import, ni modifier un paramètre.
-- 3. Décisions tarifaires : impossible de changer statut/tarif décidé hors de record_rm_decision
--    (donc sans journal d'audit), impossible de supprimer une recommandation décidée.
-- 4. Limitation de débit des jobs d'ingestion par utilisateur (fenêtre glissante de 10 minutes).
-- 5. integration_connections : aucune valeur secrète en clair (référence de coffre uniquement).
-- 6. Journal des décisions événementielles : lecture limitée aux hôtels accessibles (et non à
--    toute l'organisation).
-- 7. anon : plus aucun droit sur les tables par hôtel (défense en profondeur).
-- 8. Nouveau compte Auth : profil « analyst » au lieu de « revenue_manager ».
begin;

-- ---------------------------------------------------------------------------
-- 1. Journal des décisions RM
-- ---------------------------------------------------------------------------
alter table public.rm_decision_audit_logs enable row level security;
drop policy if exists flowtym_tenant_insert on public.rm_decision_audit_logs;
create policy flowtym_tenant_insert on public.rm_decision_audit_logs for insert to authenticated
  with check (actor_user_id = (select auth.uid()) and flowtym_private.can_manage_hotel(hotel_id, organization_id));
-- La politique de lecture existante (can_access_hotel) devient enfin effective.
revoke all on public.rm_decision_audit_logs from anon;
revoke update, delete on public.rm_decision_audit_logs from authenticated;

-- ---------------------------------------------------------------------------
-- 2. Rôle integration
-- ---------------------------------------------------------------------------
-- Contrainte de rôle des profils : remplacée par une version qui accepte 'integration'.
-- NOT VALID : les lignes existantes ne sont pas revérifiées (aucun échec sur une base dont les
-- valeurs historiques différeraient) ; toute nouvelle écriture est contrôlée.
do $$
declare c record;
begin
  for c in
    select conname from pg_constraint
    where conrelid = 'public.users'::regclass and contype = 'c'
      and pg_get_constraintdef(oid) ilike '%role%' and conname <> 'users_role_allowed'
  loop
    execute format('alter table public.users drop constraint %I', c.conname);
  end loop;
  if not exists (select 1 from pg_constraint where conrelid = 'public.users'::regclass and conname = 'users_role_allowed') then
    alter table public.users add constraint users_role_allowed
      check (role in ('super_admin','admin','revenue_manager','gm','analyst','integration')) not valid;
  end if;

  for c in
    select conname from pg_constraint
    where conrelid = 'public.hotel_memberships'::regclass and contype = 'c'
      and pg_get_constraintdef(oid) ilike '%membership_role%' and conname <> 'hotel_memberships_role_allowed'
  loop
    execute format('alter table public.hotel_memberships drop constraint %I', c.conname);
  end loop;
  if not exists (select 1 from pg_constraint where conrelid = 'public.hotel_memberships'::regclass and conname = 'hotel_memberships_role_allowed') then
    alter table public.hotel_memberships add constraint hotel_memberships_role_allowed
      check (membership_role in ('hotel_gm','revenue_manager','analyst','viewer','integration')) not valid;
  end if;
end $$;

create or replace function flowtym_private.is_integration_user()
returns boolean
language sql stable security invoker
set search_path = pg_catalog, public, flowtym_private
as $$
  select exists (select 1 from public.users u where u.id = (select auth.uid()) and u.role = 'integration');
$$;

-- Lecture générique : le compte d'intégration en est exclu, même rattaché à l'hôtel.
create or replace function flowtym_private.can_access_hotel(p_hotel_id uuid, p_organization_id uuid)
returns boolean
language sql stable security invoker
set search_path = pg_catalog, public, flowtym_private
as $$
  select exists (
    select 1
    from public.users u
    where u.id = (select auth.uid())
      and u.role <> 'integration'
      and (
        u.role = 'super_admin'
        or (
          u.organization_id = p_organization_id
          and (
            u.role in ('admin','revenue_manager')
            or exists (
              select 1 from public.hotel_memberships hm
              where hm.hotel_id = p_hotel_id and hm.user_id = u.id
            )
          )
        )
      )
  );
$$;

-- Droit d'ingestion : gestionnaire de l'hôtel, ou compte d'intégration explicitement rattaché.
create or replace function flowtym_private.can_ingest_hotel(p_hotel_id uuid, p_organization_id uuid)
returns boolean
language sql stable security invoker
set search_path = pg_catalog, public, flowtym_private
as $$
  select flowtym_private.can_manage_hotel(p_hotel_id, p_organization_id)
      or exists (
        select 1
        from public.users u
        join public.hotel_memberships hm
          on hm.user_id = u.id and hm.hotel_id = p_hotel_id and hm.organization_id = p_organization_id
        where u.id = (select auth.uid())
          and u.role = 'integration'
          and u.organization_id = p_organization_id
      );
$$;

-- Compte d'intégration seulement (sans le cas gestionnaire), pour les politiques ci-dessous.
create or replace function flowtym_private.is_integration_for_hotel(p_hotel_id uuid, p_organization_id uuid)
returns boolean
language sql stable security invoker
set search_path = pg_catalog, public, flowtym_private
as $$
  select flowtym_private.is_integration_user() and flowtym_private.can_ingest_hotel(p_hotel_id, p_organization_id);
$$;

-- Job d'ingestion créé par l'appelant et rattaché au même hôtel.
create or replace function flowtym_private.is_own_ingestion_job(p_job_id uuid, p_hotel_id uuid)
returns boolean
language sql stable security invoker
set search_path = pg_catalog, public, flowtym_private
as $$
  select p_job_id is not null and exists (
    select 1 from public.data_ingestion_jobs j
    where j.id = p_job_id and j.hotel_id = p_hotel_id and j.created_by = (select auth.uid())
  );
$$;

revoke all on function flowtym_private.is_integration_user() from public, anon;
revoke all on function flowtym_private.can_ingest_hotel(uuid,uuid) from public, anon;
revoke all on function flowtym_private.is_integration_for_hotel(uuid,uuid) from public, anon;
revoke all on function flowtym_private.is_own_ingestion_job(uuid,uuid) from public, anon;
revoke all on function flowtym_private.can_access_hotel(uuid,uuid) from public, anon;
revoke all on function flowtym_private.can_manage_hotel(uuid,uuid) from public, anon;
grant execute on function flowtym_private.is_integration_user() to authenticated;
grant execute on function flowtym_private.can_ingest_hotel(uuid,uuid) to authenticated;
grant execute on function flowtym_private.is_integration_for_hotel(uuid,uuid) to authenticated;
grant execute on function flowtym_private.is_own_ingestion_job(uuid,uuid) to authenticated;
grant execute on function flowtym_private.can_access_hotel(uuid,uuid) to authenticated;
grant execute on function flowtym_private.can_manage_hotel(uuid,uuid) to authenticated;

-- L'annuaire des hôtels : le compte d'intégration voit seulement ses hôtels rattachés.
drop policy if exists hotels_read_integration on public.hotels;
create policy hotels_read_integration on public.hotels for select to authenticated
  using (flowtym_private.is_integration_for_hotel(id, organization_id));

-- Jobs d'ingestion : création, relecture et clôture de ses propres jobs API/n8n uniquement.
drop policy if exists flowtym_integration_select on public.data_ingestion_jobs;
drop policy if exists flowtym_integration_insert on public.data_ingestion_jobs;
drop policy if exists flowtym_integration_update on public.data_ingestion_jobs;
create policy flowtym_integration_select on public.data_ingestion_jobs for select to authenticated
  using (created_by = (select auth.uid()) and flowtym_private.is_integration_for_hotel(hotel_id, organization_id));
create policy flowtym_integration_insert on public.data_ingestion_jobs for insert to authenticated
  with check (
    created_by = (select auth.uid())
    and status in ('queued','running')
    and integration_id is null
    and (job_type like 'api\_import:%' or job_type like 'n8n\_import:%')
    and flowtym_private.is_integration_for_hotel(hotel_id, organization_id)
  );
create policy flowtym_integration_update on public.data_ingestion_jobs for update to authenticated
  using (created_by = (select auth.uid()) and flowtym_private.is_integration_for_hotel(hotel_id, organization_id))
  with check (
    created_by = (select auth.uid())
    and status in ('running','completed','partial','failed')
    and integration_id is null
    and (job_type like 'api\_import:%' or job_type like 'n8n\_import:%')
    and flowtym_private.is_integration_for_hotel(hotel_id, organization_id)
  );

-- Observations écrites par ingest_normalized_rows : insertion dans ses propres jobs, relecture de
-- ses propres lignes seulement (nécessaire à INSERT … RETURNING), jamais celles des humains.
do $$
declare t text;
begin
  foreach t in array array[
    'hotel_reservation_events','hotel_competitor_rate_observations','hotel_market_demand_observations',
    'hotel_budget_targets','hotel_inventory_snapshots','hotel_reservation_snapshots'
  ] loop
    execute format('drop policy if exists flowtym_integration_select on public.%I', t);
    execute format('drop policy if exists flowtym_integration_insert on public.%I', t);
    execute format(
      'create policy flowtym_integration_select on public.%I for select to authenticated using ('
      || 'flowtym_private.is_integration_for_hotel(hotel_id, organization_id) '
      || 'and flowtym_private.is_own_ingestion_job(ingestion_job_id, hotel_id))', t);
    execute format(
      'create policy flowtym_integration_insert on public.%I for insert to authenticated with check ('
      || 'flowtym_private.is_integration_for_hotel(hotel_id, organization_id) '
      || 'and flowtym_private.is_own_ingestion_job(ingestion_job_id, hotel_id))', t);
  end loop;
end $$;

-- Référentiels nécessaires au rapprochement des libellés (typologie, plan, concurrent).
do $$
declare t text;
begin
  foreach t in array array['hotel_room_types','hotel_rate_plans','competitor_hotels'] loop
    execute format('drop policy if exists flowtym_integration_select on public.%I', t);
    execute format(
      'create policy flowtym_integration_select on public.%I for select to authenticated using ('
      || 'flowtym_private.is_integration_for_hotel(hotel_id, organization_id))', t);
  end loop;
end $$;

-- Port d'entrée unique, désormais ouvert au compte d'intégration (sur ses propres jobs).
create or replace function public.ingest_normalized_rows(
  p_job_id uuid,
  p_dataset text,
  p_observed_at timestamptz,
  p_rows jsonb
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_job public.data_ingestion_jobs;
  v_total integer;
  v_inserted integer := 0;
  v_inserted_extra integer := 0;
begin
  if v_user is null then raise exception 'AUTH_REQUIRED'; end if;
  if p_rows is null or jsonb_typeof(p_rows) <> 'array' then raise exception 'ROWS_MUST_BE_ARRAY'; end if;
  v_total := jsonb_array_length(p_rows);
  if v_total = 0 then return jsonb_build_object('received', 0, 'inserted', 0, 'alreadyPresent', 0); end if;
  if v_total > 5000 then raise exception 'BATCH_TOO_LARGE'; end if;
  if p_observed_at is null or p_observed_at > now() + interval '5 minutes' then raise exception 'INVALID_OBSERVED_AT'; end if;

  select * into v_job from public.data_ingestion_jobs where id = p_job_id;
  if not found then raise exception 'JOB_NOT_FOUND'; end if;
  -- Humain : admin / revenue manager de l'hôtel. Compte d'intégration : hôtel rattaché ET job qu'il a lui-même créé.
  if not (
    flowtym_private.can_manage_hotel(v_job.hotel_id, v_job.organization_id)
    or (flowtym_private.can_ingest_hotel(v_job.hotel_id, v_job.organization_id) and v_job.created_by = v_user)
  ) then raise exception 'FORBIDDEN'; end if;
  if v_job.status <> 'running' then raise exception 'JOB_NOT_RUNNING'; end if;

  if p_dataset = 'reservations' then
    with src as (
      select r.* from jsonb_to_recordset(p_rows) as r(
        reservation_key text, external_reservation_id text, channel_reference text, status text,
        booked_at timestamptz, source_updated_at timestamptz, cancelled_at timestamptz,
        arrival_date date, departure_date date, rooms_count integer, guests_count integer,
        room_type_label text, rate_plan_label text, channel text, segment text,
        room_revenue numeric, revenue_basis text, currency text, raw_payload jsonb)
    ), ins as (
      insert into public.hotel_reservation_events(
        organization_id, hotel_id, ingestion_job_id, source_system, reservation_key, external_reservation_id,
        channel_reference, status, booked_at, source_updated_at, cancelled_at, arrival_date, departure_date,
        rooms_count, guests_count, room_type_id, room_type_label, rate_plan_id, rate_plan_label, channel, segment,
        room_revenue, revenue_basis, currency, observed_at, raw_payload)
      select v_job.organization_id, v_job.hotel_id, v_job.id, v_job.source_system, s.reservation_key, s.external_reservation_id,
        s.channel_reference, s.status, s.booked_at, s.source_updated_at, s.cancelled_at, s.arrival_date, s.departure_date,
        coalesce(s.rooms_count, 1), s.guests_count,
        (select rt.id from public.hotel_room_types rt where rt.hotel_id = v_job.hotel_id
           and (lower(rt.code) = lower(s.room_type_label) or lower(rt.name) = lower(s.room_type_label)) order by rt.code limit 1),
        s.room_type_label,
        (select rp.id from public.hotel_rate_plans rp where rp.hotel_id = v_job.hotel_id
           and (lower(rp.code) = lower(s.rate_plan_label) or lower(rp.name) = lower(s.rate_plan_label)) order by rp.code limit 1),
        s.rate_plan_label, s.channel, s.segment, s.room_revenue, coalesce(s.revenue_basis, 'unknown'),
        coalesce(upper(s.currency), 'EUR'), p_observed_at, coalesce(s.raw_payload, '{}'::jsonb)
      from src s
      on conflict (hotel_id, source_system, reservation_key, observed_at) do nothing
      returning 1
    ) select count(*) into v_inserted from ins;

  elsif p_dataset = 'daily_performance' then
    with src as (
      select r.* from jsonb_to_recordset(p_rows) as r(
        stay_date date, total_rooms integer, out_of_order_rooms integer, rooms_available integer, rooms_sold integer,
        room_revenue numeric, adr numeric, occupancy_pct numeric, current_bar numeric, raw_payload jsonb)
    ), ins as (
      insert into public.hotel_inventory_snapshots(
        organization_id, hotel_id, room_type_id, stay_date, snapshot_at, source_system, source_status,
        total_rooms, sellable_rooms, rooms_sold, rooms_available, out_of_order_rooms, occupancy_pct, current_bar,
        currency, raw_payload, ingestion_job_id)
      select v_job.organization_id, v_job.hotel_id, null, s.stay_date, p_observed_at, v_job.source_system, 'imported',
        s.total_rooms,
        case when s.total_rooms is not null and s.out_of_order_rooms is not null then s.total_rooms - s.out_of_order_rooms end,
        s.rooms_sold, s.rooms_available, s.out_of_order_rooms, s.occupancy_pct, s.current_bar,
        'EUR', coalesce(s.raw_payload, '{}'::jsonb) || jsonb_build_object('ingestionJobId', v_job.id), v_job.id
      from src s
      where s.total_rooms is not null or s.rooms_available is not null or s.rooms_sold is not null
         or s.out_of_order_rooms is not null or s.occupancy_pct is not null or s.current_bar is not null
      on conflict (hotel_id, stay_date, snapshot_at, source_system) where room_type_id is null do nothing
      returning 1
    ) select count(*) into v_inserted from ins;

    with src as (
      select r.* from jsonb_to_recordset(p_rows) as r(
        stay_date date, rooms_sold integer, room_revenue numeric, adr numeric, raw_payload jsonb)
    ), ins as (
      insert into public.hotel_reservation_snapshots(
        organization_id, hotel_id, stay_date, snapshot_at, source_system, source_status,
        rooms_otb, room_nights_otb, booked_revenue, booked_adr, currency, ingestion_job_id, raw_payload)
      select v_job.organization_id, v_job.hotel_id, s.stay_date, p_observed_at, v_job.source_system, 'imported',
        s.rooms_sold, s.rooms_sold, s.room_revenue, s.adr, 'EUR', v_job.id, coalesce(s.raw_payload, '{}'::jsonb)
      from src s
      where s.rooms_sold is not null or s.room_revenue is not null
      on conflict (hotel_id, stay_date, snapshot_at, source_system) where room_type_id is null and segment is null and channel is null do nothing
      returning 1
    ) select count(*) into v_inserted_extra from ins;

  elsif p_dataset = 'competitor_rates' then
    with src as (
      select r.* from jsonb_to_recordset(p_rows) as r(
        competitor_name text, stay_date date, rate_amount numeric, availability_status text,
        room_type_label text, rate_plan_label text, los_nights integer, guests_count integer,
        breakfast_included boolean, refundable boolean, channel text, currency text, raw_payload jsonb)
    ), ins as (
      insert into public.hotel_competitor_rate_observations(
        organization_id, hotel_id, ingestion_job_id, competitor_id, competitor_name, stay_date, observed_at, source_system,
        rate_amount, availability_status, room_type_label, rate_plan_label, los_nights, guests_count,
        breakfast_included, refundable, channel, currency, raw_payload)
      select v_job.organization_id, v_job.hotel_id, v_job.id,
        (select c.id from public.competitor_hotels c where c.hotel_id = v_job.hotel_id
           and lower(c.competitor_name) = lower(s.competitor_name) limit 1),
        s.competitor_name, s.stay_date, p_observed_at, v_job.source_system,
        s.rate_amount, s.availability_status, s.room_type_label, s.rate_plan_label, s.los_nights, s.guests_count,
        s.breakfast_included, s.refundable, s.channel, coalesce(upper(s.currency), 'EUR'), coalesce(s.raw_payload, '{}'::jsonb)
      from src s
      on conflict do nothing
      returning 1
    ) select count(*) into v_inserted from ins;

  elsif p_dataset = 'market_demand' then
    with src as (
      select r.* from jsonb_to_recordset(p_rows) as r(
        stay_date date, demand_index numeric, demand_level text, market_occupancy_pct numeric, note text, raw_payload jsonb)
    ), ins as (
      insert into public.hotel_market_demand_observations(
        organization_id, hotel_id, ingestion_job_id, stay_date, observed_at, source_system,
        demand_index, demand_level, market_occupancy_pct, note, raw_payload)
      select v_job.organization_id, v_job.hotel_id, v_job.id, s.stay_date, p_observed_at, v_job.source_system,
        s.demand_index, s.demand_level, s.market_occupancy_pct, s.note, coalesce(s.raw_payload, '{}'::jsonb)
      from src s
      on conflict (hotel_id, stay_date, observed_at, source_system) do nothing
      returning 1
    ) select count(*) into v_inserted from ins;

  elsif p_dataset = 'budget_targets' then
    with src as (
      select r.* from jsonb_to_recordset(p_rows) as r(
        granularity text, period_start date, rooms_sold_target integer, occupancy_target_pct numeric,
        adr_target numeric, room_revenue_target numeric)
    ), ins as (
      insert into public.hotel_budget_targets(
        organization_id, hotel_id, ingestion_job_id, granularity, period_start, rooms_sold_target,
        occupancy_target_pct, adr_target, room_revenue_target, source_system, created_by)
      select v_job.organization_id, v_job.hotel_id, v_job.id, s.granularity, s.period_start, s.rooms_sold_target,
        s.occupancy_target_pct, s.adr_target, s.room_revenue_target, v_job.source_system, v_user
      from src s
      returning 1
    ) select count(*) into v_inserted from ins;

  else
    raise exception 'UNKNOWN_DATASET';
  end if;

  return jsonb_build_object(
    'received', v_total,
    'inserted', v_inserted,
    'insertedSecondary', v_inserted_extra,
    'alreadyPresent', v_total - greatest(v_inserted, v_inserted_extra));
end;
$$;


revoke all on function public.ingest_normalized_rows(uuid, text, timestamptz, jsonb) from public, anon;
grant execute on function public.ingest_normalized_rows(uuid, text, timestamptz, jsonb) to authenticated;

-- ---------------------------------------------------------------------------
-- 3. Intégrité des décisions tarifaires
-- ---------------------------------------------------------------------------
create or replace function public.record_rm_decision(
  p_hotel_id uuid,
  p_rate_intelligence_id uuid,
  p_action text,
  p_applied_rate numeric default null,
  p_applied_min_stay integer default null,
  p_reason_code text default null,
  p_reason_text text default null
)
returns public.daily_rate_intelligence
language plpgsql
security invoker
set search_path = pg_catalog, public
as $$
declare
  v_rate public.daily_rate_intelligence;
  v_final_rate numeric(12,2);
  v_final_min_stay integer;
  v_status text;
begin
  -- Seule porte autorisée à écrire une décision (voir le déclencheur flowtym_guard_rate_decision).
  perform set_config('flowtym.decision_rpc', 'record_rm_decision', true);
  if p_action not in ('accept','modify','reject') then
    raise exception 'Unsupported decision action' using errcode='22023';
  end if;

  select * into v_rate
  from public.daily_rate_intelligence
  where id=p_rate_intelligence_id and hotel_id=p_hotel_id
  for update;

  if not found then
    raise exception 'Recommendation not found for this hotel' using errcode='P0002';
  end if;

  if v_rate.recommendation_status <> 'pending' then
    raise exception 'Recommendation is no longer pending' using errcode='55000';
  end if;

  if p_action='accept' then
    v_final_rate := v_rate.suggested_bar;
    v_final_min_stay := coalesce(p_applied_min_stay, v_rate.approved_min_stay);
    v_status := 'accepted';
  elsif p_action='modify' then
    if p_applied_rate is null or p_applied_rate <= 0 then
      raise exception 'A positive applied rate is required for a modified decision' using errcode='22023';
    end if;
    v_final_rate := p_applied_rate;
    v_final_min_stay := p_applied_min_stay;
    v_status := 'modified';
  else
    v_final_rate := null;
    v_final_min_stay := null;
    v_status := 'rejected';
  end if;

  if v_final_min_stay is not null and v_final_min_stay < 1 then
    raise exception 'Minimum stay must be at least one night' using errcode='22023';
  end if;

  update public.daily_rate_intelligence
  set recommendation_status=v_status,
      approved_rate=v_final_rate,
      approved_min_stay=v_final_min_stay,
      decision_by=(select auth.uid()),
      decision_at=now(),
      updated_at=now()
  where id=v_rate.id
  returning * into v_rate;

  insert into public.rm_decision_audit_logs(
    organization_id,hotel_id,rate_intelligence_id,stay_date,action_type,
    previous_rate,suggested_rate,final_rate,reason_code,reason_text,
    actor_user_id,source_snapshot
  ) values (
    v_rate.organization_id,v_rate.hotel_id,v_rate.id,v_rate.stay_date,p_action,
    v_rate.current_bar,v_rate.suggested_bar,v_final_rate,p_reason_code,p_reason_text,
    (select auth.uid()),v_rate.input_snapshot
  );

  perform set_config('flowtym.decision_rpc', '', true);
  return v_rate;
end;
$$;

revoke all on function public.record_rm_decision(uuid,uuid,text,numeric,integer,text,text) from public, anon;
grant execute on function public.record_rm_decision(uuid,uuid,text,numeric,integer,text,text) to authenticated;

-- Une décision (statut accepté/modifié/refusé/appliqué, tarif ou séjour minimum validés, auteur,
-- date) ne s'écrit que par record_rm_decision, qui journalise. Une mise à jour directe par l'API
-- de données (POST/PATCH) est refusée. Une recommandation décidée ne peut pas être supprimée.
create or replace function flowtym_private.guard_rate_decision()
returns trigger
language plpgsql security invoker
set search_path = pg_catalog, public
as $$
declare
  v_via_rpc boolean := coalesce(current_setting('flowtym.decision_rpc', true), '') = 'record_rm_decision';
  v_decided constant text[] := array['accepted','modified','rejected','applied'];
begin
  if tg_op = 'DELETE' then
    if old.recommendation_status = any (v_decided) then
      raise exception 'DECIDED_RECOMMENDATION_IS_IMMUTABLE' using errcode = '42501';
    end if;
    return old;
  end if;
  if v_via_rpc then return new; end if;
  if tg_op = 'INSERT' then
    if new.recommendation_status = any (v_decided) or new.approved_rate is not null
       or new.approved_min_stay is not null or new.decision_by is not null or new.decision_at is not null then
      raise exception 'DECISION_REQUIRES_RECORD_RM_DECISION' using errcode = '42501';
    end if;
    return new;
  end if;
  if old.recommendation_status = any (v_decided) then
    raise exception 'DECIDED_RECOMMENDATION_IS_IMMUTABLE' using errcode = '42501';
  end if;
  if new.recommendation_status = any (v_decided)
     or new.approved_rate is distinct from old.approved_rate
     or new.approved_min_stay is distinct from old.approved_min_stay
     or new.decision_by is distinct from old.decision_by
     or new.decision_at is distinct from old.decision_at then
    raise exception 'DECISION_REQUIRES_RECORD_RM_DECISION' using errcode = '42501';
  end if;
  return new;
end;
$$;

drop trigger if exists flowtym_guard_rate_decision on public.daily_rate_intelligence;
create trigger flowtym_guard_rate_decision
  before insert or update or delete on public.daily_rate_intelligence
  for each row execute function flowtym_private.guard_rate_decision();

-- ---------------------------------------------------------------------------
-- 4. Limitation de débit des jobs d'ingestion
--    Fenêtre glissante de 10 minutes par utilisateur : 120 jobs pour un compte d'intégration,
--    300 pour un humain (une saisie manuelle = un job). Compté côté base : valable quel que soit
--    le nombre d'instances de l'Edge Function. SECURITY DEFINER pour compter tous les jobs de
--    l'utilisateur, quels que soient les hôtels visibles.
-- ---------------------------------------------------------------------------
create index if not exists data_ingestion_jobs_created_by_created_at_idx
  on public.data_ingestion_jobs (created_by, created_at desc) where created_by is not null;

create or replace function flowtym_private.throttle_ingestion_jobs()
returns trigger
language plpgsql security definer
set search_path = pg_catalog, public
as $$
declare
  v_user uuid := auth.uid();
  v_limit integer;
  v_count integer;
begin
  if v_user is null then return new; end if; -- clé service / migrations : hors périmètre
  select case when u.role = 'integration' then 120 else 300 end into v_limit
  from public.users u where u.id = v_user;
  if v_limit is null then v_limit := 120; end if;
  select count(*) into v_count from public.data_ingestion_jobs j
  where j.created_by = v_user and j.created_at > now() - interval '10 minutes';
  if v_count >= v_limit then
    raise exception 'RATE_LIMITED' using errcode = 'P0001',
      detail = format('%s jobs d''ingestion en 10 minutes (limite %s)', v_count, v_limit);
  end if;
  return new;
end;
$$;
revoke all on function flowtym_private.throttle_ingestion_jobs() from public, anon, authenticated;

drop trigger if exists flowtym_throttle_ingestion_jobs on public.data_ingestion_jobs;
create trigger flowtym_throttle_ingestion_jobs
  before insert on public.data_ingestion_jobs
  for each row execute function flowtym_private.throttle_ingestion_jobs();

-- ---------------------------------------------------------------------------
-- 5. Identifiants fournisseurs : jamais en clair dans integration_connections
--    credential_secret_ref = référence vers le coffre (Supabase Vault ou secrets de l'Edge
--    Function), jamais la valeur. NOT VALID : contrôle des nouvelles écritures sans échouer sur
--    l'existant (table vide à ce jour d'après les écrans, non vérifié sur la base live).
-- ---------------------------------------------------------------------------
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'integration_connections_secret_ref_format') then
    alter table public.integration_connections add constraint integration_connections_secret_ref_format
      check (credential_secret_ref is null or credential_secret_ref ~ '^(vault|env):[A-Za-z0-9_.:/-]{1,128}$') not valid;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'integration_connections_settings_no_secret') then
    alter table public.integration_connections add constraint integration_connections_settings_no_secret
      check (settings::text !~* '"[a-z_]*(password|passwd|secret|api_?key|apikey|access_?token|refresh_?token|private_?key|bearer)[a-z_]*"\s*:') not valid;
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- 6. Journal des décisions événementielles : isolation par hôtel
-- ---------------------------------------------------------------------------
drop policy if exists event_impact_audit_read_org on public.event_impact_decision_audit_logs;
drop policy if exists event_impact_audit_read_hotel on public.event_impact_decision_audit_logs;
create policy event_impact_audit_read_hotel on public.event_impact_decision_audit_logs for select to authenticated
  using (flowtym_private.can_access_hotel(hotel_id, organization_id));

-- ---------------------------------------------------------------------------
-- 7. anon : aucun droit sur les tables par hôtel ni sur les journaux
-- ---------------------------------------------------------------------------
do $$
declare t text;
begin
  for t in
    select c.relname from pg_class c
    where c.relnamespace = 'public'::regnamespace and c.relkind in ('r','v','p')
      and exists (select 1 from pg_attribute a where a.attrelid = c.oid and a.attname = 'hotel_id' and not a.attisdropped)
  loop
    execute format('revoke all on public.%I from anon', t);
  end loop;
end $$;
revoke all on public.users, public.hotel_memberships, public.hotels, public.organizations from anon;
-- Aucune écriture anonyme nulle part dans public (lecture éventuelle des catalogues partagés conservée,
-- la RLS décidant ; le socle n'en donne aucune à anon).
do $$
declare t text;
begin
  for t in select c.relname from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind in ('r','p') loop
    execute format('revoke insert, update, delete, truncate on public.%I from anon', t);
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- 8. Comptes créés par Supabase Auth : moindre privilège
--    La lignée d'authentification (feat/supabase-auth-protected-app, 03_auth_profiles.sql)
--    crée chaque profil en « revenue_manager », rôle qui gère TOUS les hôtels de l'organisation
--    dès qu'un administrateur lui en attribue une. Désormais : « analyst » (lecture des seuls
--    hôtels rattachés). Redéfini seulement si la fonction existe déjà (aucun déclencheur ajouté).
-- ---------------------------------------------------------------------------
do $do$
begin
  if to_regprocedure('public.handle_new_auth_user()') is not null then
    execute $fn$
      create or replace function public.handle_new_auth_user() returns trigger
      language plpgsql security definer set search_path = '' as $body$
      begin
        insert into public.users (id, email, full_name, role)
        values (new.id, coalesce(new.email, ''), nullif(new.raw_user_meta_data ->> 'full_name', ''), 'analyst')
        on conflict (id) do update set email = excluded.email,
          full_name = coalesce(public.users.full_name, excluded.full_name), updated_at = now();
        return new;
      end; $body$
    $fn$;
    execute 'revoke all on function public.handle_new_auth_user() from public, anon, authenticated';
  end if;
end $do$;
alter table public.users alter column role set default 'analyst';

commit;
