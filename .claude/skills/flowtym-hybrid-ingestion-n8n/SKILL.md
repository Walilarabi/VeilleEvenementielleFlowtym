---
name: flowtym-hybrid-ingestion-n8n
description: Build reliable manual, CSV/Excel and n8n ingestion, fallback and data reconciliation when hotel API connectivity is absent or interrupted.
---

# flowtym-hybrid-ingestion-n8n

## Procedure
- Route all ingestion through the same validated canonical contract, not separate KPI logic. Support preview, column mapping, date/currency normalization, row errors, import fingerprint and scoped idempotency key, batch audit and reversible correction.
- Keep manual entry practical: editable date ranges, room categories, room nights, OTB revenue, inventory, prices and market observations; distinguish aggregate snapshots from transaction history. Do not manufacture lead time or exact pickup from aggregated imports.
- Prepare exportable n8n workflow JSON with placeholder credentials and environment variables for authorized APIs, scheduled file retrieval and email attachments, validation, secure delivery, retry/backoff and failure alert. Never bypass provider restrictions; no secrets or real guest details in examples.
- Define authenticated ingestion endpoint, tenant scope, payload limits, schema version, request ID, idempotency, timestamps, quarantine and rate limits. Prefer signed webhook or scoped rotating credential.
- On outage retain last valid data with visible stale status; allow manual/import/n8n fallback. On recovery reconcile overlapping source records, do not overwrite manual corrections silently, show conflict review and provenance. Source priority is configurable per dataset, not transport.
## Acceptance
- Import identical file twice, malformed Excel/CSV, locale dates, blank vs zero, partial upload, unauthorized tenant, delayed replay, manual override and restored API with overlapping booking. Provide sample fixtures, documented workflows and status labels.
