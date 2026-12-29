# Autopilot report

_Written by autopilot while it runs (`.claude/commands/autopilot.md`, PX-02); read first by the morning `/resume` (your lane's section first). Each lane edits only its own section, on main, in its progress commits. A new run resets its own section from the template below; the last run's text stays in git history._

<!-- Template for a lane section:
## Lane <id> · <developer>
Run: <YYYY-MM-DD> · started <HH:MM> · ended <HH:MM> (<soft stop | usage limit | autopilot off | nothing ready>)
### Summary
<2–4 lines: what got done, what stopped the run, anything still running (CI, deploy)>
### Done
- P4 closed (fast, human 14 Dec): PHASES ticked, DECISIONS "P4 close fast"; staging quick check after Deploy 49204743778
- P4-10 Phase hardening landed — merge `18a9eff2`, CI 49194819936 green on `8f8edafb`
- fu-B-p4c P4-C close LOW follow-ups + shop/customer shell dock scroll-padding — merge `46606158`, CI 49035801830 green on `b7d9d403`
- <task> — <commit on main>, CI <run id>
### Parked (needs you)
- vault [PD-10] + celebrations [P1-15] @perf on slow CI runners (71–97 ms vs 65): optimise or a per-spec allowance? Blocks a fully green every-spec run (FOLLOWUPS #266). Suggested: optimise the celebration's `showModal()` frame first (KI-133); allowance only if that fails.
- <task> — why — what you must do or decide — suggested answer
### Decisions to review
- DI-04 notice text: approved by Badshah at ~05:50 IST; gate PASS, landing next.
- P3 gate E2E evidence: CI's every-spec 5-project run (scheduled.yml suite=e2e) on the landing commit, as the P2 close did — instead of the Mac's local 5-project run, which hit different load flakes each time (runs 2–3: 2/7 failures, all pass alone; KI-77). Other gate steps local. Undo: re-run `gate:phase --part local` with fewer workers.
- P3 close taken back by lane A (human 04:48); lane B's soft stop moved to 09:00 (human 04:38, CLAUDE.md + autopilot.md, backup `docs/backup/CLAUDE.md.2026-12-10.bak`).
- P3-14 criterion 3 claims: staging (H-71) saturated before any claim (ok 0) → capacity note (indicative rule, 8 Dec) + a claims-only medium-load k6 pass on a local production build for genuine errors — instead of a second staging run with you at the terminal. Undo: run H-71's k6 step with fewer VUs.
- Demo 4 (criterion 11) recorded from the journey specs on a local production build of the landing commit, as Demo 3 was (DECISIONS "P2-16 S": staging credentials live on the host only) — instead of on staging.
- <decision> — instead of <alternative> — undo: <how> (DECISIONS <date> "<title>")
### Questions
- <question> — went with: <default taken>
### Awaiting sign-off
- <phase close, or "none">
-->

## Lane A · talha.syed
Run: 2026-12-29 · started 07:18 · ended 12:05 (talha.syed is back and asked for the stop)
### Summary
W1, W2 and W3 are done and on staging where they belong there (W1's branch waits for the server work). Built but not landed: the countries' first release, the rating flow, and most of the countries' second release; lane A's next release is possible from 30 Dec. Go-live: 2 of 8 points done, the next one waits for the restore test (H-143). Still running at the end: CI only.
### Done
- W1, security review of the second Tunnel release: `5084b3e84` approved, nothing to fix before landing (one LOW goes in with its next rebase)
- W4, the brief for the countries' first release: `450b58657`, security check done: one HIGH and four MEDIUM corrected in the brief before building (happy hours would have paid gold at the wrong time after a rollback)
- W2 built, `9f6a438ca`: production may send 300 emails a day and staging 100; browser error reports on for production only. A privacy fault fixed on the way: names from button labels no longer reach the error reports. Not landed yet
- W3, the lock, step A: `f08278612`; while production is private, only listed addresses can open an account. Closing the public pages is in work
- W2 finished and fully approved, `94fb87199`
- W3, the lock: public pages closed, `8e5520031`, security review passed with three small notes; the deploy part and the full gate are in work on `wip/fu-A-rel29`
- W4, countries: a switch per country `4906929a3`, 3 Featured places per country `465b39db2`; one country at a time on Offers is in work
- **On staging, checked 09:28:** the joint release (email limits, browser error reports, the lock), Deploy 52443755794; every public page answers as before
- W4, countries: customers see one country at a time on Offers, `2c2eebdeb`; happy hours on the shop's clock in work
- W5, countries release 2 (law, privacy, billing): brief `21a3c8731`, security check done; three serious faults corrected before building
- W5, countries release 2: legal texts per country written as drafts, `e39cc9efe`; terms and 18+ in work
- W4, countries release 1: all five steps built and security reviewed; three customer pages brought back under their size limits
- W8, the rating flow: built and proven in a phone browser, `4ebe9c514`; two reviews running
- W5: joining asks for the terms, and 18+ abroad, proven in a phone browser, `38df8bf55`; billing database `cf8e5e87f`; Market UK only and billing services in work
- W8, the rating flow: finished, `addba79e9`; both reviews passed and their points fixed; new pictures of screen 6 `4d98903bc`
- W5, countries: Market UK only `d973bb824`, "Featured · Ad" `e59bba122`, logs 180 days with incident steps and privacy records `45ce28fa4` (a leak of visitor IP addresses into the log on a 502 stopped on the way), invoices and mails in the shop's currency `1f6667180`, tax number `595c8faa2`; all merged in `69d6fb74b`. Left: admin screens, prices, one journey per country, gate, security review
- W6: re-sending an owner invite needs a fresh code, `4dee6e7e5`; one line was done already, four are open
### Skipped, to be faster
- W3, the lock: local browser tests in one browser only (CI runs the others), no screenshots or wording polish for the closed page. All tests that prove the lock stay
- Everywhere: local browser tests beyond the phone Chromium project, visual and wording polish, some 1440 screenshots, macOS pictures of screen 6
- One full gate for the joint release instead of one per branch; no second security round on corrected briefs or on medium and small findings; no repeat of tests that had passed
- The Offers scale test with a country filter; why the page sizes had grown
### Parked (needs you)
- H-144: Badshah types the list of people who may use private production; needs your sign-in and test addresses, sent directly
- The restore test, H-143: Badshah types the backup passphrase
### Decisions to review
- My mistake: a staging check printed the staging login in this local chat (not in the repo). Badshah decides whether it is changed, as on 24 Dec
- Emails, left to Claude: staging 300 a day, production 100 until launch, then production gets nearly all
- W2's review found an older fault: broken error reports from a stranger could drown real alerts. Being fixed in W2
- Carried over from the last run: two medium findings of the password reset review go to "before real customers" (a longer retry for reset mail, an email limit that counts Resend alone; FOLLOWUPS)
### Questions
- **Answered 29 Dec, DECISIONS:** Two shop dashboard pages are about 1% over your size limits (208.7 of 207.0 KB and 215.5 of 214.2), as main already was before today. Suggested: accept for now; a cheap trim is in the follow-ups. Went with: no limit changed
- **Answered 29 Dec, DECISIONS:** For the client: prices in SAR, INR and PKR. Went with: "Price agreed with you before you pay" until an admin enters them
- **Answered 29 Dec, DECISIONS:** For the client: the name of the privacy contact. Went with: a placeholder
- W3, the lock: may a stranger send a shop application on `/join` while production is private? Went with: no, our own shops come in by invite
- W3: the sign-in page says "Moz Rewards is open by invitation for now" to everyone while private. Went with: yes
- The client's answers to questions 18 to 20 in HUMAN_TASKS (first country, legal advisers, prices per currency); went with: not waiting
### Awaiting sign-off
- none

## Lane B · Badshah
Run: 2026-12-23 evening · started 21:02 IST · soft stop 09:00 (24 Dec) · parallel mode, phase P6 (P5-D follow-ups) · restart timer 02:11 (reset time estimated)
### Summary
Four items landed overnight and are on staging: flaky tests, what stays on a phone when someone else signs in or signs out (two parts), and a fix for main's CI, which was red from 01:50 to 04:33. Staging stayed healthy throughout; after each of our Deploys every page checked answered and the health checks passed. The signed-in pages there and a real phone were not tested. A fifth item, `fu-B-rulesfocus` (one test, CI green), is ready to land in the next session: its Deploy couldn't be checked before 09:00. The run ended 08:12, nothing else was ready. Needed from you: one look at Sentry, and two answers under Questions.
### Done
- `fu-B-p513low2` landed 06:19: after a sign-out, notifications still on the screen close, a saved card that can't be deleted never goes to someone else, and alerts follow the signed-in person on every page; CI 51470233413, gate PASS, security review APPROVE
- Main's CI was red from 01:50 to 04:33: one browser test of the wallet page ran out of time on slow CI machines (KI-393). It has more time now; measured, our change didn't slow the page. CI 51454040459 green, Deploy 51458762733, staging checked 04:35
- `fu-B-ki233` + `fu-B-p513low` landed 01:08: flaky tests fixed, and what stays on a phone when someone else signs in (photos, saved card, notifications); CI 51412800102, gate settled by parts (KI-390): on 48bb9af8 every step PASS up to E2E (unit 6891, int 8704), E2E 639 passed; then here the failed and the cut-off tests green, parity PD-06 70/70 (one tile 6/6 on repeat), no @perf spec in these tasks
### Parked (needs you)
- One look at Sentry (project mozrewards, staging) for tonight's Deploys: lane A's `fu-A-p6low`, Deploy 51380509717 (22:02), `fu-A-p6low2`, Deploy 51392986651 (23:04), lane A's `fu-A-mfareset`, Deploy 51415134611, ours, Deploy 51458762733 (04:30), lane A's `fu-A-signin`, Deploy 51465503015, ours again, Deploy 51482753387 (07:00), and any later one named under Done. NOT VERIFIED until then; pages and health checks are fine **Done 08:33 (Badshah): one issue, our own origin check (MOZREWARDS-T), no real fault.**
### Decisions to review
- `fu-B-flakes2` joins `fu-B-ki233`: one branch, one CI, one Deploy (lane A's advice, 20:55), built on lane A's `fu-A-p6low` so its CI run still counts after that lands — undo: none needed, tests only
### Questions
- A staff member's sign-in lasts 12 hours (an admin's 2), but their phone goes on getting the shop's alerts ("An award of 50 gold is waiting for you") for up to 30 days after the last sign-in, unless they open the app signed out. It has always worked this way. Stop the alerts when the sign-in runs out? — **answered 24 Dec 09:10 (Badshah): leave it.** went with: leave it for now, because owners would then miss alerts 12 hours after signing in; my suggestion is to keep it for owners and stop it for staff who were removed (that part already works)
- Carried from 22 Dec: announcement pushes keep UK quiet hours, so a morning push waits until 11:00 in Riyadh, 13:00 in Karachi, 13:30 in India. Change it? — **answered 24 Dec 09:10 (Badshah): leave it.** went with: leave it, as the DI plan says
### Awaiting sign-off
- none
