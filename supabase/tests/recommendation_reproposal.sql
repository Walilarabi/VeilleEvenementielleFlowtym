-- Tests de la migration 20261211150000 (nouvelle proposition après décision).
-- À exécuter avec une connexion propriétaire, sur une base ISOLÉE. Tout est annulé (ROLLBACK).
-- La dernière ligne affiche RECOMMENDATION_REPROPOSAL_OK.
begin;

do $$
declare
  v_org uuid; v_hotel uuid; v_rm uuid := gen_random_uuid(); v_room uuid; v_bar uuid;
begin
  insert into auth.users(id, email) values (v_rm, 'rm-repro@test.invalid');
  insert into public.organizations(name, slug) values ('Org R', 'org-r-' || replace(gen_random_uuid()::text, '-', '')) returning id into v_org;
  insert into public.hotels(organization_id, name, city, country) values (v_org, 'Hôtel R', 'Paris', 'FR') returning id into v_hotel;
  insert into public.users(id, organization_id, email, role) values (v_rm, v_org, 'rm-repro@test.invalid', 'revenue_manager');
  insert into public.hotel_room_types(organization_id, hotel_id, code, name, rooms_count) values (v_org, v_hotel, 'DBL', 'Double', 10) returning id into v_room;
  insert into public.hotel_rate_plans(organization_id, hotel_id, code, name, is_public) values (v_org, v_hotel, 'BAR', 'Best Available', true) returning id into v_bar;
  perform set_config('t.rm', v_rm::text, true);
  perform set_config('t.org', v_org::text, true);
  perform set_config('t.hotel', v_hotel::text, true);
  perform set_config('t.room', v_room::text, true);
  perform set_config('t.bar', v_bar::text, true);
end $$;

set local role authenticated;

do $$
declare
  o uuid := current_setting('t.org')::uuid;
  h uuid := current_setting('t.hotel')::uuid;
  r uuid := current_setting('t.room')::uuid;
  b uuid := current_setting('t.bar')::uuid;
  v_first uuid; v_again uuid; v_second uuid; n integer; v_status text;
begin
  perform set_config('request.jwt.claim.sub', current_setting('t.rm'), true);

  select id into v_first from public.persist_rm_recommendation_v2(o,h,r,b,'2027-01-15','EUR',100,105,5,5,70,'eleve',80,2,1,2,3,null,null,'PRICING_V2_HIGH','t','{}'::jsonb,80,'valid','{}'::jsonb,'pricing_v3_room_type');
  -- Régénération avant décision : même ligne mise à jour (idempotence).
  select id into v_again from public.persist_rm_recommendation_v2(o,h,r,b,'2027-01-15','EUR',100,108,8,8,75,'eleve',82,2,1,2,3,null,null,'PRICING_V2_HIGH','t','{}'::jsonb,80,'valid','{}'::jsonb,'pricing_v3_room_type');
  if v_again <> v_first then raise exception 'R1 la régénération doit mettre à jour la proposition en attente'; end if;
  select count(*) into n from public.daily_rate_intelligence where hotel_id=h and stay_date='2027-01-15';
  if n <> 1 then raise exception 'R1 doublon en attente (%)', n; end if;

  perform public.record_rm_decision(h, v_first, 'accept');
  select recommendation_status into v_status from public.daily_rate_intelligence where id=v_first;
  if v_status <> 'accepted' then raise exception 'R2 décision non enregistrée'; end if;

  -- Après décision : nouvelle proposition possible (avant la migration : exception 55000).
  select id into v_second from public.persist_rm_recommendation_v2(o,h,r,b,'2027-01-15','EUR',105,110,5,4.76,78,'eleve',85,1,1,2,3,null,null,'PRICING_V2_HIGH','t','{}'::jsonb,80,'valid','{}'::jsonb,'pricing_v3_room_type');
  if v_second = v_first then raise exception 'R3 la décision passée a été écrasée'; end if;
  select recommendation_status into v_status from public.daily_rate_intelligence where id=v_first;
  if v_status <> 'accepted' then raise exception 'R3 historique de décision modifié'; end if;
  select count(*) into n from public.daily_rate_intelligence where hotel_id=h and stay_date='2027-01-15' and recommendation_status='pending';
  if n <> 1 then raise exception 'R3 une seule proposition en attente attendue (%)', n; end if;
end $$;

-- Contre-test : un second insert direct en attente pour la même cellule est refusé par l'index partiel.
reset role;
do $$
declare failed boolean := false;
begin
  begin
    insert into public.daily_rate_intelligence(organization_id,hotel_id,room_type_id,rate_plan_id,stay_date,currency,current_bar,suggested_bar,engine_version,recommendation_status)
    values (current_setting('t.org')::uuid,current_setting('t.hotel')::uuid,current_setting('t.room')::uuid,current_setting('t.bar')::uuid,'2027-01-15','EUR',105,111,'pricing_v3_room_type','pending');
  exception when unique_violation then failed := true;
  end;
  if not failed then raise exception 'R4 deux propositions en attente acceptées pour une même cellule'; end if;
end $$;

select 'RECOMMENDATION_REPROPOSAL_OK';
rollback;
