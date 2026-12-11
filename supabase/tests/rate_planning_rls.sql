-- Tests de la migration 20261211120000 (planning tarifaire, règles de plans, inventaire manuel).
-- À exécuter avec une connexion propriétaire, sur une base ISOLÉE (locale, branche ou preprod).
-- Tout est créé dans une transaction puis annulé (ROLLBACK) : aucune donnée ne reste.
-- Chaque échec lève une exception ; la dernière ligne affiche RATE_PLANNING_RLS_OK.
begin;

do $$
declare
  v_org_a uuid; v_org_b uuid; v_hotel_a uuid; v_hotel_b uuid;
  v_rm uuid := gen_random_uuid(); v_viewer uuid := gen_random_uuid(); v_rm_b uuid := gen_random_uuid();
  v_room_a uuid; v_room_b uuid; v_bar uuid; v_nrf uuid; v_bb uuid; v_plan_b uuid;
begin
  insert into auth.users(id, email) values (v_rm, 'rm-a@test.invalid'), (v_viewer, 'viewer-a@test.invalid'), (v_rm_b, 'rm-b@test.invalid');
  insert into public.organizations(name, slug) values ('Org A', 'org-a-' || replace(gen_random_uuid()::text, '-', '')) returning id into v_org_a;
  insert into public.organizations(name, slug) values ('Org B', 'org-b-' || replace(gen_random_uuid()::text, '-', '')) returning id into v_org_b;
  insert into public.hotels(organization_id, name, city, country) values (v_org_a, 'Hôtel A', 'Paris', 'FR') returning id into v_hotel_a;
  insert into public.hotels(organization_id, name, city, country) values (v_org_b, 'Hôtel B', 'Lyon', 'FR') returning id into v_hotel_b;
  insert into public.users(id, organization_id, email, role) values
    (v_rm, v_org_a, 'rm-a@test.invalid', 'revenue_manager'),
    (v_viewer, v_org_a, 'viewer-a@test.invalid', 'analyst'),
    (v_rm_b, v_org_b, 'rm-b@test.invalid', 'revenue_manager');
  insert into public.hotel_memberships(organization_id, hotel_id, user_id, membership_role) values (v_org_a, v_hotel_a, v_viewer, 'viewer');
  insert into public.hotel_room_types(organization_id, hotel_id, code, name, rooms_count) values (v_org_a, v_hotel_a, 'DBL', 'Double', 10) returning id into v_room_a;
  insert into public.hotel_room_types(organization_id, hotel_id, code, name, rooms_count) values (v_org_b, v_hotel_b, 'STD', 'Standard', 5) returning id into v_room_b;
  insert into public.hotel_rate_plans(organization_id, hotel_id, code, name) values (v_org_a, v_hotel_a, 'BAR', 'Best Available') returning id into v_bar;
  insert into public.hotel_rate_plans(organization_id, hotel_id, code, name, refundable) values (v_org_a, v_hotel_a, 'NRF', 'Non remboursable', false) returning id into v_nrf;
  insert into public.hotel_rate_plans(organization_id, hotel_id, code, name) values (v_org_a, v_hotel_a, 'BB', 'Petit-déjeuner') returning id into v_bb;
  insert into public.hotel_rate_plans(organization_id, hotel_id, code, name) values (v_org_b, v_hotel_b, 'BAR', 'BAR B') returning id into v_plan_b;

  perform set_config('t.rm', v_rm::text, true);
  perform set_config('t.viewer', v_viewer::text, true);
  perform set_config('t.rm_b', v_rm_b::text, true);
  perform set_config('t.hotel_a', v_hotel_a::text, true);
  perform set_config('t.hotel_b', v_hotel_b::text, true);
  perform set_config('t.org_a', v_org_a::text, true);
  perform set_config('t.room_a', v_room_a::text, true);
  perform set_config('t.room_b', v_room_b::text, true);
  perform set_config('t.bar', v_bar::text, true);
  perform set_config('t.nrf', v_nrf::text, true);
  perform set_config('t.bb', v_bb::text, true);
  perform set_config('t.plan_b', v_plan_b::text, true);
end $$;

set local role authenticated;

-- 1. Revenue manager de l'hôtel A : règles, cycle, planning, inventaire, audit.
do $$
declare
  h uuid := current_setting('t.hotel_a')::uuid;
  room uuid := current_setting('t.room_a')::uuid;
  bar uuid := current_setting('t.bar')::uuid;
  nrf uuid := current_setting('t.nrf')::uuid;
  bb uuid := current_setting('t.bb')::uuid;
  v_rule public.hotel_rate_plan_rules;
  v_entry public.hotel_rate_calendar_entries;
  v_inv public.hotel_inventory_overrides;
  n integer;
  failed boolean;
begin
  perform set_config('request.jwt.claim.sub', current_setting('t.rm'), true);

  select * into v_rule from public.save_rate_plan_rule(h, bar, 'reference');
  if v_rule.version <> 1 or v_rule.plan_nature <> 'reference' then raise exception 'T1 règle référence'; end if;
  select * into v_rule from public.save_rate_plan_rule(h, nrf, 'derived', bar, 'percent_minus', 10, 'nearest_euro', 60, null);
  if v_rule.reference_rate_plan_id <> bar then raise exception 'T1 règle dérivée'; end if;
  perform public.save_rate_plan_rule(h, bb, 'derived', nrf, 'fixed_plus', 18);

  -- Cycle BAR -> BB -> NRF -> BAR refusé.
  failed := false;
  begin
    perform public.save_rate_plan_rule(h, bar, 'derived', bb, 'percent_plus', 5);
  exception when others then
    failed := sqlerrm = 'RATE_PLAN_CYCLE';
  end;
  if not failed then raise exception 'T1 cycle non détecté'; end if;

  -- Auto-référence refusée.
  failed := false;
  begin
    perform public.save_rate_plan_rule(h, nrf, 'derived', nrf, 'percent_minus', 5);
  exception when others then failed := true; end;
  if not failed then raise exception 'T1 auto-référence acceptée'; end if;

  -- Version obsolète refusée.
  failed := false;
  begin
    perform public.save_rate_plan_rule(h, nrf, 'derived', bar, 'percent_minus', 12, 'none', null, null, true, false, null, null, 99);
  exception when others then failed := sqlerrm = 'VERSION_CONFLICT'; end;
  if not failed then raise exception 'T1 conflit de version de règle non détecté'; end if;

  select count(*) into n from public.hotel_settings_audit_logs where hotel_id = h and entity_type = 'hotel_rate_plan_rules';
  if n <> 3 then raise exception 'T1 audit des règles attendu 3, obtenu %', n; end if;

  -- Planning : création puis mise à jour avec version.
  select * into v_entry from public.save_rate_calendar_entries(h, jsonb_build_array(jsonb_build_object(
    'room_type_id', room, 'rate_plan_id', bar, 'stay_date', '2027-03-01', 'rate_amount', 180, 'min_stay', 2, 'origin', 'manual')), 'test');
  if v_entry.version <> 1 or v_entry.rate_amount <> 180 then raise exception 'T1 création cellule'; end if;
  select * into v_entry from public.save_rate_calendar_entries(h, jsonb_build_array(jsonb_build_object(
    'room_type_id', room, 'rate_plan_id', bar, 'stay_date', '2027-03-01', 'rate_amount', 190, 'origin', 'manual', 'expected_version', 1)), 'test');
  if v_entry.version <> 2 or v_entry.rate_amount <> 190 or v_entry.min_stay is not null then raise exception 'T1 mise à jour cellule'; end if;

  -- Écriture concurrente (version périmée) refusée et sans effet.
  failed := false;
  begin
    perform public.save_rate_calendar_entries(h, jsonb_build_array(jsonb_build_object(
      'room_type_id', room, 'rate_plan_id', bar, 'stay_date', '2027-03-01', 'rate_amount', 150, 'origin', 'manual', 'expected_version', 1)), null);
  exception when others then failed := sqlerrm = 'VERSION_CONFLICT'; end;
  if not failed then raise exception 'T1 conflit de version de cellule non détecté'; end if;

  -- Création « à l'aveugle » d'une cellule existante refusée.
  failed := false;
  begin
    perform public.save_rate_calendar_entries(h, jsonb_build_array(jsonb_build_object(
      'room_type_id', room, 'rate_plan_id', bar, 'stay_date', '2027-03-01', 'rate_amount', 150, 'origin', 'manual')), null);
  exception when others then failed := sqlerrm = 'VERSION_CONFLICT'; end;
  if not failed then raise exception 'T1 écrasement sans version accepté'; end if;

  -- Plancher du plan NRF (60) : refus explicite, pas d'écrêtage.
  failed := false;
  begin
    perform public.save_rate_calendar_entries(h, jsonb_build_array(jsonb_build_object(
      'room_type_id', room, 'rate_plan_id', nrf, 'stay_date', '2027-03-01', 'rate_amount', 55, 'origin', 'derived')), null);
  exception when others then failed := sqlerrm = 'RATE_BELOW_PLAN_FLOOR'; end;
  if not failed then raise exception 'T1 plancher non appliqué'; end if;

  -- Lot atomique : si une ligne échoue, rien n'est écrit.
  failed := false;
  begin
    perform public.save_rate_calendar_entries(h, jsonb_build_array(
      jsonb_build_object('room_type_id', room, 'rate_plan_id', bar, 'stay_date', '2027-03-02', 'rate_amount', 170, 'origin', 'bulk'),
      jsonb_build_object('room_type_id', room, 'rate_plan_id', nrf, 'stay_date', '2027-03-02', 'rate_amount', 10, 'origin', 'bulk')), null);
  exception when others then failed := true; end;
  if not failed then raise exception 'T1 lot invalide accepté'; end if;
  if exists (select 1 from public.hotel_rate_calendar_entries where hotel_id = h and stay_date = '2027-03-02') then
    raise exception 'T1 lot partiellement écrit';
  end if;

  select count(*) into n from public.hotel_planning_audit_logs where hotel_id = h and entity_type = 'rate';
  if n <> 2 then raise exception 'T1 audit planning attendu 2, obtenu %', n; end if;

  -- Inventaire : 10 chambres physiques.
  select * into v_inv from public.save_inventory_overrides(h, jsonb_build_array(jsonb_build_object(
    'room_type_id', room, 'stay_date', '2027-03-01', 'sellable_rooms', 8, 'out_of_order_rooms', 2, 'note', 'Travaux')), 'test');
  if v_inv.version <> 1 or v_inv.sellable_rooms <> 8 then raise exception 'T1 inventaire'; end if;
  failed := false;
  begin
    perform public.save_inventory_overrides(h, jsonb_build_array(jsonb_build_object(
      'room_type_id', room, 'stay_date', '2027-03-04', 'sellable_rooms', 9, 'out_of_order_rooms', 2)), null);
  exception when others then failed := sqlerrm = 'SELLABLE_EXCEEDS_PHYSICAL'; end;
  if not failed then raise exception 'T1 inventaire au-delà du physique accepté'; end if;

end $$;

-- 1 bis. Journal en ajout seul, et état final attendu.
do $$
declare h uuid := current_setting('t.hotel_a')::uuid; n integer; failed boolean := false;
begin
  perform set_config('request.jwt.claim.sub', current_setting('t.rm'), true);
  begin
    update public.hotel_planning_audit_logs set reason_text = 'falsifié' where hotel_id = h;
  exception when insufficient_privilege then failed := true; end;
  if not failed then raise exception 'T1bis journal modifiable'; end if;
  failed := false;
  begin
    delete from public.hotel_planning_audit_logs where hotel_id = h;
  exception when insufficient_privilege then failed := true; end;
  if not failed then raise exception 'T1bis journal supprimable'; end if;
  select count(*) into n from public.hotel_inventory_overrides where hotel_id = h;
  if n <> 1 then raise exception 'T1bis inventaire attendu 1, obtenu %', n; end if;
  select count(*) into n from public.hotel_planning_audit_logs where hotel_id = h;
  if n <> 3 then raise exception 'T1bis audit attendu 3, obtenu %', n; end if;
end $$;

-- 2. Utilisateur rattaché en lecture : lit, ne peut pas écrire.
do $$
declare
  h uuid := current_setting('t.hotel_a')::uuid;
  room uuid := current_setting('t.room_a')::uuid;
  bar uuid := current_setting('t.bar')::uuid;
  n integer; failed boolean;
begin
  perform set_config('request.jwt.claim.sub', current_setting('t.viewer'), true);
  select count(*) into n from public.hotel_rate_calendar_entries where hotel_id = h;
  if n <> 1 then raise exception 'T2 lecture planning attendue 1, obtenue %', n; end if;
  select count(*) into n from public.hotel_rate_plan_rules where hotel_id = h;
  if n <> 3 then raise exception 'T2 lecture règles attendue 3, obtenue %', n; end if;

  failed := false;
  begin
    perform public.save_rate_calendar_entries(h, jsonb_build_array(jsonb_build_object(
      'room_type_id', room, 'rate_plan_id', bar, 'stay_date', '2027-03-05', 'rate_amount', 100, 'origin', 'manual')), null);
  exception when others then failed := sqlerrm = 'HOTEL_SCOPE_FORBIDDEN'; end;
  if not failed then raise exception 'T2 écriture RPC autorisée pour un lecteur'; end if;

  update public.hotel_rate_calendar_entries set rate_amount = 1 where hotel_id = h;
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'T2 UPDATE direct autorisé pour un lecteur'; end if;
end $$;

-- 3. Revenue manager d'une autre organisation : ne voit rien, ne peut rien écrire sur A.
do $$
declare
  h uuid := current_setting('t.hotel_a')::uuid;
  org_a uuid := current_setting('t.org_a')::uuid;
  room uuid := current_setting('t.room_a')::uuid;
  bar uuid := current_setting('t.bar')::uuid;
  n integer; failed boolean;
begin
  perform set_config('request.jwt.claim.sub', current_setting('t.rm_b'), true);
  select count(*) into n from public.hotel_rate_calendar_entries;
  if n <> 0 then raise exception 'T3 fuite planning inter-organisation (%)', n; end if;
  select count(*) into n from public.hotel_inventory_overrides;
  if n <> 0 then raise exception 'T3 fuite inventaire inter-organisation'; end if;
  select count(*) into n from public.hotel_rate_plan_rules;
  if n <> 0 then raise exception 'T3 fuite règles inter-organisation'; end if;
  select count(*) into n from public.hotel_planning_audit_logs;
  if n <> 0 then raise exception 'T3 fuite audit inter-organisation'; end if;

  failed := false;
  begin
    perform public.save_rate_calendar_entries(h, jsonb_build_array(jsonb_build_object(
      'room_type_id', room, 'rate_plan_id', bar, 'stay_date', '2027-03-06', 'rate_amount', 100, 'origin', 'manual')), null);
  exception when others then failed := sqlerrm in ('HOTEL_NOT_FOUND', 'HOTEL_SCOPE_FORBIDDEN'); end;
  if not failed then raise exception 'T3 écriture inter-organisation via RPC'; end if;

  failed := false;
  begin
    insert into public.hotel_rate_calendar_entries(organization_id, hotel_id, room_type_id, rate_plan_id, stay_date, rate_amount, origin)
    values (org_a, h, room, bar, '2027-03-07', 99, 'manual');
  exception when others then failed := true; end;
  if not failed then raise exception 'T3 INSERT direct inter-organisation accepté'; end if;

  -- Typologie d'un autre hôtel passée à son propre hôtel : refusée.
  failed := false;
  begin
    perform public.save_inventory_overrides(current_setting('t.hotel_b')::uuid, jsonb_build_array(jsonb_build_object(
      'room_type_id', room, 'stay_date', '2027-03-01', 'sellable_rooms', 1)), null);
  exception when others then failed := sqlerrm = 'ROOM_TYPE_NOT_FOUND'; end;
  if not failed then raise exception 'T3 typologie étrangère acceptée'; end if;
end $$;

-- 4. Anonyme : aucun accès.
reset role;
set local role anon;
do $$
declare failed boolean := false;
begin
  begin
    perform 1 from public.hotel_rate_calendar_entries limit 1;
  exception when insufficient_privilege then failed := true; end;
  if not failed then raise exception 'T4 lecture anonyme possible'; end if;
end $$;

reset role;
select 'RATE_PLANNING_RLS_OK' as result;
rollback;
