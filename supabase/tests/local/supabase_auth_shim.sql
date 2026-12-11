-- Émulation minimale des primitives Supabase (rôles, schéma auth, auth.uid()) pour exécuter
-- les migrations et les tests SQL sur un PostgreSQL vierge (poste local ou CI).
-- NE PAS exécuter sur un projet Supabase : ces objets y existent déjà.
create extension if not exists pgcrypto;
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role nologin bypassrls; end if;
end $$;
create schema if not exists auth;
create table if not exists auth.users (id uuid primary key default gen_random_uuid(), email text);
-- Comme Supabase : sub lu dans request.jwt.claim.sub ou dans request.jwt.claims.
create or replace function auth.uid() returns uuid language sql stable as $$
  select coalesce(
    nullif(current_setting('request.jwt.claim.sub', true), ''),
    (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')
  )::uuid $$;
create or replace function auth.role() returns text language sql stable as $$ select current_user::text $$;
grant usage on schema auth to anon, authenticated, service_role;
grant execute on all functions in schema auth to anon, authenticated, service_role;
grant usage on schema public to anon, authenticated, service_role;
-- Comme Supabase : anon reçoit aussi par défaut les droits sur les objets de public. La RLS et les
-- révocations explicites des migrations doivent donc tenir face à anon (testé dans multi_hotel_isolation.sql).
alter default privileges in schema public grant select, insert, update, delete on tables to anon, authenticated, service_role;
alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;
