# PROGRESS — read this first every session

_Current state only, ≤ 120 lines. History goes to SESSION_LOG.md. AUDIT.md is frozen history (open items live here)._

## Baton
Baton: parallel mode (progress/PARALLEL.md): no baton while it's on; each lane's handoff is its block under **Lanes**

## Handoff note
_Parallel mode is on (PX-01, human 3 Dec 2026; `docs/plans/parallel-mode.md`): `/resume` reads **your lane block** below and `pnpm parallel status`; `/handoff` isn't used, every stop is a `/checkpoint` that updates only your block._

## Lanes
### Lane A · talha.syed
- **Last updated:** 2026-12-10 18:00 IST, talha.syed (checkpoint: KI-238 staging fix pushed; P4-01 step B started, draft saved as a patch)
- **Now:** **Two items.** (1) **KI-238 fix** `wip/fix-ready-ratelimit` `16ea0cae` (from main `3327de66`, no claim; touches only `src/server/ops/ready.ts`, `tests/integration/health.test.ts`, RUNBOOK health table, KNOWN_ISSUES): staging Deploy 48541849507 went red at C-38 (`two-factor/enable` 503); `/api/health/ready` probed only the `limiter` connection, so a fresh replica took traffic with the shared limiter's `ratelimit` connection unopened and the first auth request's TLS connect overran → fail closed. Readiness now pings `ratelimitRedis()` too. gate:task PASS; CI 48546030384 running. Deploy re-run (attempt 2) green; signals 17:42 + 17:55 to lane B (ACKed). (2) **P4-01** step A done (`5ce0099a`), step B begun.
- **Next:** (1) When CI 48546030384 is green: `pnpm parallel slot take fix-ready-ratelimit` → rebase onto main if it moved (needs its own green CI then) → push to main → slot free; signal lane B. (2) P4-01 step B: `git apply /Users/talha/Project/moz-rewards-kit/.p4-01-stepB-draft/stepB-draft.patch` on `wip/P4-01` (Drizzle schema `src/server/db/schema/listings.ts`: listings/listing_photos/listing_reveals/user_blocks with CHECKs; `uploads.shop_id` nullable + `owner_user_id` RESTRICT + `uploads_id_owner_uq` + `uploads_owner_shape`; `customer_profiles.seller_code`; `listing` purpose; `LISTING_STATUSES`; generated `drizzle/0121_p4_01_listings.sql`). Then fix: `listings.ts` imports `AREA_MAX` from `@/lib/marketplace/area` (not listing-fields); typecheck has 12 errors from the nullable `shopId` — `UploadRecord`/`SweepRow` (repos/uploads.ts, erasure.ts), `images/process.ts` presets need `listing`, two tests: do it as §9 MUST 2 (one key function over `{purpose, shopId|null, ownerUserId|null, id}`, no `!`). Hand-edit the SQL: `SET lock_timeout`, the `uploads`/`customer_profiles` indexes as CONCURRENTLY files in `drizzle/concurrent/`, new CHECKs NOT VALID → VALIDATE, then triggers (`listings_guard`, 3-active definer with `hashtextextended` lock, photo guard, `uploads_guard` listing branch: latest body is in `drizzle/0065_p3_04_offers.sql:249`), `app_blocked_between`, RLS (uploads policies: 0044/0065/0060/0067 `uploads_rls_banners` USING true on moz_rls (id, variants) — check listing rows), REVOKE phone columns, `customer_erase` (latest 0120). `content_settings` table already exists (0002): step B only needs the read service + seed. Integration tests first (plan §8 B).
- **Half-done:** P4-01 steps B–H (plan §8); step B draft in the patch above (untested, not committed: it doesn't typecheck yet). Checkout `../moz-reward` on `wip/P4-01` HEAD `5ce0099a` (pushed, clean). Fix worktree `../moz-fix-ready` on `wip/fix-ready-ratelimit` `16ea0cae` (pushed; remove the worktree after landing). Main worktree `../moz-main`.
- **Not yet tested:** CI 48546030384 (`wip/fix-ready-ratelimit`, running) and CI 48542164385 (`wip/P4-01` `5ce0099a`, running at checkpoint): look at both before the next push. KI-238 fix proven by `health.test` (fails without, 13/13 with) and gate:task; on staging only after landing (next deploy's C-38). NOT VERIFIED (unchanged): Sentry F until H-08b; k6 claims on staging (KI-236); live email; real devices (H-72, H-67 → P5-11); MOZREWARDS-E (H-73); P4-01 staging photo check needs H-08b.
- **Human:** P4 way of working; branch deletions (H-93-style): `wip/P3-close-sound`, `wip/P3-close-docs`, `wip/P3-14-L`, `wip/P4-brief`, `wip/PX-03` (after main CI 48538456441 is green) and the SESSION_LOG 11:30 list.
- **Watch:** No lane A locks. Claim: P4-01 (`fd689d4`). Times: `TZ=Asia/Kolkata date`, never guessed. confirmed flakes `vault.spec` pour edge cases (iphone14) → FOLLOWUPS, owner P4-A close. Cross-lane: `progress/SIGNALS.md`.

### Lane B · Badshah
- **Last updated:** 2026-12-10 18:07 IST, Syedbadeshah76 (P4-06 in progress: step A pushed, step B gating)
- **Now:** **P4-06 Stack the Gold** on `wip/P4-06`: step A `f083c535` pushed (step function, sound hold fixes; CI 48539861217 green on attempt 2, shard 5/5 lost to a broken runner, KI-204); step B `2b9827f1` committed locally (`/game`, lazy engine, start/over, picker, share, Wallet card C-63, flag `game_paused`, Lighthouse route `game`), `gate:task` re-running (first run: load-bound `test:int` flakes, pass alone 80/80; tree changed mid-gate). Locks: the four `shell-customer-*` visual baselines (signal 17:37 to lane A for the darwin pair).
- **Next:** P4-06 · Stack the Gold game (`docs/phases/P4.md` P4-06; not on the security list): `git switch -c wip/P4-06 origin/main`, lane watcher (task start), read PRODUCT §12, DESIGN §8/§12/§15 screen 3, COMPLIANCE §5, `animation-performance` + `mobile-native` skills, CARRIED C-63 (Wallet card, lane A's customer area: lock-required shell files need `pnpm parallel lock`), the `[P4 brief]` `sound.ts` fixes. Tests first (step function), early checkpoint push at the first working step.
- **Human:** decide Demo 3 invoice-details seeding (doc only, recommended; or seed as the demo admin owner); delete the merged remote branch `wip/fu-B-p4idle` (Bash guard: branch deletion is the human's part). H-13 (real phones), H-14 (demo notes to the client); H-83 🟠 part 2 at each load run. Laptop C: drive nearly full: WSL sparse + fstrim (Claude gave the steps 10 Dec).
- **Half-done:** step B not pushed (gate running); still to do: E2E results, screenshots 320/390/1440 inspected, performance trace, `animation-performance` pass, linux customer-shell baselines regenerated, closing commit. Checkout `../moz-reward` on `wip/P4-06`; main worktree `../moz-main-B`.
- **Not yet tested:** ZAP `--user` change (FOLLOWUPS 213) NOT VERIFIED live until the next staging gate run; the first scheduled cron run on main (Fri 11 Dec 03:17 UTC; issue #3 closes when green); `test:live` email (no keys); MOZREWARDS-E (H-73).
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
| C-63 | P1-07 | P4-06 | Wallet daily game card (hidden until P4) | E2E |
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
