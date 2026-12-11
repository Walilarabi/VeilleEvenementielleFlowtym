#!/usr/bin/env bash
# Applique la fondation + toutes les migrations sur une base PostgreSQL JETABLE, puis lance
# les tests SQL autonomes. Usage : PGHOST=... PGPORT=... PGUSER=postgres ./run_sql_tests.sh
# Ne jamais pointer vers une base Supabase réelle : la base cible est supprimée puis recréée.
set -euo pipefail
cd "$(dirname "$0")/../../.."
DB="${FLOWTYM_TEST_DB:-flowtym_sql_tests}"
psql -v ON_ERROR_STOP=1 -q -d postgres -c "drop database if exists ${DB}" -c "create database ${DB}"
run() { psql -v ON_ERROR_STOP=1 -q -d "${DB}" -f "$1" 2>&1 | { grep -v "NOTICE" || true; }; }
run supabase/tests/local/supabase_auth_shim.sql
run supabase/bootstrap/foundation.sql
for f in supabase/migrations/*.sql; do echo "migration: $f"; run "$f"; done
# Tests autonomes (fixtures créées puis annulées). revenue_backend_rls.sql et consorts
# dépendent d'un profil réel et ne sont pas exécutables ici.
out=$(psql -v ON_ERROR_STOP=1 -q -At -d "${DB}" -f supabase/tests/rate_planning_rls.sql)
echo "$out"
echo "$out" | grep -q "RATE_PLANNING_RLS_OK"
out=$(psql -v ON_ERROR_STOP=1 -q -At -d "${DB}" -f supabase/tests/recommendation_reproposal.sql)
echo "$out"
echo "$out" | grep -q "RECOMMENDATION_REPROPOSAL_OK"
out=$(psql -v ON_ERROR_STOP=1 -q -At -d "${DB}" -f supabase/tests/manual_data_ingestion_rls.sql)
echo "$out"
echo "$out" | grep -q "MANUAL_INGESTION_RLS_OK"
out=$(psql -v ON_ERROR_STOP=1 -q -At -d "${DB}" -f supabase/tests/recommendation_superseded_versions.sql)
echo "$out"
echo "$out" | grep -q "SUPERSEDED_VERSIONS_OK"
out=$(psql -v ON_ERROR_STOP=1 -q -At -d "${DB}" -f supabase/tests/event_suggestion_publication.sql)
echo "$out"
echo "$out" | grep -q "EVENT_SUGGESTION_PUBLICATION_OK"
out=$(psql -v ON_ERROR_STOP=1 -q -At -d "${DB}" -f supabase/tests/multi_hotel_isolation.sql 2>&1)
echo "$out"
echo "$out" | grep -q "MULTI_HOTEL_ISOLATION_OK"
out=$(psql -v ON_ERROR_STOP=1 -q -At -d "${DB}" -f supabase/tests/reservation_engine_window.sql 2>&1)
echo "$out"
echo "$out" | grep -q "RESERVATION_ENGINE_WINDOW_OK"
