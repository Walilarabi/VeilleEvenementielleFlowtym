-- ==============================================================================
-- FLOWTYM REVENUE — MIGRATION 07 : GÉOLOCALISATION COMPSET, AUTH USERS & RLS
-- Idempotent : exécutable directement dans le SQL Editor Supabase
-- ==============================================================================

-- 1. Coordonnées GPS & adresse sur la table competitors pour la carte CompSet
ALTER TABLE public.competitors
    ADD COLUMN IF NOT EXISTS address TEXT,
    ADD COLUMN IF NOT EXISTS lat NUMERIC(9,6),
    ADD COLUMN IF NOT EXISTS lng NUMERIC(9,6);

-- 2. Résolution automatique hotel_id (UUID) à partir de external_hotel_id
DROP TRIGGER IF EXISTS trg_resolve_hotel_uuid_hotel_geo_settings ON public.hotel_geo_settings;
CREATE TRIGGER trg_resolve_hotel_uuid_hotel_geo_settings
    BEFORE INSERT OR UPDATE ON public.hotel_geo_settings
    FOR EACH ROW EXECUTE FUNCTION public.resolve_hotel_uuid_from_external();

DROP TRIGGER IF EXISTS trg_resolve_hotel_uuid_competitors ON public.competitors;
CREATE TRIGGER trg_resolve_hotel_uuid_competitors
    BEFORE INSERT OR UPDATE ON public.competitors
    FOR EACH ROW EXECUTE FUNCTION public.resolve_hotel_uuid_from_external();

-- 3. Politiques RLS multi-hôtels strictes sur hotel_geo_settings & competitors
ALTER TABLE public.hotel_geo_settings ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "rls_hotel_geo_settings_tenant" ON public.hotel_geo_settings;
CREATE POLICY "rls_hotel_geo_settings_tenant" ON public.hotel_geo_settings
    FOR ALL TO authenticated
    USING (
        public.can_access_hotel(hotel_id)
        OR EXISTS (
            SELECT 1 FROM public.hotels h
            WHERE h.external_id = external_hotel_id
              AND public.can_access_hotel(h.id)
        )
    )
    WITH CHECK (
        public.can_access_hotel(hotel_id)
        OR EXISTS (
            SELECT 1 FROM public.hotels h
            WHERE h.external_id = external_hotel_id
              AND public.can_access_hotel(h.id)
        )
    );

ALTER TABLE public.competitors ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "rls_competitors_tenant" ON public.competitors;
CREATE POLICY "rls_competitors_tenant" ON public.competitors
    FOR ALL TO authenticated
    USING (
        public.can_access_hotel(hotel_id)
        OR EXISTS (
            SELECT 1 FROM public.hotels h
            WHERE h.external_id = external_hotel_id
              AND public.can_access_hotel(h.id)
        )
    )
    WITH CHECK (
        public.can_access_hotel(hotel_id)
        OR EXISTS (
            SELECT 1 FROM public.hotels h
            WHERE h.external_id = external_hotel_id
              AND public.can_access_hotel(h.id)
        )
    );

-- 4. Synchronisation automatique auth.users -> public.users à l'inscription / OAuth Google
CREATE OR REPLACE FUNCTION public.handle_new_auth_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_org_id UUID := '00000000-0000-4000-8000-000000000001'::uuid;
    v_full_name TEXT;
    v_role TEXT;
BEGIN
    v_full_name := COALESCE(
        NEW.raw_user_meta_data->>'full_name',
        NEW.raw_user_meta_data->>'name',
        split_part(COALESCE(NEW.email, ''), '@', 1)
    );
    v_role := COALESCE(NEW.raw_user_meta_data->>'role', 'revenue_manager');
    IF v_role NOT IN ('super_admin', 'admin', 'head_of_rm', 'revenue_manager', 'general_manager', 'analyst', 'viewer') THEN
        v_role := 'revenue_manager';
    END IF;

    INSERT INTO public.organizations (id, name, slug)
    VALUES (v_org_id, 'Flowtym Hospitality Group', 'flowtym-hospitality-group')
    ON CONFLICT (slug) DO NOTHING;

    INSERT INTO public.users (auth_user_id, organization_id, email, full_name, role, allowed_hotel_ids)
    VALUES (NEW.id, v_org_id, NEW.email, v_full_name, v_role, '"all"'::jsonb)
    ON CONFLICT (email) DO UPDATE
    SET
        auth_user_id = EXCLUDED.auth_user_id,
        full_name = COALESCE(NULLIF(EXCLUDED.full_name, ''), public.users.full_name),
        last_active_at = NOW();

    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
    AFTER INSERT ON auth.users
    FOR EACH ROW EXECUTE FUNCTION public.handle_new_auth_user();
