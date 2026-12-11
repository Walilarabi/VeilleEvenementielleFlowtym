---
name: flowtym-git-consolidation
description: Recover Google AI Studio changes and reconcile diverged branches without losing tested work. Use for Git audits, integration and recovery.
---

# flowtym-git-consolidation

## Procedure
- Run git status, fetch all refs, inspect branch graph, merge bases, PRs and commit/file differences. Do not equate latest commit with best implementation.
- Build a feature inventory with origin SHA, dependencies, tests and decision (retain, port, replace, defer). Compare main, feat/google-ai-studio-recovery, integration/google-ai-studio-consolidation and all RMS branches; verify current heads, not hardcoded historical SHAs.
- Establish baseline tests on candidate bases. Inspect package locks, migrations, auth, routing, workflows and automatic Vercel deployment rules before pushing.
- Use an isolated branch; prefer targeted cherry-picks or reviewed patches, preserve authorship, resolve conflicts semantically, and avoid wholesale overwrites. Review migrations for duplicates and incompatible order.
- Record recovered and intentionally excluded changes with reasons in docs. Verify no feature/regression loss using route inventory and tests.
## Acceptance
- Traceable branch/commit matrix, reproducible baseline and final checks, clean reviewed diff; no force push, branch deletion, production deploy or main merge without approval. If auto-deployment settings cannot be verified, report that risk before release operations.
