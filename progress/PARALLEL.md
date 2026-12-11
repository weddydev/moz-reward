# PARALLEL — two developers at once (parallel mode)

_Rules: `docs/plans/parallel-mode.md`. Procedures: `.claude/commands/parallel.md`. Edited only through `pnpm parallel …` (each edit is one commit straight onto main; a rejected push means the other lane got there first). Read by `/resume`, `/checkpoint`, `clear:check`, the pre-push hook and the `merge-steward` agent._

Mode: parallel
Landing: free
Main: RED by Badshah — main CI 48887662778 (P4-08 merge 8b3975cb): gilded-gate [PD-09] @perf long task 82/78.5 ms > 75 on desktop1440 (KI-70 contention suspected; P4-08 touches no gate file); spec-repeat x15 + failed-job rerun dispatched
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
| P4-04 | A | wip/P4-04 | 2026-12-11 17:23 | docs/phases/P4-04-plan.md docs/phases/P4.md drizzle/ (0127, renumbered by whoever lands second) src/server/db/schema/listings.ts tests/integration/moderation-db.test.ts tests/integration/dsar-export.test.ts src/server/db/schema/moderation.ts src/server/db/schema/index.ts src/lib/moderation/ src/lib/content-settings.ts src/server/{repos,services}/content-settings.ts src/server/{repos,services}/moderation* src/server/{repos,services}/reports* src/server/services/listings.ts src/server/repos/listings.ts src/server/services/listing-reveal.ts src/server/services/marketplace-gate.ts src/features/marketplace/ src/features/admin/moderation/ src/app/(admin)/(pages)/admin/moderation/ src/features/admin/overview/ src/lib/admin-overview.ts src/server/{repos,services}/admin-overview.ts src/lib/audit-catalog.ts src/server/notifications/ src/components/ui/BottomSheet* src/features/{join/JoinSheet,shop/ReceiptSheet}.tsx src/server/repos/{retention,dsar}.ts docs/COMPLIANCE.md docs/SECURITY.md infra/backup/checks.sql infra/postgres/bootstrap.sql src/server/boot.ts tests/integration/{moderation*,reports*,rls,db-foundation,admin-overview}* tests/authz/moderation* tests/e2e/{marketplace*,moderation*,bottom-sheet*} progress/DECISIONS.md src/components/ui/Overlay.tsx src/components/ui/sheet-history.ts src/features/age/AgeCheck.tsx src/features/feedback/FeedbackDetail.tsx src/features/rewards/RedeemSheet.tsx src/features/offers-feed/OfferDetailPage.tsx src/features/shop/MembershipControls.tsx src/features/shop/ReceiptSheet.tsx src/app/(customer)/(pages)/market/ src/server/services/listing-own.ts src/server/testing/moderation.ts tests/authz/market-routes* tests/integration/listing-own* src/features/portal/routes* tests/e2e/portal-pages.spec.ts src/app/api/test/[action]/route.ts src/app/(admin)/ src/lib/admin-overview.ts | src/features/moderation/ src/server/jobs/moderation-notice.ts src/server/jobs/handlers.ts src/server/jobs/registry.ts src/lib/retention.ts src/server/repos/uploads.ts src/server/security/counted-places.ts src/server/services/listing-limits.ts src/server/services/listing-photos.ts src/server/testing/notification-samples.ts tests/integration/audit-checklist.test.ts docs/COMPLIANCE.md

## Shared-file locks
_Files in `LOCK_REQUIRED` (scripts/lib/parallel.ts): package.json, pnpm-lock.yaml, CLAUDE.md, AGENTS.md, root layout, globals.css, molten.css, proxy, next/playwright/eslint/prettier/ts config, tests/e2e/fixtures/, visual snapshots, .github/workflows/. A path ending in `/` locks the folder._

| Path | Lane | Item | Since |
|---|---|---|---|
| — | — | — | — |
