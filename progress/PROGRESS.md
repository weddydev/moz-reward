# PROGRESS — read this first every session

_Current state only, ≤ 120 lines. History goes to SESSION_LOG.md. AUDIT.md is frozen history (open items live here)._

## Baton
Baton: held by Syedbadeshah76 since 2026-11-30 12:20 UTC

## Handoff note
_Overwritten by `/handoff` or `/checkpoint`. The next session reads this first._
- **Checkpoint 30 Nov 2026 ~15:40 UTC by Syedbadeshah76 (WSL laptop). Baton held.** `main` = this checkpoint (progress only). Nothing uncommitted. Stacked wip branches, none on main yet: `wip/P2-01` `871bbe5` ← `wip/P2-02` `9279e36` ← `wip/P2-03` `4ccbe4a` ← `wip/P2-04` `620d17e` (CI 46428843090 green) ← **`wip/P2-05` `100d88c`** (pushed; step A1).
- **H-48b done 30 Nov** (human; probe MOZREWARDS-B resolved). Staging review found 2 worker bugs, both ~27 Nov, 7 events each, that **C-88 now waits on** (fix each, root cause first, on its own `wip/fix-*` from main or in P2-01's close): **MOZREWARDS-D** `Cannot find module '#standard-fonts/Helvetica'` in `/app/cli/worker.mjs` (receipt PDF render `src/server/jobs/receipt-pdf.ts` in the esbuild bundle: pdfkit's standard-font import map isn't resolved in `scripts/bundle-cli.ts`; receipt PDFs likely fail on staging) and **MOZREWARDS-E** `the worker process has no "auth" database pool` from `dbAs(worker)` (`src/server/db/client.ts:112`; some job path calls `dbAs("auth")`, candidates `recordAudit(dbAs("auth"))` in `auth/staff-login.ts`, `auth/admin-ip.ts`, `auth/auth.ts` reached from a worker job, e.g. the staff-lockout/invite email or sweep). MOZREWARDS-C → FOLLOWUPS.
- **P2-05 (security-relevant) step A1 on `wip/P2-05` `100d88c`:** security design check done 30 Nov (3 HIGH resolved in the design, DECISIONS 30 Nov "P2-05 upload pipeline design"; plan + MEDIUM/LOW list summarised there). Built: `src/server/images/process.ts` (+ fixture suite 18/0), `thread.ts` image thread (4/0), `incomingStorage` presign/head/capped GET (int 7/0 vs MinIO), `src/lib/shop-settings.ts` validators (16/0). **Next P2-05 steps:** B: migration 0043 (`uploads`, `shop_gallery`, `upload_deletions`, logo/cover upload ids, receipt photo id; RLS + bypass tests), `POST /api/uploads` (owner/staff per purpose, per-purpose limits, no-store, 1 KB JSON), atomic `submitUpload` + ETag pin, `images` job (reward image → ready only; goes live via the rewards change), cleanup job, receipt-photo route + 12-month purge, CSP `connect-src` S3 origin + MinIO CORS (`MINIO_API_CORS_ALLOW_ORIGIN`), worker-only public write key, CDN dev twin + `infra/cdn/headers.json`. C: Settings page (profile, photos + cropper, hours, closures, postcodes.io + map pin, Place ID, VAT, quick-picks, prefs, plan status), C-61, C-96, E2E, screenshots, `gate:task P2-05`, security review.
- **Exact next step:** fix MOZREWARDS-D and -E (above), CI green, then close P2-01 (C-88 SESSION_LOG line) and land P2-02..P2-04 in order (rebase, green CI, closing commit each); rebase `wip/P2-05` onto main after P2-04 lands. Then P2-05 step B.
- **Not yet tested:** CI on `wip/P2-05` `100d88c` (pushed this checkpoint). The image thread under the bundled worker (`cli/image-thread.mjs`, sharp external) has not run in the Docker image yet. Local container WebKit/iPhone runs need `--workers=1` (KI-104).
- **First for the next person:** `git switch wip/P2-05 && git merge --ff-only origin/wip/P2-05`; `pnpm install` (sharp, heic-decode, s3-request-presigner); `pnpm db:migrate`. `.env.local` needs `S3_PRIVATE_BUCKET=moz-rewards-private` (KI-98) or pass it in the shell. Human: H-08b (needed by P2-05's staging checks).
## Status
- **Phase:** **P2 next.** P1 — Core loyalty **closed 27 Nov** (human; demo walkthrough H-55 and side-by-side H-54 with the human). PD closed 25 Nov. P0 closed 17 Nov (human).
- **Current sub-phase:** **P2-A · Shop operations** (brief review done 28 Nov; P2-A CARRIED rows moved here; P2-B/P2-C rows stay in CARRIED_LATER until their sub-phase starts, DECISIONS 28 Nov). **P1 closed 27 Nov** (P1-18 closed fast 27 Nov; P1-D, P1-C 26–27 Nov; P1-B 25 Nov). PD-C closed 25 Nov.
- **GITHUB_MODE:** `free` (H-25, 9 Nov; ENGINEERING §16).
- **Target:** none: no deadline (human, 20 Nov 2026; CLAUDE.md "Pace").
- **Last updated:** 2026-11-30, Syedbadeshah76 (checkpoint: H-48b done, 2 staging worker bugs to fix for C-88; P2-05 step A1 on `wip/P2-05` `100d88c`)
- **Staging and production:** one Hostinger VPS 72.61.17.208; staging live since 15 Nov (origin lock via Cloudflare proxy + firewall + AOP until launch, T-5). Production not deployed.

## Now
- **P1-D:** P1-14 closed 26 Nov (member QR, offline card); P1-15 closed 27 Nov (celebrations; C-86 fixed); P1-16 closed 27 Nov (rewards ready lists, redeem codes as HMAC, staff confirm on Requests, guessing budget, reward validity); P1-17 closed 27 Nov (nightly integrity reconciliation, admin trigger). **P1-D closed 27 Nov.** **P1-18 closed fast 27 Nov** (human).
- **P1-C:** closed 26 Nov (P1-10..P1-13, P1-19, the close; C-95 SSE through Cloudflare + Caddy verified on staging).
- **Staging live** (release `4a1a912` since 26 Nov, `c12dfc8` next once main's CI is green, P1-C close; real Sentry DSN verified 22 Nov; backups on: nightly dump, WAL, weekly base, drill): every release runs the demo sign-in check; weekly demo reset timer; auth-gated curls in deploy.yml. Demo guide `docs/DEMO_GUIDE.md`. Deploys succeed again (H-48 DSN real).
- **P1-B:** closed 25 Nov (P1-05..P1-09 + the close: reviews, QA fixes, Wallet header, H-49).
- **PD (Molten design):** PD-A closed 22 Nov; PD-B closed 23 Nov; **PD-C closed 25 Nov** (PD-11 closed fast, human; leftovers C-78, C-79, C-83 → P1-18, C-84, C-85 → P1-B close).

## Next (top 3)
1. Fix staging worker bugs MOZREWARDS-D (bundled PDF font) and MOZREWARDS-E (`dbAs("auth")` in the worker), CI green → P2-01 close (C-88), then P2-02, P2-03, P2-04 rebased onto main in order, CI green, ticks (C-107 with P2-02; C-07, C-25, C-119 with P2-04).
2. P2-05 step B (data + API + job + CDN twin), then step C (Settings page, C-61, C-96).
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
| C-88 | P1-B close (human 25 Nov: Sentry held until the first demo) | P2-01 | Sentry reviewed for every staging release since 22 Nov (**H-48b done 30 Nov**; open: fix MOZREWARDS-D and -E; -C → FOLLOWUPS): no unexplained new errors, each one fixed or a FOLLOWUPS line; the P1-B close and P1 close recorded Sentry as "deferred, H-48b" | H-48b done + SESSION_LOG |
| C-96 | P1-12 design check (MEDIUM 10) | P2-05 (moved at the P2-02 close, criterion now in P2-05, DECISIONS 28 Nov) | Approve form: optional receipt photo (`receiptPhotoKey`), accepted only as a key the server issued to this shop under `incoming/` through the SECURITY §8 presigned upload, never a free-form key; P1-12 ships without it | integration + E2E |
| C-107 | P1-15 (DESIGN §8.5 dashboard variant) | P2-02 (built on wip `d579446`, closes with the P2-02 tick) | After an approval the dashboard shows the receipt with the 400 ms print and no stamp bounce (`ReceiptCard print="dashboard"`, built in P1-15 and previewed on /dev/motion) | E2E: approve → receipt card printed (keyframes, 400 ms) |
| C-113 | main CI 46126763689 (28 Nov) | P2-16 (phase gate) | `[P1-18] Enter on a Wallet card` quarantined on desktop1440: Enter sometimes doesn't navigate (URL stays /wallet, wipe never starts); root-cause from the spec's failure diagnostics, then un-quarantine (KI-83) | spec-repeat desktop1440 ×20 green after the fix |
| C-114 | P2-02 (KI-96, T-13) | P2-16 (phase gate) | scan.spec J4 camera-frame tests (jsQR worker, BarcodeDetector, request waiting) quarantined on webkit + iphone14: the Linux WebKit canvas-stream mock camera gives the video no frame; replace or fix the mock source, remove `quarantineCameraFrames`; plus H-13 real-iPhone scan | spec-repeat webkit + iphone14 ×10 green for the three tests |
| C-119 | P2-03 (DECISIONS 29 Nov) | P2-04 | Owner toggles "Can reveal phone numbers" (`shop_staff.can_reveal_phone`, default off) per staff member; audit-logged; applies on the next reveal (criterion in P2-04) | integration + E2E |
| C-121 | P2-04 design check (Verify) | P2-11 | The staff invite mail uses the P2-11 template (P2-04 ships its own StaffInviteEmail); Mailpit shows it | E2E/Mailpit |
| C-122 | P2-04 design check MEDIUM 5 | P2-13 | Erasing a shop's last active owner: the shop_staff cascade passes the last-owner wall today; decide and test the answer ("transfer or close the shop first") | integration |
| C-123 | P2-04 design check MEDIUM 6 | P2-15 | Admin invites reuse the C-07 binding: an admin without TOTP can't enrol (the gate needs a staff invite); admin team invites must give the same invite-bound enrolment | integration + E2E |

## Blockers
- Human: none blocking (H-48 human part done; staging deploys again). Now: H-45 (UptimeRobot staging monitors, after the `e9aa786` deploy), H-42 tail (delete the old `moz-backups` B2 key). Needed later: at the P0 close H-29 (`backup:verify`), H-13 (real devices), H-23 (drafts to the solicitor), H-14 (send demo notes).
- Technical: C-40, C-79 / T-7, C-83 / T-9, C-105 / T-12, C-106 and C-111 now block P2-16 (P1-18 fast close, human 27 Nov). Known risk: wal-g `wal-push` hangs without `ca-certificates` in the Postgres image (wal-g #2550).

## Map of the codebase
In **`progress/MAP.md`** (read when you need to locate code; add new important paths there).

## Last verified (30 Nov 2026)
_Latest evidence only (≤ 5 lines); older lines move to SESSION_LOG._
- P2-05 step A1 `100d88c`: unit images 22/0 + shop-settings 16/0 + bundle-cli 5/0; int uploads-presign 7/0 (MinIO: signed headers exact, 412 second PUT, 403 type/length/expired); typecheck + lint clean; pre-push `pnpm check` passed. NOT VERIFIED: CI on `100d88c`.
- P2-04 `620d17e`: `gate:task P2-04` PASS (unit 2487/0, int 2336/0, E2E Linux Chromium 9/0, sast); staff.spec container webkit + iphone14 + desktop1440 9/9 (`--workers=1`); CI 46419695206 green on `dcd889c`. NOT VERIFIED: CI on `620d17e`.
- P2-03 `4ccbe4a`: `gate:task P2-03` PASS (unit 2479/0, int 2155/0, E2E Linux Chromium 9/0); CI 46386866123 green.
- P2-02 `9279e36`: `gate:task P2-02` PASS; CI 46268560845 green.

## Follow-ups (LOW)
In **`progress/FOLLOWUPS.md`** (read when the owner task starts and at every sub-phase close).

## Open questions / assumptions
- Launch-tier numbers await the client's written confirmation (H-21). Loyalty defaults pending H-22.
- Not yet tested: passkey sign-in (real device), real email provider (keys set; first send on staging, P0-15).
