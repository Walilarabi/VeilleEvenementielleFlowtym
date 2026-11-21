-- ==============================================================================
-- FLOWTYM REVENUE — MIGRATION 10 : PERSISTANCE VALIDATION SUGGESTIONS TARIFAIRES
-- Alignement complet rate_calendar_cells + rate_recommendations_ledger + audit
-- Idempotente · Multi-Hôtels · Multi-Catégories · Multi-Plans
-- ==============================================================================

-- 1. Colonne recommendation_json manquante sur rate_calendar_cells (lue par le client)
ALTER TABLE public.rate_calendar_cells
    ADD COLUMN IF NOT EXISTS recommendation_json JSONB;

-- 2. Contrainte sync_status complète sur rate_calendar_cells et rate_cell_audit_history
DO $$
BEGIN
    ALTER TABLE public.rate_calendar_cells DROP CONSTRAINT IF EXISTS rate_calendar_cells_sync_status_check;
    ALTER TABLE public.rate_calendar_cells
        ADD CONSTRAINT rate_calendar_cells_sync_status_check
        CHECK (sync_status IN ('saved_local', 'queued', 'pending', 'sending', 'synced', 'failed', 'rejected', 'conflict'));
EXCEPTION WHEN OTHERS THEN
    NULL;
END $$;

DO $$
BEGIN
    ALTER TABLE public.rate_cell_audit_history DROP CONSTRAINT IF EXISTS rate_cell_audit_history_sync_status_check;
    ALTER TABLE public.rate_cell_audit_history
        ADD CONSTRAINT rate_cell_audit_history_sync_status_check
        CHECK (sync_status IN ('saved_local', 'queued', 'pending', 'sending', 'synced', 'failed', 'rejected', 'conflict'));
EXCEPTION WHEN OTHERS THEN
    NULL;
END $$;

-- 3. Colonnes complémentaires sur rate_recommendations_ledger pour lier exactement cellule & tarif appliqué
ALTER TABLE public.rate_recommendations_ledger
    ADD COLUMN IF NOT EXISTS cell_key VARCHAR(220),
    ADD COLUMN IF NOT EXISTS applied_rate_eur NUMERIC(10,2),
    ADD COLUMN IF NOT EXISTS target_role VARCHAR(30),
    ADD COLUMN IF NOT EXISTS normalized_excl_breakfast_eur NUMERIC(10,2),
    ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW();

CREATE INDEX IF NOT EXISTS idx_rate_reco_ledger_hotel_date
    ON public.rate_recommendations_ledger(external_hotel_id, stay_date, room_type_code, rate_plan_code);

-- 4. Triggers de résolution hotel_id <-> external_hotel_id sur les tables du ledger & sync
DO $$
DECLARE
    tbl TEXT;
    target_tables TEXT[] := ARRAY[
        'rate_recommendations_ledger',
        'rate_sync_operations',
        'rate_sync_conflicts',
        'rate_cell_audit_history'
    ];
BEGIN
    IF EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'resolve_hotel_uuid_from_external') THEN
        FOREACH tbl IN ARRAY target_tables LOOP
            IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = tbl) THEN
                EXECUTE format('DROP TRIGGER IF EXISTS trg_resolve_hotel_uuid_%s ON public.%I;', tbl, tbl);
                EXECUTE format(
                    'CREATE TRIGGER trg_resolve_hotel_uuid_%s BEFORE INSERT OR UPDATE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.resolve_hotel_uuid_from_external();',
                    tbl, tbl
                );
            END IF;
        END LOOP;
    END IF;
END $$;
