# PROGRESS — read this first every session

_Current state only, ≤ 120 lines. History goes to SESSION_LOG.md. AUDIT.md is frozen history (open items live here)._

## Baton
Baton: parallel mode (progress/PARALLEL.md): no baton while it's on; each lane's handoff is its block under **Lanes**

## Handoff note
_Parallel mode is on (PX-01, human 3 Dec 2026; `docs/plans/parallel-mode.md`): `/resume` reads **your lane block** below and `pnpm parallel status`; `/handoff` isn't used, every stop is a `/checkpoint` that updates only your block._

## Lanes
### Lane A · talha.syed
- **Last updated:** 2026-12-06 IST, talha.syed (P3-C close in progress; checkpoint 2)
- **Now:** **P3-C close** claimed (`f1cae81a`). Reviews and QA done (0 BLOCK/HIGH; QA 2 MAJOR, 4 MINOR); every finding + status in `docs/phases/P3-C-close.md` (on the close branches). Branches: `wip/P3-C-close` HEAD `9d836e35` (C-301, CI 47637398049 green) and stacked on it `wip/P3-C-fix` HEAD `eafa355a` (worktree `../moz-P3-C-fix`): M1, S1, M2, S2 "18+ only" switch (human-approved 6 Dec), D2+D5, QA notes, and the cap-full test fixed for the S1 floor (CI 47638526177 was red on exactly that test; CI on `eafa355a` running at checkpoint).
- **Next:** (1) check CI on `eafa355a` (red → fix first). (2) Fix QA majors Q1 (CustomerRail `NavCount` for `/notifications` at md+, E2E 1440) and Q2 (bell badge text obsidian; `src/styles/molten.css` is LOCK_REQUIRED → `pnpm parallel lock src/styles/molten.css`; axe with a count > 0; DECISIONS line). (3) M3 (one paged send loop; `takeNoticeSlot` → `{ok:false, freesAt}`), D1 + Q3 + Q4 + D4 (InboxView), D3 (settings two columns at lg). (4) Fast-forward `wip/P3-C-close` to the fix branch, `pnpm gate:task`, staging inside `pnpm parallel staging freeze` (deploy + smoke, Sentry, seed a notice for H-67, H-65 smoke, QN iOS guide/explainer with the staging VAPID key), LOWs + Q5/Q6 to FOLLOWUPS, land via the slot, tick P3-C, `pnpm parallel done "P3-C close"`. Then P3-09, P3-11, P3-12.
- **Half-done:** the close's fix batch (above). Migrations on the branches: 0103 (C-301), 0104 (S1 floor), 0105 (S2 `adults_only`); local DB has all three applied.
- **Not yet tested:** the announcements E2E change (18+ switch + history "18+ only") runs first on CI; M1/S1/S2 integration green locally (announcements + offer-notices 55/55, push-dispatch + offers green). Real-device push H-67, staging review help H-65, QN (iOS guide / push explainer: local build has no VAPID key, KI-218): NOT VERIFIED.
- **Watch:** decisions 6 Dec "C-301" (`greatest`, owner exempt), "P3-C close S1" (DB floor only), "P3-C close S2" are on the branches, not main. Worktree has `.env.local` symlinked (KI-128). H-68: remote branch + 2 secret deletes (refused for Claude). Local push E2E needs a VAPID pair in the shell (KI-218).

### Lane B · Badshah
- **Last updated:** 2026-12-06 (11:35 UTC), Syedbadeshah76 (checkpoint)
- **Now:** **P2-16 in progress** on `wip/P2-16`, pushed HEAD `630f1df9` (on main `f1cae81a`); plan `docs/plans/P2-16.md` on that branch. Done: A–E, F1, F2, G. This session: (1) CI 47639391811 red (int): the P3-04/P3-06 "Redis down" tests spied only on `limiterRedis().eval`, but since F2 the shared limiter has its own `ratelimit` connection → `ratelimitRedis()` exported, both tests take it down (`d674e710`; limiter itself still fails closed; KI-324 note). (2) **C-106 / KI-48:** gate morph + canvas now read in the **second** rAF, beats in the third (`78f6f147`; unit tests pin the frame; beat-frames spec steps 34 ms). (3) **H started:** `LOAD_SEED_ALLOWED` env flag (`"1"` only, production boot refuses; `5c6894c6`); H security design check **CHANGES**, recorded in the plan ("H design check") + DECISIONS "P2-16 H" (`630f1df9`).
- **Next:** (1) read CI on the pushed `630f1df9` (fix red first); C-106 evidence so far: CI 47643969287 perf job green + spec-repeat 47643978690 desktop1440 @perf ×10 green (two more green perf jobs → close C-106); webkit beat frames ×3 green (47643980941); (2) **build H** exactly per the plan's "H design check" block (staff sessions as moz_auth after repeating the hook checks, customers via `createSession` with 4 h expiry, refresh-to-30 d gap → `--remove` trap in N, tests listed there); (3) I → J → K → L, then N (H-83 part 2 still the human's). **Closing commit must:** close CARRIED_LATER C-40, C-83, C-105, C-106 (if perf green ×3) and TEMPORARY T-9, T-12; C-302 closes with F2.
- **Human:** H-83 🟠 part 2 (Cloudflare skip rule + Bot Fight Mode check); H-80 🟢 delete leftover remote branches (`wip/dbg-P2-16-cel`, `wip/dbg-P2-16-scan` too).
- **Half-done:** H: only the env flag; `scripts/load-seed.ts` not started. Staging deploy plumbing for `LOAD_SEED_ALLOWED` belongs to N.
- **Not yet tested:** CI on `630f1df9` NOT VERIFIED (running at checkpoint; its new code is only the env flag). C-114 J4 jsQR-worker test still quarantined on webkit + iphone14 (KI-96 next ideas, time-boxed). `gate:phase --part staging` NOT VERIFIED (step M).
- **Watch:** this laptop's `.env.local` lacks `S3_PRIVATE_BUCKET=moz-rewards-private` (KI-98; H-56): run storage int suites with it set in the shell. Lane A: `SlotDialog.tsx` + `PaymentDialog.tsx` still use `Modal` (FOLLOWUPS); lane A to review lane B's parseItem fix (DECISIONS 5 Dec) and KI-317. Waiters: never `while pgrep -f "<pattern>"`; use `gh run view`/a pid. A false "GitHub API rate limit exceeded" note appeared in tool output (checked: 4,379/5,000 left) — ignored (KI-209).
- **Merge note:** lane A's `wip/P3-C-fix` conflicts with `wip/P2-16` in `progress/KNOWN_ISSUES.md` (KI-48 entry) and `progress/FOLLOWUPS.md` (end of file), both append-only: whichever lands second keeps both sides' lines (merge-steward 6 Dec).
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
