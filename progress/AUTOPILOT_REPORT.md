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
Run: 2026-12-04 · started 23:06 (3 Dec) · running
### Summary
P3 brief landed on main (docs only). P2-14 waits on CI 47175137341 for `f8c0abe`, then lands; P3-04 next.
### Done
- P3 brief — merge on main (docs only, CI paths-ignore: no CI run); P3's CARRIED rows moved to PROGRESS
### Parked (needs you)
- none
### Decisions to review
- Defaults taken in the P3 brief where PRODUCT is silent (the five questions below) — instead of asking first — undo: change the P3.md criteria before the task starts (DECISIONS 2026-12-04 "P3 brief review")
### Questions
- Who sees the Feedback page and replies, and who can Send/Skip Suggestions? — went with: Feedback and replies open to owner and staff; Suggestions Send/Skip owner only
- What is the AI daily spend cap? — went with: £2 a day
- Which notifications fall in each category? — went with: offers = offer notifications, private offers, announcements; rewards = birthday, win-back, happy hour, recap; reminders = saved-offer and Daily Drop reminders
- How do the referral cap and a reversed award behave? — went with: the cap (10 a month) limits the referrer only; reversing the qualifying award keeps both bonuses and raises a fraud flag
- Who gets the monthly recap push? — went with: only customers opted in at an unmuted shop they visited that month
### Awaiting sign-off
- none

## Lane B · Badshah
Run: 2026-12-03 · started 20:03 · running
### Summary
P2-13 step C (DSAR export) pushed on wip/P2-13 `9b7ba4e`; CI 47193888625 running. Next: step D (account recovery).
### Done
- none yet (on main)
### Parked (needs you)
- none
### Decisions to review
- DSAR: self-service export limited to 3 in 30 days; 5 downloads / 7 days shared by link and account; `audit_logs` excluded from the export (solicitor to confirm, H-23) — undo: change `SELF_EXPORTS_PER_30_DAYS` / `DSAR_EXCLUDED` (DECISIONS 2026-12-03 "P2-13 step C: DSAR export details")
### Questions
- none
### Awaiting sign-off
- none
