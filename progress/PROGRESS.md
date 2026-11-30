# PROGRESS — read this first every session

_Current state only, ≤ 120 lines. History goes to SESSION_LOG.md. AUDIT.md is frozen history (open items live here)._

## Baton
Baton: held by Syedbadeshah76 since 2026-11-30 12:20 UTC

## Handoff note
_Overwritten by `/handoff` or `/checkpoint`. The next session reads this first._
- **Checkpoint 30 Nov 2026 ~17:40 UTC by Syedbadeshah76 (WSL laptop). Baton held.** P2-05 **step B1 done** on `wip/P2-05` HEAD **`9acccc8`** (on `c499950`; pushed, CI not yet read): migration **0044** (`uploads` + `shop_gallery` + shops logo/cover upload ids + `receipts.photo_upload_id`, RLS + guards, 3 concurrent indexes), routes `POST /api/uploads`, `POST /api/uploads/submit`, `GET /api/uploads/state`, `images:process` job, hourly `scheduled:uploads-sweep`. DECISIONS "P2-05 upload rows" (one table with attached/released replaces the planned `upload_deletions`), KI-113, KI-114.
- **Chain CI (runs of 16:25) — 3 red, do these first, in order:** (1) **`wip/P2-02` `432a7fd` red**: `fx.spec.ts:326` "[PD-03] press kit … ripple from the press point" pixel7, ripple x off by **2.1 px** (limit 1.5), failed 4/4 incl. confirm-flakes; main's CI passes the same spec, so suspect P2-02's `src/components/ui/Overlay.tsx` change; root-cause with spec-repeat (`-f project=pixel7 -f grep="press kit"`) on `wip/P2-02` vs main. (2) **`wip/P2-03` `a2e2a02` red**: `redemption.spec.ts:518` J3 iphone14 `route.fetch: read ECONNRESET` (failed again in confirm-flakes). Fix ready on scratch **`wip/dbg-P2-03-fetch` `b1d6ee7`** (`tests/e2e/support/route-fetch.ts`: one retry on a reset socket, used in redemption + csp-injection specs); spec-repeat ×15 iphone14: baseline 46467983547 15/15 and fix 46470581007 15/15 (the reset only shows under CI load, so not reproduced alone). Cherry-pick `b1d6ee7` onto `wip/P2-03`, add **KI-112** (route.fetch keep-alive reset) to KNOWN_ISSUES, push once. (3) **`wip/P2-04` `6b2a2df` red**: perf job, celebrations.spec:621 desktop1440 long task **67/69/80 ms** (limit 65) failed 3× + vault.spec:607 pixel7 70 ms flaky. KI-70 recurring (FOLLOWUPS P2-A close line): find the script from the `[fx-trace]` LoAF line and split it, or widen with a DECISIONS line if it's noise. Green: `wip/fix-device-signal` `c6741e4`, `wip/P2-05` `c499950`.
- **Landing order unchanged:** P2-02 (C-107) → P2-03 → P2-04 (C-07, C-25, C-119) → `wip/fix-device-signal` (C-124) → P2-05. Each fix changes a branch, so rebase the branches above it and get a green run on each before it goes to main.
- **P2-05 next (B2):** CDN dev twin route `src/app/dev-cdn/[...key]` (stored Content-Type, `nosniff`, `Content-Disposition`, CSP `default-src 'none'`, never HTML/SVG; `DEV_CDN_PATH` in `src/server/images/cdn.ts`), CSP `connect-src` + MinIO/R2 CORS for the presigned PUT origin, worker-only public write key (env split), approve form `receiptPhotoUploadId` → `attachReceiptPhoto` + receipt insert (C-96), receipt-photo route for the shop team, header check test on CDN responses. Then C: Settings page, cropper, C-61, E2E, screenshots, `gate:task P2-05`, security review.
- **Not yet tested:** CI on `9acccc8`; full `test:int` (ran: uploads 16/0, uploads authz 39/0, shop-guard, jobs, receipts, approvals-db, rls, storage, presign: all green). Local runs need `S3_PRIVATE_BUCKET=moz-rewards-private` exported until H-56.
- **Worktrees on this laptop:** `../moz-dbg-fetch` (scratch, delete after the fix lands: `git worktree remove ../moz-dbg-fetch`), `../moz-main` (handoff commits). Local DB was reset (`pnpm db:reset`) for 0044.
## Status
- **Phase:** **P2 next.** P1 — Core loyalty **closed 27 Nov** (human; demo walkthrough H-55 and side-by-side H-54 with the human). PD closed 25 Nov. P0 closed 17 Nov (human).
- **Current sub-phase:** **P2-A · Shop operations** (brief review done 28 Nov; P2-A CARRIED rows moved here; P2-B/P2-C rows stay in CARRIED_LATER until their sub-phase starts, DECISIONS 28 Nov). **P1 closed 27 Nov** (P1-18 closed fast 27 Nov; P1-D, P1-C 26–27 Nov; P1-B 25 Nov). PD-C closed 25 Nov.
- **GITHUB_MODE:** `free` (H-25, 9 Nov; ENGINEERING §16).
- **Target:** none: no deadline (human, 20 Nov 2026; CLAUDE.md "Pace").
- **Last updated:** 2026-11-30, Syedbadeshah76 (P2-05 step B1 on wip `9acccc8`; chain CI: P2-02, P2-03, P2-04 red, fixes listed in the handoff)
- **Staging and production:** one Hostinger VPS 72.61.17.208; staging live since 15 Nov (origin lock via Cloudflare proxy + firewall + AOP until launch, T-5). Production not deployed.

## Now
- **P2-A:** **P2-01 closed 30 Nov** (Dashboard home: KPIs, Overview, live queue, visits chart, plan banner; C-88 closed with H-48b). P2-02..P2-04 built and gated on wip, landing in order.
- **P1-D:** P1-14 closed 26 Nov (member QR, offline card); P1-15 closed 27 Nov (celebrations; C-86 fixed); P1-16 closed 27 Nov (rewards ready lists, redeem codes as HMAC, staff confirm on Requests, guessing budget, reward validity); P1-17 closed 27 Nov (nightly integrity reconciliation, admin trigger). **P1-D closed 27 Nov.** **P1-18 closed fast 27 Nov** (human).
- **P1-C:** closed 26 Nov (P1-10..P1-13, P1-19, the close; C-95 SSE through Cloudflare + Caddy verified on staging).
- **Staging live** (release `4a1a912` since 26 Nov, `c12dfc8` next once main's CI is green, P1-C close; real Sentry DSN verified 22 Nov; backups on: nightly dump, WAL, weekly base, drill): every release runs the demo sign-in check; weekly demo reset timer; auth-gated curls in deploy.yml. Demo guide `docs/DEMO_GUIDE.md`. Deploys succeed again (H-48 DSN real).
- **P1-B:** closed 25 Nov (P1-05..P1-09 + the close: reviews, QA fixes, Wallet header, H-49).
- **PD (Molten design):** PD-A closed 22 Nov; PD-B closed 23 Nov; **PD-C closed 25 Nov** (PD-11 closed fast, human; leftovers C-78, C-79, C-83 → P1-18, C-84, C-85 → P1-B close).

## Next (top 3)
1. Fix the three red chain runs (handoff: P2-02 fx press kit, P2-03 route.fetch reset, P2-04 @perf 65 ms), then land P2-02 (C-107), P2-03, P2-04 (C-07, C-25, C-119), `wip/fix-device-signal` (C-124) in order, each on green CI.
2. P2-05 step B2 (CDN twin, CSP connect-src + CORS, worker-only write key, C-96 approve photo + route), then step C (Settings page, C-61).
3. Human any time: H-08b (buckets, P2-05 staging checks), H-56 (`.env.local` `S3_PRIVATE_BUCKET`, `wsl --shutdown`), H-45, H-53, H-38, H-51 (b).

## CARRIED (a task can't be ticked while a row targets it)
Rows that target P2–P5 live in `progress/CARRIED_LATER.md` (moved 23 Nov 2026, human-approved, to keep this file light): read it at every phase close and when a P2–P5 task starts, and move a phase's rows back here when that phase starts. The same rule applies there: a task can't be ticked while a row targets it.
| ID | From | To | Criterion | Proof |
|---|---|---|---|---|
| C-16 | B-CR-12 | passkey UI task | Passkey re-sign-in over a stale session | E2E |
| C-39 | P0-10 review | first P1 task that puts a menu, select or popover inside a Modal/SidePanel/BottomSheet | `Popover` portals to `<body>`, so inside a `showModal()` dialog it renders under the top layer and is inert: portal into the open dialog (or the top layer) and re-check placement | E2E: popover opened inside a modal is visible and clickable |
| C-07 | B-SEC-2 | P2-04 (invites) | No staff TOTP enrolment with the password alone (invite token). P0-16 part done: demo staff/admins are pre-enrolled; the staging seed check must then exempt only accounts with an open invite | integration |
| C-25 | B-SEC-9 (P0-19) | P2-04 | Creating a password credential for an existing user (staff invite) revokes that user's existing sessions, like trigger 0006 does on role changes | integration |
| C-61 | P1-05 | P2-05 | Loyalty main reward optional image (PRODUCT §6) via the upload pipeline (`main_reward.imageKey`); changing it is a rewards change (14 days' notice) | E2E + integration |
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
- P2-05 step B1 `9acccc8`: int uploads 16/0 (logo live with no EXIF/GPS/ICC/XMP in any output, newer-wins, rejected SVG, private receipt photo, scope mismatch, roles, cross-shop, submit/expiry, open cap, gallery 6 + job refuses a 7th, web-role walls, composite key, sweep), authz uploads 39/0, shop-guard 6/0, jobs/receipts/approvals-db/rls/storage/presign green; typecheck + lint clean. NOT VERIFIED: CI on `9acccc8`.
- Chain CI 30 Nov 16:25: `wip/fix-device-signal` `c6741e4` 46461716152 green; `wip/P2-05` `c499950` 46461717600 green; P2-02 46461717635, P2-03 46461715789, P2-04 46461718071 red (handoff).
- `wip/dbg-P2-03-fetch` `b1d6ee7`: spec-repeat iphone14 ×15 J3 green (46470581007); baseline 46467983547 also 15/15.
- MOZREWARDS-D `7708786` (main): CI 46457378885 green. MOZREWARDS-E `c6741e4`: int fraud-award-check + rls 47/0.

## Follow-ups (LOW)
In **`progress/FOLLOWUPS.md`** (read when the owner task starts and at every sub-phase close).

## Open questions / assumptions
- Launch-tier numbers await the client's written confirmation (H-21). Loyalty defaults pending H-22.
- Not yet tested: passkey sign-in (real device), real email provider (keys set; first send on staging, P0-15).
