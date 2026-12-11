---
name: flowtym-qa-release
description: Perform evidence-based QA, non-regression, performance checks and GO/NO GO for FLOWTYM RMS without unsafe deployment.
---

# flowtym-qa-release

## Procedure
- Read package.json and CI to discover real commands; on current consolidation branch inspect npm test, npm run lint, npm run build, deno check supabase/functions/revenue-api/index.ts and dependency audit. Do not assume commands remain unchanged. Review dependency/install scripts before running with secrets.
- Capture baseline and final results, failing tests with causes, exact commit and environment; do not delete failing tests to green CI. Add independent golden KPI fixtures, connector contracts, pricing bounds, RLS, migration, responsive and end-to-end coverage. Test actual persistence and restart/reload.
- Exercise booking revisions, duplicates, cancellation, J-1/J-3/J-7, API outage/manual/n8n fallback, recovery, stale market data, no-history hotel and unauthorized users. Measure performance on realistic synthetic multi-hotel datasets without live cost.
- Verify deployment settings and separate preview from production. Never deploy, merge main, spend or apply live migration without approval. Record rollback strategy and release criteria.
## Acceptance
- Evidence table with command, status, exit code/output or blocker; GO only if critical core features, security and data integrity verified. Distinguish code-ready from partner/sandbox/live-ready; disclose unrun tests and external dependencies.
