---
description: Save progress so the session can be cleared safely
---

Create a checkpoint so a fresh session (after `/clear`) can continue without searching the repo:

**Parallel mode** (origin/main `progress/PARALLEL.md` says `Mode: parallel`): run `pnpm parallel status` first, and write the progress commit in the shape of `.claude/commands/parallel.md` section C (only your lane block + a lane-headed SESSION_LOG entry; no baton line).

1. Make sure the working tree is in a committable state. Run `pnpm check` (fast; no full suites). If something is mid-way and the build is green, commit it; if not, commit it to a pushed branch `wip/<task-id>` and note exactly what is unfinished.
2. Commit with a Conventional Commit message.
3. Update `progress/PROGRESS.md`: Status, Now, Next (top 3 concrete steps), CARRIED table, Blockers, Last verified (latest only; older lines to SESSION_LOG). New important paths go in `progress/MAP.md`, new LOW findings in `progress/FOLLOWUPS.md`. Keep it ≤ 120 lines. Add any new human dependencies to `progress/HUMAN_TASKS.md`.
4. Update `docs/PHASES.md` "Where we are now" (its five sections: right now, the steps left with state and time, extra work, after phase 5, done; its "Updated" line; CLAUDE.md §1 "PHASES.md is the tracker") and tick finished tasks. Go through the coming steps once more for anything Badshah can do ahead (CLAUDE.md §3 "Badshah is never the blocker").
5. Append one entry to `progress/SESSION_LOG.md` (≤ 5 lines, include the exact next step).
6. Add any new decisions to `progress/DECISIONS.md`.
7. Commit these progress updates (`chore(progress): checkpoint`) and push to `origin main` (pull --rebase first if the push is rejected). **On a task's `wip/` branch, make this commit on main, never on the branch** (`git switch main && git pull --rebase`, or a worktree of main; then switch back): the branch's own commits never touch `progress/PROGRESS.md` (CLAUDE.md, human 25 Nov 2026; P1-10's rebase conflict). Keep the baton held — use `/handoff` to release it.
8. **The next chat must work from a bare `/resume` or `/autopilot`** (human talha.syed, 29 Dec 2026): "Next (exact)" names the order and the first step; never give the human a prompt to paste. The folder the next chat opens in (the first line of `git worktree list`) must hold main's CLAUDE.md and `.claude/`: when its work is pushed and it is behind, `git switch --detach origin/main` there; `/resume` goes back to the branch the handoff names.
   Then run `pnpm clear:check` (CLAUDE.md §1 "Prove it before saying clear"). If it fails, fix what it names (commit, push, update the handoff) and re-run until it passes.
9. Reply with one short paragraph: what was saved and the next step, then the `clear:check` verdict line, then the "Run `/clear`, then `/resume`." line.
