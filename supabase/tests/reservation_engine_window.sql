-- Tests de la migration 20261212090000 (fenêtre compacte des réservations pour le moteur).
-- Base ISOLÉE uniquement. DONNÉES SYNTHÉTIQUES. Tout est annulé (ROLLBACK).
-- Chaque échec lève une exception ; la dernière ligne affiche RESERVATION_ENGINE_WINDOW_OK.
begin;

do $$
declare
  v_org_a uuid; v_org_b uuid; v_hotel_a uuid; v_hotel_b uuid;
  v_rm uuid := gen_random_uuid(); v_rm_b uuid := gen_random_uuid();
begin
  insert into auth.users(id, email) values (v_rm, 'rm-a@test.invalid'), (v_rm_b, 'rm-b@test.invalid');
  insert into public.organizations(name, slug) values ('SYNTH Org A', 'synth-a-' || replace(gen_random_uuid()::text, '-', '')) returning id into v_org_a;
  insert into public.organizations(name, slug) values ('SYNTH Org B', 'synth-b-' || replace(gen_random_uuid()::text, '-', '')) returning id into v_org_b;
  insert into public.hotels(organization_id, name, city, country) values (v_org_a, 'SYNTH Hôtel A', 'Paris', 'FR') returning id into v_hotel_a;
  insert into public.hotels(organization_id, name, city, country) values (v_org_b, 'SYNTH Hôtel B', 'Lyon', 'FR') returning id into v_hotel_b;
  insert into public.users(id, organization_id, email, role) values
    (v_rm, v_org_a, 'rm-a@test.invalid', 'revenue_manager'),
    (v_rm_b, v_org_b, 'rm-b@test.invalid', 'revenue_manager');

  -- 3 exports complets quotidiens (01, 02, 03/01) de 3 réservations :
  --  R1 inchangée ; R2 déplacée hors période le 02 ; R3 annulée le 03 ; R4 hors période (couverture seulement).
  insert into public.hotel_reservation_events(organization_id, hotel_id, source_system, reservation_key, external_reservation_id,
    status, cancelled_at, arrival_date, departure_date, room_revenue, revenue_basis, observed_at)
  values
    (v_org_a, v_hotel_a, 'topsys', 'R1', 'R1', 'confirmed', null, '2027-02-10', '2027-02-12', 200, 'net_of_tax', '2027-01-01T06:00Z'),
    (v_org_a, v_hotel_a, 'topsys', 'R2', 'R2', 'confirmed', null, '2027-02-15', '2027-02-16', 100, 'net_of_tax', '2027-01-01T06:00Z'),
    (v_org_a, v_hotel_a, 'topsys', 'R3', 'R3', 'confirmed', null, '2027-02-20', '2027-02-23', 300, 'net_of_tax', '2027-01-01T06:00Z'),
    (v_org_a, v_hotel_a, 'topsys', 'R4', 'R4', 'confirmed', null, '2027-08-01', '2027-08-03', 300, 'net_of_tax', '2027-01-01T06:00Z'),
    (v_org_a, v_hotel_a, 'topsys', 'R1', 'R1', 'confirmed', null, '2027-02-10', '2027-02-12', 200, 'net_of_tax', '2027-01-02T06:00Z'),
    (v_org_a, v_hotel_a, 'topsys', 'R2', 'R2', 'confirmed', null, '2027-06-15', '2027-06-16', 100, 'net_of_tax', '2027-01-02T06:00Z'),
    (v_org_a, v_hotel_a, 'topsys', 'R3', 'R3', 'confirmed', null, '2027-02-20', '2027-02-23', 300, 'net_of_tax', '2027-01-02T06:00Z'),
    (v_org_a, v_hotel_a, 'topsys', 'R4', 'R4', 'confirmed', null, '2027-08-01', '2027-08-03', 300, 'net_of_tax', '2027-01-02T06:00Z'),
    (v_org_a, v_hotel_a, 'topsys', 'R1', 'R1', 'confirmed', null, '2027-02-10', '2027-02-12', 200, 'net_of_tax', '2027-01-03T06:00Z'),
    (v_org_a, v_hotel_a, 'topsys', 'R2', 'R2', 'confirmed', null, '2027-06-15', '2027-06-16', 100, 'net_of_tax', '2027-01-03T06:00Z'),
    (v_org_a, v_hotel_a, 'topsys', 'R3', 'R3', 'cancelled', '2027-01-02T20:00Z', '2027-02-20', '2027-02-23', 300, 'net_of_tax', '2027-01-03T06:00Z'),
    (v_org_a, v_hotel_a, 'topsys', 'R4', 'R4', 'confirmed', null, '2027-08-01', '2027-08-03', 300, 'net_of_tax', '2027-01-03T06:00Z'),
    -- Autre hôtel : ne doit jamais apparaître.
    (v_org_b, v_hotel_b, 'topsys', 'RB', 'RB', 'confirmed', null, '2027-02-10', '2027-02-12', 200, 'net_of_tax', '2027-01-01T06:00Z');

  perform set_config('t.rm', v_rm::text, true);
  perform set_config('t.rm_b', v_rm_b::text, true);
  perform set_config('t.hotel_a', v_hotel_a::text, true);
end $$;

set local role authenticated;

do $$
declare
  h uuid := current_setting('t.hotel_a')::uuid;
  w jsonb; n integer;
begin
  perform set_config('request.jwt.claim.sub', current_setting('t.rm'), true);

  -- Tout l'historique : R1 (1 changement : première observation), R2 (2), R3 (2) ; R4 ne touche pas février.
  w := public.reservation_events_engine_window(h, '2027-02-01', '2027-02-28', '2027-01-03T12:00Z', null);
  if (w->'counts'->>'keys')::int <> 3 then raise exception 'keys attendu 3, obtenu %', w->'counts'->>'keys'; end if;
  if (w->'counts'->>'observations_scanned')::int <> 9 then raise exception 'observations attendu 9, obtenu %', w->'counts'->>'observations_scanned'; end if;
  if jsonb_array_length(w->'changes') <> 5 then raise exception 'changements attendu 5, obtenu %', jsonb_array_length(w->'changes'); end if;
  if jsonb_array_length(w->'baseline') <> 0 then raise exception 'baseline attendue vide sans since'; end if;
  -- R2 déplacée hors période : son observation de juin est bien transmise (sinon fantôme en février).
  select count(*) into n from jsonb_array_elements(w->'changes') c where c->>'reservation_key' = 'R2' and c->>'arrival_date' = '2027-06-15';
  if n <> 1 then raise exception 'déplacement hors période de R2 absent'; end if;
  -- Exports : 3, couverture sur toutes les réservations de l'export (R4 incluse : jusqu'au 03/08).
  if jsonb_array_length(w->'exports') <> 3 then raise exception 'exports attendu 3, obtenu %', jsonb_array_length(w->'exports'); end if;
  if (w->'exports'->0->>'coverage_end') <> '2027-08-03' or (w->'exports'->0->>'rows')::int <> 4 then raise exception 'couverture export incorrecte : %', w->'exports'->0; end if;
  if (w->'source_stats'->0->>'exports')::int <> 3 then raise exception 'source_stats incorrectes : %', w->'source_stats'; end if;

  -- since = 02/01 : baseline = état au 01 de R1, R2, R3 ; changements : R2 (déplacée le 02), R3 (annulée le 03).
  w := public.reservation_events_engine_window(h, '2027-02-01', '2027-02-28', '2027-01-03T12:00Z', '2027-01-02T00:00Z');
  if jsonb_array_length(w->'baseline') <> 3 then raise exception 'baseline attendue 3, obtenue %', jsonb_array_length(w->'baseline'); end if;
  if jsonb_array_length(w->'changes') <> 2 then raise exception 'changements attendus 2, obtenus %', jsonb_array_length(w->'changes'); end if;
  if jsonb_array_length(w->'exports') <> 2 then raise exception 'exports depuis since attendus 2'; end if;

  -- since = asOf : état courant seul (une ligne par réservation), R3 annulée.
  w := public.reservation_events_engine_window(h, '2027-02-01', '2027-02-28', '2027-01-03T12:00Z', '2027-01-03T12:00Z');
  if jsonb_array_length(w->'baseline') <> 3 or jsonb_array_length(w->'changes') <> 0 then raise exception 'état courant incorrect : %', w->'counts'; end if;
  select count(*) into n from jsonb_array_elements(w->'baseline') b where b->>'reservation_key' = 'R3' and b->>'status' = 'cancelled';
  if n <> 1 then raise exception 'R3 devrait être annulée dans l état courant'; end if;

  -- asOf avant le 2e export : R2 encore en février.
  w := public.reservation_events_engine_window(h, '2027-02-01', '2027-02-28', '2027-01-01T12:00Z', '2027-01-01T12:00Z');
  select count(*) into n from jsonb_array_elements(w->'baseline') b where b->>'reservation_key' = 'R2' and b->>'arrival_date' = '2027-02-15';
  if n <> 1 then raise exception 'asOf non respecté'; end if;

  -- RLS (security invoker) : le revenue manager d'une autre organisation ne voit rien de l'hôtel A.
  perform set_config('request.jwt.claim.sub', current_setting('t.rm_b'), true);
  w := public.reservation_events_engine_window(h, '2027-02-01', '2027-02-28', '2027-01-03T12:00Z', null);
  if (w->'counts'->>'keys')::int <> 0 or jsonb_array_length(w->'exports') <> 0 then raise exception 'fuite inter-organisation : %', w->'counts'; end if;
end $$;

reset role;
-- anon ne peut pas exécuter la fonction.
do $$ begin
  if has_function_privilege('anon', 'public.reservation_events_engine_window(uuid,date,date,timestamptz,timestamptz)', 'execute') then
    raise exception 'anon ne doit pas pouvoir exécuter la fonction';
  end if;
end $$;

rollback;
select 'RESERVATION_ENGINE_WINDOW_OK';
