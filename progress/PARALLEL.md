# PARALLEL — two developers at once (parallel mode)

_Rules: `docs/plans/parallel-mode.md`. Procedures: `.claude/commands/parallel.md`. Edited only through `pnpm parallel …` (each edit is one commit straight onto main; a rejected push means the other lane got there first). Read by `/resume`, `/checkpoint`, `clear:check`, the pre-push hook and the `merge-steward` agent._

Mode: parallel
Landing: fix-qa-1212-1 by talha.syed since 2026-12-12 22:06
Main: green
Staging: open
Done: PX-01, PX-02, P3 brief, fix-parallel-slot, ci-webkit-5, weekly-unsubscribe, fu-B-p4idle, P4 brief, PX-03, fix-rate-google, fu-A-p410a, fix-qa-1212-storage, fu-A-p410b

## Lanes
| Lane | Developer | Match | IDs |
|---|---|---|---|
| A | talha.syed | talha | C-200–299, KI-200–299, H-60–79, T-20–29 |
| B | Badshah | badeshah | C-300–399, KI-300–399, H-80–99, T-30–39 |

## Queues
_In order (human-approved split, 3 Dec 2026; P4 split approved 10 Dec 2026, `docs/plans/p4-parallel.md`). A lane takes its first unfinished item whose requirements are on main; else a later own item that is ready; else the other lane's last ready, unclaimed plain task (fallback). Closes, phase hardening, briefs and process items stay with their lane._

Lane A queue: PX-01, P2-10, PX-02, P2-B close, P2-14, P3 brief, P3-04, P3-05, P3-06, P3-B close, P3-01, P3-02, P3-03, P3-A close, P3-02b, P3-13, P3-10, P3-07, P3-08, P3-C close, P3-09, P3-11, P3-12, P3-D close, P3-14, P3 close, PX-03, P4 brief, P4-01, P4-03, P4-02, P4-04, P4-05, P4-A close, fix-qa-1212-1, fix-qa-1212-2, fix-qa-1212-3, fix-qa-1212-4, fix-qa-1212-5, P4-10, P4 close
Lane B queue: P2-12, P2-13, P2-15, P2-C close, P2-16, P2 close, P4-06, P4-07, P4-B close, P4-08, P4-09, P4-C close

## Claims
| Item | Lane | Branch | Since | Areas |
|---|---|---|---|---|
| P4-C close | B | wip/P4-C-close | 2026-12-12 13:07 | docs/evidence/P4-C-close.md src/lib/content-settings.ts src/lib/feedback.ts src/lib/broadcast-text.ts src/features/admin/content/ src/features/admin/broadcasts/ src/features/broadcasts/ src/server/services/content-settings-admin.test.ts src/server/services/content-settings-admin.ts src/server/services/content-settings.ts src/server/services/broadcast-send.ts src/server/services/broadcasts.test.ts src/server/services/broadcasts.ts src/server/repos/broadcasts.ts src/server/services/fraud-monitor.ts src/server/repos/fraud-monitor.ts src/features/admin/fraud/ src/app/(admin)/(pages)/admin/fraud/ src/app/(admin)/(pages)/admin/content/ src/app/(admin)/(pages)/admin/broadcasts/ scripts/lib/fraud-latency-awards.test.ts scripts/lib/fraud-latency-awards.ts tests/integration/content-settings-admin.test.ts tests/integration/content-settings.test.ts tests/integration/broadcasts.test.ts tests/integration/fraud-monitor.test.ts tests/e2e/admin-content.spec.ts tests/e2e/broadcasts.spec.ts tests/e2e/fraud-monitor.spec.ts src/server/jobs/fraud-device-sweep.ts src/server/jobs/fraud-flags.ts src/server/auth/device-signal.ts src/server/ops/sweeps.ts src/server/jobs/ (fraud re-alert sweep) src/server/repos/_base.ts tests/integration/fraud-device-signals.test.ts tests/integration/fraud-flags* src/app/(shop)/(pages)/dashboard/page.tsx |
| fix-qa-1212-1 | A | wip/fix-qa-1212-1 | 2026-12-12 20:34 | drizzle/0133 infra/backup/checks.sql infra/postgres/bootstrap.sql src/app/(admin)/(pages)/admin/qr-nfc/ src/app/(admin)/(pages)/admin/shops/[id]/page.tsx src/features/admin/plans/ src/features/admin/qr-nfc/ src/features/admin/system/ src/features/customers/CustomerExport.tsx src/features/files/ src/features/kit/ src/features/offers/OfferEditor.tsx src/features/share-cards/deliver.ts src/features/shop/MemberShopPage.tsx src/features/shop/ReceiptSheet.tsx src/features/uploads/upload-client.ts src/lib/audit-catalog.ts src/lib/customer-export.ts src/lib/file-download.ts src/lib/kit.ts src/lib/offers/rules.ts src/server/auth/step-up.ts src/server/boot.ts src/server/db/demo-engagement.ts src/server/db/schema/outbox.ts src/server/jobs/customer-export-job.ts src/server/jobs/handlers.ts src/server/repos/failed-jobs.ts src/server/repos/file-jobs.ts src/server/services/audit.ts src/server/services/{credit-note,invoice,receipt}-download.ts src/server/services/customer-export.ts src/server/services/file-jobs.ts src/server/services/shop-kit.ts src/server/services/system-page.ts src/server/services/tag-batches.ts src/server/services/uploads.ts tests/e2e/{applications,celebrations,credit-notes,requests,shop-page}.spec.ts tests/integration/rls.test.ts |
| fix-qa-1212-2 | A | wip/fix-qa-1212-2 | 2026-12-12 20:34 | src/app/(customer)/(pages)/me/page.tsx src/app/(customer)/(pages)/offers/[id]/page.tsx src/app/(customer)/(pages)/scan/ src/features/me/SettingsCard.tsx src/features/offer-claims/ src/features/scan/ src/components/ui/Dock.tsx src/server/repos/own-offers.ts src/server/services/own-offers.ts tests/e2e/{member-card,offer-claims,scan}.spec.ts tests/integration/own-offers.test.ts |
| fix-qa-1212-3 | A | wip/fix-qa-1212-3 | 2026-12-12 21:33 | drizzle/0134 src/lib/social-links.ts src/features/settings/ src/server/services/shop-settings.ts src/server/repos/shops.ts src/server/db/schema/core.ts src/features/landing/ src/app/(public)/s/[code]/page.tsx src/app/(shop)/(pages)/dashboard/settings/ src/features/install/ src/server/db/demo-seed.ts src/lib/audit-catalog.ts tests/e2e/{shop-landing,settings,install}.spec.ts tests/integration/{shop-settings,shop-landing}.test.ts |
| fix-qa-1212-4 | A | wip/fix-qa-1212-4 | 2026-12-12 21:44 | src/features/reviews/ src/components/ui/RatingChoices.tsx src/features/landing/ src/app/(public)/s/[code]/page.tsx src/server/services/review-help-route.ts src/server/services/review-help.ts src/app/api/review-help/ src/features/join/ src/features/offers-feed/ src/features/shop/MemberShopPage.tsx src/server/services/marketing-consent.ts src/server/db/demo-engagement.ts src/server/db/seed.ts tests/e2e/{reviews,join,offers-feed}.spec.ts tests/integration/{review-help,marketing-consent}.test.ts |

## Shared-file locks
_Files in `LOCK_REQUIRED` (scripts/lib/parallel.ts): package.json, pnpm-lock.yaml, CLAUDE.md, AGENTS.md, root layout, globals.css, molten.css, proxy, next/playwright/eslint/prettier/ts config, tests/e2e/fixtures/, visual snapshots, .github/workflows/. A path ending in `/` locks the folder._

| Path | Lane | Item | Since |
|---|---|---|---|
| eslint.config.mjs | B | P4-C close | 2026-12-12 13:19 |
