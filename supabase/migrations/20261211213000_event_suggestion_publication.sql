-- FLOWTYM RMS — veille événementielle : publication atomique d'une proposition sourcée au catalogue.
--
-- Avant : aucun chemin applicatif n'alimentait le catalogue (events, event_occurrences, event_evidence) ;
-- le bouton « Ajouter un événement » affichait un message d'échec. `event_suggestions` existait sans usage.
--
-- Chaîne : proposition (Edge Function `events/suggestions`, validation stricte des preuves)
--   → publication par un super-administrateur (cette fonction, droits de l'appelant : la RLS du
--     catalogue n'autorise l'écriture qu'au rôle super_admin)
--   → score d'impact par hôtel (`events/score`) → validation humaine → moteur.
--
-- Additive : une fonction, une colonne nullable, un index. Aucune donnée existante modifiée.
-- Retour arrière : drop function public.publish_event_suggestion(uuid); alter table public.event_suggestions drop column if exists published_occurrence_id, drop column if exists review_reason;
begin;

alter table public.event_suggestions
  add column if not exists published_occurrence_id uuid references public.event_occurrences(id) on delete set null,
  add column if not exists review_reason text check (review_reason is null or length(review_reason) <= 500);

create index if not exists idx_event_suggestions_published_occurrence
  on public.event_suggestions(published_occurrence_id) where published_occurrence_id is not null;

create or replace function public.publish_event_suggestion(p_suggestion_id uuid)
returns table(event_id uuid, occurrence_id uuid, venue_id uuid, reused_event boolean)
language plpgsql
security invoker
set search_path = pg_catalog, public
as $$
declare
  v_s public.event_suggestions%rowtype;
  p jsonb;
  v_venue uuid;
  v_event uuid;
  v_occ uuid;
  v_reused boolean := false;
  v_norm text;
  e jsonb;
begin
  if not exists (select 1 from public.users u where u.id = auth.uid() and u.role = 'super_admin') then
    raise exception 'Publication au catalogue réservée au super-administrateur' using errcode = '42501';
  end if;
  select * into v_s from public.event_suggestions s where s.id = p_suggestion_id for update;
  if not found then raise exception 'Proposition introuvable' using errcode = 'P0002'; end if;
  if v_s.review_status <> 'pending' then
    raise exception 'Proposition déjà traitée (%)', v_s.review_status using errcode = '55000';
  end if;
  p := v_s.proposed_event;
  -- coalesce : sans clé evidence, jsonb_typeof renvoie NULL et la condition serait ignorée.
  if p is null or coalesce(jsonb_typeof(p->'evidence'), 'null') <> 'array' or jsonb_array_length(p->'evidence') = 0 then
    raise exception 'Proposition sans preuve : publication refusée' using errcode = '22023';
  end if;

  -- Lieu : existant, ou créé avec les coordonnées de la proposition (vérifiées par le publicateur).
  if nullif(p->'venue'->>'venue_id', '') is not null then
    select v.id into v_venue from public.venues v where v.id = (p->'venue'->>'venue_id')::uuid;
    if v_venue is null then raise exception 'Lieu introuvable' using errcode = 'P0002'; end if;
  else
    if (p->'venue'->>'latitude') is null or (p->'venue'->>'longitude') is null then
      raise exception 'Lieu sans coordonnées : publication refusée' using errcode = '22023';
    end if;
    select v.id into v_venue from public.venues v
      where lower(v.name) = lower(p->'venue'->>'name') and lower(v.city) = lower(p->>'city')
        and v.country_code = p->>'country_code'
      limit 1;
    if v_venue is null then
      insert into public.venues(name, venue_type, city, country_code, address, latitude, longitude, capacity, official_website, verification_status)
      values (p->'venue'->>'name', p->'venue'->>'venue_type', p->>'city', p->>'country_code', p->'venue'->>'address',
              (p->'venue'->>'latitude')::numeric, (p->'venue'->>'longitude')::numeric,
              nullif(p->'venue'->>'capacity', '')::integer, p->'venue'->>'official_website', 'verified')
      returning id into v_venue;
    end if;
  end if;

  -- Événement : réutilisé si même titre normalisé, même lieu (évite les doublons d'une édition à l'autre).
  v_norm := p->>'normalized_title';
  select ev.id into v_event from public.events ev
    where ev.normalized_title = v_norm and ev.venue_id is not distinct from v_venue and ev.status <> 'cancelled'
    order by ev.created_at limit 1;
  if v_event is null then
    insert into public.events(title, normalized_title, subtitle, category, venue_id, city, country_code, status,
                              expected_attendance, international_ratio_pct, recurrence_frequency, official_url,
                              first_verified_at, last_verified_at)
    values (p->>'title', v_norm, p->>'subtitle', p->>'category', v_venue, p->>'city', p->>'country_code', p->>'status',
            nullif(p->>'expected_attendance', '')::integer, nullif(p->>'international_ratio_pct', '')::numeric,
            nullif(p->>'recurrence_frequency', ''), nullif(p->>'official_url', ''), now(), now())
    returning id into v_event;
  else
    v_reused := true;
    update public.events ev set last_verified_at = now(), updated_at = now() where ev.id = v_event;
  end if;

  insert into public.event_occurrences(event_id, start_date, end_date, date_status, attendance_estimate, notes)
  values (v_event, (p->>'start_date')::date, (p->>'end_date')::date,
          case when (p->>'dates_confirmed')::boolean then 'confirmed' else 'tentative' end,
          nullif(p->>'expected_attendance', '')::integer,
          case when (p->>'discovered_with_ai')::boolean then 'Repéré avec un assistant génératif ; publié sur preuves vérifiées.' else null end)
  on conflict on constraint event_occurrences_event_id_start_date_end_date_key do update set notes = event_occurrences.notes
  returning id into v_occ;

  for e in select * from jsonb_array_elements(p->'evidence') loop
    insert into public.event_evidence(event_id, occurrence_id, source_name, source_url, excerpt, evidence_type, trust_score, verified_at)
    values (v_event, v_occ, e->>'source_name', e->>'source_url', e->>'excerpt', e->>'evidence_type',
            (e->>'trust_score')::numeric, (e->>'verified_at')::timestamptz);
  end loop;

  update public.event_suggestions s
    set review_status = 'approved', reviewed_by = auth.uid(), reviewed_at = now(), published_occurrence_id = v_occ
    where s.id = p_suggestion_id;

  return query select v_event, v_occ, v_venue, v_reused;
end;
$$;

revoke all on function public.publish_event_suggestion(uuid) from public, anon;
grant execute on function public.publish_event_suggestion(uuid) to authenticated;

commit;
