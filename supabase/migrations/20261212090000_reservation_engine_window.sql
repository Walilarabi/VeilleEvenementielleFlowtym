-- Fenêtre compacte des réservations importées pour le moteur et les indicateurs.
--
-- Problème corrigé : chaque export complet (D-EDGE, PMS) réinsère une observation par
-- réservation, même inchangée. Le volume croît en réservations × exports ; la lecture
-- PostgREST côté Edge Function était en plus plafonnée à 1 000 lignes par le réglage
-- « Max rows » de Supabase, sans erreur (troncature silencieuse).
--
-- Cette fonction renvoie une seule valeur jsonb (non soumise au plafond de lignes) qui
-- contient exactement ce qu'il faut pour reconstituer le carnet à l'identique :
--   baseline     : pour chaque réservation qui touche la période, son état juste avant
--                  p_since (dernière observation strictement antérieure) ;
--   changes      : les observations de [p_since, p_as_of] qui modifient l'état de la
--                  réservation (les réobservations identiques sont omises) ;
--   exports      : par source et par date d'export de [p_since, p_as_of], la couverture
--                  de l'export (première arrivée, dernier départ, toutes réservations
--                  de l'export) et son nombre de lignes ;
--   source_stats : par source, nombre d'exports et dernière date d'export (toutes dates
--                  jusqu'à p_as_of) parmi les réservations qui touchent la période ;
--   counts       : effectifs pour contrôle d'intégrité côté appelant.
--
-- Une réservation « touche la période » si l'une de ses observations (jusqu'à p_as_of)
-- a un séjour qui chevauche [p_start, p_end]. Toutes ses observations sont alors prises,
-- y compris celles d'après un déplacement hors période (sinon elle restait comptée à
-- ses anciennes dates : réservation fantôme).
--
-- p_since null = tout l'historique (baseline vide).
-- security invoker : la RLS de hotel_reservation_events s'applique à l'appelant.
-- Additive : aucune table modifiée, un index ajouté.

create index if not exists hotel_reservation_events_export_idx
  on public.hotel_reservation_events (hotel_id, source_system, observed_at);

create or replace function public.reservation_events_engine_window(
  p_hotel_id uuid,
  p_start date,
  p_end date,
  p_as_of timestamptz,
  p_since timestamptz default null
) returns jsonb
language sql
stable
security invoker
set search_path = public, pg_temp
as $$
  with keys as (
    select distinct e.source_system, e.reservation_key
    from public.hotel_reservation_events e
    where e.hotel_id = p_hotel_id
      and e.observed_at <= p_as_of
      and e.arrival_date <= p_end
      and e.departure_date > p_start
  ),
  obs as (
    -- Une seule fenêtre (un seul tri) : changement par rapport à l'observation précédente de
    -- la même réservation, et observation suivante pour repérer l'état juste avant p_since.
    select e.source_system, e.reservation_key, e.external_reservation_id, e.channel_reference, e.status,
      e.booked_at, e.source_updated_at, e.cancelled_at, e.arrival_date, e.departure_date, e.rooms_count,
      e.room_type_id, e.room_revenue, e.revenue_basis, e.currency, e.channel, e.segment, e.observed_at, e.created_at,
      (e.external_reservation_id, e.channel_reference, e.status, e.booked_at, e.source_updated_at, e.cancelled_at,
       e.arrival_date, e.departure_date, e.rooms_count, e.room_type_id, e.room_revenue, e.revenue_basis,
       e.currency, e.channel, e.segment)
        is distinct from
      lag((e.external_reservation_id, e.channel_reference, e.status, e.booked_at, e.source_updated_at, e.cancelled_at,
           e.arrival_date, e.departure_date, e.rooms_count, e.room_type_id, e.room_revenue, e.revenue_basis,
           e.currency, e.channel, e.segment)) over w as changed,
      lead(e.observed_at) over w as next_observed_at
    from public.hotel_reservation_events e
    join keys k on k.source_system = e.source_system and k.reservation_key = e.reservation_key
    where e.hotel_id = p_hotel_id and e.observed_at <= p_as_of
    window w as (partition by e.source_system, e.reservation_key order by e.observed_at)
  ),
  baseline as (
    select * from obs
    where p_since is not null and observed_at < p_since
      and (next_observed_at is null or next_observed_at >= p_since)
  ),
  changes as (
    select * from obs
    where (p_since is null or observed_at >= p_since) and changed
  ),
  exports as (
    select e.source_system, e.observed_at, min(e.arrival_date) as coverage_start,
      max(e.departure_date) as coverage_end, count(*) as rows
    from public.hotel_reservation_events e
    where e.hotel_id = p_hotel_id and e.observed_at <= p_as_of
      and (p_since is null or e.observed_at >= p_since)
    group by e.source_system, e.observed_at
  ),
  source_stats as (
    select source_system, count(*) as exports, max(observed_at) as last_observed_at
    from (select distinct source_system, observed_at from obs) d
    group by source_system
  )
  select jsonb_build_object(
    'baseline', coalesce((select jsonb_agg(to_jsonb(b) - 'changed' - 'next_observed_at') from baseline b), '[]'::jsonb),
    'changes', coalesce((select jsonb_agg(to_jsonb(c) - 'changed' - 'next_observed_at') from changes c), '[]'::jsonb),
    'exports', coalesce((select jsonb_agg(to_jsonb(x) order by x.source_system, x.observed_at) from exports x), '[]'::jsonb),
    'source_stats', coalesce((select jsonb_agg(to_jsonb(s) order by s.source_system) from source_stats s), '[]'::jsonb),
    'counts', jsonb_build_object(
      'keys', (select count(*) from keys),
      'observations_scanned', (select count(*) from obs),
      'baseline', (select count(*) from baseline),
      'changes', (select count(*) from changes),
      'exports', (select count(*) from exports)
    )
  );
$$;

comment on function public.reservation_events_engine_window(uuid, date, date, timestamptz, timestamptz) is
  'Fenêtre compacte (état avant p_since + changements + couverture des exports) des réservations importées qui touchent une période. Valeur jsonb unique : pas de plafond de lignes PostgREST. Voir docs/IMPORTED_DATA_IN_ENGINE.md.';

revoke all on function public.reservation_events_engine_window(uuid, date, date, timestamptz, timestamptz) from public, anon;
grant execute on function public.reservation_events_engine_window(uuid, date, date, timestamptz, timestamptz) to authenticated, service_role;
