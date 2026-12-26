---
description: Pull latest work, take the baton, verify, and continue the next task
---

Resume Moz Rewards. Two developers take turns; the repo files are the only shared memory.

**Parallel mode (PX-01, human 3 Dec 2026):** after step 1, if `git show origin/main:progress/PARALLEL.md` says `Mode: parallel`, both developers work at once: follow `.claude/commands/parallel.md` section A instead of steps 3, 4 and 6 (no baton; your lane block, `pnpm parallel status` / `next` / `claim`, `pnpm parallel watch`); steps 2, 5, 7–10 still apply.

**Light path (same developer continuing after `/clear`, CLAUDE.md §4):** if the Baton line already names you and step 1 pulled no new commits, skip steps 4, 5, 7 and 8 but still do step 1's fetch and step 6's wip-branch check (no baton commit, no install/migrate, no `pnpm check`): read the Handoff note and the next task's section (step 6), state the next step in 2 lines, and continue. If the pull brought commits, do every step.

**Human tasks first, then straight to work (human talha.syed, 27 Dec 2026; every `/resume`, the light path and parallel mode included):** the first thing the reply shows is the list of human tasks this person can do **now**, from the top section of `progress/HUMAN_TASKS.md`: ID, what it is in one plain line, minutes, and where the steps are. All of them at once, never one per session; a task that needs something first is named with what it waits for. All human tasks are Badshah's; talha.syed brings the client's answers. Then Claude starts its own next item in the same turn, without waiting for them. Whenever a coming step will need a human, its task is written now and joins the next sitting, so no step ever stops for one that could have been done earlier.

1. `git fetch origin --prune` (every branch, not only main), then bring main up to date: `git pull --rebase origin main` only when the checkout is on main; on any other branch `git fetch origin main:main` instead (a pull would rebase a stacked `wip/` branch onto main, 28 Nov, KI-92). If either fails, stop and explain. If a `CLAUDE.md` exists in the folder **above** the repo (outside git, e.g. `../CLAUDE.md`), rename it to `CLAUDE.md.stale` and say so: Claude Code loads it every session and it is an old, contradicting copy of the rules (audit 14 Nov).
2. Identify yourself with `git config user.name`. If `node -p process.platform` prints `win32`, this is native Windows, not WSL2: tell the human "This laptop should work inside WSL2 (CLAUDE.md §4, H-51)" and, while H-51 is open, offer to do Claude's part of it first (CLAUDE.md "Windows laptop works inside WSL2").
3. Read `progress/PROGRESS.md` fully. Check the **Baton** line:
   - `free` or held by you → continue.
   - Held by the other developer → stop and tell the human: "<name> still holds the baton since <time>. Continue anyway?" Only continue if they confirm.
4. Set `Baton: held by <you> since <date time>`, commit (`chore(progress): baton <you>`) and push immediately so the other developer sees it. If the push is rejected: pull, re-read the baton, and stop if the other developer took it.
5. **After an autopilot run** (your section of `progress/AUTOPILOT_REPORT.md` has a "Run" line dated today or yesterday that this human hasn't seen yet): show the human that section's Summary, Parked, Decisions to review, Questions and Awaiting sign-off, before anything else (parallel mode: your lane's section first, then one line on the other lane's); record their answers (a changed decision becomes a CARRIED row or FOLLOWUPS line, a phase sign-off is ticked). Then read `progress/HUMAN_TASKS.md` (open items only). Ask the human whether any open tasks were completed since the last session; move confirmed ones to `progress/HUMAN_TASKS_DONE.md` (a Log row at the top + an Index line, with their steps).
6. **If the handoff note names a wip branch and HEAD** (e.g. "`wip/P0-15`, HEAD `25e05cf`"): `git switch <branch>` and `git merge --ff-only origin/<branch>` (a local copy may be older than the pushed one), then check `git rev-parse --short HEAD` equals the HEAD in the note. If it doesn't match, or the branch has local commits the remote lacks, **stop and tell the human** — never build on a stale copy. (Do this on the light path too.)
   Read the **Handoff note**, the last SESSION_LOG.md entry, `docs/PHASES.md` to find the next unticked task, and that task's section in `docs/phases/<phase>.md` (plus the phase's "How to work this phase" header).
7. Bring the local environment in line: `pnpm install --frozen-lockfile`, start Docker services, `pnpm db:migrate`, `pnpm db:seed` if the note says so. If `.env.example` gained variables, list them for the human.
8. Run `pnpm check` (fast; no full suites) and any tests named under "Not yet tested" in the handoff note. Check the last CI run (`gh run list --limit 1`, once CI exists): red CI is fixed first. If anything fails, fix it at the root cause and record it. If the next task is the first of a phase, do the phase's brief review first (CLAUDE.md §1).
9. State in 3–5 lines: phase, what the other developer finished, what you will do next, and any 🔴 human tasks.
10. Continue with the next task following CLAUDE.md §1. If the arguments say `autopilot`, continue under `.claude/commands/autopilot.md` instead (CLAUDE.md §1 "Autopilot mode"); otherwise autopilot is off.

$ARGUMENTS
