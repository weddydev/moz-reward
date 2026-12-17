# PROGRESS — read this first every session

_Current state only, ≤ 120 lines. History goes to SESSION_LOG.md. AUDIT.md is frozen history (open items live here)._

## Baton
Baton: parallel mode (progress/PARALLEL.md): no baton while it's on; each lane's handoff is its block under **Lanes**

## Handoff note
_Parallel mode is on (PX-01, human 3 Dec 2026; `docs/plans/parallel-mode.md`): `/resume` reads **your lane block** below and `pnpm parallel status`; `/handoff` isn't used, every stop is a `/checkpoint` that updates only your block._

## Lanes
### Lane A · talha.syed
- **Last updated:** 2026-12-17 15:38 IST, talha.syed (DR plan on main; waiting for lane B's stop signal, human's word)
- **Now:** **Phase DR (demo release by 21 Dec, human 17 Dec; `docs/phases/DR.md`).** DR-01 in progress: lane B finishes `fu-B-contrast` + the P5-A close, then switches parallel mode off (SIGNALS 15:26). **P5-12 parked for P6** (claim kept until mode off; history below). **P5-12 (claim; steps F–L left).** Today since 12:50: route table 320 px fix **landed** (merge `379d8659`, CI 50015563149 green on `de0ff3ed`; main CI 50020654353 + Deploy running). **C-232 build:** nightly bucket lock canary on `<env>/wal/` too (`check_bucket_lock dumps|wal`), SECURITY §7 / ARCHITECTURE §9 / RUNBOOK §6 / DECISIONS; security re-review: no BLOCK/HIGH, M1/M2 wording + L5–L7 fixed (`0040c864`), M1 code options, M3 (per-cluster WAL prefix), L4 in FOLLOWUPS (MEDIUM batch). **C-100 PASS on staging** (freeze 14:3x–14:49): load customer requested, load staff approved (receipt 1), PDF 200 from `/api/me/…` and `/api/shops/…` (same 3,412 B, `private, no-store`), anonymous: me route 401, `cdn-staging…/receipts/…` 404, private bucket object/list 400. **C-217 partly:** listing photo (sharp JPEG with GPS + camera make) served from `cdn-staging` as WebP 640×480 with **no EXIF/XMP/ICC/IPTC**; after Mark sold the origin copy is gone (cache-busted 404) but the edge still answers 200 HIT: the one-year `public, max-age=31536000, immutable` comes from the "cdn-staging headers" Transform Rule (after the cache), so the edge TTL is likely Cloudflare's 2 h default (check below). Marketplace flag was turned on for the check and back off (it was off since 11 Dec). `load-seed remove` failed on the tester's upload (FK) → SQL workaround + FOLLOWUPS line (4 private test objects orphaned). HUMAN_TASKS tidy (human asked): H-102 done part → DONE, leftover H-102b; new H-113.
- **Next (exact):** **WAIT (human 17 Dec): do not start any DR work until lane B posts the Signals row "lane B stopped, parallel off" on main** (SIGNALS row 2026-12-17 15:38). While waiting: check it about every 20 min with a cheap read only (`git fetch -q origin && git show "origin/main:progress/SIGNALS.md" | grep -n "lane B stopped"`), nothing else. When it is there: `/resume` serial, take the baton, DR-01 leftovers (only if lane B didn't switch mode off), then DR-02 (`docs/phases/DR.md`). Old P5-12 items wait for P6: (1) **~16:45 IST:** `curl -sI https://cdn-staging.mozrewards.com/public/listings/01a28344-c02d-70bd-a8bd-27d332c8fe43/59042184f7e06713-aw_640_1200-640.webp` → 404/MISS proves edge TTL ≤ 2 h (cached ~14:43); still 200 HIT → C-217 fails: decision (purge on withdraw with a Cache Purge token, or a cache rule for `public/listings/*`), Decision needed to the human. Then settle FOLLOWUPS `[P4-01 F]`. (2) CI 50021555355 on `wip/P5-12` `0040c864` green → land (slot), then inside a staging freeze install `infra/` via `harden.sh` and `sudo moz-backup run staging` → journal "bucket lock on staging/wal/ holds"; check `pg_stat_archiver` still advancing → close T-22, tick C-232. (3) After Deploy of `379d8659`: re-shoot the System page route table at 320 on staging (admin owner). (4) H-113 answer → C-127. Then F (H-110), G, I (cdn cache rule), J (C-228 needs H-104), K, L.
- **Half-done:** nothing uncommitted. **`wip/P5-12` `0040c864` LANDED** (merge `3573326b`, CI 50021555355 green, 15:31; landed just before lane A read DR.md, which planned to park it: it changes only `infra/host/moz-backup`, its tests and docs, and the staging host runs it only after `harden.sh`). P5-12 itself is **parked for P6** (claim P5-12 to release with DR-01; steps F–L, C-217 edge check, WAL lock proof on the host, C-127/H-113 left). `wip/claude-tidy` `68f48e1e` (human review), `wip/fu-A-codeql` `47541153` (parked). Worktrees `../moz-main-A`, `../moz-tidy`. Locks: `.github/workflows/deploy.yml`, `scheduled.yml` (release with DR-01). Staging open.
- **Not yet tested:** CI 50021555355 (NOT VERIFIED); main CI 50020654353 + its Deploy; the WAL lock on staging with the real `moz-backup` (refused delete under `staging/wal/`, archiving continues); C-217 edge expiry (2 h check), C-217 expiry/admin-block paths on staging (int tests only); `backup:verify` from R2 (talha + restore token); C-127 (H-113). Carried: Lighthouse 37 routes, KI-265, ZAP Mon 21 Dec, SBOM, k6 launch tier, rollback rehearsal, test:live, C-221–C-226.
- **Human:** H-110 (Tunnel: Zero Trust card, two tunnels, tokens as GitHub secrets, Access for Umami) and H-111 (read-only Cloudflare analytics token + UptimeRobot key as `CLOUDFLARE_ANALYTICS_TOKEN_PRODUCTION` / `UPTIMEROBOT_READONLY_KEY_PRODUCTION`; staging copies optional) added 16 Dec, owner Badshah per the handover unless talha.syed keeps them. H-102 (R2 backups, lane B's human) gates step H. 17 Dec 15:04: talha.syed handed H-113, H-112, H-66, H-106, H-127, H-30, H-78, H-104, H-105, H-102b, H-126, H-108, H-56, H-51, H-29, H-28b to Badshah (SIGNALS); H-110's owner still unsettled.
- **Watch:** Times: `TZ=Asia/Kolkata date`, never guessed. zsh: quote `"origin/x:path"` refs and never `$B:src`. `pnpm parallel claim` refuses ad-hoc items (FOLLOWUPS). Cross-lane: `progress/SIGNALS.md`; never wait on lane B. New routes → run `tsx scripts/route-patterns.ts`. New outside hosts → map them in `src/lib/compliance/processor-register.test.ts` + the register. Staging SSH as `talha@<VPS_HOST>` (key works; never guess a user, KI-132). Every production or host step runs inside `pnpm parallel staging freeze`. Don't push while a gate's int or E2E step runs on this laptop. A `wip/*` push runs `pnpm check` in the hook (~3–5 min): run it in the background.

### Lane B · Badshah
- **Last updated:** 2026-12-17 15:10 IST, Syedbadeshah76 (timer 17:17). **`wip/fu-B-contrast` pushed at `05159d95`**, CI 50016119000 running: C-319, the two P5-A flakes (KI-370 app fix, KI-322 test) and the vault frame limit; security review PASS (3 LOW in FOLLOWUPS). P5-A: audit export seen in `moz-audit-staging` and Sentry glance done (Badshah's screenshots, 17 Dec; one worker error ~05:30 IST, "No handler for scheduled:provider-usage", in the gap after a rolled-back Deploy, handler present since Deploy 49948771632).
- **Now:** **P5-A close code landed** (`wip/P5-A-close-2` `2253d0f1`, CI 49966668398 green): gold wipe back press (KI-378) and its input guard, "Ask for a new copy", long-task verdict, dock test (KI-379), `AUDIT_S3_BUCKET` on for staging. Reviews and QA done, no open HIGH. `gate:task` was never green in one run (slider drag fails under laptop load, KI-380); every step passed separately, and CI is green on the landed commit. vite 8.3.7 landed before it (`acbcedef`).
- **P5-B close:** **closed 15 Dec 19:27** (Sentry glance clean). Main CI 49529204949 and staging Deploy 49533977065 green.
- **Next (exact):** (1) CI 50016119000 green → rebase onto main if its code changed (then a new CI run), land `wip/fu-B-contrast`, close C-319; (2) tick "P5-A closed" in PHASES, `pnpm parallel done` for both claims, Docker tidy; (3) P5-10, then the P5-C close. Badshah is doing the handed-over human tasks: H-113, H-112, H-66 first. H-110's owner isn't settled.
- **Human:** Client message (H-12, H-101, H-59, H-77, H-126 (3)) given to Badshah 16 Dec; goes through talha.syed. Reply-keyword moderation flag (FOLLOWUPS, needs your word). Rotate the staging login (H-53): it was exposed in a chat.
- **Half-done:** nothing uncommitted or unpushed.
- **Not yet tested:** a page with no browser at all (WebView) in the Android app (only possible on production); P5-03: a real iPhone; P5-02: a real iPhone's storage eviction; the sweep's limits (contrast on gradients and images, a screen reader); step B's keyboard spec skips WebKit; its JS budgets and Lighthouse not measured yet.
- **Watch:** staging login is in `~/.config/moz/staging-auth` (WSL). **Never symlink node_modules into a worktree** (KI-145). Lane A keeps adding migrations: rebase before landing. Clock: IST (+05:30), read with `TZ=Asia/Kolkata date`. VPS SSH as `badeshah` works from WSL; the key has a passphrase, so ask Badshah when SSH is needed.
- **Leftover:** WSL worktree `~/moz-main-B` (main, progress commits). **Run `pnpm parallel` from the main checkout.**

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
