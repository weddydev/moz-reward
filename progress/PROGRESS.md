# PROGRESS — read this first every session

_Current state only, ≤ 120 lines. History goes to SESSION_LOG.md. AUDIT.md is frozen history (open items live here)._

## Baton
Baton: held by Syedbadeshah76 since 2026-11-30 05:59 UTC

## Handoff note
_Overwritten by `/handoff` or `/checkpoint`. The next session reads this first._
- **Checkpoint 30 Nov 2026 ~09:05 UTC by Syedbadeshah76 (WSL laptop). Baton held.** `main` = this checkpoint (progress only). Nothing uncommitted. Stacked wip branches, none on main yet: `wip/P2-01` `871bbe5` ← `wip/P2-02` `9279e36` ← **`wip/P2-03` `4ccbe4a`** (pushed).
- **P2-02:** CI 46268560845 on `9279e36` green. Waits only on P2-01's close (H-48b → C-88), then rebase onto main, CI green, tick (C-107 closes with it).
- **P2-03 (security-relevant): built, gate PASS, security-reviewed; waits only on CI for `4ccbe4a` and on P2-01/P2-02 landing.** `4ccbe4a` fixes: CI 46376297918 on `ef3b25e` was red on two things only: `services/**` branch coverage 88.72% (KI-73: new failure-path tests, now 90.8%) and portal-pages.spec without a URL for `/dashboard/customers/[id]` (spec now seeds a member; the test shop seed returns `membershipId`). Security review: no BLOCK/HIGH; the 3 MEDIUMs fixed in the task (every phone search audited; reveal permission before the shop budget; download token only for the requesting owner; DECISIONS 30 Nov), 5 LOWs in FOLLOWUPS (P2-04, P2-13). 50k export scale run added to `test:scale` (pass). KI-105 (actionTemplate.test `./log` mock) fixed; `db-session` statement-timeout test failed once in a full local run, passes alone, now prints what came back (FOLLOWUPS).
- **How to continue P2-03:** (1) look at CI on `4ccbe4a` (WebKit shards run the changed portal-pages + customers specs); red → fix first; (2) when P2-01 then P2-02 are on main: rebase `wip/P2-03` onto main (`git rebase origin/main`, `git push --force-with-lease`), green CI on the rebased commit, then the closing commit on main (PHASES tick, PROGRESS, SESSION_LOG). No re-review needed (no HIGH); the sub-phase close reviews nothing more of P2-03.
- **Tested this session:** `gate:task P2-03` PASS on the `4ccbe4a` tree (unit 2479/0, int 2155/0, build, SAST, E2E Linux Chromium 9/0); `pnpm test:coverage` 4634/0, services branches 90.8% (local run needs `--testTimeout=30000 --coverage.reportOnFailure`, KI-73); portal-pages "shop owner…every shop route" in the container desktop1440 + pixel7 2/2; `test:scale` customers 1/1 (pages 2–27 ms, counts 64 ms, export 49,000 rows 3.5 s, slowest batch 63 ms); customers + routes authz 771/0.
- **Not yet tested:** CI on `4ccbe4a` (running at handoff); WebKit/iPhone run of the changed portal-pages spec (CI).
- **First for the next person:** migrations 0040 + 0041 (`pnpm db:migrate`). `.env.local` needs `S3_PRIVATE_BUCKET=moz-rewards-private` if it predates P1-12 (KI-98), or pass it in the shell. Human: H-48b (blocks the P2-01 tick, and so P2-02 and P2-03).
## Status
- **Phase:** **P2 next.** P1 — Core loyalty **closed 27 Nov** (human; demo walkthrough H-55 and side-by-side H-54 with the human). PD closed 25 Nov. P0 closed 17 Nov (human).
- **Current sub-phase:** **P2-A · Shop operations** (brief review done 28 Nov; P2-A CARRIED rows moved here; P2-B/P2-C rows stay in CARRIED_LATER until their sub-phase starts, DECISIONS 28 Nov). **P1 closed 27 Nov** (P1-18 closed fast 27 Nov; P1-D, P1-C 26–27 Nov; P1-B 25 Nov). PD-C closed 25 Nov.
- **GITHUB_MODE:** `free` (H-25, 9 Nov; ENGINEERING §16).
- **Target:** none: no deadline (human, 20 Nov 2026; CLAUDE.md "Pace").
- **Last updated:** 2026-11-30, Syedbadeshah76 (checkpoint: P2-03 gate PASS + security review fixes on `wip/P2-03` `4ccbe4a`; waits on CI and P2-01/P2-02)
- **Staging and production:** one Hostinger VPS 72.61.17.208; staging live since 15 Nov (origin lock via Cloudflare proxy + firewall + AOP until launch, T-5). Production not deployed.

## Now
- **P1-D:** P1-14 closed 26 Nov (member QR, offline card); P1-15 closed 27 Nov (celebrations; C-86 fixed); P1-16 closed 27 Nov (rewards ready lists, redeem codes as HMAC, staff confirm on Requests, guessing budget, reward validity); P1-17 closed 27 Nov (nightly integrity reconciliation, admin trigger). **P1-D closed 27 Nov.** **P1-18 closed fast 27 Nov** (human).
- **P1-C:** closed 26 Nov (P1-10..P1-13, P1-19, the close; C-95 SSE through Cloudflare + Caddy verified on staging).
- **Staging live** (release `4a1a912` since 26 Nov, `c12dfc8` next once main's CI is green, P1-C close; real Sentry DSN verified 22 Nov; backups on: nightly dump, WAL, weekly base, drill): every release runs the demo sign-in check; weekly demo reset timer; auth-gated curls in deploy.yml. Demo guide `docs/DEMO_GUIDE.md`. Deploys succeed again (H-48 DSN real).
- **P1-B:** closed 25 Nov (P1-05..P1-09 + the close: reviews, QA fixes, Wallet header, H-49).
- **PD (Molten design):** PD-A closed 22 Nov; PD-B closed 23 Nov; **PD-C closed 25 Nov** (PD-11 closed fast, human; leftovers C-78, C-79, C-83 → P1-18, C-84, C-85 → P1-B close).

## Next (top 3)
1. P2-02: CI 46268560845 on `9279e36` green; waits only on P2-01's close.
2. P2-01 close as soon as H-48b is done (C-88; CI green on `871bbe5`), then P2-02 rebased onto main, CI green, tick (C-107 closes with it).
3. **P2-03 done on `wip/P2-03` `4ccbe4a`** (gate PASS, security review fixed; CI on `4ccbe4a`, then tick after P2-01/P2-02 land). Human any time: H-48b (🟠, now), `.env.local` `S3_PRIVATE_BUCKET` (KI-98), `wsl --shutdown` (KI-97), H-45, H-53, H-38, H-51 (b), H-08b (needed by P2-05).

## CARRIED (a task can't be ticked while a row targets it)
Rows that target P2–P5 live in `progress/CARRIED_LATER.md` (moved 23 Nov 2026, human-approved, to keep this file light): read it at every phase close and when a P2–P5 task starts, and move a phase's rows back here when that phase starts. The same rule applies there: a task can't be ticked while a row targets it.
| ID | From | To | Criterion | Proof |
|---|---|---|---|---|
| C-16 | B-CR-12 | passkey UI task | Passkey re-sign-in over a stale session | E2E |
| C-39 | P0-10 review | first P1 task that puts a menu, select or popover inside a Modal/SidePanel/BottomSheet | `Popover` portals to `<body>`, so inside a `showModal()` dialog it renders under the top layer and is inert: portal into the open dialog (or the top layer) and re-check placement | E2E: popover opened inside a modal is visible and clickable |
| C-07 | B-SEC-2 | P2-04 (invites) | No staff TOTP enrolment with the password alone (invite token). P0-16 part done: demo staff/admins are pre-enrolled; the staging seed check must then exempt only accounts with an open invite | integration |
| C-25 | B-SEC-9 (P0-19) | P2-04 | Creating a password credential for an existing user (staff invite) revokes that user's existing sessions, like trigger 0006 does on role changes | integration |
| C-61 | P1-05 | P2-05 | Loyalty main reward optional image (PRODUCT §6) via the upload pipeline (`main_reward.imageKey`); changing it is a rewards change (14 days' notice) | E2E + integration |
| C-88 | P1-B close (human 25 Nov: Sentry held until the first demo) | P2-01 | Sentry reviewed for every staging release since 22 Nov (H-48b done): no unexplained new errors, each one fixed or a FOLLOWUPS line; the P1-B close and P1 close recorded Sentry as "deferred, H-48b" | H-48b done + SESSION_LOG |
| C-96 | P1-12 design check (MEDIUM 10) | P2-05 (moved at the P2-02 close, criterion now in P2-05, DECISIONS 28 Nov) | Approve form: optional receipt photo (`receiptPhotoKey`), accepted only as a key the server issued to this shop under `incoming/` through the SECURITY §8 presigned upload, never a free-form key; P1-12 ships without it | integration + E2E |
| C-107 | P1-15 (DESIGN §8.5 dashboard variant) | P2-02 (built on wip `d579446`, closes with the P2-02 tick) | After an approval the dashboard shows the receipt with the 400 ms print and no stamp bounce (`ReceiptCard print="dashboard"`, built in P1-15 and previewed on /dev/motion) | E2E: approve → receipt card printed (keyframes, 400 ms) |
| C-113 | main CI 46126763689 (28 Nov) | P2-16 (phase gate) | `[P1-18] Enter on a Wallet card` quarantined on desktop1440: Enter sometimes doesn't navigate (URL stays /wallet, wipe never starts); root-cause from the spec's failure diagnostics, then un-quarantine (KI-83) | spec-repeat desktop1440 ×20 green after the fix |
| C-114 | P2-02 (KI-96, T-13) | P2-16 (phase gate) | scan.spec J4 camera-frame tests (jsQR worker, BarcodeDetector, request waiting) quarantined on webkit + iphone14: the Linux WebKit canvas-stream mock camera gives the video no frame; replace or fix the mock source, remove `quarantineCameraFrames`; plus H-13 real-iPhone scan | spec-repeat webkit + iphone14 ×10 green for the three tests |
| C-119 | P2-03 (DECISIONS 29 Nov) | P2-04 | Owner toggles "Can reveal phone numbers" (`shop_staff.can_reveal_phone`, default off) per staff member; audit-logged; applies on the next reveal (criterion in P2-04) | integration + E2E |

## Blockers
- Human: none blocking (H-48 human part done; staging deploys again). Now: H-45 (UptimeRobot staging monitors, after the `e9aa786` deploy), H-42 tail (delete the old `moz-backups` B2 key). Needed later: at the P0 close H-29 (`backup:verify`), H-13 (real devices), H-23 (drafts to the solicitor), H-14 (send demo notes).
- Technical: C-40, C-79 / T-7, C-83 / T-9, C-105 / T-12, C-106 and C-111 now block P2-16 (P1-18 fast close, human 27 Nov). Known risk: wal-g `wal-push` hangs without `ca-certificates` in the Postgres image (wal-g #2550).

## Map of the codebase
In **`progress/MAP.md`** (read when you need to locate code; add new important paths there).

## Last verified (30 Nov 2026)
_Latest evidence only (≤ 5 lines); older lines move to SESSION_LOG._
- P2-03 `4ccbe4a`: `gate:task P2-03` PASS (unit 2479/0, int 2155/0, E2E Linux Chromium 9/0); `test:coverage` 4634/0, services branches 90.8%; portal-pages shop-owner test 2/2 (container); export scale 49,000 rows 3.5 s. NOT VERIFIED: CI on `4ccbe4a`.
- P2-03 step C `ef3b25e`: customers.spec Chromium 3/3, WebKit + iPhone 6/6 (container, `--workers=1`); customer-actions + customers.authz 145/0; routes authz 667/0; portal unit 101/0; hook `pnpm check` + Semgrep green. NOT VERIFIED: CI on `ef3b25e`, `gate:task P2-03`.
- P2-03 step B `b98f082`: customer-actions int 41/0, customers authz 104/0, unit totp + customer-export 11/0, hook `pnpm check` + Semgrep green. NOT VERIFIED: CI 46290294416; full `test:int`.
- P2-03 step A `e81cf4f`: customers.test.ts 27/0; affected int files 99/0; `pnpm check` green; 50k scale: pages 3–8 ms, top 10% 149 ms + counts 165 ms (> 100, open). NOT VERIFIED: CI on `e81cf4f`.
- `9279e36` (Overlay Esc fix KI-99, P1-16 limit KI-98): `gate:task P2-02` PASS (unit 2422/0, int 1949/0, E2E Linux Chromium 20/0/1); overlay unit tests 333/0. NOT VERIFIED: CI 46268560845 (running).

## Follow-ups (LOW)
In **`progress/FOLLOWUPS.md`** (read when the owner task starts and at every sub-phase close).

## Open questions / assumptions
- Launch-tier numbers await the client's written confirmation (H-21). Loyalty defaults pending H-22.
- Not yet tested: passkey sign-in (real device), real email provider (keys set; first send on staging, P0-15).
