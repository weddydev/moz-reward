# PROGRESS — read this first every session

_Current state only, ≤ 120 lines. History goes to SESSION_LOG.md. AUDIT.md is frozen history (open items live here)._

## Baton
Baton: held by talha.syed since 2026-12-01 06:31 UTC

## Handoff note
_Overwritten by `/handoff` or `/checkpoint`. The next session reads this first._
- **Checkpoint 1 Dec 2026 ~07:40 UTC by talha.syed (Mac). Baton held by talha.syed.** `main` = this checkpoint (progress only). Nothing uncommitted. Branches:
- **🔴 First, after ~18:50 UTC: KI-118 then KI-120.** CI 46587088821 (`wip/fix-0042-owner` `2fbe94f`) and 46588016989 (`wip/P2-05` `528b9ad`) are **green except OSV** (cross-spawn 7.0.6, dev-only via eslint; 7.1.0 published 28 Nov 18:48 UTC, passes `minimumReleaseAge` at **1 Dec ~18:50 UTC**). Then: add `overrides: { "cross-spawn@<7.1.0": "^7.1.0" }` to pnpm-workspace.yaml + `pnpm install` on `wip/fix-0042-owner` (rebase it if main moved), push, CI green → push to main → staging Deploy succeeds (KI-120) → rebase `wip/P2-05` onto main (`--force-with-lease`). Staging deploys stay broken until then (staging only; production not deployed).
- **`wip/P2-05` HEAD `a209334`** (on main `c970faf`; CI pushed ~07:30 UTC, not read; OSV red expected). C3 part 2 done: `/dashboard/settings` page + cards in `src/features/settings/` (Profile, Photos + `Cropper.tsx`, Location + `PinMap.tsx`, Hours, Closures, Quick picks, Business, Notifications/Device/Plan in `NotificationsCard.tsx`; shared `SettingsCard.tsx`, `use-settings-save.ts`), CSP `img-src` tile origin only on `MAP_PAGE_PATHS` (`headers.ts` `mapTilesUrl`, `proxy.ts`), `pickVariant` in `src/server/images/cdn.ts`, DECISIONS 1 Dec (OSM tiles, crop ratios, HEIC), OSM in PROCESSOR_REGISTER §3 + COMPLIANCE.
- **Exact next step (P2-05 C4):** (1) look at the page first: production build, sign in as a demo owner, screenshots of `/dashboard/settings` and the cropper at 320/390/1440 (inspect: card spacing, the 46-size buttons in the hours rows at 320, the logo crop circle); fix what looks wrong. (2) C-96 client: the approve form's optional receipt photo via `uploadImage({ purpose: "receipt", waitForReady: false })` → `receiptPhotoKey`. (3) C-61: reward image on the Loyalty page through the pipeline (`main_reward.imageKey`, 14 days' notice). (4) E2E spec for settings (route `tile.openstreetmap.org` to a local PNG fixture; save each card; gallery cap 6; HEIC skip path; owner-only: staff gets 403/redirect), then `pnpm gate:task P2-05`, then `security-reviewer` on the whole P2-05 diff (P2-05 is on the security-relevant list), then close C-61, C-96, C-124 rows.
- **Tested this session:** `pnpm check` green (222 files, 2617 tests); `settings-cards.test.tsx` 9/0 (PinMap keys/drag/cancel/second finger/tile origin; closures past/duplicate/sorted; quick picks price parse + cap 8; hours overnight + copy Monday + server day error; location Find + postcodes down); headers 8/0, proxy 13/0 (tile origin only on `/dashboard/settings`), cdn 5/0. Lint + typecheck clean.
- **Not yet tested / NOT VERIFIED:** the Settings page has **not been rendered or looked at** (no build, no screenshot, no E2E yet); Cropper has no unit test (jsdom can't decode images; E2E in C4); CI on `a209334` not read; staging Deploy after KI-120; full `test:int` after 0046 (CI ran it green on `528b9ad`); staging Sentry after the deploy (C-124). Docker Desktop must be running for the pre-commit gitleaks hook on the Mac.
- **Worktrees:** none on this Mac besides the main checkout (`../moz-main` exists, branch `ckpt-main`, stale). Scratch remote `wip/dbg-P2-02-ripple` can be deleted (H-38).

## Status
- **Phase:** **P2 next.** P1 — Core loyalty **closed 27 Nov** (human; demo walkthrough H-55 and side-by-side H-54 with the human). PD closed 25 Nov. P0 closed 17 Nov (human).
- **Current sub-phase:** **P2-A · Shop operations** (brief review done 28 Nov; P2-A CARRIED rows moved here; P2-B/P2-C rows stay in CARRIED_LATER until their sub-phase starts, DECISIONS 28 Nov). **P1 closed 27 Nov** (P1-18 closed fast 27 Nov; P1-D, P1-C 26–27 Nov; P1-B 25 Nov). PD-C closed 25 Nov.
- **GITHUB_MODE:** `free` (H-25, 9 Nov; ENGINEERING §16).
- **Target:** none: no deadline (human, 20 Nov 2026; CLAUDE.md "Pace").
- **Last updated:** 2026-12-01, talha.syed (checkpoint: P2-05 C3 part 2 on wip `a209334`; KI-120 fix waits for OSV ~18:50 UTC)
- **Staging and production:** one Hostinger VPS 72.61.17.208; staging live since 15 Nov (origin lock via Cloudflare proxy + firewall + AOP until launch, T-5). Production not deployed.

## Now
- **P2-A:** **P2-01 closed 30 Nov** (Dashboard home: KPIs, Overview, live queue, visits chart, plan banner; C-88 closed with H-48b). **P2-02, P2-03, P2-04 closed 1 Dec** (landed on main on green CI). `wip/fix-device-signal` landed too (C-124 waits for the staging deploy + Sentry). P2-05 on `wip/P2-05` (C3 done; C4 next).
- **P1-D:** P1-14 closed 26 Nov (member QR, offline card); P1-15 closed 27 Nov (celebrations; C-86 fixed); P1-16 closed 27 Nov (rewards ready lists, redeem codes as HMAC, staff confirm on Requests, guessing budget, reward validity); P1-17 closed 27 Nov (nightly integrity reconciliation, admin trigger). **P1-D closed 27 Nov.** **P1-18 closed fast 27 Nov** (human).
- **P1-C:** closed 26 Nov (P1-10..P1-13, P1-19, the close; C-95 SSE through Cloudflare + Caddy verified on staging).
- **Staging live** (release `4a1a912` since 26 Nov, `c12dfc8` next once main's CI is green, P1-C close; real Sentry DSN verified 22 Nov; backups on: nightly dump, WAL, weekly base, drill): every release runs the demo sign-in check; weekly demo reset timer; auth-gated curls in deploy.yml. Demo guide `docs/DEMO_GUIDE.md`. Deploys succeed again (H-48 DSN real).
- **P1-B:** closed 25 Nov (P1-05..P1-09 + the close: reviews, QA fixes, Wallet header, H-49).
- **PD (Molten design):** PD-A closed 22 Nov; PD-B closed 23 Nov; **PD-C closed 25 Nov** (PD-11 closed fast, human; leftovers C-78, C-79, C-83 → P1-18, C-84, C-85 → P1-B close).

## Next (top 3)
1. After ~18:50 UTC: cross-spawn override (KI-118) on `wip/fix-0042-owner`, CI green → main → staging Deploy succeeds (KI-120); rebase `wip/P2-05` onto main.
2. P2-05 C4: render + screenshot the Settings page (320/390/1440) and fix; C-96 receipt photo client; C-61 reward image; settings E2E (OSM tiles routed to a fixture); `gate:task P2-05`; security review of the P2-05 diff.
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

## Blockers
- Human: none blocking (H-48 human part done; staging deploys again). Now: H-45 (UptimeRobot staging monitors, after the `e9aa786` deploy), H-42 tail (delete the old `moz-backups` B2 key). Needed later: at the P0 close H-29 (`backup:verify`), H-13 (real devices), H-23 (drafts to the solicitor), H-14 (send demo notes).
- Technical: C-40, C-79 / T-7, C-83 / T-9, C-105 / T-12, C-106 and C-111 now block P2-16 (P1-18 fast close, human 27 Nov). Known risk: wal-g `wal-push` hangs without `ca-certificates` in the Postgres image (wal-g #2550).

## Map of the codebase
In **`progress/MAP.md`** (read when you need to locate code; add new important paths there).

## Last verified (1 Dec 2026)
_Latest evidence only (≤ 5 lines); older lines move to SESSION_LOG._
- CI 46587088821 (`2fbe94f`) and 46588016989 (`528b9ad`): every job green except the OSV step (KI-118, expected until ~18:50 UTC).
- `wip/P2-05` `a209334`: `pnpm check` 222 files / 2617 tests green; settings cards 9/0, headers 8/0, proxy 13/0, cdn 5/0.
- NOT VERIFIED: the Settings page rendered (no screenshot yet); CI on `a209334`.

## Follow-ups (LOW)
In **`progress/FOLLOWUPS.md`** (read when the owner task starts and at every sub-phase close).

## Open questions / assumptions
- Launch-tier numbers await the client's written confirmation (H-21). Loyalty defaults pending H-22.
- Not yet tested: passkey sign-in (real device), real email provider (keys set; first send on staging, P0-15).
