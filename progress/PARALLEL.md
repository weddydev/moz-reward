# PARALLEL — two developers at once (parallel mode)

_Rules: `docs/plans/parallel-mode.md`. Procedures: `.claude/commands/parallel.md`. Edited only through `pnpm parallel …` (each edit is one commit straight onto main; a rejected push means the other lane got there first). Read by `/resume`, `/checkpoint`, `clear:check`, the pre-push hook and the `merge-steward` agent._

Mode: parallel
Landing: PX-03 by talha.syed since 2026-12-10 17:07
Main: green
Staging: frozen by talha.syed since 2026-12-10 17:14 — DEMO (green main b2dbf24529ef): PX-03 live test (no real demo; lane B: don't stop, just don't land until DEMO over)
Done: PX-01, PX-02, P3 brief, fix-parallel-slot, ci-webkit-5, weekly-unsubscribe, fu-B-p4idle, P4 brief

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
| PX-03 | A | wip/PX-03 | 2026-12-10 13:52 | scripts/parallel.ts scripts/lib/parallel.ts .github/workflows/deploy.yml .claude/agents/lane-watcher.md |
| P4-06 | B | wip/P4-06 | 2026-12-10 16:46 | src/lib/game/ src/features/game/ src/app/(customer)/(pages)/game/ src/lib/sound.ts src/components/motion/CelebrationMoment.tsx src/features/wallet/ (C-63 game card) src/server/services/flags.ts tests/e2e/game*.spec.ts |

## Shared-file locks
_Files in `LOCK_REQUIRED` (scripts/lib/parallel.ts): package.json, pnpm-lock.yaml, CLAUDE.md, AGENTS.md, root layout, globals.css, molten.css, proxy, next/playwright/eslint/prettier/ts config, tests/e2e/fixtures/, visual snapshots, .github/workflows/. A path ending in `/` locks the folder._

| Path | Lane | Item | Since |
|---|---|---|---|
| .github/workflows/ | A | PX-03 | 2026-12-10 16:24 |
