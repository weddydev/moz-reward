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
Run: 2026-12-04 · started 23:06 (3 Dec) · ended 06:16 (autopilot off: human, after P3-04)
### Summary
Landed on main: P2-14 (`b180423`), the P3 brief and P3-04.
The run stopped on the human's word after P3-04; P3-05 not started.
Main CI on the P3-04 merge is still running.
### Done
- P3 brief — merge on main (docs only, CI paths-ignore: no CI run); P3's CARRIED rows moved to PROGRESS
- P2-14 — `b180423`, CI 47189275379
- P3-04 — `12574ce`, CI 47235877843
### Parked (needs you)
- Stale worktrees — `../moz-P3-brief` is stale (KI-304 pattern; resetting it was refused by the permission classifier) — remove it with `git worktree remove --force ../moz-P3-brief`; also `../moz-land-P2-14` and `../moz-land-P3-04` now that they have landed — suggested: remove all three
### Decisions to review
- Defaults taken in the P3 brief where PRODUCT is silent (the five questions below) — instead of asking first — undo: change the P3.md criteria before the task starts (DECISIONS 2026-12-04 "P3 brief review")
- Defaults taken in the P3-04 design where PRODUCT is silent (the six P3-04 questions below) — instead of asking first — undo: change the rules in `src/lib/offers/rules.ts` and the plan before step D (DECISIONS 2026-12-04 "P3-04 design: offers schema, Drop day, banner builder")
- P3-04 banner render runs in a child process, with the font tables committed — instead of rendering in the worker process — undo: render in-process in the banner job (DECISIONS 2026-12-04 "P3-04 step C")
- P3-04 offer times shown 24-hour; the offers list reads the newest 200 — instead of 12-hour times and paging — undo: change the format and the list limit (DECISIONS 2026-12-04 "P3-04 step D")
- P3-04 cap of 50 unused banners per shop per 24 h, and the E2E test hooks for banner jobs — instead of no cap / real renders in E2E — undo: change the cap and hooks (DECISIONS 2026-12-04 "P3-04 step E")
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
Run: 2026-12-04 · started 20:03 (3 Dec) · ended 06:35 (soft stop)
### Summary
P2-13 steps C (DSAR export), D (account recovery), E (erasure), the B–D security review fixes, F (retention purge) and F2 (audit_logs partitioned by month) are built on `wip/P2-13`, rebased onto main `497b1b1` with migrations renumbered 0067–0073; pushed HEAD `89b4216`.
Nothing landed on main yet. CI 47282175339 on `89b4216` was still running at the stop (NOT VERIFIED); the previous run on `5d39063` was green.
Next: step G UI (plan §8), H FOLLOWUPS, gate:task, security review of E–H, land.
### Done
- P2-13 step C DSAR export — on `wip/P2-13` `782f6d4` (not on main yet)
- P2-13 step D account recovery (server) — `a2ec618`
- P2-13 step E erasure (server) — `0fbd611`
- P2-13 security review fixes, steps B–D (0 BLOCK/HIGH; MEDIUMs + LOWs 4/5/7) — `1f26146`
- P2-13 step F retention purge — `6c33afd`
- Rebase onto main `497b1b1` + migration renumber `6c9a434` + DSAR coverage fix `5d39063`; CI 47275241883 green (attempt 2; 47272258440 on `f87ff19` green)
- P2-13 step F2 audit_logs partitioned by month (migration 0073, `moz_partitions` definers, 2-year drop, release-check step 7) — `89b4216`; CI 47282175339 running at stop
### Parked (needs you)
- none
### Decisions to review
- Plan defaults: DSAR withholds open fraud flags; blocked customers can't sign in or be looked up; erasure keeps approved applications, invoices, consents; inactive accounts flagged for admin review, never auto-erased; `fflate` added; only customers recoverable — instead of silent PRODUCT defaults — undo: amend the plan (DECISIONS 2026-12-03 "P2-13 plan: defaults for customer tools, DSAR and erasure")
- DSAR: self-service export limited to 3 in 30 days; 5 downloads / 7 days shared by link and account; `audit_logs` excluded from the export (solicitor to confirm, H-23) — undo: change `SELF_EXPORTS_PER_30_DAYS` / `DSAR_EXCLUDED` (DECISIONS 2026-12-03 "P2-13 step C: DSAR export details")
- DSAR: `offers` (and `nfc_tag_batches`) excluded as shop/admin content, so a staff user's export doesn't list offers they created (their `shop_staff` rows are exported) — instead of exporting `offers.created_by` rows — undo: move `offers` to `DSAR_SOURCES` (commit `5d39063`)
- Recovery: "last shop visited" = latest earn/redeem; unconfirmed new address cancelled after 72 h; old address kept only until the "email changed" notice is sent (≤ 7 days) — undo: recovery service rules (DECISIONS 2026-12-03 "P2-13 step D: account recovery details")
- Erasure: one worker-only definer `customer_erase`; ledger/memberships/receipts/consents/audit kept as ids; refused for a shop's only active owner (C-122); C-57 asks for the profile again — undo: `customer_erase` (DECISIONS 2026-12-03 "P2-13 step E: erasure details")
- Review fixes: an unsent old-address notice fails the recovery (`notice_unsent`) rather than waiting forever; approvals refuse blocked/erased members instead of cancelling their requests at block time — undo: recovery job / `shop_member_account_open` check (DECISIONS 2026-12-03 "P2-13 security review fixes (steps B–D)")
- Retention: one audit row per run (not per category); slow alarm on the first 10-minute budget hit (plan said twice); inactivity columns on `users` (not `customer_profiles`); notifications live 12–13 months (whole months) — undo: `src/lib/retention.ts` / 0072 (DECISIONS 2026-12-04 "P2-13 step F: retention purge")
- Audit partitions: one combined `health.partitions` alert naming every table under 2 months ahead (`detail.monthsAhead`), instead of a separate alert per table; audit months dropped at 2 years before P5-07's export watermark exists (C-300) — undo: `src/server/ops/health-rules.ts` / 0073 (DECISIONS 2026-12-04 "P2-13 step F2: audit_logs partitioned by month")
### Questions
- Delete leftover branch wip/P2-13-f2? Approved 4 Dec; now human task H-80 (Claude's delete was declined at the permission prompt).
### Awaiting sign-off
- none
