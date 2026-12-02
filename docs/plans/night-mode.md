# Night mode — plan (human-approved 3 Dec 2026)

Night mode lets Claude work through the night with nobody at the laptop: the same process as the day (tasks, lettered steps, gates, reviews, sub-phase and phase closes, one commit per task, CI before main), without stopping for `/clear`, review stops or the usage limit. Everything in CLAUDE.md still applies; this file only says what changes at night and how the night is driven.

## 1. The idea

Claude can't type `/clear` into its own session, and a session stops dead when the usage limit hits. Both are solved from **outside** the session: a driver script starts a fresh headless Claude session for each stretch of work. A fresh session *is* `/clear` + `/resume`.

```
pnpm night                          (the human, before bed, in a terminal)
  setup: checks, caffeinate, services up, NIGHT_REPORT started, baton "night run"
  loop:
    claude -p "/night"              fresh session = /clear + /resume
      works (autopilot style: thin orchestrator, a subagent per step),
      at each task end: /checkpoint, clear:check passes, writes .night/status, exits
    read .night/status + the session's output:
      CONTINUE      → start the next session now
      WAIT_CI       → only CI can move the work: sleep 10 min, start again
      usage limit   → sleep until the reset time (+2 min); time unknown → retry every 15 min
      DONE          → nothing left that can move without the human → final handoff
      soft stop hit → no new work session → final handoff
  final: claude -p "/night handoff"  morning report finished, /handoff, baton free
```

## 2. The human's rules for the night (3 Dec 2026, standing)

1. **Phase close doesn't stop the night.** Claude runs `/phase-complete`'s heavy gate and writes the demo notes; the human's sign-off and demo become morning items ("closed by Claude, awaiting sign-off"). Then it carries on into the next phase, starting with that phase's brief review (CLAUDE.md "Phase start").
2. **The night runs until the human stops it, ending at 07:30 local with a handoff.** 07:30 is a **soft** stop: work that is nearly done and worth finishing (e.g. a step whose gate is running, a commit about to land) is finished first, but never past **07:50** (20 min grace). After 07:30 no new step starts. At 07:50 the work is saved as it stands (wip branch, handoff note says what is half-done). Then the final `/handoff`.
3. **Decisions:** Claude takes every decision it can (CLAUDE.md "Don't invent scope": simplest sensible choice + DECISIONS entry) and lists each in `progress/NIGHT_REPORT.md` → "Decisions to review". A question that doesn't block goes to "Questions for the morning" with the default Claude went with. Only a real blocker (see §4) parks a task. In the morning `/resume` puts the list in front of the human; answers that differ from Claude's choice become follow-up work.

How the human stops it early: `Ctrl+C` once (or `touch .night/STOP`) = finish the current session's step, then the final handoff; `Ctrl+C` twice = stop now (the last pushed checkpoint is the state; `/resume` in the morning).

## 3. What changes at night (vs autopilot, `.claude/commands/autopilot.md`)

| Situation | Day / autopilot | Night |
|---|---|---|
| Task finished / checkpoint | `/checkpoint`, "Run `/clear`, then `/resume`" | `/checkpoint`, `clear:check` must pass, status `CONTINUE`, exit; the driver restarts |
| Context ≈ 150k inside a task | checkpoint, ask for `/clear` | the same as above, mid-task (wip branch + handoff note) |
| Cadence review stop (3–5 tasks) | stop for review | run its steps, add a summary to NIGHT_REPORT, continue |
| Sub-phase close | `/subphase-complete`, stop | `/subphase-complete` in full (CI, staging smoke, reviews, QA), continue |
| Phase close | stop for demo | heavy gate + demo notes, continue (§2.1) |
| 🔴 human task, human-only decision, BLOCK/HIGH or red CI not cleared in two attempts | stop and ask | park (§4), go to the next independent task |
| Only CI can move the work | never wait idle | exit with `WAIT_CI` (the driver sleeps; no usage spent) |
| Sounds | play | silent (`CLAUDE_SOUNDS=off`) |
| Every stop's "what to do with the context" line | to the human | not needed in a session; the morning handoff ends with it |

Never at night (as by day): no secret reads, no paid service, no production deploy, no force push except the hook-allowed `--force-with-lease` rebase of a `wip/*` branch, no check removed or weakened to get past it, no `--dangerously-skip-permissions`.

## 4. Parking a blocked task

1. Save the work on its `wip/` branch and push it; the handoff note names branch + HEAD.
2. Add it to NIGHT_REPORT "Parked" (task, why, what the human must do or decide, Claude's suggested answer) and, for a human action, to `progress/HUMAN_TASKS.md`.
3. Pick the next task that does not depend on the parked one (phase file order; a task whose Read list or acceptance criteria need the parked work counts as dependent). Nothing left that can move → status `DONE`.

## 5. Files

| File | What |
|---|---|
| `scripts/night.ts` (+ unit tests) | The driver (TypeScript via `tsx`, like `scripts/pre-push.ts`, so its logic is unit-tested): options `--until 07:30`, `--grace 20`, `--max-sessions 40`, `--dry-run`; preflight; the loop; limit detection; stop handling; logs. Runs on the Mac and inside WSL2. |
| `package.json` | `"night": "tsx scripts/night.ts"` |
| `.claude/commands/night.md` | The in-session rules: one night cycle (light resume, clock check, autopilot-style work, checkpoint, status file, exit) and `handoff` mode. |
| `.claude/night-settings.json` | Permissions for the headless session, passed with `--settings` (committed, so both laptops have it). The project deny list stays in force. |
| `.claude/hooks/notify.mjs` | unchanged: the driver sets `CLAUDE_SOUNDS=off`, which the hook already honours. |
| `progress/NIGHT_REPORT.md` | Started fresh each night (the last night's stays in git history): Summary · Tasks finished (SHA, CI) · Parked · Decisions to review · Questions for the morning · Sub-phase/phase closes awaiting sign-off · Limit pauses · CI and staging state · Exact next step. |
| `.night/` (git-ignored) | `status`, `STOP`, one log per session, `driver.log`. |
| `.claude/commands/resume.md` step 5 | If the handoff came from a night run: show NIGHT_REPORT's Parked, Decisions and Questions to the human first. |
| `CLAUDE.md` | §1 "Night mode" paragraph (after "Autopilot mode"), §7 `pnpm night`, §8 `/night`. Backup to `docs/backup/CLAUDE.md.2026-12-03.bak` first (CLAUDE.md backup rule). |

## 6. Driver details

- **Preflight** (refuses to start, with the reason): `claude` CLI found and logged in; tree clean; main and any handoff wip branch match origin; baton free or ours; no other night run (`.night/lock` with PID); Docker up (`pnpm services:up`); leftover `next-server` / `playwright` processes from earlier sessions are stopped (CLAUDE.md "Leave the laptop light").
- **Awake:** macOS `caffeinate -dimsu -w <driver pid>`. The lid must stay **open** and the charger in (a closed lid sleeps the Mac anyway). WSL2: the Windows power plan must not sleep on power (human step).
- **Each session:** `claude -p "/night" --settings .claude/night-settings.json --output-format stream-json` with `NIGHT_MODE=1`, `NIGHT_SOFT_STOP` / `NIGHT_HARD_STOP` (epoch), `NOTIFY_QUIET=1`; output logged to `.night/<time>-<n>.log`.
- **Usage limit:** the CLI's limit message is matched (exact wording read from the installed CLI during the build, plus a broad fallback pattern); the reset time is parsed when present (epoch or "resets 3am"), then sleep until reset + 2 min, else retry every 15 min. A retry while still limited spends nothing. A weekly cap simply waits until reset or 07:30.
- **Guards:** 3 sessions in a row with no new pushed commit and no status change → stop, final handoff, reason in NIGHT_REPORT (no usage burnt in a loop). A crash without a status file → retry after 2 min, counts toward the 3. `--max-sessions` cap. At `NIGHT_HARD_STOP` + 10 min a still-running session is interrupted (SIGINT), then the final handoff session saves what is on the tree to the wip branch.
- **Permissions:** `--permission-mode auto --permission-prompts none` (verified 3 Dec: auto mode works headless; anything that would prompt is denied, never hung). The project's allow list only applies once the folder is trusted (KI-139), so preflight requires it. `night-settings.json` adds night-only denies (production deploy, `gh secret`).

## 7. Build steps (one commit each, one task branch `wip/night-mode`)

1. `scripts/night.ts` logic with unit tests first: stop-time maths (soft/hard, past midnight, `--until` already passed), limit-message parsing (both formats, unknown), status handling, the no-progress guard.
2. The driver's process side: preflight, caffeinate, spawning sessions, logs, signals, the final handoff; `package.json` script; `.gitignore` `.night/`.
3. `.claude/commands/night.md`, `.claude/night-settings.json`, `notify.mjs` quiet mode, `resume.md` step 5, NIGHT_REPORT template.
4. CLAUDE.md §1/§7/§8 (backup first; diff shown to the human), DECISIONS entry, HUMAN_TASKS H-58.
5. **Proof:** `pnpm night --dry-run` with a fake `claude` (env `NIGHT_CLAUDE_BIN`) that answers CONTINUE, then a limit message with a reset 1 min ahead, then DONE: the log shows the restart, the wait and the handoff. Then one **real** short run in the day (`pnpm night --max-sessions 1`, the next real task step) to prove a headless session resumes, works, checkpoints, passes `clear:check` and exits with a status.
6. Normal close: `pnpm check` (+ unit tests), push the wip branch, CI green, main through the hook; KNOWN_ISSUES entry for any headless-CLI quirk met.

## 8. Human part (H-58)

- Once per laptop: in the repo folder run `claude` in a terminal and accept the trust dialog (KI-139); log in there if asked (the Mac already is). The driver finds the CLI on PATH or bundled with the VS Code extension, so nothing to install on the Mac.
- Windows laptop only: power plan "never sleep when plugged in" (WSL2 has no caffeinate).
- Each night: charger in, lid open, `pnpm night` in a terminal (VS Code can be closed; don't use Claude on this repo in VS Code while it runs). Morning: `/resume` as usual.

## 9. Known limits

- If the laptop sleeps, loses power or loses the network, the night stops at the last pushed checkpoint (nothing is lost; `/resume` continues).
- A weekly usage cap can end the night early (the driver waits, then hands off at 07:30).
- Phase sign-off, demos and anything only a human can do wait for the morning by design.
