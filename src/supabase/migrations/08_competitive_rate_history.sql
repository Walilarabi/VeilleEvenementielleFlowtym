-- ==============================================================================
-- FLOWTYM REVENUE — MIGRATION 08 : HISTORISATION CONCURRENTIELLE CENTRALISÉE
-- Table append-only des relevés tarifaires concurrentiels (J-1 / J-3 / J-7 / J-14 / J-30)
-- Idempotent : exécutable directement dans le SQL Editor Supabase
-- ==============================================================================

CREATE TABLE IF NOT EXISTS public.competitive_rate_snapshots (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    batch_id UUID REFERENCES public.rate_shop_batches(id) ON DELETE SET NULL,
    hotel_id UUID REFERENCES public.hotels(id) ON DELETE CASCADE,
    external_hotel_id TEXT NOT NULL,
    competitor_name TEXT NOT NULL,
    is_reference_hotel BOOLEAN NOT NULL DEFAULT FALSE,
    stars INTEGER DEFAULT 4,
    stay_date DATE NOT NULL,
    room_type TEXT NOT NULL DEFAULT 'Classique',
    rate_plan TEXT NOT NULL DEFAULT 'BAR',
    booking_conditions TEXT NOT NULL DEFAULT 'Standard',
    cancellation_policy TEXT DEFAULT 'Non précisé',
    breakfast_included BOOLEAN,
    los_nights INTEGER NOT NULL DEFAULT 1,
    occupancy_guests INTEGER NOT NULL DEFAULT 2,
    pos TEXT NOT NULL DEFAULT 'Booking.com',
    currency TEXT NOT NULL DEFAULT 'EUR',
    rate_eur NUMERIC(10,2),
    is_sold_out BOOLEAN NOT NULL DEFAULT FALSE,
    availability_status TEXT NOT NULL DEFAULT 'disponible',
    status_label TEXT,
    demand_index INTEGER,
    lighthouse_median_eur NUMERIC(10,2),
    delta_1d_eur NUMERIC(10,2),
    delta_3d_eur NUMERIC(10,2),
    delta_7d_eur NUMERIC(10,2),
    delta_14d_eur NUMERIC(10,2),
    delta_30d_eur NUMERIC(10,2),
    source_provider TEXT NOT NULL DEFAULT 'lighthouse',
    file_name TEXT NOT NULL,
    observed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_competitive_rate_snapshot UNIQUE (
        external_hotel_id,
        competitor_name,
        stay_date,
        room_type,
        rate_plan,
        booking_conditions,
        observed_at
    )
);

CREATE INDEX IF NOT EXISTS idx_comp_snapshots_hotel_stay_obs
    ON public.competitive_rate_snapshots (external_hotel_id, stay_date, observed_at DESC);

CREATE INDEX IF NOT EXISTS idx_comp_snapshots_series
    ON public.competitive_rate_snapshots (external_hotel_id, competitor_name, stay_date, room_type, rate_plan, observed_at DESC);

CREATE INDEX IF NOT EXISTS idx_comp_snapshots_batch
    ON public.competitive_rate_snapshots (batch_id);

-- Résolution automatique de hotel_id (UUID) depuis external_hotel_id
DROP TRIGGER IF EXISTS trg_resolve_hotel_uuid_comp_snapshots ON public.competitive_rate_snapshots;
CREATE TRIGGER trg_resolve_hotel_uuid_comp_snapshots
    BEFORE INSERT OR UPDATE ON public.competitive_rate_snapshots
    FOR EACH ROW EXECUTE FUNCTION public.resolve_hotel_uuid_from_external();

-- Politique RLS multi-hôtels stricte
ALTER TABLE public.competitive_rate_snapshots ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "rls_competitive_rate_snapshots_tenant" ON public.competitive_rate_snapshots;
CREATE POLICY "rls_competitive_rate_snapshots_tenant" ON public.competitive_rate_snapshots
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
