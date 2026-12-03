# PROGRESS — read this first every session

_Current state only, ≤ 120 lines. History goes to SESSION_LOG.md. AUDIT.md is frozen history (open items live here)._

## Baton
Baton: parallel mode (progress/PARALLEL.md): no baton while it's on; each lane's handoff is its block under **Lanes**

## Handoff note
_Parallel mode is on (PX-01, human 3 Dec 2026; `docs/plans/parallel-mode.md`): `/resume` reads **your lane block** below and `pnpm parallel status`; `/handoff` isn't used, every stop is a `/checkpoint` that updates only your block._

## Lanes
### Lane A · talha.syed
- **Last updated:** 2026-12-03 16:25 IST, talha.syed (P2-B close checkpoint: whole MEDIUM batch done; stopped early, human's usage limit)
- **Now:** **P2-B close** claimed, on `wip/P2-B-close`, pushed HEAD `a233754`. Locks held: `.github/workflows/`, `src/styles/molten.css` (keep until landing). Every review fix in `docs/phases/P2-B-close-plan.md` is ticked: C-136, CR-H1, SR-M1/M2, CR-M1 (`dd2967a`, red→green), CR-M2, CR-M3 (`18f6230`), CR-M4 splits (`2241c20` `3244b7e` `8957bc1` `8be7c96` `94295cd`), CR-M5 (`f6e49bb`), DR-M1+M2 (`05f7408`, molten.css), DR-M3 (`70595d3`, molten.css), DR-M4 (`66d8380`), DR-M5 (`a233754`, DECISIONS "renewal copy"), DR-M6.
- **Next:** (1) read CI on `a233754` (`gh run list --branch wip/P2-B-close --limit 1`): full 5-project run needed anyway (molten.css changed). Run 47086019241 on `94295cd` had **perf-budget (@perf) red at "confirm flaky tests"** (a retried perf test failed again alone); its log wasn't downloadable before the push cancelled the run: if `a233754`'s run is red there too, read that job's log first (KNOWN_ISSUES "perf"/long task). (2) Dashboard flake (FOLLOWUPS "P2-01 owner (P2-B close)", dashboard.spec.ts:186): **root cause found, not fixed**: CI 46977090234 failed the guard on `requestfailed: GET …/_next/static/chunks/2vgn0to_h90x8.js net::ERR_INTERNET_DISCONNECTED` during the test's `setOffline(true)` window: a JS chunk (Sentry SDK on idle, KI-49, or a route prefetch) fetched while offline. Fix: before `setOffline(true)` wait `expect(page.locator("html")).not.toHaveAttribute("data-monitoring", "loading")` (KI-49 rule; `openOverview` doesn't), and if a prefetch chunk is the cause, add `requestfailed: GET …/_next/static/chunks/….js net::ERR_INTERNET_DISCONNECTED` to that describe's `guardAllow` (only the offline error); check with `spec-repeat.yml`. KI-49 note. (3) QA on changed screens (/join, admin applications + plans, owner banners, Settings plan card, lock), staging smoke in `pnpm parallel staging freeze`, then land (parallel.md D) + progress commit + PHASES tick. Lane B overlap: `repos/loyalty.ts` import line, MAP.md, migrations 0057/0058 → whoever lands second rebases + `pnpm parallel:migrations`.
- **Not yet tested:** CI on `a233754` (pushed at this checkpoint, running). No local E2E of the splits (JoinForm/ApplicationReview/PlansBoard markup and test ids kept; registration.spec gained the DR-M4 check, plan-states.spec now expects "ends on"). Local evidence: unit 2981/2981 (after DR-M2), admin unit 25/25, dashboard unit 29/29, plan-cards 2/2, plan-lock-look 4/4 (red without the CSS), network-errors 6/6 (red without the fix); integration + authz billing/applications/shop-landing/plan-states 227/227 after the repo split, 202/202 after the service split; lint/typecheck green; CR-M5 lookup checked against the real API.

### Lane B · Badshah
- **Last updated:** 2026-12-03 09:30 UTC, Syedbadeshah76 (P2-12 rebased onto main + step C CI fixes, `wip/P2-12` `526ec35`)
- **Now:** P2-12 claimed, on **`wip/P2-12`**, pushed HEAD **`526ec35`**, rebased onto main `89ded00` (P2-10 in). Steps A, B, C part 1 done; migrations renumbered to **0057** (shop admin) / **0058** (view-as). `526ec35` fixes CI 47063605976's red: `infra/backup/checks.sql` pins `moz_reward_pause`→`restore_shop_rewards`, `moz_viewas_end`→`admin_view_sessions_end_on_signout`; `boot.ts` one `DEFINER_OWNERS` list (C-32 NOLOGIN check now covers both P2-12 roles); suspend/restore/close + archive stamp call `invalidateShopLanding` after commit; `readPlanView` returns null under view-as (DECISIONS "P2-12 after the rebase").
- **Next:** (1) check CI **47075737883** on `526ec35` (`gh run list --branch wip/P2-12 --limit 1`); red → fix first. (2) **Step C part 2 = tests** (plan `docs/phases/P2-12-plan.md` §3 + §7): new `tests/integration/view-as.test.ts`: start (`startViewAs` in `src/server/services/view-as.ts`) / replace (older row `replaced` + audit) / refusals (shop-member admin, foreign or expired auth session — guard `admin_view_sessions_guard` in 0058, archived shop → NOT_FOUND, moderator/finance → FORBIDDEN); under a `mintViewAsScope` + `transaction()` every `_viewas` table returns the shop's rows and none of another shop's; a write → SQLSTATE 25006 (READ ONLY) and, as table owner with `app.scope=viewas`, an RLS refusal; each widened definer (`shop_customer_directory`, `shop_customer_segment_counts`, `shop_member_cards`, `shop_repeat_visitors`, `shop_team()`) returns the view's shop only; expiry (`app_viewas_shop_id()` NULL after `expires_at`; `endExpiredView` writes `expired`); each session-deletion path ends the row `signed_out` (sign-out, revoke-all, privilege change, age cap: all DELETE from `sessions` → trigger `sessions_end_view_as`); admin demoted/deactivated → no rows; `plans`/`invoices`/`customer_exports` invisible; one `view_as.page` row per `gateShopRoute`. Auth session rows: insert into `sessions` as in `tests/integration/realtime.test.ts:106`. Then the enumerated C-120 test (every shop actions module + every shop `app/**/route.ts` FORBIDDEN under view-as) and unit tests for the view-as branch of `decideRouteGate` (`src/server/portal/decide.test.ts`) and `viewAsEntity` (`src/server/portal/gate.ts:72`). (3) Then D UI, E credit notes (C-133), F C-144. Steward WARN (09:30): lane A's `wip/P2-B-close` also adds a 0057 + `drizzle/meta` changes: whoever lands second rebases and runs `pnpm parallel:migrations`.
- **Not yet tested:** CI 47075737883 on `526ec35` was still running at checkpoint. Locally: typecheck green; pre-push `pnpm check` + SAST passed; admin-shops, boot-db-role, plan-guard, shop-landing, backup-verify/-pipeline/-pitr 7 files green (with `S3_PRIVATE_BUCKET` set inline: this laptop's `.env.local` still lacks it, KI-98; adding it by hand was declined in-session, so pass `S3_PRIVATE_BUCKET=moz-rewards-private` on the command line or add it yourself). Local DB was `pnpm db:reset` by the steward after the renumber. No view-as integration tests yet; banner/view not seen in a browser.

## Status
- **Phase:** **P2 in progress.** P1 — Core loyalty **closed 27 Nov** (human; demo walkthrough H-55 and side-by-side H-54 with the human). PD closed 25 Nov. P0 closed 17 Nov (human).
- **Current sub-phase:** **P2-B · Onboarding and billing** in progress (P2-B rows still in CARRIED_LATER: move them at its start). **P2-A closed 2 Dec.** **P1 closed 27 Nov** (P1-18 closed fast 27 Nov; P1-D, P1-C 26–27 Nov; P1-B 25 Nov). PD-C closed 25 Nov.
- **GITHUB_MODE:** `free` (H-25, 9 Nov; ENGINEERING §16).
- **Target:** none: no deadline (human, 20 Nov 2026; CLAUDE.md "Pace").
- **Last updated:** 2026-12-03 14:11 IST, talha.syed (PX-02 landed `a3d85c5`)
- **Staging and production:** one Hostinger VPS 72.61.17.208; staging live since 15 Nov (origin lock via Cloudflare proxy + firewall + AOP until launch, T-5). Production not deployed.

## Now
- **Parallel mode on** (PX-01 landed 3 Dec as `845acee`): lane A talha.syed, lane B Badshah, queues in `progress/PARALLEL.md`, through the P3 close.
- **P2-B:** P2-11 closed 2 Dec (email registry + budget); P2-08 closed 2 Dec (`/join`, applications, public outbox job). P2-09 closed 3 Dec (applications, activation, payments, invoices). **P2-10 closed 3 Dec** (plan state machine, 07:00 job + reminders, server walls, dated banners, read-only lock, J11; `5aed8b7`); the P2-B close next (lane A).
- **P2-A closed 2 Dec** (P2-01..P2-07; close: reviews, staging smoke, QA, design review, code review M1 + M2 fixed).
- **P1-D:** P1-14 closed 26 Nov (member QR, offline card); P1-15 closed 27 Nov (celebrations; C-86 fixed); P1-16 closed 27 Nov (rewards ready lists, redeem codes as HMAC, staff confirm on Requests, guessing budget, reward validity); P1-17 closed 27 Nov (nightly integrity reconciliation, admin trigger). **P1-D closed 27 Nov.** **P1-18 closed fast 27 Nov** (human).
- **P1-C:** closed 26 Nov (P1-10..P1-13, P1-19, the close; C-95 SSE through Cloudflare + Caddy verified on staging).
- **Staging live** (release `4a1a912` since 26 Nov, `c12dfc8` next once main's CI is green, P1-C close; real Sentry DSN verified 22 Nov; backups on: nightly dump, WAL, weekly base, drill): every release runs the demo sign-in check; weekly demo reset timer; auth-gated curls in deploy.yml. Demo guide `docs/DEMO_GUIDE.md`. Deploys succeed again (H-48 DSN real).
- **P1-B:** closed 25 Nov (P1-05..P1-09 + the close: reviews, QA fixes, Wallet header, H-49).
- **PD (Molten design):** PD-A closed 22 Nov; PD-B closed 23 Nov; **PD-C closed 25 Nov** (PD-11 closed fast, human; leftovers C-78, C-79, C-83 → P1-18, C-84, C-85 → P1-B close).

## Next (top 3)
1. Lane A: P2-B close (C-136, dashboard flake, full E2E, reviews), then P2-14, P3 brief.
2. Lane B: P2-12 Admin shops (first `/resume` on Badshah's laptop claims it).
3. Human any time: H-08b, H-56, H-45, H-53, H-38, H-51 (b).

## CARRIED (a task can't be ticked while a row targets it)
Rows that target P2–P5 live in `progress/CARRIED_LATER.md` (moved 23 Nov 2026, human-approved, to keep this file light): read it at every phase close and when a P2–P5 task starts, and move a phase's rows back here when that phase starts. The same rule applies there: a task can't be ticked while a row targets it.
| ID | From | To | Criterion | Proof |
|---|---|---|---|---|
| C-16 | B-CR-12 | passkey UI task | Passkey re-sign-in over a stale session | E2E |
| C-39 | P0-10 review | first P1 task that puts a menu, select or popover inside a Modal/SidePanel/BottomSheet | `Popover` portals to `<body>`, so inside a `showModal()` dialog it renders under the top layer and is inert: portal into the open dialog (or the top layer) and re-check placement | E2E: popover opened inside a modal is visible and clickable |
| C-113 | main CI 46126763689 (28 Nov) | P2-16 (phase gate) | `[P1-18] Enter on a Wallet card` quarantined on desktop1440: Enter sometimes doesn't navigate (URL stays /wallet, wipe never starts); root-cause from the spec's failure diagnostics, then un-quarantine (KI-83) | spec-repeat desktop1440 ×20 green after the fix |
| C-114 | P2-02 (KI-96, T-13) | P2-16 (phase gate) | scan.spec J4 camera-frame tests (jsQR worker, BarcodeDetector, request waiting) quarantined on webkit + iphone14: the Linux WebKit canvas-stream mock camera gives the video no frame; replace or fix the mock source, remove `quarantineCameraFrames`; plus H-13 real-iPhone scan | spec-repeat webkit + iphone14 ×10 green for the three tests |
| C-122 | P2-04 design check MEDIUM 5 | P2-13 | Erasing a shop's last active owner: the shop_staff cascade passes the last-owner wall today; decide and test the answer ("transfer or close the shop first") | integration |
| C-123 | P2-04 design check MEDIUM 6 | P2-15 | Admin invites reuse the C-07 binding: an admin without TOTP can't enrol (the gate needs a staff invite); admin team invites must give the same invite-bound enrolment | integration + E2E |
| C-129 | P2-06 (DECISIONS 1 Dec "P2-06 step B") | P2-14 | Admin QR & NFC lists open `nfc_replacement` admin tasks and closes them: sent → old tag `replacement_sent`; replaced → task `done` (closed_by, audited); cancelled → tag back to `active` | integration + E2E |
| C-130 | P2-A close (CI 46258011949, scheduled 46414736770, spec-repeat 46824617872) | P2-16 (phase gate) | `[P1-15] the celebration plays under 4× CPU throttling with no long task over 65 ms @perf` quarantined on pixel7 and (main CI 46847944830) desktop1440 (T-14): LoAF on CI shows one 47–88 ms task, React's throttled Suspense reveal committing the moment, 31–62 ms forced style + layout from the Overlay's layout-effect `showModal()` on /dev/motion (KI-133). Make the mount commit ≤ 50 ms (or measure where moments play), remove the fixme | spec-repeat pixel7 + desktop1440 perf ×15 green, LoAF max ≤ 50 ms |
| C-136 | P2-09 security re-review MEDIUM (3 Dec) | P2-B close | A support re-send of the owner invite mails the shop's real plan: support can't read `plans`, so a lifetime shop's mail says "monthly" (repos/billing.ts:897, jobs/billing-mail.ts `invite.plan ?? "monthly"`). Narrow definer read of the plan type, or fail, never a default | integration: support re-sends for a lifetime shop |

## Blockers
- Human: none blocking; new 🟢 H-57 (plan prices). (H-48 human part done; staging deploys again). Now: H-45 (UptimeRobot staging monitors, after the `e9aa786` deploy), H-42 tail (delete the old `moz-backups` B2 key). Needed later: at the P0 close H-29 (`backup:verify`), H-13 (real devices), H-23 (drafts to the solicitor), H-14 (send demo notes).
- Technical: C-40, C-79 / T-7, C-83 / T-9, C-105 / T-12, C-106 and C-111 now block P2-16 (P1-18 fast close, human 27 Nov). Known risk: wal-g `wal-push` hangs without `ca-certificates` in the Postgres image (wal-g #2550).

## Map of the codebase
In **`progress/MAP.md`** (read when you need to locate code; add new important paths there).

## Last verified (3 Dec 2026)
_Latest evidence only (≤ 5 lines); older lines move to SESSION_LOG._
- 3 Dec: P2-10 CI 47052792456 green on `41e16ae` (perf job re-run once, KI-48); `gate:task` PASS (unit 2979, int 3004, e2e J11 3/0 Linux Chromium); J11 2/2 chromium + desktop1440; banners at 320/390/1440 inspected; landed as `5aed8b7`.
- 3 Dec: PX-01 parallel mode: CI 47039235396 green on `60e7527`; `gate:task` PASS (unit 2863, int 2983, build, SAST); renumber rehearsal (0056 clash → 0057, lint red→green, chain intact, no-op re-run) and claim race on a local bare repo verified; landed as `845acee`.
- 3 Dec: main CI 47016990769 green on `4e424f7` (P2-09); staging Deploy 47020485366 of `6527045` success (migrations 0053–0055 on staging).
- 3 Dec: P2-09 CI 46986488209 green on `e6c3a91` (every job that ran; image build skipped on wip); `gate:task` PASS (unit 2822, int 2983, e2e 15/0); landed as `4e424f7`.
- 3 Dec: main CI 46955920820 green on `6c41197` (deploy-resolve + night-mode landed); staging Deploy 46959439877 success via the workflow_run fix (KI-138 verified), health/live 200.

## Follow-ups (LOW)
In **`progress/FOLLOWUPS.md`** (read when the owner task starts and at every sub-phase close).

## Open questions / assumptions
- Launch-tier numbers await the client's written confirmation (H-21). Loyalty defaults pending H-22.
- Not yet tested: passkey sign-in (real device), real email provider (keys set; first send on staging, P0-15).
