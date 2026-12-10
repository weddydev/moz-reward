# PROGRESS — read this first every session

_Current state only, ≤ 120 lines. History goes to SESSION_LOG.md. AUDIT.md is frozen history (open items live here)._

## Baton
Baton: parallel mode (progress/PARALLEL.md): no baton while it's on; each lane's handoff is its block under **Lanes**

## Handoff note
_Parallel mode is on (PX-01, human 3 Dec 2026; `docs/plans/parallel-mode.md`): `/resume` reads **your lane block** below and `pnpm parallel status`; `/handoff` isn't used, every stop is a `/checkpoint` that updates only your block._

## Lanes
### Lane A · talha.syed
- **Last updated:** 2026-12-10 10:45 IST, talha.syed (autopilot off by the human, 10:30: "stop before the close, checkpoint so the next session starts from here")
- **Now:** **P3-14 ready to land; then the P3 close (lane A, human 04:48).** `wip/P3-14-L` HEAD **`dab56c65`** pushed (on main `b3a5cfa2`; main moved since only by progress/docs). Done 10 Dec: local gate fixes (`21f194e0`), `/offers` 197.1 KB (`4147e7ce`), k6 claims script KI-236 (`624b046f`), shared `relay()` (`d0af3f8f`), close-review fixes L6 (`8de0ac1d` inbox dot HIGH, `d8cd033b` receipt sheet, `9ff58a50` mutation check), Demo 4 finding (`0308817f`), flakes: motion P0-10 (`2c76248e`, spec-repeat 48467798674 20/20), admin-shops KI-321 (`401738f5`, spec-repeat 48471353884 15/15), customers lists gated (`dab56c65`). Reviews: security APPROVE (+`0308817f` APPROVE), code + design APPROVE WITH FIXES (all fixed). Evidence draft `docs/evidence/P3-close.md` (placeholders: every-spec run, landing SHA, main CI, sign-off). **Local landing merge pre-gated:** branch `land/P3-14` = `6eecd80f` (merge of `origin/wip/P3-14-L` into main `5033bbed`, NOT pushed), `gate:task` PASS (unit 4432, int 6065, task E2E 151/0, parity 40), stamp `.artifacts/gate/pass/239a6f36….json` on this Mac.
- **Next:** (1) Read CI **48474085458** (branch, `dab56c65`) and every-spec **48474085726** (scheduled.yml suite=e2e, 5 projects): at 10:36 the every-spec run had one red job, E2E extras: `celebrations.spec:690` [P1-15] @perf chromium **97 ms** (> 65), passed on retry, slow runner (gauge 56.2 fps / p95 33.3, KI-70) → **Decision needed (human), FOLLOWUPS #266:** vault + celebrations @perf on slow CI runners: optimise the unlock frame / `showModal()` restyle, or a per-spec allowance (65 is the human's ceiling; not raised by Claude). (2) Main moved after `land/P3-14` was built (this checkpoint `41499692`, progress only), so `land/P3-14` is stale: `pnpm parallel slot take P3-14`; in `../moz-reward`: `git fetch && git branch -D land/P3-14 && git switch -c land/P3-14 origin/main && git merge --no-ff origin/wip/P3-14-L -m "merge: P3-14 Phase hardening (CI <48474085458> green on dab56c65)"`, then `git push origin land/P3-14:main` (the hook re-runs `gate:task`, ~30 min, and takes the CI verdict via `dab56c65`, a docs-only diff). (3) Closing progress commit: PHASES `[x] P3-14`, lane block, SESSION_LOG; cherry-pick `wip/P3-close-docs` `2c739e48` (FOLLOWUPS re-tag, criterion 12) onto main; `pnpm parallel done P3-14`; unlock the 4 portal-shells PNG locks. (4) **P3 close** (`/phase-complete`): fill `docs/evidence/P3-close.md` placeholders; main CI + staging deploy green; staging smoke + Sentry + demo seed; DoD walk; PHASES `[x]` P3 closed + DoD; sign-off; notify.
- **Half-done:** `wip/P3-14-L` `dab56c65` pushed; `wip/P3-close-docs` `2c739e48` pushed (apply after landing); `land/P3-14` `6eecd80f` local only (re-creatable). Uncommitted: none. Locks held by lane A: 4 `portal-shells` admin_owner baseline PNGs. `wip/P3-14` stays the claim branch. Checkout `../moz-reward` on `wip/P3-14-L`; main worktree `../moz-main`.
- **Not yet tested:** NOT VERIFIED: CI 48474085458 + every-spec 48474085726 on `dab56c65` (running at 10:45); main CI + staging deploy of the landing; k6 claims on staging (script fixed `624b046f`; local proof `.artifacts/P3-14/k6-claims-local/`); live email (no keys); real devices (H-72); MOZREWARDS-E (H-73).
- **Human:** autopilot report seen 9 Dec. Branch deletions (any time, H-93-style) (landed): `wip/P3-14b`, `wip/P3-14-land`, `wip/P3-14-lh`, `wip/P3-14-crit`, `wip/H-87-fix`, `wip/P2-16-H87`, `wip/ci-webkit-shard`, `wip/fix-c119`, `wip/P3-14-hh`, `wip/land-2`, `wip/P3-14-fanout`, `wip/fix-seed-storage`, scratch `wip/dbg-wipe-perf`, `wip/dbg-c119-1`, `wip/dbg-happy-hour` (`wip/P3-14` HEAD `0f38be03` stays: claim branch, nothing unlanded).
- **Watch:** migrations 0116–0119 on main. Cross-lane: `progress/SIGNALS.md`. Gitleaks flags a literal UUID after `key:` in tests as an API key: generate it (`randomUUID()`).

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
