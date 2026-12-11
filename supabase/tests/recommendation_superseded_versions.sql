-- Tests de la migration 20261211190000 (expiration des propositions d'une autre version du moteur).
-- Base ISOLÉE, connexion propriétaire ; tout est annulé (ROLLBACK). Dernière ligne : SUPERSEDED_VERSIONS_OK.
begin;

do $$
declare
  v_org uuid; v_hotel uuid; v_rm uuid := gen_random_uuid(); v_room uuid; v_room2 uuid; v_bar uuid;
begin
  insert into auth.users(id, email) values (v_rm, 'rm-versions@test.invalid');
  insert into public.organizations(name, slug) values ('Org V', 'org-v-' || replace(gen_random_uuid()::text, '-', '')) returning id into v_org;
  insert into public.hotels(organization_id, name, city, country) values (v_org, 'Hôtel V (synthétique)', 'Paris', 'FR') returning id into v_hotel;
  insert into public.users(id, organization_id, email, role) values (v_rm, v_org, 'rm-versions@test.invalid', 'revenue_manager');
  insert into public.hotel_room_types(organization_id, hotel_id, code, name, rooms_count) values (v_org, v_hotel, 'DBL', 'Double', 10) returning id into v_room;
  insert into public.hotel_room_types(organization_id, hotel_id, code, name, rooms_count) values (v_org, v_hotel, 'SUI', 'Suite', 2) returning id into v_room2;
  insert into public.hotel_rate_plans(organization_id, hotel_id, code, name, is_public) values (v_org, v_hotel, 'BAR', 'Best Available', true) returning id into v_bar;
  perform set_config('t.rm', v_rm::text, true);
  perform set_config('t.org', v_org::text, true);
  perform set_config('t.hotel', v_hotel::text, true);
  perform set_config('t.room', v_room::text, true);
  perform set_config('t.room2', v_room2::text, true);
  perform set_config('t.bar', v_bar::text, true);
end $$;

set local role authenticated;

do $$
declare
  o uuid := current_setting('t.org')::uuid;
  h uuid := current_setting('t.hotel')::uuid;
  r uuid := current_setting('t.room')::uuid;
  r2 uuid := current_setting('t.room2')::uuid;
  b uuid := current_setting('t.bar')::uuid;
  v_old uuid; v_decided uuid; v_other_cell uuid; v_new uuid; n integer; v_status text;
begin
  perform set_config('request.jwt.claim.sub', current_setting('t.rm'), true);

  -- Ancienne version : une proposition décidée (historique) puis une en attente ; une autre cellule en attente.
  select id into v_decided from public.persist_rm_recommendation_v2(o,h,r,b,'2027-02-01','EUR',100,105,5,5,70,'eleve',80,2,1,2,3,null,null,'S','t','{}'::jsonb,80,'valid','{}'::jsonb,'pricing_v3_room_type');
  perform public.record_rm_decision(h, v_decided, 'accept');
  select id into v_old from public.persist_rm_recommendation_v2(o,h,r,b,'2027-02-01','EUR',105,110,5,4.76,72,'eleve',82,2,1,2,3,null,null,'S','t','{}'::jsonb,80,'valid','{}'::jsonb,'pricing_v3_room_type');
  select id into v_other_cell from public.persist_rm_recommendation_v2(o,h,r2,b,'2027-02-01','EUR',300,300,0,0,50,'normal',50,1,0,0,0,null,null,'S','t','{}'::jsonb,80,'valid','{}'::jsonb,'pricing_v3_room_type');

  -- Nouvelle version sur la première cellule.
  select id into v_new from public.persist_rm_recommendation_v2(o,h,r,b,'2027-02-01','EUR',105,112,7,6.67,75,'eleve',85,1,1,2,3,null,null,'S','t','{}'::jsonb,80,'valid','{}'::jsonb,'pricing_v3_1_room_type');
  if v_new = v_old then raise exception 'V1 la nouvelle version a écrasé l''ancienne ligne'; end if;
  select recommendation_status into v_status from public.daily_rate_intelligence where id = v_old;
  if v_status <> 'expired' then raise exception 'V1 ancienne proposition non expirée (%)', v_status; end if;
  select recommendation_status into v_status from public.daily_rate_intelligence where id = v_decided;
  if v_status <> 'accepted' then raise exception 'V2 décision passée modifiée (%)', v_status; end if;
  select recommendation_status into v_status from public.daily_rate_intelligence where id = v_other_cell;
  if v_status <> 'pending' then raise exception 'V3 une autre cellule a été expirée'; end if;
  select count(*) into n from public.daily_rate_intelligence where hotel_id = h and room_type_id = r and stay_date = '2027-02-01' and recommendation_status = 'pending';
  if n <> 1 then raise exception 'V4 une seule proposition en attente attendue (%)', n; end if;

  -- Régénération avec la même version : idempotente, rien d'expiré.
  if (select id from public.persist_rm_recommendation_v2(o,h,r,b,'2027-02-01','EUR',105,113,8,7.62,76,'eleve',86,1,1,2,3,null,null,'S','t','{}'::jsonb,80,'valid','{}'::jsonb,'pricing_v3_1_room_type')) <> v_new then
    raise exception 'V5 régénération même version non idempotente';
  end if;
end $$;

select 'SUPERSEDED_VERSIONS_OK';
rollback;
