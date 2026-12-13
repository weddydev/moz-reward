# PROGRESS — read this first every session

_Current state only, ≤ 120 lines. History goes to SESSION_LOG.md. AUDIT.md is frozen history (open items live here)._

## Baton
Baton: parallel mode (progress/PARALLEL.md): no baton while it's on; each lane's handoff is its block under **Lanes**

## Handoff note
_Parallel mode is on (PX-01, human 3 Dec 2026; `docs/plans/parallel-mode.md`): `/resume` reads **your lane block** below and `pnpm parallel status`; `/handoff` isn't used, every stop is a `/checkpoint` that updates only your block._

## Lanes
### Lane A · talha.syed
- **Last updated:** 2026-12-13 14:20 IST, talha.syed (checkpoint mid-P4-10, human asked to stop: A1, A2, C done; A4 written, its int tests not run)
- **Now:** **P4-10 on `wip/P4-10` HEAD `580a1ff9`** (pushed; worktree `../moz-P4-10`; gate:task P4-10 P2-03 PASS on it 14:10) **+ stacked `wip/P4-10-a4` HEAD `db54bf5d`** on top (pushed; worktree `../moz-P4-10-a4`, `.env.local` linked per KI-128; plan `docs/plans/p4-10-steps.md`; claimed, areas widened 14:20; lane A holds the `src/styles/molten.css` lock). A4: L302 resync watermark, L336/L349/L340 appeal notice, L342 offer report visibility, L357 retry CSRF, L358 discard recount, L356 accepted risk (DECISIONS 13 Dec "P4-10 step A4"). Done before: A1, A2 `68d08072`, KI-253, C `ea95eb84`, plan-states/offers-prompt waits.
- **Next:** (1) Lane B landed P4-C close (main `43325fb1`, no migration, SIGNALS 14:05): CI 49084276044 on 580a1ff9 is green (merge-steward 14:25); CI 49088902101 on db54bf5d was running (the rebase replaces it). Then `git -C ../moz-P4-10 merge --ff-only wip/P4-10-a4`, `git rebase origin/main` there (steward: only FOLLOWUPS conflicts, append-only at the end: keep the branch block then main's 3 lines; DECISIONS/KNOWN_ISSUES auto-merge; no migration clash), `pnpm parallel:migrations` if needed, push `wip/P4-10` with `--force-with-lease`, delete `wip/P4-10-a4` + its worktree. (2) In `../moz-P4-10`: `pnpm vitest run --project int tests/integration/{listing-uploads,moderation,receipt-download,system-discard-like}.test.ts` + `--project authz tests/authz/system-discard-like.authz.test.ts`; fix (test first); `security-reviewer` on the A4 commit. (3) B, D1, D2, E, F; G needs the marketplace J9 Mac-WebKit focus line fixed first (FOLLOWUPS). H–J need H-78. Unlock molten.css when P4-10 lands (or `pnpm parallel unlock src/styles/molten.css` once no more edits).
- **Half-done:** A4 code + tests committed, but the 5 test files above have not run; security-reviewer on A4 not run. A3 held on H-79 (NOT VERIFIED, awaiting human). Worktrees to remove: `../moz-fix-ready`, `../moz-p4-04` (old branches).
- **Not yet tested:** CI on db54bf5d (580a1ff9's is green); A4's int/authz tests; host-WebKit `marketplace.spec` J9 toBeFocused fails on main too (FOLLOWUPS step G); staging checks (unaccent in the staging image, `show_trgm('王小明')`), staging smoke of fix-qa groups 1–5 (needs the human's staging login, NOT VERIFIED (awaiting human)); the other Settings cards have no hydration gate (FOLLOWUPS). Older: 0130 backfill on staging; P4-05 startup check in a real production boot; P4-04 overview tile E2E.
- **Human:** H-78 (staging access for P4-10 steps H, I, J: `ssh-add`, staging basic-auth + admin cookie in chat, Cloudflare skip rule), H-79 (private-offers decision). Review DECISIONS 13 Dec "P4-10 step A4" item 4 (L356 accepted as a risk, not fixed). Staging login: keep it in the password manager, paste in chat next session (never written to a file). Delete remote branches `wip/fix-qa-1212-{1..5,storage}`, `wip/dbg-fixqa1212-{1,2}`, `wip/dbg-P4-10-1`, `wip/fu-A-p410{a,b}`, `wip/P4-0{1..5}`, `wip/P4-A-close`, `wip/A-darwin-shell` (the Bash guard refuses it for Claude). Autopilot report Decisions/Questions; H-74/H-75/H-77 drafts; H-65; H-23. Lane A's H-range (H-60–79) is used up: new human tasks need a range decision.
- **Watch:** Times: `TZ=Asia/Kolkata date`, never guessed. `pnpm parallel claim` refuses ad-hoc items (FOLLOWUPS; fix-qa-1212-5's row was added by hand). Cross-lane: `progress/SIGNALS.md`; never wait on lane B. Don't push (pre-push `pnpm check`) while a gate's int or E2E step runs on this laptop.

### Lane B · Badshah
- **Last updated:** 2026-12-13 14:05 IST, Syedbadeshah76 (C-312 fix landed `43325fb1`; Deploy, then the staging re-run)
- **Now:** **P4-C close, C-312.** Staging demo reset ran 12:10 IST (`seed-reset staging: done`; demo files back). Probe run 1 (`a32de57b`): 20/20, p50 57.8 s, **p95 78.6 s FAIL**. Cause (KI-358): `readAwardParties` scanned all 300k ledger rows under RLS (`pr.id::text || ':earn'` not leakproof), 3.3 s each, 4 at a time. Fix + tests on `wip/P4-C-close`, **pushed HEAD `601555f0`** (on main `6a87cdbb`; `b496fcbe` fix, `cc05b2f6` review fixes, `601555f0` KI-359 note; code-reviewer APPROVE WITH FIXES, MEDs fixed); scale test PASS 50k/500k (fails with the fix reverted). **Landed** as merge `43325fb1` (CI 49084559069 green on `601555f0`; local gates FAIL only on load-family timing tests that pass alone: KI-359, KI-302). Main CI + Deploy for `43325fb1` running (NOT VERIFIED).
- **Next:** (1) Main CI for the merge green, Deploy success (KI-252: re-run once). (2) After the Deploy: `staging freeze`, `sudo systemctl start moz-seed-reset` (24 probe awards today hit the daily cap otherwise), `node cli/fraud-latency.mjs --make-awards 20` → p95 < 60 s expected, `staging open`. (3) P4-C close commit (PHASES tick, CARRIED_LATER C-312 closed, HUMAN_TASKS H-97 done, `pnpm parallel done "P4-C close"`). Sentry glance + staging screens still asked of the human.
- **Human:** **H-97** (`ssh-add`; unblocks the P4-C close). Decide Demo 3 invoice-details seeding (doc only, recommended). Delete merged remote branches `wip/P4-C-close`, `wip/fu-B-p4c`, `wip/fu-B-steward`, `wip/fu-B-p4idle`, `wip/P4-08`, `wip/P4-B-close`, `wip/fu-B-ann`, `wip/dbg-B-ann`, `wip/P4-06`, `wip/P4-07`, `wip/P4-09`, and worktrees `../moz-P4-C-close`, `../moz-fu-B-p4c`, `../moz-fu-B-steward`. H-13, H-14; H-83 🟠 part 2 at each load run.
- **Half-done:** P4-C close: C-312 fix on main (`43325fb1`); the staging re-run and the close commit are left. Slot released after this push. Then the staging re-run and the close commit.
- **Not yet tested:** main CI + Deploy for `ad344f5b` (0136 on staging). C-312. Sentry glance for P4-C (human). Staging demo photos/receipts/kits missing since the failed reset at 08:39 IST until the reset re-runs. Real iOS for the P4-C screens (H-13). KI-349 across a real UK midnight.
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
