# PROGRESS — read this first every session

_Current state only, ≤ 120 lines. History goes to SESSION_LOG.md. AUDIT.md is frozen history (open items live here)._

## Baton
Baton: free — last held by Syedbadeshah76, 2026-12-01 ~04:50 UTC

## Handoff note
_Overwritten by `/handoff` or `/checkpoint`. The next session reads this first._
- **Handoff 1 Dec 2026 ~04:50 UTC by Syedbadeshah76 (WSL laptop). Baton free.** `main` = this handoff (progress only). Nothing uncommitted. Two branches are pushed, with CI running:
- **🔴 First: `wip/fix-0042-owner` HEAD `2fbe94f`** (from main `c970faf`; CI 46587088821 running). **Staging deploys are broken on main**: Deploy 46568705884 (re-run) failed at migrations, `permission denied for schema public` on `ALTER FUNCTION … OWNER TO moz_invite` (0042, P2-04). Staging migrates as the non-superuser moz_owner and CI as the superuser (KI-120). The fix wraps 0042's three owner-change groups in `GRANT/REVOKE CREATE ON SCHEMA public` (edited in place, DECISIONS 1 Dec) and adds a `check-migrations` owner rule. When CI is green, push `2fbe94f` to main, check that the Deploy succeeds, then rebase `wip/P2-05` onto main. (The first Deploy attempt had failed earlier on a one-off SSH connect timeout; the re-run got past it.)
- **`wip/P2-05` HEAD `528b9ad`** (on main `c970faf`; CI just pushed, not read). CI 46572259094 on `9e7c286` was red twice: OSV (expected, KI-118: cross-spawn 7.1.0 ages past `minimumReleaseAge` at **1 Dec ~18:50 UTC**, then add `overrides: { "cross-spawn@<7.1.0": "^7.1.0" }` to pnpm-workspace.yaml + `pnpm install`), and `shop-guard.test.ts` catalog (0046's notify columns missing from the owner list: **fixed in `528b9ad`**, 6/6 locally).
- **Done this session:** KI-120 root-caused and fixed (above). P2-05 step C3 part 1 (`528b9ad`): `src/features/uploads/upload-client.ts` (presign → PUT with only browser-settable signed headers, no cookies → submit → poll; job refusals in words; `waitForReady:false` for receipt photos), `src/features/settings/crop.ts` (logo 1:1, cover 16:9, gallery 4:3; output ≤ 1024/1920/1280 px, PNG only for a logo that may be transparent), `src/lib/map-tiles.ts` (OSM raster tiles at z17, Web Mercator, `MAP_PAGE_PATHS = ["/dashboard/settings"]`), `src/features/settings/hours-model.ts` (week model, overnight windows, `00:00` = midnight, copy day).
- **Exact next step (P2-05 C3 part 2):** (1) DECISIONS line for the C3 choices not yet written: OSM tiles (OSMF, UK; free, attribution, light use; add a "third party, not processor" note next to postcodes.io in COMPLIANCE §2.3 / docs/compliance/PROCESSOR_REGISTER.md), crop ratios, HEIC skips the cropper when the browser can't decode it (the server centre-crops). (2) CSP: add `MAP_TILES.origin` to `img-src` only on `MAP_PAGE_PATHS` (`src/server/security/headers.ts` + `src/proxy.ts`, like `uploadUrl`; header unit tests; proxy change = full E2E on CI). (3) Components: `PinMap.tsx` (map drags under a fixed centre pin, arrow keys move it, attribution link, reduced motion), `Cropper.tsx` (canvas, `sourceRect`/`outputSize`/`outputType`), cards: Profile, Photos (logo/cover/gallery ≤ 6, reorder, remove), Location (`findPostcodeAction` + pin), Business (Place ID + helper link, VAT), Quick picks, Hours, Closures (date input + list), Notifications + weekly email + Sound toggle (`useSoundPreference`) + plan status read-only; page `src/app/(shop)/(pages)/dashboard/settings/page.tsx` reads `readSettingsPage(scope)` (StaffBoard pattern). Then C4 as before (approve-form photo C-96 client, C-61 reward image, E2E with tile requests routed to a local fixture, screenshots 320/390/1440, `gate:task P2-05`, security review of the whole P2-05 diff).
- **Tested this session:** KI-120 repro (scratch script: throwaway `imresamu/postgis:17-3.5`, `bootstrap.sql` as superuser, `migrate.ts --url-stdin` as moz_owner): main fails on 0042 exactly as staging; the fix applies all 44 migrations, owners right, moz_invite left without CREATE. `check-migrations.test.ts` 53/0. Unit: map-tiles 7, upload-client 16, crop 8, hours-model 6 (all green); `shop-guard.test.ts` 6/0; `tsc --noEmit` clean; pre-push `pnpm check` passed on both pushes.
- **Not yet tested:** CI on `2fbe94f` and `528b9ad`; staging Deploy after the fix lands; full `test:int` after 0046 (CI will run it); staging Sentry after the deploy (C-124). Local runs need `S3_PRIVATE_BUCKET=moz-rewards-private` until H-56. A fresh worktree has no `.env.local`, so its pre-push unit tests fail on env validation: push from `~/moz-reward`.
- **Worktrees:** `../moz-main` (handoff commits). Scratch remote `wip/dbg-P2-02-ripple` can be deleted (H-38).

## Status
- **Phase:** **P2 next.** P1 — Core loyalty **closed 27 Nov** (human; demo walkthrough H-55 and side-by-side H-54 with the human). PD closed 25 Nov. P0 closed 17 Nov (human).
- **Current sub-phase:** **P2-A · Shop operations** (brief review done 28 Nov; P2-A CARRIED rows moved here; P2-B/P2-C rows stay in CARRIED_LATER until their sub-phase starts, DECISIONS 28 Nov). **P1 closed 27 Nov** (P1-18 closed fast 27 Nov; P1-D, P1-C 26–27 Nov; P1-B 25 Nov). PD-C closed 25 Nov.
- **GITHUB_MODE:** `free` (H-25, 9 Nov; ENGINEERING §16).
- **Target:** none: no deadline (human, 20 Nov 2026; CLAUDE.md "Pace").
- **Last updated:** 2026-12-01, Syedbadeshah76 (handoff: KI-120 fix on `wip/fix-0042-owner` `2fbe94f`; P2-05 C3 part 1 on wip `528b9ad`)
- **Staging and production:** one Hostinger VPS 72.61.17.208; staging live since 15 Nov (origin lock via Cloudflare proxy + firewall + AOP until launch, T-5). Production not deployed.

## Now
- **P2-A:** **P2-01 closed 30 Nov** (Dashboard home: KPIs, Overview, live queue, visits chart, plan banner; C-88 closed with H-48b). **P2-02, P2-03, P2-04 closed 1 Dec** (landed on main on green CI). `wip/fix-device-signal` landed too (C-124 waits for the staging deploy + Sentry). P2-05 on `wip/P2-05`.
- **P1-D:** P1-14 closed 26 Nov (member QR, offline card); P1-15 closed 27 Nov (celebrations; C-86 fixed); P1-16 closed 27 Nov (rewards ready lists, redeem codes as HMAC, staff confirm on Requests, guessing budget, reward validity); P1-17 closed 27 Nov (nightly integrity reconciliation, admin trigger). **P1-D closed 27 Nov.** **P1-18 closed fast 27 Nov** (human).
- **P1-C:** closed 26 Nov (P1-10..P1-13, P1-19, the close; C-95 SSE through Cloudflare + Caddy verified on staging).
- **Staging live** (release `4a1a912` since 26 Nov, `c12dfc8` next once main's CI is green, P1-C close; real Sentry DSN verified 22 Nov; backups on: nightly dump, WAL, weekly base, drill): every release runs the demo sign-in check; weekly demo reset timer; auth-gated curls in deploy.yml. Demo guide `docs/DEMO_GUIDE.md`. Deploys succeed again (H-48 DSN real).
- **P1-B:** closed 25 Nov (P1-05..P1-09 + the close: reviews, QA fixes, Wallet header, H-49).
- **PD (Molten design):** PD-A closed 22 Nov; PD-B closed 23 Nov; **PD-C closed 25 Nov** (PD-11 closed fast, human; leftovers C-78, C-79, C-83 → P1-18, C-84, C-85 → P1-B close).

## Next (top 3)
1. CI on `wip/fix-0042-owner` `2fbe94f` green → push to main → staging Deploy succeeds (KI-120); rebase `wip/P2-05` onto main.
2. P2-05 C3 part 2 (DECISIONS + CSP tile origin + PinMap, Cropper, cards, page), then C4 (C-96 client, C-61, E2E, screenshots, gate, security review). After ~18:50 UTC: cross-spawn override (KI-118).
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
- Chain CI green: P2-02 `cbec5db` 46476608138, P2-03 `b001d69` 46476607684, P2-04 `9d190a7` 46476608520, fix-device-signal `6790baf` 46476609450; main push accepted by the hook on that verdict.
- `wip/P2-05` + fixes (pre-rebase `33ec1bc`): `test:int` 107 files 2424/0 (incl. backup-pipeline/verify/pitr, worker-process bundle, shop-landing guard that failed on CI 46478697701).
- Postcodes: unit 26/0, int postcode-lookup 3/0; bundle-cli 9/0. NOT VERIFIED: CI on `19abf5c`.

## Follow-ups (LOW)
In **`progress/FOLLOWUPS.md`** (read when the owner task starts and at every sub-phase close).

## Open questions / assumptions
- Launch-tier numbers await the client's written confirmation (H-21). Loyalty defaults pending H-22.
- Not yet tested: passkey sign-in (real device), real email provider (keys set; first send on staging, P0-15).
