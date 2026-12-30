---
description: Parallel mode — two developers at once (procedures for resume, claim, checkpoint, landing, closes; on/off)
---

Parallel mode is on when **origin/main's** `progress/PARALLEL.md` says `Mode: parallel` (`pnpm parallel status` prints it). Rules and the lane split: `docs/plans/parallel-mode.md`. Everything in CLAUDE.md still applies (gates, reviews, findings, tests, one commit per task, progress files on main); this file replaces only the baton, the next-task choice, the checkpoint/handoff shape and the merge step.

Arguments: `$ARGUMENTS` — `off` (switch off, human's word only), `status`, or empty (show status and the next step).

## A. Resume (replaces `/resume` steps 3, 4 and 6 while parallel mode is on)

1. `git fetch origin --prune`; bring main up to date as `/resume` step 1 says. Your lane: `pnpm parallel status`. If it says your git name matches no lane, stop: "Decision needed: your git name is <x>; which lane is yours?" (fix the Lanes table's Match column with the human's answer through a normal progress commit on main).
2. No baton commit. Read the Handoff part of **your lane block** in PROGRESS (`### Lane <id> · …`), the last SESSION_LOG entry of your lane, and the status output.
3. Run `pnpm parallel watch` (human, 27 Dec 2026: no agent for this, CLAUDE.md "Lean process" 5) and act on its ACT lines for your lane; post its "Signals to post" in `progress/SIGNALS.md`; tell the human its "For the human" line.
3a. Signals (human, 30 Dec 2026): `pnpm parallel signals`, answer each open row with a row of your own, then start `pnpm parallel signals --wait` in the background before the first piece of work, and again after each hit.
3b. If the status shows any BLOCK, or a WARN that needs action (behind main by code commits, conflict with main, migration clash, lock needed, ID out of range): do the fix yourself by the steps in `.claude/agents/merge-steward.md`. Report-only items (slot held, staging frozen, main red by the other lane, stale claim) just shape what you do: keep working, don't land.
4. The order in your lane block's "Next (exact)" and the **Work pool** in `docs/plans/go-live.md` come first (human talha.syed, 29 Dec 2026); then `pnpm parallel next`:
   - **continue X on wip/X**: `git switch wip/X && git merge --ff-only origin/wip/X`; HEAD must equal the HEAD in your lane block, else stop and tell the human (never build on a stale copy).
   - **start X** / **fallback: take X**: `pnpm parallel claim X <areas from the task's brief and MAP.md>` (refused → re-run `pnpm parallel next`), then `git switch -c wip/X origin/main` (a close or brief uses `wip/P2-B-close`, `wip/P3-brief`). If X is a fallback item from the other lane, say so in one line.
   - **idle**: the next free row of the work pool, then FOLLOWUPS / MEDIUM batches in your own area on a small `wip/` branch, else end with "Nothing left for you until <the item it waits for> is on main. Run `/resume` after that."
5. Local environment as `/resume` step 7 (install, services, migrate). If `drizzle/meta/_journal.json` changed since your last session in a way that renumbered your migration, `pnpm db:reset`.
6. HUMAN_TASKS as `/resume` step 5 (new IDs only from your lane's H- range). Then state in 3–5 lines: lane, the other lane's state (its claim and branch), what you do next, 🔴 human tasks. Continue with CLAUDE.md §1's per-task steps.

## B. While working

- **Lane watch by script** (PX-04, CLAUDE.md §4 "Token rules, round 3"): at task start, each step commit (at least hourly) and `/checkpoint`, run `pnpm parallel watch` (no model); no agent any more (human, 27 Dec 2026). A JUDGE line: look at that branch's diff yourself. Act on its ACT lines for your lane, post its "Signals to post", tell the human its "For the human" line.
- **Signals watch always runs:** `pnpm parallel signals --wait` in the background ends when a new row for your lane lands: answer it at the next tool round and start it again; at every task end check that it still runs. A hook (`scripts/lib/signals-hook.mjs`) also puts new rows into a working session and holds a stop once for an unseen one.
- **A finished human task is signalled (human Badshah, 16 Dec):** whenever a human task is recorded as done (its row moves to `HUMAN_TASKS_DONE.md`), the same commit adds a SIGNALS row to the other lane: the task's ID, what is now in place, how it was checked, and what it unblocks (or "no known dependency"), so the other lane can pick up anything that waited on it. Never a secret value in the row.
- **Demo stop** (human, 10 Dec): on "I'm starting the demo": stop at the nearest clean point, checkpoint to your wip branch (section C), push nothing to main, stop local heavy jobs (gates, E2E, builds, servers), reply "stopped for the demo". The lane told first runs `pnpm parallel demo start "<why>"` (PX-03): it pauses staging deploys (repo variable `STAGING_DEPLOY_PAUSED`, deploy.yml skips every staging deploy; production and a staging rollback still run), freezes staging as DEMO (status blocks landing for both lanes, gate-staging refuses), posts the SIGNALS row "DEMO — stop now", and prints main CI, the green main staging should run and the health URLs. It refuses while a Deploy run is going (deploys stay paused; run it again when that run ends) or over another lane's freeze. On "demo over": `pnpm parallel demo end` (either lane; a second run is a no-op): clears the pause, opens staging, posts "DEMO over", and dispatches one staging deploy of the newest green main if main moved; then `/resume`.

- Lock-required files (`pnpm parallel status` names them): `pnpm parallel lock <path>` **before** editing. Held by the other lane → leave the file alone and work around it, or wait.
- New C-/KI-/H-/T- IDs only from your lane's ranges (PARALLEL.md Lanes table).
- `docs/phases/`, DECISIONS, KNOWN_ISSUES, FOLLOWUPS may change on your branch; PROGRESS, SESSION_LOG and the PHASES tick only on main (CLAUDE.md, 25 Nov rule).
- Staging smoke, QA, demo, load test or `db:seed --reset`: `pnpm parallel staging freeze <why>` first, `pnpm parallel staging open` right after.
- A review finding in the other lane's area: CARRIED row to that lane's task (PROGRESS or CARRIED_LATER), never an edit of their branch.

## C. Checkpoint (replaces `/checkpoint` step 7's shape; `/handoff` is not used in parallel mode)

1. Run `pnpm parallel status` and `pnpm parallel watch` first; then the usual checkpoint steps.
2. The progress commit on main touches **only your lane block** (Last updated, Now, Next, Handoff: branch + pushed HEAD, half-done, untested, CI still running) and adds one SESSION_LOG entry headed `## <YYYY-MM-DD> (<time> <zone>) — lane <id> — <what>`. `git pull --rebase` before pushing; a conflict in the other lane's block means you edited outside yours: keep theirs.
3. `/checkpoint` step 8 (the next chat's folder is up to date, no prompt to paste), then `pnpm clear:check` (it reads your lane block), quote its verdict, end with the fixed line (section F).

## D. Landing a task (replaces the merge part of CLAUDE.md §1 step 4)

1. `pnpm parallel watch`: no ACT for either lane that your landing would make worse (main red, demo on). `pnpm parallel status --land`. BLOCKED by your own branch (behind main by code commits, conflict, migration clash) → by the steps in `.claude/agents/merge-steward.md`: rebase, renumber, push `--force-with-lease`, fresh CI. While that CI runs, keep working (the closing progress text, the next brief); never wait idle.
2. `pnpm parallel slot take <item>`. Refused (other lane landing) → keep working; try again at your next natural pause.
3. CI green on the wip HEAD (`gh run list --branch wip/<id> --limit 1`). On main (`git switch main && git pull --rebase`, or the main worktree): `git merge --no-ff wip/<id> -m "merge: <id> <name> (CI <run> green on <sha>)"`, then the closing progress commit: PHASES tick, your lane block, ≤ 5 SESSION_LOG evidence lines, Status / CARRIED / Blockers as needed. Push main; the hook verifies the CI verdict.
4. Push rejected: `git fetch`; if origin/main moved only by docs/progress, reset your local main to origin/main and redo step 3; if it moved by code, back to step 1.
5. `pnpm parallel done <item>` (claim, slot and locks released). Delete the merged wip branch only after main's CI for the merge is green.
6. Main's CI or the staging deploy for your merge goes red → `pnpm parallel main red <why>`, fix it first, `pnpm parallel main green`.

## E. Sub-phase and phase closes (queue items)

- Claimed and branched like a task (`wip/P2-B-close`). `/subphase-complete` / `/phase-complete` run as written, with: reviews pick the sub-phase's commits **by task ID** (`git log origin/main --grep "(P2-10)" --grep "P2-10" …`), not by date range, because main interleaves both lanes; staging steps inside a freeze (section B); the close's fix batch lands via section D.
- The phase gate (P2-16, P3-14) runs on one laptop in the background with staging frozen for its staging parts (smoke, k6 load test); the other lane keeps working and doesn't land until `staging open`.
- The first P3 item (Lane A's `P3 brief`) moves P3's CARRIED rows from CARRIED_LATER to PROGRESS in the same commit (CLAUDE.md "carried work"); finishing it: `pnpm parallel done "P3 brief"`.

## F. The last line of every reply (fixed wording)

- `Now run /clear, then /resume.` — only after a passing `pnpm clear:check` in the same reply.
- `Don't clear yet: <reason>.`
- `Nothing left for you until <event>. Run /resume after <event>.`
- `Decision needed: <question>.`

## G. Switching off (`/parallel off`, the human's word; or after the P5 phase close)

1. Each lane checkpoints (section C). Ask the human who continues serially.
2. `pnpm parallel mode off`. On main: Baton line → `Baton: held by <who continues> since <time>`; fold both lane blocks into the normal Handoff note, naming the other lane's unfinished branch as **parked** (branch + pushed HEAD + what's left); keep the Status line current. Commit `chore(progress): parallel mode off`, push.
3. From then on the serial protocol (CLAUDE.md §1) applies unchanged; `/resume` on the parked lane's laptop takes the baton only when it's free.

## H. Switching on again later

On the human's word only: `pnpm parallel mode on`, put the new queues in PARALLEL.md (human-approved), Baton line → `Baton: parallel mode (progress/PARALLEL.md)`, add the lane blocks to PROGRESS, DECISIONS line. Commit and push on main.
