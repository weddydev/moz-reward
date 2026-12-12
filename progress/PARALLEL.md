# PARALLEL — two developers at once (parallel mode)

_Rules: `docs/plans/parallel-mode.md`. Procedures: `.claude/commands/parallel.md`. Edited only through `pnpm parallel …` (each edit is one commit straight onto main; a rejected push means the other lane got there first). Read by `/resume`, `/checkpoint`, `clear:check`, the pre-push hook and the `merge-steward` agent._

Mode: parallel
Landing: P4-A close by talha.syed since 2026-12-12 13:42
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
| P4-09 | B | wip/P4-09 | 2026-12-12 06:14 | docs/plans/p4-09.md docs/phases/P4.md src/lib/content-settings.ts src/server/services/content-settings* src/server/services/broadcasts.ts src/server/services/feedback.ts src/server/services/review-help.ts src/server/services/game.ts src/server/services/fraud-monitor.ts src/server/repos/fraud-monitor.ts src/server/auth/device-signal* src/lib/feedback.ts src/lib/plan-state.ts src/features/admin/content/ src/features/admin/broadcasts/ src/app/(admin)/(pages)/admin/content/ src/app/(admin)/(pages)/admin/broadcasts/ src/features/reviews/ src/features/offers/BannerBuilder.tsx src/lib/offers/ src/features/dashboard/ src/server/notifications/ src/server/jobs/ src/server/db/schema/broadcasts.ts src/server/db/schema/index.ts src/server/testing/ src/app/api/test/[action]/route.ts drizzle/ (0130/0131) src/lib/retention.ts src/server/repos/retention* scripts/lib/fraud-latency-awards* tests/integration/content-settings* tests/integration/broadcasts* tests/integration/fraud-device-signals.test.ts tests/integration/fraud-monitor.test.ts tests/authz/content.authz.test.ts tests/authz/broadcasts.authz.test.ts tests/e2e/admin-content.spec.ts tests/e2e/broadcasts.spec.ts docs/SECURITY.md docs/COMPLIANCE.md docs/RUNBOOK.md src/server/repos/admin-customers.ts src/server/services/admin-customers.ts src/server/repos/dsar.ts src/lib/audit-catalog.ts src/lib/fraud/flags.ts src/features/offers/OfferEditor.tsx src/app/(shop)/**/offers/ src/app/(customer)/(pages)/shops/[id]/page.tsx infra/backup/checks.sql src/server/db/demo-engagement.ts src/server/integrations/ai/draft-writer.ts src/server/repos/content-settings.ts tests/authz/feedback.authz.test.ts tests/integration/rls.test.ts tests/integration/rls-broadcasts.test.ts tests/integration/db-foundation.test.ts tests/integration/retention.test.ts tests/integration/review-help.test.ts tests/integration/feedback.test.ts tests/integration/admin-customers.test.ts tests/integration/test-api.test.ts src/features/feedback/guard.test.ts src/features/offers/offers-board.test.tsx src/server/repos/game.ts tests/support/read-setting-child.ts src/server/auth/step-up.ts src/server/services/flags.ts src/server/services/notice-sweep.ts src/server/services/content-settings-admin.ts src/server/repos/broadcasts.ts src/server/repos/notifications.ts src/server/ops/sweeps.ts src/server/ops/alert-kinds.ts src/server/security/alert.ts src/server/db/pg-error.ts src/lib/broadcast-hash.ts src/lib/broadcast-text.ts |
| P4-A close | A | wip/P4-A-close | 2026-12-12 11:33 | docs/phases/P4-A-close.md src/features/marketplace/ src/features/moderation/ src/features/legal/ src/content/legal/ src/lib/marketplace/ src/lib/moderation/ src/app/(customer)/(pages)/market/ tests/e2e/vault.spec.ts tests/e2e/marketplace-legal.spec.ts tests/e2e/marketplace-reveal.spec.ts tests/e2e/marketplace-sell.spec.ts tests/e2e/marketplace.spec.ts docs/PHASES.md drizzle/0130_p4_a_close_moderation.sql drizzle/meta/ src/server/repos/moderation.ts src/server/services/moderation.ts src/server/services/moderation-own.ts src/app/(admin)/(pages)/admin/moderation/[id]/ src/app/(customer)/(pages)/me/page.tsx scripts/parallel-migrations.ts scripts/parallel.test.ts scripts/ci/playwright-install.sh tests/integration/moderation-db.test.ts tests/integration/listings-db.test.ts |

## Shared-file locks
_Files in `LOCK_REQUIRED` (scripts/lib/parallel.ts): package.json, pnpm-lock.yaml, CLAUDE.md, AGENTS.md, root layout, globals.css, molten.css, proxy, next/playwright/eslint/prettier/ts config, tests/e2e/fixtures/, visual snapshots, .github/workflows/. A path ending in `/` locks the folder._

| Path | Lane | Item | Since |
|---|---|---|---|
| — | — | — | — |
