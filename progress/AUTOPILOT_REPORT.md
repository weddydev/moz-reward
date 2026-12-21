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
Run: 2026-12-21 night · started 00:16 IST · soft stop 12:00 (this run only, human 00:20; normally 09:30) · ended 11:42 (soft stop: nothing else could reach a clean point by 12:00) · restart timer 21 Dec 02:55 IST (usage reset 02:50, human)
### Summary
DR closed on your word; rule "Staging stays unbroken" added. **P5-10 landed** (visual baselines for the 20 key screens, CI checks them on every push) and **P5-C closed** (2 MEDIUM fixes incl. a safer sign-out, a flake fixed, QA clean); staging checked after both Deploys, all 200. P5-13 step A is on `wip/P5-13` (`015e4712`, CI 50740435653 running). Stopped at the 12:00 soft stop. P6-01 and P5-12's host steps need you (Parked). An internet drop at ~11:10 cut one step; its commit was checked and pushed.
### Done
- DR closed (human's word, 21 Dec 00:16); CLAUDE.md "Staging stays unbroken" (backup `docs/backup/CLAUDE.md.2026-12-21.bak`)
- P5-10 steps A–C on `wip/P5-10` (not landed): harness + 20 key screens × 3 projects, darwin + linux baselines; spec-repeat ×5 green (50671271336/50671274012/50671276490, 100/100 each); design-reviewer: 1 HIGH + 4 MEDIUM fixed, LOWs to FOLLOWUPS; C-226 `e2e:visual` 73/73 darwin + linux. CI A 50665399830 green, B 50671260335 green.
- Usage limit hit ~02:2x; restarted 02:55 by timer, step C resumed; 08:02 timer fired with the run still going; next timer 13:07.
- **P5-10 landed** `7db9c7c7` (CI visual job on every push; two green runs; spec-repeat ×5 green; Deploy 50708963754, staging checked).
- P5-13 step A on `wip/P5-13` `015e4712` (RUNBOOK Alert/Owner lines + heading test, time-boxed `ci:usage`), CI 50740435653 queued at the stop.
- **P5-C closed**: 2 MEDIUM fixed `a30f8cb4` (sign-out survives deploy skew and never pretends to sign out; after-hydration chunk retried + reported), flake fixed `14f4e787`, security PASS ×2, QA 0 majors; Deploy 50724498055, staging 200s.
### Parked (needs you)
- **P6-01** (demo shops' data at launch) — the client must choose: move staging data to production or start fresh — ask them (H-134) — suggested: fresh.
- **P5-12 steps F–L** (Tunnel, production up, backups on, edge/email/alerts, staging carries, rehearsal) — need you (H-110 Cloudflare Zero Trust + tunnels, H-105, H-102, H-104) and host steps on the VPS that also runs the live staging — pick a quiet-hour window; Claude then runs them inside a staging freeze with the undo written first.
### Decisions to review
- Sign-out that fails now stays on the page with a message (before: went to the home page still signed in). Undo: revert `a30f8cb4`'s SignOutButton part.
- P5-13 started before P5-11 (its dependency), code/doc parts only, since P5-12/P5-11 wait on you.
- P5-10: text the server renders from its own clock (open/closed, today's hours row) is masked in screenshots, instead of a test-only server clock in the app (DECISIONS 21 Dec, on the branch).
- P5-10 design fixes change what shop owners see on staging once landed: desktop sign-in gets an ivory panel with the static ingot (≥ 768 px), `/join` gets a static phone mock under the benefits (≥ 1024 px); phones unchanged (DESIGN §15).
### Questions
### Awaiting sign-off
- none

## Lane B · Badshah
Run: 2026-12-15 night · started 22:18 IST · ended 09:08 (soft stop 09:00) · restart timers 02:29 (fired, the run was still going) and 07:36 (replaced: the limit hit ~06:25, reset 07:20); none pending
Run: 2026-12-16 day · started 09:14 IST · ended 17 Dec 17:20 (past the soft stop on Badshah's word) (soft stop 17 Dec 09:00) · restart timers 12:37 (fired, the run was still going), 17:42 IST (estimated reset 17:37)
### Summary
P5-02 and P5-03 closed, P5-04 (Android app) landed without a tick, six WebKit shards on CI, four test fixes (KI-369, KI-49, KI-373, KI-374). P5-A reviews done (code, security, design): 10 MEDIUM fixed on `wip/P5-A-close` `1d9de2c4`, not landed: CI 49711532489 pending; the local `gate:task` failed at E2E on two pixel7 timeouts and was not re-run. In the morning with Badshah: H-121, H-122 and H-123 done; the first Android app is built and signed. Next: land the batch, then the phone test (H-124).
### Done
- Before autopilot (manual): P5-02's red WebKit test root-caused (menu prefetches meet the network cut, KI-129) and fixed, `4b014235`; CI 49591397282 running.
- 23:39: P5-02 CI 49591397282 cut at 45 min + one flake: root-caused to the test (KI-370), fixed, rebased `4b98c9a8`, CI 49611106697 running.
- 00:20: **P5-02 landed** — merge `08696086`, CI 49611106697 green on `4b98c9a8`; staging install check next.
- 01:08: KI-369 flake root-caused (the spec cut the network before the offline warm-up had its code; test fix `9e2cda38`, 160/160 local). Main CI for the P5-02 merge cut at 45 min in one shard → re-run; Deploy waits for it.
- 01:55: main CI re-run green, P5-02 deployed to staging (Deploy 49638078522). `wip/ci-webkit-6` landed as `71991178` (6 WebKit shards, KI-369 test fix; CI 49631961597, 26 min instead of 45).
- **P5-02 closed** 01:57 — merge `08696086`, Deploy 49638078522, installed on staging.
- 04:13: **P5-03 landed** — merge `b1401550`, CI 49659407883 green on `bb2f2251`; staging check next. Its first CI run (49645537799) was red on test-only problems, fixed in the spec.
- **P5-03 closed** 05:00 — merge `b1401550`, main CI 49666178396 and Deploy 49672209074 green, install button and iPhone guide checked on staging. P5-04 (Android app) started 04:14.
- 07:34: **P5-04 landed, not ticked** — merge `0399cb33`, with three test fixes (offline counter, iPhone install test, fraud plan test). Cut off by the usage limit ~06:25–07:20.
- 09:08: P5-A review batch pushed (`1d9de2c4`), security re-review PASS; waits for CI.
- 16 Dec 11:23: P5-A review fixes live on staging; staging trusts the Android app. P5-09 step A done 12:36 (87 routes, 0 axe findings). 13:19: three Chromium shards + apt fix landed.
- **P5-04 closed** 13:46 — H-124 fine on both phones; Play part → C-317 (P5-14).
- **P5-09 landed** 22:15 — accessibility pass; screen-reader check → C-318 (H-127), four contrasts → C-319 (both P5-14).
- 17 Dec: vite 8.3.7 landed 03:32 (`acbcedef`); P5-A close code landed 09:24 (`be9441dc`); `wip/fu-B-contrast` landed (`6e5eb2b2`: C-319, KI-370 fix); **P5-A closed**; parallel mode off.
### Parked (needs you)
- ~~H-121~~ done 08:25 by Badshah: install, offline and sign-out all fine on staging.
- Play closed test (H-125, C-317): needs production live and the client's Play account.
- ~~Four text contrasts~~ done 17 Dec (Badshah: darken them): may Claude adjust them? (selected choice description, vault "/ 1,000", Wallet "gold across 1 shop", admin "Close shop")
### Decisions to review
- CI WebKit: 6 shards on pushes instead of 5 (shard 3 was cut at 45 min) — instead of re-running cut shards — undo: the matrix line in `ci.yml` (DECISIONS 15 Dec). CLAUDE.md §4 still says "5 shards"; left for you, as it is your file.
- P5-03 install button: only "Not now" or Cancel counts as a dismissal; iPhone shows it in Safari only; once installed it never returns on that device; hidden on a phone held sideways (Me's row stays) — PRODUCT is silent — undo: DECISIONS 16 Dec "P5-03".
- P5-04: package names `com.mozrewards.app` / `.staging`; with no key configured the site trusts no app; the Play text leaves out the Market — undo: DECISIONS 16 Dec "P5-04" (names only until the first Play upload).
- P5-09 ticked with the screen-reader check and the four contrasts carried to P5-14 — instead of leaving it open for a person — undo: untick, drop C-318 and C-319.
- P5-04 ticked with its Play part carried to P5-14 — instead of leaving it open until launch — undo: untick, drop C-317 (DECISIONS 16 Dec).
### Questions
- H-126: how do Google's reviewers sign in, are "Featured" places paid, does data seen by shops count as "shared"? (Package names confirmed 16 Dec.)
### Awaiting sign-off
