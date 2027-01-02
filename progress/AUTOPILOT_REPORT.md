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
Run: 2027-01-01 · started 22:55 · ended 2 Jan 14:20 (talha.syed: finish the current step, then stop)

**Newest run: 2027-01-02, 18:46 to 21:34, ended by talha.syed.** Summary: the gate failed in one step (the Mac slept), so no release; 20-odd helpers built and checked what the launch still needs (SESSION_LOG, PROGRESS lane A). Questions open for talha.syed: 6 (`docs/plans/p5-close.md` §5, Bot Fight Mode); a yes before `demo:rekey` runs on staging; the second production deploy in the key changeover. Skipped: the two throwaway mail keys; rare LOW findings (FOLLOWUPS).

_The run before:_
### Summary
- **Go-live: 6 of 8 points, and point 7 is nearly through.** Production runs `v0.1.3` behind the closed page; alert, backups and rollback are proven there
- **Production runs `v0.1.4` since 11:37** (your click), page still closed; next it can open to the private list, on your yes (`docs/plans/production-open.md`)
- **Live on staging since last night: six releases, three of each lane**; the "before launch" list is down to your decisions, Badshah's tasks and lane B's last sweep
- **The full browser test run has no real failure** (about 4,100 tests, five browsers). **But a rehearsal of the final gate this morning showed that it would still fail:** customer pages have grown over their size limits and the start page's large text comes late (3.3 s, limit 2.5). Nothing is broken; both are being fixed, then comes the gate (5 to 7 hours), so this evening or tomorrow
- Our next release goes live inside lane B's (it holds ours unchanged); nothing else of ours is in work
### Done
- Before the run, same evening: the server's deploy and backup scripts updated and checked; two test mails sent from production, one per provider, both accepted
- **Production runs `v0.1.3` since 22:58**, still behind the maintenance page: backups now raise alerts, and a deploy notices a worker that doesn't stay up. Every check passed, staging untouched
- Audit of everything that still keeps P5 open (`docs/plans/p5-close.md`, comes with `wip/fu-A-closing`)
- **Production's last tests behind the closed page passed (step 7.6):** the test alert fired and was cleared by a real backup; rolled back to the older version and forward again, both healthy
- The twice-weekly full test run was cut off by its time limit again and again; its parts are now evenly split (`wip/fu-A-nightly`, goes out with a release). Seen on GitHub at its next run
- Drafts on main: the release paper, the client's acceptance script (41 steps), the launch-day list, a new README, and what each launch step must survive
- The server's security settings read and logged as evidence: as promised, three small differences noted
- Staging's and production's secrets kept apart: built and security-checked, lands tonight; then Badshah has 10 minutes (H-149)
- **The client's acceptance script was walked on a local copy of the app, all four roles: everything works.** Five small faults on the screens were found and are being fixed, the worst a cut-off Approve button
- **Live on staging since about 02:00: the first half of the secrets split and a release with about 20 fixes** (old plan prices can't be saved, a renewal isn't recorded twice, a re-sent invite keeps its password, no account numbers in the shop's browser, database checks on credit notes and opening balances, the Mailjet sender)
- Found on the way: the server image used a Node.js version two security releases old; fixed, comes with the next release
- **Opening production to the private list is prepared:** the order for the morning, checks, a proof of the lock and a way back that takes seconds (`docs/plans/production-open.md`)
- A third release with about 25 more fixes is in its tests, and the "before launch" list is nearly empty
- **Third release of the night live on staging at 05:01:** about 35 fixes, among them the cut-off Approve button, the blank map in Settings, password mails that survive an outage, one passkey per account, the newer Node.js
- **The full browser test run passed in substance: about 4,100 tests in five browsers, no real failure**, three passed only on the second try; they are being made reliable, because the final gate allows no second try
- **The start page shows its large text after 1.7 seconds instead of 3.3, a shop's page after 2.0** (measured 2 Jan, 09:45, goes out with the next release)
### Skipped, to be faster
- A signed-in look at staging: Claude may not sign in there (rule of 17 Dec), so Badshah's H-150 covers it. Everything was walked signed in on a local copy instead
### Parked (needs you)
- For your information: a helper tried once to load `.env.local` for a test list; the protection refused it, nothing was read, and it went on without the file
### Decisions to review
- An admin needs a fresh security code to re-send a shop owner's invite (lane B builds it, noon release): only stricter, so not asked first. Undo: take the check out
- Several helpers build at the same time, each in its own folder, one heavy job at a time on the Mac (talha.syed's word tonight; the usual rule is one)
### Questions
- Answered 2 Jan, 11:41: launch list yes, staging stays as it is, UK midnight abroad accepted, production may open today
- **The smoothness check of animations is red on GitHub's faster machines, because our artificial slow-down is too hard there (56 of 65 runs; on the slower machines 24 of 327). May we set the slow-down so that both kinds measure the same?** The 58 frames per second stay the limit. Suggested: yes. Until then such a run is started once more
- **Private repository on GitHub's free plan: its protected secret areas stop working there, so every deploy would stop.** GitHub Pro (about 4 dollars a month) just before the repository goes private? Suggested: yes (question 21 in HUMAN_TASKS once the branch lands)
- **Three small yes-or-no questions** (details and how they'd be built: `docs/plans/last-design-lines.md`): (1) delete finished upload records after 30 days, except those still in use, yes; (2) let the owner of a closed shop delete their own account once the shop is archived, yes; (3) take one unneeded database right away from the background worker, at a moment when the database restarts anyway, yes. Two more are settled: 147 is dropped, 117 was solved by lane B
### Awaiting sign-off
- none

## Lane B · Badshah
Run: 2027-01-01 · started 11:48 · no soft stop (Badshah, 23:22: until they say stop)
### Summary
- **2 Jan, 14:20: the last code release of both lanes is live on staging; nobody changes app code any more.** Production is open to the private list since 12:31, strangers are refused
- **Waiting for Badshah:** first sign-in of the emergency admin and two invites, the monitors, the phone checks, both keys (H-104), then H-150, H-155, H-157, H-153
- In work: the trial of the server rebuild from a backup (H-156)
- **Google's reviewers' account (W7) is live on staging since 22:16**, switched off. In work: six follow-ups, their last review notes are being fixed
### Done
- Before the run: the reviewers' sign-in page built; H-148 and H-147 part 1 done with Badshah
- H-147 part 2 done with Badshah (the statistics page's password)
- W7 part 5's browser test: the reviewer's whole path in a real phone-size browser, passed; no fault found in the app (`26e9f0cb`, not live)
- W7: the reviewer can reveal a made-up phone number on the sample listings (`6f6172f2`, not live)
- W7: security review passed, nothing serious; three small notes to fix
- W7: those notes are built; a gap found on the way is closed (a photo added to a later listing never reached a moderator) (`26d9e5a1`, its own review passed; one medium point to fix: kept pictures stop being public at once)
- Four of the seven agreed follow-ups built: tighter database rights, a used invite link really closes, a second lock on the emergency admin (`49df7517`, not live, in review)
- **W7 is live on staging and checked signed out** (22:16); signed-in pages and Sentry are not checked. All six agreed follow-ups are built
- **The six follow-ups are live on staging since 23:37**, checked signed out
- H-154 done with Badshah up to its last step: production has a new Google secret
- All four groups of "after launch" follow-ups built (about 85 lines fixed or closed); the first two are live on staging
- That release also holds security fixes: the review found one serious point and four small ones, all fixed and looked at again
- P5-13: everything provable now is proven, incl. that production refuses a version without green CI. Left: the repo private, at the launch, only with GitHub Pro
- Five unreliable iPhone/Safari tests fixed, green at GitHub
- The Market on staging looked at, signed out: fine, photos carry no location data
- **That release is live on staging since 04:28**, checked signed out (signed-in pages and Sentry not checked)
- Going back to the older version was practised on staging, there and back, both fine
- All "after launch" follow-ups are finished and on staging (06:39). Now every line still open in the follow-up list is checked in the code, so that the list shows only what is really left
- The shaky design-comparison test: cause found and fixed (the test, not the app)
- All 218 open follow-ups checked: 89 left, each with a reason. Found on the way: a shop's own cover photo didn't fill its card in the Wallet and on the shop page; fixed, goes live about noon
- **Our last code release is live on staging since 13:25** (`29cae93b5`): emailed links, welcome coin, Wallet, uploaded and broken photos, a code for re-sending an owner's invite; 26 public pages and the servers checked. CI stopped two faults before it: the background worker would not have started on its own, and a test that depended on Safari's memory
- Production's emergency admin made (12:35); H-149, H-118 part 1 and T-3 closed with Badshah; the key change and the signed-in scan on staging prepared (H-104, H-78)

### Skipped, to be faster
- nothing yet
### Parked (needs you)
- **P6-01, fresh demo shops on production:** steps are written (RUNBOOK §68, with the next release). Waits for the client's yes (H-99), invoice details (H-59), production open to the private list, and your plan, dates and amount per shop
- **Staging's Market shows a "Disposable vape bundle"**, which our rules forbid: please remove it as admin (H-150)
### Decisions to review
- **Re-sending a shop owner's invite asks the admin for a fresh code** (only stricter; was on lane A's list of questions)
- **Please look through the follow-ups marked "after launch"** in `progress/FOLLOWUPS.md` (about 30, "Checked 2 Jan: still open, after launch") before the launch: say if one should come first
- All three sample listings show the same made-up number, 07700 900123
- Each Google review that lists something with a photo leaves one item for a moderator to decide, and the decided list shows it
- "Market near me" stays a little slower with the reviewers' wall (about a tenth; it was already over its guide value before): the faster way was a second, weaker rule
- From the run of 31 Dec, not answered yet: the reviewer may play the game without a reward; switching off deletes what a reviewer left, except what a moderator still decides on; the sign-in stays open 14 days from the last switch-on; the test shop is left out of the admin shop list
### Questions
- **Sign out with something unsent on the phone** (a request for gold, a half-written review): today it is deleted without a word. Warn first, with "Sign out anyway"? My suggestion: yes
- **Old upload records** (ids only, the files are long gone) stay for ever: delete them after 30 days? With talha.syed's question on the same subject (`docs/plans/last-design-lines.md`)
- **Line 489, needs a yes:** someone taken off every shop or admin team before setting up two-step again can sign in only with their old team password, also to their own customer account. Suggested: let them in by email link or Google once they hold no active team role. Went with: not built until you answer
### Awaiting sign-off
- none
