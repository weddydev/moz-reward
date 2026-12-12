# PROGRESS — read this first every session

_Current state only, ≤ 120 lines. History goes to SESSION_LOG.md. AUDIT.md is frozen history (open items live here)._

## Baton
Baton: parallel mode (progress/PARALLEL.md): no baton while it's on; each lane's handoff is its block under **Lanes**

## Handoff note
_Parallel mode is on (PX-01, human 3 Dec 2026; `docs/plans/parallel-mode.md`): `/resume` reads **your lane block** below and `pnpm parallel status`; `/handoff` isn't used, every stop is a `/checkpoint` that updates only your block._

## Lanes
### Lane A · talha.syed
- **Last updated:** 2026-12-12 15:06 IST, talha.syed (in session; idle batches while P4-10 waits for P4-09)
- **Now:** two idle batches, P4-10 LOWs in lane A files only (no migrations, nothing in P4-09's Areas). (1) **`wip/fu-A-p410a` HEAD `cbd2907a`** (worktree `../moz-p4-04`): uploads suspended + quota outside the transaction, appeals open with the Market off (+ encoded Market paths closed, review L3), reveal timeout test, SLA tests, push loaders report non-chunk errors, VAPID APP_ENV guard + one env merge order, relay annotation, L4 note. gate:task P4-01 P4-04 PASS on `9d0a7897` (unit 4921, int 7520, e2e 48/0); security review PASS (3 LOWs fixed or already covered); CI 48955285042 on `04c9176c` green except the perf job (PD-09 confirmed flake; PD-08 wipe 90 ms in 1/5 confirm runs): spec-repeat ×10 on CI: branch 48958168649 10/10, main 48958171981 10/10 (contention, KI-234 note on (2)); CI 48958562131 on `cbd2907a` running (NOT VERIFIED). (2) **`wip/fu-A-p410b` HEAD `ab39290d` pushed + local `e433560f` (KI-234 note, push after CI 48958041996 reports)** (worktree `../moz-fu-A-b`, from main `e608cb63`): P4-A close design D6–D21 + QA Q3–Q10 + C1 held buttons; unit 217/217, moderation int 22/22, E2E 18/18 (moderation, marketplace, -sell, -reveal, -legal; chromium), screenshots 320/390/1440 inspected; CI running (NOT VERIFIED); needs gate:task after (1) lands and a rebase (the `uploads.ts` copy "Marketplace" → "Market" goes in then).
- **Next:** land `fu-A-p410a`; then a second idle batch (P4-A close design D6–D21 + QA Q3–Q10 Market polish, one batch) and the demo listing photos for the P4-10 seed, while P4-09 is open. P4-10 itself once P4-09 lands (FOLLOWUPS still owned by P4-10 after the batches: celebrations spark count, export limit, stale-tab Profile save, customer search, review-draft age, weekly-owner-email order, moderation-notice narrowing, appeal notice reason, S4/S2/S5, P3-D design LOWs, resync watermark, cdn Cache-Control with C-217).
- **Half-done:** the two batches above (land (1) through the slot when its CI is green and the wipe question is answered; then rebase (2), gate, land). Worktrees: `../moz-reward` (main), `../moz-p4-04` (`wip/fu-A-p410a`), `../moz-fu-A-b` (`wip/fu-A-p410b`), `../moz-fix-ready` (remove once its branch is gone).
- **Not yet tested:** 0130's backfill on staging data (integration test runs the migration's block; staging has it applied at the next Deploy); the P4-05 startup check inside a real production boot; P4-04's overview tile in E2E.
- **Human:** autopilot report "Decisions to review" + "Questions" (COMPLIANCE §2.6 rows from P4-03/P4-04; PRODUCT §3 birth year reworded); H-74/H-75/H-77 drafts to solicitor/client; H-65 review help switch on staging; H-23 solicitor items; branch deletions (`wip/P4-01`, `wip/A-darwin-shell`, `wip/P4-03`, `wip/P4-02`, `wip/P4-04`, `wip/P4-05`, `wip/P4-A-close` after main's CI, plus the older list).
- **Watch:** Times: `TZ=Asia/Kolkata date`, never guessed. Cross-lane: `progress/SIGNALS.md` (row to lane B: 0130 is on main, renumber P4-09's 0130/0131 after the rebase); never wait on lane B, a red manual/nightly run doesn't block landing.

### Lane B · Badshah
- **Last updated:** 2026-12-12 13:21 IST, Syedbadeshah76 (autopilot run 3 from 11:18 after `/clear` + `/resume` + `/autopilot`; human: continue past the soft stop; usage limits 13:40–15:00, ~19:30–20:00, ~23:00–01:00, ~09:20–11:10 IST; restart timer set for 16:17 IST)
- **Now:** **P4-08 Fraud monitor landed** 12 Dec (merge `1b8508ff`, CI 48882428551 green on `732b36af`; gate:task P4-08 PASS: unit 4824, int 7162, e2e 21/0; security review PASS + delta review PASS, 10 LOWs in FOLLOWUPS (L1/L3 + delta to P4-09); migrations 0127/0128 + concurrent/0127_*). Staging latency p95 carried as C-312 to the P4-C close (needs the human's `ssh-add`, H-97). P4-B closed 11 Dec (merge `ff238dd2`).
- **Next:** **P4-09** claimed 12 Dec 06:14 (P4-04 landed `a19cd41a`): step A `ba96616f` pushed (plan `docs/plans/p4-09.md` + 10 task-start decisions in DECISIONS, brief's Tests line sharpened; docs-only so no CI) in `../moz-P4-09` (`wip/P4-09`); A2 `52170e40` (security design check folded in: 7 MUST incl. invite-accept lock order, `moz_account_block` read grant, `'team'` BlockOutcome, keyset paging, crash recovery, retired chips (COMPLIANCE §1), link-like text refused; 6 SHOULD, 5 NOTE); step B `f9185175` (migration 0130: `admin_block_user` takes the invite-accept advisory lock + returns `'team'`; FOLLOWUPS L1–L4) + step C (chip + banner-text keys, retired chips, consumers) rebased on main and pushed: `wip/P4-09` `0c518244` (steps A–E: plan, block lock order 0130, chip/banner keys, broadcasts data model 0131, save services; CI 48919444039 green on A–C, CI 48926516594 green on D–E; Semgrep bidi fix KI-355); step F `728cdc1c` pushed (editor cards, moderator read-only, conflict reload, E2E chip spec 10/10 on 5 projects; CI 48940393678 running, NOT VERIFIED; "12 live listings" disabled remove has component-test evidence only); CI 48940393678 on `728cdc1c` red only on the perf job's confirm-flakes (`[P1-15]` celebration long task 76/77 ms > 74 on pixel7, gauge healthy: KI-70 sighting, re-run by the next push); step G `dc4fa6e9` pushed (broadcast server: type, PLAN_MATRIX, step-up `broadcastHash`, `linkLike`, paused flag, create/cancel/paged send, jobs, audit; unit 4995, targeted int 47/47, authz 77/77; DECISIONS "P4-09 step G"); CI 48943881855 on `dc4fa6e9`: perf green, red on `worker-process.test.ts` (KI-352 recurrence: handlers imported auth via `services/broadcasts.ts`; fixed in step H by `services/broadcast-send.ts` + static test); step H `c251c8fe` pushed (composer + preview = `BroadcastBanner`, list + cancel, dashboard banner, hooks `broadcast-deliver`/`broadcasts-drop`, test-only `testWorkerTransaction` in `repos/_base.ts` (APP_ENV=test only: security review in step I must cover it); unit 21/21, E2E `broadcasts.spec` 10/10 on 5 projects, screenshots 320/390/1440 inspected; LOW: `dashboard.spec` P2-01 timed out once on iphone14 under 5-project load, passed alone); **`wip/P4-09` HEAD `c251c8fe`**, CI 48948956561 queued (NOT VERIFIED); step I (RUNBOOK, MAP, rebase + `parallel:migrations`, gate:task, security review, criteria walk, landing) next. The branch also touches files outside the claim's Areas (step B's FOLLOWUPS: `src/server/{repos,services}/admin-customers.ts`, `src/server/repos/dsar.ts`, `src/lib/audit-catalog.ts`, `OfferEditor.tsx` + shop offers pages, `shops/[id]/page.tsx`, `infra/backup/checks.sql`; lane A holds no claim; rebase onto main (P4-05) before landing, DECISIONS/KNOWN_ISSUES keep both sides). Then the P4-C close (C-312 staging p95 there).
- **Human:** decide Demo 3 invoice-details seeding (doc only, recommended; or seed as the demo admin owner); delete the merged remote branch `wip/fu-B-p4idle` (Bash guard: branch deletion is the human's part). H-13 (real phones), H-14 (demo notes to the client); H-83 🟠 part 2 at each load run. Laptop C: drive: 11 GB free after the WSL restart 10 Dec 19:38 (Docker tidied the same day).
- **Half-done:** idle batch `fu-B-p408` landed (merge `34c7506b`, main CI 48915665123 green, CI 48912447416 green on `dc8b499a`): P4-08 security LOWs (MFA-gated sign-in signal, customer-only suspend, probe-award guards + decline) + `fraud-monitor.ts` branch coverage 77 → 97%; security review PASS (4 LOWs → P4-09 step B, done locally); P4-08 on main (`1b8508ff`), main CI 48887662778 green after a KI-70 perf rerun, staging Deploy 48893873817 green. Merged, to delete (human): `wip/P4-08` (after main's CI), `wip/P4-B-close`, `wip/fu-B-ann`, `wip/dbg-B-ann` (+ worktree `../moz-dbg-B-ann`), `wip/P4-06`, `wip/P4-07`, `wip/fu-B-p4idle`.
- **Not yet tested:** KI-349 fix: never run across a real UK midnight (unit tests of `tests/support/uk-clock.ts` + the logic; first live proof is a CI run after 00:00 UK). P4-08: `fraud:latency --make-awards` not yet run end to end on staging (C-312, H-97); WSL clock steps backwards under load (KI-302: `wsl --shutdown` on the host clears it). Batch B: WebKit/iPhone is CI 48708545196's evidence; the screens were compared by eye with DESIGN §6.1–6.2, not side by side with the Molten reference. P4-07: the pace limits come from the game geometry, not real-play recordings. P4-06: DevTools trace screenshot NOT VERIFIED (H-13).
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
