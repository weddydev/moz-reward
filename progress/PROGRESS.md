# PROGRESS — read this first every session

_Current state only, ≤ 120 lines. History goes to SESSION_LOG.md. AUDIT.md is frozen history (open items live here)._

## Baton
Baton: free — last held by talha.syed, 2026-12-01 08:55 UTC

## Handoff note
_Overwritten by `/handoff` or `/checkpoint`. The next session reads this first._
- **Handoff 1 Dec 2026 ~08:55 UTC by talha.syed (Mac). Baton free.** `main` = this handoff (progress only). Nothing uncommitted or unpushed. Last CI: run 46609810584 on `wip/P2-05` `507cc66` **still running** at handoff (previous 46605052550 on `4795ec8`: red only on OSV (KI-118, expected) and the WebKit settings test fixed in `507cc66`). No new env vars, migrations to run (`pnpm db:migrate` applies 0047 on the branch) or seeds.
- **🔴 First, after ~18:50 UTC: KI-118 then KI-120** (unchanged): cross-spawn override on `wip/fix-0042-owner` (`2fbe94f`), CI green → main → staging Deploy succeeds → rebase `wip/P2-05` onto main (`--force-with-lease`). Until then OSV stays red on every wip run (only that step; read the other jobs).
- **`wip/P2-05` HEAD `507cc66`** (on main `c970faf`; CI pushed ~08:45 UTC, not read). This session: `4795ec8` C4 part 3 = **C-61 done** (migration 0047 `main_reward_upload_id` + `main_reward.imageKey`, guard + pair CHECK + 20 h attach window; save resolves `rewardImageUploadId`, a rewards change with 14 days' notice; `RewardPictureField` + preview; reward images square; DECISIONS 1 Dec; KI-122 NULL CHECK) + WebKit fixes (export guardAllow KI-124); `288da6d` gate fix (Linux-container forwarder also forwards the storage port, KI-125) + security review findings in FOLLOWUPS; `507cc66` settings.spec reloads only once no `_rsc=` fetch is open (KI-52 update; CI 46605052550 was red only on it + OSV).
- **Gate + review done:** `pnpm gate:task P2-05` **PASS** on `288da6d` (unit 2630, int 2612, task E2E 15/15 Linux Chromium); security-reviewer on the whole P2-05 diff: **no BLOCK/HIGH**, M1–M3 → CARRIED C-126..C-128 (P2-A MEDIUM batch), 10 LOW in FOLLOWUPS.
- **Exact next step:** (1) read CI on `507cc66`: expect only OSV red; WebKit settings.spec "every card saves" must be green (if red: spec-repeat webkit, TESTING §10). (2) After ~18:50 UTC: KI-118/KI-120 → main → staging deploy → rebase `wip/P2-05` onto main, push, green CI → check staging Sentry for new MOZREWARDS-E (closes C-124). (3) Close P2-05: push to main via the hook (gate stamp may need `gate:task P2-05` again after the rebase), then the closing commit on main: tick PHASES, close C-61/C-96/C-124 rows, SESSION_LOG. FOLLOWUPS line 122 (0039 VALIDATE / owner_writable) is done on the branch: drop it at the close.
- **Tested this session:** gate:task above; int reward-image 9/0 + loyalty/uploads/receipt-photo 47/0; unit loyalty 130/0, images 27/0, e2e-linux 6/0; E2E Chromium (host) loyalty-settings 4/4 incl. C-61, export on webkit 1/1, settings "every card saves" webkit + iphone14 ×3 6/6; screenshots loyalty-reward-picture 320/1440 inspected.
- **Not yet tested / NOT VERIFIED:** CI on `507cc66` (WebKit verdict of the settings fix and C-61 on iphone14/pixel7); the cropper on a real phone; staging Deploy (KI-120); staging Sentry (C-124). Local E2E timings unreliable while the Mac's load is high (load avg 74 at 08:00 from Bitdefender/MDM/Teams, KI-123).
- **Worktrees:** `../moz-main` (branch `ckpt-main`, used for progress commits). Scratch remote `wip/dbg-P2-02-ripple` can be deleted (H-38). Local helper `.artifacts/split.mjs` (git-ignored) splits tall screenshots.

## Status
- **Phase:** **P2 next.** P1 — Core loyalty **closed 27 Nov** (human; demo walkthrough H-55 and side-by-side H-54 with the human). PD closed 25 Nov. P0 closed 17 Nov (human).
- **Current sub-phase:** **P2-A · Shop operations** (brief review done 28 Nov; P2-A CARRIED rows moved here; P2-B/P2-C rows stay in CARRIED_LATER until their sub-phase starts, DECISIONS 28 Nov). **P1 closed 27 Nov** (P1-18 closed fast 27 Nov; P1-D, P1-C 26–27 Nov; P1-B 25 Nov). PD-C closed 25 Nov.
- **GITHUB_MODE:** `free` (H-25, 9 Nov; ENGINEERING §16).
- **Target:** none: no deadline (human, 20 Nov 2026; CLAUDE.md "Pace").
- **Last updated:** 2026-12-01, talha.syed (checkpoint: P2-05 C-61 done, gate PASS, security review done on wip `507cc66`; close waits on C-124 / KI-118)
- **Staging and production:** one Hostinger VPS 72.61.17.208; staging live since 15 Nov (origin lock via Cloudflare proxy + firewall + AOP until launch, T-5). Production not deployed.

## Now
- **P2-A:** **P2-01 closed 30 Nov** (Dashboard home: KPIs, Overview, live queue, visits chart, plan banner; C-88 closed with H-48b). **P2-02, P2-03, P2-04 closed 1 Dec** (landed on main on green CI). `wip/fix-device-signal` landed too (C-124 waits for the staging deploy + Sentry). P2-05 on `wip/P2-05` (C-61, C-96, gate, security review done; close waits on C-124 after the KI-118/KI-120 staging deploy).
- **P1-D:** P1-14 closed 26 Nov (member QR, offline card); P1-15 closed 27 Nov (celebrations; C-86 fixed); P1-16 closed 27 Nov (rewards ready lists, redeem codes as HMAC, staff confirm on Requests, guessing budget, reward validity); P1-17 closed 27 Nov (nightly integrity reconciliation, admin trigger). **P1-D closed 27 Nov.** **P1-18 closed fast 27 Nov** (human).
- **P1-C:** closed 26 Nov (P1-10..P1-13, P1-19, the close; C-95 SSE through Cloudflare + Caddy verified on staging).
- **Staging live** (release `4a1a912` since 26 Nov, `c12dfc8` next once main's CI is green, P1-C close; real Sentry DSN verified 22 Nov; backups on: nightly dump, WAL, weekly base, drill): every release runs the demo sign-in check; weekly demo reset timer; auth-gated curls in deploy.yml. Demo guide `docs/DEMO_GUIDE.md`. Deploys succeed again (H-48 DSN real).
- **P1-B:** closed 25 Nov (P1-05..P1-09 + the close: reviews, QA fixes, Wallet header, H-49).
- **PD (Molten design):** PD-A closed 22 Nov; PD-B closed 23 Nov; **PD-C closed 25 Nov** (PD-11 closed fast, human; leftovers C-78, C-79, C-83 → P1-18, C-84, C-85 → P1-B close).

## Next (top 3)
1. After ~18:50 UTC: cross-spawn override (KI-118) on `wip/fix-0042-owner`, CI green → main → staging Deploy succeeds (KI-120); rebase `wip/P2-05` onto main.
2. Read CI on `507cc66`; after the staging deploy, C-124 Sentry check; close P2-05 (tick, close C-61/C-96/C-124).
3. After main's deploy: staging Sentry shows no new MOZREWARDS-E (C-124). Human any time: H-08b, H-56, H-45, H-53, H-38, H-51 (b).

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
| C-128 | P2-05 security review M3 (1 Dec) | P2-A close (MEDIUM batch) | `S3_PUBLIC_BASE_URL` / `S3_ENDPOINT` validated: URLs; staging/production https, `S3_PUBLIC_BASE_URL` required with an origin ≠ `APP_URL`'s (SECURITY §8 `cdn.` origin) | env unit tests |

## Blockers
- Human: none blocking (H-48 human part done; staging deploys again). Now: H-45 (UptimeRobot staging monitors, after the `e9aa786` deploy), H-42 tail (delete the old `moz-backups` B2 key). Needed later: at the P0 close H-29 (`backup:verify`), H-13 (real devices), H-23 (drafts to the solicitor), H-14 (send demo notes).
- Technical: C-40, C-79 / T-7, C-83 / T-9, C-105 / T-12, C-106 and C-111 now block P2-16 (P1-18 fast close, human 27 Nov). Known risk: wal-g `wal-push` hangs without `ca-certificates` in the Postgres image (wal-g #2550).

## Map of the codebase
In **`progress/MAP.md`** (read when you need to locate code; add new important paths there).

## Last verified (1 Dec 2026)
_Latest evidence only (≤ 5 lines); older lines move to SESSION_LOG._
- `pnpm gate:task P2-05` PASS on `wip/P2-05` `288da6d` (unit 2630/0, int 2612/0, build, check:bundle, SAST, task E2E 15/15 Linux Chromium).
- CI 46605052550 (`4795ec8`): all jobs green except OSV (KI-118) and WebKit settings.spec "every card saves" (fixed in `507cc66`, 6/6 locally on webkit + iphone14).
- Security review of the whole P2-05 diff: no BLOCK/HIGH; C-126..C-128 MEDIUM, 10 LOW in FOLLOWUPS.
- NOT VERIFIED: CI on `507cc66`; staging deploy and Sentry (C-124).

## Follow-ups (LOW)
In **`progress/FOLLOWUPS.md`** (read when the owner task starts and at every sub-phase close).

## Open questions / assumptions
- Launch-tier numbers await the client's written confirmation (H-21). Loyalty defaults pending H-22.
- Not yet tested: passkey sign-in (real device), real email provider (keys set; first send on staging, P0-15).
