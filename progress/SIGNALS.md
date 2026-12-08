# SIGNALS — one lane tells the other "your dependency is ready" (parallel mode)

_Process: `.claude/commands/autopilot.md` "Cross-lane signals" (human, 8 Dec 2026). Lives on main only and is committed straight to main (docs/progress-only, so the pre-push hook lets it through). Each lane adds rows **to** the other lane and changes only the Status of rows addressed **to** itself. Newest row at the top of each table. A row is short: what is ready, where (commit on main, branch + SHA, run id), and what it unblocks._

## Waiting on (one row per open dependency: "I, lane X, can't move on Y until the other lane does Z")
| Since (IST) | Waiting lane | On lane | Needs | Unblocks | Status |
|---|---|---|---|---|---|
| 2026-12-08 22:40 | B | A | H-87 verdict (`gate:phase --part local` + CI E2E/@fps on main's newest green commit), with lane B's `wip/P2-16-H87` landed on main | P2-16 step J, then Q and T (P2 close) | open |
| 2026-12-08 22:40 | A | B | Release of the `tests/e2e/portal-shells.spec.ts-snapshots/` lock to lane A (H-87 is lane A's now; `pnpm parallel unlock tests/e2e/portal-shells.spec.ts-snapshots/`) | Landing `wip/P2-16-H87` for H-87 | open |

## Signals (a dependency is ready)
| When (IST) | From | To | Ready | Where | Unblocks | Status |
|---|---|---|---|---|---|---|
