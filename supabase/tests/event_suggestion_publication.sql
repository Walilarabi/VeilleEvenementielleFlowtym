-- Tests de la migration 20261211213000 (publication d'une proposition d'événement sourcée).
-- Base ISOLÉE uniquement. Tout est créé dans une transaction puis annulé (ROLLBACK).
-- Chaque échec lève une exception ; la dernière ligne affiche EVENT_SUGGESTION_PUBLICATION_OK.
-- Données SYNTHÉTIQUES (« Salon fictif », lieux fictifs).
begin;

do $$
declare
  v_org uuid; v_hotel uuid;
  v_rm uuid := gen_random_uuid(); v_admin uuid := gen_random_uuid();
  v_proposal jsonb;
begin
  insert into auth.users(id, email) values (v_rm, 'rm@test.invalid'), (v_admin, 'sa@test.invalid');
  insert into public.organizations(name, slug) values ('Org', 'org-' || replace(gen_random_uuid()::text, '-', '')) returning id into v_org;
  insert into public.hotels(organization_id, name, city, country) values (v_org, 'Hôtel synthétique', 'Paris', 'FR') returning id into v_hotel;
  insert into public.users(id, organization_id, email, role) values
    (v_rm, v_org, 'rm@test.invalid', 'revenue_manager'),
    (v_admin, v_org, 'sa@test.invalid', 'super_admin');
  v_proposal := jsonb_build_object(
    'title', 'Salon fictif', 'normalized_title', 'salon fictif', 'subtitle', null, 'category', 'salons_foires',
    'city', 'Paris', 'country_code', 'FR', 'start_date', '2027-03-15', 'end_date', '2027-03-18', 'dates_confirmed', true,
    'status', 'confirmed', 'expected_attendance', 12000, 'international_ratio_pct', null, 'recurrence_frequency', 'annual',
    'official_url', 'https://organisateur.example.org', 'discovered_with_ai', false,
    'venue', jsonb_build_object('venue_id', null, 'name', 'Lieu fictif', 'venue_type', 'parc_expositions', 'latitude', 48.83, 'longitude', 2.29, 'capacity', 20000),
    'evidence', jsonb_build_array(jsonb_build_object('source_name', 'Organisateur fictif', 'source_url', 'https://organisateur.example.org/salon',
      'evidence_type', 'official_organizer', 'trust_score', 90, 'verified_at', '2026-12-10T09:00:00Z', 'excerpt', 'Du 15 au 18 mars 2027')));
  perform set_config('t.rm', v_rm::text, true);
  perform set_config('t.admin', v_admin::text, true);
  perform set_config('t.hotel', v_hotel::text, true);
  perform set_config('t.org', v_org::text, true);
  perform set_config('t.proposal', v_proposal::text, true);
end $$;

set local role authenticated;

do $$
declare
  h uuid := current_setting('t.hotel')::uuid;
  o uuid := current_setting('t.org')::uuid;
  p jsonb := current_setting('t.proposal')::jsonb;
  s1 uuid; s2 uuid; s3 uuid; r record; r2 record; failed boolean; n integer; v_status text;
begin
  -- 1. Le revenue manager propose (RLS tenant) mais ne peut pas publier au catalogue partagé.
  perform set_config('request.jwt.claim.sub', current_setting('t.rm'), true);
  insert into public.event_suggestions(organization_id, hotel_id, proposed_event, source_url, review_status)
    values (o, h, p, 'https://organisateur.example.org/salon', 'pending') returning id into s1;
  failed := false;
  begin
    perform * from public.publish_event_suggestion(s1);
  exception when insufficient_privilege then failed := true;
  end;
  if not failed then raise exception 'un revenue manager a publié au catalogue partagé'; end if;
  failed := false;
  begin
    insert into public.events(title, normalized_title, category, city, country_code) values ('x', 'x', 'autre', 'Paris', 'FR');
  exception when insufficient_privilege then failed := true;
  end;
  if not failed then raise exception 'insertion directe au catalogue autorisée pour un revenue manager'; end if;

  -- 2. Le super-administrateur publie : lieu vérifié, événement, occurrence confirmée, preuve, proposition approuvée.
  perform set_config('request.jwt.claim.sub', current_setting('t.admin'), true);
  select * into r from public.publish_event_suggestion(s1);
  if r.occurrence_id is null or r.reused_event then raise exception 'publication incomplète'; end if;
  select date_status into v_status from public.event_occurrences where id = r.occurrence_id;
  if v_status <> 'confirmed' then raise exception 'occurrence non confirmée : %', v_status; end if;
  select count(*) into n from public.venues where id = r.venue_id and verification_status = 'verified' and latitude = 48.83;
  if n <> 1 then raise exception 'lieu non créé ou non vérifié'; end if;
  select count(*) into n from public.event_evidence where event_id = r.event_id and occurrence_id = r.occurrence_id and trust_score = 90 and verified_at is not null;
  if n <> 1 then raise exception 'preuve non recopiée'; end if;
  select review_status into v_status from public.event_suggestions where id = s1;
  if v_status <> 'approved' then raise exception 'proposition non approuvée'; end if;

  -- 3. Double publication refusée.
  failed := false;
  begin perform * from public.publish_event_suggestion(s1);
  exception when object_not_in_prerequisite_state then failed := true; end;
  if not failed then raise exception 'proposition publiée deux fois'; end if;

  -- 4. Édition suivante du même salon : événement et lieu réutilisés, nouvelle occurrence ; dates provisoires = tentative.
  perform set_config('request.jwt.claim.sub', current_setting('t.rm'), true);
  insert into public.event_suggestions(organization_id, hotel_id, proposed_event, source_url, review_status)
    values (o, h, p || jsonb_build_object('start_date', '2028-03-13', 'end_date', '2028-03-16', 'dates_confirmed', false), 'https://organisateur.example.org/salon', 'pending')
    returning id into s2;
  perform set_config('request.jwt.claim.sub', current_setting('t.admin'), true);
  select * into r2 from public.publish_event_suggestion(s2);
  if not r2.reused_event or r2.event_id <> r.event_id or r2.venue_id <> r.venue_id then raise exception 'doublon d''événement ou de lieu créé'; end if;
  select date_status into v_status from public.event_occurrences where id = r2.occurrence_id;
  if v_status <> 'tentative' then raise exception 'dates provisoires publiées comme confirmées'; end if;

  -- 5. Proposition sans preuve : refusée même par le super-administrateur.
  insert into public.event_suggestions(organization_id, hotel_id, proposed_event, review_status)
    values (o, h, p - 'evidence', 'pending') returning id into s3;
  failed := false;
  begin perform * from public.publish_event_suggestion(s3);
  exception when invalid_parameter_value then failed := true; end;
  if not failed then raise exception 'proposition sans preuve publiée'; end if;
end $$;

reset role;
select 'EVENT_SUGGESTION_PUBLICATION_OK';
rollback;
