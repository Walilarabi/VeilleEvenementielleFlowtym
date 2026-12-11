---
name: flowtym-event-market-intelligence
description: Audit event intelligence, local demand signals and competitive market analysis for hotel-specific revenue decisions.
---

# flowtym-event-market-intelligence

## Procedure
- Gather events from authorized verifiable sources; retain source URL, verified date, venue, dates, status and timezone. Deduplicate occurrences and distinguish confirmed vs estimated vs cancelled.
- Model hotel-specific impact using proximity or travel accessibility, segment, capacity where verified, history, market demand and pickup. Avoid treating event size as proof of impact for every hotel. Do not invent attendance or demand.
- Avoid double counting overlapping events; separate observations and inferred impact. Feed event features into deterministic engine with provenance and calibrated uncertainty; event alone must not trigger unbounded price changes.
- Store competitor rate snapshots at comparable dimensions; track changes at a fixed stay date and avoid unlicensed collection. Market demand signals must be documented and distinguish unknown from low demand.
## Acceptance
- Tests for duplicate/cancelled events, different city, multiple concurrent events, missing location, stale data and conflicting demand signals. Explain each event's hotel-specific contribution and confidence.
