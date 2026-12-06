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
Run: 2026-12-05 · started 18:35 · ended 2026-12-06 12:00 (soft stop, moved to 12:00 by the human for this session), with restarts after the usage limits at 19:45, 00:42, 05:45 and 10:50 as the human asked
### Summary
P3-13 (Featured slots, admin), P3-10 (Suggestions inbox) and P3-07 (Notifications: inbox, Web Push, preferences) landed on main. Main went red on services branch coverage after the P3-07 merge (89.95%); fixed with tests and merged (`828a3b84`, 90.61%), main CI 47612666468 on it still running at the stop.
P3-08 (Announcements) step A is pushed on `wip/P3-08` (`b2d48f77`); step B (offer notify, held-push link fix, dashboard page, E2E, close) is next. P3-11 and P3-12 moved from lane B to lane A (6 Dec, human-approved).
New standing rule: autopilot restarts 5 minutes after each usage-limit reset (`078236b2`).
### Done
- P3-13 — merge `234daf71`, CI 47532849609
- P3-10 — merge `a0c188a3`, CI 47545421133
- P3-07 — merge `056a4605`, CI 47592835444
- Main-red fix (services branch coverage after P3-07, KI-73) — merge `828a3b84`, CI 47599963405 on `1e8cb5b2`
### Parked (needs you)
- H-66 — VAPID keys exist only as GitHub secrets — add the "Moz Rewards: VAPID keys (Web Push)" note to the password manager (HUMAN_TASKS H-66) — 2 min
- H-67 — real-device push check (Android Chrome + installed iOS PWA) — Claude tells you when staging runs P3-07 and seeds a notice; then follow HUMAN_TASKS H-67 — NOT VERIFIED until then
### Decisions to review
- P3-13: a slot's payment is recorded by hand on the slot row (amount, date, method, reference), recorded once, with no `payments` row and no invoice — instead of a `payments` row + invoice like plans — undo: move the payment columns to `payments` and issue an invoice (DECISIONS 2026-12-05 "P3-13: Featured slots (admin)")
- P3-13: the feed reads running slots only through the `offer_feed_featured()` definer (public read policy on `featured_slots` dropped, a MEDIUM found and fixed) and re-checks each slot's window at render — instead of a public read policy — undo: restore the policy in a new migration (same DECISIONS entry)
- P3-13: migration 0091 was edited in place before it reached main (adds `ends_at` to `offer_feed_featured()`) — instead of a follow-up migration — undo: none needed once on main (same DECISIONS entry)
- P3-10: COMPLIANCE §2.6 "Suggestions" keeps a suggestion 12 months after it was made (retention job; worker can't delete sooner) — a default, solicitor to confirm — undo: change the interval in the retention guard + `src/lib/retention.ts` (DECISIONS 2026-12-05 "P3-10 … step A")
- P3-10: the "Recently dealt with" list says a Send was "Not sent" because the member no longer accepts offers, which tells the owner they opted out or muted (MEDIUM, kept: the criteria want an unsent outcome shown plainly) — instead of a neutral "Not sent" — undo: drop the reason in `src/features/suggestions/view.ts` (DECISIONS 2026-12-05 "P3-10 … step B")
- P3-10: erasure deletes a customer's suggestions by a trigger on `customer_profiles` (`erased_at` set) — instead of inside `customer_erase` (MEDIUM; lane B's 0093 also replaced `customer_erase`) — undo: fold the delete into the next `customer_erase` replacement and drop the trigger (DECISIONS 2026-12-05 "P3-10 … step A")
- P3-10: the birthday job drafts birthdays from tomorrow to 7 days ahead (not only day 7), and drafts run 14 days from Send by default — instead of day 7 only / another validity — undo: `src/lib/suggestions.ts` window and defaults (DECISIONS 2026-12-05 "P3-10 … step A")
- P3-07: a browser's endpoint moves to another account only when it sends the stored keys (same browser), else 409 — instead of the brief's "moved to the new user" — undo: drop the key check in `push_subscription_move` (DECISIONS 2026-12-05 "P3-07 … step A" (1))
- P3-07: subscriptions are tied to the session that bound them (sign-out/revocation/expiry removes them); a page load only re-binds the user's own row, never moves a device — instead of "signing out removes the subscription" — undo: drop the session FK (DECISIONS 2026-12-05 "P3-07 … step A" (2), 2026-12-06 "P3-07 close: a load's re-bind …")
- P3-07: push is at-least-once (a crash between send and settle re-sends after the 2-min lease; SW tag + Topic replace the duplicate) — instead of exactly-once — undo: n/a (DECISIONS 2026-12-06 "P3-07 step B" (5))
- P3-07: the cross-shop cap counts a push at planning time even if later dropped or refused (errs safe: fewer pushes) — instead of counting only sends — undo: count in the send loop (DECISIONS 2026-12-06 "P3-07 close: review fixes …" (5))
- P3-08 step A: the shop's 2-notices cap uses a rolling 168-hour window (absolute hours, so a DST week is an hour short/long in UK wall time); a time at most 30 days ahead; cancel only before sending starts; push text "<shop>: <body>"; the quota label shows the time the next slot frees ("1 of 2 left; next frees 9 Dec, 14:05") — instead of a calendar week / other limits — undo: `src/lib/announcements.ts` + migration 0101's cap trigger (DECISIONS 2026-12-06 "P3-08 step A", on `wip/P3-08` until it lands)
### Questions
- none
### Awaiting sign-off
- none
### Notes
- Two gate runs were red in suites P3-13 doesn't touch because of local services (MinIO mounted from the removed `moz-P3-02b` worktree, a leftover backup-pitr dir, a short DNS stall); fixed locally, recorded as KI-213.
- A read of the local env files (to check the SMTP host) was refused by the permission classifier; not retried, not needed.

## Lane B · Badshah
Run: 2026-12-06 · started 22:05 IST (16:35 UTC) · (running; soft stop 07:15 IST; restart timer 01:53 IST after the 01:50 usage-limit reset)
### Summary
P2-16 continuing: step J (`gate:phase --part local`) running in the background since 21:30 IST; step L (RUNBOOK §25–30) and FOLLOWUPS 41 written in worktree `../moz-P2-16-L` (local commits 04d63e9a, 335eaff6); step K's `/join` mail ceiling written, tests not yet run (nothing heavy beside the gate).
### Done
### Parked (needs you)
### Decisions to review
### Questions
### Awaiting sign-off
- none
