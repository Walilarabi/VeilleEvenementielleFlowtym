-- FLOWTYM RMS : alimentation manuelle et hybride (import de fichiers + saisie manuelle).
--
-- Migration ADDITIVE et idempotente :
--   * aucune table existante n'est vidée, aucune colonne existante n'est supprimée ni retypée ;
--   * deux colonnes nullables ajoutées à hotel_reservation_snapshots (ingestion_job_id, raw_payload) ;
--   * aucune donnée n'est insérée ;
--   * rien n'est envoyé vers un PMS ou un channel manager.
--
-- Principes :
--   * Toutes les observations sont en AJOUT SEUL (append-only) : une correction crée une nouvelle
--     observation horodatée, l'historique reste disponible pour les comparaisons J-1 / J-3 / J-7.
--   * L'état courant est obtenu par des vues security_invoker (RLS appliquée à l'appelant).
--   * Chaque ligne garde son origine (source_system), sa date d'observation (observed_at /
--     snapshot_at) et le job d'ingestion qui l'a créée, ce qui rend chaque import annulable.
--   * Une valeur inconnue reste NULL : aucune colonne de mesure n'a de valeur par défaut à 0.
--
-- Accès : lecture pour tout utilisateur rattaché à l'hôtel (can_access_hotel),
-- écriture réservée aux admin / revenue manager (can_manage_hotel).
begin;

-- ---------------------------------------------------------------------------
-- 1. Modèles d'import réutilisables (mapping de colonnes par hôtel et par source)
-- ---------------------------------------------------------------------------
create table if not exists public.ingestion_import_templates (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  hotel_id uuid not null,
  name text not null,
  dataset text not null,
  source_system text not null,
  header_signature text[] not null default '{}',
  column_mapping jsonb not null default '{}'::jsonb,
  parse_options jsonb not null default '{}'::jsonb,
  version integer not null default 1,
  created_by uuid references public.users(id) on delete set null,
  updated_by uuid references public.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint ingestion_import_templates_name_unique unique (hotel_id, name),
  constraint ingestion_import_templates_hotel_org_fk
    foreign key (hotel_id, organization_id) references public.hotels(id, organization_id) on delete cascade,
  constraint ingestion_import_templates_dataset_check
    check (dataset in ('reservations','daily_performance','competitor_rates','market_demand','budget_targets')),
  constraint ingestion_import_templates_name_check check (char_length(name) between 1 and 120),
  constraint ingestion_import_templates_source_check check (source_system ~ '^[a-z0-9_]{2,40}$'),
  constraint ingestion_import_templates_mapping_check check (jsonb_typeof(column_mapping) = 'object')
);
create index if not exists ingestion_import_templates_hotel_idx on public.ingestion_import_templates (hotel_id, dataset);
create index if not exists ingestion_import_templates_org_idx on public.ingestion_import_templates (organization_id);
create index if not exists ingestion_import_templates_created_by_idx on public.ingestion_import_templates (created_by);
create index if not exists ingestion_import_templates_updated_by_idx on public.ingestion_import_templates (updated_by);

-- ---------------------------------------------------------------------------
-- 2. Réservations : journal d'observations (une ligne par réservation et par export)
--    Pas de nom, e-mail ni téléphone client : seuls des identifiants techniques.
-- ---------------------------------------------------------------------------
create table if not exists public.hotel_reservation_events (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  hotel_id uuid not null,
  ingestion_job_id uuid,
  source_system text not null,
  reservation_key text not null,
  external_reservation_id text not null,
  channel_reference text,
  status text not null,
  booked_at timestamptz,
  source_updated_at timestamptz,
  cancelled_at timestamptz,
  arrival_date date not null,
  departure_date date not null,
  nights integer generated always as (departure_date - arrival_date) stored,
  rooms_count integer not null default 1,
  guests_count integer,
  room_type_id uuid,
  room_type_label text,
  rate_plan_id uuid,
  rate_plan_label text,
  channel text,
  segment text,
  room_revenue numeric(14,2),
  revenue_basis text not null default 'unknown',
  currency char(3) not null default 'EUR',
  observed_at timestamptz not null,
  raw_payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  constraint hotel_reservation_events_observation_unique
    unique (hotel_id, source_system, reservation_key, observed_at),
  constraint hotel_reservation_events_hotel_org_fk
    foreign key (hotel_id, organization_id) references public.hotels(id, organization_id) on delete cascade,
  constraint hotel_reservation_events_job_fk
    foreign key (ingestion_job_id, hotel_id, organization_id)
    references public.data_ingestion_jobs(id, hotel_id, organization_id) on delete set null (ingestion_job_id),
  constraint hotel_reservation_events_room_type_fk
    foreign key (room_type_id, hotel_id, organization_id)
    references public.hotel_room_types(id, hotel_id, organization_id) on delete set null (room_type_id),
  constraint hotel_reservation_events_rate_plan_fk
    foreign key (rate_plan_id, hotel_id, organization_id)
    references public.hotel_rate_plans(id, hotel_id, organization_id) on delete set null (rate_plan_id),
  constraint hotel_reservation_events_status_check
    check (status in ('confirmed','tentative','cancelled','no_show','checked_out')),
  constraint hotel_reservation_events_dates_check check (departure_date > arrival_date),
  constraint hotel_reservation_events_stay_length_check check (departure_date - arrival_date <= 365),
  constraint hotel_reservation_events_rooms_check check (rooms_count between 1 and 500),
  constraint hotel_reservation_events_guests_check check (guests_count is null or guests_count between 1 and 2000),
  constraint hotel_reservation_events_revenue_check check (room_revenue is null or room_revenue >= 0),
  constraint hotel_reservation_events_basis_check check (revenue_basis in ('net_of_tax','gross','unknown')),
  constraint hotel_reservation_events_cancel_check
    check (cancelled_at is null or status = 'cancelled'),
  constraint hotel_reservation_events_key_check
    check (char_length(reservation_key) between 1 and 200 and char_length(external_reservation_id) between 1 and 120)
);
create index if not exists hotel_reservation_events_current_idx
  on public.hotel_reservation_events (hotel_id, source_system, reservation_key, observed_at desc);
create index if not exists hotel_reservation_events_stay_idx
  on public.hotel_reservation_events (hotel_id, arrival_date, departure_date);
create index if not exists hotel_reservation_events_channel_ref_idx
  on public.hotel_reservation_events (hotel_id, channel_reference) where channel_reference is not null;
create index if not exists hotel_reservation_events_job_idx
  on public.hotel_reservation_events (ingestion_job_id) where ingestion_job_id is not null;
create index if not exists hotel_reservation_events_org_idx on public.hotel_reservation_events (organization_id);
create index if not exists hotel_reservation_events_room_type_idx on public.hotel_reservation_events (room_type_id) where room_type_id is not null;
create index if not exists hotel_reservation_events_rate_plan_idx on public.hotel_reservation_events (rate_plan_id) where rate_plan_id is not null;

-- État courant d'une réservation = sa dernière observation (par date d'export), ce qui gère
-- les fichiers importés dans le désordre et les annulations reçues après une modification.
create or replace view public.hotel_reservations_current
with (security_invoker = true) as
select distinct on (e.hotel_id, e.source_system, e.reservation_key)
  e.*
from public.hotel_reservation_events e
order by e.hotel_id, e.source_system, e.reservation_key, e.observed_at desc,
  e.source_updated_at desc nulls last, e.created_at desc;

-- ---------------------------------------------------------------------------
-- 3. Tarifs concurrents, toutes sources (saisie, CSV, n8n, futur connecteur)
--    lighthouse_rate_observations reste dédiée à l'import Lighthouse existant.
-- ---------------------------------------------------------------------------
create table if not exists public.hotel_competitor_rate_observations (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  hotel_id uuid not null,
  ingestion_job_id uuid,
  competitor_id uuid,
  competitor_name text not null,
  stay_date date not null,
  observed_at timestamptz not null,
  source_system text not null,
  rate_amount numeric(12,2),
  availability_status text not null,
  room_type_label text,
  rate_plan_label text,
  los_nights integer,
  guests_count integer,
  breakfast_included boolean,
  refundable boolean,
  channel text,
  currency char(3) not null default 'EUR',
  raw_payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  constraint hotel_competitor_rate_obs_hotel_org_fk
    foreign key (hotel_id, organization_id) references public.hotels(id, organization_id) on delete cascade,
  constraint hotel_competitor_rate_obs_job_fk
    foreign key (ingestion_job_id, hotel_id, organization_id)
    references public.data_ingestion_jobs(id, hotel_id, organization_id) on delete set null (ingestion_job_id),
  constraint hotel_competitor_rate_obs_competitor_fk
    foreign key (competitor_id, hotel_id, organization_id)
    references public.competitor_hotels(id, hotel_id, organization_id) on delete set null (competitor_id),
  constraint hotel_competitor_rate_obs_status_check
    check (availability_status in ('available','sold_out','closed','unknown','not_comparable')),
  constraint hotel_competitor_rate_obs_amount_check
    check ((rate_amount is null or (rate_amount > 0 and rate_amount < 100000))
      and (availability_status = 'available' or rate_amount is null)),
  constraint hotel_competitor_rate_obs_available_amount_check
    check (availability_status <> 'available' or rate_amount is not null),
  constraint hotel_competitor_rate_obs_los_check check (los_nights is null or los_nights between 1 and 60),
  constraint hotel_competitor_rate_obs_guests_check check (guests_count is null or guests_count between 1 and 20)
);
create unique index if not exists hotel_competitor_rate_obs_idempotency_uidx
  on public.hotel_competitor_rate_observations
    (hotel_id, competitor_name, stay_date, observed_at, source_system,
     coalesce(room_type_label, ''), coalesce(rate_plan_label, ''), coalesce(los_nights, 0), coalesce(guests_count, 0), coalesce(channel, ''));
create index if not exists hotel_competitor_rate_obs_latest_idx
  on public.hotel_competitor_rate_observations (hotel_id, stay_date, competitor_name, observed_at desc);
create index if not exists hotel_competitor_rate_obs_job_idx
  on public.hotel_competitor_rate_observations (ingestion_job_id) where ingestion_job_id is not null;
create index if not exists hotel_competitor_rate_obs_org_idx on public.hotel_competitor_rate_observations (organization_id);
create index if not exists hotel_competitor_rate_obs_competitor_idx
  on public.hotel_competitor_rate_observations (competitor_id) where competitor_id is not null;

-- ---------------------------------------------------------------------------
-- 4. Demande du marché (indice saisi ou importé ; Lighthouse garde sa table dédiée)
-- ---------------------------------------------------------------------------
create table if not exists public.hotel_market_demand_observations (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  hotel_id uuid not null,
  ingestion_job_id uuid,
  stay_date date not null,
  observed_at timestamptz not null,
  source_system text not null,
  demand_index numeric(5,2),
  demand_level text,
  market_occupancy_pct numeric(5,2),
  note text,
  raw_payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  constraint hotel_market_demand_obs_unique unique (hotel_id, stay_date, observed_at, source_system),
  constraint hotel_market_demand_obs_hotel_org_fk
    foreign key (hotel_id, organization_id) references public.hotels(id, organization_id) on delete cascade,
  constraint hotel_market_demand_obs_job_fk
    foreign key (ingestion_job_id, hotel_id, organization_id)
    references public.data_ingestion_jobs(id, hotel_id, organization_id) on delete set null (ingestion_job_id),
  constraint hotel_market_demand_obs_index_check check (demand_index is null or demand_index between 0 and 100),
  constraint hotel_market_demand_obs_occ_check check (market_occupancy_pct is null or market_occupancy_pct between 0 and 100),
  constraint hotel_market_demand_obs_level_check
    check (demand_level is null or demand_level in ('tres_faible','faible','normale','elevee','tres_elevee')),
  constraint hotel_market_demand_obs_value_check
    check (demand_index is not null or demand_level is not null or market_occupancy_pct is not null),
  constraint hotel_market_demand_obs_note_check check (note is null or char_length(note) <= 500)
);
create index if not exists hotel_market_demand_obs_latest_idx
  on public.hotel_market_demand_observations (hotel_id, stay_date, observed_at desc);
create index if not exists hotel_market_demand_obs_job_idx
  on public.hotel_market_demand_observations (ingestion_job_id) where ingestion_job_id is not null;
create index if not exists hotel_market_demand_obs_org_idx on public.hotel_market_demand_observations (organization_id);

-- ---------------------------------------------------------------------------
-- 5. Objectifs budgétaires (versions successives ; la plus récente fait foi)
-- ---------------------------------------------------------------------------
create table if not exists public.hotel_budget_targets (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  hotel_id uuid not null,
  ingestion_job_id uuid,
  granularity text not null,
  period_start date not null,
  rooms_sold_target integer,
  occupancy_target_pct numeric(5,2),
  adr_target numeric(12,2),
  room_revenue_target numeric(14,2),
  currency char(3) not null default 'EUR',
  source_system text not null,
  created_by uuid references public.users(id) on delete set null,
  created_at timestamptz not null default now(),
  constraint hotel_budget_targets_hotel_org_fk
    foreign key (hotel_id, organization_id) references public.hotels(id, organization_id) on delete cascade,
  constraint hotel_budget_targets_job_fk
    foreign key (ingestion_job_id, hotel_id, organization_id)
    references public.data_ingestion_jobs(id, hotel_id, organization_id) on delete set null (ingestion_job_id),
  constraint hotel_budget_targets_granularity_check check (granularity in ('day','month')),
  constraint hotel_budget_targets_month_start_check
    check (granularity = 'day' or extract(day from period_start) = 1),
  constraint hotel_budget_targets_values_check
    check (
      (rooms_sold_target is null or rooms_sold_target >= 0)
      and (occupancy_target_pct is null or occupancy_target_pct between 0 and 100)
      and (adr_target is null or adr_target > 0)
      and (room_revenue_target is null or room_revenue_target >= 0)
      and (rooms_sold_target is not null or occupancy_target_pct is not null
           or adr_target is not null or room_revenue_target is not null)
    )
);
create index if not exists hotel_budget_targets_latest_idx
  on public.hotel_budget_targets (hotel_id, granularity, period_start, created_at desc);
create index if not exists hotel_budget_targets_job_idx
  on public.hotel_budget_targets (ingestion_job_id) where ingestion_job_id is not null;
create index if not exists hotel_budget_targets_org_idx on public.hotel_budget_targets (organization_id);
create index if not exists hotel_budget_targets_created_by_idx on public.hotel_budget_targets (created_by);

create or replace view public.hotel_budget_targets_current
with (security_invoker = true) as
select distinct on (b.hotel_id, b.granularity, b.period_start)
  b.*
from public.hotel_budget_targets b
order by b.hotel_id, b.granularity, b.period_start, b.created_at desc, b.id desc;

-- ---------------------------------------------------------------------------
-- 6. Snapshots journaliers au niveau hôtel (sans typologie) : traçabilité et dédoublonnage
-- ---------------------------------------------------------------------------
alter table public.hotel_reservation_snapshots add column if not exists ingestion_job_id uuid;
alter table public.hotel_reservation_snapshots add column if not exists raw_payload jsonb not null default '{}'::jsonb;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'hotel_reservation_snapshots_ingestion_job_same_hotel_fk'
      and conrelid = 'public.hotel_reservation_snapshots'::regclass
  ) then
    alter table public.hotel_reservation_snapshots
      add constraint hotel_reservation_snapshots_ingestion_job_same_hotel_fk
      foreign key (ingestion_job_id, hotel_id, organization_id)
      references public.data_ingestion_jobs(id, hotel_id, organization_id)
      on delete set null (ingestion_job_id);
  end if;
end $$;

create index if not exists hotel_reservation_snapshots_job_idx
  on public.hotel_reservation_snapshots (ingestion_job_id) where ingestion_job_id is not null;
create index if not exists hotel_inventory_snapshots_job_idx
  on public.hotel_inventory_snapshots (ingestion_job_id) where ingestion_job_id is not null;

-- L'index d'idempotence existant inclut room_type_id, NULL pour les lignes « hôtel entier » :
-- sans ces index partiels, un même fichier réimporté créerait des doublons.
create unique index if not exists hotel_inventory_snapshots_hotel_level_uidx
  on public.hotel_inventory_snapshots (hotel_id, stay_date, snapshot_at, source_system)
  where room_type_id is null;
create unique index if not exists hotel_reservation_snapshots_hotel_level_uidx
  on public.hotel_reservation_snapshots (hotel_id, stay_date, snapshot_at, source_system)
  where room_type_id is null and segment is null and channel is null;

-- ---------------------------------------------------------------------------
-- 7. RLS
-- ---------------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array[
    'ingestion_import_templates','hotel_reservation_events','hotel_competitor_rate_observations',
    'hotel_market_demand_observations','hotel_budget_targets'
  ] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists %I on public.%I', t || '_select', t);
    execute format('drop policy if exists %I on public.%I', t || '_insert', t);
    execute format('drop policy if exists %I on public.%I', t || '_update', t);
    execute format('drop policy if exists %I on public.%I', t || '_delete', t);
    execute format('create policy %I on public.%I for select to authenticated using (flowtym_private.can_access_hotel(hotel_id, organization_id))', t || '_select', t);
    execute format('create policy %I on public.%I for insert to authenticated with check (flowtym_private.can_manage_hotel(hotel_id, organization_id))', t || '_insert', t);
    execute format('create policy %I on public.%I for delete to authenticated using (flowtym_private.can_manage_hotel(hotel_id, organization_id))', t || '_delete', t);
    execute format('grant select, insert, delete on public.%I to authenticated', t);
    execute format('grant all on public.%I to service_role', t);
  end loop;
end $$;

-- Seuls les modèles d'import sont modifiables ; les observations sont en ajout seul.
drop policy if exists ingestion_import_templates_update on public.ingestion_import_templates;
create policy ingestion_import_templates_update on public.ingestion_import_templates
  for update to authenticated
  using (flowtym_private.can_manage_hotel(hotel_id, organization_id))
  with check (flowtym_private.can_manage_hotel(hotel_id, organization_id));
grant update on public.ingestion_import_templates to authenticated;

grant select on public.hotel_reservations_current, public.hotel_budget_targets_current to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 8. Annulation d'un import (ou d'une session de saisie manuelle)
--    Supprime uniquement les observations créées par ce job, conserve le job (statut
--    « cancelled ») et journalise l'action. Les typologies / plans créés par un import
--    Topsys ne sont pas supprimés (d'autres données peuvent y faire référence).
-- ---------------------------------------------------------------------------
create or replace function public.revert_ingestion_job(p_job_id uuid, p_reason text default null)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_job public.data_ingestion_jobs;
  v_counts jsonb := '{}'::jsonb;
  n integer;
begin
  if v_user is null then raise exception 'AUTH_REQUIRED'; end if;
  if p_reason is not null and char_length(p_reason) > 500 then raise exception 'REASON_TOO_LONG'; end if;

  select * into v_job from public.data_ingestion_jobs where id = p_job_id for update;
  if not found then raise exception 'JOB_NOT_FOUND'; end if;
  if not flowtym_private.can_manage_hotel(v_job.hotel_id, v_job.organization_id) then
    raise exception 'FORBIDDEN';
  end if;
  if v_job.status = 'cancelled' then raise exception 'JOB_ALREADY_REVERTED'; end if;
  if v_job.status in ('queued','running') then raise exception 'JOB_STILL_RUNNING'; end if;

  delete from public.hotel_reservation_events where ingestion_job_id = v_job.id and hotel_id = v_job.hotel_id;
  get diagnostics n = row_count; v_counts := v_counts || jsonb_build_object('hotel_reservation_events', n);
  delete from public.hotel_competitor_rate_observations where ingestion_job_id = v_job.id and hotel_id = v_job.hotel_id;
  get diagnostics n = row_count; v_counts := v_counts || jsonb_build_object('hotel_competitor_rate_observations', n);
  delete from public.hotel_market_demand_observations where ingestion_job_id = v_job.id and hotel_id = v_job.hotel_id;
  get diagnostics n = row_count; v_counts := v_counts || jsonb_build_object('hotel_market_demand_observations', n);
  delete from public.hotel_budget_targets where ingestion_job_id = v_job.id and hotel_id = v_job.hotel_id;
  get diagnostics n = row_count; v_counts := v_counts || jsonb_build_object('hotel_budget_targets', n);
  delete from public.hotel_reservation_snapshots where ingestion_job_id = v_job.id and hotel_id = v_job.hotel_id;
  get diagnostics n = row_count; v_counts := v_counts || jsonb_build_object('hotel_reservation_snapshots', n);
  delete from public.hotel_inventory_snapshots where ingestion_job_id = v_job.id and hotel_id = v_job.hotel_id;
  get diagnostics n = row_count; v_counts := v_counts || jsonb_build_object('hotel_inventory_snapshots', n);
  delete from public.hotel_rate_plan_observations where ingestion_job_id = v_job.id and hotel_id = v_job.hotel_id;
  get diagnostics n = row_count; v_counts := v_counts || jsonb_build_object('hotel_rate_plan_observations', n);

  -- Import Lighthouse existant : observations rattachées à l'extraction créée par ce job.
  delete from public.lighthouse_market_observations where ingestion_job_id = v_job.id and hotel_id = v_job.hotel_id;
  get diagnostics n = row_count; v_counts := v_counts || jsonb_build_object('lighthouse_market_observations', n);
  delete from public.lighthouse_rate_observations o
  using public.lighthouse_extractions x
  where o.extraction_id = x.id and x.hotel_id = v_job.hotel_id and x.metadata->>'ingestionJobId' = v_job.id::text;
  get diagnostics n = row_count; v_counts := v_counts || jsonb_build_object('lighthouse_rate_observations', n);
  delete from public.lighthouse_extractions x
  where x.hotel_id = v_job.hotel_id and x.metadata->>'ingestionJobId' = v_job.id::text;
  get diagnostics n = row_count; v_counts := v_counts || jsonb_build_object('lighthouse_extractions', n);

  update public.data_ingestion_jobs
  set status = 'cancelled',
      -- La clé d'idempotence est libérée : le même fichier pourra être réimporté après correction.
      idempotency_key = case when idempotency_key is null then null else idempotency_key || ':reverted:' || v_job.id::text end,
      metadata = metadata || jsonb_build_object(
        'revertedAt', now(), 'revertedBy', v_user, 'revertReason', p_reason,
        'revertedCounts', v_counts, 'statusBeforeRevert', v_job.status)
  where id = v_job.id;

  insert into public.hotel_settings_audit_logs
    (organization_id, hotel_id, actor_user_id, action_type, entity_type, entity_id, before_state, after_state, reason_text)
  values
    (v_job.organization_id, v_job.hotel_id, v_user, 'ingestion_job_reverted', 'data_ingestion_job', v_job.id,
     jsonb_build_object('status', v_job.status, 'records_written', v_job.records_written),
     jsonb_build_object('status', 'cancelled', 'deleted', v_counts), p_reason);

  return jsonb_build_object('jobId', v_job.id, 'deleted', v_counts);
end;
$$;

revoke all on function public.revert_ingestion_job(uuid, text) from public;
grant execute on function public.revert_ingestion_job(uuid, text) to authenticated;

-- ---------------------------------------------------------------------------
-- 9. Écriture normalisée par lots (import de fichier, saisie manuelle, n8n)
--    SECURITY INVOKER : la RLS de l'appelant s'applique à chaque insertion.
--    ON CONFLICT DO NOTHING : une observation déjà connue (même clé, même date
--    d'observation) est comptée comme « déjà présente », jamais dupliquée ni écrasée.
-- ---------------------------------------------------------------------------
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
  if not flowtym_private.can_manage_hotel(v_job.hotel_id, v_job.organization_id) then raise exception 'FORBIDDEN'; end if;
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

revoke all on function public.ingest_normalized_rows(uuid, text, timestamptz, jsonb) from public;
grant execute on function public.ingest_normalized_rows(uuid, text, timestamptz, jsonb) to authenticated;

commit;
