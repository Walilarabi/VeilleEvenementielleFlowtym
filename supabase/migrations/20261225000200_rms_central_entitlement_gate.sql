begin;
-- Snapshot only pre-existing, unmapped hotels. This is not a new permission grant;
-- all pre-existing permissive RLS policies remain necessary.
create table rms_control_private.legacy_hotels (
  hotel_id uuid primary key references public.hotels(id) on delete cascade,
  organization_id uuid not null references public.organizations(id) on delete restrict
);
alter table rms_control_private.legacy_hotels enable row level security;
revoke all on rms_control_private.legacy_hotels from public, anon, authenticated;
insert into rms_control_private.legacy_hotels(hotel_id,organization_id)
select id,organization_id from public.hotels h
where not exists(select 1 from rms_control_private.hotel_links l where l.rms_hotel_id=h.id)
on conflict do nothing;
create table rms_control_private.hotel_entitlements (
  central_hotel_id uuid primary key references rms_control_private.hotel_links(central_hotel_id) on delete restrict,
  revision bigint not null check(revision>0), verified boolean not null, enabled boolean not null,
  updated_at timestamptz not null default now(), check(not enabled or verified)
);
alter table rms_control_private.hotel_entitlements enable row level security;
revoke all on rms_control_private.hotel_entitlements from public, anon, authenticated;
create or replace function rms_control_private.hotel_scope_allowed(p_hotel_id uuid, p_organization_id uuid default null)
returns boolean language sql stable security definer set search_path='' as $$
 select exists(
 select 1 from public.hotels h join public.users u on u.id=auth.uid()
 where h.id=p_hotel_id and (p_organization_id is null or h.organization_id=p_organization_id)
 and (u.role='super_admin' or (u.organization_id=h.organization_id and
     (u.role in ('admin','revenue_manager') or exists(select 1 from public.hotel_memberships m
       where m.hotel_id=h.id and m.organization_id=h.organization_id and m.user_id=u.id))))
 and (
   (not exists(select 1 from rms_control_private.hotel_links l where l.rms_hotel_id=h.id)
    and exists(select 1 from rms_control_private.legacy_hotels a where a.hotel_id=h.id and a.organization_id=h.organization_id))
   or exists(select 1 from rms_control_private.hotel_links l
      join rms_control_private.organization_links o on o.central_organization_id=l.central_organization_id
      join rms_control_private.hotel_entitlements e on e.central_hotel_id=l.central_hotel_id
      where l.rms_hotel_id=h.id and o.rms_organization_id=h.organization_id and e.verified and e.enabled)
 )
 );
$$;
revoke all on function rms_control_private.hotel_scope_allowed(uuid,uuid) from public, anon;
grant usage on schema rms_control_private to authenticated;
grant execute on function rms_control_private.hotel_scope_allowed(uuid,uuid) to authenticated;
-- Restrictive policies are conjunctive with every existing permissive policy.
-- Do not create a permissive policy, and fail if audited tenant table lost RLS.
do $$ declare t record; expression text; begin
 for t in
 select c.relname as table_name,
 exists(select 1 from pg_attribute a where a.attrelid=c.oid and a.attname='organization_id' and not a.attisdropped) as has_org,
 c.relrowsecurity
 from pg_class c join pg_namespace n on n.oid=c.relnamespace
 where n.nspname='public' and c.relkind in ('r','p')
 and (c.relname='hotels' or exists(select 1 from pg_attribute a where a.attrelid=c.oid and a.attname='hotel_id' and not a.attisdropped))
 loop
   if not t.relrowsecurity then raise exception 'RLS missing for tenant table %',t.table_name; end if;
   expression := case when t.table_name='hotels' then 'rms_control_private.hotel_scope_allowed(id,organization_id)'
     when t.has_org then '(organization_id is not null and rms_control_private.hotel_scope_allowed(hotel_id,organization_id))'
     else 'rms_control_private.hotel_scope_allowed(hotel_id,null::uuid)' end;
   execute format('create policy central_rms_scope on public.%I as restrictive for all to authenticated using (%s) with check (%s)', t.table_name, expression, expression);
   execute format('create policy central_rms_anonymous_deny on public.%I as restrictive for all to anon using (false) with check (false)', t.table_name);
 end loop;
end $$;
-- Service-role authority only; central validated entitlement events must carry a monotonic revision.
create or replace function public.flowtym_rms_set_entitlement(p_central_organization_id uuid,p_central_hotel_id uuid,
 p_revision bigint,p_verified boolean,p_enabled boolean) returns jsonb language plpgsql security definer set search_path='' as $$
declare v_hotel uuid; v_revision bigint; v_verified boolean; v_enabled boolean;
begin
 if p_revision is null or p_revision<=0 or p_verified is null or p_enabled is null or (p_enabled and not p_verified)
 then raise exception 'Invalid entitlement event' using errcode='22023'; end if;
 select l.rms_hotel_id into v_hotel from rms_control_private.hotel_links l
 join rms_control_private.organization_links o using (central_organization_id)
 join public.hotels h on h.id=l.rms_hotel_id and h.organization_id=o.rms_organization_id
 where l.central_hotel_id=p_central_hotel_id and l.central_organization_id=p_central_organization_id for update of l;
 if not found then raise exception 'Unverified hotel mapping' using errcode='22023'; end if;
 select e.revision,e.verified,e.enabled into v_revision,v_verified,v_enabled from rms_control_private.hotel_entitlements e
 where e.central_hotel_id=p_central_hotel_id;
 if found and (p_revision<v_revision or (p_revision=v_revision and (p_verified is distinct from v_verified or p_enabled is distinct from v_enabled)))
 then raise exception 'Stale or conflicting entitlement event' using errcode='22023'; end if;
 if v_revision is null or p_revision>v_revision then
 insert into rms_control_private.hotel_entitlements(central_hotel_id,revision,verified,enabled)
 values(p_central_hotel_id,p_revision,p_verified,p_enabled)
 on conflict (central_hotel_id) do update set revision=excluded.revision,verified=excluded.verified,enabled=excluded.enabled,updated_at=now();
 end if;
 return public.flowtym_rms_hotel_link_status(p_central_organization_id,p_central_hotel_id);
end $$;
revoke all on function public.flowtym_rms_set_entitlement(uuid,uuid,bigint,boolean,boolean) from public,anon,authenticated;
grant execute on function public.flowtym_rms_set_entitlement(uuid,uuid,bigint,boolean,boolean) to service_role;
create or replace function public.flowtym_rms_hotel_link_status(p_central_organization_id uuid,p_central_hotel_id uuid)
returns jsonb language sql stable security definer set search_path='' as $$
 select coalesce((select jsonb_build_object('central_hotel_id',l.central_hotel_id,'rms_hotel_id',l.rms_hotel_id,
 'state',case when h.organization_id<>o.rms_organization_id then 'mapping_invalid' when e.enabled and e.verified then 'verified_enabled'
 when e.verified then 'verified_disabled' else 'mapped_unverified' end,
 'enabled',coalesce(h.organization_id=o.rms_organization_id and e.verified and e.enabled,false),'revision',e.revision)
 from rms_control_private.hotel_links l join rms_control_private.organization_links o using(central_organization_id)
 join public.hotels h on h.id=l.rms_hotel_id left join rms_control_private.hotel_entitlements e using(central_hotel_id)
 where l.central_organization_id=p_central_organization_id and l.central_hotel_id=p_central_hotel_id),
 jsonb_build_object('central_hotel_id',p_central_hotel_id,'state','unmapped','enabled',false,'revision',null));
$$;
revoke all on function public.flowtym_rms_hotel_link_status(uuid,uuid) from public,anon,authenticated;
grant execute on function public.flowtym_rms_hotel_link_status(uuid,uuid) to service_role;
create or replace function public.flowtym_rms_register_hotel_link(
  p_central_organization_id uuid,
  p_central_hotel_id uuid,
  p_rms_organization_id uuid,
  p_rms_hotel_id uuid
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_org uuid; v_hotel uuid; v_existing_org uuid;
begin
  if p_central_organization_id is null or p_central_hotel_id is null or
     p_rms_organization_id is null or p_rms_hotel_id is null
  then raise exception 'Missing mapping identifiers' using errcode = '22023'; end if;
  select h.organization_id into v_org from public.hotels h where h.id = p_rms_hotel_id for share;
  if not found or v_org is distinct from p_rms_organization_id
  then raise exception 'RMS hotel organization mismatch' using errcode = '22023'; end if;
  insert into rms_control_private.organization_links(central_organization_id,rms_organization_id)
    values(p_central_organization_id,p_rms_organization_id) on conflict (central_organization_id) do nothing;
  select o.rms_organization_id into v_org from rms_control_private.organization_links o
    where o.central_organization_id=p_central_organization_id for share;
  if v_org is distinct from p_rms_organization_id
  then raise exception 'Central organization already mapped differently' using errcode = '23505'; end if;
  insert into rms_control_private.hotel_links(central_hotel_id,central_organization_id,rms_hotel_id)
    values(p_central_hotel_id,p_central_organization_id,p_rms_hotel_id) on conflict (central_hotel_id) do nothing;
  select h.rms_hotel_id,h.central_organization_id into v_hotel,v_existing_org from rms_control_private.hotel_links h
    where h.central_hotel_id=p_central_hotel_id for share;
  if v_hotel is distinct from p_rms_hotel_id or v_existing_org is distinct from p_central_organization_id
  then raise exception 'Central hotel already mapped differently' using errcode = '23505'; end if;
  return public.flowtym_rms_hotel_link_status(p_central_organization_id,p_central_hotel_id);
end; $$;
revoke all on function public.flowtym_rms_register_hotel_link(uuid,uuid,uuid,uuid) from public, anon, authenticated;
grant execute on function public.flowtym_rms_register_hotel_link(uuid,uuid,uuid,uuid) to service_role;


CREATE OR REPLACE FUNCTION public.update_hotel_coordinates(p_hotel_id uuid, p_lat double precision, p_lng double precision)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_user_id uuid := auth.uid();
  v_hotel_org uuid;
  v_before jsonb;
  v_after jsonb;
begin
  if v_user_id is null then
    raise exception 'AUTH_REQUIRED';
  end if;

  if (p_lat is null) <> (p_lng is null) then
    raise exception 'LAT_LNG_MUST_BE_SET_TOGETHER';
  end if;
  if p_lat is not null and (p_lat < -90 or p_lat > 90) then
    raise exception 'LATITUDE_OUT_OF_RANGE';
  end if;
  if p_lng is not null and (p_lng < -180 or p_lng > 180) then
    raise exception 'LONGITUDE_OUT_OF_RANGE';
  end if;

  select h.organization_id, jsonb_build_object('lat', h.lat, 'lng', h.lng)
    into v_hotel_org, v_before
    from public.hotels h
   where h.id = p_hotel_id;

  if v_hotel_org is null then
    raise exception 'HOTEL_NOT_FOUND';
  end if;
  if not rms_control_private.hotel_scope_allowed(p_hotel_id, v_hotel_org) or not flowtym_private.can_manage_hotel(p_hotel_id, v_hotel_org) then
    raise exception 'HOTEL_SCOPE_FORBIDDEN';
  end if;

  update public.hotels
     set lat = p_lat,
         lng = p_lng,
         updated_at = now()
   where id = p_hotel_id;

  v_after := jsonb_build_object('lat', p_lat, 'lng', p_lng);

  insert into public.hotel_settings_audit_logs (
    organization_id, hotel_id, actor_user_id, action_type, entity_type,
    before_state, after_state, reason_text
  ) values (
    v_hotel_org, p_hotel_id, v_user_id, 'hotel_coordinates_updated', 'hotel',
    v_before, v_after, 'Coordonnées GPS modifiées depuis les paramètres RMS.'
  );

  return jsonb_build_object('hotel_id', p_hotel_id, 'lat', p_lat, 'lng', p_lng);
end;
$function$
;
revoke all on function public.update_hotel_coordinates(uuid,double precision,double precision) from public,anon;
grant execute on function public.update_hotel_coordinates(uuid,double precision,double precision) to authenticated;
commit;