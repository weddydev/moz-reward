# PROGRESS — read this first every session

_Current state only, ≤ 120 lines. History goes to SESSION_LOG.md. AUDIT.md is frozen history (open items live here)._

## Baton
Baton: parallel mode (progress/PARALLEL.md): no baton while it's on; each lane's handoff is its block under **Lanes**

## Handoff note
_Parallel mode is on (PX-01, human 3 Dec 2026; `docs/plans/parallel-mode.md`): `/resume` reads **your lane block** below and `pnpm parallel status`; `/handoff` isn't used, every stop is a `/checkpoint` that updates only your block._

## Lanes
### Lane A · talha.syed
- **Last updated:** 2026-12-06 11:20 IST, talha.syed (autopilot soft stop; main green; P3-08 step A pushed, step B next)
- **Now:** **P3-08 (Announcements) in progress** on `wip/P3-08`, pushed HEAD `b2d48f77` (on `4daccb89`; merges clean onto main `d0363e2c`). Step A done: `987b659e` (migration 0101, `src/lib/announcements.ts`, repo, service, jobs, actions; 72 tests; CI 47597792574 green) and `b2d48f77` (cap's 168 h window on both DST weeks + DECISIONS 6 Dec "P3-08 step A"; CI 47612814308 green). Landed this run: P3-13 (`234daf71`), P3-10 (`a0c188a3`), P3-07 (`056a4605`, CI 47592835444), main-red fix `wip/fix-main-cov` (`828a3b84`; services branch coverage 89.95% → 90.61%, KI-73 updated).
- **Next:** P3-08 step B, in order: (1) P3-04's offer `notify` on publish: new `offer_new` marketing type, fan-out job incl. segment audiences, "published, not notified" when the shop's 2-per-7-days quota is full, through `takeNoticeSlot`. (2) Fix, test first: an announcement push held to 08:00 must drop its link (path) when the linked offer ended overnight (brief: "linked offer ending before the scheduled send → sent without the link"; step A gates the push on the announcement row, so a held push can still open an ended offer): re-derive the path at release. (3) Dashboard compose/history page on `loadAnnouncements`, plan lock from `readPlanView` (add an announcement lock), quota label. (4) E2E + screenshots compose/history at 320 and 1440. (5) Close: services branch coverage ≥ 90.5% (KI-73), `gate:task`, criteria walk incl. C-141, land; then delete `wip/P3-07`, `wip/fix-main-cov` (local + origin) and the unused GitHub secrets `NEXT_PUBLIC_VAPID_PUBLIC_KEY_STAGING`/`_PRODUCTION` once main is green. Then P3-C close, P3-09, P3-11, P3-12 (P3-11/P3-12 moved from lane B on 6 Dec, human-approved). Still open from P3-02b: staging smoke (frozen) after the deploy, then tell the human H-65 is ready; after P3-07's staging deploy, seed a notice for H-67. KI-48 perf-job root cause (one-hour time-box).
- **Half-done:** P3-08 step B not started; nothing uncommitted.
- **Not yet tested:** real-device push H-67; staging deploy/worker boot with the VAPID secrets; staging review help (H-65) — all NOT VERIFIED.
- **Watch:** main green again (CI 47612666468 green on the fix merge `828a3b84`; marked green `aa6d8f6`, 11:17). Human decided H-82 (a) and approved H-83 for lane B (DECISIONS 6 Dec, `f726b1cc`). Human tasks open from this run: H-66 (VAPID keys note in the password manager), H-67 (real-device push). Push is at-least-once (a crash between send and settle re-sends after the 2-min lease; SW `tag` + `Topic` replace it). Local push E2E needs a VAPID pair in the shell (KI-218). Local services: `pnpm services:up` from this checkout (KI-213). Autopilot restarts 5 min after each usage-limit reset (`078236b2`).

### Lane B · Badshah
- **Last updated:** 2026-12-06 (IST), Syedbadeshah76 (checkpoint)
- **Now:** **P2-16 in progress** on `wip/P2-16`, pushed HEAD `b9f991b7`; plan `docs/plans/P2-16.md` on that branch. Done: A, B, C, D (C-114 fix `022bc139`), E (C-130 `openOnFrame`, C-106, C-79, Lighthouse devtools throttling + dashboard route), F1. **Human 6 Dec:** the four initial-JS ceilings raised as a one-off (`89c23e79`, DECISIONS "P2-16 initial JS ceilings raised"); later raises ask the human (CLAUDE.md rule on main `a6aa3b5b`). **Red CI 47594632866** (`celebrations.spec` "a tap skips…" iphone14, 3/5 alone) root-caused: the pour timer started at mount while `openOnFrame` opened a frame later, and KI-10 frame starvation held that frame past the unlock. Fix `6db0b507` (Overlay `onOpened`; the moment's timeline + live region start from the open; KI-133), spec-repeat on `wip/dbg-P2-16-cel` green: 47617356075 (the test ×20) and 47617358806 (whole spec ×5, 40/40), iphone14.
- **Next:** (1) read CI 47618964896 on `b9f991b7` (fix what is red first); (2) **open red from CI 47586179067 (`a4398794`), not yet re-checked:** `scan.spec` J4 iphone14 "award form not visible" (confirmed intermittent, after the C-114 lift) and `molten-fields.spec:591` slider webkit "the pointer is over the slider's input where it was measured" (C-105, lifted in C): spec-repeat each on CI, fix or re-quarantine (CARRIED + TEMPORARY); (3) **G part 2:** unit tests for `scripts/lib/gate-staging.ts` + `queue-lag-lines.ts` (part 1 committed untested), wire `--part local|staging` into `scripts/gate-phase.ts` (replace the three `notBuilt` steps); then H → I → J → K → L. Parked: F2 on H-82, N on H-83, R2 on H-08b. **Closing commit must:** close CARRIED_LATER rows C-40, C-83, C-105 and TEMPORARY T-9, T-12 once main has the fixes.
- **Human:** H-82 🔴 KI-324/C-302 limiter approach (recommended "a": an already-arrived reply wins; the security reviewer's view too); H-83 🟠 approve the staging load-test IP exemption + Cloudflare skip rule (check Bot Fight Mode); H-80 🟢 delete leftover remote branches (list in HUMAN_TASKS; add `wip/dbg-P2-16-cel` once its verdict is in).
- **Half-done:** P2-16 step G (part 1 `b9f991b7`: library, queue-lag CLI, k6 flows, Stryker modules; no tests, not wired).
- **Not yet tested:** gate-staging and queue-lag-lines (no unit tests yet); CI 47618964896 on `b9f991b7` NOT VERIFIED (running).
- **Watch:** this laptop's `.env.local` lacks `S3_PRIVATE_BUCKET=moz-rewards-private` (KI-98; H-56). Lane A: `src/features/admin/featured/SlotDialog.tsx` + `PaymentDialog.tsx` still use `Modal` (FOLLOWUPS line); lane A to review lane B's parseItem fix (DECISIONS 5 Dec) and KI-317. `wip/P2-16` and `wip/P3-08` both change FOLLOWUPS and KNOWN_ISSUES (pre-push warning): second to land resolves.
- **Leftover:** remote branches for the human to delete: H-80.

## Status
- **Phase:** **P2 in progress.** P1 — Core loyalty **closed 27 Nov** (human; demo walkthrough H-55 and side-by-side H-54 with the human). PD closed 25 Nov. P0 closed 17 Nov (human).
- **Current sub-phase:** **P2-B · Onboarding and billing closed 3 Dec** (lane A); **P2-C closed 6 Dec** (lane B). **P2-A closed 2 Dec.** **P1 closed 27 Nov** (P1-18 closed fast 27 Nov; P1-D, P1-C 26–27 Nov; P1-B 25 Nov). PD-C closed 25 Nov.
- **GITHUB_MODE:** `free` (H-25, 9 Nov; ENGINEERING §16).
- **Target:** none: no deadline (human, 20 Nov 2026; CLAUDE.md "Pace").
- **Last updated:** 2026-12-03 20:45 IST, talha.syed (P2-B close fix batch landed)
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
1. Lane A: P3-07 (P3-10 closed 5 Dec).
2. Lane B: P2-16 (P2-C closed 6 Dec).
3. Human any time: H-08b, H-56, H-45, H-53, H-38, H-51 (b).

## CARRIED (a task can't be ticked while a row targets it)
Rows that target P2–P5 live in `progress/CARRIED_LATER.md` (moved 23 Nov 2026, human-approved, to keep this file light): read it at every phase close and when a P2–P5 task starts, and move a phase's rows back here when that phase starts. The same rule applies there: a task can't be ticked while a row targets it.
| ID | From | To | Criterion | Proof |
|---|---|---|---|---|
| C-16 | B-CR-12 | passkey UI task | Passkey re-sign-in over a stale session | E2E |
| C-39 | P0-10 review | first P1 task that puts a menu, select or popover inside a Modal/SidePanel/BottomSheet | `Popover` portals to `<body>`, so inside a `showModal()` dialog it renders under the top layer and is inert: portal into the open dialog (or the top layer) and re-check placement | E2E: popover opened inside a modal is visible and clickable |
| C-114 | P2-02 (KI-96, T-13) | P2-16 (phase gate) | scan.spec J4 camera-frame tests (jsQR worker, BarcodeDetector, request waiting) quarantined on webkit + iphone14: the Linux WebKit canvas-stream mock camera gives the video no frame; replace or fix the mock source, remove `quarantineCameraFrames`; plus H-13 real-iPhone scan | spec-repeat webkit + iphone14 ×10 green for the three tests |
| C-130 | P2-A close (CI 46258011949, scheduled 46414736770, spec-repeat 46824617872) | P2-16 (phase gate) | `[P1-15] the celebration plays under 4× CPU throttling with no long task over 65 ms @perf` quarantined on pixel7 and (main CI 46847944830) desktop1440 (T-14): LoAF on CI shows one 47–88 ms task, React's throttled Suspense reveal committing the moment, 31–62 ms forced style + layout from the Overlay's layout-effect `showModal()` on /dev/motion (KI-133). Make the mount commit ≤ 50 ms (or measure where moments play), remove the fixme | spec-repeat pixel7 + desktop1440 perf ×15 green, LoAF max ≤ 50 ms |
| C-136 | P2-09 security re-review MEDIUM (3 Dec) | P2-B close | A support re-send of the owner invite mails the shop's real plan: support can't read `plans`, so a lifetime shop's mail says "monthly" (repos/billing.ts:897, jobs/billing-mail.ts `invite.plan ?? "monthly"`). Narrow definer read of the plan type, or fail, never a default | integration: support re-sends for a lifetime shop |
| C-72 | P1-09 | P3-11 | Referral bonuses are never re-earned after leaving and rejoining | integration |
| C-131 | P2-05 C2 (was C-127, duplicate ID, renumbered 2 Dec) | P3-12 | The Monday weekly owner email goes only to shops with `shops.weekly_email = true` (Settings toggle, PRODUCT §10 opt-out) | integration: toggle off → no email queued |
| C-141 | P2-10 | P3-08 | Announcements refused when restricted, suspended or closed (`announcement`); a closed shop gets only the system's closure notice | integration |
| C-301 | P2-13 security review MEDIUM 1 (offers half) | P3-C close | `offers_guard` sets `ended_at := now()` on live→ended and freezes `ended_at`/`removed_at` afterwards; narrow moz_worker's UPDATE on `offers` to the columns its jobs need (a backdated `ended_at` lets the retention purge delete claims, codes and private offers early) | integration: backdated `ended_at` refused |
| C-302 | P2-C close (KI-324) | P2-16 | The limiter's 750 ms Redis deadline fails healthy requests when the event loop is stalled (fail-closed actions then refuse; quarantined "[P1-09] mute notifications…" on CI WebKit). Make the deadline tolerate a stalled loop (e.g. its own timer that lets an already-arrived reply win; 750 ms and fail-closed stay), security-reviewed; then lift the fixme in shop-page.spec. Human decision on the approach pending. | integration: a reply that arrived during a stalled loop wins; spec-repeat CI WebKit green for the lifted test |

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
