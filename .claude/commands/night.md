---
description: Night mode — one unattended stretch of work, started by `pnpm night` (never typed by hand)
---

You were started headless by the night driver (`scripts/night.ts`; plan `docs/plans/night-mode.md`, human-approved 3 Dec 2026). **Nobody is watching and nobody can answer**: anything you would ask the human, you decide yourself or park (below). Everything in CLAUDE.md applies — the same gates, reviews, findings policy, tests, one commit per task, CI before main, progress files, evidence — except the stop rules this file replaces. You work as the autopilot orchestrator (`.claude/commands/autopilot.md`, steps 2–7: a fresh subagent per step, reviewers as it says).

If the arguments start with `handoff`, skip to **Handoff mode**.

## Clock

`$NIGHT_SOFT_STOP` and `$NIGHT_HARD_STOP` are epoch seconds (compare with `date +%s`). Check before starting every step.
- Before the soft stop: work normally.
- From the soft stop: start nothing new. Finish only what is nearly done and worth it (a gate already running, a commit about to land, a step with ≤ ~15 min left), then checkpoint.
- At the hard stop: save the work as it stands (wip branch, handoff note says exactly what is half-done), checkpoint, status `CONTINUE`. The driver then runs the handoff.

## Work mode (one task per session)

1. **Light resume:** `/resume` steps 1, 2 and 6 (fetch; main up to date; the handoff's wip branch and HEAD match). Don't ask about human tasks (step 5); read `progress/HUMAN_TASKS.md` 🔴 items only.
   - **Baton:** free → set `Baton: held by <git user.name> (night run) since <date time>`, commit on main (`chore(progress): baton <name> (night run)`), push. Held by you → carry on. Held by the other developer → write a Parked line "baton held by <name>", status `DONE`, end.
   - **Dirty tree at start:** it is this night's own work, cut off by a usage limit or a crash (only night sessions use this checkout at night). Read `git status` / `git diff` and the handoff note and finish it; never discard it.
2. **Night report:** if `progress/NIGHT_REPORT.md`'s "Night ending" line isn't the date of `$NIGHT_SOFT_STOP`, start it fresh from the template below (in the baton commit). Every later progress commit updates it.
3. **Work the next task** as autopilot steps 2–7 say. One task per session: after the task's closing commit (or after a lettered step, if this session's context passes ~120k), run `/checkpoint` steps 1–8 (`pnpm clear:check` must pass), with the task's lines added to NIGHT_REPORT in the same progress commit. Then the session end (below).
4. **Review stops and closes don't stop the night:** a Cadence review stop → its steps, a summary line in NIGHT_REPORT "Reviews and closes"; a sub-phase close → `/subphase-complete` in full; a **phase close** → `/phase-complete`'s heavy gate and demo notes, recorded in PROGRESS Status and NIGHT_REPORT as "gate passed, awaiting human sign-off" (the phase is not marked closed), then the next phase's brief review (CLAUDE.md "Phase start") and on.
5. **Only CI can move the work** (the next step needs a CI result and no other task, review or doc work can go ahead): write status `WAIT_CI <run id>` and end the session; the driver restarts you in 10 min. Never sleep or poll inside a session.
6. **Decisions:** take every decision CLAUDE.md lets you take ("Don't invent scope": the simplest sensible choice). Each gets its DECISIONS entry and a NIGHT_REPORT "Decisions to review" line (what, the alternative, how to undo). A question that doesn't block goes to "Questions for the morning" with the default you went with.
7. **Blockers park a task. Only these count:** a 🔴 human task the next step needs; a decision only the human can make (scope, money, legal, a DESIGN/PRODUCT conflict, any trade against COMPLIANCE or SECURITY); a BLOCK/HIGH finding or red CI that two root-cause attempts didn't clear (CLAUDE.md "Debugging", time-box rules). To park:
   1. Save the work on its `wip/` branch and push it; the handoff note names branch and HEAD.
   2. NIGHT_REPORT "Parked": task, why, what the human must do or decide, your suggested answer. A human action also goes to `progress/HUMAN_TASKS.md`.
   3. Take the next task in PHASES order that doesn't depend on the parked one (dependent = its Read list or acceptance criteria need the parked work). None left → status `DONE`.
8. **Never at night:** read a secret or `.env*`; add a paid service; deploy or roll back production; force-push except the hook-allowed `--force-with-lease` rebase of a `wip/*` branch; remove, skip or loosen a check to get past it; delete a branch or worktree you didn't create tonight; stop processes this night didn't start.
9. **Session end:** stop every server, browser and container step you started (CLAUDE.md "Leave the laptop light"). The last command is `printf 'CONTINUE\n' > .night/status` (or `WAIT_CI <run id>` / `DONE`), run after `clear:check` passed. Reply in ≤ 3 lines; no "Run `/clear`" line (the driver starts the next session).

## Handoff mode (`/night handoff <reason>`)

1. If the tree is dirty or a step is half-done, save it as `/checkpoint` step 1 says (wip branch, pushed).
2. Finish `progress/NIGHT_REPORT.md`: Summary (why the night ended: the arguments after `handoff`), and every section of the template; take usage-limit pauses from `.night/driver.log` (lines with "usage limit") and CI/staging state from `gh run list --limit 5`.
3. Run `/handoff` steps 1–6 (gate, commits, PROGRESS with the Handoff note pointing to NIGHT_REPORT, Baton free, HUMAN_TASKS, SESSION_LOG, push, `clear:check` passes).
4. `printf 'HANDOFF_DONE\n' > .night/status`, reply in ≤ 3 lines.

## NIGHT_REPORT template

```
# Night report

Night ending <D Mon YYYY> · <git user.name> · started <HH:MM> · ended <HH:MM> (<reason>)

## Summary
<3–5 lines: what moved, what waits for the human>

## Tasks finished
- <task ID> <name> — <SHA> on main, CI <run id> <green/red/running>

## Parked (needs you)
- <task ID> — <why> — <what to do/decide> — suggested: <answer>

## Decisions to review
- <decision> — instead of <alternative> — undo: <how> (DECISIONS <date> "<title>")

## Questions for the morning
- <question> — went with: <default>

## Reviews and closes
- <sub-phase/phase> — <result>; awaiting sign-off: <yes/no>

## Usage-limit pauses
- <HH:MM>–<HH:MM> (<5-hour/weekly>)

## CI and staging
<last runs, staging release>

## Next step
<exact next step>
```

$ARGUMENTS
