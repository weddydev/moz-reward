# PROGRESS — read this first every session

_Current state only, ≤ 120 lines. History goes to SESSION_LOG.md. AUDIT.md is frozen history (open items live here)._

## Baton
Baton: held by Syedbadeshah76 since 2026-11-30 12:20 UTC

## Handoff note
_Overwritten by `/handoff` or `/checkpoint`. The next session reads this first._
- **Checkpoint 30 Nov 2026 ~16:50 UTC by Syedbadeshah76 (WSL laptop). Baton held.** `main` = `7708786` (MOZREWARDS-D fix, CI 46457378885 green) + this progress commit. Nothing uncommitted. Chain rebased onto it and pushed, none on main yet, land in this order (each: CI green on its SHA, push the SHA to main, then its closing progress commit): `wip/P2-01` `b5fc1b7` (CI 46459145954) ← `wip/P2-02` `432a7fd` ← `wip/P2-03` `a2e2a02` ← `wip/P2-04` `6b2a2df` ← **`wip/fix-device-signal` `c6741e4`** (MOZREWARDS-E, migration 0043, security-reviewed: no BLOCK/HIGH; MEDIUM pre-existing → C-125, 2 LOW fixed) ← **`wip/P2-05` `c499950`** (step A1; re-created from `100d88c`, which carried P2-04's message and sat on `dcd889c`; same tree).
- **MOZREWARDS-D fixed** (KI-110): pdfkit's `#standard-fonts/*` via createRequire wasn't bundled; `scripts/bundle-cli.ts` rewrites it and fails the build on any leftover `#subpath`; test renders a receipt from a bundle in an empty temp dir. **MOZREWARDS-E fixed on its branch** (KI-111, DECISIONS 30 Nov): the fraud award check used an auth scope in the worker (no auth pool); now a count-only SECURITY DEFINER function under a system scope; regression test `asWorkerProcess` reproduces the staging error on the old code. Review found moz_worker's table-wide grants reach the identity tables (pre-existing) → C-125.
- **Nightly red (scheduled 46414736770)** = KI-70 contention (pixel7 celebration @perf 80 ms; spec-repeat 46455531450 15/15 green); FOLLOWUPS line added.
- **P2-05 next steps** (unchanged): B: migration **0044** (was 0043: `uploads`, `shop_gallery`, `upload_deletions`, logo/cover ids, receipt photo id; RLS + bypass tests), `POST /api/uploads`, atomic `submitUpload` + ETag pin, `images` job, cleanup job, receipt-photo route + 12-month purge, CSP `connect-src` + MinIO CORS, worker-only public write key, CDN dev twin. C: Settings page, C-61, C-96, E2E, screenshots, `gate:task P2-05`, security review.
- **Exact next step:** when CI 46459145954 (P2-01 `b5fc1b7`) is green: push `b5fc1b7` to main, then P2-01's closing commit (tick, SESSION_LOG, C-88 closed: D on main, E → C-124). Then P2-02, P2-03, P2-04 (closing commits: C-107; C-07, C-25, C-119), then `wip/fix-device-signal` (C-124 part 1; after its staging deploy check Sentry for MOZREWARDS-D/-E), then continue P2-05 step B.
- **Not yet tested:** CI on the rebased chain (`432a7fd`, `a2e2a02`, `6b2a2df`, `c6741e4`, `c499950`). Staging: receipt PDF and award check after the deploys (Sentry). Image thread under the bundled worker in the Docker image. Local container WebKit/iPhone runs need `--workers=1` (KI-104).
- **First for the next person:** `git switch wip/P2-05 && git merge --ff-only origin/wip/P2-05` (a forced update: if a local copy is older, `git reset --hard origin/wip/P2-05` after checking nothing local is lost); `pnpm install`; `pnpm db:migrate`. `.env.local` needs `S3_PRIVATE_BUCKET=moz-rewards-private` (KI-98). Human: H-08b (needed by P2-05's staging checks).
## Status
- **Phase:** **P2 next.** P1 — Core loyalty **closed 27 Nov** (human; demo walkthrough H-55 and side-by-side H-54 with the human). PD closed 25 Nov. P0 closed 17 Nov (human).
- **Current sub-phase:** **P2-A · Shop operations** (brief review done 28 Nov; P2-A CARRIED rows moved here; P2-B/P2-C rows stay in CARRIED_LATER until their sub-phase starts, DECISIONS 28 Nov). **P1 closed 27 Nov** (P1-18 closed fast 27 Nov; P1-D, P1-C 26–27 Nov; P1-B 25 Nov). PD-C closed 25 Nov.
- **GITHUB_MODE:** `free` (H-25, 9 Nov; ENGINEERING §16).
- **Target:** none: no deadline (human, 20 Nov 2026; CLAUDE.md "Pace").
- **Last updated:** 2026-11-30, Syedbadeshah76 (MOZREWARDS-D fixed on main; -E fixed on `wip/fix-device-signal`; P2 chain rebased, landing in order)
- **Staging and production:** one Hostinger VPS 72.61.17.208; staging live since 15 Nov (origin lock via Cloudflare proxy + firewall + AOP until launch, T-5). Production not deployed.

## Now
- **P1-D:** P1-14 closed 26 Nov (member QR, offline card); P1-15 closed 27 Nov (celebrations; C-86 fixed); P1-16 closed 27 Nov (rewards ready lists, redeem codes as HMAC, staff confirm on Requests, guessing budget, reward validity); P1-17 closed 27 Nov (nightly integrity reconciliation, admin trigger). **P1-D closed 27 Nov.** **P1-18 closed fast 27 Nov** (human).
- **P1-C:** closed 26 Nov (P1-10..P1-13, P1-19, the close; C-95 SSE through Cloudflare + Caddy verified on staging).
- **Staging live** (release `4a1a912` since 26 Nov, `c12dfc8` next once main's CI is green, P1-C close; real Sentry DSN verified 22 Nov; backups on: nightly dump, WAL, weekly base, drill): every release runs the demo sign-in check; weekly demo reset timer; auth-gated curls in deploy.yml. Demo guide `docs/DEMO_GUIDE.md`. Deploys succeed again (H-48 DSN real).
- **P1-B:** closed 25 Nov (P1-05..P1-09 + the close: reviews, QA fixes, Wallet header, H-49).
- **PD (Molten design):** PD-A closed 22 Nov; PD-B closed 23 Nov; **PD-C closed 25 Nov** (PD-11 closed fast, human; leftovers C-78, C-79, C-83 → P1-18, C-84, C-85 → P1-B close).

## Next (top 3)
1. Land the rebased chain in order, each on green CI: P2-01 (C-88), P2-02 (C-107), P2-03, P2-04 (C-07, C-25, C-119), `wip/fix-device-signal` (C-124), then P2-05 continues.
2. P2-05 step B (migration 0044, data + API + job + CDN twin), then step C (Settings page, C-61, C-96).
3. Human any time: H-08b (buckets, P2-05 staging checks), `.env.local` `S3_PRIVATE_BUCKET` (KI-98), `wsl --shutdown` (KI-97), H-45, H-53, H-38, H-51 (b).

## CARRIED (a task can't be ticked while a row targets it)
Rows that target P2–P5 live in `progress/CARRIED_LATER.md` (moved 23 Nov 2026, human-approved, to keep this file light): read it at every phase close and when a P2–P5 task starts, and move a phase's rows back here when that phase starts. The same rule applies there: a task can't be ticked while a row targets it.
| ID | From | To | Criterion | Proof |
|---|---|---|---|---|
| C-16 | B-CR-12 | passkey UI task | Passkey re-sign-in over a stale session | E2E |
| C-39 | P0-10 review | first P1 task that puts a menu, select or popover inside a Modal/SidePanel/BottomSheet | `Popover` portals to `<body>`, so inside a `showModal()` dialog it renders under the top layer and is inert: portal into the open dialog (or the top layer) and re-check placement | E2E: popover opened inside a modal is visible and clickable |
| C-07 | B-SEC-2 | P2-04 (invites) | No staff TOTP enrolment with the password alone (invite token). P0-16 part done: demo staff/admins are pre-enrolled; the staging seed check must then exempt only accounts with an open invite | integration |
| C-25 | B-SEC-9 (P0-19) | P2-04 | Creating a password credential for an existing user (staff invite) revokes that user's existing sessions, like trigger 0006 does on role changes | integration |
| C-61 | P1-05 | P2-05 | Loyalty main reward optional image (PRODUCT §6) via the upload pipeline (`main_reward.imageKey`); changing it is a rewards change (14 days' notice) | E2E + integration |
| C-88 | P1-B close (human 25 Nov: Sentry held until the first demo) | P2-01 | Sentry reviewed for every staging release since 22 Nov (**H-48b done 30 Nov**; MOZREWARDS-D fixed on `wip/fix-worker-staging` `7708786` (lands with P2-01); -E fix moved to C-124; -C → FOLLOWUPS): no unexplained new errors, each one fixed or a FOLLOWUPS line; the P1-B close and P1 close recorded Sentry as "deferred, H-48b" | H-48b done + SESSION_LOG |
| C-96 | P1-12 design check (MEDIUM 10) | P2-05 (moved at the P2-02 close, criterion now in P2-05, DECISIONS 28 Nov) | Approve form: optional receipt photo (`receiptPhotoKey`), accepted only as a key the server issued to this shop under `incoming/` through the SECURITY §8 presigned upload, never a free-form key; P1-12 ships without it | integration + E2E |
| C-107 | P1-15 (DESIGN §8.5 dashboard variant) | P2-02 (built on wip `d579446`, closes with the P2-02 tick) | After an approval the dashboard shows the receipt with the 400 ms print and no stamp bounce (`ReceiptCard print="dashboard"`, built in P1-15 and previewed on /dev/motion) | E2E: approve → receipt card printed (keyframes, 400 ms) |
| C-113 | main CI 46126763689 (28 Nov) | P2-16 (phase gate) | `[P1-18] Enter on a Wallet card` quarantined on desktop1440: Enter sometimes doesn't navigate (URL stays /wallet, wipe never starts); root-cause from the spec's failure diagnostics, then un-quarantine (KI-83) | spec-repeat desktop1440 ×20 green after the fix |
| C-114 | P2-02 (KI-96, T-13) | P2-16 (phase gate) | scan.spec J4 camera-frame tests (jsQR worker, BarcodeDetector, request waiting) quarantined on webkit + iphone14: the Linux WebKit canvas-stream mock camera gives the video no frame; replace or fix the mock source, remove `quarantineCameraFrames`; plus H-13 real-iPhone scan | spec-repeat webkit + iphone14 ×10 green for the three tests |
| C-119 | P2-03 (DECISIONS 29 Nov) | P2-04 | Owner toggles "Can reveal phone numbers" (`shop_staff.can_reveal_phone`, default off) per staff member; audit-logged; applies on the next reveal (criterion in P2-04) | integration + E2E |
| C-121 | P2-04 design check (Verify) | P2-11 | The staff invite mail uses the P2-11 template (P2-04 ships its own StaffInviteEmail); Mailpit shows it | E2E/Mailpit |
| C-122 | P2-04 design check MEDIUM 5 | P2-13 | Erasing a shop's last active owner: the shop_staff cascade passes the last-owner wall today; decide and test the answer ("transfer or close the shop first") | integration |
| C-123 | P2-04 design check MEDIUM 6 | P2-15 | Admin invites reuse the C-07 binding: an admin without TOTP can't enrol (the gate needs a staff invite); admin team invites must give the same invite-bound enrolment | integration + E2E |
| C-124 | C-88 (staging Sentry MOZREWARDS-E, 30 Nov) | P2-05 | The fraud award check runs in the worker: `wip/fix-device-signal` (stacked on `wip/P2-04`; migration 0043 `shared_device_sessions`, DECISIONS 30 Nov) lands on main after P2-04 and before P2-05; staging Sentry shows no new MOZREWARDS-E after its deploy | integration (`asWorkerProcess`) + Sentry |
| C-125 | MOZREWARDS-E security review MEDIUM (pre-existing, 30 Nov) | P2-A close (MEDIUM batch) | moz_worker holds `ALL TABLES` + default privileges (0009), so it can read identity tables (sessions, accounts incl. password hashes, two_factors secrets, verifications, passkeys): narrow it to what worker jobs use (P2-04 invite sweep: accounts, two_factors, sessions), via definer functions or column grants, never SELECT on `sessions.token`, `accounts.password`, `two_factors.secret` (SECURITY §4, §8) | integration grants test pinning moz_worker's identity-table privileges |

## Blockers
- Human: none blocking (H-48 human part done; staging deploys again). Now: H-45 (UptimeRobot staging monitors, after the `e9aa786` deploy), H-42 tail (delete the old `moz-backups` B2 key). Needed later: at the P0 close H-29 (`backup:verify`), H-13 (real devices), H-23 (drafts to the solicitor), H-14 (send demo notes).
- Technical: C-40, C-79 / T-7, C-83 / T-9, C-105 / T-12, C-106 and C-111 now block P2-16 (P1-18 fast close, human 27 Nov). Known risk: wal-g `wal-push` hangs without `ca-certificates` in the Postgres image (wal-g #2550).

## Map of the codebase
In **`progress/MAP.md`** (read when you need to locate code; add new important paths there).

## Last verified (30 Nov 2026)
_Latest evidence only (≤ 5 lines); older lines move to SESSION_LOG._
- MOZREWARDS-D `7708786` (main): bundle-cli 8/0 incl. bundled receipt render from an empty dir (old code: `Cannot find module '#standard-fonts/Helvetica'`); CI 46457378885 green. MOZREWARDS-E `c6741e4`: int fraud-award-check + rls 47/0 (old code: "no auth pool"). NOT VERIFIED: CI on the rebased chain; staging Sentry after deploy.
- P2-05 step A1 `100d88c`: unit images 22/0 + shop-settings 16/0 + bundle-cli 5/0; int uploads-presign 7/0 (MinIO: signed headers exact, 412 second PUT, 403 type/length/expired); typecheck + lint clean; pre-push `pnpm check` passed. NOT VERIFIED: CI on `100d88c`.
- P2-04 `620d17e`: `gate:task P2-04` PASS (unit 2487/0, int 2336/0, E2E Linux Chromium 9/0, sast); staff.spec container webkit + iphone14 + desktop1440 9/9 (`--workers=1`); CI 46419695206 green on `dcd889c`. NOT VERIFIED: CI on `620d17e`.
- P2-03 `4ccbe4a`: `gate:task P2-03` PASS (unit 2479/0, int 2155/0, E2E Linux Chromium 9/0); CI 46386866123 green.

## Follow-ups (LOW)
In **`progress/FOLLOWUPS.md`** (read when the owner task starts and at every sub-phase close).

## Open questions / assumptions
- Launch-tier numbers await the client's written confirmation (H-21). Loyalty defaults pending H-22.
- Not yet tested: passkey sign-in (real device), real email provider (keys set; first send on staging, P0-15).
