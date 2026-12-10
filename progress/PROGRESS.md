# PROGRESS — read this first every session

_Current state only, ≤ 120 lines. History goes to SESSION_LOG.md. AUDIT.md is frozen history (open items live here)._

## Baton
Baton: parallel mode (progress/PARALLEL.md): no baton while it's on; each lane's handoff is its block under **Lanes**

## Handoff note
_Parallel mode is on (PX-01, human 3 Dec 2026; `docs/plans/parallel-mode.md`): `/resume` reads **your lane block** below and `pnpm parallel status`; `/handoff` isn't used, every stop is a `/checkpoint` that updates only your block._

## Lanes
### Lane A · talha.syed
- **Last updated:** 2026-12-11 01:18 IST, talha.syed (autopilot run since 21:33 10 Dec; restart timer 04:35; soft stop 09:30)
- **Now:** **P4-01** steps A (`5ce0099a`) and B (`925d847e`) on `wip/P4-01`. Step B: migration 0121 (listings, listing_photos, listing_reveals, user_blocks, marketplace_sellers; listings_guard, listing_admit definer, photo guard, block cap, app_blocked_between, RLS, uploads owner + guard) + 0122 VALIDATE + concurrent index; storage keys for nullable shop; content-settings read API + seed repair; `marketplace` flag forced off in production. DECISIONS 10 Dec "P4-01 step B".
- **Next:** P4-01 step H: H1 (near-me tie order newest-first in 0123, rebase, `gate:task`, criteria walk → `docs/evidence/P4-01-criteria.md`) by an autopilot subagent, and `security-reviewer` on the full task diff in parallel (P4-01 is 🔒 in its brief). Then fix BLOCK/HIGH (test first), darwin shell-customer baselines (lock), land through the slot (second lander vs P4-07 renumbers 0121–0124), tick, checkpoint.
- **Half-done:** P4-01 steps H. Checkout `../moz-reward` on `wip/P4-01` HEAD `18d3ea59` (pushed): A `e6941e93`, B `d91ea43a` (rebased onto `f835822f`; flags.ts keeps both), B fix `5fcfbb33` (KI-120 roles), step C `b9d2afc3`, CI fix `b6682d58` (KI-239), `aceee89d` (shop upload route refuses `listing`; CI 48596376494 green), step D `50911291` (listing service + actions; CI 48603145016 red only on parity apt KI-204), step E `b0bb9082` (reads, blocks, Me entry, migration 0123; CI 48611268877 green), step F `39253ac0` (erasure trigger 0124, retention rules, export with photo files; KI-240; CI 48617253788 green), step G1 `1e20ef6b` (Market home, listing page, seller profile, Report/Block, flag gate in the customer layout; CI red on desktop1440 = KI-206 rail hover, fixed in tests), step G2 `44ca8f92` (sell form, My listings, owner photo preview, J9 spec) + `18d3ea59` (KI-206 `parkPointer`); CI 48632219200 running) (48589441790 on 5fcfbb33 red = KI-239, fixed). Main worktree `../moz-main`; `../moz-fix-ready` to remove once its branch is gone.
- **Not yet tested:** CI on `925d847e` (running); full `test:int` not run on step B (only db-foundation, rls, listings-db, content-settings, uploads, offer-banners, receipt-photo, erasure: 157 passed); `pnpm check` pieces all green (unit 4492). Lane watcher / merge-steward not run at this checkpoint (human stopped for usage limit): run both at the next `/resume`. KI-238 on staging at the next deploy's C-38. NOT VALIDATED (unchanged): Sentry F until H-08b; k6 claims on staging (KI-236); live email; real devices (H-72, H-67 → P5-11); MOZREWARDS-E (H-73); P4-01 staging photo check needs H-08b.
- **Human:** P4 way of working; branch deletions (H-93-style): `wip/P3-close-sound`, `wip/P3-close-docs`, `wip/P3-14-L`, `wip/P4-brief`, `wip/PX-03`, `wip/fix-ready-ratelimit` (after main CI is green) and the SESSION_LOG 11:30 list.
- **Watch:** No lane A locks. Claim: P4-01 (`fd689d4`). `flags.ts` gets `marketplace` (P4-06 adds `game_paused`: second lander merges). Times: `TZ=Asia/Kolkata date`, never guessed. confirmed flakes `vault.spec` pour edge cases (iphone14) → FOLLOWUPS, owner P4-A close. Cross-lane: `progress/SIGNALS.md`.

### Lane B · Badshah
- **Last updated:** 2026-12-11 00:49 IST, Syedbadeshah76 (P4-07 step E pushed, step F next; autopilot)
- **Now:** **P4-07** Leaderboards, game rewards, anti-cheat (security-relevant) on `wip/P4-07`, pushed HEAD `92709691` (step E: start screen with weekly rank (C-306) + plays left, game-over reward line + "Next game", `/game/leaderboard` with opt-in, offline practice + kept-score flush; E2E game-rewards 12/0 + game.spec 25/0 on 3 projects; Lighthouse game 189.8 KB (judgment zone); screenshots 320/390/1440 inspected; CI pending. Step D: step D: 5 actions, `game:reward-pay` worker with pay-time re-checks incl. C-143/MUST 3/replay, `fraud:game-flag` one per player per UK day, generic `unverified` answer, SECURITY §6 rate-limit rows, `pending.ts`, static free-to-play test; int 381 passed on 20 suites, `pnpm check` 4558; CI 48617171277 running; step C CI 48608116833 green). Step A: plan `docs/plans/p4-07.md` (`91485010`); security design check 21:10 IST approved once MUST 1–3 are in (folded in `1759dfa8`, SHOULD/LOW placed in steps C–F). Step B `636b692c`: pure rules (`replayGame`, `validatePlay`, rewards, board names/ranks/weeks), engine bar position from time since spawn, client drop times; also fixed a P4-06 bug (games could not end; overlap < 3 units now ends it; report "Decisions to review"). `pnpm check` 4551 passed. P4-06 landed earlier as `bc777ebb` (C-63 closed).
- **Next:** P4-07 step F (Loyalty page reward-settings card: owner only, plan lock, audit; DSAR game category view; privacy-notice + ROPA lines for the board (SHOULD 12); MAP; settings E2E + screenshots 320/1440), then G (gate:task, `security-reviewer` on the whole task diff, criteria + CARRIED walk, rebase + `pnpm parallel:migrations` if P4-01 lands first, landing). Check CI on `92709691` before the next push.
- **Human:** decide Demo 3 invoice-details seeding (doc only, recommended; or seed as the demo admin owner); delete the merged remote branch `wip/fu-B-p4idle` (Bash guard: branch deletion is the human's part). H-13 (real phones), H-14 (demo notes to the client); H-83 🟠 part 2 at each load run. Laptop C: drive: 11 GB free after the WSL restart 10 Dec 19:38 (Docker tidied the same day).
- **Half-done:** step F next on `wip/P4-07` (`92709691` pushed, tree clean). Main worktree `../moz-main-B`. `wip/P4-06` merged (branch deletion is the human's part).
- **Not yet tested:** P4-07: the pace limits (150 ms a bar, 5 drops in 600 ms) come from the game geometry, not from recordings of real play; P4-06 E2E specs against the step B engine change rest on CI 48595954030. P4-06: DevTools performance-trace screenshot NOT VERIFIED (the `@perf` numbers stand in; device recording needs H-13).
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
| C-306 | P4-06 | P4-07 | Start screen shows the player's weekly rank (P4-06 Build line; deferred by DECISIONS 10 Dec "P4-06 Stack the Gold: what the game does before P4-07") | E2E |
| C-307 | P4-07 | P4-08 | Worker/admin path to void a cheater's scored game session (off the board) and decide bonus claw-back (P4-07 design check SHOULD 8) | integration |
| C-98 | P1-12 design check (LOW 13) | P4-08 | Fraud rule: a staff member approving another team member's (or the owner's) customer request is flagged for review | integration |
| C-101 | P1-12 design check (MEDIUM 4, SECURITY §12 "Alerts: fraud flags") | P4-08 | A new fraud flag raises a deduplicated `fraud.flag` ops alert (ids only) to both developers | integration: a flag → one alert row/email, dedup on repeats |
| C-102 | P1-12 design check (MEDIUM 1) | P4-08 | Same-device rule survives sign-out: hashed device signals (IP hash, browser name, fingerprint hash per COMPLIANCE §2.8) captured at sign-in and approval, kept 90 days, used instead of the 30-day session lookback; DPIA §A/§6 updated | integration: approver signs out of the customer's account before approving → still flagged |
| C-100 | P1-12 (receipt PDFs, private bucket) | P4-10 (moved from P2-16 (P1-18 fast close, human 27 Nov), 8 Dec: its human task is after the P3 close, human) | After H-08b: a receipt PDF downloads on staging from both routes; an anonymous GET of the private bucket and of the `cdn.` host's `receipts/` path is not 200 | curl on staging + SESSION_LOG |
| C-127 | P2-05 security review M2 (1 Dec) | P4-10 (moved from P2-16 (from the P2-A close, human 2 Dec; with C-100, after H-08b), 8 Dec: its human task is after the P3 close, human) | `incoming/` expiry lifecycle (~2 days) applied to the R2 private bucket (`infra/storage/` rule; code part landed on main 2 Dec `9c9fca6`: delete on reject and `scope_mismatch`, MinIO twin) | R2 lifecycle rule read back (`aws s3api get-bucket-lifecycle-configuration`) + SESSION_LOG |
| C-143 | P2-10 | P4-07 | Game rewards allowed while restricted, refused when suspended or closed (`game-reward`) | integration |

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
