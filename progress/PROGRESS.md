# PROGRESS — read this first every session

_Current state only, ≤ 120 lines. History goes to SESSION_LOG.md. AUDIT.md is frozen history (open items live here)._

## Baton
Baton: held by Syedbadeshah76 since 2026-12-01 09:38 UTC

## Handoff note
_Overwritten by `/handoff` or `/checkpoint`. The next session reads this first._
- **Checkpoint 2 Dec 2026 ~03:30 UTC by Syedbadeshah76 (WSL). Baton held.** Nothing uncommitted; every branch below pushed.
- **Landed on main 2 Dec (each commit CI-green on every job first):** `08f5a41` KI-118 (scoped overrides: cross-spawn 7.1.1, minimatch 11.0.9; OSV green) + KI-120 (0042 owner wrap) → **staging Deploy 46797692250 succeeded** (first since 30 Nov); then `83cb1e4` P2-05, `d8c966c` P2-06, `aaccf84` P2-07 (incl. 0049 owner wrap, below). **P2-06 and P2-07 ticked.**
- **P2-05 code is on main but NOT ticked: C-124 waits for the human** (staging Sentry: no new MOZREWARDS-E after the deploy of `08f5a41`/`aaccf84`; Claude has no Sentry API access). Then tick P2-05 and close C-124. C-61 and C-96 closed (landed with P2-05).
- **New `pnpm db:release-check`** (`scripts/release-db-check.ts`, on `wip/P2-A-close`, commit `d835242`): a release's DB steps on a throwaway Postgres (bootstrap, migrations as moz_owner, seed + `--reset` as moz_worker); in CI's tests job and `gate:task`. It caught **0049** (P2-07) with the KI-120 bug before staging did; fixed `aaccf84`. Passes on the full stack incl. 0050.
- **Main CI was red from P2-05 on (KI-130, found 2 Dec ~03:10 UTC):** main's image job (main only) failed, `cdn.ts` imports `infra/cdn/headers.json`, which `.dockerignore` dropped, so **staging Deploy was skipped for P2-05..P2-07** (staging still runs `08f5a41`). Fixed on the branch (`634b899`: re-include + `scripts/docker-context.test.ts` guard in `pnpm check`); local `docker build .` + `image-check.sh` pass.
- **`wip/P2-A-close` HEAD `634b899`** sits on main `49786dd`: MEDIUM batch C-125..C-128 + the release check (`d835242`) + KI-129 flake fix (`47b9279`) + KI-130 (`634b899`). CI on `634b899` **running, not read** (superseded 46800243861 on `47b9279`).
- **Exact next step:** (1) read CI on `634b899`; green → merge main's progress commits and push to main (hook takes a CI-green commit); then main CI incl. the image job and Deploy must go green (staging gets P2-05..P2-07). (2) Then ask the human for the C-124 Sentry check → tick P2-05. (3) `/subphase-complete P2-A`: reviews of unreviewed commits incl. `security-reviewer` on 0048/0049/0050 and the release check; QA on P2-05..P2-07 screens; close C-125..C-128 (C-127 R2 lifecycle with H-08b); logo fallback FOLLOWUPS line.
- **Not yet tested / NOT VERIFIED:** CI on `634b899`; main's image job and the staging deploy of P2-05..P2-07; staging Sentry (C-124); P2-06 kit rendered by the real worker image, printing, real-phone cropper.
- **This laptop:** `.env.local` still lacks `S3_PRIVATE_BUCKET` (H-56): prefix local test/gate/push commands with `S3_PRIVATE_BUCKET=moz-rewards-private` (KI-98). Worktrees: `../moz-main` on `main` (progress commits); `../moz-dbg` on `wip/dbg-settings-rsc` (scratch, can go now: `git worktree remove ../moz-dbg`). A worktree needs `node_modules` and `.env.local` symlinked (KI-128).

## Status
- **Phase:** **P2 next.** P1 — Core loyalty **closed 27 Nov** (human; demo walkthrough H-55 and side-by-side H-54 with the human). PD closed 25 Nov. P0 closed 17 Nov (human).
- **Current sub-phase:** **P2-A · Shop operations** (brief review done 28 Nov; P2-A CARRIED rows moved here; P2-B/P2-C rows stay in CARRIED_LATER until their sub-phase starts, DECISIONS 28 Nov). **P1 closed 27 Nov** (P1-18 closed fast 27 Nov; P1-D, P1-C 26–27 Nov; P1-B 25 Nov). PD-C closed 25 Nov.
- **GITHUB_MODE:** `free` (H-25, 9 Nov; ENGINEERING §16).
- **Target:** none: no deadline (human, 20 Nov 2026; CLAUDE.md "Pace").
- **Last updated:** 2026-12-02, Syedbadeshah76 (KI-130: main image job red since P2-05, fixed on `wip/P2-A-close` `634b899`, staging skipped P2-05..07 until it lands; P2-05/06/07 on main, P2-06 + P2-07 ticked, P2-05 waits on C-124 Sentry; db:release-check + KI-129 flake fix on `wip/P2-A-close` `47b9279`)
- **Staging and production:** one Hostinger VPS 72.61.17.208; staging live since 15 Nov (origin lock via Cloudflare proxy + firewall + AOP until launch, T-5). Production not deployed.

## Now
- **P2-A:** P2-01..P2-04 closed (30 Nov–1 Dec). **P2-06 and P2-07 closed 2 Dec** (landed on main on green CI). **P2-05 on main, tick waits for C-124** (human Sentry check). **P2-A close:** MEDIUM batch C-125..C-128 + `db:release-check` + KI-129 + KI-130 (image build fix) on `wip/P2-A-close` `634b899` (CI running); then `/subphase-complete P2-A`.
- **P1-D:** P1-14 closed 26 Nov (member QR, offline card); P1-15 closed 27 Nov (celebrations; C-86 fixed); P1-16 closed 27 Nov (rewards ready lists, redeem codes as HMAC, staff confirm on Requests, guessing budget, reward validity); P1-17 closed 27 Nov (nightly integrity reconciliation, admin trigger). **P1-D closed 27 Nov.** **P1-18 closed fast 27 Nov** (human).
- **P1-C:** closed 26 Nov (P1-10..P1-13, P1-19, the close; C-95 SSE through Cloudflare + Caddy verified on staging).
- **Staging live** (release `4a1a912` since 26 Nov, `c12dfc8` next once main's CI is green, P1-C close; real Sentry DSN verified 22 Nov; backups on: nightly dump, WAL, weekly base, drill): every release runs the demo sign-in check; weekly demo reset timer; auth-gated curls in deploy.yml. Demo guide `docs/DEMO_GUIDE.md`. Deploys succeed again (H-48 DSN real).
- **P1-B:** closed 25 Nov (P1-05..P1-09 + the close: reviews, QA fixes, Wallet header, H-49).
- **PD (Molten design):** PD-A closed 22 Nov; PD-B closed 23 Nov; **PD-C closed 25 Nov** (PD-11 closed fast, human; leftovers C-78, C-79, C-83 → P1-18, C-84, C-85 → P1-B close).

## Next (top 3)
1. Read CI on `wip/P2-A-close` `634b899`; green → main (main CI + image + Deploy green; KI-130). Human: C-124 staging Sentry check → tick P2-05.
2. `/subphase-complete P2-A` (reviews incl. security on 0048/0049/0050 + release check; QA on P2-05..P2-07 screens; close C-125..C-128). Human any time: H-08b, H-56, H-45, H-53, H-38, H-51 (b).

## CARRIED (a task can't be ticked while a row targets it)
Rows that target P2–P5 live in `progress/CARRIED_LATER.md` (moved 23 Nov 2026, human-approved, to keep this file light): read it at every phase close and when a P2–P5 task starts, and move a phase's rows back here when that phase starts. The same rule applies there: a task can't be ticked while a row targets it.
| ID | From | To | Criterion | Proof |
|---|---|---|---|---|
| C-16 | B-CR-12 | passkey UI task | Passkey re-sign-in over a stale session | E2E |
| C-39 | P0-10 review | first P1 task that puts a menu, select or popover inside a Modal/SidePanel/BottomSheet | `Popover` portals to `<body>`, so inside a `showModal()` dialog it renders under the top layer and is inert: portal into the open dialog (or the top layer) and re-check placement | E2E: popover opened inside a modal is visible and clickable |
| C-113 | main CI 46126763689 (28 Nov) | P2-16 (phase gate) | `[P1-18] Enter on a Wallet card` quarantined on desktop1440: Enter sometimes doesn't navigate (URL stays /wallet, wipe never starts); root-cause from the spec's failure diagnostics, then un-quarantine (KI-83) | spec-repeat desktop1440 ×20 green after the fix |
| C-114 | P2-02 (KI-96, T-13) | P2-16 (phase gate) | scan.spec J4 camera-frame tests (jsQR worker, BarcodeDetector, request waiting) quarantined on webkit + iphone14: the Linux WebKit canvas-stream mock camera gives the video no frame; replace or fix the mock source, remove `quarantineCameraFrames`; plus H-13 real-iPhone scan | spec-repeat webkit + iphone14 ×10 green for the three tests |
| C-121 | P2-04 design check (Verify) | P2-11 | The staff invite mail uses the P2-11 template (P2-04 ships its own StaffInviteEmail); Mailpit shows it | E2E/Mailpit |
| C-122 | P2-04 design check MEDIUM 5 | P2-13 | Erasing a shop's last active owner: the shop_staff cascade passes the last-owner wall today; decide and test the answer ("transfer or close the shop first") | integration |
| C-123 | P2-04 design check MEDIUM 6 | P2-15 | Admin invites reuse the C-07 binding: an admin without TOTP can't enrol (the gate needs a staff invite); admin team invites must give the same invite-bound enrolment | integration + E2E |
| C-124 | C-88 (staging Sentry MOZREWARDS-E, 30 Nov) | P2-05 | The fraud award check runs in the worker: `wip/fix-device-signal` (migration 0043 `shared_device_sessions`, DECISIONS 30 Nov) **landed on main 1 Dec**; staging Sentry shows no new MOZREWARDS-E after its deploy | integration (`asWorkerProcess`) + Sentry |
| C-125 | MOZREWARDS-E security review MEDIUM (pre-existing, 30 Nov) | P2-A close (MEDIUM batch) | moz_worker holds `ALL TABLES` + default privileges (0009), so it can read identity tables (sessions, accounts incl. password hashes, two_factors secrets, verifications, passkeys): narrow it to what worker jobs use (P2-04 invite sweep: accounts, two_factors, sessions), via definer functions or column grants, never SELECT on `sessions.token`, `accounts.password`, `two_factors.secret` (SECURITY §4, §8) | integration grants test pinning moz_worker's identity-table privileges · done on `wip/P2-A-close` `44885f6` (0050), closes when it lands |
| C-126 | P2-05 security review M1 (1 Dec) | P2-A close (MEDIUM batch) | RLS-alone tests for `uploads` and `shop_gallery`: both in rls.test.ts P0-20 AC1 `visible(...)` lists; unfiltered `UPDATE uploads … RETURNING` as another shop's owner/staff → 0 rows; same-shop staff unfiltered `purpose <> 'receipt'` → 0 rows | integration · done on `wip/P2-A-close` `44885f6`, closes when it lands |
| C-127 | P2-05 security review M2 (1 Dec) | P2-A close (MEDIUM batch) | Raw `incoming/` originals never outlive their row: delete before marking in `reject()`, delete on `scope_mismatch` (or sweep incoming for rejected/failed rows); `incoming/` expiry lifecycle (~2 days) in `infra/storage/` + MinIO twin, R2 with H-08b | integration + infra test · done on `wip/P2-A-close` (`6ea2988`, `7b7689c`); R2 lifecycle with H-08b |
| C-129 | P2-06 (DECISIONS 1 Dec "P2-06 step B") | P2-14 | Admin QR & NFC lists open `nfc_replacement` admin tasks and closes them: sent → old tag `replacement_sent`; replaced → task `done` (closed_by, audited); cancelled → tag back to `active` | integration + E2E |
| C-128 | P2-05 security review M3 (1 Dec) | P2-A close (MEDIUM batch) | `S3_PUBLIC_BASE_URL` / `S3_ENDPOINT` validated: URLs; staging/production https, `S3_PUBLIC_BASE_URL` required with an origin ≠ `APP_URL`'s (SECURITY §8 `cdn.` origin) | env unit tests · done on `wip/P2-A-close` `6ea2988`, closes when it lands |

## Blockers
- Human: none blocking (H-48 human part done; staging deploys again). Now: H-45 (UptimeRobot staging monitors, after the `e9aa786` deploy), H-42 tail (delete the old `moz-backups` B2 key). Needed later: at the P0 close H-29 (`backup:verify`), H-13 (real devices), H-23 (drafts to the solicitor), H-14 (send demo notes).
- Technical: C-40, C-79 / T-7, C-83 / T-9, C-105 / T-12, C-106 and C-111 now block P2-16 (P1-18 fast close, human 27 Nov). Known risk: wal-g `wal-push` hangs without `ca-certificates` in the Postgres image (wal-g #2550).

## Map of the codebase
In **`progress/MAP.md`** (read when you need to locate code; add new important paths there).

## Last verified (2 Dec 2026)
_Latest evidence only (≤ 5 lines); older lines move to SESSION_LOG._
- CI all jobs green: 46792724131 (`08f5a41`, OSV pass), 46793886766 (P2-05 `83cb1e4`), 46794662588 (P2-06 `d8c966c`), 46796103215 (P2-07 `aaccf84`; one confirmed flake, P1-14), 46795028277 (main `08f5a41`).
- Staging Deploy 46797692250 (`08f5a41`) succeeded: KI-120 fixed.
- `pnpm db:release-check` PASS on `d835242` (all migrations to 0050 as moz_owner, seed + reset as moz_worker); it failed on 0049 before `aaccf84`. Local OSV scan + `osv:gate` pass.
- NOT VERIFIED: CI on `634b899`; main image job + staging deploy of P2-05..P2-07 (KI-130); staging Sentry (C-124); a kit rendered by the real worker image.

## Follow-ups (LOW)
In **`progress/FOLLOWUPS.md`** (read when the owner task starts and at every sub-phase close).

## Open questions / assumptions
- Launch-tier numbers await the client's written confirmation (H-21). Loyalty defaults pending H-22.
- Not yet tested: passkey sign-in (real device), real email provider (keys set; first send on staging, P0-15).
