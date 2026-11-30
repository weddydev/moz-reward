# PROGRESS — read this first every session

_Current state only, ≤ 120 lines. History goes to SESSION_LOG.md. AUDIT.md is frozen history (open items live here)._

## Baton
Baton: free — last held by Syedbadeshah76, 2026-11-30 ~11:30 UTC

## Handoff note
_Overwritten by `/handoff` or `/checkpoint`. The next session reads this first._
- **Handoff 30 Nov 2026 ~11:30 UTC by Syedbadeshah76 (WSL laptop). Baton free.** `main` = this handoff (progress only). Nothing uncommitted. Stacked wip branches, none on main yet: `wip/P2-01` `871bbe5` ← `wip/P2-02` `9279e36` ← `wip/P2-03` `4ccbe4a` ← **`wip/P2-04` `c03c2f1`** (pushed).
- **P2-02 / P2-03:** CI green (P2-02 46268560845 on `9279e36`; P2-03 46386866123 on `4ccbe4a`). Both wait only on P2-01's close (H-48b → C-88), then rebase onto main in order, green CI on each rebased commit, closing commit on main. P2-03 needs no re-review.
- **P2-04 (security-relevant), step A on `wip/P2-04` `c03c2f1`:** security design check done 30 Nov (3 HIGH, 5 MEDIUM, all folded into the design; block in the P2-04 brief, DECISIONS 30 Nov). Built: migration 0042 (staff_invites, moz_invite definers, last-owner trigger, no web INSERT/DELETE on shop_staff, C-25 trigger), owner service + 9 actions, invitee flow (`/staff/invite`, cookie-held token, C-07 enrolment gate in auth.ts hooks), hourly `staff-invites-sweep`, seed check, Staff page UI, step-up FOLLOWUP (sign-in TOTP step remembered). Existing tests updated for the new walls (rls, db-foundation, jobs, boot, demo-seed, realtime, session-rotation, receipt-pdf, customer-actions; bootstrap.sql + backup checks.sql know moz_invite).
- **Half-done, exactly how to continue:** (1) `tests/e2e/staff.spec.ts` "invite → accept → TOTP enrol → first approval" fails after the account step: the page snapshot shows the name field empty ("Enter your name.") and the password cleared, i.e. the form state was reset after the spec typed. Hypothesis (unconfirmed): `router.refresh()` in `InviteFlow`'s hold effect (src/features/staff/InviteFlow.tsx) re-renders the form while typing; check by removing the refresh (the state is already known) or having the spec wait for the hold, then re-run `pnpm e2e tests/e2e/staff.spec.ts --project=desktop1440`. (2) Then run WebKit/iPhone for staff.spec, `auth.spec`, `sign-in-screens.spec` (container), inspect screenshots 320/390/1440 (.artifacts/screens/P2-04), and verify Mailpit shows the invite mail. (3) `pnpm gate:task P2-04`, then the `security-reviewer` task-level review of the P2-04 diff (against `wip/P2-03`), fix any HIGH test-first. (4) Tick only after P2-01..P2-03 land and P2-04 is rebased onto main with green CI.
- **Tested this session:** `tests/integration/staff.test.ts` 24/0 (walls incl. concurrent demotions at RC and RR, invite/resend/revoke, day 7 ± 1 min, single use, account cases, C-07 HTTP gate, sweep, seed check); `tests/authz/staff.authz.test.ts` 156/0; full `test:int` run → 27 failures, all fixed and re-run green by file (110/0 on the wall-affected files; 59/0 receipt-pdf + customer-actions with `S3_PRIVATE_BUCKET` set, KI-98); E2E desktop1440: auth.spec + sign-in-screens + 2 of 3 staff.spec tests pass (8/9).
- **Not yet tested:** staff.spec journey (failing, above); WebKit/iPhone runs; `gate:task P2-04`; CI on `c03c2f1` (pushed at handoff, check its result first); a full `test:int` re-run after the fixes; screenshots not inspected yet.
- **First for the next person:** `git switch wip/P2-04 && git merge --ff-only origin/wip/P2-04`; `pnpm db:migrate` (0040–0042; 0042 adds role `moz_invite`). `.env.local` needs `S3_PRIVATE_BUCKET=moz-rewards-private` if it predates P1-12 (KI-98), or pass it in the shell. Human: H-48b (blocks the P2-01 tick, and so P2-02..P2-04).
## Status
- **Phase:** **P2 next.** P1 — Core loyalty **closed 27 Nov** (human; demo walkthrough H-55 and side-by-side H-54 with the human). PD closed 25 Nov. P0 closed 17 Nov (human).
- **Current sub-phase:** **P2-A · Shop operations** (brief review done 28 Nov; P2-A CARRIED rows moved here; P2-B/P2-C rows stay in CARRIED_LATER until their sub-phase starts, DECISIONS 28 Nov). **P1 closed 27 Nov** (P1-18 closed fast 27 Nov; P1-D, P1-C 26–27 Nov; P1-B 25 Nov). PD-C closed 25 Nov.
- **GITHUB_MODE:** `free` (H-25, 9 Nov; ENGINEERING §16).
- **Target:** none: no deadline (human, 20 Nov 2026; CLAUDE.md "Pace").
- **Last updated:** 2026-11-30, Syedbadeshah76 (handoff: P2-04 step A on `wip/P2-04` `c03c2f1`; staff.spec journey failing, see handoff)
- **Staging and production:** one Hostinger VPS 72.61.17.208; staging live since 15 Nov (origin lock via Cloudflare proxy + firewall + AOP until launch, T-5). Production not deployed.

## Now
- **P1-D:** P1-14 closed 26 Nov (member QR, offline card); P1-15 closed 27 Nov (celebrations; C-86 fixed); P1-16 closed 27 Nov (rewards ready lists, redeem codes as HMAC, staff confirm on Requests, guessing budget, reward validity); P1-17 closed 27 Nov (nightly integrity reconciliation, admin trigger). **P1-D closed 27 Nov.** **P1-18 closed fast 27 Nov** (human).
- **P1-C:** closed 26 Nov (P1-10..P1-13, P1-19, the close; C-95 SSE through Cloudflare + Caddy verified on staging).
- **Staging live** (release `4a1a912` since 26 Nov, `c12dfc8` next once main's CI is green, P1-C close; real Sentry DSN verified 22 Nov; backups on: nightly dump, WAL, weekly base, drill): every release runs the demo sign-in check; weekly demo reset timer; auth-gated curls in deploy.yml. Demo guide `docs/DEMO_GUIDE.md`. Deploys succeed again (H-48 DSN real).
- **P1-B:** closed 25 Nov (P1-05..P1-09 + the close: reviews, QA fixes, Wallet header, H-49).
- **PD (Molten design):** PD-A closed 22 Nov; PD-B closed 23 Nov; **PD-C closed 25 Nov** (PD-11 closed fast, human; leftovers C-78, C-79, C-83 → P1-18, C-84, C-85 → P1-B close).

## Next (top 3)
1. P2-04: fix the staff.spec journey (handoff note), WebKit/iPhone + screenshots + Mailpit, `gate:task P2-04`, task-level security review.
2. P2-01 close as soon as H-48b is done (C-88; CI green on `871bbe5`), then P2-02, P2-03, P2-04 rebased onto main in order, CI green, ticks (C-107 closes with P2-02).
3. Human any time: H-48b (🟠, now), `.env.local` `S3_PRIVATE_BUCKET` (KI-98), `wsl --shutdown` (KI-97), H-45, H-53, H-38, H-51 (b), H-08b (needed by P2-05).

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
- P2-04 step A `c03c2f1`: staff integration 24/0, staff authz 156/0, wall-affected int files 110/0, receipt-pdf + customer-actions 59/0 (`S3_PRIVATE_BUCKET` set); E2E desktop1440 8/9 (staff.spec journey fails). NOT VERIFIED: CI on `c03c2f1`, WebKit, gate:task P2-04.
- P2-03 `4ccbe4a`: `gate:task P2-03` PASS (unit 2479/0, int 2155/0, E2E Linux Chromium 9/0); CI 46386866123 green.
- P2-02 `9279e36`: `gate:task P2-02` PASS; CI 46268560845 green.

## Follow-ups (LOW)
In **`progress/FOLLOWUPS.md`** (read when the owner task starts and at every sub-phase close).

## Open questions / assumptions
- Launch-tier numbers await the client's written confirmation (H-21). Loyalty defaults pending H-22.
- Not yet tested: passkey sign-in (real device), real email provider (keys set; first send on staging, P0-15).
