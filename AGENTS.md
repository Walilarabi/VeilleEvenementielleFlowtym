# FLOWTYM RMS — Agent instructions

Read the existing master skill at .claude/skills/flowtym-revenue-intelligence/SKILL.md before any RMS task. The skills below are repository-local Markdown instructions, not installed external tools. Load the relevant ones explicitly if your agent does not discover .claude/skills automatically.

- [flowtym-git-consolidation](.claude/skills/flowtym-git-consolidation/SKILL.md): Recover Google AI Studio changes and reconcile diverged branches without losing tested work. Use for Git audits, integration and recovery.
- [flowtym-rms-pricing-engine](.claude/skills/flowtym-rms-pricing-engine/SKILL.md): Audit, implement and validate deterministic hotel pricing, forecasting, optimization and explainable recommendations.
- [flowtym-rms-data-kpis](.claude/skills/flowtym-rms-data-kpis/SKILL.md): Design reliable booking ledger, snapshots and KPI calculations for ADR, RevPAR, pickup, pace, lead time and room inventory.
- [flowtym-connectivity-hub](.claude/skills/flowtym-connectivity-hub/SKILL.md): Design provider-agnostic Ports & Adapters integrations for Lighthouse, D-EDGE, PMS and FLOWTYM APIs.
- [flowtym-hybrid-ingestion-n8n](.claude/skills/flowtym-hybrid-ingestion-n8n/SKILL.md): Build reliable manual, CSV/Excel and n8n ingestion, fallback and data reconciliation when hotel API connectivity is absent or interrupted.
- [flowtym-rms-premium-ux](.claude/skills/flowtym-rms-premium-ux/SKILL.md): Preserve Google AI Studio design while improving every RMS screen for premium, responsive, accessible and high-density hotel operations.
- [flowtym-event-market-intelligence](.claude/skills/flowtym-event-market-intelligence/SKILL.md): Audit event intelligence, local demand signals and competitive market analysis for hotel-specific revenue decisions.
- [flowtym-supabase-multitenant-security](.claude/skills/flowtym-supabase-multitenant-security/SKILL.md): Audit Supabase/PostgreSQL and secure hotel isolation, RBAC, RLS, migrations and partner credentials.
- [flowtym-qa-release](.claude/skills/flowtym-qa-release/SKILL.md): Perform evidence-based QA, non-regression, performance checks and GO/NO GO for FLOWTYM RMS without unsafe deployment.

For full RMS recovery: start with Git consolidation, then data/KPIs, pricing, connectivity, hybrid ingestion, event intelligence, UX, security and QA. Work in small tested batches. Preserve existing design and business functions. Resolve disagreements using documented facts and deterministic tests. Do not invent metrics, provider endpoints, test results or live integrations. Do not merge main, deploy production, spend money, write external prices or mutate production DB without explicit authorization. Inspect deployment triggers before publishing a work branch. Use synthetic data for tests. Record blockers rather than stopping unrelated tasks. No secrets or proprietary partner documentation in this public repository.
