# Parallel mode — two developers at once (PX-01)

_Approved by the human (talha.syed), 3 Dec 2026, for P2 and P3: both developers work at the same time until the P3 phase close; then the serial baton protocol returns. Procedures: `.claude/commands/parallel.md`. State: `progress/PARALLEL.md`. Tooling: `scripts/parallel.ts`, `scripts/lib/parallel.ts`, `scripts/parallel-migrations.ts`, the `merge-steward` agent._

## 1. The idea

The baton protects one shared thing: `main` and the progress files. Parallel mode replaces the single baton with **two lanes**. Each developer claims queue items whose requirements are already on main, works on their own `wip/` branch, and lands on main one task at a time through the existing pre-push hook (green CI on the exact commit). `progress/PARALLEL.md` on main is the shared state; every edit to it is one commit pushed straight to main by `pnpm parallel …`, so a rejected push means the other lane moved first (the push is the lock).

Nothing about quality changes: every acceptance criterion, edge case, test, gate, review, security check and findings rule stays exactly as in CLAUDE.md. Only who may work when changes.

## 2. Lanes and queues (human-approved split)

Split by area of code, so the lanes rarely touch the same files. Lane A (talha.syed): billing, offers, notifications. Lane B (Badshah): admin, the heavy gates, reviews.

| # | Lane A — talha.syed | Lane B — Badshah |
|---|---|---|
| 0 | PX-01 (this tooling) | waits for PX-01 on main |
| 1 | P2-10 step D | P2-12 Admin shops |
| 2 | P2-B close | P2-13 Admin customers |
| 3 | P2-14 Admin QR & NFC batches | P2-15 Admin team, audit, system |
| 4 | P3 brief review | P2-C close |
| 5 | P3-04 Offers model | P2-16 phase gate + load test |
| 6 | P3-05 Offers feed | P2 `/phase-complete` |
| 7 | P3-06 Claims, saved offers | P3-01 Rate your visit |
| 8 | P3-B close | P3-02 AI review help |
| 9 | P3-13 Featured slots | P3-03 Feedback inbox |
| 10 | P3-10 Suggestions inbox | P3-A close |
| 11 | P3-07 Notifications | — (P3-11 moved to lane A, 6 Dec) |
| 12 | P3-08 Announcements | — (P3-12 moved to lane A, 6 Dec) |
| 13 | P3-C close | — (P3-14 moved to lane A, 7 Dec) |
| 14 | P3-09 Happy hour gold | — (P3-D close, P3 close moved to lane A, 7 Dec) |
| 15 | P3-11 Refer a friend (from lane B, human 6 Dec) | |
| 16 | P3-12 Share cards, recap (from lane B, human 6 Dec) | |
| 17 | P3-D close, P3-14 phase gate, P3 `/phase-complete` (from lane B, human 7 Dec) | |

**Queue change (human, 6 Dec 2026; DECISIONS "Parallel queues: P3-11 and P3-12 move from lane B to lane A"):** P3-11 and P3-12 run in lane A after P3-09, to balance the lanes; lane B keeps P2-16, the P2 close, P3-14, the P3-D close and the P3 close. `progress/PARALLEL.md` is the live copy of the queues.

**Queue change (human, 7 Dec 2026; DECISIONS "Parallel queues: P3-D close, P3-14 and the P3 close move from lane B to lane A"):** lane A takes the P3-D close, P3-14 and the P3 close after P3-12; lane B keeps P2-16 and the P2 close. P3-14's staging parts wait for P2-16's tooling on main.

**Requirements** (`scripts/lib/parallel.ts` `requirements`), all read from main:
- a task: every task ID on its phase file's `**Depends on:**` line ticked in PHASES.md; "Pn complete" = the `Pn closed with /phase-complete` line ticked; "all Pn tasks" = every other Pn task ticked; a P3 task also needs the P3 brief review (phase-start rule, CLAUDE.md §1). HUMAN_TASKS references are not code dependencies (each brief says what to mock until they exist);
- a sub-phase close: its tasks ticked, except phase hardening (P2-16 sits in P2-C but runs after the P2-C close);
- a phase close: every task and every sub-phase close of the phase.

**Rule changes (human, 3 Dec 2026; DECISIONS "Parallel mode"):** a P3 task may start before P2 closes and P3 sub-phases may run out of A→D order, provided its requirements are on main. P2-16's gate also covers any P3 code already on main (more coverage, never less).

**Picking the next item** (`pnpm parallel next`): (1) an open claim of your lane → continue it; (2) your first unfinished item whose requirements are met; (3) else a later item of your own queue that is ready (skip ahead); (4) else the **fallback**: the other lane's queue read from the end, the first plain task that nobody has claimed and whose requirements are met (closes, phase hardening, briefs and process items stay with their lane); (5) else idle: FOLLOWUPS/MEDIUM batches in your own area, or "Nothing left until …".

Only two items wait on the other lane by design: P2-16 (needs lane A's P2-10 and P2-14) and P3-14 (needs everything).

## 3. Conflicts: what can collide and the rule for each

| Hot spot | Risk | Rule (enforced by) |
|---|---|---|
| Migrations (`drizzle/*.sql`, `meta/_journal.json`, snapshots) | Same number twice; **Drizzle silently skips an entry older than the last one applied** (KI-144), so a migration can vanish on staging | Whoever lands second rebases, takes main's `drizzle/meta/` wholesale and runs `pnpm parallel:migrations` (renumbers after main, fresh `when`, snapshot chained, SQL kept byte for byte). `check-migrations` fails any journal out of order (permanent rule). |
| Local DB after a renumber | Your DB applied the old number | `pnpm db:reset` (the steward runs it) |
| Shared registries (email registry/ids, jobs registry, worker index, seed, reencrypt list, MAP.md) | Both lanes append | Allowed; the rebase keeps both sides' entries (mechanical). Reported as OK by the steward. |
| Lock-required files (`LOCK_REQUIRED`: package.json, lockfile, CLAUDE.md, AGENTS.md, root layout, globals.css, molten.css, proxy, next/playwright/eslint/prettier/ts config, `tests/e2e/fixtures/`, visual snapshots, workflows) | Change every page or every run | One lane at a time: `pnpm parallel lock <path>`; the steward warns when you touch one unlocked and blocks when the other lane holds it. `done`/`release` give locks back. |
| Lockfile | Hand merge breaks it | Take main's on conflict, re-run `pnpm install` (needs the lock) |
| PROGRESS.md | Both edit Now/Next/Handoff | One block per lane (`### Lane A · …`); you edit only yours. Status, CARRIED and Blockers change only in a closing commit after `git pull --rebase`. `clear:check` reads your block. |
| SESSION_LOG.md, DECISIONS.md | Both append at once | `merge=union` in `.gitattributes` (append-only files) |
| IDs (C-, KI-, H-, T-) | Both allocate C-145 | Ranges per lane in PARALLEL.md (A: C/KI-200–299, H-60–79, T-20–29; B: C/KI-300–399, H-80–99, T-30–39); the steward flags new IDs outside your range |
| Same lines changed in both lanes | Non-mechanical merge | Found early by `git merge-tree` between the two wip branches at every status run; whoever lands second resolves; anything beyond mechanical → "Decision needed" to the human, never a guess |
| Staging (one environment) | A deploy mid-smoke, mid-demo, mid-load-test | `pnpm parallel staging freeze <why>` before a smoke/QA/demo/load test/seed reset; the other lane doesn't land until `staging open` |
| Main red | Both lanes land onto a broken main | The lane whose landing caused it: `pnpm parallel main red <why>`, fixes first; nobody else lands until `main green` |
| Two landings at once | Endless rebase-and-rerun races | Landing slot: `pnpm parallel slot take <item>` before the main push; the other lane holds its main push (keeps working) |
| `gate:task` picking the task | "Next unticked task" may be the other lane's | The gate now reads the task from the branch name (`wip/P2-12`) after commit messages |
| Unattended runs | Runs racing on main | Night mode removed (PX-02, 3 Dec); autopilot runs inside the lane, with the same claims, locks and landing slot (`docs/plans/autopilot-overnight.md`) |

## 4. The Merge Steward

- **`pnpm parallel status`** (deterministic, tested, read-only): my branch vs main (code commits behind, `merge-tree` conflicts), my branch vs the other lane's claimed branches (same-line conflicts, shared files, both adding migrations), migration numbers already used on main, locks, new IDs vs my range, main's CI, the RED/freeze/slot marks, stale claims (> 24 h without a push), and what I do next. Verdict CLEAR / WARN / BLOCKED; `--land` judges landing readiness; `--quick` (pre-push hook) never fails.
- **`merge-steward` agent** (`.claude/agents/merge-steward.md`): runs the status and fixes what is mechanical (rebase, migration renumber, lockfile, registry merges, locks, local DB reset, push of the own wip branch with `--force-with-lease`), stops with "Decision needed" on anything semantic. Fresh context, 3–6 line report.
- **When:** every `/resume`, every `/checkpoint`, before every landing (`--land`), and warn-only in the pre-push hook on every push.

## 5. Landing a task (per task, automatic)

1. `pnpm parallel status --land`; if behind main by code commits or conflicted → merge-steward rebases, pushes, fresh CI (keep working meanwhile).
2. `pnpm parallel slot take <item>`.
3. CI green on the wip HEAD → on main: merge the branch (`merge: <task> … (CI <run> green on <sha>)`) + the closing progress commit (PHASES tick, own lane block, SESSION_LOG, Status/CARRIED after `git pull --rebase`) → push main (the hook checks the CI verdict; the merge differs from the green commit only in docs/progress).
4. `pnpm parallel done <item>` (claim removed, slot freed, locks released).
5. If main moved under you: redo the merge on the new main if it moved only by docs/progress; if by code, back to step 1 (an untested mix never reaches main).

## 6. Session rhythm for the humans

- Every session: `/resume`. Then follow the last line of Claude's reply. Nothing else to remember.
- No `/handoff` while parallel mode is on: every stop is a `/checkpoint`; the lane stays yours overnight.
- `/subphase-complete` and `/phase-complete` run as queue items when your lane reaches them.
- The last line of every reply is one of: "Now run `/clear`, then `/resume`." (after a passing `pnpm clear:check`) · "Don't clear yet: <reason>." · "Nothing left for you until <event>. Run `/resume` after <event>." · "Decision needed: <question>."

## 7. Switching

- **On:** done at PX-01's landing (human-approved). **Off:** `/parallel off` on the human's word, or automatically after the P5 phase close (extended 10 Dec 2026, human, P4 queues and the lane watcher: `docs/plans/p4-parallel.md`; extended 13 Dec 2026, human, P5 queues and the early P5 start: `docs/plans/p5-parallel.md`): each lane checkpoints, `pnpm parallel mode off`, the Baton line goes back to `held by <who continues>`, the other lane's unfinished branch is written as **parked** (branch + HEAD) in the Handoff note, the lane blocks fold into the normal Handoff note.

## 8. Edge cases covered

Both claim the same item (second push rejected, re-validated, refused) · a requirement reopened after the dependent started (CARRIED row on the dependent; rebase after the fix lands, fresh CI) · a review finding in the other lane's area (CARRIED row to their task; never edit their branch) · one developer away (claim marked stale after 24 h; the other never takes it over without the human) · a git name that matches no lane (`/resume` stops and asks) · switching off mid-task (parked branch) · CI minutes (two lanes ≈ double; `ci-usage` 70/80 % rules apply; the landing slot keeps reruns down) · laptops (own Docker services and ports, nothing shared locally; one heavy job per laptop still) · worktrees (never symlink `node_modules`: KI-145).
