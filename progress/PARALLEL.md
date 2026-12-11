# PARALLEL — two developers at once (parallel mode)

_Rules: `docs/plans/parallel-mode.md`. Procedures: `.claude/commands/parallel.md`. Edited only through `pnpm parallel …` (each edit is one commit straight onto main; a rejected push means the other lane got there first). Read by `/resume`, `/checkpoint`, `clear:check`, the pre-push hook and the `merge-steward` agent._

Mode: parallel
Landing: free
Main: green
Staging: open
Done: PX-01, PX-02, P3 brief, fix-parallel-slot, ci-webkit-5, weekly-unsubscribe, fu-B-p4idle, P4 brief, PX-03, fix-rate-google

## Lanes
| Lane | Developer | Match | IDs |
|---|---|---|---|
| A | talha.syed | talha | C-200–299, KI-200–299, H-60–79, T-20–29 |
| B | Badshah | badeshah | C-300–399, KI-300–399, H-80–99, T-30–39 |

## Queues
_In order (human-approved split, 3 Dec 2026; P4 split approved 10 Dec 2026, `docs/plans/p4-parallel.md`). A lane takes its first unfinished item whose requirements are on main; else a later own item that is ready; else the other lane's last ready, unclaimed plain task (fallback). Closes, phase hardening, briefs and process items stay with their lane._

Lane A queue: PX-01, P2-10, PX-02, P2-B close, P2-14, P3 brief, P3-04, P3-05, P3-06, P3-B close, P3-01, P3-02, P3-03, P3-A close, P3-02b, P3-13, P3-10, P3-07, P3-08, P3-C close, P3-09, P3-11, P3-12, P3-D close, P3-14, P3 close, PX-03, P4 brief, P4-01, P4-03, P4-02, P4-04, P4-05, P4-A close, P4-10, P4 close
Lane B queue: P2-12, P2-13, P2-15, P2-C close, P2-16, P2 close, P4-06, P4-07, P4-B close, P4-08, P4-09, P4-C close

## Claims
| Item | Lane | Branch | Since | Areas |
|---|---|---|---|---|
| P4-08 | B | wip/P4-08 | 2026-12-11 10:52 | src/server/jobs/fraud-award-check.ts src/server/jobs/fraud-referral.ts src/server/repos/fraud.ts src/server/services/fraud* src/features/admin/fraud* docs/plans/p4-08.md docs/phases/P4.md tests/integration/fraud-award-check.test.ts tests/e2e/admin-fraud* src/lib/fraud/ src/lib/game/sessions.ts src/lib/game/test-hook.ts src/app/(customer)/(pages)/game/page.tsx src/server/jobs/game-flag.ts src/server/jobs/registry.ts tests/integration/game-db.test.ts tests/integration/game-play.test.ts drizzle/ (0126) src/server/db/schema/ src/lib/sentry-scrub.ts src/server/log.ts src/server/security/keys.ts progress/DECISIONS.md src/app/(admin)/(pages)/admin/fraud/ src/features/admin/fraud/ src/features/admin/overview/ src/lib/admin-overview.ts src/lib/audit-catalog.ts src/lib/retention.ts src/server/repos/retention.ts src/server/repos/dsar.ts src/server/auth/ src/server/env.ts .env.example src/server/notifications/ src/server/services/approvals.ts src/server/services/point-requests.ts src/features/shop/ src/server/jobs/handlers.ts src/server/jobs/scheduler.ts src/server/jobs/worker.ts infra/backup/checks.sql docs/COMPLIANCE.md docs/compliance/ docs/SECURITY.md scripts/eslint-scope-rules.test.ts eslint.config.mjs package.json tests/integration/db-foundation.test.ts tests/integration/rls.test.ts tests/integration/admin-overview.test.ts tests/integration/fraud-* tests/e2e/admin-fraud* docs/phases/P5.md scripts/fraud-latency.ts scripts/lib/fraud-latency* src/app/(customer)/(pages)/game/leaderboard/page.tsx src/app/(customer)/(pages)/wallet/page.tsx src/app/api/test/[action]/route.ts src/features/admin/ReasonDialog.tsx src/features/admin/touch-targets.test.tsx src/features/game/ src/features/portal/routes.ts src/lib/game/test-hook.test.ts src/lib/sentry-scrub.test.ts src/server/db/demo-fraud.ts src/server/db/demo-seed.ts src/server/env.test.ts src/server/jobs/attempts.ts src/server/jobs/fraud-* src/server/log.test.ts src/server/ops/alert-kinds.ts src/server/ops/alerts.ts src/server/ops/sweeps.ts src/server/repos/_base.ts src/server/repos/approvals.ts src/server/repos/fraud-monitor.ts src/server/repos/game.ts src/server/repos/point-requests.ts src/server/repos/referrals.ts src/server/security/keys.test.ts src/server/services/flags-request* src/server/services/game.ts src/server/services/notification-inbox.ts src/server/testing/admin-overview.ts src/server/testing/fraud.ts src/server/testing/notification-samples.ts tests/authz/fraud.authz.test.ts tests/e2e/portal-pages.spec.ts tests/e2e/portal-shells.spec.ts tests/e2e/support/fraud-flag-job-run.ts tests/e2e/support/visual-admin-board.css tests/integration/alerts.test.ts tests/integration/demo-seed.test.ts tests/integration/game-shops.test.ts tests/integration/jobs.test.ts tests/scale/fraud-rules.scale.test.ts docs/RUNBOOK.md progress/MAP.md |
| P4-04 | A | wip/P4-04 | 2026-12-11 17:23 | docs/phases/P4-04-plan.md docs/phases/P4.md drizzle/ (0127, renumbered by whoever lands second) src/server/db/schema/listings.ts tests/integration/moderation-db.test.ts tests/integration/dsar-export.test.ts src/server/db/schema/moderation.ts src/server/db/schema/index.ts src/lib/moderation/ src/lib/content-settings.ts src/server/{repos,services}/content-settings.ts src/server/{repos,services}/moderation* src/server/{repos,services}/reports* src/server/services/listings.ts src/server/repos/listings.ts src/server/services/listing-reveal.ts src/server/services/marketplace-gate.ts src/features/marketplace/ src/features/admin/moderation/ src/app/(admin)/(pages)/admin/moderation/ src/features/admin/overview/ src/lib/admin-overview.ts src/server/{repos,services}/admin-overview.ts src/lib/audit-catalog.ts src/server/notifications/ src/components/ui/BottomSheet* src/features/{join/JoinSheet,shop/ReceiptSheet}.tsx src/server/repos/{retention,dsar}.ts docs/COMPLIANCE.md docs/SECURITY.md infra/backup/checks.sql infra/postgres/bootstrap.sql src/server/boot.ts tests/integration/{moderation*,reports*,rls,db-foundation,admin-overview}* tests/authz/moderation* tests/e2e/{marketplace*,moderation*,bottom-sheet*} progress/DECISIONS.md | src/features/moderation/ src/server/jobs/moderation-notice.ts src/server/jobs/handlers.ts src/server/jobs/registry.ts src/lib/retention.ts src/server/repos/uploads.ts src/server/security/counted-places.ts src/server/services/listing-limits.ts src/server/services/listing-photos.ts src/server/testing/notification-samples.ts tests/integration/audit-checklist.test.ts docs/COMPLIANCE.md

## Shared-file locks
_Files in `LOCK_REQUIRED` (scripts/lib/parallel.ts): package.json, pnpm-lock.yaml, CLAUDE.md, AGENTS.md, root layout, globals.css, molten.css, proxy, next/playwright/eslint/prettier/ts config, tests/e2e/fixtures/, visual snapshots, .github/workflows/. A path ending in `/` locks the folder._

| Path | Lane | Item | Since |
|---|---|---|---|
| package.json | B | P4-08 | 2026-12-11 20:03 |
| eslint.config.mjs | B | P4-08 | 2026-12-11 20:03 |
| tests/e2e/portal-shells.spec.ts-snapshots/ | B | P4-08 | 2026-12-11 20:06 |
