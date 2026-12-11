-- Scénario 25 du brief : isolation entre hôtels et entre organisations, rôle « integration »,
-- intégrité du journal des décisions, limitation de débit, identifiants fournisseurs.
-- Migration testée : 20261211230000_security_hardening_integration_role.sql (et tout le socle).
-- Base ISOLÉE uniquement (supabase/tests/local/run_sql_tests.sh). Tout est annulé (ROLLBACK).
-- Chaque échec lève une exception ; la dernière ligne affiche MULTI_HOTEL_ISOLATION_OK.
--
-- Organisation A : hôtels A1 et A2. Organisation B : hôtel B1.
--   rm_a      revenue_manager org A (périmètre : toute l'organisation A, par conception)
--   gm_a1     gm, rattaché à A1 seulement
--   viewer_a1 analyst, rattaché à A1 seulement
--   integ_a1  integration, rattaché à A1 seulement
--   integ_x   integration de l'org A, rattaché à aucun hôtel
--   rm_b      revenue_manager org B
--   ghost     compte Auth sans profil FLOWTYM
begin;

do $$
declare
  o_a uuid; o_b uuid; a1 uuid; a2 uuid; b1 uuid;
  rm_a uuid := gen_random_uuid(); gm_a1 uuid := gen_random_uuid(); viewer_a1 uuid := gen_random_uuid();
  integ_a1 uuid := gen_random_uuid(); integ_x uuid := gen_random_uuid(); rm_b uuid := gen_random_uuid();
  ghost uuid := gen_random_uuid();
  h uuid; o uuid; ev uuid; imp uuid; rec uuid; job uuid;
begin
  insert into auth.users(id, email) values
    (rm_a, 'rm-a@test.invalid'), (gm_a1, 'gm-a1@test.invalid'), (viewer_a1, 'viewer-a1@test.invalid'),
    (integ_a1, 'integ-a1@test.invalid'), (integ_x, 'integ-x@test.invalid'), (rm_b, 'rm-b@test.invalid'),
    (ghost, 'ghost@test.invalid');
  insert into public.organizations(name, slug) values ('Org A', 'iso-a-' || replace(gen_random_uuid()::text, '-', '')) returning id into o_a;
  insert into public.organizations(name, slug) values ('Org B', 'iso-b-' || replace(gen_random_uuid()::text, '-', '')) returning id into o_b;
  insert into public.hotels(organization_id, name, city, country) values (o_a, 'Hôtel A1', 'Paris', 'FR') returning id into a1;
  insert into public.hotels(organization_id, name, city, country) values (o_a, 'Hôtel A2', 'Paris', 'FR') returning id into a2;
  insert into public.hotels(organization_id, name, city, country) values (o_b, 'Hôtel B1', 'Lyon', 'FR') returning id into b1;
  insert into public.users(id, organization_id, email, role) values
    (rm_a, o_a, 'rm-a@test.invalid', 'revenue_manager'),
    (gm_a1, o_a, 'gm-a1@test.invalid', 'gm'),
    (viewer_a1, o_a, 'viewer-a1@test.invalid', 'analyst'),
    (integ_a1, o_a, 'integ-a1@test.invalid', 'integration'),
    (integ_x, o_a, 'integ-x@test.invalid', 'integration'),
    (rm_b, o_b, 'rm-b@test.invalid', 'revenue_manager');
  insert into public.hotel_memberships(organization_id, hotel_id, user_id, membership_role) values
    (o_a, a1, gm_a1, 'hotel_gm'), (o_a, a1, viewer_a1, 'viewer'), (o_a, a1, integ_a1, 'integration');

  -- Mêmes données de référence dans chaque hôtel (insérées hors RLS, comme une base réelle).
  insert into public.events(title, normalized_title, category, city, country_code)
    values ('Salon test', 'salon test', 'salons_foires', 'Paris', 'FR') returning id into ev;
  for h, o in select x.h, x.o from (values (a1, o_a), (a2, o_a), (b1, o_b)) as x(h, o) loop
    insert into public.hotel_room_types(organization_id, hotel_id, code, name) values (o, h, 'DBL', 'Double');
    insert into public.hotel_rate_plans(organization_id, hotel_id, code, name) values (o, h, 'BAR', 'Meilleur tarif');
    insert into public.competitor_hotels(organization_id, hotel_id, competitor_name) values (o, h, 'Concurrent ' || h);
    insert into public.daily_rate_intelligence(organization_id, hotel_id, stay_date, engine_version, current_bar, suggested_bar)
      values (o, h, date '2027-03-14', 'test_v1', 100, 110) returning id into rec;
    insert into public.rm_decision_audit_logs(organization_id, hotel_id, rate_intelligence_id, stay_date, action_type, actor_user_id)
      values (o, h, rec, date '2027-03-01', 'accept', case when o = o_a then rm_a else rm_b end);
    insert into public.data_ingestion_jobs(organization_id, hotel_id, source_system, job_type, status, created_by)
      values (o, h, 'topsys', 'file_import:reservations', 'completed', case when o = o_a then rm_a else rm_b end) returning id into job;
    insert into public.hotel_reservation_events(organization_id, hotel_id, ingestion_job_id, source_system, reservation_key,
      external_reservation_id, status, arrival_date, departure_date, observed_at)
      values (o, h, job, 'topsys', 'R-1', 'R-1', 'confirmed', date '2027-03-14', date '2027-03-16', now() - interval '1 day');
    insert into public.integration_connections(organization_id, hotel_id, provider, connection_name, credential_secret_ref)
      values (o, h, 'pms', 'PMS', 'vault:pms_' || replace(h::text, '-', ''));
    insert into public.event_hotel_impacts(organization_id, hotel_id, event_id) values (o, h, ev) returning id into imp;
    insert into public.event_impact_decision_audit_logs(organization_id, hotel_id, impact_id, actor_user_id, action, reason_code, before_state, after_state)
      values (o, h, imp, case when o = o_a then rm_a else rm_b end, 'validate', 'test', '{}', '{}');
  end loop;

  perform set_config('t.o_a', o_a::text, true); perform set_config('t.o_b', o_b::text, true);
  perform set_config('t.a1', a1::text, true); perform set_config('t.a2', a2::text, true); perform set_config('t.b1', b1::text, true);
  perform set_config('t.rm_a', rm_a::text, true); perform set_config('t.gm_a1', gm_a1::text, true);
  perform set_config('t.viewer_a1', viewer_a1::text, true); perform set_config('t.integ_a1', integ_a1::text, true);
  perform set_config('t.integ_x', integ_x::text, true); perform set_config('t.rm_b', rm_b::text, true);
  perform set_config('t.ghost', ghost::text, true);
end $$;

set local role authenticated;

-- 1. Matrice de lecture, sur TOUTES les tables et vues publiques portant hotel_id :
--    aucun utilisateur ne voit une ligne d'un hôtel hors de son périmètre.
do $$
declare
  a1 uuid := current_setting('t.a1')::uuid; a2 uuid := current_setting('t.a2')::uuid; b1 uuid := current_setting('t.b1')::uuid;
  r record; t text; n integer; checked integer := 0;
begin
  for r in select * from (values
      ('rm_a',      array[b1]),
      ('gm_a1',     array[a2, b1]),
      ('viewer_a1', array[a2, b1]),
      ('integ_a1',  array[a2, b1]),
      ('integ_x',   array[a1, a2, b1]),
      ('rm_b',      array[a1, a2]),
      ('ghost',     array[a1, a2, b1])) as x(who, forbidden)
  loop
    perform set_config('request.jwt.claim.sub', current_setting('t.' || r.who), true);
    for t in
      select c.relname from pg_class c
      where c.relnamespace = 'public'::regnamespace and c.relkind in ('r','v','p')
        and exists (select 1 from pg_attribute a where a.attrelid = c.oid and a.attname = 'hotel_id' and not a.attisdropped)
        and has_table_privilege('authenticated', c.oid, 'SELECT')
      order by 1
    loop
      execute format('select count(*) from public.%I where hotel_id = any($1)', t) into n using r.forbidden;
      if n <> 0 then raise exception 'ISOLATION: % voit % ligne(s) interdite(s) dans %', r.who, n, t; end if;
      checked := checked + 1;
    end loop;
    select count(*) into n from public.hotels where id = any(r.forbidden);
    if n <> 0 then raise exception 'ISOLATION: % voit un hôtel interdit', r.who; end if;
  end loop;
  if checked < 7 * 30 then raise exception 'matrice trop petite : % contrôles', checked; end if;
  raise notice 'matrice de lecture : % contrôles table × utilisateur', checked;
end $$;

-- 2. Ce que chacun voit bien dans son périmètre (sinon la matrice ci-dessus serait triviale).
do $$
declare
  a1 uuid := current_setting('t.a1')::uuid; a2 uuid := current_setting('t.a2')::uuid; b1 uuid := current_setting('t.b1')::uuid;
  n integer;
begin
  perform set_config('request.jwt.claim.sub', current_setting('t.rm_a'), true);
  select count(*) into n from public.daily_rate_intelligence where hotel_id in (a1, a2);
  if n <> 2 then raise exception 'rm_a devrait voir A1 et A2 (org entière) : %', n; end if;
  select count(*) into n from public.rm_decision_audit_logs where hotel_id in (a1, a2);
  if n <> 2 then raise exception 'rm_a devrait voir le journal de A1 et A2 : %', n; end if;

  perform set_config('request.jwt.claim.sub', current_setting('t.gm_a1'), true);
  select count(*) into n from public.daily_rate_intelligence where hotel_id = a1;
  if n <> 1 then raise exception 'gm_a1 devrait voir A1 : %', n; end if;
  select count(*) into n from public.event_impact_decision_audit_logs;
  if n <> 1 then raise exception 'gm_a1 doit voir le journal événementiel de A1 seulement : %', n; end if;

  perform set_config('request.jwt.claim.sub', current_setting('t.rm_b'), true);
  select count(*) into n from public.hotel_reservation_events where hotel_id = b1;
  if n <> 1 then raise exception 'rm_b devrait voir B1 : %', n; end if;

  perform set_config('request.jwt.claim.sub', current_setting('t.integ_a1'), true);
  select count(*) into n from public.hotels;
  if n <> 1 then raise exception 'integ_a1 doit voir exactement son hôtel : %', n; end if;
  -- Le compte d'intégration ne lit ni recommandations, ni journaux, ni réservations des humains,
  -- ni connexions fournisseurs, même sur son propre hôtel.
  select count(*) into n from public.daily_rate_intelligence; if n <> 0 then raise exception 'integ lit des recommandations'; end if;
  select count(*) into n from public.rm_decision_audit_logs; if n <> 0 then raise exception 'integ lit le journal RM'; end if;
  select count(*) into n from public.hotel_reservation_events; if n <> 0 then raise exception 'integ lit les réservations humaines'; end if;
  select count(*) into n from public.integration_connections; if n <> 0 then raise exception 'integ lit les connexions'; end if;
  select count(*) into n from public.data_ingestion_jobs; if n <> 0 then raise exception 'integ lit les jobs humains'; end if;
  -- Il lit les référentiels nécessaires au rapprochement des libellés.
  select count(*) into n from public.hotel_room_types where hotel_id = a1; if n <> 1 then raise exception 'integ doit lire les typologies'; end if;
  select count(*) into n from public.competitor_hotels where hotel_id = a1; if n <> 1 then raise exception 'integ doit lire les concurrents'; end if;
end $$;

-- 3. Écritures croisées : refusées entre organisations et pour les rôles en lecture.
do $$
declare
  a1 uuid := current_setting('t.a1')::uuid; b1 uuid := current_setting('t.b1')::uuid;
  o_a uuid := current_setting('t.o_a')::uuid; o_b uuid := current_setting('t.o_b')::uuid;
  failed boolean; n integer; rec_a uuid; job_a uuid;
begin
  -- rm_b contre l'hôtel A1.
  perform set_config('request.jwt.claim.sub', current_setting('t.rm_b'), true);
  failed := false;
  begin insert into public.competitor_hotels(organization_id, hotel_id, competitor_name) values (o_a, a1, 'Intrus');
  exception when insufficient_privilege then failed := true; end;
  if not failed then raise exception 'rm_b a écrit dans A1'; end if;
  -- Contournement par l'organisation : organization_id = B, hotel_id = A1 → clé étrangère composite.
  failed := false;
  begin insert into public.competitor_hotels(organization_id, hotel_id, competitor_name) values (o_b, a1, 'Intrus');
  exception when foreign_key_violation or insufficient_privilege then failed := true; end;
  if not failed then raise exception 'rm_b a rattaché une ligne de son org à A1'; end if;
  update public.daily_rate_intelligence set current_bar = 1 where hotel_id = a1;
  get diagnostics n = row_count; if n <> 0 then raise exception 'rm_b a modifié A1'; end if;
  delete from public.hotel_reservation_events where hotel_id = a1;
  get diagnostics n = row_count; if n <> 0 then raise exception 'rm_b a supprimé dans A1'; end if;

  reset role;
  select id into rec_a from public.daily_rate_intelligence where hotel_id = a1;
  select id into job_a from public.data_ingestion_jobs where hotel_id = a1;
  set local role authenticated;
  perform set_config('request.jwt.claim.sub', current_setting('t.rm_b'), true);
  failed := false;
  begin perform public.record_rm_decision(a1, rec_a, 'accept');
  exception when others then failed := true; end;
  if not failed then raise exception 'rm_b a décidé une recommandation de A1'; end if;
  failed := false;
  begin perform public.revert_ingestion_job(job_a, 'intrusion');
  exception when others then failed := true; end;
  if not failed then raise exception 'rm_b a annulé un import de A1'; end if;
  failed := false;
  begin perform public.update_hotel_coordinates(a1, 48.8, 2.3);
  exception when others then failed := true; end;
  if not failed then raise exception 'rm_b a modifié la fiche de A1'; end if;

  -- viewer_a1 et gm_a1 : lecture seule sur leur hôtel.
  foreach n in array array[1, 2] loop
    perform set_config('request.jwt.claim.sub', current_setting(case n when 1 then 't.viewer_a1' else 't.gm_a1' end), true);
    failed := false;
    begin insert into public.competitor_hotels(organization_id, hotel_id, competitor_name) values (o_a, a1, 'Ajout');
    exception when insufficient_privilege then failed := true; end;
    if not failed then raise exception 'un rôle en lecture a écrit dans A1'; end if;
    failed := false;
    begin perform public.record_rm_decision(a1, rec_a, 'accept');
    exception when others then failed := true; end;
    if not failed then raise exception 'un rôle en lecture a décidé'; end if;
  end loop;
end $$;

-- 4. Rôle integration : ingestion seulement, sur son hôtel, dans ses propres jobs.
do $$
declare
  a1 uuid := current_setting('t.a1')::uuid; a2 uuid := current_setting('t.a2')::uuid;
  o_a uuid := current_setting('t.o_a')::uuid; me uuid := current_setting('t.integ_a1')::uuid;
  failed boolean; n integer; j uuid; res jsonb; human_job uuid; rec_a uuid;
begin
  perform set_config('request.jwt.claim.sub', me::text, true);
  insert into public.data_ingestion_jobs(organization_id, hotel_id, source_system, job_type, status, created_by)
    values (o_a, a1, 'apaleo', 'n8n_import:market_demand', 'running', me) returning id into j;
  res := public.ingest_normalized_rows(j, 'market_demand', now() - interval '1 hour',
    '[{"stay_date":"2027-03-14","demand_index":82},{"stay_date":"2027-03-15","demand_index":64}]'::jsonb);
  if (res->>'inserted')::int <> 2 then raise exception 'ingestion integ : %', res; end if;
  update public.data_ingestion_jobs set status = 'completed', records_written = 2, finished_at = now() where id = j;
  get diagnostics n = row_count; if n <> 1 then raise exception 'integ ne peut pas clore son job'; end if;
  select count(*) into n from public.hotel_market_demand_observations where ingestion_job_id = j;
  if n <> 2 then raise exception 'integ doit relire ses propres lignes : %', n; end if;
  select count(*) into n from public.data_ingestion_jobs; if n <> 1 then raise exception 'integ doit voir son seul job : %', n; end if;

  -- Réservations : le libellé de typologie est rapproché (référentiel lisible).
  insert into public.data_ingestion_jobs(organization_id, hotel_id, source_system, job_type, status, created_by)
    values (o_a, a1, 'apaleo', 'api_import:reservations', 'running', me) returning id into j;
  res := public.ingest_normalized_rows(j, 'reservations', now() - interval '1 hour',
    '[{"reservation_key":"AP-1","external_reservation_id":"AP-1","status":"confirmed","arrival_date":"2027-03-14","departure_date":"2027-03-15","room_type_label":"DBL"}]'::jsonb);
  if (res->>'inserted')::int <> 1 then raise exception 'ingestion réservations integ : %', res; end if;
  select count(*) into n from public.hotel_reservation_events where ingestion_job_id = j and room_type_id is not null;
  if n <> 1 then raise exception 'typologie non rapprochée pour integ'; end if;

  -- Refus : autre hôtel, type de job humain, statut annulé, job d'un humain, revert, décision, réglages.
  failed := false;
  begin insert into public.data_ingestion_jobs(organization_id, hotel_id, source_system, job_type, status, created_by)
    values (o_a, a2, 'apaleo', 'api_import:market_demand', 'running', me);
  exception when insufficient_privilege then failed := true; end;
  if not failed then raise exception 'integ a créé un job sur A2'; end if;
  failed := false;
  begin insert into public.data_ingestion_jobs(organization_id, hotel_id, source_system, job_type, status, created_by)
    values (o_a, a1, 'topsys', 'file_import:reservations', 'running', me);
  exception when insufficient_privilege then failed := true; end;
  if not failed then raise exception 'integ a créé un job de type import fichier'; end if;
  failed := false;
  begin insert into public.data_ingestion_jobs(organization_id, hotel_id, source_system, job_type, status, created_by)
    values (o_a, a1, 'apaleo', 'api_import:market_demand', 'running', current_setting('t.rm_a')::uuid);
  exception when insufficient_privilege then failed := true; end;
  if not failed then raise exception 'integ a créé un job au nom d''un humain'; end if;
  failed := false;
  begin update public.data_ingestion_jobs set status = 'cancelled' where id = j;
  exception when insufficient_privilege then failed := true; end;
  if not failed then raise exception 'integ a annulé un job par mise à jour'; end if;
  failed := false;
  begin perform public.revert_ingestion_job(j, 'test');
  exception when others then failed := true; end;
  if not failed then raise exception 'integ a annulé un import (décision humaine)'; end if;

  reset role;
  insert into public.data_ingestion_jobs(organization_id, hotel_id, source_system, job_type, status, created_by)
    values (o_a, a1, 'topsys', 'manual_entry:market_demand', 'running', current_setting('t.rm_a')::uuid) returning id into human_job;
  select id into rec_a from public.daily_rate_intelligence where hotel_id = a1;
  set local role authenticated;
  perform set_config('request.jwt.claim.sub', me::text, true);
  failed := false;
  begin perform public.ingest_normalized_rows(human_job, 'market_demand', now(), '[{"stay_date":"2027-03-20","demand_index":10}]'::jsonb);
  exception when others then failed := sqlerrm in ('FORBIDDEN', 'JOB_NOT_FOUND'); end;
  if not failed then raise exception 'integ a écrit dans le job d''un humain'; end if;
  failed := false;
  begin perform public.record_rm_decision(a1, rec_a, 'accept');
  exception when others then failed := true; end;
  if not failed then raise exception 'integ a décidé une recommandation'; end if;
  failed := false;
  begin perform public.update_hotel_coordinates(a1, 48.8, 2.3);
  exception when others then failed := true; end;
  if not failed then raise exception 'integ a modifié la fiche hôtel'; end if;
  failed := false;
  begin insert into public.competitor_hotels(organization_id, hotel_id, competitor_name) values (o_a, a1, 'Ajout');
  exception when insufficient_privilege then failed := true; end;
  if not failed then raise exception 'integ a modifié le référentiel concurrent'; end if;
  -- Écriture directe hors RPC dans un job qui n'est pas le sien : refusée.
  failed := false;
  begin insert into public.hotel_market_demand_observations(organization_id, hotel_id, ingestion_job_id, stay_date, observed_at, source_system, demand_index)
    values (o_a, a1, human_job, date '2027-03-21', now(), 'apaleo', 50);
  exception when insufficient_privilege then failed := true; end;
  if not failed then raise exception 'integ a écrit dans un job humain par l''API de données'; end if;

  -- Compte d'intégration non rattaché : rien.
  perform set_config('request.jwt.claim.sub', current_setting('t.integ_x'), true);
  failed := false;
  begin insert into public.data_ingestion_jobs(organization_id, hotel_id, source_system, job_type, status, created_by)
    values (o_a, a1, 'apaleo', 'api_import:market_demand', 'running', current_setting('t.integ_x')::uuid);
  exception when insufficient_privilege then failed := true; end;
  if not failed then raise exception 'integ non rattaché a créé un job'; end if;
end $$;

-- 5. Journal et intégrité des décisions tarifaires.
do $$
declare
  a1 uuid := current_setting('t.a1')::uuid; o_a uuid := current_setting('t.o_a')::uuid;
  rm uuid := current_setting('t.rm_a')::uuid; rec uuid; failed boolean; n integer; v public.daily_rate_intelligence;
begin
  perform set_config('request.jwt.claim.sub', rm::text, true);
  select id into rec from public.daily_rate_intelligence where hotel_id = a1;
  -- Écriture directe d'une décision : refusée (pas de journal).
  failed := false;
  begin update public.daily_rate_intelligence set recommendation_status = 'accepted', approved_rate = 999 where id = rec;
  exception when insufficient_privilege then failed := true; end;
  if not failed then raise exception 'décision écrite sans record_rm_decision'; end if;
  failed := false;
  begin insert into public.daily_rate_intelligence(organization_id, hotel_id, stay_date, engine_version, current_bar, suggested_bar, recommendation_status, approved_rate)
    values (o_a, a1, date '2027-03-15', 'test_v1', 100, 120, 'accepted', 120);
  exception when insufficient_privilege then failed := true; end;
  if not failed then raise exception 'recommandation insérée déjà décidée'; end if;
  -- Journal falsifié au nom d'un autre utilisateur : refusé.
  failed := false;
  begin insert into public.rm_decision_audit_logs(organization_id, hotel_id, stay_date, action_type, actor_user_id)
    values (o_a, a1, date '2027-03-14', 'accept', current_setting('t.gm_a1')::uuid);
  exception when insufficient_privilege then failed := true; end;
  if not failed then raise exception 'journal falsifié accepté'; end if;
  -- Le journal est en ajout seul : ni modification, ni suppression (droit retiré).
  failed := false;
  begin update public.rm_decision_audit_logs set reason_text = 'x' where hotel_id = a1;
  exception when insufficient_privilege then failed := true; end;
  if not failed then raise exception 'journal modifiable'; end if;
  failed := false;
  begin delete from public.rm_decision_audit_logs where hotel_id = a1;
  exception when insufficient_privilege then failed := true; end;
  if not failed then raise exception 'journal supprimable'; end if;
end $$;

do $$
declare
  a1 uuid := current_setting('t.a1')::uuid; rm uuid := current_setting('t.rm_a')::uuid;
  rec uuid; failed boolean; n integer; v public.daily_rate_intelligence;
begin
  perform set_config('request.jwt.claim.sub', rm::text, true);
  select id into rec from public.daily_rate_intelligence where hotel_id = a1;
  -- Voie normale : décision + journal au nom de l'appelant.
  v := public.record_rm_decision(a1, rec, 'modify', 105, null, 'test', 'test');
  if v.recommendation_status <> 'modified' or v.approved_rate <> 105 then raise exception 'décision RPC : %', v.recommendation_status; end if;
  select count(*) into n from public.rm_decision_audit_logs where rate_intelligence_id = rec and actor_user_id = rm and action_type = 'modify';
  if n <> 1 then raise exception 'décision non journalisée'; end if;
  -- Une décision ne se réécrit ni ne se supprime.
  failed := false;
  begin update public.daily_rate_intelligence set approved_rate = 50 where id = rec;
  exception when insufficient_privilege then failed := true; end;
  if not failed then raise exception 'décision réécrite'; end if;
  failed := false;
  begin delete from public.daily_rate_intelligence where id = rec;
  exception when insufficient_privilege then failed := true; end;
  if not failed then raise exception 'décision supprimée'; end if;
end $$;

-- 6. Identifiants fournisseurs : référence de coffre seulement.
do $$
declare a1 uuid := current_setting('t.a1')::uuid; o_a uuid := current_setting('t.o_a')::uuid; failed boolean;
begin
  perform set_config('request.jwt.claim.sub', current_setting('t.rm_a'), true);
  insert into public.integration_connections(organization_id, hotel_id, provider, connection_name, credential_secret_ref)
    values (o_a, a1, 'other', 'Apaleo sandbox', 'vault:apaleo_a1_client');
  failed := false;
  begin insert into public.integration_connections(organization_id, hotel_id, provider, connection_name, credential_secret_ref)
    values (o_a, a1, 'other', 'Clé en clair', 'sk_live_51HxyzABCDEF');
  exception when check_violation then failed := true; end;
  if not failed then raise exception 'secret en clair accepté dans credential_secret_ref'; end if;
  failed := false;
  begin insert into public.integration_connections(organization_id, hotel_id, provider, connection_name, settings)
    values (o_a, a1, 'other', 'Réglages', '{"endpoint":"https://x","client_secret":"abc"}');
  exception when check_violation then failed := true; end;
  if not failed then raise exception 'secret en clair accepté dans settings'; end if;
end $$;

-- 7. Limitation de débit : 120 jobs en 10 minutes pour un compte d'intégration.
do $$
declare a1 uuid := current_setting('t.a1')::uuid; o_a uuid := current_setting('t.o_a')::uuid;
  me uuid := current_setting('t.integ_a1')::uuid; i integer; failed boolean := false; mine integer;
begin
  perform set_config('request.jwt.claim.sub', me::text, true);
  select count(*) into mine from public.data_ingestion_jobs;
  for i in 1 .. (120 - mine) loop
    insert into public.data_ingestion_jobs(organization_id, hotel_id, source_system, job_type, status, created_by)
      values (o_a, a1, 'apaleo', 'api_import:market_demand', 'running', me);
  end loop;
  begin
    insert into public.data_ingestion_jobs(organization_id, hotel_id, source_system, job_type, status, created_by)
      values (o_a, a1, 'apaleo', 'api_import:market_demand', 'running', me);
  exception when others then failed := sqlerrm = 'RATE_LIMITED'; end;
  if not failed then raise exception 'pas de limitation de débit au 121e job'; end if;
end $$;

-- 8. anon (clé publique seule, sans session) : aucun accès aux tables par hôtel.
reset role;
set local role anon;
do $$
declare t text; failed boolean; checked integer := 0;
begin
  for t in
    select c.relname from pg_class c
    where c.relnamespace = 'public'::regnamespace and c.relkind in ('r','v','p')
      and exists (select 1 from pg_attribute a where a.attrelid = c.oid and a.attname = 'hotel_id' and not a.attisdropped)
  loop
    failed := false;
    begin execute format('select 1 from public.%I limit 1', t);
    exception when insufficient_privilege then failed := true; end;
    if not failed then raise exception 'anon peut lire %', t; end if;
    checked := checked + 1;
  end loop;
  failed := false;
  begin perform public.ingest_normalized_rows(gen_random_uuid(), 'market_demand', now(), '[]'::jsonb);
  exception when insufficient_privilege then failed := true; end;
  if not failed then raise exception 'anon peut appeler ingest_normalized_rows'; end if;
  raise notice 'anon : % tables refusées', checked;
end $$;
reset role;

select 'MULTI_HOTEL_ISOLATION_OK';
rollback;
