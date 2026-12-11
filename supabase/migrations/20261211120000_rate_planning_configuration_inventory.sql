-- FLOWTYM RMS : planning tarifaire, configuration des plans dérivés et inventaire manuel.
--
-- Migration ADDITIVE et idempotente :
--   * aucune table existante n'est modifiée ni vidée ;
--   * aucune donnée n'est insérée ;
--   * aucune fonction n'envoie quoi que ce soit vers un PMS ou un channel manager.
--
-- Remplace, sur le socle sécurisé, les tables parallèles que l'interface Google AI Studio
-- de `main` utilisait sans les avoir dans le schéma (rate_calendar_cells, rate_plan_relations,
-- daily_inventory_states...) et qui retombaient sur localStorage.
--
-- Accès : lecture pour tout utilisateur rattaché à l'hôtel (can_access_hotel),
-- écriture réservée aux admin / revenue manager (can_manage_hotel), via des RPC
-- SECURITY INVOKER qui écrivent l'état et le journal d'audit dans la même transaction.

begin;

-- ---------------------------------------------------------------------------
-- 1. Règles de dérivation des plans tarifaires (une règle par plan au maximum)
-- ---------------------------------------------------------------------------
create table if not exists public.hotel_rate_plan_rules (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  hotel_id uuid not null,
  rate_plan_id uuid not null,
  plan_nature text not null default 'independent',
  reference_rate_plan_id uuid,
  calculation_mode text,
  variation_value numeric(12,4),
  rounding_rule text not null default 'none',
  floor_amount numeric(12,2),
  ceiling_amount numeric(12,2),
  relation_active boolean not null default true,
  breakfast_included boolean not null default false,
  cancellation_policy text,
  min_stay_default integer,
  version integer not null default 1,
  updated_by uuid references public.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint hotel_rate_plan_rules_plan_unique unique (rate_plan_id),
  constraint hotel_rate_plan_rules_hotel_org_fk
    foreign key (hotel_id, organization_id) references public.hotels(id, organization_id) on delete cascade,
  constraint hotel_rate_plan_rules_plan_fk
    foreign key (rate_plan_id, hotel_id, organization_id)
    references public.hotel_rate_plans(id, hotel_id, organization_id) on delete cascade,
  constraint hotel_rate_plan_rules_reference_fk
    foreign key (reference_rate_plan_id, hotel_id, organization_id)
    references public.hotel_rate_plans(id, hotel_id, organization_id) on delete restrict,
  constraint hotel_rate_plan_rules_nature_check
    check (plan_nature in ('reference','derived','independent')),
  constraint hotel_rate_plan_rules_mode_check
    check (calculation_mode is null or calculation_mode in ('percent_minus','percent_plus','fixed_minus','fixed_plus','multiplier')),
  constraint hotel_rate_plan_rules_rounding_check
    check (rounding_rule in ('none','nearest_euro','nearest_5','end_99')),
  constraint hotel_rate_plan_rules_derived_shape_check
    check (
      (plan_nature = 'derived'
        and reference_rate_plan_id is not null
        and reference_rate_plan_id <> rate_plan_id
        and calculation_mode is not null
        and variation_value is not null)
      or (plan_nature <> 'derived' and reference_rate_plan_id is null and calculation_mode is null)
    ),
  constraint hotel_rate_plan_rules_variation_check
    check (
      variation_value is null
      or (calculation_mode = 'multiplier' and variation_value > 0 and variation_value <= 10)
      or (calculation_mode in ('percent_minus','percent_plus') and variation_value >= 0 and variation_value < 100)
      or (calculation_mode in ('fixed_minus','fixed_plus') and variation_value >= 0)
    ),
  constraint hotel_rate_plan_rules_bounds_check
    check (
      (floor_amount is null or floor_amount >= 0)
      and (ceiling_amount is null or ceiling_amount > 0)
      and (floor_amount is null or ceiling_amount is null or floor_amount <= ceiling_amount)
    ),
  constraint hotel_rate_plan_rules_min_stay_check
    check (min_stay_default is null or min_stay_default between 1 and 60)
);

create index if not exists hotel_rate_plan_rules_hotel_idx on public.hotel_rate_plan_rules (hotel_id);
create index if not exists hotel_rate_plan_rules_reference_idx
  on public.hotel_rate_plan_rules (reference_rate_plan_id) where reference_rate_plan_id is not null;
create index if not exists hotel_rate_plan_rules_org_idx on public.hotel_rate_plan_rules (organization_id);
create index if not exists hotel_rate_plan_rules_updated_by_idx on public.hotel_rate_plan_rules (updated_by);

-- ---------------------------------------------------------------------------
-- 2. Planning tarifaire Flowtym : tarif et restrictions décidés par l'hôtel
--    (date x typologie x plan). Ce n'est PAS une preuve de distribution.
-- ---------------------------------------------------------------------------
create table if not exists public.hotel_rate_calendar_entries (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  hotel_id uuid not null,
  room_type_id uuid not null,
  rate_plan_id uuid not null,
  stay_date date not null,
  rate_amount numeric(12,2),
  currency char(3) not null default 'EUR',
  min_stay integer,
  max_stay integer,
  closed_to_arrival boolean not null default false,
  closed_to_departure boolean not null default false,
  stop_sell boolean not null default false,
  origin text not null,
  source_recommendation_id uuid references public.daily_rate_intelligence(id) on delete set null,
  version integer not null default 1,
  updated_by uuid references public.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint hotel_rate_calendar_entries_cell_unique unique (hotel_id, room_type_id, rate_plan_id, stay_date),
  constraint hotel_rate_calendar_entries_hotel_org_fk
    foreign key (hotel_id, organization_id) references public.hotels(id, organization_id) on delete cascade,
  constraint hotel_rate_calendar_entries_room_type_fk
    foreign key (room_type_id, hotel_id, organization_id)
    references public.hotel_room_types(id, hotel_id, organization_id) on delete cascade,
  constraint hotel_rate_calendar_entries_rate_plan_fk
    foreign key (rate_plan_id, hotel_id, organization_id)
    references public.hotel_rate_plans(id, hotel_id, organization_id) on delete cascade,
  constraint hotel_rate_calendar_entries_origin_check
    check (origin in ('manual','bulk','derived','recommendation')),
  constraint hotel_rate_calendar_entries_amount_check
    check (rate_amount is null or (rate_amount > 0 and rate_amount < 100000)),
  constraint hotel_rate_calendar_entries_stay_check
    check (
      (min_stay is null or min_stay between 1 and 60)
      and (max_stay is null or max_stay between 1 and 365)
      and (min_stay is null or max_stay is null or min_stay <= max_stay)
    )
);

create index if not exists hotel_rate_calendar_entries_range_idx
  on public.hotel_rate_calendar_entries (hotel_id, stay_date);
create index if not exists hotel_rate_calendar_entries_org_idx on public.hotel_rate_calendar_entries (organization_id);
create index if not exists hotel_rate_calendar_entries_room_type_idx on public.hotel_rate_calendar_entries (room_type_id);
create index if not exists hotel_rate_calendar_entries_rate_plan_idx on public.hotel_rate_calendar_entries (rate_plan_id);
create index if not exists hotel_rate_calendar_entries_reco_idx
  on public.hotel_rate_calendar_entries (source_recommendation_id) where source_recommendation_id is not null;
create index if not exists hotel_rate_calendar_entries_updated_by_idx on public.hotel_rate_calendar_entries (updated_by);

-- ---------------------------------------------------------------------------
-- 3. Inventaire manuel : ajustements saisis dans Flowtym (date x typologie).
--    Les snapshots importés (hotel_inventory_snapshots) restent intacts.
-- ---------------------------------------------------------------------------
create table if not exists public.hotel_inventory_overrides (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  hotel_id uuid not null,
  room_type_id uuid not null,
  stay_date date not null,
  sellable_rooms integer,
  out_of_order_rooms integer,
  stop_sell boolean not null default false,
  note text,
  version integer not null default 1,
  updated_by uuid references public.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint hotel_inventory_overrides_cell_unique unique (hotel_id, room_type_id, stay_date),
  constraint hotel_inventory_overrides_hotel_org_fk
    foreign key (hotel_id, organization_id) references public.hotels(id, organization_id) on delete cascade,
  constraint hotel_inventory_overrides_room_type_fk
    foreign key (room_type_id, hotel_id, organization_id)
    references public.hotel_room_types(id, hotel_id, organization_id) on delete cascade,
  constraint hotel_inventory_overrides_values_check
    check (
      (sellable_rooms is null or sellable_rooms >= 0)
      and (out_of_order_rooms is null or out_of_order_rooms >= 0)
      and (note is null or char_length(note) <= 500)
    )
);

create index if not exists hotel_inventory_overrides_range_idx
  on public.hotel_inventory_overrides (hotel_id, stay_date);
create index if not exists hotel_inventory_overrides_org_idx on public.hotel_inventory_overrides (organization_id);
create index if not exists hotel_inventory_overrides_room_type_idx on public.hotel_inventory_overrides (room_type_id);
create index if not exists hotel_inventory_overrides_updated_by_idx on public.hotel_inventory_overrides (updated_by);

-- ---------------------------------------------------------------------------
-- 4. Journal d'audit du planning (tarifs et inventaire), en ajout seul
-- ---------------------------------------------------------------------------
create table if not exists public.hotel_planning_audit_logs (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  hotel_id uuid not null,
  batch_id uuid not null,
  entity_type text not null,
  room_type_id uuid,
  rate_plan_id uuid,
  stay_date date not null,
  before_state jsonb,
  after_state jsonb not null,
  origin text not null,
  reason_text text,
  actor_user_id uuid not null references public.users(id) on delete restrict,
  created_at timestamptz not null default now(),
  constraint hotel_planning_audit_logs_hotel_org_fk
    foreign key (hotel_id, organization_id) references public.hotels(id, organization_id) on delete cascade,
  constraint hotel_planning_audit_logs_entity_check check (entity_type in ('rate','inventory')),
  constraint hotel_planning_audit_logs_reason_check check (reason_text is null or char_length(reason_text) <= 500)
);

create index if not exists hotel_planning_audit_logs_cell_idx
  on public.hotel_planning_audit_logs (hotel_id, stay_date, room_type_id, rate_plan_id, created_at desc);
create index if not exists hotel_planning_audit_logs_org_idx on public.hotel_planning_audit_logs (organization_id);
create index if not exists hotel_planning_audit_logs_actor_idx on public.hotel_planning_audit_logs (actor_user_id);

-- ---------------------------------------------------------------------------
-- 5. RLS
-- ---------------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array['hotel_rate_plan_rules','hotel_rate_calendar_entries','hotel_inventory_overrides'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists %I on public.%I', t || '_select', t);
    execute format('drop policy if exists %I on public.%I', t || '_insert', t);
    execute format('drop policy if exists %I on public.%I', t || '_update', t);
    execute format('drop policy if exists %I on public.%I', t || '_delete', t);
    execute format('create policy %I on public.%I for select to authenticated using (flowtym_private.can_access_hotel(hotel_id, organization_id))', t || '_select', t);
    execute format('create policy %I on public.%I for insert to authenticated with check (flowtym_private.can_manage_hotel(hotel_id, organization_id))', t || '_insert', t);
    execute format('create policy %I on public.%I for update to authenticated using (flowtym_private.can_manage_hotel(hotel_id, organization_id)) with check (flowtym_private.can_manage_hotel(hotel_id, organization_id))', t || '_update', t);
    execute format('create policy %I on public.%I for delete to authenticated using (flowtym_private.can_manage_hotel(hotel_id, organization_id))', t || '_delete', t);
    execute format('revoke all on public.%I from anon', t);
    execute format('grant select, insert, update, delete on public.%I to authenticated, service_role', t);
  end loop;
end $$;

alter table public.hotel_planning_audit_logs enable row level security;
drop policy if exists hotel_planning_audit_logs_select on public.hotel_planning_audit_logs;
create policy hotel_planning_audit_logs_select on public.hotel_planning_audit_logs
  for select to authenticated using (flowtym_private.can_access_hotel(hotel_id, organization_id));
drop policy if exists hotel_planning_audit_logs_insert on public.hotel_planning_audit_logs;
create policy hotel_planning_audit_logs_insert on public.hotel_planning_audit_logs
  for insert to authenticated
  with check (actor_user_id = (select auth.uid()) and flowtym_private.can_manage_hotel(hotel_id, organization_id));
-- Journal en ajout seul : ni UPDATE ni DELETE pour les utilisateurs.
revoke all on public.hotel_planning_audit_logs from anon;
revoke update, delete on public.hotel_planning_audit_logs from authenticated;
grant select, insert on public.hotel_planning_audit_logs to authenticated;
grant select, insert on public.hotel_planning_audit_logs to service_role;

-- ---------------------------------------------------------------------------
-- 6. Contexte d'écriture commun : hôtel visible + droit de gestion
-- ---------------------------------------------------------------------------
create or replace function flowtym_private.require_hotel_manager(p_hotel_id uuid)
returns uuid
language plpgsql stable security invoker
set search_path = pg_catalog, public, flowtym_private
as $$
declare v_org uuid;
begin
  if (select auth.uid()) is null then
    raise exception 'AUTH_REQUIRED' using errcode = '28000';
  end if;
  select h.organization_id into v_org from public.hotels h where h.id = p_hotel_id;
  if v_org is null then
    raise exception 'HOTEL_NOT_FOUND' using errcode = 'P0002';
  end if;
  if not flowtym_private.can_manage_hotel(p_hotel_id, v_org) then
    raise exception 'HOTEL_SCOPE_FORBIDDEN' using errcode = '42501';
  end if;
  return v_org;
end $$;
grant execute on function flowtym_private.require_hotel_manager(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- 7. RPC : enregistrer la règle d'un plan (contrôle de cycle + audit)
-- ---------------------------------------------------------------------------
create or replace function public.save_rate_plan_rule(
  p_hotel_id uuid,
  p_rate_plan_id uuid,
  p_plan_nature text,
  p_reference_rate_plan_id uuid default null,
  p_calculation_mode text default null,
  p_variation_value numeric default null,
  p_rounding_rule text default 'none',
  p_floor_amount numeric default null,
  p_ceiling_amount numeric default null,
  p_relation_active boolean default true,
  p_breakfast_included boolean default false,
  p_cancellation_policy text default null,
  p_min_stay_default integer default null,
  p_expected_version integer default null,
  p_reason_text text default null
)
returns public.hotel_rate_plan_rules
language plpgsql
security invoker
set search_path = pg_catalog, public, flowtym_private
as $$
declare
  v_org uuid := flowtym_private.require_hotel_manager(p_hotel_id);
  v_uid uuid := (select auth.uid());
  v_before public.hotel_rate_plan_rules;
  v_after public.hotel_rate_plan_rules;
  v_cycle boolean;
begin
  if not exists (select 1 from public.hotel_rate_plans where id = p_rate_plan_id and hotel_id = p_hotel_id) then
    raise exception 'RATE_PLAN_NOT_FOUND' using errcode = 'P0002';
  end if;
  if p_plan_nature = 'derived' then
    if not exists (
      select 1 from public.hotel_rate_plans
      where id = p_reference_rate_plan_id and hotel_id = p_hotel_id and is_active
    ) then
      raise exception 'REFERENCE_PLAN_INVALID' using errcode = '22023';
    end if;
    -- Remonte la chaîne de référence depuis le plan visé : si on retombe sur le plan édité, il y a un cycle.
    with recursive chain(plan_id, depth) as (
      select p_reference_rate_plan_id, 1
      union all
      select r.reference_rate_plan_id, c.depth + 1
      from chain c
      join public.hotel_rate_plan_rules r
        on r.rate_plan_id = c.plan_id and r.hotel_id = p_hotel_id and r.plan_nature = 'derived'
      where c.depth < 50 and r.reference_rate_plan_id is not null
    )
    select exists (select 1 from chain where plan_id = p_rate_plan_id) into v_cycle;
    if v_cycle then
      raise exception 'RATE_PLAN_CYCLE' using errcode = '22023';
    end if;
  end if;

  select * into v_before from public.hotel_rate_plan_rules where rate_plan_id = p_rate_plan_id for update;
  if found and p_expected_version is not null and v_before.version <> p_expected_version then
    raise exception 'VERSION_CONFLICT' using errcode = '40001';
  end if;

  insert into public.hotel_rate_plan_rules as r (
    organization_id, hotel_id, rate_plan_id, plan_nature, reference_rate_plan_id, calculation_mode,
    variation_value, rounding_rule, floor_amount, ceiling_amount, relation_active, breakfast_included,
    cancellation_policy, min_stay_default, updated_by
  ) values (
    v_org, p_hotel_id, p_rate_plan_id, p_plan_nature,
    case when p_plan_nature = 'derived' then p_reference_rate_plan_id end,
    case when p_plan_nature = 'derived' then p_calculation_mode end,
    case when p_plan_nature = 'derived' then p_variation_value end,
    coalesce(p_rounding_rule, 'none'), p_floor_amount, p_ceiling_amount, coalesce(p_relation_active, true),
    coalesce(p_breakfast_included, false), left(p_cancellation_policy, 120), p_min_stay_default, v_uid
  )
  on conflict (rate_plan_id) do update set
    plan_nature = excluded.plan_nature,
    reference_rate_plan_id = excluded.reference_rate_plan_id,
    calculation_mode = excluded.calculation_mode,
    variation_value = excluded.variation_value,
    rounding_rule = excluded.rounding_rule,
    floor_amount = excluded.floor_amount,
    ceiling_amount = excluded.ceiling_amount,
    relation_active = excluded.relation_active,
    breakfast_included = excluded.breakfast_included,
    cancellation_policy = excluded.cancellation_policy,
    min_stay_default = excluded.min_stay_default,
    updated_by = excluded.updated_by,
    version = r.version + 1,
    updated_at = now()
  returning * into v_after;

  insert into public.hotel_settings_audit_logs (
    organization_id, hotel_id, actor_user_id, action_type, entity_type, entity_id, before_state, after_state, reason_text
  ) values (
    v_org, p_hotel_id, v_uid, case when v_before.id is null then 'rate_plan_rule_created' else 'rate_plan_rule_updated' end,
    'hotel_rate_plan_rules', v_after.id,
    case when v_before.id is null then null else to_jsonb(v_before) end, to_jsonb(v_after), left(p_reason_text, 500)
  );
  return v_after;
end $$;

-- ---------------------------------------------------------------------------
-- 8. RPC : enregistrer un lot de cellules du planning tarifaire
--    p_entries : [{room_type_id, rate_plan_id, stay_date, rate_amount, min_stay, max_stay,
--                  closed_to_arrival, closed_to_departure, stop_sell, origin,
--                  source_recommendation_id, expected_version}]
--    expected_version : null = la cellule ne doit pas exister ; entier = version lue par l'écran.
-- ---------------------------------------------------------------------------
create or replace function public.save_rate_calendar_entries(
  p_hotel_id uuid,
  p_entries jsonb,
  p_reason_text text default null
)
returns setof public.hotel_rate_calendar_entries
language plpgsql
security invoker
set search_path = pg_catalog, public, flowtym_private
as $$
declare
  v_org uuid := flowtym_private.require_hotel_manager(p_hotel_id);
  v_uid uuid := (select auth.uid());
  v_batch uuid := gen_random_uuid();
  v_currency char(3);
  e jsonb;
  v_before public.hotel_rate_calendar_entries;
  v_after public.hotel_rate_calendar_entries;
  v_room uuid; v_plan uuid; v_date date; v_expected integer; v_origin text; v_rate numeric;
  v_floor numeric; v_ceiling numeric;
begin
  if jsonb_typeof(p_entries) <> 'array' or jsonb_array_length(p_entries) = 0 then
    raise exception 'ENTRIES_REQUIRED' using errcode = '22023';
  end if;
  if jsonb_array_length(p_entries) > 3000 then
    raise exception 'TOO_MANY_ENTRIES' using errcode = '22023';
  end if;
  select currency into v_currency from public.hotels where id = p_hotel_id;

  for e in select * from jsonb_array_elements(p_entries) loop
    v_room := (e->>'room_type_id')::uuid;
    v_plan := (e->>'rate_plan_id')::uuid;
    v_date := (e->>'stay_date')::date;
    v_origin := coalesce(e->>'origin', 'manual');
    v_rate := nullif(e->>'rate_amount', '')::numeric;
    v_expected := nullif(e->>'expected_version', '')::integer;

    if not exists (select 1 from public.hotel_room_types where id = v_room and hotel_id = p_hotel_id) then
      raise exception 'ROOM_TYPE_NOT_FOUND' using errcode = 'P0002';
    end if;
    if not exists (select 1 from public.hotel_rate_plans where id = v_plan and hotel_id = p_hotel_id) then
      raise exception 'RATE_PLAN_NOT_FOUND' using errcode = 'P0002';
    end if;

    -- Plafond / plancher éventuels du plan : refus explicite, jamais d'écrêtage silencieux.
    select floor_amount, ceiling_amount into v_floor, v_ceiling
    from public.hotel_rate_plan_rules where rate_plan_id = v_plan;
    if v_rate is not null and v_floor is not null and v_rate < v_floor then
      raise exception 'RATE_BELOW_PLAN_FLOOR' using errcode = '22023';
    end if;
    if v_rate is not null and v_ceiling is not null and v_rate > v_ceiling then
      raise exception 'RATE_ABOVE_PLAN_CEILING' using errcode = '22023';
    end if;

    select * into v_before from public.hotel_rate_calendar_entries
    where hotel_id = p_hotel_id and room_type_id = v_room and rate_plan_id = v_plan and stay_date = v_date
    for update;

    if found then
      if v_expected is null or v_before.version <> v_expected then
        raise exception 'VERSION_CONFLICT' using errcode = '40001',
          detail = format('%s / %s / %s', v_room, v_plan, v_date);
      end if;
      update public.hotel_rate_calendar_entries set
        rate_amount = v_rate,
        min_stay = nullif(e->>'min_stay', '')::integer,
        max_stay = nullif(e->>'max_stay', '')::integer,
        closed_to_arrival = coalesce((e->>'closed_to_arrival')::boolean, false),
        closed_to_departure = coalesce((e->>'closed_to_departure')::boolean, false),
        stop_sell = coalesce((e->>'stop_sell')::boolean, false),
        origin = v_origin,
        source_recommendation_id = nullif(e->>'source_recommendation_id', '')::uuid,
        version = version + 1,
        updated_by = v_uid,
        updated_at = now()
      where id = v_before.id
      returning * into v_after;
    else
      if v_expected is not null then
        raise exception 'VERSION_CONFLICT' using errcode = '40001',
          detail = format('%s / %s / %s', v_room, v_plan, v_date);
      end if;
      insert into public.hotel_rate_calendar_entries (
        organization_id, hotel_id, room_type_id, rate_plan_id, stay_date, rate_amount, currency,
        min_stay, max_stay, closed_to_arrival, closed_to_departure, stop_sell, origin,
        source_recommendation_id, updated_by
      ) values (
        v_org, p_hotel_id, v_room, v_plan, v_date, v_rate, coalesce(v_currency, 'EUR'),
        nullif(e->>'min_stay', '')::integer, nullif(e->>'max_stay', '')::integer,
        coalesce((e->>'closed_to_arrival')::boolean, false), coalesce((e->>'closed_to_departure')::boolean, false),
        coalesce((e->>'stop_sell')::boolean, false), v_origin,
        nullif(e->>'source_recommendation_id', '')::uuid, v_uid
      )
      returning * into v_after;
    end if;

    insert into public.hotel_planning_audit_logs (
      organization_id, hotel_id, batch_id, entity_type, room_type_id, rate_plan_id, stay_date,
      before_state, after_state, origin, reason_text, actor_user_id
    ) values (
      v_org, p_hotel_id, v_batch, 'rate', v_room, v_plan, v_date,
      case when v_before.id is null then null else jsonb_build_object(
        'rate_amount', v_before.rate_amount, 'min_stay', v_before.min_stay, 'max_stay', v_before.max_stay,
        'closed_to_arrival', v_before.closed_to_arrival, 'closed_to_departure', v_before.closed_to_departure,
        'stop_sell', v_before.stop_sell, 'version', v_before.version) end,
      jsonb_build_object(
        'rate_amount', v_after.rate_amount, 'min_stay', v_after.min_stay, 'max_stay', v_after.max_stay,
        'closed_to_arrival', v_after.closed_to_arrival, 'closed_to_departure', v_after.closed_to_departure,
        'stop_sell', v_after.stop_sell, 'version', v_after.version),
      v_origin, left(p_reason_text, 500), v_uid
    );
    v_before := null;
    return next v_after;
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- 9. RPC : enregistrer un lot d'ajustements d'inventaire
--    p_entries : [{room_type_id, stay_date, sellable_rooms, out_of_order_rooms, stop_sell, note, expected_version}]
-- ---------------------------------------------------------------------------
create or replace function public.save_inventory_overrides(
  p_hotel_id uuid,
  p_entries jsonb,
  p_reason_text text default null
)
returns setof public.hotel_inventory_overrides
language plpgsql
security invoker
set search_path = pg_catalog, public, flowtym_private
as $$
declare
  v_org uuid := flowtym_private.require_hotel_manager(p_hotel_id);
  v_uid uuid := (select auth.uid());
  v_batch uuid := gen_random_uuid();
  e jsonb;
  v_before public.hotel_inventory_overrides;
  v_after public.hotel_inventory_overrides;
  v_room uuid; v_date date; v_expected integer; v_rooms integer; v_sellable integer; v_ooo integer;
begin
  if jsonb_typeof(p_entries) <> 'array' or jsonb_array_length(p_entries) = 0 then
    raise exception 'ENTRIES_REQUIRED' using errcode = '22023';
  end if;
  if jsonb_array_length(p_entries) > 3000 then
    raise exception 'TOO_MANY_ENTRIES' using errcode = '22023';
  end if;

  for e in select * from jsonb_array_elements(p_entries) loop
    v_room := (e->>'room_type_id')::uuid;
    v_date := (e->>'stay_date')::date;
    v_expected := nullif(e->>'expected_version', '')::integer;
    v_sellable := nullif(e->>'sellable_rooms', '')::integer;
    v_ooo := nullif(e->>'out_of_order_rooms', '')::integer;

    select rooms_count into v_rooms from public.hotel_room_types where id = v_room and hotel_id = p_hotel_id;
    if not found then
      raise exception 'ROOM_TYPE_NOT_FOUND' using errcode = 'P0002';
    end if;
    -- Contrôle de cohérence uniquement si le nombre physique de chambres est connu.
    if v_rooms is not null then
      if v_ooo is not null and v_ooo > v_rooms then
        raise exception 'OUT_OF_ORDER_EXCEEDS_PHYSICAL' using errcode = '22023';
      end if;
      if v_sellable is not null and v_sellable + coalesce(v_ooo, 0) > v_rooms then
        raise exception 'SELLABLE_EXCEEDS_PHYSICAL' using errcode = '22023';
      end if;
    end if;

    select * into v_before from public.hotel_inventory_overrides
    where hotel_id = p_hotel_id and room_type_id = v_room and stay_date = v_date
    for update;

    if found then
      if v_expected is null or v_before.version <> v_expected then
        raise exception 'VERSION_CONFLICT' using errcode = '40001',
          detail = format('%s / %s', v_room, v_date);
      end if;
      update public.hotel_inventory_overrides set
        sellable_rooms = v_sellable,
        out_of_order_rooms = v_ooo,
        stop_sell = coalesce((e->>'stop_sell')::boolean, false),
        note = left(nullif(e->>'note', ''), 500),
        version = version + 1,
        updated_by = v_uid,
        updated_at = now()
      where id = v_before.id
      returning * into v_after;
    else
      if v_expected is not null then
        raise exception 'VERSION_CONFLICT' using errcode = '40001',
          detail = format('%s / %s', v_room, v_date);
      end if;
      insert into public.hotel_inventory_overrides (
        organization_id, hotel_id, room_type_id, stay_date, sellable_rooms, out_of_order_rooms, stop_sell, note, updated_by
      ) values (
        v_org, p_hotel_id, v_room, v_date, v_sellable, v_ooo,
        coalesce((e->>'stop_sell')::boolean, false), left(nullif(e->>'note', ''), 500), v_uid
      )
      returning * into v_after;
    end if;

    insert into public.hotel_planning_audit_logs (
      organization_id, hotel_id, batch_id, entity_type, room_type_id, rate_plan_id, stay_date,
      before_state, after_state, origin, reason_text, actor_user_id
    ) values (
      v_org, p_hotel_id, v_batch, 'inventory', v_room, null, v_date,
      case when v_before.id is null then null else jsonb_build_object(
        'sellable_rooms', v_before.sellable_rooms, 'out_of_order_rooms', v_before.out_of_order_rooms,
        'stop_sell', v_before.stop_sell, 'note', v_before.note, 'version', v_before.version) end,
      jsonb_build_object(
        'sellable_rooms', v_after.sellable_rooms, 'out_of_order_rooms', v_after.out_of_order_rooms,
        'stop_sell', v_after.stop_sell, 'note', v_after.note, 'version', v_after.version),
      'manual', left(p_reason_text, 500), v_uid
    );
    v_before := null;
    return next v_after;
  end loop;
end $$;

revoke all on function public.save_rate_plan_rule(uuid,uuid,text,uuid,text,numeric,text,numeric,numeric,boolean,boolean,text,integer,integer,text) from public, anon;
revoke all on function public.save_rate_calendar_entries(uuid,jsonb,text) from public, anon;
revoke all on function public.save_inventory_overrides(uuid,jsonb,text) from public, anon;
grant execute on function public.save_rate_plan_rule(uuid,uuid,text,uuid,text,numeric,text,numeric,numeric,boolean,boolean,text,integer,integer,text) to authenticated;
grant execute on function public.save_rate_calendar_entries(uuid,jsonb,text) to authenticated;
grant execute on function public.save_inventory_overrides(uuid,jsonb,text) to authenticated;

commit;
