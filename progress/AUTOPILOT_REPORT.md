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
Run: 2026-12-14 night · started 22:41 IST · usage limit 23:3x–02:55 (timer restart) · network outage until ~09:10 · soft stop 09:22 IST
### Summary
P5-01 landed at the start. P5-07 (security hardening, security-relevant) is on `wip/P5-07` at `546fcf5d` (pushed): step A (plan + security design check, 4 HIGH / 6 MED folded) and step B (verification sweep, CI 49352453609 green) are done; step C (audit chain, hourly locked export, drop watermark) is half-done — code written, integration tests not yet. The step B review found that moz_owner inherits the definer roles; the fix is designed and approved (below), not built. The usage limit and a network outage cost ~6 hours. Next session: finish step C's tests (PROGRESS lane A "Next" lists them in order).
### Done
- P5-01 Me, privacy and data, help — merge `761e68df`, CI 49333633035 green on `da60853e`
- P5-07 step A — plan `4557a5fb`, security design check folded `7cfe21db`
- P5-07 step B — `10265c26` (CI 49352453609 green): SECURITY_REPORT.md, 7 SECURITY boxes ticked, limiter tests, FOLLOWUPS fixes
- P5-07 step C (half) — `546fcf5d`: audit chain lib, migration 0141, export/verify jobs, MinIO object-lock bucket, `audit:verify` CLI, RUNBOOK §47 (NOT VERIFIED: no integration tests yet)
### Parked (needs you)
- none
### Decisions to review
- KI-260: an empty Molten select shows its placeholder in ink-2 under the floated label (instead of the PD-11 resting label with transparent text, which axe read at 1:1) — undo: restore the two molten.css rules and the axe excludes (DECISIONS 14 Dec "An empty Molten select shows its placeholder")
- P5-07: super admin = the admin owner role; break-glass account exempt from the passkey rule
- P5-07: audit hash chain is computed per batch at export (not per row at insert); per-environment bucket, no HMAC key
- P5-07: hourly fixed-name export objects, empty hours included; drop watermark = newest batch's `to_at`; the full row is exported (incl. raw meta + ip_hash); 1-day object-lock retention locally
- P5-07: ZAP reuses the staging basic-auth secret, passive + spider only, forms off; CodeQL on; SBOM via a pinned Docker image; VDP page at `/vulnerability-disclosure`
- P5-07: untouched off-checklist LOWs → post-launch; the RLS sweep lives in `db:release-check`; provider secrets excluded from the secret-equality check locally
### Questions
- Q6: should the passkey rule cover every admin role, not only the owner? Default kept: owner only.
### Awaiting sign-off
- none
### B finding fix design (moz_owner inherits definer roles; security-reviewer approved 14 Dec 23:30, not built)
- Fix, in `infra/postgres/bootstrap.sql` + `src/server/db/migrate.ts` only: bootstrap sets `ALTER ROLE moz_owner NOINHERIT` and re-grants every moz_owner membership `WITH INHERIT FALSE GRANTED BY <grantor>` (SET TRUE, ADMIN unchanged; the 0009 shim's moz_auth grant keeps INHERIT TRUE while before_0010 holds).
- migrate.ts opens a window: before the journal and concurrent builds, `GRANT <role> TO CURRENT_USER WITH INHERIT TRUE` for each admin-option membership; in a `finally` sets them back to INHERIT FALSE. No-op for a superuser (local/CI). Backstop: the existing second bootstrap in cmd_release.
- Tests: (a) release-db-check: drop the superuser INHERIT FALSE loop, assert no inheriting moz_owner membership and rolinherit false, sweep reads 0 rows as real moz_owner; (b) second release on the same DB + probe migration doing CREATE OR REPLACE on a moz_rls-owned function passes (fails "must be owner" without the window); (c) a failing migration still leaves 0 inheriting rows; (d) one inheriting row granted back → OWNER_SWEEP_SQL raises; (e) static unit test: the bootstrap loop stays the last membership step.
- No host step (moz-deploy untouched).
- LOW (document only): at rest the owner keeps SET TRUE + ADMIN; the real wall is the owner URL only in the one-off migrate container (SECURITY §11) → SECURITY §3 item 8 + SECURITY_REPORT. LOW: cmd_release skips the second bootstrap when migrate fails (old 0009 shim case) → FOLLOWUPS.

## Lane B · Badshah
Run 2: 2026-12-13 · started 16:08 IST · ended 14 Dec 08:27 IST (soft stop 09:00; restart timers fired 21:13 and 03:20 IST)
- 16:15: P4-C close held on H-98 only (human); idle item fu-B-idle4 (FOLLOWUPS #361 + #374) claimed.
- 18:20: **P4-C closed** (H-98: Sentry staging clean for the window, 3 staging screens fine). Lane B queue done.
- 18:55: fu-B-idle4 pushed (`f00e113e`, gate:task PASS), CI 49113101829 running. Its two locks had been released by the P4-C close's `done` (filed under that claim); re-taken, KI-362.
- 21:15: H-98, H-73, H-93 done; H-13/H-14 rounds done (human); H-12, H-72 steps 2+4, H-67 → talha.syed. fu-B-pwa-staging (staging install fix, human-approved; security design check OK) built, CI green; fu-B-idle4 CI hit two flakes (KI-253, new KI-363 fixed). Landing waits for a quiet laptop: a second Claude chat ran a production server ~20:20–21:10 (load 8–9, gates failed, KI-302).
- 23:25: **fu-B-pwa-staging landed** (merge `2199f5ed`, CI 49122397245 + main CI 49138059609 green; hook accepted on CI) and deployed (49141361696): staging installable, protected pages still 401. Signal to talha.syed for H-72/H-67. fu-B-idle4 rebased `6a9531f7`, CI running.
- 23:45: **fu-B-idle4 landed** (CI 49139358510 green on `6a9531f7`). Lane B idle until the P4 close; signal checks every ~20 min.
- 23:50: signals from lane A: P5 is open for lane B (talha.syed 21:50). **P5-05 claimed**; signal-check timer stopped.
- 00:30: **main red** after the fu-B-idle4 merge (CI 49143593362: KI-253 flake + redemption.spec J3 iphone14 confirmed intermittent). Marked red; fix branch `wip/fix-main-1213` (KI-253 = lane A's identical fix), spec-repeat comparison on main vs before running. P5-05 step A pushed (`9141d9a1`).
- 01:55: root cause of the red: the global `LANGUAGE` env from fu-B-idle4 reached WebKit (spec-repeat ×20 iphone14: main 2 failed/178, pre-change 180/0). Fix on `wip/fix-main-1213` `77ef5a69`: UK language only in the Chromium projects' own launch env (KI-361); CI 49155803006 + confirming spec-repeat 49155822465 running. P5-05 step B pushed (`943b9965`, legal pages E2E 35/35 across 5 projects; CI 49159209042 running); step C started.
- 02:50: **fix-main-1213 landed** (merge `6005e26e`, CI 49155803006 green on `77ef5a69` after a KI-54 shard re-run; spec-repeat 180/0). `playwright.config.ts` unlocked; main CI 49164724208 on the merge running → `main green`. P5-05 steps B (CI 49159209042 green) and C (rebased `1be3d26f`, migration 0137) done; step D (cookie notice) building, `tests/e2e/support/test.ts` locked. C-313 (DB-enforced terms version) → P5-14.
- 03:28: main CI 49164724208 on the fix merge green → `pnpm parallel main green`. Remote `wip/fix-main-1213` added to H-38 (guard refuses remote deletes); local worktree removed. Next restart timer 08:17 IST.
- 03:40: P5-05 step D pushed (`3967d77c` cookie notice v2, Cookie settings, JS-off line; E2E 45/45 on 5 projects) + `5bd9f33c`. **Decision (simplest sensible):** step B's /game start-screen Game Rules link broke the P4-06/07 thumb-reach checks at 320×640/720 and 390×664 → moved to the "Leaderboard / Skip for now" row. CI 49163125816 red only in @perf: PD-08 wipe 87 ms (KI-230/234 family, not this branch) → FOLLOWUPS for the P5-B close.
- 04:19: start-screen Game Rules link → page header (option 1; the secondary row needs 372 px vs 288/358, a second row breaks thumb reach) `e5ae1f88`; game + game-rewards + legal-pages 100/100 on 5 projects. CI 49169519489 on `5bd9f33c` green (perf included). Step E (gate:task, every-spec CI run, criteria walk) started.
- 06:40: P5-05 step E: criteria and CARRIED C-51/C-132/C-308–C-311 walked with evidence; every-spec CI 49178918604 all E2E green; rebased `d9bab6d3` (local gate:task stops only on KI-302 int flakes, each passes alone). CI 49183767526 red: `offers-prompt.spec` [P3-07] iphone14 confirmed intermittent (KI-52 reload during a server action) → lane A's byte-identical fix from `wip/P4-10` taken into P5-05 (claim noted), pushed; landing when green.
- 07:20: **P5-05 landed** (merge `a78aa316`, CI 49189622428 green on `3a76490c`; C-51, C-132, C-308–C-311 closed; H-15/H-74 🟠; C-313 → P5-14). Lock `tests/e2e/support/test.ts` released. Lane A signalled (0137 on main → P4-10 renumbers). **P5-06 claimed**, worktree `../moz-P5-06`; plan + report skeleton (steps A–B) started. Main CI 49193518555 on the merge running.
- 07:45: P5-06 steps A–B pushed (`95b3e0d4`): plan `docs/plans/p5-06.md`; `docs/COMPLIANCE_REPORT.md` 120 rules = 120 rows (counting rule in DECISIONS, enforced by `[P5-06]` compliance-report test), Met 37 / Open 83; CI 49196372481 running. Step C (evidence) started, time-boxed to 08:30.
- 08:15: main CI 49193518555 on the P5-05 merge green; `../moz-P5-05` removed, `wip/P5-05` to H-38. P5-06 step C: Met 94 · Deferred 3 (H-75 ×2, H-23) · Open 23. `security-reviewer` compliance pass: no BLOCK/HIGH; **M1** adults-only announcement recipient count leaks the 18+ count to shops (fix in step D); **M2** no in-app data-protection complaint route/record → **C-314 to P5-01** (criterion added). H-75 raised to 🟠 (no gate holds the Market until the OSA assessment is done).
- 08:20: P5-06 M1 fixed on the branch (`cc52ce4e`: no recipient count for adults-only announcements or 18+ offer notices; int 94/94, unit 35/35, `pnpm check` 0); CI 49196372481 on `95b3e0d4` green; branch pushed for the checkpoint. Soft stop.
- 08:27: `wip/P5-06` `cc52ce4e` pushed (CI 49201727096 running); checkpoint; run ended for the 09:00 soft stop.


### Summary (run 2)
P4-C closed (H-98). Four landings: **fu-B-pwa-staging** (staging installable as an app), **fu-B-idle4** (FOLLOWUPS #361/#374, KI-360/361/363), **fix-main-1213** (main went red after fu-B-idle4: the global `LANGUAGE` reached WebKit; now Chromium-only, + lane A's KI-253 test fix) and **P5-05 Legal pages and cookie notice** (seven drafts + short routes, Game Rules links, cookie notice v2, `applications.terms_version`, C-308 guard; C-51, C-132, C-308–C-311 closed). **P5-06 Compliance audit** started: report 120 rules = 120 rows, compliance pass done, M1 fixed on the branch (`cc52ce4e`), M2 carried to P5-01 (C-314).
### Done (run 2)
- P4-C close — ticked `08f50506` (H-98 Sentry + screens, human)
- fu-B-pwa-staging — merge `2199f5ed`, Deploy 49141361696; staging manifest/icons/sw.js 200 without basic auth, everything else 401
- fu-B-idle4 — CI 49139358510 green on `6a9531f7`
- fix-main-1213 — merge `6005e26e`, CI 49155803006 green on `77ef5a69`, spec-repeat 180/0; main CI 49164724208 green
- P5-05 — merge `a78aa316`, CI 49189622428 green on `3a76490c`; main CI 49193518555 green
### Parked (needs you)
- H-38 — delete remote `wip/fix-main-1213` and `wip/P5-05` (the guard refuses remote deletes) — 2 min, any time.
- H-15 / H-74 / H-75 now 🟠 — solicitor review of the site + marketplace drafts, client's Online Safety Act assessment — before launch (P5-14).
- H-120 — create `~/.config/moz/staging-auth` (`user:password`, chmod 600) so lane B's Claude can check staging after each landing; until then staging checks are NOT VERIFIED.
### Decisions to review
- /game start screen's Game Rules link placed in the page header (a quiet 44 px icon link), not the panel: the panel and its secondary row can't fit it without breaking the P4-06/07 thumb-reach checks (DECISIONS "P5-05 step D" item 4).
- C-313: the database doesn't yet require `applications.terms_version` on new rows (would refuse `/join` from the old release during a deploy) — carried to P5-14.
- Took lane A's byte-identical test fixes early (KI-253 fraud-device-sweep, KI-52 offers-prompt) to unblock main / P5-05; lane A's branch merges cleanly.
- P5-06 M1: adults-only announcements and 18+ offer notices show the shop no member count (DECISIONS "P5-06 M1").
- P5-06 M2 → C-314 on P5-01 (in-app data-protection complaint route + recorded complaint with a 30-day acknowledgement) instead of building it inside the audit.
### Questions
- COMPLIANCE.md §2.2 says analytics may run on legitimate interests with opt-out; the build asks for consent first (stricter). Keep consent-first and align the doc (H-23 README Q2)? — went with: consent-first, report row 2.2-13 Deferred to H-23.
### Awaiting sign-off
- none

Run 1: 2026-12-13 · started 00:07 IST · ended 08:30 IST (nothing ready in lane B before the 09:00 soft stop; usage-limit timers 01:31 and 06:37 fired while the run was still going)
### Summary
Three landings: the **P4-C close review + QA fix batch**, idle batch **fu-B-p4c** (the close's LOWs + shop/customer dock focus fix) and **fu-B-steward** (no more false overlap warnings from a branch behind main; a CI test race fixed, KI-356). The **P4-C close itself is on hold** for H-97 (C-312, host smoke, Sentry). Main CI + Deploy for the last merge `0c42e316` were running at the end.
### Done
- P4-C close review + QA fix batch — merge `64bf9924`, CI 49029126972 green on `5289b22c` (gate:task PASS; scoped QA PASS, 1 major + 2 minor fixed); main CI 49033746468 green, Deploy 49038047207 success
- fu-B-p4c P4-C close LOW follow-ups + shop/customer shell dock scroll-padding — merge `46606158`, CI 49035801830 green on `b7d9d403`; main CI 49038973207 green
- fu-B-steward steward overlap fix + KI-356 — merge `0c42e316`, CI 49055803301 green on `13467db3`
### Parked (needs you)
- H-97 — C-312 (staging fraud latency p95), the P4-C host smoke and the Sentry glance need `ssh-add` of the VPS key with you at the terminal — then Claude runs C-312 inside a staging freeze and closes P4-C — suggested: do it at the start of the next session.
### Decisions to review
- Widened the P4-C close claim Areas by editing PARALLEL.md directly (the claim tool can't widen a claim) and recorded idle items' files there / in SIGNALS instead of a claim row — instead of a new tool option — undo: add `pnpm parallel claim --widen`.
- Fixed the two QA minors (content double save, broadcasts focus) in the close instead of logging them: the double save corrupted chip ids (data).
- Skipped FOLLOWUPS design L3 (Playwright `locale: en-GB`): lock-required, changes every spec and darwin baselines need the Mac.
### Questions
- A new worktree's `.env.local`: a subagent's copy was refused, it then symlinked it as KI-128 documents — went with: KI-128's link (documented setup); say if you'd rather it stop and ask.
### Awaiting sign-off
- none
