# Autopilot report

_Written by autopilot while it runs (`.claude/commands/autopilot.md`, PX-02); read first by the morning `/resume` (your lane's section first). Each lane edits only its own section, on main, in its progress commits. A new run resets its own section from the template below; the last run's text stays in git history._

<!-- Template for a lane section:
## Lane <id> · <developer>
Run: <YYYY-MM-DD> · started <HH:MM> · ended <HH:MM> (<soft stop | usage limit | autopilot off | nothing ready>)
### Summary
<2–4 lines: what got done, what stopped the run, anything still running (CI, deploy)>
### Done
- <task> — <commit on main>, CI <run id>
### Parked (needs you)
- <task> — why — what you must do or decide — suggested answer
### Decisions to review
- <decision> — instead of <alternative> — undo: <how> (DECISIONS <date> "<title>")
### Questions
- <question> — went with: <default taken>
### Awaiting sign-off
- <phase close, or "none">
-->

## Lane A · talha.syed
Run: 2026-12-06 · started 22:27 · running (restart timer 02:15 after the 02:10 usage-limit reset)
### Summary
Running: P3-11 Refer a friend claimed (`wip/P3-11`), then P3-12.
### Done
- none yet
### Parked (needs you)
- none
### Decisions to review
- none
### Questions
- none
### Awaiting sign-off
- none

## Lane B · Badshah
Run: 2026-12-06 · started 21:48 IST (16:18 UTC) · (running; soft stop 07:15 IST; restart timer 01:53 IST after the 01:50 usage-limit reset)
### Summary
P2-16: step L (RUNBOOK §25–30) and K batch part 1 committed on `wip/P2-16` (`40f000d8`). The first phase-gate run was stopped (my worktree `node_modules` symlink broke `next build`, KI-145); the gate re-runs on `40f000d8` since 17:05 UTC.
### Done
- P2-16 L — RUNBOOK for P2 — `04d63e9a` (wip/P2-16)
- P2-16 K part 1 — /join mail ceiling, IPv6 /48 limiter bucket + redis memory alert, tag batch regenerate + status read — `40f000d8` (wip/P2-16), CI 47676721065
### Parked (needs you)
### Decisions to review
- `/join` confirmation mails capped at 50 per UK day; over it the mail is skipped (application kept) — instead of no cap — undo: raise `APPLICATION_MAIL_DAILY_CEILING` (DECISIONS 6 Dec "P2-16 K: `/join` confirmation mail ceiling")
- Tag batch "Regenerate" makes the clicking admin the batch's producer (`created_by`); the original maker stays in the audit log — instead of a separate column — (DECISIONS 6 Dec, P2-16 K tag batch)
- IPv6 /48 bucket applies to every per-IP limit (10× the /64 limit) — carrier/office users behind one /48 share it (DECISIONS 6 Dec, P2-16 K limiter)
### Questions
### Awaiting sign-off
- none
