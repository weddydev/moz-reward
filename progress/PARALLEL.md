# PARALLEL — two developers at once (parallel mode)

_Rules: `docs/plans/parallel-mode.md`. Procedures: `.claude/commands/parallel.md`. Edited only through `pnpm parallel …` (each edit is one commit straight onto main; a rejected push means the other lane got there first). Read by `/resume`, `/checkpoint`, `clear:check`, the pre-push hook and the `merge-steward` agent._

Mode: parallel
Landing: P4-07 by Badshah since 2026-12-10 22:30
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
| P4-01 | A | wip/P4-01 | 2026-12-10 17:18 | src/lib/marketplace/ src/lib/content-settings.ts src/server/services/flags.ts (marketplace key; P4-06 adds game_paused: second lander merges) src/features/marketplace/ src/app/(customer)/(pages)/marketplace/ src/server/db/schema/listings.ts src/server/db/schema/content-settings.ts src/server/repos/listings.ts src/server/services/listings.ts src/server/services/content-settings.ts drizzle/ (migration) src/server/db/seed.ts (HOT) src/lib/retention.ts src/lib/dsar.ts src/server/repos/erasure.ts (marketplace hooks) customer nav Marketplace entry tests/e2e/marketplace*.spec.ts src/lib/uploads.ts src/server/repos/uploads.ts src/server/services/uploads.ts src/server/images/process.ts src/server/jobs/images-pipeline.ts src/server/db/schema/core.ts src/server/db/schema/index.ts infra/postgres/bootstrap.sql src/server/boot.ts infra/backup/checks.sql docs/phases/P4.md scripts/check-migrations.ts scripts/check-migrations.test.ts src/server/repos/content-settings.ts src/app/api/market/ src/app/(customer)/(pages)/market/ src/server/authz/ (marketplace policies) src/server/services/listing-*.ts src/server/services/marketplace-gate.ts src/server/jobs/{dsar-export-job,handlers,registry,reencrypt}.ts src/server/repos/dsar.ts src/server/security/field-keys.ts src/proxy.test.ts src/server/integrations/postcodes/index.ts src/server/log.ts tests/integration/listing*.test.ts tests/authz/listings.authz.test.ts src/server/repos/listing-reads.ts src/server/db/pg-error.ts src/app/(customer)/(pages)/me/page.tsx tests/integration/rls.test.ts (definer list) src/server/repos/retention.ts src/server/services/retention-job.ts src/server/jobs/erasure-job.ts src/server/ops/sweeps.ts src/server/ops/sweeps.test.ts drizzle/concurrent/ (0121, 0124) tests/integration/{db-foundation,content-settings,uploads,key-rotation}.test.ts tests/authz/listing-uploads.authz.test.ts src/app/(customer)/layout.tsx src/features/portal/routes.ts src/features/portal/routes.test.ts src/server/portal/gate.ts src/app/api/test/[action]/route.ts (shared; mechanical merge) src/server/testing/marketplace.ts tests/authz/market-routes.authz.test.ts tests/e2e/portal-pages.spec.ts tests/e2e/support/server-env.ts src/features/uploads/upload-client.ts src/server/testing/uploads.ts docs/phases/P4-01-plan.md docs/evidence/P4-01-criteria.md |
| P4-07 | B | wip/P4-07 | 2026-12-10 21:06 | src/lib/game/ src/features/game/ src/app/(customer)/(pages)/game/ src/server/db/schema/game.ts src/server/repos/game.ts src/server/services/game.ts src/server/jobs/game-*.ts drizzle/ (migration) src/server/db/seed.ts (HOT: game_rewards flag + platform game settings) src/lib/retention.ts src/server/repos/retention.ts src/server/repos/dsar.ts (game hooks; second lander merges) src/features/loyalty/ + src/app/(shop)/(pages)/dashboard/loyalty/ (game reward card) src/server/jobs registry (game jobs) docs/SECURITY.md §6 rows tests/authz/game.authz.test.ts tests/e2e/game*.spec.ts tests/support/game-plays.ts infra/postgres/bootstrap.sql src/server/boot.ts infra/backup/checks.sql (roles moz_game, moz_game_board) tests/integration/db-foundation.test.ts tests/integration/rls.test.ts src/server/repos/dsar.ts src/server/repos/retention.ts (registry rows) src/server/db/schema/index.ts tests/integration/game-db.test.ts tests/integration/game-play.test.ts tests/integration/game.authz.test.ts src/server/jobs/handlers.ts src/server/repos/fraud.ts src/lib/audit-catalog.ts docs/ARCHITECTURE.md (§6 queue list) src/features/portal/routes.ts (+ test: `/game/leaderboard`) src/app/api/test/[action]/route.ts src/server/testing/game.ts tests/e2e/game-rewards.spec.ts docs/compliance/ROPA.md docs/compliance/DSAR_AND_ERASURE.md docs/compliance/DPIA.md src/features/customers/CustomerExport.tsx (+ test) src/features/loyalty/ (game reward settings card) |

## Shared-file locks
_Files in `LOCK_REQUIRED` (scripts/lib/parallel.ts): package.json, pnpm-lock.yaml, CLAUDE.md, AGENTS.md, root layout, globals.css, molten.css, proxy, next/playwright/eslint/prettier/ts config, tests/e2e/fixtures/, visual snapshots, .github/workflows/. A path ending in `/` locks the folder._

| Path | Lane | Item | Since |
|---|---|---|---|
| src/proxy.ts | A | P4-01 | 2026-12-11 01:24 |
