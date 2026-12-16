# PARALLEL — two developers at once (parallel mode)

_Rules: `docs/plans/parallel-mode.md`. Procedures: `.claude/commands/parallel.md`. Edited only through `pnpm parallel …` (each edit is one commit straight onto main; a rejected push means the other lane got there first). Read by `/resume`, `/checkpoint`, `clear:check`, the pre-push hook and the `merge-steward` agent._

Mode: parallel
Landing: P5-09 by Badshah since 2026-12-16 22:15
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

Lane A queue: PX-01, P2-10, PX-02, P2-B close, P2-14, P3 brief, P3-04, P3-05, P3-06, P3-B close, P3-01, P3-02, P3-03, P3-A close, P3-02b, P3-13, P3-10, P3-07, P3-08, P3-C close, P3-09, P3-11, P3-12, P3-D close, P3-14, P3 close, PX-03, P4 brief, P4-01, P4-03, P4-02, P4-04, P4-05, P4-A close, P4-10, P5 brief, P4 close, P5-07, P5-08, P5-12, PX-04, P5-11, P5-13, P5-14, P5-D close, P5 close
Lane B queue: P2-12, P2-13, P2-15, P2-C close, P2-16, P2 close, P4-06, P4-07, P4-B close, P4-08, P4-09, P4-C close, P5-05, P5-06, P5-B close, P5-02, P5-01, P5-03, P5-04, P5-A close, P5-09, P5-10, P5-C close

## Claims
| Item | Lane | Branch | Since | Areas |
|---|---|---|---|---|
| P5-09 | B | wip/P5-09 | 2026-12-16 09:14 | docs/plans/p5-09.md tests/e2e/a11y src/components/ui/ src/components/motion/ src/features/ src/lib/keep-focus* src/lib/focus-invalid* tests/support/a11y-routes* tests/e2e/portal-shells.spec.ts src/app/ src/lib/a11y-watch* src/lib/announce* src/lib/preferences* src/lib/focus-page* src/lib/join-ids* src/lib/loyalty/happy-hour* src/lib/motion/ src/styles/tokens* tests/e2e/consent.spec.ts tests/e2e/cookie-notice.spec.ts tests/e2e/pwa.spec.ts tests/e2e/wallet.spec.ts |
| P5-12 | A | wip/P5-12 | 2026-12-16 15:30 | infra/ scripts/backup* scripts/deploy* scripts/moz-* scripts/synthetic* scripts/lib/quota* docs/RUNBOOK.md docs/plans/p5-12.md src/server/ops/ src/server/jobs/route-stats* src/server/jobs/health-monitor* src/app/(admin)/(pages)/admin/system/ src/lib/retention* src/lib/route-stats* tests/integration/route-stats* tests/integration/ops* |

## Shared-file locks
_Files in `LOCK_REQUIRED` (scripts/lib/parallel.ts): package.json, pnpm-lock.yaml, CLAUDE.md, AGENTS.md, root layout, globals.css, molten.css, proxy, next/playwright/eslint/prettier/ts config, tests/e2e/fixtures/, visual snapshots, .github/workflows/. A path ending in `/` locks the folder._

| Path | Lane | Item | Since |
|---|---|---|---|
| src/app/globals.css | B | P5-09 | 2026-12-16 12:52 |
| src/styles/molten.css | B | P5-09 | 2026-12-16 15:49 |
| .github/workflows/deploy.yml | A | P5-12 | 2026-12-16 16:39 |
| .github/workflows/scheduled.yml | A | P5-12 | 2026-12-16 16:45 |
| CLAUDE.md | A | P5-12 | 2026-12-16 21:50 |
