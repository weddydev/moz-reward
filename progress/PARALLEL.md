# PARALLEL — two developers at once (parallel mode)

_Rules: `docs/plans/parallel-mode.md`. Procedures: `.claude/commands/parallel.md`. Edited only through `pnpm parallel …` (each edit is one commit straight onto main; a rejected push means the other lane got there first). Read by `/resume`, `/checkpoint`, `clear:check`, the pre-push hook and the `merge-steward` agent._

Mode: parallel
Landing: P3-14 by talha.syed since 2026-12-10 11:16
Main: green
Staging: open
Done: PX-01, PX-02, P3 brief, fix-parallel-slot, ci-webkit-5, weekly-unsubscribe

## Lanes
| Lane | Developer | Match | IDs |
|---|---|---|---|
| A | talha.syed | talha | C-200–299, KI-200–299, H-60–79, T-20–29 |
| B | Badshah | badeshah | C-300–399, KI-300–399, H-80–99, T-30–39 |

## Queues
_In order (human-approved split, 3 Dec 2026). A lane takes its first unfinished item whose requirements are on main; else a later own item that is ready; else the other lane's last ready, unclaimed plain task (fallback). Closes, phase hardening, briefs and process items stay with their lane._

Lane A queue: PX-01, P2-10, PX-02, P2-B close, P2-14, P3 brief, P3-04, P3-05, P3-06, P3-B close, P3-01, P3-02, P3-03, P3-A close, P3-02b, P3-13, P3-10, P3-07, P3-08, P3-C close, P3-09, P3-11, P3-12, P3-D close, P3-14, P3 close
Lane B queue: P2-12, P2-13, P2-15, P2-C close, P2-16, P2 close

## Claims
| Item | Lane | Branch | Since | Areas |
|---|---|---|---|---|
| P3-14 | A | wip/P3-14 | 2026-12-07 21:38 | P3 hardening: FOLLOWUPS [P3-14] lines (PD-10 parity flake, area batches), docs/RUNBOOK.md P3 sections, src/server/seed demo-seed offers; excludes tests/load/, scripts/load-*, scripts/gate-staging-run.sh, scripts/lib/staging-*, playwright.config.ts, package.json until P2-16 lands |

## Shared-file locks
_Files in `LOCK_REQUIRED` (scripts/lib/parallel.ts): package.json, pnpm-lock.yaml, CLAUDE.md, AGENTS.md, root layout, globals.css, molten.css, proxy, next/playwright/eslint/prettier/ts config, tests/e2e/fixtures/, visual snapshots, .github/workflows/. A path ending in `/` locks the folder._

| Path | Lane | Item | Since |
|---|---|---|---|
| src/proxy.ts | A | P3-14 | 2026-12-07 22:17 |
| eslint.config.mjs | A | P3-14 | 2026-12-08 12:47 |
| src/styles/molten.css | A | P3-14 | 2026-12-08 14:08 |
| tests/e2e/portal-shells.spec.ts-snapshots/shell-admin-owner-1440-chromium-darwin.png | A | tests/e2e/portal-shells.spec.ts-snapshots/shell-admin-owner-1440-chromium-linux.png tests/e2e/portal-shells.spec.ts-snapshots/shell-admin-owner-390-chromium-darwin.png tests/e2e/portal-shells.spec.ts-snapshots/shell-admin-owner-390-chromium-linux.png | 2026-12-10 05:59 |
| tests/e2e/portal-shells.spec.ts-snapshots/shell-admin-owner-1440-chromium-linux.png | A | P3-14 | 2026-12-10 05:59 |
| tests/e2e/portal-shells.spec.ts-snapshots/shell-admin-owner-390-chromium-darwin.png | A | P3-14 | 2026-12-10 05:59 |
| tests/e2e/portal-shells.spec.ts-snapshots/shell-admin-owner-390-chromium-linux.png | A | P3-14 | 2026-12-10 05:59 |
