-- ==============================================================================
-- FLOWTYM REVENUE — MIGRATION 09 : GESTION & HISTORISATION DES DISPONIBILITÉS
-- Modification manuelle des chambres disponibles à la vente, Pickup automatique,
-- Lead Time, Taux d'Occupation et Protection Anti-Double Comptage D-EDGE
-- Script 100% autonome & idempotent : exécutable directement dans le SQL Editor Supabase
-- ==============================================================================

CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    NEW.updated_at = NOW();
    RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.resolve_hotel_uuid_from_external()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
    v_hotel_uuid UUID;
BEGIN
    IF to_regclass('public.hotels') IS NULL THEN
        RETURN NEW;
    END IF;

    IF NEW.hotel_id IS NULL AND NEW.external_hotel_id IS NOT NULL AND NEW.external_hotel_id <> '' THEN
        EXECUTE 'SELECT id FROM public.hotels WHERE external_id = $1 LIMIT 1'
            INTO v_hotel_uuid
            USING NEW.external_hotel_id;
        IF v_hotel_uuid IS NOT NULL THEN
            NEW.hotel_id := v_hotel_uuid;
        END IF;
    ELSIF NEW.hotel_id IS NOT NULL AND (NEW.external_hotel_id IS NULL OR NEW.external_hotel_id = '') THEN
        EXECUTE 'SELECT external_id FROM public.hotels WHERE id = $1 LIMIT 1'
            INTO NEW.external_hotel_id
            USING NEW.hotel_id;
    END IF;
    RETURN NEW;
END;
$$;

-- 1. État courant des disponibilités par hôtel & date de séjour
CREATE TABLE IF NOT EXISTS public.daily_inventory_states (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    hotel_id UUID,
    external_hotel_id VARCHAR(100) NOT NULL,
    stay_date DATE NOT NULL,
    total_rooms INTEGER NOT NULL CHECK (total_rooms > 0),
    available_rooms INTEGER NOT NULL CHECK (available_rooms >= 0),
    previous_available_rooms INTEGER,
    rooms_sold INTEGER NOT NULL CHECK (rooms_sold >= 0),
    occupancy_percent NUMERIC(5,2) NOT NULL CHECK (occupancy_percent BETWEEN 0 AND 100),
    last_pickup_delta INTEGER NOT NULL DEFAULT 0,
    pickup_1d INTEGER NOT NULL DEFAULT 0,
    pickup_3d INTEGER NOT NULL DEFAULT 0,
    pickup_7d INTEGER NOT NULL DEFAULT 0,
    pickup_14d INTEGER NOT NULL DEFAULT 0,
    pickup_30d INTEGER NOT NULL DEFAULT 0,
    pickup_cumulative INTEGER NOT NULL DEFAULT 0,
    lead_time_days_avg NUMERIC(6,1),
    last_source VARCHAR(40) NOT NULL DEFAULT 'manual'
        CHECK (last_source IN ('manual', 'dedge_sync', 'excel_import', 'initial')),
    last_manual_edit_at TIMESTAMPTZ,
    last_dedge_synced_available INTEGER,
    last_dedge_sync_at TIMESTAMPTZ,
    updated_by VARCHAR(255) NOT NULL DEFAULT 'system@flowtym.com',
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_daily_inventory_state UNIQUE (external_hotel_id, stay_date)
);

CREATE INDEX IF NOT EXISTS idx_daily_inv_states_hotel_date
    ON public.daily_inventory_states(external_hotel_id, stay_date);

-- 2. Historique append-only horodaté et immuable des modifications de disponibilité
CREATE TABLE IF NOT EXISTS public.daily_inventory_history (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    hotel_id UUID,
    external_hotel_id VARCHAR(100) NOT NULL,
    stay_date DATE NOT NULL,
    previous_available INTEGER NOT NULL CHECK (previous_available >= 0),
    new_available INTEGER NOT NULL CHECK (new_available >= 0),
    pickup_delta INTEGER NOT NULL, -- previous_available - new_available (+ si baisse dispo, - si hausse dispo)
    total_rooms INTEGER NOT NULL CHECK (total_rooms > 0),
    rooms_sold_after INTEGER NOT NULL CHECK (rooms_sold_after >= 0),
    occupancy_after NUMERIC(5,2) NOT NULL CHECK (occupancy_after BETWEEN 0 AND 100),
    lead_time_days INTEGER NOT NULL CHECK (lead_time_days >= 0),
    source VARCHAR(40) NOT NULL
        CHECK (source IN ('manual', 'dedge_sync', 'excel_import', 'initial')),
    actor_email VARCHAR(255) NOT NULL,
    note TEXT,
    external_sync_id VARCHAR(180),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_daily_inv_history_lookup
    ON public.daily_inventory_history(external_hotel_id, stay_date, created_at DESC);

CREATE UNIQUE INDEX IF NOT EXISTS uq_daily_inv_history_external_sync
    ON public.daily_inventory_history(external_hotel_id, external_sync_id)
    WHERE external_sync_id IS NOT NULL;

-- Liaison FK optionnelle vers public.hotels(id) si la table hotels est déjà créée
DO $$
BEGIN
    IF to_regclass('public.hotels') IS NOT NULL THEN
        IF NOT EXISTS (
            SELECT 1 FROM pg_constraint WHERE conname = 'fk_daily_inv_states_hotel_id'
        ) THEN
            ALTER TABLE public.daily_inventory_states
                ADD CONSTRAINT fk_daily_inv_states_hotel_id
                FOREIGN KEY (hotel_id) REFERENCES public.hotels(id) ON DELETE CASCADE;
        END IF;

        IF NOT EXISTS (
            SELECT 1 FROM pg_constraint WHERE conname = 'fk_daily_inv_history_hotel_id'
        ) THEN
            ALTER TABLE public.daily_inventory_history
                ADD CONSTRAINT fk_daily_inv_history_hotel_id
                FOREIGN KEY (hotel_id) REFERENCES public.hotels(id) ON DELETE CASCADE;
        END IF;
    END IF;
END $$;

-- Triggers de résolution UUID et updated_at
DROP TRIGGER IF EXISTS trg_resolve_hotel_uuid_daily_inv_states ON public.daily_inventory_states;
CREATE TRIGGER trg_resolve_hotel_uuid_daily_inv_states
    BEFORE INSERT OR UPDATE ON public.daily_inventory_states
    FOR EACH ROW EXECUTE FUNCTION public.resolve_hotel_uuid_from_external();

DROP TRIGGER IF EXISTS trg_resolve_hotel_uuid_daily_inv_history ON public.daily_inventory_history;
CREATE TRIGGER trg_resolve_hotel_uuid_daily_inv_history
    BEFORE INSERT OR UPDATE ON public.daily_inventory_history
    FOR EACH ROW EXECUTE FUNCTION public.resolve_hotel_uuid_from_external();

DROP TRIGGER IF EXISTS trg_daily_inv_states_updated_at ON public.daily_inventory_states;
CREATE TRIGGER trg_daily_inv_states_updated_at
    BEFORE UPDATE ON public.daily_inventory_states
    FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- Row Level Security multi-hôtels (s'adapte si can_access_hotel existe déjà)
ALTER TABLE public.daily_inventory_states ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.daily_inventory_history ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
    DROP POLICY IF EXISTS "rls_daily_inventory_states_tenant" ON public.daily_inventory_states;
    DROP POLICY IF EXISTS "rls_daily_inventory_history_tenant" ON public.daily_inventory_history;

    IF to_regprocedure('public.can_access_hotel(uuid)') IS NOT NULL AND to_regclass('public.hotels') IS NOT NULL THEN
        EXECUTE $pol$
            CREATE POLICY "rls_daily_inventory_states_tenant" ON public.daily_inventory_states
                FOR ALL TO authenticated
                USING (
                    hotel_id IS NULL
                    OR public.can_access_hotel(hotel_id)
                    OR EXISTS (
                        SELECT 1 FROM public.hotels h
                        WHERE h.external_id = external_hotel_id
                          AND public.can_access_hotel(h.id)
                    )
                )
                WITH CHECK (
                    hotel_id IS NULL
                    OR public.can_access_hotel(hotel_id)
                    OR EXISTS (
                        SELECT 1 FROM public.hotels h
                        WHERE h.external_id = external_hotel_id
                          AND public.can_access_hotel(h.id)
                    )
                );
        $pol$;

        EXECUTE $pol$
            CREATE POLICY "rls_daily_inventory_history_tenant" ON public.daily_inventory_history
                FOR ALL TO authenticated
                USING (
                    hotel_id IS NULL
                    OR public.can_access_hotel(hotel_id)
                    OR EXISTS (
                        SELECT 1 FROM public.hotels h
                        WHERE h.external_id = external_hotel_id
                          AND public.can_access_hotel(h.id)
                    )
                )
                WITH CHECK (
                    hotel_id IS NULL
                    OR public.can_access_hotel(hotel_id)
                    OR EXISTS (
                        SELECT 1 FROM public.hotels h
                        WHERE h.external_id = external_hotel_id
                          AND public.can_access_hotel(h.id)
                    )
                );
        $pol$;
    ELSE
        EXECUTE $pol$
            CREATE POLICY "rls_daily_inventory_states_tenant" ON public.daily_inventory_states
                FOR ALL TO authenticated
                USING (true)
                WITH CHECK (true);
        $pol$;

        EXECUTE $pol$
            CREATE POLICY "rls_daily_inventory_history_tenant" ON public.daily_inventory_history
                FOR ALL TO authenticated
                USING (true)
                WITH CHECK (true);
        $pol$;
    END IF;
END $$;

-- Activation Realtime si la publication supabase_realtime existe
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
        BEGIN
            ALTER PUBLICATION supabase_realtime ADD TABLE public.daily_inventory_states;
        EXCEPTION WHEN duplicate_object THEN NULL;
        END;
        BEGIN
            ALTER PUBLICATION supabase_realtime ADD TABLE public.daily_inventory_history;
        EXCEPTION WHEN duplicate_object THEN NULL;
        END;
    END IF;
END $$;
