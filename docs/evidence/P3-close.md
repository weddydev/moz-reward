# P3 close (`/phase-complete`)

Drafted 10 Dec 2026 (lane A, talha.syed, autopilot) from `wip/P3-14-L`. P3-14 is the phase's heavy-gate run (`docs/phases/P3.md`: "this task IS the phase-close run; `/phase-complete` adds only DoD and demo"), so the close reads P3-14's evidence and adds the DoD walk. Phase sign-off is Claude's (DECISIONS 9 Dec "Phase sign-off for P2 and P3 delegated to Claude"), with every NOT VERIFIED item named.

- Gate commit (local steps): `wip/P3-14-L` `7fca66e5` (CI 48380911804 green, every job incl. @perf). Later fixes on the branch: `4147e7ce`, `624b046f`, `d0af3f8f` (CI 48454246197 green), L6 `8de0ac1d`, `d8cd033b`, `9ff58a50`, then `0308817f` (L7), `2c76248e`.
- Landing: merge `<landing merge SHA>`, main CI `<main CI run>`.
- Unlanded at drafting (`git log origin/main..wip/P3-14-L`): 31 commits, step L parts 1–6 (`bd691be1` … `21cb8409`), L flakes and reviews (`5e0d63eb` … `a2ea2ede`), L2–L5 (`21f194e0`, `4147e7ce`, `624b046f`, `d0af3f8f`, `a17fde60`), L6 (`8de0ac1d`, `d8cd033b`, `9ff58a50`), L7 `0308817f`, `2c76248e`. Of these, origin had up to `9ff58a50`; `0308817f` and `2c76248e` were local only when this was drafted.
- Artifacts (lane A's Mac): `../moz-reward/.artifacts/P3-14/` (`gate-phase-local/`, `gate-phase-e2e-rerun/`, `gate-phase-e2e-final/`, `k6-claims-local/`, `demo/Demo4/`, `L6/`). Staging reports: Badshah's laptop `~/moz-main-B/.artifacts/P3-14/gate-staging/`.

## 1. P3-14 acceptance criteria

| # | Criterion | Verdict | Evidence | Notes |
|---|---|---|---|---|
| 1 | `gate:phase` green: 5 projects incl. journeys 5–8 + earlier journeys; `test:live --require-all` (AI, push) on staging; summary in `.artifacts/`, one SESSION_LOG line | PASS with note (E2E `<every-spec run: pending>`) | Local `gate:phase` on `7fca66e5` (`gate-phase-local/summary.txt`, 9 Dec 22:38 UTC): typecheck, lint (incl. authz coverage), format, titles PASS; unit 4395/0/11; int 6065/0; coverage thresholds PASS; build + `check:bundle` PASS; e2e perf 36/0/24. Steps that failed in that run and were re-run alone: Lighthouse 6/1 (`offers` 200.1 KB over its 200 KB ceiling) → `4147e7ce` (197.1 KB) → 7/7; mutation TIMED OUT at 141 min → standalone run (row 5). **5-project E2E:** CI every-spec 5-project run **48463818047**: `<every-spec run: pending>`. Staging half (H-71, lane B, SIGNALS 2026-12-10 00:25): staging smoke PASS (rollback smoke). `test:live`: storage PASS; email primary + fallback NOT VERIFIED (no keys on laptops; `gate-phase-local/live-providers.log` 1 passed, 2 skipped) | Local 5-project E2E runs not used as evidence (DECISIONS 10 Dec "P3 gate E2E evidence"): run 1 in `gate:phase` 2325/12/333; run 2 (`gate-phase-e2e-rerun/`) 2335/2/333; run 3 (`gate-phase-e2e-final/`) 2330/7/333. Every failure passed alone (`alone.log`: 2/2 and 7/7), a different set each run, Mac load avg ~31 (KI-77). The "AI, push" live checks have no provider to call: review help has had no paid AI since P3-02b (built-in draft writer; RUNBOOK §36); real push is H-67 → P5-11 (C-208) |
| 2 | Authz coverage green for all P3 actions and routes; review compliance test green | PASS | `check-authz-coverage` exit 0 and "[P3-01] COMPLIANCE §1: no review gating" (`review-sheet.test.tsx`) 28/28 (8 Dec, `docs/plans/p3-14-steps.md`); lint step (authz coverage inside) PASS in `gate:phase` on `7fca66e5`; `pnpm check` green on every later push (CI 48454246197 on `d0af3f8f`) | Step L added authz cases (`feedback.authz.test.ts` 18+ fixture, plan-state-shop refuses a shop scope) |
| 3 | k6 smoke on staging (offers feed, claims, approvals): actions p95 < 300 ms, p99 < 800 ms; errors < 0.5%; queue lag < 60 s | PASS with note (indicative) | H-71 staging run (N `39a0cf0`, 200 VUs): 3,563 req at 9.6/s of ~30/s offered, failed 2.30%, queue lag max 0 s; thresholds crossed (http_req_failed, checks, action + page p95) under saturation (503/502/timeouts from 2 × web; approve `UNAVAILABLE` ×7 = C-209's busy answer); **0 INTERNAL, no crash, no wrong data**. `k6-claims ok 0 refused 0 failed 0`: cause was the script, not staging (KI-236: offer ids read from escaped flight data in HTML; lane B corrected the H-71 record, SIGNALS 06:50). Fixed test-first `624b046f`. Local claims pass with the fixed script (`k6-claims-local/verdict.md`, prod build, 20 VUs, 3 min, 50,000 seeded members): claims ok 20/20 possible, refused 502, failed 0; 5,383 req, failed 0.00%, all thresholds passed; actions p95 56.6 ms, claim p95 32.4 ms; data checks + integrity 0 issues | Load results are indicative (CLAUDE.md "Load tests", DECISIONS 8 Dec): the staging miss at saturation is a capacity note; no genuine error in our code was found. NOT VERIFIED: claims on staging with the fixed script; split of the 502 refusals by code |
| 4 | One announcement to 10,000 members < 10 min on staging, push + inbox only (0 email outbox rows) | PASS | RUNBOOK §37 run, 9 Dec 13:36 IST (freeze `9ebc58da` → open `d0bfc5e`): `load-fanout: PASS 10000 members in 1 min 52.8 s (limit 10 min 0.0 s)`; inbox rows 10000, recipients 10000, push jobs 100 (100 settled, 0 held for quiet hours), **email outbox rows 0**; cleanup left 0. Log `../moz-main/.artifacts/P3-14/fanout-10k.log` | Tooling: lane B OK'd it in `scripts/load-*` (SIGNALS 2026-12-09 06:36); `ccc43bc4` |
| 5 | Mutation ≥ 80% on changed rules modules (offers/Daily Drop, claims, announcement + cross-shop caps, quiet hours, referrals, happy-hour multiplier) | PASS | Standalone `test:mutation` (`gate-phase-local/mutation-rerun.log`): Stryker 83.77% overall ("Final mutation score of 83.77 is greater than or equal to break threshold 80"); 91.18% with the static check. P3 modules after the static-check fix `9ff58a50` (`L6/static-check-after.log`, exit 0): announcements 88.00, happy-hour 89.10, offers/rules 95.40, offers/claims 97.22, push-schedule (quiet hours) 97.37, referrals 98.00 | `9ff58a50`: the static check counted any exit as a kill (code review MEDIUM); now only a failed test counts, and a stopped run restores the file. In-gate step timed out at 141 min (hung process); the standalone run is the evidence |
| 6 | axe: zero serious/critical on every page visited | PASS with note (`<every-spec run: pending>`) | 9 Dec: `pnpm e2e` (prod build) on 17 P3 specs + portal-pages, routes-axe, p2-16-polish, chromium + webkit: 225 passed, 11 skipped (project-scoped), 0 axe problems from the shared guard. 5-project proof = CI every-spec run 48463818047 | The axe guard runs in every E2E spec; the local 5-project runs 1–3 had no axe failure among their failures (all passed alone) |
| 7 | Lighthouse on `/offers`, offer detail and the rate-sheet route meets DESIGN §12 (or judgment rule + DECISIONS) | PASS with note | Re-run after `4147e7ce`: 7/7 green (PROGRESS lane A). LCP/CLS pass on every route (`gate-phase-local/lighthouse-ci.log`: offers LCP 1.99 s, offer-detail 1.84 s, shop-page 2.26 s; CLS ≤ 0.001). JS within the human-accepted ceilings, none raised: offers 197.1/200 KB (H-87), offer-detail 203.3/204 KB (DECISIONS 8 Dec "P3-14 offer detail initial JS accepted (human)"), shop-page 227.8/228.5 KB | JS is over DESIGN's 170 KB on these routes; accepted by the human, not by Claude (CLAUDE.md "Ceilings are the human's"). The rate sheet is audited as `shop-page` (it opens on the member's shop page; `tests/perf/lighthouse.spec.ts:164`) |
| 8 | Rollback rehearsal on staging: N → N-1, smoke passes | PASS | H-71 (SIGNALS 2026-12-10 00:25; HUMAN_TASKS_DONE H-71): N-1 `ad22e69` 405 s, back to N `39a0cf0` 383 s, smoke passed | — |
| 9 | RUNBOOK extended for P3 (push failure, VAPID rotation, AI kill switch + spend caps, fan-out stuck, email failover, budget near cap) | PASS | `docs/RUNBOOK.md` §24 VAPID keys rotate/recover, §33 push provider failure, §34 announcement stuck in fan-out, §35 email failover + budget near the cap, §36 review help kill switch and spend, §37 fan-out 10k on staging; §38 reversed-referral fraud flag (`2e803929`, on the branch) | §36 notes no paid AI since P3-02b, so the "Google Cloud project cap" part is the app's own cap only |
| 10 | Latest weekly ZAP baseline reviewed (no unresolved high/medium) | PASS | H-71 staging ZAP: FAIL-NEW 0 (0 high), WARN-NEW 10 (Permissions-Policy not set ×12, Spectre site isolation ×10, ZAP out of date ×1). Reports `~/moz-main-B/.artifacts/P3-14/gate-staging/zap/` | Weekly scheduled ZAP doesn't run (KI-227, T-20): the human chose the phase gate's staging ZAP as this proof (DECISIONS 8 Dec "P3-14 criterion 10"); weekly job → C-211 (P5-07). The WARN-NEW items weren't classed as medium by the run; no fix made |
| 11 | Demo: recorded dry run on staging (video) of the Demo 4 script | PASS with note | Recorded on a local production build, as Demo 3 (DECISIONS 9 Dec "P2-16 S"): `demo/Demo4/demo4-index.md`, `wip/P3-14-L` `9ff58a50`, iphone14 + desktop1440, video on, 1 worker, no retries: **83 passed, 1 skipped, 0 failed** (6.9 min); 177 videos in `.artifacts/P3-14/demo/Demo4/results/`, key frames in `frames/` reviewed | Not on staging: staging sign-in details live only on the host (DECISIONS "P2-16 S"). Key-frame finding MEDIUM (the owner's Offers list thumbnail showed a black box after publishing) → fixed `0308817f` (E2E banner jobs draw the real banner; `offers.spec` asserts the thumbnail's pixels vary). Not covered by a spec: step 2 as one chain, real-device push (step 4), WhatsApp as the share target (step 5). Watching the video is the human's (DECISIONS 9 Dec) |
| 12 | No CARRIED row targets P3; open TEMPORARY lines listed; P3 FOLLOWUPS fixed or re-decided | PASS | PROGRESS CARRIED: C-16, C-39 (neither targets P3); `progress/CARRIED_LATER.md`: no row targets P3 (C-208 → P5-11, C-210 → P5-12, C-211 → P5-07; stale C-301 removed 9 Dec). TEMPORARY open: T-1, T-2, T-3, T-4, T-5, T-11, T-13, T-20 (§4 below), none targets P3. FOLLOWUPS: every P3-tagged line fixed or re-decided (SESSION_LOG 10 Dec 00:55 audit; DECISIONS 9 Dec "P3-14 L: FOLLOWUPS re-decisions") | Close re-tag (10 Dec, on top of `wip/P3-14-L`'s FOLLOWUPS): **16 open P3-tagged lines re-tagged to an owner after P3**, original tag kept as "was …": the 8 `[P3 close review 10 Dec LOW]` → `[P4 brief]`; #149 (private offer end early), #228 (design LOW leftovers), #240 (L2 + MiniVault), #266 (open flake items: vault/celebration @perf wait on the human's optimise-or-allowance decision, account-recovery rides P5-07 KI-324) → `[P4 brief]`; #206 → `[P5-11 (C-208, H-67)]`; #219 → `[P5-12 (C-210)]`; #106 `db-session` → `[nightly, watch-only]` (re-decided: no owner task); #133 MOZREWARDS-E → `[H-73]` (human Sentry glance). 8 more P3-tagged lines whose parts were all fixed inline got an explicit "every part fixed or re-decided" marker. No open line keeps a P3 tag |

## 2. Reviews at the close

| Pass | Scope | Verdict |
|---|---|---|
| security | P3-14 commits not reviewed at step level | APPROVE; `0308817f` (L7) APPROVE |
| code | same | APPROVE WITH FIXES: HIGH a read inbox row still showed the unread dot (class string lacked a space; on main since `5a76152e`) → `8de0ac1d` (`cx`); MEDIUM review sheet opened from a receipt lost on refresh → `d8cd033b` (`?rate=<receipt>`); MEDIUM mutation static check counted any exit as a kill → `9ff58a50` |
| design | same | APPROVE WITH FIXES (fixes in the same L6 batch) |
| LOWs | all three | 8 lines in FOLLOWUPS `[P3 close review 10 Dec LOW]` (push explainer `.catch`, relay retry annotation, review draft `age >= 0`, weekly email `OwnerGoneDuringSend` order, admin_owner @visual fixed data, Back on other BottomSheets, `e2e-vapid.ts` env guard, gate-task/e2e env merge order) |

Earlier P3-14 step reviews: A–C2 APPROVE (5 LOWs); B2 design check APPROVE WITH CHANGES, diff APPROVE; C2 rest–D2 APPROVE; D1+D2 design APPROVE WITH FIXES (M1, L6 fixed `1778165a`); K design check APPROVE WITH CHANGES, diff APPROVE; step L APPROVE (6 LOWs, 5 fixed `ac19774a`, LOW-6 re-decided).

## 3. P3 definition of done (`docs/phases/P3.md`)

| Line | Status | Evidence |
|---|---|---|
| Review compliance test running in CI | met | "[P3-01] COMPLIANCE §1: no review gating" (`review-sheet.test.tsx`, unit project, runs in every CI `pnpm check`); Demo 4 step 1 videos: 1 and 5 stars show identical options |
| Review-incentive guard tested | met | `src/features/feedback/guard.test.ts` "[P3-03] review-incentive guard" (unit, in CI) |
| Caps (shop and cross-shop) enforced under concurrency | met | `tests/integration/announcements.test.ts` "[P3-08] … 3 sends at once → exactly 2 succeed (one locked transaction per shop)"; `push-dispatch.test.ts` "[P3-07] cross-shop marketing cap … two shops' jobs at once for a user at 4 → exactly one push"; `offers.test.ts` "[P3-04] two owners publishing a Drop at once: exactly one wins"; `offer-claims-rls.test.ts` "[P3-06] the last unit claimed in parallel: exactly one succeeds"; `featured-slots.test.ts` "[P3-13] … 4th overlapping slot at once"; int 6065/0 in `gate:phase` |
| Consent rule and quiet hours enforced in the dispatch layer | met | `push-dispatch.test.ts` "[P3-07] consent at send time (MUST 9, C-140)" and "[P3-07] quiet hours 21:00–08:00 UK time, injected clock (MUST 11)"; `offer-notices.test.ts` consent read at send; fan-out run 0 email rows (criterion 4) |
| UK-time logic tested across DST | met | DST-day cases in `src/lib/push-schedule.test.ts`, `loyalty/happy-hour.test.ts`, `announcements.test.ts`, `offers/rules.test.ts`, `offers/reminders.test.ts`, `suggestions.test.ts`, `referrals.test.ts` (unit 4395/0 in `gate:phase`) |
| Push verified on Android and on an iPhone with the PWA installed | **NOT VERIFIED** | H-67 deferred by the human to P5-11 (C-208; DECISIONS 9 Dec "H-67 … deferred to after P4"). Automated: Chromium push stand-in (`notifications.spec` push flow, Demo 4 desktop1440 pass); WebKit/iOS needs-install state can't be shot (FOLLOWUPS D14 line) |

## 4. Open items carried

**NOT VERIFIED at the close**
- 5-project E2E: CI every-spec run 48463818047 `<every-spec run: pending>` (fills criteria 1 and 6).
- `test:live --require-all` email primary + fallback (no provider keys on laptops; secrets rule).
- Real-device Web Push, Android + installed iOS PWA: H-67 → P5-11 (C-208).
- Review help switched on in staging with one draft: H-65, at the client demo (DECISIONS 9 Dec).
- k6 claims on staging with the fixed script (KI-236; local medium-load pass only).
- Demo 4 on staging itself and on real phones (recorded locally; WhatsApp share and real push are device-only): H-72. Step 2's banner Drop can't finish on staging until H-08b's storage (KI-235); DEMO_NOTES says so.
- MOZREWARDS-E (C-124, FOLLOWUPS #133): Sentry glance after the next staging award (H-73).

**Open human tasks relevant to P3** (`progress/HUMAN_TASKS.md`)
- H-65 🟠 review help on in staging + one draft (at the client demo).
- H-67 🟠 real-device push check (after P4, at P5-11).
- H-72 🟠 Demo 4 real-device checklist (Android Chrome + installed app with push, iPhone Safari, iPhone installed PWA with push, desktop), before the client demo; it is H-13's P3 round and, if its push steps pass, closes H-67 too.
- H-73 🟢 Sentry glance for MOZREWARDS-E after the next staging award (FOLLOWUPS #133, C-124).
- H-13 🟢 real-phone demo tests (P3 round = H-72); H-14 🟢 demo notes to the client (now due: Demo 3 and Demo 4).
- H-66 🟠 VAPID keys note in the password manager (after the P3 close).
- H-08b 🟠 storage buckets (during P4; staging offers with banners and `db:seed --reset` wait on it).
- After the P3 close, optional (human 8 Dec): H-29 `backup:verify`, H-45, H-31b, H-30, H-26b, H-38, H-61, H-68; any time: H-93 (branch deletions; lane A's landed `wip/P3-14*` branches listed in PROGRESS).

**TEMPORARY open lines** (none targets P3)
- T-1 backups on Backblaze B2, not R2 (launch; C-41, H-23).
- T-2 repo public (before launch; C-43).
- T-3 backup private key on the Windows laptop (H-26b).
- T-4 unattended-upgrades may reboot the host at 04:30 (P5-12).
- T-5 origin lock without Cloudflare Tunnel (P5-12; C-44, H-40).
- T-11 staging basic-auth password shared in chat (after P4, before launch; H-53).
- T-13 `scan.spec` J4 camera-frame tests quarantined on webkit + iphone14 (P5-14; C-114).
- T-20 weekly ZAP doesn't run; phase-gate ZAP stands in (P5-07; C-211).

**Still to do in the close** (not evidence yet)
- Land `wip/P3-14-L` through the slot: `<landing merge SHA>`, `<main CI run>`; tick P3-14 in `docs/PHASES.md`.
- Staging: deploy of the landing commit, demo seed (plain `db:seed`), Sentry check.
- FOLLOWUPS re-tag: done in the main worktree (16 lines, criterion 12), uncommitted; it is written on top of `wip/P3-14-L`'s FOLLOWUPS, so it is committed after the landing.
- `DEMO_NOTES.md` "Demo 4" written (uncommitted); HUMAN_TASKS H-72, H-73 added, H-13/H-14 notes updated (uncommitted).
- PROGRESS, SESSION_LOG, sign-off line.

## 5. Sign-off

`<P3 sign-off by Claude (lane A), date>`, on the evidence above (DECISIONS 9 Dec "Phase sign-off for P2 and P3 delegated to Claude"), once the every-spec run and the landing are filled in. The sign-off names every NOT VERIFIED item in §4.
