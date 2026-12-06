# PROGRESS — read this first every session

_Current state only, ≤ 120 lines. History goes to SESSION_LOG.md. AUDIT.md is frozen history (open items live here)._

## Baton
Baton: parallel mode (progress/PARALLEL.md): no baton while it's on; each lane's handoff is its block under **Lanes**

## Handoff note
_Parallel mode is on (PX-01, human 3 Dec 2026; `docs/plans/parallel-mode.md`): `/resume` reads **your lane block** below and `pnpm parallel status`; `/handoff` isn't used, every stop is a `/checkpoint` that updates only your block._

## Lanes
### Lane A · talha.syed
- **Last updated:** 2026-12-06 20:08 IST, talha.syed (P3-09 checkpoint)
- **Now:** **P3-09 Happy hour gold built** on `wip/P3-09`, pushed HEAD `b5600b35` (rebased on main `4e49c264`): A windows in the versioned programme + engine multiplier at `requested_at` + owner editor; B "Happy hour now" badges (wallet, offers, counter, Overview); C optional start notice (shop cap, plan wall, consent, quiet hours, dropped past the end); D J7 E2E + badge/editor specs, P3-C close L5/L10/L13. `pnpm gate:task` PASS on `b5600b35` (unit 3804, int 5678, E2E 12/12 Linux Chromium). Every acceptance criterion walked with evidence (see SESSION_LOG). Screens editor 320/1440 and badge 390 inspected.
- **Next:** (1) read CI on `b5600b35` (`gh run list --branch wip/P3-09`); red → fix first (step A's run 47657352211 was red on registries, fixed in C/D). (2) Green → `git push origin b5600b35:main` (hook), then the closing progress commit on main (this block, SESSION_LOG ≤ 5 lines, PHASES tick P3-09), `pnpm parallel done P3-09`, task sound. (3) Then P3-11, P3-12.
- **Half-done:** nothing mid-step; P3-09 waits only for CI and landing.
- **Not yet tested:** CI on `b5600b35` NOT VERIFIED (just pushed); WebKit runs of `happy-hour.spec.ts` only on CI. Real-device push + QN iOS guide (H-67 → C-208, P3-14), staging review help (H-65): NOT VERIFIED.
- **Human:** H-66 VAPID note (before the P3 close), H-65, H-67, H-68 (also delete `wip/P3-C-fix`, `wip/P3-C-close`).
- **Watch:** local push E2E needs a VAPID pair in the shell (KI-218). A happy-hour slot in `shop_notices` now needs its `happy_hour_notices` row first (`makeHappyHourNotice` factory).

### Lane B · Badshah
- **Last updated:** 2026-12-06 (15:38 UTC), Syedbadeshah76 (checkpoint)
- **Now:** **P2-16 in progress** on `wip/P2-16`, pushed HEAD `66386a6c` (on main `4f169229`; main since then progress-only); plan `docs/plans/P2-16.md` on that branch. Done: A–I. This session: **step I built** (`66386a6c`, plan "I built", DECISIONS "P2-16 I"): `pnpm test:load:launch` = k6 `tests/load/launch.js` (30 req/s 70/20/10 mix 15 min + 10 scans/s spike min 5–10) + `tests/load/sse-hold.ts` (1,000 streams via the app's realtime client, reconnects by cause, delivery probes over a 40-customer pool that respects the 5-a-day request cap) + queue lag every 30 s (ssh/local) → `.artifacts/P2-16/load/`, one verdict, clock guard. Dry-run fixes: smoke.js token-file shape (cookie values + `cookieName`), gate k6Step queue lag read stdout only (CLI prints stderr), k6 container as calling user (0600 file), sessions mint scan-shop members first, remove proven after requests + feedback; KI-331; KI-311 note. CI on `ee3dc8ab` green (47655164200) = C-106 perf green ×3.
- **Next:** (1) read CI 47669084858 on `66386a6c` (red first); (2) **step J** `gate:phase --part local` in the background (`canEmulate` first, else H-87 on the Mac; nothing heavy beside it) with **L** (RUNBOOK P2, docs) beside it; (3) K; then M (freeze 1), N (needs H-83 part 2; plan "For N": `sessions --customers 5000`, laptop awake on power, same-day re-run = remove + seed). **Expected at P (decision for the human):** scan limits (30/staff/10 min, 300/shop/h, fail closed) refuse 10 scans/s after ~30 s. **Closing commit must:** close CARRIED_LATER C-40, C-83, C-105, C-106 (perf green ×3: 47643969287, 47651066317, 47655164200) and TEMPORARY T-9, T-12; C-302 closes with F2; CLAUDE.md §7 + `test:load:launch` (lock + backup).
- **Human:** H-83 🟠 part 2 (Cloudflare skip rule + Bot Fight Mode check); H-80 🟢 delete leftover remote branches (`wip/dbg-P2-16-cel`, `wip/dbg-P2-16-scan` too).
- **Half-done:** nothing mid-step (I committed and pushed). Staging deploy plumbing for the load test belongs to N.
- **Not yet tested:** CI on `66386a6c` (47669084858) NOT VERIFIED (queued at checkpoint). I evidence (local): unit load-map/next-actions/load-sse/load-launch/load-smoke 31/31 + gate-staging 17/17, int load-seed 25/25, `pnpm check` green, dry run vs local `pnpm start` + worker: 14 flows 0 failed, 30/30 SSE 0 reconnects, delivery p95 ~1 s, 0 lost, queue lag 0; smoke 15 s green; k6 action p95 threshold red on the laptop (not the measurement). Launch at full scale NOT VERIFIED (step N). C-114 J4 jsQR-worker test still quarantined on webkit + iphone14 (KI-96). `gate:phase --part staging` NOT VERIFIED (step M).
- **Watch:** this laptop's `.env.local` lacks `S3_PRIVATE_BUCKET=moz-rewards-private` (KI-98; H-56): run int suites with it set in the shell. Plain `pnpm exec tsc` runs out of heap: use `pnpm typecheck`. This laptop's clock jumped ~80 min during the dry run (sleep or WSL step, KI-311). Lane A: `SlotDialog.tsx` + `PaymentDialog.tsx` still use `Modal` (FOLLOWUPS); lane A to review lane B's parseItem fix (DECISIONS 5 Dec) and KI-317. Waiters: never `while pgrep -f "<pattern>"`; use `gh run view`/a pid.
- **Leftover:** remote branches for the human to delete: H-80.

## Status
- **Phase:** **P2 in progress.** P1 — Core loyalty **closed 27 Nov** (human; demo walkthrough H-55 and side-by-side H-54 with the human). PD closed 25 Nov. P0 closed 17 Nov (human).
- **Current sub-phase:** **P2-B · Onboarding and billing closed 3 Dec** (lane A); **P2-C closed 6 Dec** (lane B). **P3-C closed 6 Dec** (lane A). **P2-A closed 2 Dec.** **P1 closed 27 Nov** (P1-18 closed fast 27 Nov; P1-D, P1-C 26–27 Nov; P1-B 25 Nov). PD-C closed 25 Nov.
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
1. Lane A: P3-09 (P3-C closed 6 Dec).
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
