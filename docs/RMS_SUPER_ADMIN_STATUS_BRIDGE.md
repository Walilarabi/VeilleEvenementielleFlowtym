# RMS status bridge (preview only)
POST /api/central-binding-status with precisely a JSON object `{"op":"status","hotel_id":"<canonical-hotel-uuid>"}`. Use headers `x-flowtym-timestamp` (Unix seconds, ±120 s) and `x-flowtym-signature` (lowercase hexadecimal HMAC-SHA256 with dedicated secret on exact bytes of `flowtym-rms-central-v1\n<timestamp>\n<raw body>`). Read-only, 1 KB request cap. Replays within window have no write effect. No CORS privileges or client-side secrets; no detail about local RMS IDs or organizations. No cache.
- 200 `{"status":"pending"}` if canonical hotel not configured or not verified.
- 200 `{"status":"configured","hotel_id":"<UUID>","enabled":true|false,"revision":<positive integer>,"state":"verified_enabled"|"verified_disabled"}` only from verified registry.
- 400 invalid request, 401 invalid/missing auth, 405 invalid method, 503 disabled/missing configuration, upstream error, or inconsistent response.
## Preview environment
Explicit server-only env:
- `RMS_CENTRAL_STATUS_ENABLED=true` (otherwise disabled), requires `VERCEL_ENV=preview`.
- `RMS_CENTRAL_STATUS_SECRET` minimum 32 chars, dedicated to RMS coordination only.
- `RMS_CENTRAL_HOTEL_ORG_MAP` JSON object with exact canonical hotel UUID→central organization UUID entries. No implicit default, no matching by name. Must be curated/verified by the central admin, independently of RMS local mapping.
- `RMS_CENTRAL_QA_PROJECT_REF`, `RMS_CENTRAL_SUPABASE_URL`, `RMS_CENTRAL_SUPABASE_SERVICE_ROLE_KEY`: isolated RMS QA database, URL host matches configured project ref and rejects known production project. Secrets must be server-only, never sent to client or central hub. 
- Keep endpoint disabled unless both SQL QA migrations applied and synthetic pairs verified. No integration with live RMS or promotion to production by this branch.
## Verification
`node tests/rms-central-binding-status.test.mjs`: 24 assertions and upstream request checks passed in synthetic Node environment, no HTTP calls to live services. Deployment tests pending.
