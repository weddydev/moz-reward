# PARALLEL — two developers at once (parallel mode)

_Rules: `docs/plans/parallel-mode.md`. Procedures: `.claude/commands/parallel.md`. Edited only through `pnpm parallel …` (each edit is one commit straight onto main; a rejected push means the other lane got there first). Read by `/resume`, `/checkpoint`, `clear:check`, the pre-push hook and the `merge-steward` agent._

Mode: parallel
Landing: free
Main: green
Staging: open
Done: PX-01, PX-02, P3 brief, fix-parallel-slot, ci-webkit-5, weekly-unsubscribe, fu-B-p4idle, P4 brief, PX-03, fix-rate-google, fu-A-p410a, fix-qa-1212-storage, fu-A-p410b, fix-qa-1212-1, fix-qa-1212-2, fix-qa-1212-4, fix-qa-1212-3, fix-qa-1212-5, fu-B-steward, fix-seed-reset, fu-B-ki359, P5 brief, fu-B-pwa-staging, fu-B-idle4, fix-main-1213

## Lanes
| Lane | Developer | Match | IDs |
|---|---|---|---|
| A | talha.syed | talha | C-200–299, KI-200–299, H-60–79, H-100–119, T-20–29 |
| B | Badshah | badeshah | C-300–399, KI-300–399, H-80–99, H-120–139, T-30–39 |

## Queues
_In order (human-approved split, 3 Dec 2026; P4 split approved 10 Dec 2026, `docs/plans/p4-parallel.md`; P5 split 13 Dec 2026 on the human's word, `docs/plans/p5-parallel.md`, P5 may start before the P4 close). A lane takes its first unfinished item whose requirements are on main; else a later own item that is ready; else the other lane's last ready, unclaimed plain task (fallback). Closes, phase hardening, briefs and process items stay with their lane._

Lane A queue: PX-01, P2-10, PX-02, P2-B close, P2-14, P3 brief, P3-04, P3-05, P3-06, P3-B close, P3-01, P3-02, P3-03, P3-A close, P3-02b, P3-13, P3-10, P3-07, P3-08, P3-C close, P3-09, P3-11, P3-12, P3-D close, P3-14, P3 close, PX-03, P4 brief, P4-01, P4-03, P4-02, P4-04, P4-05, P4-A close, P4-10, P5 brief, P4 close, P5-07, P5-08, P5-12, P5-11, P5-13, P5-14, P5-D close, P5 close
Lane B queue: P2-12, P2-13, P2-15, P2-C close, P2-16, P2 close, P4-06, P4-07, P4-B close, P4-08, P4-09, P4-C close, P5-05, P5-06, P5-B close, P5-02, P5-01, P5-03, P5-04, P5-A close, P5-09, P5-10, P5-C close

## Claims
| Item | Lane | Branch | Since | Areas |
|---|---|---|---|---|
| P5-06 | B | wip/P5-06 | 2026-12-14 01:43 | docs/COMPLIANCE_REPORT.md docs/compliance/ src/lib/compliance/ tests/integration/compliance* tests/integration/review-incentive* src/features/reviews/*.test.ts progress/DECISIONS.md progress/HUMAN_TASKS.md docs/plans/p5-06.md (widened 14 Dec 08:10, compliance pass M1 + step D tests:) src/features/announcements/ src/server/repos/marketing.ts src/server/services/announcements* tests/integration/announcements* src/features/feedback/guard.test.ts src/features/game/free-to-play.test.ts tests/integration/moderation* tests/integration/integrity* tests/integration/erasure* (widened 14 Dec 08:20, M1 incl. offer notices:) src/lib/announcements.ts src/lib/announcements.test.ts src/server/services/offers.ts src/app/(shop)/(pages)/dashboard/announcements/page.tsx tests/integration/offer-notices.test.ts (widened 14 Dec 09:21, step E backups wording:) src/content/legal/privacy-policy.ts src/content/legal/*.test.ts docs/phases/P5.md progress/FOLLOWUPS.md |
| P5-01 | A | wip/P5-01 | 2026-12-14 09:41 | src/app/(customer)/(pages)/me/ src/app/(public)/my-data/ src/app/(public)/delete-account/ src/app/(public)/help/ src/features/me/ src/features/account/ src/features/preferences/ src/features/consent/ src/server/services/customer-export.ts src/server/services/dsar-download.ts src/server/services/erasure.ts src/server/services/sessions.ts src/server/services/account-* src/server/services/complaints* src/server/repos/customers.ts src/server/repos/customer-exports.ts src/server/repos/dsar.ts src/server/repos/erasure.ts src/server/repos/profiles.ts src/server/repos/sessions.ts src/server/repos/consents.ts src/server/repos/complaints* src/lib/dsar.ts src/lib/age.ts tests/integration/dsar-export* tests/integration/account-* tests/integration/complaints* tests/e2e/me* tests/e2e/delete-account* tests/e2e/account-* docs/plans/p5-01.md (widened 14 Dec 09:50, security design check:) drizzle/0139_* drizzle/0140_* drizzle/meta/ src/server/db/schema/customer-admin.ts src/server/db/schema/data-complaints.ts src/server/authz/policies.ts src/server/authz/policies.test.ts src/server/auth/account-state.ts src/server/jobs/erasure-job.ts src/server/jobs/erasure-backstop* src/server/jobs/registry.ts src/server/jobs/dsar-export-job.ts src/worker/index.ts src/server/repos/data-requests.ts src/server/services/data-requests.ts src/server/services/membership.ts src/server/services/staff-invites.ts src/server/services/profile* src/server/emails/ src/features/auth/SignedInDevices.tsx src/lib/game/best.ts tests/integration/authz* tests/integration/migrations* docs/RUNBOOK.md (widened 14 Dec 09:53, step B notes:) src/server/jobs/handlers.ts src/server/jobs/scheduler.ts src/server/jobs/erasure-backstop* src/server/authz/index.ts src/lib/audit-catalog.ts src/server/repos/account-deletion.ts tests/integration/account-deletion* (widened 14 Dec 10:25, step B wiring:) infra/backup/checks.sql infra/postgres/bootstrap.sql src/server/boot.ts src/server/auth/auth.ts src/server/auth/link-confirm.ts src/app/(public)/sign-in/link-expired/page.tsx src/lib/customer-admin.ts src/server/ops/alert-kinds.ts src/server/ops/sweeps.ts src/server/security/alert.ts tests/integration/jobs.test.ts tests/integration/rls.test.ts tests/authz/account-deletion* (widened 14 Dec 11:26, step C:) src/features/auth/session-actions.ts src/features/auth/DeviceList.tsx tests/integration/signed-in-devices* tests/authz/me* tests/authz/profile* tests/authz/sessions* tests/integration/profile* src/lib/me-notices.ts src/lib/me-notices.test.ts src/lib/marketing-consent.ts src/lib/marketing-consent.test.ts src/lib/consent-versions.ts src/lib/consent-versions.test.ts src/features/join/ src/features/notifications/offers-prompt.test.tsx src/features/notifications/NotificationSettings.tsx src/app/(customer)/(pages)/notifications/settings/ docs/PRODUCT.md (widened 14 Dec 11:56, watcher + step D:) src/server/services/me-notices.ts src/server/services/me-stats* src/server/repos/me-stats* src/features/auth/SignOutButton.tsx src/features/auth/clear-device* src/features/help/ src/content/help* tests/e2e/help* tests/e2e/privacy* tests/e2e/age-links* tests/integration/me-* |

## Shared-file locks
_Files in `LOCK_REQUIRED` (scripts/lib/parallel.ts): package.json, pnpm-lock.yaml, CLAUDE.md, AGENTS.md, root layout, globals.css, molten.css, proxy, next/playwright/eslint/prettier/ts config, tests/e2e/fixtures/, visual snapshots, .github/workflows/. A path ending in `/` locks the folder._

| Path | Lane | Item | Since |
|---|---|---|---|
| — | — | — | — |
