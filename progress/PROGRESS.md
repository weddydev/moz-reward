# PROGRESS — read this first every session

_Current state only, ≤ 120 lines. History goes to SESSION_LOG.md. AUDIT.md is frozen history (open items live here)._

## Baton
Baton: parallel mode (progress/PARALLEL.md): no baton while it's on; each lane's handoff is its block under **Lanes**

## Handoff note
_Parallel mode is on (PX-01, human 3 Dec 2026; `docs/plans/parallel-mode.md`): `/resume` reads **your lane block** below and `pnpm parallel status`; `/handoff` isn't used, every stop is a `/checkpoint` that updates only your block._

## Lanes
### Lane A · talha.syed
- **Last updated:** 2026-12-09 17:05 IST, talha.syed (KI-321 sweep on main `ad22e690`, slot free; step K pushed `wip/P3-14-K` `1922bcf7`, gate:task PASS, CI 48292783501 running; H-71 added)
- **Now:** **16:54: KI-321 sweep landed** (merge `75df1abc`, CI 48286189092 green on `2c6309fa`). **Step K built** on `wip/P3-14-K` (from main `492fdefa`): `d4722144` (`load-seed offers`: scan shop's load owner sends `PRIVATE_OFFER_CAP` = 2 private offers to segment `new` via `sendPrivateOffer` after a settings-consent opt-in of the load members, delivery poll FAIL with none; smoke.js offers + my-offers + claim, `handleSummary` → `k6-claims`, gate NOT VERIFIED at ok 0; `load_seed_up` runs it before sessions; DECISIONS 9 Dec "P3-14 K load offers", RUNBOOK §37 note) + `1922bcf7` (final review LOWs: opt-out never reversed, non-load recipients refused, claim counts in the gate evidence, shared id pattern; LOW 4 → FOLLOWUPS). Security design check APPROVE WITH CHANGES, final review APPROVE. `pnpm check` PASS; integration 48/48 (load-offers 8). **gate:task on `1922bcf7` PASS** (unit 4357, int 6061, sast, e2e P3-14 9/0); pushed, **CI 48292783501 running**. Sweep pushed to main `ad22e690` (hook: CI green on `2c6309f`), slot freed `25a48b2`. Earlier: **16:25: KI-321 sweep on `wip/P3-14-ki321` `c3cbc2c9`** (from main `c6bdd51a`): TeamBoard (members + invites) and FeaturedBoard card lists inert until hydrated, `board-hydration.test.tsx` in admin/team and admin/featured (test first, red → green); CustomersBoard/CustomersLookup are link-only (no gate; FOLLOWUPS + KI-321 updated). `gate:task` PASS (unit 4350, int 6053, sast after a literal-regex fix in the test, e2e 9/9); CI 48285216348 running. **Human 9 Dec:** H-67 deferred after P4 (C-208 P4-10 → P5-11, DECISIONS); H-65 at the client demo (Claude switches review help on for the Demo 4 dry run, DECISIONS); H-96 done (signal to lane B). **Lane B closed P2** (`f939f886`). Plan for the rest: `docs/plans/p3-14-steps.md` "9 Dec". Earlier today: **15:52: `wip/P3-14-req` landed** (merge `f86722cb`, CI 48275968042 green on `67a09ef5`): referrals.spec desktop flake was KI-321 on `RequestsBoard`, fixed (FOLLOWUPS [P3-11] line closed; new [P3-14] KI-321 sweep line: CustomersBoard, CustomersLookup, TeamBoard, FeaturedBoard, lane B OK'd). **P2-16 ticked by lane B** (C-35/C-48 closed from lane A's read-only rows; H-95 done by lane A); lane B is on the P2 close. **13:36: P3-14 criterion 4 met on staging** (10,000 members in 1 min 52.8 s < 10 min; inbox 10000, push jobs 100/100 settled, email outbox rows 0; seed removed; staging open again; SESSION_LOG 13:36, SIGNALS to lane B). **9 Dec (human in session):** PD-09 letter-forge frame allowance (75 ms, forge window only; KI-48) landed as merge `cd391f8d` (CI 48240038363 green on `726c7fd4`). **Human delegated the P2 and P3 phase sign-off to Claude** (DECISIONS 9 Dec; signal to lane B). H-87 moved to HUMAN_TASKS_DONE (PASS, live email NOT VERIFIED). Criterion 6 local evidence line restored on main (`65cf0853`). Old worktrees removed (all landed). Claim P3-14 stays; locks `src/proxy.ts`, `eslint.config.mjs`, `src/styles/molten.css` held. Overnight: **On main tonight (no tick):** `45985a04` P3-14 code; `f42767d1` lane B's `wip/P2-16-H87`; `acbe6e88` JS trim (all Lighthouse routes under the human ceilings, none raised; KI-231) + feedback follow-ups + security fixes + H-87 fixes + KI-232; `a14a2cfa` CI manual runs every spec (KI-54) + C-119 (KI-233) + happy-hour flake (KI-322); `85a20182` demo seed without storage (KI-235; staging green again); `eb4ca38e` wipe @perf (KI-234); **`ccc43bc4` P3-14 fan-out tooling** (`seed --fanout`, `scripts/staging-fanout-run.sh`, RUNBOOK §37; security review APPROVE, 5 LOWs fixed; CI 48211045873 green, staging deploy 48214292349 green). **H-87 PASS** (live email NOT VERIFIED; `docs/evidence/H-87-verdict.md`). **P3-14 criteria:** D13 met; 6 axe met locally; 4 fan-out 10k: tooling on main, staging run needs the human + a freeze (after lane B's P2-16 S, SIGNALS 07:11); 1/3/8/10/11 staging/human; C-208 (H-67) now P5-11, not blocking (human 9 Dec). Claim P3-14; locks `src/proxy.ts`, `eslint.config.mjs`, `src/styles/molten.css` held (portal-shells snapshots released).
- **Next:** (1) CI 48292783501 on `1922bcf7` green → land `wip/P3-14-K` through the slot (`pnpm parallel slot take P3-14-K`, `git merge --no-ff`, closing progress lines, push main, `slot free`); red → fix first (KNOWN_ISSUES first). (2) Staging deploy of that main green → `pnpm parallel staging freeze "P3-14 staging criteria"`, tell the human "H-71: go" (HUMAN_TASKS H-71) for criteria 1/3/8/10; `test:live --require-all` beside it. (3) Demo 4 video (11); criterion 12 (C-301 row, `[P3 close]` FOLLOWUPS, TEMPORARY list); tick; P3 close (Claude signs off).
- **Half-done:** `wip/P3-14-K` HEAD `1922bcf7` pushed, not on main (CI 48292783501 running). `wip/P3-14` stays the claim branch (in main). Checkout `../moz-reward` on `wip/P3-14-K`; main worktree `../moz-main`.
- **Not yet tested:** NOT VERIFIED: CI 48292783501 on `1922bcf7`; the k6 claim flow against a real build (smoke.js syntax-checked only; first real run is H-71 on staging); live email, real-device push (H-67 → P5-11), H-65 (client demo), staging criteria 1/3/8/10 (H-71).
- **Human:** autopilot report seen 9 Dec. Branch deletions (any time, H-93-style) (landed): `wip/P3-14b`, `wip/P3-14-land`, `wip/P3-14-lh`, `wip/P3-14-crit`, `wip/H-87-fix`, `wip/P2-16-H87`, `wip/ci-webkit-shard`, `wip/fix-c119`, `wip/P3-14-hh`, `wip/land-2`, `wip/P3-14-fanout`, `wip/fix-seed-storage`, scratch `wip/dbg-wipe-perf`, `wip/dbg-c119-1`, `wip/dbg-happy-hour` (`wip/P3-14` HEAD `0f38be03` stays: claim branch, nothing unlanded).
- **Watch:** migrations 0116–0119 on main. Cross-lane: `progress/SIGNALS.md`.

### Lane B · Badshah
- **Last updated:** 2026-12-09 IST, Syedbadeshah76 (P2 closed)
- **Now:** **P2 closed 9 Dec** (merge `f939f886`, docs-only: no CI run (paths-ignore), branch HEAD `ebe2b393`; evidence `docs/evidence/P2-close.md`; Claude's sign-off). Gate = P2-16 (H-87, H-88 run 5, scheduled 48256400722), not re-run. Close review of `82c170ff`/`158a4b94`: APPROVE WITH FIXES (MEDIUM → C-43 criteria, LOW → FOLLOWUPS). H-95, H-96 done (H-96: "no new errors in Sentry"). C-136 removed (fixed on main `61ed3eed`). **P2-16 ticked 9 Dec** (C-35, C-48 closed on lane A's backup rows). NOT VERIFIED: `test:live` email, the first cron run on main (Fri 11 Dec), MOZREWARDS-E (C-124, FOLLOWUPS `[P3 close]`).
- **Next:** `pnpm parallel next` (lane B queue after the P2 close; P3-14 is lane A's; lane B's P3 items: P3-D close, P3 close when ready). FOLLOWUPS `[P3 close]` lines are lane B's close batch. Do NOT start P4 (human 8 Dec).
- **Human:** H-13 (real phones) + H-14 (demo notes to the client) for the P2 close; H-83 🟠 part 2 at each load run; H-87 🟢 ON HOLD.
- **Half-done:** nothing. Checkout `wip/P2-close` HEAD `ebe2b393` is fully on main (merge `f939f886`); delete it after main CI. Scratch `wip/dbg-P2-16-sched` for the human to delete (H-93). Demo 3 videos only on this laptop (`.artifacts/P2-16/demo/Demo3/`).
- **Not yet tested:** main CI for the merge `f939f886` (check before the next push); the first scheduled cron run on main (Fri 11 Dec 03:17 UTC; issue #3 closes when green).
- **Watch:** `.env.local` has `S3_PRIVATE_BUCKET` since 8 Dec 22:20 IST (H-56 part 1, KI-98). **Never symlink node_modules into a worktree** (KI-145). Lane A keeps adding migrations: rebase + `pnpm parallel:migrations` before landing. Clock: IST (+05:30), shell UTC. The VPS admin key `badeshah` is the Windows-side key, not WSL's (H-88).
- **Leftover:** old worktrees `../moz-dbg`, `../moz-dbg-G`; detached `../moz-prog-B` can be removed. `~/moz-main-B` repaired by Claude 8 Dec 22:05 IST (stale index = tree of `e28261fb`, no work; restore + ff to `46380320`). **Run `pnpm parallel` from `~/moz-main-B`, not from `wip/P2-16`** (164 behind main, pre-fix script; KI-304 recurrence).

## Status
- **Phase:** **P2 — Shop operations, onboarding, admin closed 9 Dec** (lane B; Claude signed off, `docs/evidence/P2-close.md`). **P3 in progress** (parallel; P3-14 hardening with lane A). P1 — Core loyalty **closed 27 Nov** (human; demo walkthrough H-55 and side-by-side H-54 with the human). PD closed 25 Nov. P0 closed 17 Nov (human).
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
1. Lane A: P3-11, then P3-12 (P3-09 landed 6 Dec).
2. Lane B: next per `pnpm parallel next` (queue after the P2 close; no P4 until the human says so).
3. Human any time: H-08b, H-56, H-45, H-53, H-38, H-51 (b).

## CARRIED (a task can't be ticked while a row targets it)
Rows that target P2–P5 live in `progress/CARRIED_LATER.md` (moved 23 Nov 2026, human-approved, to keep this file light): read it at every phase close and when a P2–P5 task starts, and move a phase's rows back here when that phase starts. The same rule applies there: a task can't be ticked while a row targets it.
| ID | From | To | Criterion | Proof |
|---|---|---|---|---|
| C-16 | B-CR-12 | passkey UI task | Passkey re-sign-in over a stale session | E2E |
| C-39 | P0-10 review | first P1 task that puts a menu, select or popover inside a Modal/SidePanel/BottomSheet | `Popover` portals to `<body>`, so inside a `showModal()` dialog it renders under the top layer and is inert: portal into the open dialog (or the top layer) and re-check placement | E2E: popover opened inside a modal is visible and clickable |
| C-301 | P2-13 security review MEDIUM 1 (offers half) | P3-C close | `offers_guard` sets `ended_at := now()` on live→ended and freezes `ended_at`/`removed_at` afterwards; narrow moz_worker's UPDATE on `offers` to the columns its jobs need (a backdated `ended_at` lets the retention purge delete claims, codes and private offers early) | integration: backdated `ended_at` refused |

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
