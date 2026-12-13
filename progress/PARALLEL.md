# PARALLEL — two developers at once (parallel mode)

_Rules: `docs/plans/parallel-mode.md`. Procedures: `.claude/commands/parallel.md`. Edited only through `pnpm parallel …` (each edit is one commit straight onto main; a rejected push means the other lane got there first). Read by `/resume`, `/checkpoint`, `clear:check`, the pre-push hook and the `merge-steward` agent._

Mode: parallel
Landing: free
Main: green
Staging: open
Done: PX-01, PX-02, P3 brief, fix-parallel-slot, ci-webkit-5, weekly-unsubscribe, fu-B-p4idle, P4 brief, PX-03, fix-rate-google, fu-A-p410a, fix-qa-1212-storage, fu-A-p410b, fix-qa-1212-1, fix-qa-1212-2, fix-qa-1212-4, fix-qa-1212-3, fix-qa-1212-5, fu-B-steward, fix-seed-reset, fu-B-ki359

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
| P4-C close | B | wip/P4-C-close | 2026-12-12 13:07 | docs/evidence/P4-C-close.md src/lib/content-settings.ts src/lib/feedback.ts src/lib/broadcast-text.ts src/features/admin/content/ src/features/admin/broadcasts/ src/features/broadcasts/ src/server/services/content-settings-admin.test.ts src/server/services/content-settings-admin.ts src/server/services/content-settings.ts src/server/services/broadcast-send.ts src/server/services/broadcasts.test.ts src/server/services/broadcasts.ts src/server/repos/broadcasts.ts src/server/services/fraud-monitor.ts src/server/repos/fraud-monitor.ts src/features/admin/fraud/ src/app/(admin)/(pages)/admin/fraud/ src/app/(admin)/(pages)/admin/content/ src/app/(admin)/(pages)/admin/broadcasts/ scripts/lib/fraud-latency-awards.test.ts scripts/lib/fraud-latency-awards.ts tests/integration/content-settings-admin.test.ts tests/integration/content-settings.test.ts tests/integration/broadcasts.test.ts tests/integration/fraud-monitor.test.ts tests/e2e/admin-content.spec.ts tests/e2e/broadcasts.spec.ts tests/e2e/fraud-monitor.spec.ts src/server/jobs/fraud-device-sweep.ts src/server/jobs/fraud-flags.ts src/server/auth/device-signal.ts src/server/ops/sweeps.ts src/server/jobs/ (fraud re-alert sweep) src/server/repos/_base.ts tests/integration/fraud-device-signals.test.ts tests/integration/fraud-flags* src/app/(shop)/(pages)/dashboard/page.tsx src/server/repos/fraud.ts tests/e2e/admin-fraud.spec.ts tests/integration/fraud-device-sweep.test.ts src/features/feedback/guard.test.ts scripts/eslint-scope-rules.test.ts src/app/(admin)/layout.tsx src/features/admin/admin-shell.css tests/e2e/support/occlusion.ts src/app/(customer)/layout.tsx src/app/(shop)/layout.tsx src/components/ui/FiltersDisclosure* src/features/portal/shell/ src/features/admin/shops/ShopsBoard.tsx tests/e2e/portal-shells.spec.ts (fu-B-p4c) (widened 13 Dec 12:55, C-312:) src/server/db/client.ts tests/support/explain.ts tests/scale/fraud-rules.scale.test.ts tests/integration/fraud-award-check.test.ts tests/support/plan-scan.ts tests/support/plan-scan.test.ts |
| P4-10 | A | wip/P4-10 | 2026-12-13 06:27 | src/server/db/demo-*.ts src/server/db/seed-assets/ docs/RUNBOOK.md tests/load/ tests/perf/ progress/FOLLOWUPS.md (A1:) src/features/reviews/review-draft* src/server/services/weekly-owner-email-job.ts src/features/customers/ src/app/(shop)/(pages)/dashboard/customers/ src/lib/customer-export.ts src/server/services/customer-export.ts src/server/services/customer-search* src/server/repos/customers.ts src/server/repos/customer-exports.ts src/server/testing/visits.ts src/app/api/test/[action]/route.ts tests/support/relay.test.ts tests/integration/customer-actions.test.ts tests/e2e/customers.spec.ts drizzle/ (customer search migration) src/features/settings/ProfileCard.tsx (after fix-qa-1212-3 lands) (widened 13 Dec 11:30:) src/features/settings/input.ts src/features/settings/profile-*.test.tsx src/server/repos/shop-settings.ts src/server/services/shop-settings.ts src/server/db/schema/core.ts drizzle/0137* drizzle/concurrent/ tests/authz/settings.authz.test.ts tests/e2e/settings-stale-tab.spec.ts tests/integration/shop-settings.test.ts tests/integration/customers.test.ts tests/integration/customer-search-fold.test.ts tests/scale/customers.scale.test.ts (widened 13 Dec 12:00, A2:) tests/e2e/celebrations.spec.ts docs/plans/p4-10-steps.md (widened 13 Dec 12:21, A2 tabs + KI-253:) src/components/ui/Tabs.tsx src/styles/molten.css (locked) src/styles/molten.test.ts tests/e2e/molten-fields.spec.ts tests/integration/fraud-device-sweep.test.ts (test-only, KI-253; lane B's branch has no unlanded commits) (widened 13 Dec 13:25:) tests/e2e/offers-prompt.spec.ts tests/e2e/plan-states.spec.ts tests/e2e/customers.spec.ts src/components/ui/molten-fields.test.tsx (widened 13 Dec 14:20, A4:) src/server/jobs/images-pipeline.ts src/server/jobs/moderation-notice.ts src/server/repos/jobs.ts src/server/repos/uploads.ts src/server/repos/moderation.ts src/server/notifications/types.ts src/server/notifications/push-payload.ts src/lib/moderation/notices.ts src/lib/moderation/notices.test.ts src/server/services/file-jobs.ts src/server/services/system-page.ts src/features/admin/system/actions.ts tests/integration/listing-uploads.test.ts tests/integration/moderation.test.ts tests/integration/receipt-download.test.ts tests/integration/system-discard-like.test.ts tests/authz/system-discard-like.authz.test.ts (widened 13 Dec 16:54, B:) scripts/gate-phase.ts scripts/gate.test.ts src/server/jobs/connection.ts src/server/jobs/connection.test.ts src/server/security/rate-limit.ts tests/integration/limiter-connection.test.ts |
| fu-B-idle4 | B | wip/fu-B-idle4 | 2026-12-13 16:15 | playwright.config.ts (locked) tests/integration/content-settings.test.ts tests/integration/content-settings-admin.test.ts src/server/services/content-settings.ts src/server/services/content-settings-admin.ts progress/FOLLOWUPS.md progress/KNOWN_ISSUES.md (FOLLOWUPS #361 Chromium date-input locale, #374 content-settings cache-key flake) |

## Shared-file locks
_Files in `LOCK_REQUIRED` (scripts/lib/parallel.ts): package.json, pnpm-lock.yaml, CLAUDE.md, AGENTS.md, root layout, globals.css, molten.css, proxy, next/playwright/eslint/prettier/ts config, tests/e2e/fixtures/, visual snapshots, .github/workflows/. A path ending in `/` locks the folder._

| Path | Lane | Item | Since |
|---|---|---|---|
| src/styles/molten.css | A | P4-10 | 2026-12-13 12:06 |
| playwright.config.ts | B | P4-C close | 2026-12-13 10:39 |
| package.json | B | P4-C close | 2026-12-13 10:50 |
| eslint.config.mjs | A | P4-10 | 2026-12-13 17:35 |
