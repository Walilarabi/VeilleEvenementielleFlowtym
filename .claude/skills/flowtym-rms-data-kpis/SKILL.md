---
name: flowtym-rms-data-kpis
description: Design reliable booking ledger, snapshots and KPI calculations for ADR, RevPAR, pickup, pace, lead time and room inventory.
---

# flowtym-rms-data-kpis

## Procedure
- Establish canonical grains: reservation, reservation room/night, stay date, event time, observation time and ingestion time. Distinguish OTB from realized and forecast, gross from net, tax and currency; define hotel timezone and business-date cutoff.
- Preserve immutable booking events and snapshots. Idempotently reconcile revisions, cancellations, no-shows, moved dates, multi-room bookings, out-of-order events and duplicate PMS/CRS identities. Never infer exact historical pickup from current state alone.
- ADR = lodging revenue / sold room-nights; RevPAR = lodging revenue / available room-nights; occupancy = sold room-nights / available room-nights; document inventory exclusions and zero denominator as unavailable. Define cohort cancellation rate and lead time from initial booking to arrival.
- For fixed stay date d, net pickup at window k = OTB(d, as-of t) minus OTB(d, as-of t-k). Same rule for revenue pickup; gross additions and cancellation decomposition come from event ledger, not net changes. Define calendar-day vs 24h windows. J-1/J-3/J-7/J-14/J-30 are observation windows, not alternate stay dates.
- Track source coverage, timestamps, quality, provenance, currency, room mapping and freshness. A D-EDGE partial feed must not be labeled hotel-total. NULL is not zero.
## Acceptance
- Golden fixtures with independently calculated expected values for multi-night stays, booking changes, cancellations, duplicate source, DST, different currency, zero denominator and missing historical snapshot. All screens/RPCs share one calculation contract.
