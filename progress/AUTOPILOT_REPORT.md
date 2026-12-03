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
P3 brief and P2-14 landed on main (P2-14 merge `b180423`, main CI on it running). P3-04 on `wip/P3-04`: steps A–B done (CI 47194367950 running); rebase onto main, then step C (banner builder).
### Done
- P3 brief — merge on main (docs only, CI paths-ignore: no CI run); P3's CARRIED rows moved to PROGRESS
- P2-14 — `b180423`, CI 47189275379
### Parked (needs you)
- none
### Decisions to review
- Defaults taken in the P3 brief where PRODUCT is silent (the five questions below) — instead of asking first — undo: change the P3.md criteria before the task starts (DECISIONS 2026-12-04 "P3 brief review")
- Defaults taken in the P3-04 design where PRODUCT is silent (the six P3-04 questions below) — instead of asking first — undo: change the rules in `src/lib/offers/rules.ts` and the plan before step D (DECISIONS 2026-12-04 "P3-04 design: offers schema, Drop day, banner builder")
### Questions
- Who sees the Feedback page and replies, and who can Send/Skip Suggestions? — went with: Feedback and replies open to owner and staff; Suggestions Send/Skip owner only
- What is the AI daily spend cap? — went with: £2 a day
- Which notifications fall in each category? — went with: offers = offer notifications, private offers, announcements; rewards = birthday, win-back, happy hour, recap; reminders = saved-offer and Daily Drop reminders
- How do the referral cap and a reversed award behave? — went with: the cap (10 a month) limits the referrer only; reversing the qualifying award keeps both bonuses and raises a fraud flag
- Who gets the monthly recap push? — went with: only customers opted in at an unmuted shop they visited that month
- P3-04: can End early be used in every plan state? — went with: yes, End early is allowed in every plan state
- P3-04: what can change once an offer is live? — went with: the age-restricted flag can only be switched on; audience and kind are locked
- P3-04: what may banner text contain? — went with: only the fonts' characters; emoji is refused
- P3-04: limits on claims per customer and stock? — went with: claims per customer 1–10, only raised on a live offer; stock 1–10 000 and never below the claims made
- P3-04: can permitted staff publish Drops and set notify? — went with: yes
- P3-04: what does Re-post do? — went with: opens a prefilled form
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
