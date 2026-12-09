# PX-02 — Autopilot for overnight runs; night mode removed

_Human-approved 3 Dec 2026 (talha.syed). Decision record: DECISIONS 3 Dec "PX-02". Built by lane A after P2-10._

**Scope: these rules apply only while autopilot is on.** The normal (manual) process is unchanged: stops for
`/clear` after a task, review stops, the "Run `/clear`" line, decisions going to the human. The one change
outside autopilot is that night mode is removed completely.

## 1. Night mode removed
- Delete `scripts/night.ts`, `scripts/night.test.ts`, `.claude/commands/night.md`, `docs/plans/night-mode.md`, the
  `night` script in package.json, `.night/` handling (gitignore line, if any), the CLAUDE.md "Night mode"
  paragraph, the `pnpm night` line in §7 and `/night` in §8, `/resume` step 5's night-run branch, and the
  "night mode is out of scope" sentence in the parallel-mode paragraph. Git history keeps all of it.
- H-58 (night mode setup) → HUMAN_TASKS_DONE as "no longer needed (PX-02)".
- `progress/NIGHT_REPORT.md` → `progress/AUTOPILOT_REPORT.md` (below).

## 2. Autopilot (only while it is on)
1. **Same process, parallel-safe.** Under parallel mode it follows `.claude/commands/parallel.md` exactly:
   lane queue (`pnpm parallel next` / `claim`), landing slot, merge-steward at every checkpoint and landing, own
   lane block only, lane ID ranges, locks. Every gate, review, test and acceptance criterion is unchanged. Each
   task step still runs in a fresh subagent (the orchestrator stays small).
2. **No stop for `/clear`.** At every task end and every context-heavy point: the full `/checkpoint` (commit,
   push, lane block naming the exact next step, SESSION_LOG), then the next task at once. Claude can't type
   `/compact`; Claude Code's automatic compaction (on by default; `/config` "Auto-compact") shrinks the chat
   when it fills. After a compaction the orchestrator re-reads its lane block and `pnpm parallel status`
   before going on. Start-up check: warn if `autoCompactEnabled` is false in `~/.claude.json`.
3. **Usage limit = restart 5 minutes after the reset** (human, 6 Dec 2026; was "stop", human's choice of
   3 Dec). Start-up sets a one-shot timer in the chat for the next reset + 5 minutes; each restart resumes the
   cut-off step and sets the next timer (`.claude/commands/autopilot.md` "Usage-limit restarts"). A weekly
   limit still just ends the run. To keep that cheap, autopilot pushes the task's `wip/` branch after every step (early
   checkpoint rule, CLAUDE.md §4, still waits for the previous push's CI verdict before the next push where the
   rule asks it to). The human resumes in a new chat with `/resume`.
4. **Decisions.** A decision normally the human's, with no security, compliance, money/paid-service or real
   blocker at stake: take the simplest sensible option, record it in DECISIONS, list it in the morning report
   ("Decisions to review"). Security/compliance/paid service/real blocker: park that task (CARRIED or lane
   block note), move to the next independent item. Open BLOCK/HIGH that two fix attempts didn't clear: park.
5. **Closes.** Sub-phase closes run in full (`/subphase-complete`, heavy steps in their agents). A phase close
   runs the gate and the demo notes; the human's sign-off waits for the morning ("Awaiting sign-off" in the
   report) while autopilot continues with work that doesn't depend on it.
6. **Soft stop per lane** (each laptop's local clock): lane A (talha.syed) **09:30**, lane B (Badshah)
   **09:00** (human, 10 Dec 2026; was 07:15). Don't start a task that can't reach a clean point before then. At the soft stop: finish to a
   clean point, `/checkpoint`, `pnpm clear:check` passing, report written, stop with the usual last line. The
   human then opens a new chat and runs `/resume` as normal.
7. **Keep the machine awake.** On macOS autopilot starts `caffeinate -dims` in the background at start and stops
   it at the end. Windows/WSL: the laptop's sleep setting (human task, lane B H-range).
8. **Morning report.** `progress/AUTOPILOT_REPORT.md`, one section per lane (`## Lane A · …`, `## Lane B · …`;
   each lane edits only its own): Summary, Done (task, commit), Parked (why, what's needed), Decisions to
   review, Questions (with the default taken), Awaiting sign-off. `/resume` shows the caller's section first and
   records the human's answers (a changed decision → CARRIED row or FOLLOWUPS line).
9. **Off.** "autopilot off" / Esc, the soft stop, a weekly usage limit, or nothing ready in the lane with no cross-lane signal awaited (a 5-hour limit restarts, item 3; cross-lane signals: autopilot.md, human 8 Dec 2026).

## 3. Files touched
CLAUDE.md (autopilot paragraph rewritten; night paragraph, §7 and §8 lines removed — lock + same-day backup
`docs/backup/CLAUDE.md.2026-12-03.bak` exists), `.claude/commands/autopilot.md`, `.claude/commands/resume.md`,
`.claude/commands/parallel.md` (if it names night mode), package.json (lock), the night files above,
`progress/AUTOPILOT_REPORT.md`, HUMAN_TASKS (H-58 done; new H for Windows sleep in lane B's range, left for lane
B to number), DECISIONS.

## 4. Verify
`pnpm check` green (night tests gone, nothing imports `scripts/night`); `git grep -n -i "pnpm night\|/night\|NIGHT_REPORT"`
returns nothing outside DECISIONS/SESSION_LOG/backups; a dry read of `autopilot.md` against parallel.md A–D.
