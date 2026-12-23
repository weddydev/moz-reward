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
Run: 2026-12-23 night · started 00:25 IST · soft stop 09:30 lifted by talha.syed at ~06:40 (this session runs until told to stop) · ended 19:36 · restart timers 05:16 and 10:21 (human: reset 05:11) · parallel mode, plan `docs/plans/p6-parallel.md`
### Summary
Stopped 19:36 on talha.syed's word after the demo fixes went live. Everything below marked done is on staging and checked signed out; try the demo fixes on a phone (H-115). One batch is built and pushed, not landed: `wip/fu-A-p6low`.
### Done
- Parallel mode on (`45db05d8`): queues, lane blocks, the "Claudes answer each other directly" rule in CLAUDE.md.
- **C-313** on main (`1a796c76`) and on staging, checked 05:53: the database refuses a `/join` application without a known Shop Terms version (migration 0147).
- **C-231** parts 4.1, 10.8, 14.1 on main (`b0be637b`) and on staging, checked 06:44: every action and route input is strict and bounded, library options are listed and guarded, sign-in routes cap request size. Only 13.8 (launch statement, H-24) is left.
- **P5-12 step K preparation** on main: the rebuild-and-restore rehearsal tool, a corrected runbook, a longer wait for a new host's first sign-in, and deploy connection retries.
- **P5-11 preparation** on main: load-test profiles, a restart test and a lost-or-doubled-job check, tried on a laptop only. On staging, checked 08:06.
- **Follow-up batch 1** (`fu-A-p514low`) on main: eight small security and robustness fixes from earlier reviews, and test runs in two folders no longer disturb each other.
- **Follow-up batch 2** (`fu-A-p514low2`) on main: eight older review fixes, and Edit profile no longer loses a name or phone number typed before the page is ready. Batch 1 is on staging, checked 08:41.
- **Database batch** (`fu-A-p514db`) on main: passkeys, account deletion, device signals and the sign-in role's rights are stricter in the database itself (migrations 0148–0151). Batch 2 is on staging.
- **Batch 4** (`fu-A-p514ui`) on main: a listing's photos and seller link make sense to screen readers, the company number label fits on small phones, a passkey error no longer blames the user when the connection drops, and the sitemap spares the database when the cache is down. The database batch is on staging, checked 11:03.
- **Batches 5 and 6** (`fu-A-p514tools`, `fu-A-p514visual`) on main: load-test clean-up and the erasure safety net are sturdier; the letter "g" is no longer clipped in the gold moment, `/join`'s phone picture matches the app, the sign-in button fits at 200% text, and push notifications have a proper badge.
- **Camera fix** (`fu-A-camera`), from your report at ~14:06: tapping Scan now brings up the browser's own Allow pop-up at once, from any page, for customers and shop staff. The app itself had been refusing the camera.
- fu-A-demofix: the demo issues with AI help, Google, slow reviews, offer notifications and gold requests, on staging, checked 19:36.
### Parked (needs you)
- **P5-12 step K, the real run** (~10 min of your attention): the rebuild-and-restore rehearsal passed on generated data (7 min 46 s, 23 s of data lost; targets 2 h and 5 min). Criterion 1 needs one run with staging's real backup and its key: `docs/plans/p5-12.md` "The real run".
- **One Google sign-in on staging** once `fu-A-p514db` is live (~1 min): sign in with a Google account you've used there before. The sign-in role's rights got narrower, and only a real sign-in proves that path. Sentry was clean at 10:04 (Badshah looked).
- **P5-12 F–L** (production): needs H-110 (you), H-104 and H-105 (Badshah). Suggested: H-110 with Claude on 23 Dec in the day; don't add the staging hostname before the cut-over.
### Decisions to review
- The landing check (`pnpm parallel status --land`) now compares code instead of counting merge commits (DECISIONS 23 Dec); it had blocked C-313 although the code was the same.
- The staging deploy now tries its SSH connection six times (KI-252), but step K's deploy showed it doesn't help: about one GitHub machine in four can't reach the server at all, and a re-run on another machine is what works. **H-110 (Tunnel) is the real fix and the most useful thing to do today.**
- Lane A queued an extra item, `fu-A-p514low`: eight small fixes from earlier security reviews.
- `/join` now says "Company number" for every country (the longer label was cut off on small phones); the hint under it names each country's own number.
- **Badshah's answers that also bind you:** H-138 "all default" (how the demo shops move to production; DECISIONS 23 Dec) and the support model (business hours, no 24/7 rota; RUNBOOK §57, ADMIN_GUIDE §8). Object any time before the real move.
### Questions
- **P5-11 load test on production:** a full run leaves about 50,000 points entries and 10,000 consent records that can't be deleted, by design. Suggested: run it on the empty production database, then re-create that database. Not needed before P5-12 F–L.
- **A shop owner or team member who loses both their phone and their backup codes** can't get back in: nothing resets their two-step sign-in. It changes a security control, so nothing was built. Suggested: the same rule as customer account recovery (one admin opens it after an identity check, a different admin approves it, a wait with a cancel link to the owner's email, then they set up two-step again).
- **Should the admin portal only open from listed internet addresses?** The setting exists but reaches neither staging nor production. Suggested: leave it off for launch (two-step already protects admins, and home addresses change), and say so in SECURITY.md.
### Awaiting sign-off
- none

## Lane B · Badshah
Run: 2026-12-23 night · started 00:00 IST · ended 08:53 IST (soft stop 09:00) · parallel mode from 00:26, phase P6 (P5-D)
### Summary
Two items landed and checked on staging (P5-13 steps A + B, the `domutils` security fix). The shop-move tool is built, reviewed and green on CI; it needs one more rebase, a full gate run and its landing. The scanner camera test that was switched off on Safari's engine works again and waits for its CI run. (The 21–22 Dec run's section is in git history; its open question is carried below.)
### Done
- P5-13 steps A + B (runbook, admin guide, shop guide): main `667c2548`, CI 51157783026, reviewed; the task stays open for its production steps
- New high-severity advisory (`domutils`) fixed for both lanes: main `ddbcf72a`, CI 51154243978; all 24 emails unchanged
- Shop-move tool: finished on its branch (`a00a6d86`, CI 51232034186 green), security review and re-reviews passed, rehearsed end to end on generated data. **Not landed**: rebase, `gate:task` in one run and the production build are still open
- C-114, the scanner camera test: solved (`e77d84bf`), 40/40 on both WebKit projects; not landed
- Lint's memory cap on CI raised from 4 to 6 GB (KI-386), on the shop-move branch
- Staging checked after both Deploys (51167274952, 51183912655): 13 pages 200, no error pages
### Parked (needs you)
- Sentry glance for tonight's Deploys: **done, clean** (Badshah's screenshot, 23 Dec ~10:04 IST: project mozrewards, all environments, last 24 h, 0 unresolved issues)
- H-138: **answered 23 Dec, "all default"** (DECISIONS 23 Dec; new work C-323, C-324 for P6-01)
- H-24 item 4: **confirmed 23 Dec** (DECISIONS 23 Dec)
- H-137 (2): **done 23 Dec**, the key is loaded and the server accepts it (again after a restart)
### Decisions to review
- domutils is pinned one major version above what its parent asks for, because no parent release uses the fixed version — undo: remove the override once `html-to-text` moves (DECISIONS 23 Dec)
- Shop-move tool: opt-outs move, opt-ins and birthdays don't; private offers stay behind; staff arrive inactive (DECISIONS 23 Dec, H-138)
### Questions
- Carried from 22 Dec: announcement pushes keep UK quiet hours, so a morning push waits until 11:00 in Riyadh, 13:00 in Karachi, 13:30 in India. Change it? — went with: leave it, as the DI plan says
### Awaiting sign-off
- none
