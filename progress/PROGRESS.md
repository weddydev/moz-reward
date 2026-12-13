# PROGRESS — read this first every session

_Current state only, ≤ 120 lines. History goes to SESSION_LOG.md. AUDIT.md is frozen history (open items live here)._

## Baton
Baton: parallel mode (progress/PARALLEL.md): no baton while it's on; each lane's handoff is its block under **Lanes**

## Handoff note
_Parallel mode is on (PX-01, human 3 Dec 2026; `docs/plans/parallel-mode.md`): `/resume` reads **your lane block** below and `pnpm parallel status`; `/handoff` isn't used, every stop is a `/checkpoint` that updates only your block._

## Lanes
### Lane A · talha.syed
- **Last updated:** 2026-12-13 07:26 IST, talha.syed (autopilot: fix-qa-1212-5 landed)
- **Now:** **fix-qa-1212 groups 1–5 all landed**; main green. Group 5 `fix-qa-1212-5`: merge `c7667145` (CI 49051141237 green on `3f34e5eb`, rebased on `ed15e89e`, FOLLOWUPS-only conflict, no code touched by the rebase; gate:task PASS on `85e84e30`: unit 5128/0, int 7827/0, e2e 75/0, perf 6/0): shop entry no longer pays a long task for `new AudioContext` (first context built with no output device, switched on first play; a refused switch builds the plain context), eager loading for the first-screen offer photos, sound spec fixes; no migrations. Group 3: merge `f4597687`; group 4: `74f8cec6`; group 2: `182bbd27`; group 1: `4200c6bf` (12 Dec). Main CI on `c7667145` not yet read.
- **Next:** (1) P4-10, in progress on `wip/P4-10` in `../moz-P4-10`: step A1 part 2 (L131 fold search) building; plan `docs/plans/p4-10-steps.md`. (2) Staging smoke of the fix-qa groups 1–5 once a Deploy succeeds (Deploy 49041797595 failed on an ssh timeout at 05:17; login pasted in chat only). (3) Then the P4 close, then P5. Soft stop 12:00 IST this session (human).
- **Half-done:** P4-10 on `wip/P4-10` (`../moz-P4-10`, step A1 part 2). Worktrees to remove: `../moz-fix-qa` (group 1), `../moz-fu-A-b` (group 2), `../moz-fix-qa-4` (group 4), `../moz-fix-qa-3` (group 3) and `../moz-fix-qa-5` (group 5), each after main CI on its merge is green.
- **Not yet tested:** main CI on merges `f4597687` and `c7667145` and their Deploy; groups 1–5 on staging (staging still on `4d67ab91`: groups 1, 2, 4). Older: 0130 backfill on staging data; P4-05 startup check in a real production boot; P4-04 overview tile E2E.
- **Human:** H-78 (P4-10 staging steps: `ssh-add`, staging basic-auth + admin cookie in chat, Cloudflare skip rule) and H-79 (P4-10 A3 sent-offers screen or re-decide). The staging basic-auth login you pasted in chat (12 Dec) is used only in that chat, never written to a file: keep it in the password manager. Delete remote scratch branches `wip/dbg-fixqa1212-1` and `wip/dbg-fixqa1212-2` (the Bash guard refuses that for Claude). Delete merged branches `wip/fu-A-p410a`, `wip/fu-A-p410b`, `wip/fix-qa-1212-storage`, `wip/fix-qa-1212-3`, `wip/fix-qa-1212-5`; autopilot report "Decisions to review" + "Questions"; H-74/H-75/H-77 drafts to solicitor/client; H-65 review help switch on staging; H-23 solicitor items; older branch deletions (`wip/P4-01`, `wip/A-darwin-shell`, `wip/P4-03`, `wip/P4-02`, `wip/P4-04`, `wip/P4-05`, `wip/P4-A-close`).
- **Watch:** Times: `TZ=Asia/Kolkata date`, never guessed. Cross-lane: `progress/SIGNALS.md` (20:06 asked lane B to push `wip/P4-C-close`); never wait on lane B. Don't push (pre-push `pnpm check`) while a gate's int or E2E step runs on this laptop.

### Lane B · Badshah
- **Last updated:** 2026-12-13 09:50 IST, Syedbadeshah76 (H-97 key loaded; host smoke PASS; C-312 blocked by KI-357; fix `wip/fix-seed-reset` `157f0463` pushed, CI 49064523442 running)
- **Now:** **fix-seed-reset** (idle item, KI-357): the staging demo reset (`moz-seed-reset`) failed at "delete from users" because `nfc_tag_batches_guard` refused the `created_by` FK's SET NULL (staging has tag batches since H-08b). Migration **0136** lets exactly that FK action through; `cli/fraud-latency.mjs` is now a staging-only bundle (RUNBOOK §38 could never run `pnpm fraud:latency` in the image). Branch `wip/fix-seed-reset` HEAD `157f0463`, gate:task P2-16 PASS (unit 5154, int 7846, build, SAST, e2e 4/0), CI 49064523442 running. P4-C host smoke PASS 13 Dec 08:45 IST (health 200 ×3; admin/shop routes 401 at the gate; `/api/test/*` 404 inside the app; 136 migrations incl. 0131/0132; `broadcasts-send` sweep every minute; fraud-device sweep running; worker 0 errors in 40 min).
- **Next:** (1) CI 49064523442 green → land fix-seed-reset (`pnpm parallel slot take fix-seed-reset`, merge `--no-ff` in `~/moz-main-B`, `pnpm parallel done fix-seed-reset`); if lane A's P4-10 migration lands first: rebase + `pnpm parallel:migrations` + fresh CI. (2) After its Deploy (0136 applied): ssh agent at `SSH_AUTH_SOCK=~/.ssh/moz-agent.sock` (human started it 13 Dec 08:40; if gone, H-97 again), `pnpm parallel staging freeze "C-312"`, `sudo systemctl start moz-seed-reset` (journal ends `seed-reset staging: done`; restores the demo staff limit 200 and the demo files the failed reset removed), then `sudo docker exec moz-staging-worker-1 node cli/fraud-latency.mjs --make-awards 20` (result line → SESSION_LOG), `staging open`. (3) P4-C close commit (PHASES tick, CARRIED_LATER C-312 closed, FOLLOWUPS, HUMAN_TASKS H-97 done, `pnpm parallel done "P4-C close"`). Sentry glance + staging screens asked of the human (13 Dec 09:10).
- **Human:** **H-97** (`ssh-add`; unblocks the P4-C close). Decide Demo 3 invoice-details seeding (doc only, recommended). Delete merged remote branches `wip/P4-C-close`, `wip/fu-B-p4c`, `wip/fu-B-steward`, `wip/fu-B-p4idle`, `wip/P4-08`, `wip/P4-B-close`, `wip/fu-B-ann`, `wip/dbg-B-ann`, `wip/P4-06`, `wip/P4-07`, `wip/P4-09`, and worktrees `../moz-P4-C-close`, `../moz-fu-B-p4c`, `../moz-fu-B-steward`. H-13, H-14; H-83 🟠 part 2 at each load run.
- **Half-done:** `wip/fix-seed-reset` `157f0463` (complete, gate PASS; awaiting CI then landing). P4-C close: only C-312 + Sentry left.
- **Not yet tested:** CI 49064523442 on `157f0463`. C-312 (after the fix lands + demo reset). Sentry glance for P4-C (human). Staging demo photos/receipts/kits missing since the failed reset at 08:39 IST (C-99 removes files first) until the reset re-runs. Real iOS for the P4-C screens (H-13). KI-349 across a real UK midnight.
- **Watch:** `.env.local` has `S3_PRIVATE_BUCKET` since 8 Dec 22:20 IST (H-56 part 1, KI-98). **Never symlink node_modules into a worktree** (KI-145). Lane A keeps adding migrations: rebase + `pnpm parallel:migrations` before landing. Clock: IST (+05:30), shell UTC. The VPS admin key `badeshah` is the Windows-side key, not WSL's (H-88).
- **Leftover:** detached worktree `../moz-gate-P2-16` (two untracked H-87 scratch configs; human removes with `--force`). `../moz-dbg`, `../moz-dbg-G`, `../moz-prog-B`, `../moz-h87` removed by the human 10 Dec. **Run `pnpm parallel` from `~/moz-main-B`.**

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
| C-100 | P1-12 (receipt PDFs, private bucket) | P4-10 (moved from P2-16 (P1-18 fast close, human 27 Nov), 8 Dec: its human task is after the P3 close, human) | After H-08b: a receipt PDF downloads on staging from both routes; an anonymous GET of the private bucket and of the `cdn.` host's `receipts/` path is not 200 | curl on staging + SESSION_LOG |
| C-127 | P2-05 security review M2 (1 Dec) | P4-10 (moved from P2-16 (from the P2-A close, human 2 Dec; with C-100, after H-08b), 8 Dec: its human task is after the P3 close, human) | `incoming/` expiry lifecycle (~2 days) applied to the R2 private bucket (`infra/storage/` rule; code part landed on main 2 Dec `9c9fca6`: delete on reject and `scope_mismatch`, MinIO twin) | R2 lifecycle rule read back (`aws s3api get-bucket-lifecycle-configuration`) + SESSION_LOG |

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
