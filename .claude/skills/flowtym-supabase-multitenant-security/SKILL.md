---
name: flowtym-supabase-multitenant-security
description: Audit Supabase/PostgreSQL and secure hotel isolation, RBAC, RLS, migrations and partner credentials.
---

# flowtym-supabase-multitenant-security

## Procedure
- Read master skill; inspect versioned schemas, migrations, functions, grants and policies. Verify exact authorized project before any live read; no substitute project. Default to local or isolated fixtures; no production mutation.
- Identify tenant and hotel keys across tables, indexes, views, RPCs, queues, storage, caches and connector mappings. Server derives scope from authenticated identity, not trusted request hotel ID. Enforce tenant scope in queries and policies including writes; review security definer functions, search_path and grants.
- Audit role permissions and direct API calls, not just UI visibility. Test RLS with realistic separate organization/hotel actors and privileged service paths; service role never reaches client. Minimize PII, redact logs and keep credentials in secure server-side stores.
- Prefer additive migrations, explicit constraints, indexes, dry-run, backfill, rollback plan and schema drift check. No destructive migration or disable-RLS workaround.
## Acceptance
- Cross-tenant read/write/update/delete/RPC/storage denial tests, authorized multi-hotel access, invalid scope, secret scan, data minimization and documented migration recovery. No live change or production deploy without permission.
