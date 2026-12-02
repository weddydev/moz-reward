# PROGRESS — read this first every session

_Current state only, ≤ 120 lines. History goes to SESSION_LOG.md. AUDIT.md is frozen history (open items live here)._

## Baton
Baton: free — last held by Syedbadeshah76, 2026-12-02 05:30 UTC

## Handoff note
_Overwritten by `/handoff` or `/checkpoint`. The next session reads this first._
- **Handed over by Syedbadeshah76 (WSL), 2 Dec 2026 ~05:30 UTC. Baton free.** Nothing uncommitted; every branch pushed.
- **Finished this session:** (1) **KI-130**: main CI was red from P2-05 on (image job, main only: `cdn.ts` imports `infra/cdn/headers.json`, dropped by `.dockerignore`), so Deploy skipped P2-05..P2-07; fixed + `scripts/docker-context.test.ts` guard. (2) **KI-84 recurred** in the KI-129 member-card fix (3-item `guardAllow` = Playwright's `[value, options]`): one pattern + `tests/support/guard-allow.test.ts`. (3) **P2-A close reviews:** security PASS (L1 nested secrets in `.dockerignore` fixed, 2 LOW → FOLLOWUPS); code APPROVE WITH FIXES: HIGH (scan award dropped its receipt photo, C-96), M2 (CDN URL required for either bucket), M3 (stalled sweep under the row lock) fixed in `f408f08`, re-review APPROVE; LOWs → FOLLOWUPS. (4) **`wip/P2-A-close` landed on main** as merge `9c9fca6` (code identical to `f408f08`, CI 46808115546 green on every job): C-125, C-126, C-128 closed; C-127 closed except the R2 lifecycle (H-08b).
- **Half-done: `/subphase-complete P2-A`.** Done: reviews (step 4). Left: (a) read main CI + Deploy for the handoff commit (should be the first green main image job since P2-05; staging then gets P2-05..P2-07); (b) staging smoke on P2-01..P2-07 screens; (c) QA (`qa-engineer`) + design review of P2-01..P2-07 screens; (d) human C-124 → tick P2-05; (e) progress commit (SESSION_LOG "code-review done f408f08"), `pnpm docker:tidy`. Nit to fold into the next code commit: `sweepUploads` doc comment (images-pipeline.ts) still says "deletes files first, then marks"; the stalled step now marks then deletes before commit.
- **Tested:** CI 46808115546 (`f408f08`) and 46805275626 (`10aba6c`) green on every job; local `docker build .` + `scripts/image-check.sh` pass (Trivy clean, slim); member-card.spec pixel7 + desktop1440 16/16 (prod build); receipt-photo int 7/7, uploads int 18/18 (new tests red before the fixes); env/boot unit 35/35; `pnpm check` unit 2682/0. `gate:task` not re-run for main: the hook took the CI-green `f408f08` (merge differs only in progress files).
- **Not yet tested / NOT VERIFIED:** main CI + image job + staging Deploy of the handoff commit (running at handoff); staging Sentry (C-124); P2-06 kit by the real worker image, printing, real-phone cropper.
- **First thing next session:** `/resume`; `gh run list --branch main --limit 3` (red → fix first). Docker services were stopped (`pnpm services:up`; if MinIO fails on a bind mount, KI-131).
- **This laptop:** `.env.local` still lacks `S3_PRIVATE_BUCKET` (H-56): prefix local test/gate/push commands with `S3_PRIVATE_BUCKET=moz-rewards-private` (KI-98). Worktrees: `../moz-main` on `main` (progress commits); `../moz-dbg` on `wip/dbg-settings-rsc` (scratch, can go now: `git worktree remove ../moz-dbg`). A worktree needs `node_modules` and `.env.local` symlinked (KI-128).

## Status
- **Phase:** **P2 next.** P1 — Core loyalty **closed 27 Nov** (human; demo walkthrough H-55 and side-by-side H-54 with the human). PD closed 25 Nov. P0 closed 17 Nov (human).
- **Current sub-phase:** **P2-A · Shop operations** (brief review done 28 Nov; P2-A CARRIED rows moved here; P2-B/P2-C rows stay in CARRIED_LATER until their sub-phase starts, DECISIONS 28 Nov). **P1 closed 27 Nov** (P1-18 closed fast 27 Nov; P1-D, P1-C 26–27 Nov; P1-B 25 Nov). PD-C closed 25 Nov.
- **GITHUB_MODE:** `free` (H-25, 9 Nov; ENGINEERING §16).
- **Target:** none: no deadline (human, 20 Nov 2026; CLAUDE.md "Pace").
- **Last updated:** 2026-12-02, Syedbadeshah76 (handoff: KI-130 + P2-A close batch + review fixes landed on main `9c9fca6`; P2-A close left: QA, design review, staging smoke, C-124)
- **Staging and production:** one Hostinger VPS 72.61.17.208; staging live since 15 Nov (origin lock via Cloudflare proxy + firewall + AOP until launch, T-5). Production not deployed.

## Now
- **P2-A:** P2-01..P2-04 closed (30 Nov–1 Dec). **P2-06 and P2-07 closed 2 Dec.** **P2-05 on main, tick waits for C-124** (human Sentry check). **P2-A close:** MEDIUM batch C-125..C-128, `db:release-check`, KI-129/130/84, review fixes landed on main 2 Dec (`9c9fca6`); reviews done; QA, design review, staging smoke left.
- **P1-D:** P1-14 closed 26 Nov (member QR, offline card); P1-15 closed 27 Nov (celebrations; C-86 fixed); P1-16 closed 27 Nov (rewards ready lists, redeem codes as HMAC, staff confirm on Requests, guessing budget, reward validity); P1-17 closed 27 Nov (nightly integrity reconciliation, admin trigger). **P1-D closed 27 Nov.** **P1-18 closed fast 27 Nov** (human).
- **P1-C:** closed 26 Nov (P1-10..P1-13, P1-19, the close; C-95 SSE through Cloudflare + Caddy verified on staging).
- **Staging live** (release `4a1a912` since 26 Nov, `c12dfc8` next once main's CI is green, P1-C close; real Sentry DSN verified 22 Nov; backups on: nightly dump, WAL, weekly base, drill): every release runs the demo sign-in check; weekly demo reset timer; auth-gated curls in deploy.yml. Demo guide `docs/DEMO_GUIDE.md`. Deploys succeed again (H-48 DSN real).
- **P1-B:** closed 25 Nov (P1-05..P1-09 + the close: reviews, QA fixes, Wallet header, H-49).
- **PD (Molten design):** PD-A closed 22 Nov; PD-B closed 23 Nov; **PD-C closed 25 Nov** (PD-11 closed fast, human; leftovers C-78, C-79, C-83 → P1-18, C-84, C-85 → P1-B close).

## Next (top 3)
1. Read main CI + Deploy for the handoff commit (first green image job since P2-05; staging gets P2-05..P2-07). Red → fix first.
2. Finish `/subphase-complete P2-A`: staging smoke, QA + design review of P2-01..P2-07 screens, progress commit, Docker tidy. Human: C-124 staging Sentry check → tick P2-05.
3. Then P2-B (next unticked task in docs/PHASES.md; move P2-B rows from CARRIED_LATER). Human any time: H-08b, H-56, H-45, H-53, H-38, H-51 (b).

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
| C-127 | P2-05 security review M2 (1 Dec) | P2-A close (MEDIUM batch) | Raw `incoming/` originals never outlive their row: delete before marking in `reject()`, delete on `scope_mismatch` (or sweep incoming for rejected/failed rows); `incoming/` expiry lifecycle (~2 days) in `infra/storage/` + MinIO twin, R2 with H-08b | integration + infra test · landed on main 2 Dec (`9c9fca6`); open: the R2 bucket lifecycle applied with H-08b |
| C-129 | P2-06 (DECISIONS 1 Dec "P2-06 step B") | P2-14 | Admin QR & NFC lists open `nfc_replacement` admin tasks and closes them: sent → old tag `replacement_sent`; replaced → task `done` (closed_by, audited); cancelled → tag back to `active` | integration + E2E |

## Blockers
- Human: none blocking (H-48 human part done; staging deploys again). Now: H-45 (UptimeRobot staging monitors, after the `e9aa786` deploy), H-42 tail (delete the old `moz-backups` B2 key). Needed later: at the P0 close H-29 (`backup:verify`), H-13 (real devices), H-23 (drafts to the solicitor), H-14 (send demo notes).
- Technical: C-40, C-79 / T-7, C-83 / T-9, C-105 / T-12, C-106 and C-111 now block P2-16 (P1-18 fast close, human 27 Nov). Known risk: wal-g `wal-push` hangs without `ca-certificates` in the Postgres image (wal-g #2550).

## Map of the codebase
In **`progress/MAP.md`** (read when you need to locate code; add new important paths there).

## Last verified (2 Dec 2026)
_Latest evidence only (≤ 5 lines); older lines move to SESSION_LOG._
- CI 46808115546 green on every job (`f408f08`, = main merge `9c9fca6` code); CI 46805275626 green (`10aba6c`).
- Local `docker build .` + `scripts/image-check.sh` pass (KI-130: the image job failed on main since `83cb1e4`).
- Staging Deploy 46797692250 (`08f5a41`, 02:51 UTC) is the last deploy; `pnpm db:release-check` PASS on `d835242`.
- NOT VERIFIED: main CI + image job + Deploy of the handoff commit; staging Sentry (C-124); a kit rendered by the real worker image.

## Follow-ups (LOW)
In **`progress/FOLLOWUPS.md`** (read when the owner task starts and at every sub-phase close).

## Open questions / assumptions
- Launch-tier numbers await the client's written confirmation (H-21). Loyalty defaults pending H-22.
- Not yet tested: passkey sign-in (real device), real email provider (keys set; first send on staging, P0-15).
