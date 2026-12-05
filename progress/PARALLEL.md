# PARALLEL — two developers at once (parallel mode)

_Rules: `docs/plans/parallel-mode.md`. Procedures: `.claude/commands/parallel.md`. Edited only through `pnpm parallel …` (each edit is one commit straight onto main; a rejected push means the other lane got there first). Read by `/resume`, `/checkpoint`, `clear:check`, the pre-push hook and the `merge-steward` agent._

Mode: parallel
Landing: P3-A close by talha.syed since 2026-12-05 11:12
Main: RED by talha.syed — CI 47478725568: feedback-inbox.spec:170 Overview latest feedback 0 items on iphone14, 3/5 alone; fix rides the P3-A close
Staging: open
Done: PX-01, PX-02, P3 brief, fix-parallel-slot

## Lanes
| Lane | Developer | Match | IDs |
|---|---|---|---|
| A | talha.syed | talha | C-200–299, KI-200–299, H-60–79, T-20–29 |
| B | Badshah | badeshah | C-300–399, KI-300–399, H-80–99, T-30–39 |

## Queues
_In order (human-approved split, 3 Dec 2026). A lane takes its first unfinished item whose requirements are on main; else a later own item that is ready; else the other lane's last ready, unclaimed plain task (fallback). Closes, phase hardening, briefs and process items stay with their lane._

Lane A queue: PX-01, P2-10, PX-02, P2-B close, P2-14, P3 brief, P3-04, P3-05, P3-06, P3-B close, P3-01, P3-02, P3-03, P3-A close, P3-13, P3-10, P3-07, P3-08, P3-C close, P3-09
Lane B queue: P2-12, P2-13, P2-15, P2-C close, P2-16, P2 close, P3-11, P3-12, P3-14, P3-D close, P3 close

## Claims
| Item | Lane | Branch | Since | Areas |
|---|---|---|---|---|
| P2-15 | B | wip/P2-15 | 2026-12-04 16:38 | src/features/admin/team/ src/features/admin/audit/ src/features/admin/overview/ src/features/admin/system/ src/app/(admin)/(pages)/admin/team/ src/app/(admin)/(pages)/admin/audit/ src/app/(admin)/(pages)/admin/system/ src/app/(admin)/(pages)/admin/page.tsx src/server/services/admin-team* src/server/services/audit* admin_members admin_invites audit_logs |
| P3-A close | A | wip/P3-A-close | 2026-12-05 09:58 | src/features/reviews/ src/features/feedback/ src/features/auth/SignOutButton.tsx feedback feedback_replies |

## Shared-file locks
_Files in `LOCK_REQUIRED` (scripts/lib/parallel.ts): package.json, pnpm-lock.yaml, CLAUDE.md, AGENTS.md, root layout, globals.css, molten.css, proxy, next/playwright/eslint/prettier/ts config, tests/e2e/fixtures/, visual snapshots, .github/workflows/. A path ending in `/` locks the folder._

| Path | Lane | Item | Since |
|---|---|---|---|
| — | — | — | — |
