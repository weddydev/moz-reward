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
Run: 2026-12-15 night · started 22:16 IST · ended <HH:MM> (<soft stop 09:30 | usage limit | autopilot off | nothing ready>) · usage limit ~00:00–02:20 (H3 cut off, resumed) · next restart timer 07:25 IST (reset 07:20)
Resumed 16 Dec 05:58 IST by the human ("keep working on autopilot"); soft stop 09:30; restart timer 11:03.
### Summary
Run ended 05:31 IST 16 Dec by the **weekly usage limit** (resets 17 Dec 09:30 IST; only a weekly limit ends a run). P5-07: rebased onto main as `a7becfa7`, CI 49667461991 green, **ready to land once you decide the Parked items**. P5-08 (`wip/P5-08` `b65b6fbd`): steps A, B, F, G, E, E2, E3 done; H (motion FOLLOWUPS) next; C/D after lane B's P5-03 lands; one decision below (1920 cover bytes). Signals to lane B posted (P5-03 claim, P5-04 claim/overlap with P5-07).
### Done
- Before autopilot (22:16, manual): P5-07 KI-350 red CI fixed (`7a4ed6f1`) + static guard; break-glass E2E 2/2; E2 re-review (no BLOCK/HIGH; MED-A fixed `a5a7fffb`); step F1 security.txt + `/vulnerability-disclosure` (`e9990f53`, local until CI 49589268000 reports).
- 22:48 P5-07 **F2** `6697b9a4` + `a6f2d55c` (CodeQL, ZAP past basic auth, k6 switch, SBOM step, RUNBOOK §50); workflow test 6/6, actionlint clean, `pnpm check` 5420 tests green; CI 49589268000 on `7a4ed6f1` green.
- 23:21 P5-07 **G1** `43434def`: OSV 0 high/critical (glob override, L126 fixed), Semgrep 0, SECURITY_REPORT rows, dispatched ZAP baseline FAIL 0 / 9 WARN (its public log deleted; console now kept out of the log, MEDIUM fixed test-first).
- 23:43 P5-07 **H1** gate:task (unit 5421, int 8312, build, sast green; one E2E timing bug in the test fixed) + criteria walk `docs/evidence/P5-07-walk.md`; final task review: no BLOCK/HIGH, 2 MEDIUM fixed test-first in **H2** `b9dadfbf` (re-review running); `ci.yml` lock freed for lane B's WebKit 6-shard ask.
- 02:20 H2 re-review: no findings (both MEDIUMs closed). CI 49607285000 on `43434def` green.
- 02:31 P5-07 **H3** `adcc5eca`: SECURITY_REPORT 14 → 83 evidence, 19 deferred (to P5-12/13/14), 13 open (each named: H-103/104/105, H-31b Renovate, SBOM, CodeQL first run, signed-in ZAP, headers, recovery-code compare); 3 new guard tests. **H4** `43e07e62`: recovery-code options explicit (library defaults pinned).
- 03:09 P5-07 H4 review: no BLOCK/HIGH/MEDIUM; its LOW fixed (`6f5b1c21`, codes proven ciphertext). **Started P5-08** (Performance pass; ready once lane B landed P5-02).
### Parked (needs you)
- **P5-07 landing:** every Claude-doable part is done or running (H1 gate + walk, final review). Remaining criteria need you or production: H-103 (R2 audit buckets), H-104 (staging key rotation for the timed re-encryption), H-105 (production secrets + break-glass files), signed-in ZAP + headers grade A after a staging deploy, CodeQL's first run (needs `codeql.yml` on main), SBOM (first production deploy's artifact; local Docker has ~3 GB, KI-263), the Monday 21 Dec ZAP run. **Suggested:** land P5-07 with the production-only items carried to P5-12 and the staging ones (H-103/H-104 checks, signed-in ZAP, Monday ZAP) held NOT VERIFIED in P5-07's row, as plan §4 H allows for the Monday run.
- **CSP `style-src 'unsafe-inline'`** (ZAP WARN, set since P0; SECURITY_REPORT 13.3 open): keep it with a DECISIONS deferral (styles can't run script; Next/Tailwind/motion inline styles need it), or replace with nonces/hashes (large change across the app). **Suggested:** keep for launch, deferral to post-launch.
### Decisions to review
- DECISIONS "P5-07 step F2": `STAGING_URL` stays unset until P5-07 lands (main's old k6/ZAP-upload jobs would start); base image digest kept; CodeQL pinned to v4.39.6 (v4.39.7 was a day old); script is `pnpm sbom:image`.
- DECISIONS "P5-07 step F1" item 2: the disclosure policy's promises (reply in 5 working days, 90 days, good-faith promise, no paid bounty); page is a draft for the solicitor.
- **Recovery-code compare** (SECURITY rows 2.3/14.2): Better Auth checks a recovery code with `codes.includes()` (not constant-time; `node_modules/better-auth/dist/plugins/two-factor/backup-codes/index.mjs:40`). Bounds: 10 codes × ~59.5 bits; 5 tries per challenge, 10 failures → 15-min lock, 10/15 min per IP, per-user backoff. **(A, suggested)** accept with a DECISIONS deferral, revisit on Better Auth upgrades; (B) our own constant-time verify via `storeBackupCodes` hooks / a before-hook (more custom auth code).
- **19 deferrals** in DECISIONS "P5-07 step H3" (rows → P5-12, P5-13, P5-14): please glance; they become CARRIED rows at landing.
- DECISIONS "P5-08 step E" / "step E2": covers must state `sizes`; uploaded photos now carry their own size set in the file name (no migration, no backfill pre-launch), served as AVIF/WebP srcsets; reward pictures get a 192 px width. Desktop cover 81–531 KB → 11.5–40 KB; logos ≤ 11.2 KB; rewards ≤ 6.7 KB.
- DECISIONS "P5-08 step G": `pnpm db:explain` on the launch-tier seed found no seq scan on a table > 10k rows; no index added.
### Questions
- **Decision needed: 1920 cover bytes (P5-08 step E3, DECISIONS "P5-08 step E3").** After per-width encoder settings, the 1280 cover (what a 3x phone picks) is ≤ 98 KB AVIF on all six detailed samples, but the most detailed sample's 1920 AVIF is **167.7 KB (+40% over the 120 KB per-image budget)**; it goes to 2x desktops on the shop page and (by WebKit's rule, not seen on a device) Safari on 430/440 px iPhones. Options: (a) accept for detail-heavy photos; (b) q35 at 1920 → 131 KB (inside the 15% zone) but visibly smoother at full size; (c) add a 1440 width → those iPhones get ≤ ~124 KB, 2x desktops still get 1920. Suggested: (c) + (a) for 2x desktop. Nothing raised meanwhile; P5-08 continues.
- (open since 15 Dec ~11:55) Staging demo admin owner needs a passkey after each weekly demo reset: presenter registers a real one (built, secure) or demo accounts exempt on staging?
- Secret scanning + push protection are **off** on this public repo (F2 subagent, LOW). Suggested: switch both on (repo Settings → Code security; free for public repos). Claude didn't change repo security settings overnight.
- Three "wait" loops from 13 Dec still run on this Mac (PIDs 29387, 42933, 46528; they never end). Not started by this run, so left alone: OK to kill?
### Awaiting sign-off

## Lane B · Badshah
Run: 2026-12-15 night · started 22:18 IST · ended <HH:MM> (<soft stop 09:00 | usage limit | autopilot off | nothing ready>) · restart timers 02:29 (fired, the run was still going) and 07:36 IST (estimated reset 07:30)
### Summary
(written at the end of the run)
### Done
- Before autopilot (manual): P5-02's red WebKit test root-caused (menu prefetches meet the network cut, KI-129) and fixed, `4b014235`; CI 49591397282 running.
- 23:39: P5-02 CI 49591397282 cut at 45 min + one flake: root-caused to the test (KI-370), fixed, rebased `4b98c9a8`, CI 49611106697 running.
- 00:20: **P5-02 landed** — merge `08696086`, CI 49611106697 green on `4b98c9a8`; staging install check next.
- 01:08: KI-369 flake root-caused (the spec cut the network before the offline warm-up had its code; test fix `9e2cda38`, 160/160 local). Main CI for the P5-02 merge cut at 45 min in one shard → re-run; Deploy waits for it.
- 01:55: main CI re-run green, P5-02 deployed to staging (Deploy 49638078522). `wip/ci-webkit-6` landed as `71991178` (6 WebKit shards, KI-369 test fix; CI 49631961597, 26 min instead of 45).
- **P5-02 closed** 01:57 — merge `08696086`, Deploy 49638078522, installed on staging.
- 04:13: **P5-03 landed** — merge `b1401550`, CI 49659407883 green on `bb2f2251`; staging check next. Its first CI run (49645537799) was red on test-only problems, fixed in the spec.
- **P5-03 closed** 05:00 — merge `b1401550`, main CI 49666178396 and Deploy 49672209074 green, install button and iPhone guide checked on staging. P5-04 (Android app) started 04:14.
### Parked (needs you)
- H-121 — P5-02 signed in on staging (install, offline card and Wallet, sign-out) — 5 min, before the P5-A close.
- P5-04 — the Android app is configured but has never been compiled, signed or run: needs the signing key (H-122), the Android licence and first build (H-123), a phone (H-124), and the Play closed test (H-125).
### Decisions to review
- CI WebKit: 6 shards on pushes instead of 5 (shard 3 was cut at 45 min) — instead of re-running cut shards — undo: the matrix line in `ci.yml` (DECISIONS 15 Dec). CLAUDE.md §4 still says "5 shards"; left for you, as it is your file.
- P5-03 install button: only "Not now" or Cancel counts as a dismissal; iPhone shows it in Safari only; once installed it never returns on that device; hidden on a phone held sideways (Me's row stays) — PRODUCT is silent — undo: DECISIONS 16 Dec "P5-03".
- P5-04: package names `com.mozrewards.app` / `.staging`; with no key configured the site trusts no app; the Play text leaves out the Market — undo: DECISIONS 16 Dec "P5-04" (names only until the first Play upload).
### Questions
- H-126: how do Google's reviewers sign in, are the package names right, are "Featured" places paid, does data seen by shops count as "shared"?
### Awaiting sign-off
