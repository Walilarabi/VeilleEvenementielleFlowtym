---
name: flowtym-connectivity-hub
description: Design provider-agnostic Ports & Adapters integrations for Lighthouse, D-EDGE, PMS and FLOWTYM APIs.
---

# flowtym-connectivity-hub

## Procedure
- Inventory existing HotelConnectivityHub and provider services. Define versioned canonical contracts, provider capabilities, adapter lifecycle (authenticate, fetch, normalize, checkpoint, reconcile, health), mapping, source precedence, tenant-scoped IDs and idempotent writes.
- Research official current documentation and partner requirements for Lighthouse, D-EDGE, Mews, Medialog/Medialogue, Protel, THAIS, OPERA Cloud/OHIP, OPERA 5, FLOWTYM PMS and relevant alternatives. Log URL, date, product version, auth, quotas, sandbox, read/write scope, partner constraints and unverified facts. No guessed endpoints or protected docs in public repo.
- Lighthouse: compare matched stay date, observation date, currency, taxes, occupancy, LOS, breakfast, cancellation and channel. Track compset coverage and snapshots for J-1/J-3/J-7; distinguish sold-out from missing and market-demand signal from actual occupancy.
- D-EDGE: verify reservation creation/change/cancel, room-night detail and inventory/rate capabilities separately. Distinguish CRS coverage from PMS hotel total, prevent duplicate counts and require explicit authorization for outgoing tariffs.
- Prepare PMS adapters from documented interfaces; when unavailable define typed ports and fixtures, clearly label not connected. Implement cursor/checkpoint, retry/backoff, rate limits, quarantine, replay and reconciliation. Use signed webhooks where supported; no credentials in UI/logs/repo.
- Define OpenAPI contract and per-provider mapping, connection health and data freshness. Status must distinguish prepared, mocked, sandbox and live verified.
## Acceptance
- Contract tests for success, duplicate, delayed event, schema drift, auth error, rate limit, outage and recovery. No provider capability claimed without documentation or verified test; no actual integration writes without approval.
