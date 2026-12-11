# PROGRESS — read this first every session

_Current state only, ≤ 120 lines. History goes to SESSION_LOG.md. AUDIT.md is frozen history (open items live here)._

## Baton
Baton: parallel mode (progress/PARALLEL.md): no baton while it's on; each lane's handoff is its block under **Lanes**

## Handoff note
_Parallel mode is on (PX-01, human 3 Dec 2026; `docs/plans/parallel-mode.md`): `/resume` reads **your lane block** below and `pnpm parallel status`; `/handoff` isn't used, every stop is a `/checkpoint` that updates only your block._

## Lanes
### Lane A · talha.syed
- **Last updated:** 2026-12-12 02:20 IST, talha.syed (autopilot; restarted 02:15 after the usage limit; P4-04 step E `ba0348a7` CI red on WebKit Back spec, fixing first; then step F)
- **Now:** **P4-04** (moderation) claimed (`ce75976`); `wip/P4-04` HEAD `ba0348a7` (step D `58f71194` CI green; step E customer UI `ba0348a7` CI 48848097138 red: `bottom-sheet-back.spec.ts:102` WebKit, Back leaves the shop page) (worktree `../moz-p4-04`, `.env.local` linked per KI-128), rebased on main `2a45e013`: step A plan + step B matcher (`491aafb0`) + **step C** (`93d89ab4`) = migration **0127** `drizzle/0127_p4_04_moderation.sql` (7 tables + `listings.held_terms`; owner `moz_moderation` in KI-66's five places; definers `moderation_report`, `moderation_decide`, `moderation_appeal`, `moderation_appeal_decide`, `moderation_own_actions`; triggers `listings_enqueue`, `private_offer_flags_enqueue`; CREATE OR REPLACE of `listings_guard`, `listing_admit`, `listing_seller_open`, `listing_reveal`; append-only actions, 2-year retention guards, erasure trigger; RLS: admin owner/moderator read, own reads), `src/lib/moderation/policy.ts` (+ unit test), `src/server/db/schema/moderation.ts`, DSAR sources (5), DECISIONS "P4-04 step C" (10 points: RLS reads instead of read definers; service writes audit + outbox; strikes only listing/seller; feedback remove clears the note; …).
- **Next:** (1) look at `wip/P4-04` CI for `93d89ab4` before the next push. (2) P4-04 **step D** (plan §4–§8, §11): services + server actions (`reportAction` zod + Turnstile + limits D10 → `moderation_report` → `report_received` inbox row in the same tx; decide / appeal / appeal-decide services writing audit (`moderation.decide`, `moderation.appeal_decide`, `moderation.on_sight_open` in `src/lib/audit-catalog.ts`) and outbox `moderation:notice` rows; offer/flag removal through P3-06's path in the decide tx; outbox photo withdrawal on a listing removal), the `moderation:notice` job (`src/server/jobs/moderation-notice.ts`, notification types in `src/server/notifications/types.ts`), the matcher wired into `src/server/services/listings.ts` create/edit (`held_terms`), retention purge rules (items 2 years after decision, **skip items whose action holds a live suspension**: the suspension FK is NO ACTION), on-sight item open, the SLA across DST (29 Mar 2027) test; integration + authz tests (plan §10). Migration number: 0127 now; P4-08 also adds migrations: whoever lands second runs `pnpm parallel:migrations` (KI-144) and merges `admin_overview()` (both sections). (3) Then E, F, G; P4-05, P4-A close.
- **Half-done:** P4-04 (steps D–G; step D running in `../moz-p4-04`). Worktrees: `../moz-reward` (main), `../moz-p4-04` (`wip/P4-04`), `../moz-fix-ready` (remove once its branch is gone).
- **Not yet tested:** staging deploy of `ef7f243b` (fix-rate-google: demo shops' Google place ids; check `select name, google_place_id from shops` after the Deploy run). CI on `93d89ab4` green (48823382514) (pushed 21:48; local: `pnpm check` 422 files green, `db:release-check` PASS, `test:int` moderation-db 28/28, rls + db-foundation + listings-db + reveals-age-db + listing-lifecycle 107/107, erasure + retention + backup-verify + private-offers + dsar-export green, `checks.sql` all pass). No E2E for step C (no UI yet). NOT VERIFIED → CARRIED: C-216 + C-217 (P4-10), C-218 (P4-04: DB walls done in step C, UI notices in E), C-219 (P4-08), C-220 (P5-01). Unchanged: Sentry F until H-08b; live email; real devices (H-72, H-67 → P5-11); MOZREWARDS-E (H-73).
- **Human:** autopilot report "Decisions to review" + "Questions" (COMPLIANCE §2.6 rows from P4-03 step B; PRODUCT §3 birth year reworded); H-23 solicitor items (12-month under-18 lock, under-13 handling, reveal logs after seller erasure); branch deletions (`wip/P4-01`, `wip/A-darwin-shell`, `wip/P4-03`, `wip/P4-02` once main CI on `afb2a125` is green, plus the older list). Lane B's P4-B close staging + Sentry check: done (human 17:2x, "staging looks good, no Sentry errors"; SIGNALS 17:24).
- **Watch:** Times: `TZ=Asia/Kolkata date`, never guessed. Cross-lane: `progress/SIGNALS.md` (row 16:15 to lane B open: P4-08 areas, eslint lock); never wait on lane B, a red manual/nightly run doesn't block landing.

### Lane B · Badshah
- **Last updated:** 2026-12-12 01:10 IST, Syedbadeshah76 (autopilot run 2; usage limits 13:40–15:00, ~19:30–20:00 and ~23:00–01:00 IST, restarted 01:10; next restart timer 06:17 IST; soft stop 12 Dec 09:00)
- **Now:** **P4-B closed** 11 Dec (merge `ff238dd2`; Sentry checked by the human 17:28: no issue from release `68dececc`; server-side smoke 20:00 IST via the VPS: game/leaderboard/wallet → 307 /sign-in, admin/dashboard → 307 /staff/sign-in, test API 404, 127 migrations, moz_game roles, 0 error logs on web-1/web-2/worker since the release; signed-in screens: talha.syed checked them 17:2x, "staging looks good", SIGNALS 17:24). Main's red every-spec answered (`b9f04b13`). **P4-08** claimed: `wip/P4-08` `3cad54ef` (plan + design check + human decisions H1–H3; steps B–F pushed; step E's CI 48770861393 red (a list test 22 vs 23), fixed in F: CI 48778382263 green on `3cad54ef`); step G (admin UI) `a0c6bde0` (CI 48814153609 red: node:crypto in the client bundle, KI-328), step H `a07b3a17` (RUNBOOK §38, MAP), bundle fix `00bed288` pushed, CI 48822264342 running; step I (security review + rebase/renumber 0127/0128 + gate:task in `../moz-P4-08-rb`) running.
- **Next:** P4-08 steps F → I per `docs/plans/p4-08.md` (G admin UI needs the admin `-snapshots/` lock; I: gate, security review of the task diff, criteria + CARRIED walk, landing, staging p95/EXPLAIN evidence).
- **Human:** decide Demo 3 invoice-details seeding (doc only, recommended; or seed as the demo admin owner); delete the merged remote branch `wip/fu-B-p4idle` (Bash guard: branch deletion is the human's part). H-13 (real phones), H-14 (demo notes to the client); H-83 🟠 part 2 at each load run. Laptop C: drive: 11 GB free after the WSL restart 10 Dec 19:38 (Docker tidied the same day).
- **Half-done:** `wip/P4-08` `ed8fd870` (rebased onto main, migrations renumbered 0127/0128 + concurrent 0127_*; gate:task PASS: unit 4821, int 7158, e2e 21/0; security review PASS, 5 LOWs in FOLLOWUPS; CI 48834550465 running, NOT VERIFIED). Step I part 2 running in `../moz-P4-08-rb` (`wip/P4-08-rb`): latency integration test (UNMET in the criteria walk), `fraud:latency --make-awards` for the staging p95, test:scale EXPLAIN, C-219 N/A, FOLLOWUPS strikes; then landing + staging evidence. Merged, to delete (human): `wip/P4-B-close`, `wip/fu-B-ann`, `wip/dbg-B-ann` (+ worktree `../moz-dbg-B-ann`), `wip/P4-06`, `wip/P4-07`, `wip/fu-B-p4idle`.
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
