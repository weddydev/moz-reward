# PARALLEL — two developers at once (parallel mode)

_Rules: `docs/plans/parallel-mode.md`. Procedures: `.claude/commands/parallel.md`. Edited only through `pnpm parallel …` (each edit is one commit straight onto main; a rejected push means the other lane got there first). Read by `/resume`, `/checkpoint`, `clear:check`, the pre-push hook and the `merge-steward` agent._

Mode: parallel
Landing: P4-03 by talha.syed since 2026-12-11 15:30
Main: green
Staging: open
Done: PX-01, PX-02, P3 brief, fix-parallel-slot, ci-webkit-5, weekly-unsubscribe, fu-B-p4idle, P4 brief, PX-03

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
| P4-B close | B | wip/P4-B-close | 2026-12-10 22:32 | progress/ docs/PHASES.md docs/phases/P4.md progress/DECISIONS.md src/features/game/ src/lib/game/ src/server/repos/game.ts src/server/services/game.ts src/features/wallet/GameCard.tsx tests/e2e/game* tests/e2e/support/occlusion.ts tests/integration/game-play.test.ts tests/integration/game-db.test.ts tests/support/game-plays.ts tests/support/uk-clock.ts (P4-B close; fix batch on wip/P4-B-close) |
| P4-03 | A | wip/P4-03 | 2026-12-11 06:32 | docs/phases/P4-03-plan.md drizzle/ (0126) drizzle/concurrent/0126_* infra/postgres/bootstrap.sql infra/backup/checks.sql src/server/boot.ts src/server/db/schema/{age,listings,index}.ts src/lib/age.ts src/lib/retention.ts src/server/repos/{retention,dsar,listing-reads,listings}.ts src/server/services/{reveal,age,listing-reads,listings}*.ts src/features/marketplace/ src/app/(customer)/(pages)/market/ src/app/(customer)/(pages)/me/ src/app/api/market/ src/server/authz/ src/server/security/ (reveal limits) src/lib/sentry-scrub.ts docs/COMPLIANCE.md (§2, §7) docs/PRODUCT.md (§3, §13 wording) docs/SECURITY.md (§6 rows) tests/integration/{reveals-age-db,db-foundation,rls,listings-db,listing-lifecycle,listing-uploads}.test.ts tests/authz/ (reveal, age) tests/e2e/marketplace*.spec.ts src/features/age/ src/server/repos/age.ts src/lib/audit-catalog.ts (one entry) docs/PRODUCT.md (§17 line) src/lib/time.ts (read) src/app/api/market/reveal/ src/lib/marketplace/reveal.ts src/server/repos/listing-reveals.ts src/server/services/listing-reveal*.ts src/server/actionTemplate.ts (readJsonBody export) src/server/security/turnstile.ts (action check) src/server/log.ts (redaction) src/server/services/phone.ts (formatUkNational) tests/integration/listing-reveal.test.ts tests/authz/listing-reveal.authz.test.ts tests/integration/age-confirm.test.ts tests/authz/age.authz.test.ts src/server/log.test.ts src/server/services/phone.test.ts src/server/security/turnstile.test.ts src/lib/sentry-scrub.test.ts src/server/services/listing-own.ts tests/integration/listing-hide.test.ts src/features/admin/customers/CustomerAgeCheck.tsx src/app/(admin)/(pages)/admin/customers/[id]/page.tsx (age-check row) src/features/me/ (age row) docs/compliance/{DPIA,ROPA,DSAR_AND_ERASURE}.md docs/phases/P5.md (P5-01 line, C-220) src/app/api/test/[action]/route.ts src/server/testing/marketplace.ts src/lib/marketplace/listing.ts tests/authz/listings.authz.test.ts tests/integration/health.test.ts (KI-241) progress/CARRIED_LATER.md (C-219, C-220) |
| P4-08 | B | wip/P4-08 | 2026-12-11 10:52 | src/server/jobs/fraud-award-check.ts src/server/jobs/fraud-referral.ts src/server/repos/fraud.ts src/server/services/fraud* src/features/admin/fraud* src/app/(admin) docs/plans/p4-08.md docs/phases/P4.md tests/integration/fraud-award-check.test.ts tests/e2e/admin-fraud* src/lib/fraud/ src/lib/game/sessions.ts src/lib/game/test-hook.ts src/app/(customer)/(pages)/game/page.tsx src/server/jobs/game-flag.ts src/server/jobs/registry.ts tests/integration/game-db.test.ts tests/integration/game-play.test.ts drizzle/ (0126) src/server/db/schema/ src/lib/sentry-scrub.ts src/server/log.ts src/server/security/keys.ts progress/DECISIONS.md |
| P4-02 | A | wip/P4-02 | 2026-12-11 15:24 | src/server/services/uploads.ts src/server/security/upload-quota.ts src/app/api/uploads/ src/app/api/market/uploads/ src/features/marketplace/{PhotoSlots,SellForm}.tsx src/features/marketplace/sell-hydration.test.tsx src/app/api/test/[action]/route.ts (market-upload-quota) src/server/testing/marketplace.ts docs/SECURITY.md (§6 Upload URL row) docs/phases/P4.md (P4-02 section) progress/{DECISIONS,KNOWN_ISSUES,MAP,CARRIED_LATER}.md tests/integration/upload-quota.test.ts tests/authz/listing-uploads.authz.test.ts tests/e2e/marketplace-sell.spec.ts (stacked on wip/P4-03) |

## Shared-file locks
_Files in `LOCK_REQUIRED` (scripts/lib/parallel.ts): package.json, pnpm-lock.yaml, CLAUDE.md, AGENTS.md, root layout, globals.css, molten.css, proxy, next/playwright/eslint/prettier/ts config, tests/e2e/fixtures/, visual snapshots, .github/workflows/. A path ending in `/` locks the folder._

| Path | Lane | Item | Since |
|---|---|---|---|
| eslint.config.mjs | B | P4-B close | 2026-12-11 12:35 |
