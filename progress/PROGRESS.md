# PROGRESS — read this first every session

_Current state only, ≤ 120 lines. History goes to SESSION_LOG.md. AUDIT.md is frozen history (open items live here)._

## Baton
Baton: held by Syedbadeshah76 since 2026-12-01 09:38 UTC

## Handoff note
_Overwritten by `/handoff` or `/checkpoint`. The next session reads this first._
- **Checkpoint 1 Dec 2026 ~16:40 UTC by Syedbadeshah76 (WSL). Baton held.** `main` = this checkpoint (progress only). Nothing uncommitted or unpushed.
- **Four stacked branches:** `wip/P2-05` HEAD `507cc66` (on main `c970faf`; CI 46609810584 green except OSV, KI-118) → `wip/P2-06` HEAD `0105f14` (CI 46637524006: all green except OSV) → **`wip/P2-07` HEAD `d66d76d`** (CI on `8e695ea` was red: WebKit analytics CSV download, KI-124, and services branch coverage 89.66%; both fixed in `d66d76d`, **CI pushed ~16:30 UTC, not read**) → **`wip/P2-A-close` HEAD `6ea2988`** (started MEDIUM batch: C-127 incoming originals deleted before the row is finished + `infra/storage/private-bucket-lifecycle.json` 2-day `incoming/` expiry applied to MinIO by its healthcheck; C-128 `S3_ENDPOINT`/`S3_PUBLIC_BASE_URL` validated (URL; https + required + origin ≠ APP_URL outside local/test); `stubDeployedEnv` now sets deployed storage URLs. CI pushed ~16:35, not read; C-125, C-126 not started).
- **P2-06 built, gated, CI green except OSV, not landed** (steps A–C `d5d01a5` `b61266c` `77ef3e0`, `95e9ffe`, `0105f14`; migration 0048; C-129 → P2-14). Not security-relevant (review at the P2-A close).
- **P2-07 built, gated, not landed:** `5af9f72` analytics page (7/30/90 UK days, `?range=`, default 30; KPIs; daily charts visits, repeat rate, gold issued vs rewards redeemed, member growth, offer claims 0; owner-only top customers; aggregates-only CSV `GET /api/shops/<id>/analytics`), migration **0049** `shop_repeat_visitors` definer (owner moz_rls; moz_rls gains SELECT `ledger_entries (membership_id, created_at)`); `a1fda1a` definer pinned in rls.test + wall tests; `37ac0cb` axis labels by inline transform (check:bundle, KI-42) + check-client-bundle points to KI-42; `8e695ea` portal-page scan test timeout (KI-127). DECISIONS 1 Dec "P2-07 analytics"; KI-126 (shell header covers top-right page actions at lg), KI-127. Not on the security list: the new definer and the moz_rls grant are reviewed at the P2-A close (`security-reviewer` on 0049).
- **🔴 First, after ~18:50 UTC: KI-118 then KI-120** (unchanged): cross-spawn override on `wip/fix-0042-owner` (`2fbe94f`), CI green → main → staging Deploy succeeds → rebase `wip/P2-05` onto main (`--force-with-lease`), green CI → C-124 Sentry check → close P2-05 (tick, close C-61/C-96/C-124, drop FOLLOWUPS line 122). Until then OSV stays red on every wip run (read the other jobs).
- **Exact next step:** (1) read CI on `wip/P2-07` `d66d76d` and `wip/P2-A-close` `6ea2988` (expect only OSV red). (2) After ~18:50 UTC: KI-118 then KI-120 (above), then land the chain: rebase `wip/P2-05` onto main → green CI → C-124 → close P2-05; then `wip/P2-06` (rebase, green CI, gate stamp, main, tick); then `wip/P2-07` (rebase, `gate:task P2-07` again, tick). (3) P2-A close (`/subphase-complete`): finish the MEDIUM batch on `wip/P2-A-close` (rebase it onto main after P2-07 lands; C-125, C-126 still to do; C-127 needs its integration test for a failed delete leaving the row `submitted` + R2 lifecycle with H-08b), reviews incl. security on 0048/0049.
- **Tested this session:** `gate:task P2-07` **PASS** on `37ac0cb` (unit 2667, int 2702, build, check:bundle, SAST, task E2E 9/9 Linux Chromium); analytics.spec 3/3 local Chromium; int analytics 9 + rls + authz 26; scale test `tests/scale/analytics.scale.test.ts`: every P2-07 query < 100 ms on the 50k seed for 7/30/90 days (max 58 ms; report `.artifacts/p2-07-analytics-explain.txt`); screenshots P2-07 320/390/1440 + 90-day + empty + staff inspected (`.artifacts/screens/P2-07`). CI 46637524006 on `wip/P2-06` `0105f14` read: green except OSV.
- **Not yet tested / NOT VERIFIED:** CI on `wip/P2-07` `d66d76d` (WebKit analytics.spec with the KI-124 allow) and on `wip/P2-A-close` `6ea2988`; `d66d76d` tested locally: full `pnpm test:coverage` 5370 passed, thresholds met; analytics int 10/10; headers unit. `6ea2988`: uploads int + env unit 42/42, deployed-env specs 48/48, pre-push `pnpm check` PASS; MinIO lifecycle healthcheck not yet seen on a fresh `services:up`. P2-06 items as before (worker image kit render, printing, real-phone cropper); staging deploy (KI-120); staging Sentry (C-124).
- **This laptop:** `.env.local` still lacks `S3_PRIVATE_BUCKET` (H-56): prefix local test/gate commands with `S3_PRIVATE_BUCKET=moz-rewards-private` (KI-98). Worktree `../moz-main` is on `main` (progress commits).

## Status
- **Phase:** **P2 next.** P1 — Core loyalty **closed 27 Nov** (human; demo walkthrough H-55 and side-by-side H-54 with the human). PD closed 25 Nov. P0 closed 17 Nov (human).
- **Current sub-phase:** **P2-A · Shop operations** (brief review done 28 Nov; P2-A CARRIED rows moved here; P2-B/P2-C rows stay in CARRIED_LATER until their sub-phase starts, DECISIONS 28 Nov). **P1 closed 27 Nov** (P1-18 closed fast 27 Nov; P1-D, P1-C 26–27 Nov; P1-B 25 Nov). PD-C closed 25 Nov.
- **GITHUB_MODE:** `free` (H-25, 9 Nov; ENGINEERING §16).
- **Target:** none: no deadline (human, 20 Nov 2026; CLAUDE.md "Pace").
- **Last updated:** 2026-12-01, Syedbadeshah76 (checkpoint: P2-07 CI fixes `d66d76d`; MEDIUM batch started on `wip/P2-A-close` `6ea2988`; chain lands after KI-118)
- **Staging and production:** one Hostinger VPS 72.61.17.208; staging live since 15 Nov (origin lock via Cloudflare proxy + firewall + AOP until launch, T-5). Production not deployed.

## Now
- **P2-A:** **P2-01 closed 30 Nov** (Dashboard home: KPIs, Overview, live queue, visits chart, plan banner; C-88 closed with H-48b). **P2-02, P2-03, P2-04 closed 1 Dec** (landed on main on green CI). `wip/fix-device-signal` landed too (C-124 waits for the staging deploy + Sentry). P2-05 on `wip/P2-05` (C-61, C-96, gate, security review done; close waits on C-124 after the KI-118/KI-120 staging deploy). **P2-06 built on `wip/P2-06`** (stacked on P2-05; gate PASS, CI green except OSV; lands after P2-05). **P2-07 built on `wip/P2-07`** (stacked on P2-06; gate PASS; lands after P2-06).
- **P1-D:** P1-14 closed 26 Nov (member QR, offline card); P1-15 closed 27 Nov (celebrations; C-86 fixed); P1-16 closed 27 Nov (rewards ready lists, redeem codes as HMAC, staff confirm on Requests, guessing budget, reward validity); P1-17 closed 27 Nov (nightly integrity reconciliation, admin trigger). **P1-D closed 27 Nov.** **P1-18 closed fast 27 Nov** (human).
- **P1-C:** closed 26 Nov (P1-10..P1-13, P1-19, the close; C-95 SSE through Cloudflare + Caddy verified on staging).
- **Staging live** (release `4a1a912` since 26 Nov, `c12dfc8` next once main's CI is green, P1-C close; real Sentry DSN verified 22 Nov; backups on: nightly dump, WAL, weekly base, drill): every release runs the demo sign-in check; weekly demo reset timer; auth-gated curls in deploy.yml. Demo guide `docs/DEMO_GUIDE.md`. Deploys succeed again (H-48 DSN real).
- **P1-B:** closed 25 Nov (P1-05..P1-09 + the close: reviews, QA fixes, Wallet header, H-49).
- **PD (Molten design):** PD-A closed 22 Nov; PD-B closed 23 Nov; **PD-C closed 25 Nov** (PD-11 closed fast, human; leftovers C-78, C-79, C-83 → P1-18, C-84, C-85 → P1-B close).

## Next (top 3)
1. Read CI on `wip/P2-07` `d66d76d` and `wip/P2-A-close` `6ea2988`. After ~18:50 UTC: cross-spawn override (KI-118) on `wip/fix-0042-owner`, CI green → main → staging Deploy succeeds (KI-120).
2. Land the chain: rebase `wip/P2-05` onto main, green CI, C-124 Sentry check, close P2-05; then `wip/P2-06`, then `wip/P2-07` (rebase, green CI, gate, land, tick each).
3. P2-A close (`/subphase-complete`: MEDIUM batch C-125..C-128, reviews of unreviewed commits incl. security on 0048/0049). Human any time: H-08b, H-56, H-45, H-53, H-38, H-51 (b).

## CARRIED (a task can't be ticked while a row targets it)
Rows that target P2–P5 live in `progress/CARRIED_LATER.md` (moved 23 Nov 2026, human-approved, to keep this file light): read it at every phase close and when a P2–P5 task starts, and move a phase's rows back here when that phase starts. The same rule applies there: a task can't be ticked while a row targets it.
| ID | From | To | Criterion | Proof |
|---|---|---|---|---|
| C-16 | B-CR-12 | passkey UI task | Passkey re-sign-in over a stale session | E2E |
| C-39 | P0-10 review | first P1 task that puts a menu, select or popover inside a Modal/SidePanel/BottomSheet | `Popover` portals to `<body>`, so inside a `showModal()` dialog it renders under the top layer and is inert: portal into the open dialog (or the top layer) and re-check placement | E2E: popover opened inside a modal is visible and clickable |
| C-61 | P1-05 | P2-05 | Loyalty main reward optional image (PRODUCT §6) via the upload pipeline (`main_reward.imageKey`); changing it is a rewards change (14 days' notice) | E2E + integration |
| C-96 | P1-12 design check (MEDIUM 10) | P2-05 (moved at the P2-02 close, criterion now in P2-05, DECISIONS 28 Nov) | Approve form: optional receipt photo (`receiptPhotoKey`), accepted only as a key the server issued to this shop under `incoming/` through the SECURITY §8 presigned upload, never a free-form key; P1-12 ships without it | integration + E2E |
| C-113 | main CI 46126763689 (28 Nov) | P2-16 (phase gate) | `[P1-18] Enter on a Wallet card` quarantined on desktop1440: Enter sometimes doesn't navigate (URL stays /wallet, wipe never starts); root-cause from the spec's failure diagnostics, then un-quarantine (KI-83) | spec-repeat desktop1440 ×20 green after the fix |
| C-114 | P2-02 (KI-96, T-13) | P2-16 (phase gate) | scan.spec J4 camera-frame tests (jsQR worker, BarcodeDetector, request waiting) quarantined on webkit + iphone14: the Linux WebKit canvas-stream mock camera gives the video no frame; replace or fix the mock source, remove `quarantineCameraFrames`; plus H-13 real-iPhone scan | spec-repeat webkit + iphone14 ×10 green for the three tests |
| C-121 | P2-04 design check (Verify) | P2-11 | The staff invite mail uses the P2-11 template (P2-04 ships its own StaffInviteEmail); Mailpit shows it | E2E/Mailpit |
| C-122 | P2-04 design check MEDIUM 5 | P2-13 | Erasing a shop's last active owner: the shop_staff cascade passes the last-owner wall today; decide and test the answer ("transfer or close the shop first") | integration |
| C-123 | P2-04 design check MEDIUM 6 | P2-15 | Admin invites reuse the C-07 binding: an admin without TOTP can't enrol (the gate needs a staff invite); admin team invites must give the same invite-bound enrolment | integration + E2E |
| C-124 | C-88 (staging Sentry MOZREWARDS-E, 30 Nov) | P2-05 | The fraud award check runs in the worker: `wip/fix-device-signal` (migration 0043 `shared_device_sessions`, DECISIONS 30 Nov) **landed on main 1 Dec**; staging Sentry shows no new MOZREWARDS-E after its deploy | integration (`asWorkerProcess`) + Sentry |
| C-125 | MOZREWARDS-E security review MEDIUM (pre-existing, 30 Nov) | P2-A close (MEDIUM batch) | moz_worker holds `ALL TABLES` + default privileges (0009), so it can read identity tables (sessions, accounts incl. password hashes, two_factors secrets, verifications, passkeys): narrow it to what worker jobs use (P2-04 invite sweep: accounts, two_factors, sessions), via definer functions or column grants, never SELECT on `sessions.token`, `accounts.password`, `two_factors.secret` (SECURITY §4, §8) | integration grants test pinning moz_worker's identity-table privileges |
| C-126 | P2-05 security review M1 (1 Dec) | P2-A close (MEDIUM batch) | RLS-alone tests for `uploads` and `shop_gallery`: both in rls.test.ts P0-20 AC1 `visible(...)` lists; unfiltered `UPDATE uploads … RETURNING` as another shop's owner/staff → 0 rows; same-shop staff unfiltered `purpose <> 'receipt'` → 0 rows | integration |
| C-127 | P2-05 security review M2 (1 Dec) | P2-A close (MEDIUM batch) | Raw `incoming/` originals never outlive their row: delete before marking in `reject()`, delete on `scope_mismatch` (or sweep incoming for rejected/failed rows); `incoming/` expiry lifecycle (~2 days) in `infra/storage/` + MinIO twin, R2 with H-08b | integration + infra test |
| C-129 | P2-06 (DECISIONS 1 Dec "P2-06 step B") | P2-14 | Admin QR & NFC lists open `nfc_replacement` admin tasks and closes them: sent → old tag `replacement_sent`; replaced → task `done` (closed_by, audited); cancelled → tag back to `active` | integration + E2E |
| C-128 | P2-05 security review M3 (1 Dec) | P2-A close (MEDIUM batch) | `S3_PUBLIC_BASE_URL` / `S3_ENDPOINT` validated: URLs; staging/production https, `S3_PUBLIC_BASE_URL` required with an origin ≠ `APP_URL`'s (SECURITY §8 `cdn.` origin) | env unit tests |

## Blockers
- Human: none blocking (H-48 human part done; staging deploys again). Now: H-45 (UptimeRobot staging monitors, after the `e9aa786` deploy), H-42 tail (delete the old `moz-backups` B2 key). Needed later: at the P0 close H-29 (`backup:verify`), H-13 (real devices), H-23 (drafts to the solicitor), H-14 (send demo notes).
- Technical: C-40, C-79 / T-7, C-83 / T-9, C-105 / T-12, C-106 and C-111 now block P2-16 (P1-18 fast close, human 27 Nov). Known risk: wal-g `wal-push` hangs without `ca-certificates` in the Postgres image (wal-g #2550).

## Map of the codebase
In **`progress/MAP.md`** (read when you need to locate code; add new important paths there).

## Last verified (1 Dec 2026)
_Latest evidence only (≤ 5 lines); older lines move to SESSION_LOG._
- `pnpm gate:task P2-07` PASS on `wip/P2-07` `37ac0cb` (unit 2667/0, int 2702/0, build, check:bundle, SAST, task E2E 9/9 Linux Chromium).
- P2-07 scale: every analytics query < 100 ms on the 50k seed, 7/30/90 days (max 58 ms, the 0049 definer at 90 days; 150 ms before under RLS).
- CI 46637524006 on `wip/P2-06` `0105f14`: all jobs green except OSV (KI-118). `pnpm gate:task P2-06` PASS on `77ef3e0`.
- NOT VERIFIED: CI on `wip/P2-07` `d66d76d` and `wip/P2-A-close` `6ea2988`; staging deploy and Sentry (C-124); a kit rendered by the real worker image.

## Follow-ups (LOW)
In **`progress/FOLLOWUPS.md`** (read when the owner task starts and at every sub-phase close).

## Open questions / assumptions
- Launch-tier numbers await the client's written confirmation (H-21). Loyalty defaults pending H-22.
- Not yet tested: passkey sign-in (real device), real email provider (keys set; first send on staging, P0-15).
