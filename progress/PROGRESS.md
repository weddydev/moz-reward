# PROGRESS — read this first every session

_Current state only, ≤ 120 lines. History goes to SESSION_LOG.md. AUDIT.md is frozen history (open items live here)._

## Baton
Baton: parallel mode (progress/PARALLEL.md): no baton while it's on; each lane's handoff is its block under **Lanes**

## Handoff note
_Parallel mode is on (PX-01, human 3 Dec 2026; `docs/plans/parallel-mode.md`): `/resume` reads **your lane block** below and `pnpm parallel status`; `/handoff` isn't used, every stop is a `/checkpoint` that updates only your block._

## Lanes
### Lane A · talha.syed
- **Last updated:** 2026-12-13 23:30 IST, talha.syed (**autopilot on** till 09:30 14 Dec; restart timers 02:46, 07:46). P5 brief landed `6a7716ab`; lane B signalled 22:04 for P5-05. P4-10 on `wip/P4-10` `e0bd7b3e` (CI 49143514115 running): D2 code `89a30308` (photos parked on H-100); **step E** criteria 2 (authz coverage exit 0), 4 (mutation ≥ 80% on all 10 P4 rules modules, 984 mutants) and C-216 (Market paging at 10k, 0 dup/gap, p95 180 ms) met; criterion 6: game passes, Market routes over the JS budget (market-home 195.6 KB = 15.06%, listing-detail 208.8 KB = 22.8%) → optimise first (next), else Decision needed; KI-256 feed page-1 scan + D2 review MEDIUM 1–2 / LOW 3–6 in a fix batch (running); then step F
- **Now:** **P4-10 on `wip/P4-10` HEAD `58995057`** (pushed 18:33; worktree `../moz-P4-10`; based on main `86dc717f`, main since has progress-only commits; migration 0137, no clash; plan `docs/plans/p4-10-steps.md`; lane A holds the `src/styles/molten.css` and `eslint.config.mjs` locks; claim areas widened `84ec12c8`, `4ecf9714`, latest on main). Done: A1, A2, KI-253, C, A4, B, **D1** (`379a7133` + `58995057`): demo Market (4 seed-only sellers, one listing per category via `createListing`, vape held, Jon's tablet pending, moderator approvals, handbag reported → removed → open appeal, open report on garden tools, Aisha blocks Jon) and this week's Brew & Bloom board (4 regulars, autoplayer from the session seed, real wall time, under the reward threshold) through the real services, new mints `customerScopeForDemoSeed(key)` / `moderatorScopeForDemoSeed()` (`src/server/authz/scope.ts`, ESLint opt-ins); security design check + final review: no BLOCK/HIGH, MEDIUMs fixed with tests, LOWs 3/5/6 in FOLLOWUPS; DECISIONS 13 Dec "P4-10 step D1" (reset keeps the sellers; London drama numbers; `board` switch); KI-254 (db:seed under react-server). CI 49106655395 on `7164b768` green.
- **Next:** (1) Read CI 49113108239 on `58995057` (started 18:33); red → fix first. (2) **D2** demo listing photos (plan D2: Pexels, `src/server/db/seed-assets/listings/` + `sources.json`, through the P2-05 pipeline; attach to the D1 listings, which are photo-less now; don't re-upload for kept listings (final review note); `removeFiles` must also cover the sellers' listing photos (design check LOW 7 carry). (3) E, F; G needs the marketplace J9 Mac-WebKit focus line fixed first (FOLLOWUPS). H–J need H-78. Unlock molten.css and eslint.config.mjs when P4-10 lands.
- **Half-done:** nothing uncommitted. A3 held on H-79 (NOT VERIFIED, awaiting human). Worktrees to remove: `../moz-fix-ready`, `../moz-p4-04` (old branches).
- **Not yet tested:** CI on `58995057` (running). D1 local evidence: unit (mints, autoplayer 300 seeds, guards, ids) pass; ESLint scope-rule cases 3/3; int `demo-seed`, `demo-seed-no-storage`, `integrity` 65/65; `pnpm db:release-check` PASS; pre-push `pnpm check` + sast passed (the first push attempt exited 2 in a step after unit, cause not looked at; the retry passed). Whole int suite not run locally (CI covers it). Earlier: host-WebKit `marketplace.spec` J9 toBeFocused fails on main too (FOLLOWUPS step G); staging checks (unaccent image, `show_trgm('王小明')`), staging smoke of fix-qa groups 1–5 (NOT VERIFIED, awaiting human); 0130 backfill on staging; P4-05 startup check in a real production boot; P4-04 overview tile E2E.
- **Human:** H-78 (staging access for P4-10 steps H, I, J), H-79 (private-offers decision). Review DECISIONS 13 Dec "P4-10 step A4" item 4 and "P4-10 step D1" item 2 (`--reset` keeps the demo sellers). Staging basic auth: macOS Keychain item `moz-staging-basic-auth` (human 13 Dec; CLAUDE.md §3), Claude checks staging itself. Delete remote branches `wip/P4-10-a4`, `wip/fix-qa-1212-{1..5,storage}`, `wip/dbg-fixqa1212-{1,2}`, `wip/dbg-P4-10-1`, `wip/fu-A-p410{a,b}`, `wip/P4-0{1..5}`, `wip/P4-A-close`, `wip/A-darwin-shell` (the Bash guard refuses it for Claude). Autopilot report Decisions/Questions; H-74/H-75/H-77 drafts; H-65; H-23. Lane A's H-range (H-60–79) is used up: new human tasks need a range decision.
- **Watch:** Times: `TZ=Asia/Kolkata date`, never guessed. `pnpm parallel claim` refuses ad-hoc items (FOLLOWUPS). Cross-lane: `progress/SIGNALS.md`; never wait on lane B. Don't push (pre-push `pnpm check`) while a gate's int or E2E step runs on this laptop.

### Lane B · Badshah
- **Last updated:** 2026-12-14 02:30 IST, Syedbadeshah76 (autopilot: fix-main CI shard re-run (KI-54); P5-05 step D building)
- **Now:** **Main RED** (CI 49143593362 on the fu-B-idle4 merge): root cause found — the global `process.env.LANGUAGE` (KI-361) reached WebKit; spec-repeat ×20 iphone14 `redemption.spec`: main 49149119215 2 failed/178, pre-change `wip/fu-B-pwa-staging` 49149122339 180/0. Fix `wip/fix-main-1213` `77ef5a69` (KI-253 test = lane A's byte-identical fix + UK language only in Chromium projects' `launchOptions.env`). **P5-05** (Legal pages and cookie notice) on `wip/P5-05`: plan + step A + step B pushed; step C (C-132 terms version migration, consent versions, C-308 Game Rules guard) building in `../moz-P5-05`.
- **Next:** (1) when CI 49155803006 + spec-repeat 49155822465 (×20 iphone14 on the fix) are green: land fix-main-1213 (slot, merge, progress, push), `pnpm parallel done fix-main-1213`, **`pnpm parallel unlock playwright.config.ts`** (lock filed under P5-05, KI-362), main CI green → `pnpm parallel main green`. (2) P5-05 step C → D (lock `tests/e2e/support/test.ts`) → E close (`docs/plans/p5-05.md`); rebase + `pnpm parallel:migrations` after P4-10's 0137.
- **Human:** H-98 done. Decide Demo 3 invoice-details seeding (doc only, recommended). H-13, H-14; H-83 🟠 part 2 at each load run.
- **Half-done:** `wip/P5-05` local `1be3d26f` rebased on main (plan, steps A–C; step C: migration 0137 `applications.terms_version`, consent-version registry, Game Rules guard; int 151/151, `db:release-check` PASS), **not pushed yet** (waits on step B CI 49159209042 on `943b9965`); step D (cookie notice) building in `../moz-P5-05`, lock `tests/e2e/support/test.ts` held. Step E: add C-313 to P5-14's criteria. `wip/fix-main-1213` `77ef5a69`: spec-repeat 49155822465 180/0; CI 49155803006 WebKit shard 3/5 hit 45 min (KI-54, devices.spec flake 5/5), `rerun --failed` running.
- **Not yet tested:** CI on `77ef5a69` and `943b9965` (running). macOS Chromium date-input language. H-72 steps 2+4 / H-67 on real phones (talha.syed). KI-349 across a real UK midnight.
- **Watch:** `.env.local` has `S3_PRIVATE_BUCKET` since 8 Dec 22:20 IST (H-56 part 1, KI-98). **Never symlink node_modules into a worktree** (KI-145). Lane A keeps adding migrations: rebase + `pnpm parallel:migrations` before landing. Clock: IST (+05:30), shell UTC. The VPS admin key `badeshah` is the Windows-side key, not WSL's (H-88).
- **Leftover:** none (`../moz-gate-P2-16` already gone). Old worktrees and lane B's merged/scratch branches removed 13 Dec (H-93). **Run `pnpm parallel` from `~/moz-main-B`.**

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
