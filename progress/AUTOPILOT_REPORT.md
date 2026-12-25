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
Run: 2026-12-23 · started 20:53 · ended 08:15 on 24 Dec; started again 08:18 on 24 Dec · ended 14:02 (autopilot off, talha.syed's word); started again 23:28 on 24 Dec (restart timer 03:45)
### Summary

**24/25 Dec, whole run (stopped 08:27, talha.syed's word):** four landings, all on staging and checked. Deploys no longer take staging down for two minutes; a restore fault in the backups was found and fixed. **But no P5-D step was finished:** the next ones wait for H-110, H-116, H-118 and H-119, and the night went to follow-ups. talha.syed changed the way of working for that reason (CLAUDE.md §1 "Production first, less overhead").

**Needs your yes:** the after-launch part of `docs/plans/followups-launch-sort.md` (92 items).

**24/25 Dec, night run:** `fu-A-walfolder` (safer database backups, P5-12 step H) is built and passed its full local run; it lands alone in the early morning because its Deploy restarts staging's Postgres for a few seconds.
**24 Dec, day run:** one landing (admin on/off switches, dates and texts for shops outside the UK); its staging check is with lane B. Two more pieces are built and pushed, not landed: the privacy batch (full local run passed, CI running) and the staging tunnel, first release (P5-12; still needs its security review, the full local run and your tunnel token, H-110). No P5 checklist item was ticked in this run. Everything that landed overnight is on staging, and the pages we checked there work: shop team members can get a lost two-step reset, four people signing in at once no longer hold everyone up, emailed links keep their secret out of the address bar, and CI is faster. The forgotten-password flow is finished and tested, and waits only for your click-tracking check (H-116). One find on staging: Cloudflare adds its own analytics script without asking the visitor, against our Cookie Notice (H-117). Lane B was not stuck on CI: its gate had failed at 20:03 and its watcher was broken until 20:55; since then it landed four items and stopped cleanly.
### Done
- `fu-A-p511low2` (focus, iPhone steps, launch mix), `fu-A-redisqueue` (KI-292) and `fu-A-p512fix2` (backup fixes) landed as one merge (CI 51693103684 green)
- On talha.syed's word (06:19): all open human tasks moved to Badshah; lane B got a work list (it had stopped at 00:21 with nothing to do, and lane A had not raised that)
- Found: every staging deploy makes the site unreachable for about 2 minutes (seen 04:17-04:19; the logs of the two deploys before it show the same slow step). Cause known (KI-292), fix in work (`fu-A-redisqueue`)
- Backup stack (`fu-A-walfolder`, `fu-A-p512low`, `fu-A-p512fix`) landed as one merge (CI 51670945993 green), so staging's database restarts once, not twice
- fu-A-p511low, a busy database now gives "try again in a few seconds" instead of an error, plus six small checks and notes — CI 51647049977 green on `b408483a7`
- fu-A-switches with fu-A-intl: admin on/off switches, stricter push for team accounts, dates and texts for shops outside the UK — CI 51534901778 green on `16a53de5f`
- fu-A-p6low3, small follow-ups: emailed recovery and data links keep their secret out of the address bar, a second link in the same tab works — CI 51481101369 green on `e4cc802e`
- fu-A-signin, four people signing in at one moment no longer hold everyone up for 15 s (a fault on staging since P4-08) — CI 51454689143 green on `277a14db`
- fu-A-mfareset, an admin owner can reset a shop team member's lost two-step — CI 51399721024 green on `549b6b30`
- fu-A-p6low2 and fu-A-cispeed landed together — CI 51373536272 green on `4889c6f7` (faster CI, honest sign-out, two dependency fixes)
- fu-A-p6low, fu-A-p512host, fu-A-rehash landed together — merge on main `61567cbb`, CI 51347081129 green on `b9251d92`
### Parked (needs you)
- fu-A-pwreset, "forgotten password" for shop staff and admins: built, reviewed, gate PASS on `96f02422` (only specs and notes changed since), CI 51484582506 green on `8eeedf30`; not landed. You: H-116, confirm that click tracking is off in Resend and Brevo (with it on, the mail company's link wrapper sees the reset link). Say "H-116 done" and it lands
- Cloudflare's own analytics on staging: H-117, switch it off in the Cloudflare dashboard (5 min). Suggested answer: off, because we have our own analytics that asks first
- One look at Sentry (project mozrewards, staging) for the night's Deploys, up to 51492725428 (about 08:10): NOT VERIFIED by us
### Decisions to review
- Pages now stay up while the job queue restarts: the front server only asks for the database once an app copy has started. Trade-off: if one of the two copies alone loses the queue, about half of the sign-ins fail until it reconnects — undo: revert `f596a6030` (KI-292)
- Staging's queue gets 0.25 of a CPU instead of 0.05, so it loads in seconds (staging total 1.65 of 4 cores) — undo: `infra/compose/staging.yml`
- Three branches go out as one deploy after 07:00 instead of three deploys, because each deploy still interrupts the site — undo: nothing to undo
- Human-task numbers: lane A takes H-140 to H-159, lane B H-160 to H-179 — undo: `progress/PARALLEL.md`, `scripts/lib/parallel.ts`
- Narrower statistics right for the background worker (P5-14): waits for the next landing that restarts the database anyway, instead of going into `fu-A-walfolder` at 04:00 (that branch was already fully green) — undo: nothing to undo (FOLLOWUPS `pg_read_all_stats`)
- The automatic test customer on staging may now only read, never act — instead of recording the risk as accepted — undo: revert `44ece2abd` (DECISIONS 25 Dec)
- CI: WebKit in 8 shards on pushes and one CI run per Renovate rebuild — instead of 6 shards and two runs — undo: revert `70d5dc08` (DECISIONS 23 Dec "CI: WebKit in 8 shards")
### Questions
- Lost phone and backup codes (`docs/plans/fu-A-mfareset.md`): may Support reset a shop owner's two-step, or only the admin owner? Going with: admin owner only
- The same plan: is one approver enough, or a second person or a waiting time? Going with: one approver, no wait (accepted by the security check, with daily caps, an alert to both developers every time, and no way in with the password alone)
- Is ringing the shop back on its application's phone number an acceptable identity check for the client's team? Going with: yes
- Former shop workers can sign in to their own customer account only with their old password; email link and Google are refused. Allow both once they are on no shop team, have no admin role and no two-step left? It loosens a sign-in rule, so going with: no change until you say yes
- Forgotten password, the choices we made (`docs/plans/fu-A-pwreset.md`, DECISIONS 24 Dec): admins can't reset by email, another admin owner sends them the link; the link lasts 30 minutes and works once; a two-step reset is held back for 72 h after a password reset, and the other way round; other owners are told when a link is used, not when it is sent. Going with: these
- What stays possible there: someone who holds a person's mailbox and also fools (or is) an admin owner could take over an account after 72 h. Acceptable? Going with: yes, with alerts to both developers. Keep two admin owners, or nobody can help the only one
- Finished upload records (who asked for an upload and what became of it) are kept for ever and COMPLIANCE names no period (FOLLOWUPS, P2-05): delete them 30 days after they finish? Suggested: yes. Going with: nothing changes until you say so
- Moderation records are deleted 2 years after the **first** decision, even if an appeal came later or is still open: count from the last decision instead, and never during an open appeal? Suggested: yes; nothing is due before late 2028. Going with: nothing changes until you say so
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
