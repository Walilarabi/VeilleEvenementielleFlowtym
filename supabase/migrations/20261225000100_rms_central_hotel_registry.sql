-- Central control-plane registry only. No hotels or users are created or changed.
-- Do not advertise RMS as enabled from this mapping alone.
begin;
create schema if not exists rms_control_private;
revoke all on schema rms_control_private from public, anon, authenticated;
grant usage on schema rms_control_private to service_role;
create table if not exists rms_control_private.organization_links (
  central_organization_id uuid primary key,
  rms_organization_id uuid not null unique references public.organizations(id) on delete restrict,
  linked_at timestamptz not null default now()
);
create table if not exists rms_control_private.hotel_links (
  central_hotel_id uuid primary key,
  central_organization_id uuid not null references rms_control_private.organization_links(central_organization_id) on delete restrict,
  rms_hotel_id uuid not null unique references public.hotels(id) on delete restrict,
  linked_at timestamptz not null default now()
);
alter table rms_control_private.organization_links enable row level security;
alter table rms_control_private.hotel_links enable row level security;
revoke all on all tables in schema rms_control_private from public, anon, authenticated;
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
  return jsonb_build_object('central_hotel_id',p_central_hotel_id,'rms_hotel_id',v_hotel,'state','mapped_unverified','enabled',false);
end; $$;
revoke all on function public.flowtym_rms_register_hotel_link(uuid,uuid,uuid,uuid) from public, anon, authenticated;
grant execute on function public.flowtym_rms_register_hotel_link(uuid,uuid,uuid,uuid) to service_role;

create or replace function public.flowtym_rms_hotel_link_status(p_central_organization_id uuid,p_central_hotel_id uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce((select jsonb_build_object('central_hotel_id',l.central_hotel_id,'rms_hotel_id',l.rms_hotel_id,
    'state',case when h.organization_id = o.rms_organization_id then 'mapped_unverified' else 'mapping_invalid' end,
    'enabled',false)
    from rms_control_private.hotel_links l join rms_control_private.organization_links o using (central_organization_id)
    join public.hotels h on h.id=l.rms_hotel_id
    where l.central_hotel_id=p_central_hotel_id and l.central_organization_id=p_central_organization_id),
    jsonb_build_object('central_hotel_id',p_central_hotel_id,'state','unmapped','enabled',false));
$$;
revoke all on function public.flowtym_rms_hotel_link_status(uuid,uuid) from public, anon, authenticated;
grant execute on function public.flowtym_rms_hotel_link_status(uuid,uuid) to service_role;
commit;