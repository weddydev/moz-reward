# PARALLEL — two developers at once (parallel mode)

_Rules: `docs/plans/parallel-mode.md`. Procedures: `.claude/commands/parallel.md`. Edited only through `pnpm parallel …` (each edit is one commit straight onto main; a rejected push means the other lane got there first). Read by `/resume`, `/checkpoint`, `clear:check`, the pre-push hook and the `merge-steward` agent._

Mode: parallel
Landing: P4-06 by Badshah since 2026-12-10 15:28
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
| P4-06 | B | wip/P4-06 | 2026-12-10 16:46 | src/lib/game/ src/features/game/ src/app/(customer)/(pages)/game/ src/lib/sound.ts src/features/celebrations/ tests/e2e/celebrations.spec.ts src/features/wallet/ src/app/(customer)/(pages)/wallet/page.tsx (C-63 game card) src/features/portal/routes.ts (+ test: `/game` row) src/server/repos/game.ts src/server/services/game.ts src/server/services/flags.ts (`game_paused`) tests/e2e/game*.spec.ts tests/perf/lighthouse.spec.ts (route `game`) tests/e2e/wallet.spec.ts (stack probe) tests/integration/game-shops.test.ts |
| P4-01 | A | wip/P4-01 | 2026-12-10 17:18 | src/lib/marketplace/ src/lib/content-settings.ts src/server/services/flags.ts (marketplace key; P4-06 adds game_paused: second lander merges) src/features/marketplace/ src/app/(customer)/(pages)/marketplace/ src/server/db/schema/listings.ts src/server/db/schema/content-settings.ts src/server/repos/listings.ts src/server/services/listings.ts src/server/services/content-settings.ts drizzle/ (migration) src/server/db/seed.ts (HOT) src/lib/retention.ts src/lib/dsar.ts src/server/repos/erasure.ts (marketplace hooks) customer nav Marketplace entry tests/e2e/marketplace*.spec.ts |

## Shared-file locks
_Files in `LOCK_REQUIRED` (scripts/lib/parallel.ts): package.json, pnpm-lock.yaml, CLAUDE.md, AGENTS.md, root layout, globals.css, molten.css, proxy, next/playwright/eslint/prettier/ts config, tests/e2e/fixtures/, visual snapshots, .github/workflows/. A path ending in `/` locks the folder._

| Path | Lane | Item | Since |
|---|---|---|---|
| tests/e2e/portal-shells.spec.ts-snapshots/shell-customer-390-chromium-linux.png | B | P4-06 | 2026-12-10 17:36 |
| tests/e2e/portal-shells.spec.ts-snapshots/shell-customer-1440-chromium-linux.png | B | P4-06 | 2026-12-10 17:36 |
| tests/e2e/portal-shells.spec.ts-snapshots/shell-customer-390-chromium-darwin.png | B | P4-06 | 2026-12-10 17:36 |
| tests/e2e/portal-shells.spec.ts-snapshots/shell-customer-1440-chromium-darwin.png | B | P4-06 | 2026-12-10 17:37 |
