---
name: flowtym-rms-pricing-engine
description: Audit, implement and validate deterministic hotel pricing, forecasting, optimization and explainable recommendations.
---

# flowtym-rms-pricing-engine

## Procedure
- Read the master Revenue Intelligence skill and existing engine services and room-type engine before writing code. Map inputs, output, grain, version, confidence and fallback; keep calculations outside UI and LLM.
- Forecast by stay date and room category using available OTB, pace, inventory, cancellations, history, seasonality, comparable market rates, demand and events. Treat sold-out demand as censored and unobserved values as unknown.
- Compare seasonal-naive and pickup baselines via rolling-origin backtesting with as-of data only. Report WAPE, bias, MAE and uncertainty by horizon/hotel; avoid claiming causal revenue uplift without evidence.
- Optimize expected net contribution under configurable price floors/ceilings, change bounds, room hierarchy, Flex/NRF and breakfast differences, contracts, restrictions and inventory. No mechanically matching competitors; HOLD and insufficient-data outcomes are valid.
- Persist input snapshot IDs, model version, proposed/current price, deltas, contributing factors, confidence evidence, constraints, expiry and actor. Human approval is default; no live price push.
## Acceptance
- Tests: no history, full hotel, weak demand, stale compset, cancellations, zero inventory, category constraints, repeated input determinism, rounding, event overlap and as-of leakage. Show baseline comparison and explicitly identify unvalidated assumptions.
