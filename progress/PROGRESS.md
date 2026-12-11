# PROGRESS — read this first every session

_Current state only, ≤ 120 lines. History goes to SESSION_LOG.md. AUDIT.md is frozen history (open items live here)._

## Baton
Baton: parallel mode (progress/PARALLEL.md): no baton while it's on; each lane's handoff is its block under **Lanes**

## Handoff note
_Parallel mode is on (PX-01, human 3 Dec 2026; `docs/plans/parallel-mode.md`): `/resume` reads **your lane block** below and `pnpm parallel status`; `/handoff` isn't used, every stop is a `/checkpoint` that updates only your block._

## Lanes
### Lane A · talha.syed
- **Last updated:** 2026-12-11 10:03 IST, talha.syed (checkpoint: autopilot off, human continues later)
- **Now:** **P4-01 done** (merge `61f00e6c`, CI 48678098135 green on `35f238ef`; evidence `docs/evidence/P4-01-criteria.md`). **P4-03** in progress on `wip/P4-03` HEAD `3b7870bc` (pushed): plan `7d14e0ff`, §9 design check `da9afa82` (8 MUST / 6 SHOULD / 4 LOW, build may start), B `a8598fa1` (migration 0126: reveal log without listing FK, hide toggle column, age refusals; `moz_reveal`/`moz_age`; CI 48687450737 green), C `21e875ce` (18+ confirmation: `src/lib/age.ts`, `confirmAdultAction`, audited admin read/clear, birth-month wording in PRODUCT/COMPLIANCE), D `3b7870bc` (`POST /api/market/reveal`: Redis day counters, limits, Turnstile `action=reveal`, open-before-commit + rollback, no-leak tests; 82/82 int+authz). DECISIONS "P4-03 step B/C/D". Rule added: CLAUDE.md "Lanes don't wait on each other" (`8ff39485`).
- **Next:** check CI 48714050358 on `3b7870bc` first (red → fix before the next push; `game-play.test` near UK midnight is lane B's KI-349). Then P4-03 step E (hide-number toggle: `setListingPhoneHiddenAction`, My listings switch, form checkbox, tests), F (screens: reveal button/sheet, age sheet + Me row neutral copy MUST 5/7/8, admin age row), G (E2E incl. Sentry breadcrumb test MUST 2, HTML/RSC no-number), H (gate:task, security-reviewer on the task diff, criteria walk, landing). Then P4-02, P4-04, P4-05, P4-A close. After lane B's P4-B close lands: regenerate the darwin `shell-customer-{390,1440}` pair on this Mac (SIGNALS Waiting-on 09:12).
- **Half-done:** P4-03 steps E–H. Worktrees: `../moz-reward` is on **main** now (the editor's folder; `../moz-main` removed 11 Dec so the editor shows main's PHASES/progress), `../moz-p4-03` (wip/P4-03, clean, pushed), `../moz-fix-ready` (remove once its branch is gone).
- **Not yet tested:** CI 48714050358 on `3b7870bc` (running at checkpoint). DB statement-timeout → 503 on the reveal route (coded, no test). NOT VERIFIED → CARRIED: C-214 (P4-02), C-216 + C-217 (P4-10; C-217 needs H-08b), C-218 (P4-04); C-215 is in P4-03 (step B). Every-spec 48686785345 on main red only on P1-15 celebrations @perf + P3-08 announcements (lane B owns, row 10:05). Unchanged: Sentry F until H-08b; live email; real devices (H-72, H-67 → P5-11); MOZREWARDS-E (H-73).
- **Human:** autopilot report "Decisions to review" + "Questions" (COMPLIANCE §2.6 rows from P4-03 step B; PRODUCT §3 birth year reworded); H-23 solicitor items (12-month under-18 lock, under-13 handling, reveal logs after seller erasure); branch deletions (`wip/P4-01` once main CI on the merge is green, plus the older list).
- **Watch:** No lane A locks. Times: `TZ=Asia/Kolkata date`, never guessed. Cross-lane: `progress/SIGNALS.md`; new rule: never wait on lane B, a red manual/nightly run doesn't block landing.

### Lane B · Badshah
- **Last updated:** 2026-12-11 09:40 IST, Syedbadeshah76 (autopilot run 2, started 09:07 IST; soft stop 12 Dec 09:00)
- **Now:** **P4-B close** in progress (claimed `7e8ce6c3`; Areas widened `26ad928f`). P4-06 (`bc777ebb`) and P4-07 (`e5eec3f6`) landed. Findings and batch plan in `docs/evidence/P4-B-close.md`. On `wip/P4-B-close` (rebased on main `26ad928f`): batch A, batch B `ebc30fbd`, the UK-midnight test fix `fdc3cfa6` (KI-349: day-bound game tests; lane A's row 05:54) — pushed, **CI 48708545196** running (int/unit/authz, @perf, parity green; E2E shards running). Batch B checked against its brief item by item: all met; evidence fixes `694972e3` (still stack drawn before the md-up shot; Wallet card at 320x720) and linux `shell-customer` baselines `98d74c0e` (lock held since 09:20 IST) — local until CI 48708545196 reports. A subagent is adding the close's FOLLOWUPS + C-310 → P5 on the branch and running the closing gate:task.
- **Next:** (1) CI 48708545196 green → push the branch, then a manual every-spec CI run on the final HEAD (`tests/e2e/support/occlusion.ts` changed: full 5-project E2E); (2) land via the slot (parallel.md D) once **main is green again** (lane A's every-spec run 48686785345 on `6d959185` is red on two intermittents, P1-15 celebrations @perf pixel7 and P3-08 announcements iphone14; signal 09:12 to lane A, unanswered); release the snapshots lock at landing and signal lane A for the darwin `shell-customer` pair (Waiting-on 09:12); (3) staging smoke inside `pnpm parallel staging freeze`, Sentry; (4) close commit: SESSION_LOG with "code-review done", HUMAN_TASKS review, tick P4-B, `pnpm docker:tidy`.
- **Human:** decide Demo 3 invoice-details seeding (doc only, recommended; or seed as the demo admin owner); delete the merged remote branch `wip/fu-B-p4idle` (Bash guard: branch deletion is the human's part). H-13 (real phones), H-14 (demo notes to the client); H-83 🟠 part 2 at each load run. Laptop C: drive: 11 GB free after the WSL restart 10 Dec 19:38 (Docker tidied the same day).
- **Half-done:** `wip/P4-B-close`: origin `fdc3cfa6` (CI 48708545196 running); local `98d74c0e` + the close-prep commit not yet pushed. Checkout `../moz-reward` on that branch. `wip/P4-06`, `wip/P4-07` merged (branch deletion is the human's part).
- **Not yet tested:** KI-349 fix: never run across a real UK midnight (unit tests of `tests/support/uk-clock.ts` + the logic; first live proof is a CI run after 00:00 UK). Batch B: WebKit/iPhone is CI 48708545196's evidence; the screens were compared by eye with DESIGN §6.1–6.2, not side by side with the Molten reference. P4-07: the pace limits come from the game geometry, not real-play recordings. P4-06: DevTools trace screenshot NOT VERIFIED (H-13).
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
| C-307 | P4-07 | P4-08 | Worker/admin path to void a cheater's scored game session (off the board) and decide bonus claw-back (P4-07 design check SHOULD 8) | integration |
| C-98 | P1-12 design check (LOW 13) | P4-08 | Fraud rule: a staff member approving another team member's (or the owner's) customer request is flagged for review | integration |
| C-101 | P1-12 design check (MEDIUM 4, SECURITY §12 "Alerts: fraud flags") | P4-08 | A new fraud flag raises a deduplicated `fraud.flag` ops alert (ids only) to both developers | integration: a flag → one alert row/email, dedup on repeats |
| C-102 | P1-12 design check (MEDIUM 1) | P4-08 | Same-device rule survives sign-out: hashed device signals (IP hash, browser name, fingerprint hash per COMPLIANCE §2.8) captured at sign-in and approval, kept 90 days, used instead of the 30-day session lookback; DPIA §A/§6 updated | integration: approver signs out of the customer's account before approving → still flagged |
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
