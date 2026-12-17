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
Run: 2026-12-16 night · started 21:58 IST · soft stop 09:30 · restart timer 17 Dec 02:06 (usage reset ~02:00, human)
### Summary
Running: P5-12 (steps A–E built; step D security review done, M1 fixed `7c0459f4`). F, G, H, K wait on H-110 / H-102 (human); then PX-04 (`pnpm parallel watch`) and the CLAUDE.md tidy-up diff (for the human, not committed).
### Done
- P5-12 code A–E landed, no tick — merge `7e88c507`, CI 49854037547 green on `a777fcdd` (security review M1 fixed)
- CodeQL triage (lane B's row) — `wip/fu-A-codeql` `47541153`: 50 alerts dismissed with reasons, 33 left (below)
- PX-04 `pnpm parallel watch` built — `wip/PX-04` `d68bbe0c` (gate + landing next)
### Parked (needs you)
- P5-12 F, G, H, K — need H-110 (Tunnel) and H-102 (R2 backup bucket) — who does them, and when?
- 33 CodeQL alerts `actions/excessive-secrets-exposure` (deploy.yml per-env secrets) — move `_STAGING`/`_PRODUCTION` secrets into GitHub environments (production with required reviewers), or dismiss as "won't fix" — suggested: environments
- CLAUDE.md tidy-up — review `wip/claude-tidy` `68f48e1e` (4 situational passages moved word for word to `docs/rules/situational.md`; 165/165 lines and 330/330 sentences found verbatim; CLAUDE.md −15%) — approve to land, or say which passage stays
- H-66 (VAPID note, 1 min), H-106 (your admin passkey on staging, 5 min), H-127 (TalkBack/VoiceOver listen on staging, 10 min) — handed to you by Badshah (lane B row 23:42)
- P5-12 step H (backups B2 → R2, `wip/P5-12` `59dfdbbe`; security review HIGH 2) — on R2 the host and Postgres container hold a token that can delete or replace WAL and base backups (B2's whole-bucket Object Lock prevented that); dumps are protected by a `<env>/dumps/` lock rule — decide: (a) also lock `<env>/wal/` 7–35 days (a refused re-push shows as an archive-stall alert), or (b) accept the risk (a host compromise can erase point-in-time recovery; fall back to locked nightly dumps, RPO 24 h) — suggested: (a)
- A client message (Play account, 12 testers, company details, the "Featured" question) goes to the client through you — Badshah's row 23:39 (SIGNALS)
- **H-112: staging Deploys time out on SSH from GitHub's runners (KI-252)** — 3 failures since 04:00, re-run once as KI-252 says; staging on rolled-back `d7528af4` — check the Hostinger panel firewall/network status (5 min)
### Decisions to review
- 50 CodeQL dismissals made overnight (23 false positive, 27 used in tests), each with a one-line reason on GitHub — instead of waiting for you — undo: reopen on GitHub (DECISIONS "CodeQL triage")
### Questions
- Your "no deadline" rule (CLAUDE.md, 20 Nov) vs the strict timeline you mentioned — went with: rule unchanged until you say
### Awaiting sign-off
- none

## Lane B · Badshah
Run: 2026-12-15 night · started 22:18 IST · ended 09:08 (soft stop 09:00) · restart timers 02:29 (fired, the run was still going) and 07:36 (replaced: the limit hit ~06:25, reset 07:20); none pending
Run: 2026-12-16 day · started 09:14 IST · ended <HH:MM> (soft stop 17 Dec 09:00) · restart timers 12:37 (fired, the run was still going), 17:42 IST (estimated reset 17:37)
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
### Parked (needs you)
- ~~H-121~~ done 08:25 by Badshah: install, offline and sign-out all fine on staging.
- Play closed test (H-125, C-317): needs production live and the client's Play account.
- Four text contrasts under 4.5:1: may Claude adjust them? (selected choice description, vault "/ 1,000", Wallet "gold across 1 shop", admin "Close shop")
### Decisions to review
- CI WebKit: 6 shards on pushes instead of 5 (shard 3 was cut at 45 min) — instead of re-running cut shards — undo: the matrix line in `ci.yml` (DECISIONS 15 Dec). CLAUDE.md §4 still says "5 shards"; left for you, as it is your file.
- P5-03 install button: only "Not now" or Cancel counts as a dismissal; iPhone shows it in Safari only; once installed it never returns on that device; hidden on a phone held sideways (Me's row stays) — PRODUCT is silent — undo: DECISIONS 16 Dec "P5-03".
- P5-04: package names `com.mozrewards.app` / `.staging`; with no key configured the site trusts no app; the Play text leaves out the Market — undo: DECISIONS 16 Dec "P5-04" (names only until the first Play upload).
- P5-09 ticked with the screen-reader check and the four contrasts carried to P5-14 — instead of leaving it open for a person — undo: untick, drop C-318 and C-319.
- P5-04 ticked with its Play part carried to P5-14 — instead of leaving it open until launch — undo: untick, drop C-317 (DECISIONS 16 Dec).
### Questions
- H-126: how do Google's reviewers sign in, are "Featured" places paid, does data seen by shops count as "shared"? (Package names confirmed 16 Dec.)
### Awaiting sign-off
