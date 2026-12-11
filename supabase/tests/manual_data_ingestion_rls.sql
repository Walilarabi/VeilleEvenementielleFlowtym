-- Tests de la migration 20261211150000 (alimentation manuelle et hybride).
-- Base ISOLÉE uniquement. Tout est créé dans une transaction puis annulé (ROLLBACK).
-- Chaque échec lève une exception ; la dernière ligne affiche MANUAL_INGESTION_RLS_OK.
begin;

do $$
declare
  v_org_a uuid; v_org_b uuid; v_hotel_a uuid; v_hotel_b uuid;
  v_rm uuid := gen_random_uuid(); v_viewer uuid := gen_random_uuid(); v_rm_b uuid := gen_random_uuid();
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
  perform set_config('t.rm', v_rm::text, true);
  perform set_config('t.viewer', v_viewer::text, true);
  perform set_config('t.rm_b', v_rm_b::text, true);
  perform set_config('t.hotel_a', v_hotel_a::text, true);
  perform set_config('t.hotel_b', v_hotel_b::text, true);
  perform set_config('t.org_a', v_org_a::text, true);
  perform set_config('t.org_b', v_org_b::text, true);
end $$;

set local role authenticated;

-- 1. Revenue manager A : import de réservations, état courant, doublons, désordre, annulation.
do $$
declare
  h uuid := current_setting('t.hotel_a')::uuid;
  o uuid := current_setting('t.org_a')::uuid;
  j1 uuid; j2 uuid; j3 uuid;
  v_status text; v_rev numeric; n integer; failed boolean; res jsonb;
begin
  perform set_config('request.jwt.claim.sub', current_setting('t.rm'), true);

  insert into public.data_ingestion_jobs(organization_id, hotel_id, source_system, job_type, status, idempotency_key)
    values (o, h, 'dedge', 'file_import:reservations', 'completed', 'k1') returning id into j1;
  insert into public.data_ingestion_jobs(organization_id, hotel_id, source_system, job_type, status, idempotency_key)
    values (o, h, 'dedge', 'file_import:reservations', 'completed', 'k2') returning id into j2;
  insert into public.data_ingestion_jobs(organization_id, hotel_id, source_system, job_type, status, idempotency_key)
    values (o, h, 'dedge', 'file_import:reservations', 'completed', 'k3') returning id into j3;

  -- Export du 01/06 : réservation R1 confirmée.
  insert into public.hotel_reservation_events(organization_id, hotel_id, ingestion_job_id, source_system, reservation_key,
    external_reservation_id, status, arrival_date, departure_date, room_revenue, observed_at)
  values (o, h, j1, 'dedge', 'R1#1', 'R1', 'confirmed', '2027-06-20', '2027-06-22', 300, '2027-06-01T08:00Z');

  -- Même export réimporté : refusé par la contrainte d'unicité (le client fait on conflict do nothing).
  failed := false;
  begin
    insert into public.hotel_reservation_events(organization_id, hotel_id, ingestion_job_id, source_system, reservation_key,
      external_reservation_id, status, arrival_date, departure_date, room_revenue, observed_at)
    values (o, h, j1, 'dedge', 'R1#1', 'R1', 'confirmed', '2027-06-20', '2027-06-22', 300, '2027-06-01T08:00Z');
  exception when unique_violation then failed := true;
  end;
  if not failed then raise exception 'T1 doublon accepté'; end if;

  -- Export du 05/06 (annulation) importé AVANT l'export du 03/06 (modification) : l'état courant
  -- doit rester « annulée » car c'est l'observation la plus récente.
  insert into public.hotel_reservation_events(organization_id, hotel_id, ingestion_job_id, source_system, reservation_key,
    external_reservation_id, status, cancelled_at, arrival_date, departure_date, room_revenue, observed_at)
  values (o, h, j3, 'dedge', 'R1#1', 'R1', 'cancelled', '2027-06-04T10:00Z', '2027-06-20', '2027-06-23', 450, '2027-06-05T08:00Z');
  insert into public.hotel_reservation_events(organization_id, hotel_id, ingestion_job_id, source_system, reservation_key,
    external_reservation_id, status, arrival_date, departure_date, room_revenue, observed_at)
  values (o, h, j2, 'dedge', 'R1#1', 'R1', 'confirmed', '2027-06-20', '2027-06-23', 450, '2027-06-03T08:00Z');

  select status, room_revenue into v_status, v_rev from public.hotel_reservations_current where hotel_id = h and reservation_key = 'R1#1';
  if v_status <> 'cancelled' then raise exception 'T1 désordre : statut % au lieu de cancelled', v_status; end if;

  -- Une date de départ antérieure à l'arrivée est refusée.
  failed := false;
  begin
    insert into public.hotel_reservation_events(organization_id, hotel_id, source_system, reservation_key,
      external_reservation_id, status, arrival_date, departure_date, observed_at)
    values (o, h, 'dedge', 'BAD#1', 'BAD', 'confirmed', '2027-06-22', '2027-06-20', now());
  exception when check_violation then failed := true;
  end;
  if not failed then raise exception 'T1 dates incohérentes acceptées'; end if;

  -- Annulation de l'import j3 : l'état courant revient à la modification du 03/06.
  res := public.revert_ingestion_job(j3, 'Export erroné (test)');
  if (res->'deleted'->>'hotel_reservation_events')::int <> 1 then raise exception 'T1 annulation : % lignes', res; end if;
  select status, room_revenue into v_status, v_rev from public.hotel_reservations_current where hotel_id = h and reservation_key = 'R1#1';
  if v_status <> 'confirmed' or v_rev <> 450 then raise exception 'T1 état après annulation % %', v_status, v_rev; end if;
  select count(*) into n from public.data_ingestion_jobs where id = j3 and status = 'cancelled' and idempotency_key like 'k3:reverted:%';
  if n <> 1 then raise exception 'T1 job non marqué annulé'; end if;
  select count(*) into n from public.hotel_settings_audit_logs where entity_id = j3 and action_type = 'ingestion_job_reverted';
  if n <> 1 then raise exception 'T1 audit absent'; end if;

  -- Une deuxième annulation est refusée.
  failed := false;
  begin perform public.revert_ingestion_job(j3); exception when others then failed := sqlerrm = 'JOB_ALREADY_REVERTED'; end;
  if not failed then raise exception 'T1 double annulation acceptée'; end if;

  -- Tarifs concurrents : complet sans prix accepté, prix sur « complet » refusé, prix manquant sur « disponible » refusé.
  insert into public.hotel_competitor_rate_observations(organization_id, hotel_id, ingestion_job_id, competitor_name, stay_date, observed_at, source_system, rate_amount, availability_status)
  values (o, h, j1, 'Hôtel Voisin', '2027-06-20', '2027-06-01T08:00Z', 'manual', 180, 'available'),
         (o, h, j1, 'Hôtel Rival', '2027-06-20', '2027-06-01T08:00Z', 'manual', null, 'sold_out');
  failed := false;
  begin
    insert into public.hotel_competitor_rate_observations(organization_id, hotel_id, competitor_name, stay_date, observed_at, source_system, rate_amount, availability_status)
    values (o, h, 'Hôtel X', '2027-06-20', now(), 'manual', 150, 'sold_out');
  exception when check_violation then failed := true;
  end;
  if not failed then raise exception 'T1 prix sur complet accepté'; end if;
  failed := false;
  begin
    insert into public.hotel_competitor_rate_observations(organization_id, hotel_id, competitor_name, stay_date, observed_at, source_system, rate_amount, availability_status)
    values (o, h, 'Hôtel X', '2027-06-20', now(), 'manual', null, 'available');
  exception when check_violation then failed := true;
  end;
  if not failed then raise exception 'T1 disponible sans prix accepté'; end if;

  -- Snapshots hôtel entier : réimport identique refusé (index partiel).
  insert into public.hotel_inventory_snapshots(organization_id, hotel_id, stay_date, snapshot_at, source_system, total_rooms, rooms_sold, ingestion_job_id)
  values (o, h, '2027-06-20', '2027-06-01T08:00Z', 'manual', 45, 30, j1);
  failed := false;
  begin
    insert into public.hotel_inventory_snapshots(organization_id, hotel_id, stay_date, snapshot_at, source_system, total_rooms, rooms_sold)
    values (o, h, '2027-06-20', '2027-06-01T08:00Z', 'manual', 45, 31);
  exception when unique_violation then failed := true;
  end;
  if not failed then raise exception 'T1 snapshot hôtel dupliqué'; end if;
  insert into public.hotel_reservation_snapshots(organization_id, hotel_id, stay_date, snapshot_at, source_system, rooms_otb, booked_revenue, ingestion_job_id)
  values (o, h, '2027-06-20', '2027-06-01T08:00Z', 'manual', 30, 5400, j1);

  -- Budget : versions successives, la plus récente fait foi ; mois mal formé refusé.
  insert into public.hotel_budget_targets(organization_id, hotel_id, granularity, period_start, occupancy_target_pct, adr_target, source_system, created_at)
  values (o, h, 'month', '2027-06-01', 80, 190, 'manual', now() - interval '1 day');
  insert into public.hotel_budget_targets(organization_id, hotel_id, ingestion_job_id, granularity, period_start, occupancy_target_pct, adr_target, source_system)
  values (o, h, j2, 'month', '2027-06-01', 82, 195, 'manual');
  select adr_target into v_rev from public.hotel_budget_targets_current where hotel_id = h and period_start = '2027-06-01';
  if v_rev <> 195 then raise exception 'T1 budget courant %', v_rev; end if;
  failed := false;
  begin
    insert into public.hotel_budget_targets(organization_id, hotel_id, granularity, period_start, adr_target, source_system)
    values (o, h, 'month', '2027-06-15', 190, 'manual');
  exception when check_violation then failed := true;
  end;
  if not failed then raise exception 'T1 budget mensuel mal daté accepté'; end if;
  -- Budget vide refusé (une valeur inconnue n'est pas un zéro).
  failed := false;
  begin
    insert into public.hotel_budget_targets(organization_id, hotel_id, granularity, period_start, source_system)
    values (o, h, 'day', '2027-06-15', 'manual');
  exception when check_violation then failed := true;
  end;
  if not failed then raise exception 'T1 budget vide accepté'; end if;

  -- Annuler j2 rétablit la version précédente du budget.
  perform public.revert_ingestion_job(j2);
  select adr_target into v_rev from public.hotel_budget_targets_current where hotel_id = h and period_start = '2027-06-01';
  if v_rev <> 190 then raise exception 'T1 budget après annulation %', v_rev; end if;

  -- Annuler j1 supprime aussi les snapshots et tarifs concurrents de ce job.
  res := public.revert_ingestion_job(j1);
  if (res->'deleted'->>'hotel_inventory_snapshots')::int <> 1
     or (res->'deleted'->>'hotel_reservation_snapshots')::int <> 1
     or (res->'deleted'->>'hotel_competitor_rate_observations')::int <> 2 then
    raise exception 'T1 annulation j1 incomplète %', res;
  end if;

  -- Réservation saisie hors job, qui doit survivre aux annulations ci-dessus.
  insert into public.hotel_reservation_events(organization_id, hotel_id, source_system, reservation_key,
    external_reservation_id, status, arrival_date, departure_date, observed_at)
  values (o, h, 'topsys', 'P9#1', 'P9', 'confirmed', '2027-07-01', '2027-07-02', now());
  select count(*) into n from public.hotel_reservations_current where hotel_id = h;
  if n <> 1 then raise exception 'T1 réservations restantes après annulations : %', n; end if;

  -- Modèle d'import : création et mise à jour.
  insert into public.ingestion_import_templates(organization_id, hotel_id, name, dataset, source_system, header_signature, column_mapping)
  values (o, h, 'Export D-EDGE', 'reservations', 'dedge', array['n° résa','arrivée'], '{"external_reservation_id":"N° résa"}');
  update public.ingestion_import_templates set version = version + 1 where hotel_id = h and name = 'Export D-EDGE';
  get diagnostics n = row_count;
  if n <> 1 then raise exception 'T1 modèle non modifiable'; end if;
end $$;

-- 2. Lecteur de l'hôtel A : lecture seule.
do $$
declare h uuid := current_setting('t.hotel_a')::uuid; o uuid := current_setting('t.org_a')::uuid; n integer; failed boolean; j uuid;
begin
  perform set_config('request.jwt.claim.sub', current_setting('t.viewer'), true);
  select count(*) into n from public.hotel_reservations_current where hotel_id = h;
  if n <> 1 then raise exception 'T2 lecteur ne voit pas les réservations (%).', n; end if;
  select count(*) into n from public.ingestion_import_templates where hotel_id = h;
  if n <> 1 then raise exception 'T2 lecteur ne voit pas les modèles'; end if;
  failed := false;
  begin
    insert into public.hotel_market_demand_observations(organization_id, hotel_id, stay_date, observed_at, source_system, demand_index)
    values (o, h, '2027-06-20', now(), 'manual', 70);
  exception when insufficient_privilege then failed := true;
  end;
  if not failed then raise exception 'T2 lecteur a écrit une observation'; end if;
  select id into j from public.data_ingestion_jobs where hotel_id = h and status = 'completed' limit 1;
  failed := false;
  begin perform public.revert_ingestion_job(j); exception when others then failed := sqlerrm in ('FORBIDDEN','JOB_NOT_FOUND'); end;
  if not failed then raise exception 'T2 lecteur a annulé un import'; end if;
end $$;

-- 3. Revenue manager de l'hôtel B : aucune visibilité ni écriture sur l'hôtel A.
do $$
declare h uuid := current_setting('t.hotel_a')::uuid; o uuid := current_setting('t.org_a')::uuid; n integer; failed boolean;
begin
  perform set_config('request.jwt.claim.sub', current_setting('t.rm_b'), true);
  select count(*) into n from public.hotel_reservation_events where hotel_id = h;
  if n <> 0 then raise exception 'T3 fuite inter-hôtels (réservations)'; end if;
  select count(*) into n from public.hotel_budget_targets_current where hotel_id = h;
  if n <> 0 then raise exception 'T3 fuite inter-hôtels (budget)'; end if;
  select count(*) into n from public.ingestion_import_templates where hotel_id = h;
  if n <> 0 then raise exception 'T3 fuite inter-hôtels (modèles)'; end if;
  failed := false;
  begin
    insert into public.hotel_competitor_rate_observations(organization_id, hotel_id, competitor_name, stay_date, observed_at, source_system, rate_amount, availability_status)
    values (o, h, 'Intrus', '2027-06-20', now(), 'manual', 99, 'available');
  exception when insufficient_privilege then failed := true;
  end;
  if not failed then raise exception 'T3 écriture inter-hôtels acceptée'; end if;
  select count(*) into n from public.data_ingestion_jobs where hotel_id = h;
  if n <> 0 then raise exception 'T3 fuite inter-hôtels (jobs)'; end if;
end $$;

-- 4. RPC d'écriture par lots : idempotence, résolution des typologies, droits.
do $$
declare
  h uuid := current_setting('t.hotel_a')::uuid; o uuid := current_setting('t.org_a')::uuid;
  j uuid; j_done uuid; res jsonb; n integer; failed boolean; v_room uuid;
  rows_resa jsonb := '[{"reservation_key":"D1#1","external_reservation_id":"D1","status":"confirmed","arrival_date":"2027-09-01","departure_date":"2027-09-03","room_type_label":"dbl","room_revenue":320,"raw_payload":{"row":2}},
                       {"reservation_key":"D2#1","external_reservation_id":"D2","status":"cancelled","cancelled_at":"2026-11-20T10:00:00Z","arrival_date":"2027-09-02","departure_date":"2027-09-04"}]';
begin
  perform set_config('request.jwt.claim.sub', current_setting('t.rm'), true);
  insert into public.hotel_room_types(organization_id, hotel_id, code, name) values (o, h, 'DBL', 'Double') returning id into v_room;
  insert into public.data_ingestion_jobs(organization_id, hotel_id, source_system, job_type, status)
    values (o, h, 'dedge', 'file_import:reservations', 'running') returning id into j;
  res := public.ingest_normalized_rows(j, 'reservations', '2026-11-25T06:00Z', rows_resa);
  if (res->>'inserted')::int <> 2 then raise exception 'T4 insertion réservations %', res; end if;
  res := public.ingest_normalized_rows(j, 'reservations', '2026-11-25T06:00Z', rows_resa);
  if (res->>'inserted')::int <> 0 or (res->>'alreadyPresent')::int <> 2 then raise exception 'T4 idempotence réservations %', res; end if;
  select count(*) into n from public.hotel_reservation_events where reservation_key = 'D1#1' and room_type_id = v_room;
  if n <> 1 then raise exception 'T4 typologie non rapprochée'; end if;

  res := public.ingest_normalized_rows(j, 'daily_performance', '2026-11-25T06:00Z',
    '[{"stay_date":"2027-09-01","total_rooms":45,"out_of_order_rooms":1,"rooms_sold":30,"room_revenue":5400},{"stay_date":"2027-09-02","room_revenue":4100}]');
  if (res->>'inserted')::int <> 1 or (res->>'insertedSecondary')::int <> 2 then raise exception 'T4 performance %', res; end if;
  select sellable_rooms into n from public.hotel_inventory_snapshots where hotel_id = h and stay_date = '2027-09-01' and ingestion_job_id = j;
  if n <> 44 then raise exception 'T4 chambres vendables %', n; end if;
  -- Une mesure inconnue reste NULL.
  select count(*) into n from public.hotel_reservation_snapshots where hotel_id = h and stay_date = '2027-09-02' and rooms_otb is null and booked_revenue = 4100;
  if n <> 1 then raise exception 'T4 inconnu transformé'; end if;

  res := public.ingest_normalized_rows(j, 'competitor_rates', '2026-11-25T06:00Z',
    '[{"competitor_name":"Hôtel Voisin","stay_date":"2027-09-01","rate_amount":189,"availability_status":"available"}]');
  res := public.ingest_normalized_rows(j, 'competitor_rates', '2026-11-25T06:00Z',
    '[{"competitor_name":"Hôtel Voisin","stay_date":"2027-09-01","rate_amount":189,"availability_status":"available"}]');
  if (res->>'inserted')::int <> 0 then raise exception 'T4 idempotence concurrents %', res; end if;

  res := public.ingest_normalized_rows(j, 'market_demand', '2026-11-25T06:00Z', '[{"stay_date":"2027-09-01","demand_index":72.5}]');
  if (res->>'inserted')::int <> 1 then raise exception 'T4 demande %', res; end if;

  failed := false;
  begin perform public.ingest_normalized_rows(j, 'market_demand', now() + interval '2 days', '[{"stay_date":"2027-09-01","demand_index":10}]');
  exception when others then failed := sqlerrm = 'INVALID_OBSERVED_AT'; end;
  if not failed then raise exception 'T4 date d''observation future acceptée'; end if;

  update public.data_ingestion_jobs set status = 'completed' where id = j;
  failed := false;
  begin perform public.ingest_normalized_rows(j, 'market_demand', '2026-11-25T06:00Z', '[{"stay_date":"2027-09-05","demand_index":10}]');
  exception when others then failed := sqlerrm = 'JOB_NOT_RUNNING'; end;
  if not failed then raise exception 'T4 écriture sur job clos acceptée'; end if;
  perform set_config('t.job4', j::text, true);
end $$;

do $$
declare failed boolean;
begin
  perform set_config('request.jwt.claim.sub', current_setting('t.rm_b'), true);
  failed := false;
  begin perform public.ingest_normalized_rows(current_setting('t.job4')::uuid, 'market_demand', '2026-11-25T06:00Z', '[{"stay_date":"2027-09-05","demand_index":10}]');
  exception when others then failed := sqlerrm in ('JOB_NOT_FOUND','FORBIDDEN'); end;
  if not failed then raise exception 'T4 écriture inter-hôtels via RPC acceptée'; end if;
end $$;

select 'MANUAL_INGESTION_RLS_OK';
rollback;
