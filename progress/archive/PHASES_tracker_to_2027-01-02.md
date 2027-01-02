# The tracker part of PHASES.md up to 2 Jan 2027, 11:50, word for word

_Replaced by the short step list on talha.syed's word. Look here for the details of finished go-live points and batches._

## Where we are now

**Updated: 2 Jan 2027, 11:45 IST, lane A.** This part is the one place to see what is done, what is in work and who does it. It is updated in the same commit whenever a step starts, is built, goes live or is blocked (CLAUDE.md §1 "PHASES.md is the tracker").

**How to read it:** `[x]` = finished: on main, and checked on staging where it can be seen there. `[ ]` = not finished, with its state in bold: **built** (finished and tested on a branch, not live yet) · **in work** · **waits for …** · **open** (nobody has started). **A** = talha.syed's Claude, **B** = Badshah and Badshah's Claude.

**Newest (1 Jan):** the server session on staging is finished: its only way in is the Cloudflare Tunnel, no port is open, no data was lost. **In short:** P0 to P5-C, PD, DR and DI are finished. Go-live: **6 of 8 points done** (1 to 6). The restore test (H-143) passed on 29 Dec; point 5 is done since 1 Jan. **Production is up since 1 Jan, 12:08, behind the maintenance page** (point 7, in work): next its worker, its backups, then the last steps.

### Go-live, the 8 points
Details: [`docs/plans/go-live.md`](plans/go-live.md) list 1; steps of points 5 and 7: [`production-first-deploy.md`](plans/production-first-deploy.md).

- [x] **1 · Forgotten password for shop teams and admins** · on staging since 28 Dec, tried for real by Badshah 29 Dec
- [x] **2 · Server work built and green** (`wip/P5-12`, `wip/P5-12-r2`) · A
- [x] **3 · The fixes a user would meet, as one release** · B, on staging since 28 Dec
- [x] **4 · Full walk on staging on real phones** (H-142) · Badshah, 29 Dec; its one fault, no visible sign-out in the portals, is fixed: on staging 30 Dec (`981ab715`); the signed-in menus are seen at the next walk
  - [x] Customer part (Android; no iPhone tested)
  - [x] Admin: the System page
  - [x] Shop staff (29 Dec)
  - [x] Shop owner (29 Dec)
  - [x] The rest of admin (29 Dec)
- [x] **5 · Server session on staging** · A · done 1 Jan; the old certificate and its alert go once no release that used port 443 is left to roll back to
  - [x] Fresh backup and the "before" count (29 Dec)
  - [x] Server scripts updated, `harden.sh` (29 Dec)
  - [x] New backups switched on (29 Dec)
  - [x] Restore test, H-143 · all three pass on staging's real backups (Badshah, 29 Dec); the fix to our test tool is on main (30 Dec, sign-out release)
  - [x] Release 1: staging gets its Tunnel · on staging and checked, 30 Dec
  - [x] Staging's address moved to the Tunnel, firewall closed · Badshah and B, 31 Dec (H-145)
  - [x] Release 2: port 443 gone · on staging and checked, 1 Jan (`0fe0c59a0`)
  - [x] "After" count compared with "before" · nothing lower in any table, same photos, 1 Jan
- [x] **6 · Production storage, Sentry key, Google sign-in** · 30 Dec; the keys are proven by the first production deploy (point 7)
  - [x] Storage and keys set (H-141) · Badshah, 28 Dec
  - [x] Google sign-in published (H-28b) · Badshah, 28 Dec
  - [x] Our settings for them on main · B, with the sign-out release, 30 Dec (`705e2e37`)
- [ ] **7 · Production up** · A, with Badshah · next
  - [x] Plan, security-checked (29 Dec)
  - [x] The list of people who may use it, H-144 · set in GitHub (Badshah, 29 Dec)
  - [x] First deploy, behind the maintenance page · up since 1 Jan, 12:08; website, staging and data unaffected
  - [x] Production's background worker runs (mails, alerts, clean-up) · since 1 Jan, 18:48 (`v0.1.2`)
  - [x] A deploy that notices a worker that doesn't stay up · on staging, on the server and, since 1 Jan 22:58, on production (`v0.1.3`)
  - [x] Backups on · 1 Jan, 18:56: first dump and base backup uploaded, the server's own test restore passed
  - [x] Two restores on a laptop · Badshah, H-147, both passed 1 Jan
  - [x] One email through each provider · sent 1 Jan, 22:36; both, and the test alert, arrived in both inboxes (Badshah, 2 Jan)
  - [x] Rollback proof and one test alert · 1 Jan, 23:20: back to the older version and forward again, both healthy; the alert fired and a real backup cleared it (its mail is part of Badshah's look in the inboxes)
  - [x] One more release with the page still closed: tonight's fixes, the newer Node.js, lane B's security fix · `v0.1.4`, live since 2 Jan, 11:37, checked
  - [ ] Page open to the list; Google sign-in, an upload, a notification on a phone · **in work** since 2 Jan, 11:42 (talha.syed's yes): the opening is in its tests, its security check passed; then the checks on a phone (Badshah)
  - [ ] Emergency admin, uptime monitors
- [ ] **8 · Production closed to strangers** · A
  - [x] The lock built, reviewed and on main, off on staging (29 Dec)
  - [ ] Proven on production · with point 7

### In work now, and next in the bucket

**Lane A · talha.syed's Claude**
- [x] Countries, release 1 (IC-1 to IC-3) · live on staging and checked, 29 Dec
- [x] Rating flow, the shop hears first (W8) · live on staging, 29 Dec; one signed-in try is part of the walk (point 4)
- [x] Countries, release 2 (IC-4, IC-5, IC-7) · live on staging 31 Dec (`b5045dc40`), public pages, data counts and logs checked; what is left stands under "IC" below
- [x] Follow-ups from the top of the list (W6), second batch, 11 lines with the sign-in ones · on staging 31 Dec (`2e38c7c93`), public pages checked
- [x] Follow-ups from the top of the list (W6), third batch, 5 lines · on staging 31 Dec, with the second
- [x] Old staff invites lose their email address after 30 days (102) · on staging 31 Dec (`4e7f6112d`); none was old enough yet, so the first run changes nothing
- [x] Follow-ups from the top of the list (W6), fourth batch, accessibility, 7 of 9 items · on staging 31 Dec (`86603c3c8`), public pages checked
- [x] Follow-ups from the top of the list (W6), fifth batch, wallet, game, photos, updates, 8 of 10 items (64a and 250 stay on the list) · on staging 31 Dec (`86603c3c8`), public pages checked
- [x] Follow-ups from the top of the list (W6), sixth batch, admin screens, 6 items (307 needs a database change, 431b was H-146, done 31 Dec, 374 stays on the list) · on staging 31 Dec (`86603c3c8`), public pages checked
- [x] Follow-ups from the top of the list (W6), seventh batch, database and header safety, 5 of 8 items (the others need a database change and stay on the list) · on staging 31 Dec (`4e7f6112d`), public pages checked
- [x] Follow-ups from the top of the list (W6), eighth batch, security and privacy, 2 of 5 items, one needed only a test (two need a database change and stay on the list) · on staging 31 Dec (`4e7f6112d`), public pages checked
- [ ] Follow-ups from the top of the list (W6), ninth batch, Android app, 3 items · code on main 31 Dec (`4e7f6112d`); **waits for** the app to be built and signed with them
- [x] Follow-ups from the top of the list (W6), tenth batch, 11 things a shop, customer or admin can notice · on staging 1 Jan (`c5e5bccd7`), public pages checked
- [x] Follow-ups from the top of the list (W6), eleventh batch, 6 items (105, 437, 485, 64a, 250, and a deploy that refuses a wrongly pasted value) · on staging 1 Jan (`e18589b1a`), public pages checked
- [x] Follow-ups from the top of the list (W6), twelfth batch, 10 small things (old invites lose the email address, backups, an early tap on Request points, tests) · on staging 1 Jan (`e18589b1a`), public pages checked
- [x] Follow-ups from the top of the list (W6), thirteenth batch, safer deploys and rollbacks, security headers on script files · on staging 1 Jan (`e18589b1a`), public pages checked
- [ ] Staging's old certificate retired (last part of the server work) · code on staging 1 Jan (`e18589b1a`); **open**: deleting the old files and keys
- [x] A deploy fails when the background worker doesn't stay up · on staging since 1 Jan, 21:30, on production since 22:58
- [x] Follow-ups (W6), fourteenth batch, 20 items in one release: the Mailjet sender, plan prices and renewals that can't be saved twice or from an old page, invites, consents, three database checks · on staging 2 Jan, 02:05 (`8102c2618`), public pages checked
- [x] Staging's and production's secrets kept apart (404, H-149) · both deploy with their own secrets only since 2 Jan, 11:37; the unused old copies go after your answer to question 21
- [x] Follow-ups (W6), fifteenth batch, about 25 items in one release: a cut-off Approve button and four more screen faults, password mails that wait out an outage, reports and erasures, one passkey per account, a newer Node.js on the server · on staging 2 Jan, 05:01 (`141348314`), public pages checked
- [ ] Follow-ups (W6), sixteenth batch, the last "before launch" lines, every shop page under its size limit, Safari's missed update message · **built** 2 Jan, reviewed; goes live inside lane B's release, about 13:00
- [ ] Ready for the final gate: customer pages under their size limits, the start page's large text after 1.7 s instead of 3.3, the gate's own pictures, time limits and money tests, premium-rate phone numbers refused · **in work** (A) since 2 Jan, 09:15 (`wip/fu-A-gaterelease`), last parts and review
- [ ] Release paper, client's acceptance script, launch list (`progress/RELEASE_CANDIDATE.md`, `UAT.md`, `LAUNCH.md`) · drafts on main 1 Jan; the script was walked step by step on a local build 2 Jan and corrected (left: the home-screen step on a real phone, one walk on staging)
- [x] Follow-ups from the top of the list (W6), first batch · all on staging 2 Jan, 02:05 (`8102c2618`)
  - [x] Alert when a wrong setting refuses every sign-in (422)
  - [x] Re-sending an owner invite asks for a fresh code (106) · on staging 31 Dec
  - [x] Owners are told when an owner is added, demoted or removed (182) · on staging 31 Dec
  - [x] Demo sign-in check covers every team account (109) · on staging 31 Dec
  - [x] Signing in with a code while an old session lingers (395) · it already worked, a test now proves it; on staging 2 Jan
  - [x] A Market area abroad that looks like a UK postcode is no longer placed in the UK (507) · on staging 2 Jan
  - [x] Closed staff invites lose the email address after 30 days (104) · on staging 1 Jan (`e18589b1a`), public pages checked

**Lane B · Badshah and Claude** (checked against git on 30 Dec, 11:10)
- [x] Sign out in the shop and admin menus, with production's settings (B1) · on staging 30 Dec (`981ab715`), public pages checked; the signed-in menus are seen at the next walk
- [ ] Faults found in the staging walk (B2) · one so far, the missing sign-out (fixed in B1); more may come with the open parts of point 4
- [x] 1 Jan · One locked test account for Google's reviewers (W7) · B · on staging since 22:16, checked; switched off, and it stays off until the Play submission; its code is made with Badshah then (RUNBOOK §66)
- [x] 1 Jan · Six follow-ups · B · on staging since 23:37, checked: tighter database rights, a used invite link really closes, a second lock on the emergency admin, push only to a confirmed sign-in, a message to a shop that never arrived shows as failed
  - [x] Part 1: the fixed account, shop and listings, and the seal on them · on staging 1 Jan
  - [x] Part 2: the sign-in and its session limits · on staging 1 Jan
  - [x] Part 3: the switch on the admin's Content page, limits, alerts, clean-up · on staging 1 Jan
  - [x] Part 4: what the account may do, and the test shop hidden from everyone else · on staging 1 Jan
  - [x] Part 5: the sign-in page, with its browser test · on staging 1 Jan
  - [x] Full checks, last security review, release · 1 Jan, 22:16
- [ ] Human tasks: H-143, H-144, H-142 and the Sentry look are done (29 Dec); H-116 done 30 Dec (Brevo can't switch tracking off; the backup provider for link mail is to be replaced before launch, C-326: **Mailjet**, talha.syed's yes 1 Jan; Badshah makes the account; the sender is **built** (A, 1 Jan), not live; then one test mail, then the switch)
- [ ] Human tasks that can be done now, at any time · Badshah, 2 left, about 55 min in all: H-150 and the first part of H-153 (done 2 Jan: H-149, T-3, the first part of H-118; done 1 Jan: H-154 up to its last step, H-147, H-148, H-151, H-152, the first parts of H-105, H-108 and H-104): the "Do now" table at the top of `progress/HUMAN_TASKS.md` (H-150, H-153 part 1)

**Free, nobody has started**
- [ ] Follow-ups from the bottom of the list (W6) · B, after the above
- [x] "After launch" follow-ups (W9) · B · all four groups on staging 2 Jan (`3ae666c6` 04:28, `0045e002` 06:39), public pages checked; a few lines left open with a reason
- [ ] Every line still open in the follow-up list (218) checked in the code · B · checked 2 Jan, 89 left with a reason; the faults found are **built** or in work (a shop's own cover photo didn't fill its card, an emailed link with "Skip to content", invites with a fresh code) and go to staging in two steps, this morning and about noon: the last app changes before the final run

### Before real customers and shops
- [ ] The client's answers (H-12, H-59, H-77, H-99, H-101, H-126) · to do, talha.syed gets it done; holds nothing up (asked 25 Dec)
- [ ] The solicitor's approval of the legal pages (H-15, H-23, H-74, H-75) · to do, talha.syed gets it done; holds nothing up
- [x] Countries, release 2, is live · 31 Dec
- [ ] The client confirms the prices in SAR, INR and PKR and the privacy contact (T-29) · our own provisional ones until then
- [ ] Phone checks (P5-11; its load test is skipped, talha.syed 30 Dec), final full test run (P5-14), fresh demo shops (P6-01), repo private (P5-13)

### Went live on staging since 23 Dec
- [x] 29 Dec · Countries, release 1 (a switch per country, own shops and offers, happy hours on the shop's clock) and the rating flow · A
- [x] 1 Jan · Eleven things a shop, customer or admin can notice (tenth batch) · A
- [x] 1 Jan · Server closed: the Cloudflare Tunnel is the only way in, no open port · A
- [x] 31 Dec · Countries, release 2: billing and rules for Saudi Arabia, India and Pakistan · A
- [x] 31 Dec · Follow-ups, batches two to eight (sign-in, accessibility, wallet, game, admin screens, privacy) · A
- [x] 30 Dec · Staging gets its Tunnel · A
- [x] 30 Dec · Sign out in the shop and admin menus, settings for production · B
- [x] 29 Dec · Email limits, browser error reports, the lock for production · A
- [x] 28 Dec · Forgotten password for shop teams and admins · A
- [x] 28 Dec · The user-facing fixes of point 3 · B
- [x] 27 Dec · The leaner process (tests and CI) · A
- [x] 25 Dec · Restore asks for the passphrase properly, flaky tests, Android build tools locked · B
- [x] 25 Dec · A release no longer restarts the front server · A
- [x] 25 Dec · Backup fixes, clear answers when the database is busy, second batch of server follow-ups · A
- [x] 24 Dec · Admin switches, times and dates for shops outside the UK, upload and privacy fixes, sign-in refusal alert · A
- [x] 24 Dec · Three rounds of flaky test fixes · B

