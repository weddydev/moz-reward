# PROGRESS — read this first every session

_Current state only, ≤ 120 lines. History goes to SESSION_LOG.md. AUDIT.md is frozen history (open items live here)._

## Baton
Baton: free — last held by Syedbadeshah76, 2026-11-29 17:50 UTC

## Handoff note
_Overwritten by `/handoff` or `/checkpoint`. The next session reads this first._
- **Handoff 29 Nov 2026 ~17:50 UTC by Syedbadeshah76 (WSL laptop). Baton free.** `main` = this handoff (progress only). Nothing uncommitted. Three stacked wip branches, none on main yet: `wip/P2-01` `871bbe5` ← `wip/P2-02` `9279e36` ← **`wip/P2-03` `b98f082`**.
- **P2-02:** CI 46268560845 on `9279e36` green. Waits only on P2-01's close (H-48b → C-88), then rebase onto main, CI green, tick (C-107 closes with it).
- **P2-03 (security-relevant), step B done on `b98f082`, not yet reviewed:** step-up `src/server/auth/step-up.ts` + pure `totp.ts` (our TOTP verifier: library decrypt, ±1 step, replay refused per step, shared second-factor guard, 5-min single-use grant per session/shop/purpose); services `customers.ts` (directory with phone-search limit 30/h + audit, reveal 20/h member + 100/day shop fail closed, notes), `customer-export.ts` (request: grant, 5/day, one open; one-time token; download), `customer-routes.ts` (`POST /api/customers/phone` no-store, `POST /api/customers/export` form → attachment, refusals 303 to `/dashboard/customers?export=…`); job `src/server/jobs/customer-export-job.ts` on the new queue `exports` + hourly `scheduled:customer-exports-sweep`; actions `src/features/customers/actions.ts` (directory, note, step-up, export, state, token); `HandlerTools.ip` + `defineRoute({ headers })` in the action template. DECISIONS 29 Nov "step B"; C-120 → P2-12 (view-as-shop).
- **How to continue P2-03:** (1) look at CI 46290294416 on `b98f082` first; (2) step C = Customers page + profile (d16) per the brief: table via `customerDirectoryAction` (search in the POST body, never the URL), "as of" for Top 10%, "3+ characters" when `searchTooShort`, Reveal via the phone route, note editor, export flow (code → `stepUpForExportAction` → `requestCustomerExportAction` → poll `customerExportStateAction` → `customerExportTokenAction` → hidden form POST to `/api/customers/export`, show `?export=` reasons); E2E search → profile → reveal; screenshots 320/390/1440; open a downloaded CSV; then `gate:task`, `security-reviewer` on the whole P2-03 diff, the tick.
- **Tested:** new unit `totp.test.ts` + `customer-export.test.ts` 11/0; `tests/integration/customer-actions.test.ts` 41/0 (incl. library contract test, replay, lockout, parallel export, keyset batches, cross-shop CSV, sweep, download route); `tests/authz/customers.authz.test.ts` 104/0; authz coverage clean; typecheck + eslint on changed files clean; pre-push hook `pnpm check` + Semgrep passed on `b98f082`. CI 46287678082 on `b89e5e8` **green**.
- **Not yet tested:** CI 46290294416 on `b98f082` (queued at handoff); full `test:int` with step B (jobs/scheduler/sweep enumeration tests may need the new queue and sweep added); the 50k scale run of the export job (> 10k members edge case).
- **First for the next person:** migrations 0040 + 0041 (`pnpm db:migrate`). `.env.local` needs `S3_PRIVATE_BUCKET=moz-rewards-private` if it predates P1-12 (KI-98; the export tests need it, or pass it in the shell). Human: H-48b (blocks the P2-01 tick).
## Status
- **Phase:** **P2 next.** P1 — Core loyalty **closed 27 Nov** (human; demo walkthrough H-55 and side-by-side H-54 with the human). PD closed 25 Nov. P0 closed 17 Nov (human).
- **Current sub-phase:** **P2-A · Shop operations** (brief review done 28 Nov; P2-A CARRIED rows moved here; P2-B/P2-C rows stay in CARRIED_LATER until their sub-phase starts, DECISIONS 28 Nov). **P1 closed 27 Nov** (P1-18 closed fast 27 Nov; P1-D, P1-C 26–27 Nov; P1-B 25 Nov). PD-C closed 25 Nov.
- **GITHUB_MODE:** `free` (H-25, 9 Nov; ENGINEERING §16).
- **Target:** none: no deadline (human, 20 Nov 2026; CLAUDE.md "Pace").
- **Last updated:** 2026-11-29, Syedbadeshah76 (handoff: P2-03 step B on `wip/P2-03` `b98f082`; step C next)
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
3. **P2-03 in progress** on `wip/P2-03` `b98f082` (steps A + B done; CI 46290294416, then step C: page + profile + E2E). Human any time: H-48b (🟠, now), `.env.local` `S3_PRIVATE_BUCKET` (KI-98), `wsl --shutdown` (KI-97), H-45, H-53, H-38, H-51 (b), H-08b (needed by P2-05).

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

## Last verified (29 Nov 2026)
_Latest evidence only (≤ 5 lines); older lines move to SESSION_LOG._
- P2-03 step B `b98f082`: customer-actions int 41/0, customers authz 104/0, unit totp + customer-export 11/0, hook `pnpm check` + Semgrep green. NOT VERIFIED: CI 46290294416; full `test:int`.
- P2-03 step A `e81cf4f`: customers.test.ts 27/0; affected int files 99/0; `pnpm check` green; 50k scale: pages 3–8 ms, top 10% 149 ms + counts 165 ms (> 100, open). NOT VERIFIED: CI on `e81cf4f`.
- `9279e36` (Overlay Esc fix KI-99, P1-16 limit KI-98): `gate:task P2-02` PASS (unit 2422/0, int 1949/0, E2E Linux Chromium 20/0/1); overlay unit tests 333/0. NOT VERIFIED: CI 46268560845 (running).
- `150cece` (scan.spec camera-frame quarantine): CI 46258011949 green (all jobs; confirmed flake P1-15 @perf 69 ms → FOLLOWUPS). Host Chromium draws no frames (KI-97; the gate uses the container).
- P2-02 step D `d579446`: `pnpm check` green (unit 2416/0); approvals + scan-awards int 37/0; requests/scan/dashboard E2E green on Chromium; WebKit J2 + keyboard alone green; 4 screenshots inspected. NOT VERIFIED: CI on `d579446`; WebKit scan.spec J4 native tests red locally (KI-96 open).

## Follow-ups (LOW)
In **`progress/FOLLOWUPS.md`** (read when the owner task starts and at every sub-phase close).

## Open questions / assumptions
- Launch-tier numbers await the client's written confirmation (H-21). Loyalty defaults pending H-22.
- Not yet tested: passkey sign-in (real device), real email provider (keys set; first send on staging, P0-15).
