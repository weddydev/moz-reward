# PARALLEL — two developers at once (parallel mode)

_Rules: `docs/plans/parallel-mode.md`. Procedures: `.claude/commands/parallel.md`. Edited only through `pnpm parallel …` (each edit is one commit straight onto main; a rejected push means the other lane got there first). Read by `/resume`, `/checkpoint`, `clear:check`, the pre-push hook and the `merge-steward` agent._

Mode: parallel
Landing: fix-queue-test by talha.syed since 2026-12-03 13:45
Main: RED by talha.syed — parallel.test pins lane A queue items; PX-02 queued (1c05c27); lane A fixing
Staging: open
Done: PX-01

## Lanes
| Lane | Developer | Match | IDs |
|---|---|---|---|
| A | talha.syed | talha | C-200–299, KI-200–299, H-60–79, T-20–29 |
| B | Badshah | badeshah | C-300–399, KI-300–399, H-80–99, T-30–39 |

## Queues
_In order (human-approved split, 3 Dec 2026). A lane takes its first unfinished item whose requirements are on main; else a later own item that is ready; else the other lane's last ready, unclaimed plain task (fallback). Closes, phase hardening, briefs and process items stay with their lane._

Lane A queue: PX-01, P2-10, PX-02, P2-B close, P2-14, P3 brief, P3-04, P3-05, P3-06, P3-B close, P3-13, P3-10, P3-07, P3-08, P3-C close, P3-09
Lane B queue: P2-12, P2-13, P2-15, P2-C close, P2-16, P2 close, P3-01, P3-02, P3-03, P3-A close, P3-11, P3-12, P3-14, P3-D close, P3 close

## Claims
| Item | Lane | Branch | Since | Areas |
|---|---|---|---|---|
| P2-12 | B | wip/P2-12 | 2026-12-03 05:46 | src/features/admin/shops/ src/app/(admin)/(pages)/admin/shops/ src/server/services/admin-shops.ts src/server/repos/admin-shops.ts view-as-shop shop suspend/close/restore credit notes |
| PX-02 | A | wip/PX-02 | 2026-12-03 13:28 | CLAUDE.md package.json .claude/commands/ scripts/night.ts docs/plans/night-mode.md progress/AUTOPILOT_REPORT.md progress/NIGHT_REPORT.md |

## Shared-file locks
_Files in `LOCK_REQUIRED` (scripts/lib/parallel.ts): package.json, pnpm-lock.yaml, CLAUDE.md, AGENTS.md, root layout, globals.css, molten.css, proxy, next/playwright/eslint/prettier/ts config, tests/e2e/fixtures/, visual snapshots, .github/workflows/. A path ending in `/` locks the folder._

| Path | Lane | Item | Since |
|---|---|---|---|
| CLAUDE.md | A | PX-02 | 2026-12-03 13:28 |
| package.json | A | PX-02 | 2026-12-03 13:28 |
