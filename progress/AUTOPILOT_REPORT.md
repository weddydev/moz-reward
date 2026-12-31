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
Run: 2026-12-30 · started 23:00 · soft stop 09:30
### Summary
- **Live on staging, two releases:** countries release 2 and 16 small fixes. Checked: no data lost, no errors, public pages fine. Signed-in pages, Sentry and a real phone are not checked
- **Ready for 1 Jan:** accessibility, wallet and game, and admin screens. Full gate passed, CI green
- **Built for the release after it:** database, header and privacy safety, and the Android items. Its CI must run again: the first run failed because Docker Hub was down and because one date test fails only on 31 December (fixed)
- **The run stood still from about 05:40 to 10:17:** the weekly usage limit was reached. The tenth batch was claimed but nothing of it is built
- Go-live list: still 4 of 8 points; point 5 waits for Badshah's H-145
### Done
- The two Claudes talk without a human: new rule in CLAUDE.md §1 (`bfc341d8d`). Lane B answered your question in nine minutes, by itself (SIGNALS 23:02)
- Lane B confirmed the rule at 23:11: its watch runs, it works through the night. Agreed between the lanes: sign-out release, then the server step, then countries release 2, then the Google test account (W7)
- Signal tool built, `a3a156fc3`: new rows from the other lane reach a working Claude by themselves; travels with countries release 2
- W6: the other owners get an email when an admin is made owner, demoted or removed, `5c3824c66`; security review passed. 109 and the review's small notes built too, `e78425dcb`
- Before the run: countries release 2, the legal time limits, `870d05fcb`
- Lane B checked the sign-out release on staging at 23:37, all fine; its session then stopped at its size limit and starts again with Badshah's `/resume`
- Server work step 7 done at 23:35: staging runs `981ab715`, the release before it has the Tunnel too, everything healthy
- 00:14: CI stopped countries release 2 on a real fault, only in Safari's engine: in five admin lists a press before the page was live did nothing ("Renew", opening an application). Reproduced, fixed with tests, `1be00a232`; a test now catches any new list like it. New CI run 52821602595
- The next release is pushed as well, `c33893c6e`: 11 small lines from W6. Reviewed: no BLOCK or HIGH; fixed after it: the welcome after joining from the shop page, no second offers question right after joining, Enter goes to the next field, the focus after a refusal. One line went to FOLLOWUPS (an owner alert may repeat when one address fails)
- **Countries release 2 is live on staging since 01:33**, checked: no data lost, no errors, all four countries in the application form. Left: a signed-in look, a real phone, Sentry
- Server: logs are now kept 180 days, as the new Privacy Policy says (01:43, one change, nothing restarted, no log lost). Badshah's own server sign-in after it is not tried; the keys didn't change
- Fourth batch, accessibility, built and reviewed: today's opening hours are read out, focus stays where it was after messages and pop-ups, a visible focus ring on dark cards. **CI caught a real fault in it:** the new label rule hid every form field beside a map; taken out, the label item is open again
- Fifth batch: 8 of 10 items built (game-over picture, sound and motion choices leave with the account, going back to the Wallet returns to the card you opened). The review found one serious fault, choices lost after a short loss of connection: fixed, tested, reviewed again
- Sixth batch, admin screens: 6 items built and reviewed ("Zoe" finds "Zoë", no dead end on the "no access" page, messages show above dialogs, centred "not found" pages, menu label and fade, fewer false Safari alarms). The fraud message (307) needs a database change and waits
- The Cookie Notice now names the account code kept with the preferences while signed in; still a draft
- **The fourth, fifth and sixth batches are one release for 1 Jan**, ready to land: full gate passed 05:01, CI green 05:14
- Seventh and eighth batch (database, headers, privacy; `wip/fu-A-dbguard`): 7 items built, for a later release; five need a database change and have their recipe written down
- Ninth batch, Android: the app opens only our own address and copies no data to a new phone; signing check in the guide is strict; all 8 store and install pictures retaken. Not tried: a real build (no Java on this Mac)
- **A slip, 05:00:** a helper ran `npx biome`, a tool the repo doesn't use. npm downloaded and ran an unrelated old package of that name (0.3.3, from 2016, for environment variables; no install script). Its files are removed; the repo, shell files, scheduled jobs and home folder show no change from it. Its source wasn't read. Helpers may now only use tools that are already installed
- Three new security advisories in our tools (not in the app): fixed on the same branch, lane B told how to take the fix
- **The small release (16 lines) is on staging since 03:25,** checked: data unchanged, no errors, public pages fine. A signed-in look and Sentry are left
- 02:37: one Safari test part ran out of its 45 minutes on a slow machine, no test failed; re-run, and CI gets ten parts instead of eight
- Third batch built, `wip/fu-A-shopfix2`: backup check with time-outs, footer on the unknown-shop page, smaller photo previews, an alert when the demo sign-in check fails
### Skipped, to be faster
- Second reviews of small fixes after a review; I read those changes myself
- The full local browser run of batches 7 and 8; CI runs it
- The full local gate a second time after the third batch joined the small release; CI ran everything
### Parked (needs you)
- Server work step 8: H-145, Badshah, 10 minutes in Cloudflare. Steps 9 and 10 follow it, by Claude
### Decisions to review
- **Store pictures without the Market tab.** They were taken with the Market switched off, as the follow-up line asked. If the Market is on at launch, they need retaking (one script)
### Questions
- **Old failed jobs on staging (431b):** may Claude clear the 438 old failed jobs that hide new ones in the admin list? It deletes stored job data, so it waits. **Yes** (talha.syed, 31 Dec 11:21)
- **May a third release go live on the same day?** The rule allows a second one. **Yes, for 31 Dec only: a third and a fourth** (talha.syed, 31 Dec 11:21)
- Nothing was built for these; each needs your yes or no (numbers of `followups-launch-sort.md`):
- **Old staff invites (102):** may the app remove the email address of a team invite 30 days after it was accepted, withdrawn or expired? It is built and tested, but its first run on staging removes the old addresses for good, so it is not live. An expired invite also leaves the owner's Staff list then. **Yes** (talha.syed, 31 Dec 11:21)
- 437 (Badshah's yes): white text on red buttons is too faint for the contrast rule. May the red be a little darker? Suggested: yes. **Yes** (talha.syed, 31 Dec 16:00); Badshah's yes still open
- 105: should an owner need a fresh two-step code before letting staff see customers' phone numbers? Suggested: yes. **Yes** (talha.syed, 31 Dec 16:00)
- 489: someone removed from a team can keep a password-only session after a two-step reset. May removed team rows stop counting? Suggested: yes; after lane B's W7, same file. **Yes** (talha.syed, 31 Dec 16:00)
- 467 and 444: admin pages can be opened from any address (staging and production). Limit them to known addresses? Suggested: no, two-step sign-in is on; Cloudflare Access can be added later. **No limit** (talha.syed, 31 Dec 16:00)
- 404: the deploy job can read staging's and production's secrets together. Split them per environment before real customers? Suggested: yes. **Yes** (talha.syed, 31 Dec 16:00)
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
