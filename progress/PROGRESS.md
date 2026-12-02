# PROGRESS — read this first every session

_Current state only, ≤ 120 lines. History goes to SESSION_LOG.md. AUDIT.md is frozen history (open items live here)._

## Baton
Baton: held by talha.syed since 2026-12-02 06:22 UTC

## Handoff note
_Overwritten by `/handoff` or `/checkpoint`. The next session reads this first._
- **Review stop by talha.syed (Mac), 2 Dec 2026 ~08:10 UTC. Baton held by talha.syed.** Nothing uncommitted; every branch pushed. On `main`.
- **Finished this session (`/subphase-complete P2-A`, all but the tick):** staging smoke on release `a508c00` (health 200, 8 P2-A routes → staff sign-in, `/s/` 200/404, test API 404, no error logs in 2 h); QA (`qa-engineer`): 2 MAJOR fixed (offline queue: P2-02 "offline counter" + approve/reject catch; invite email wrap at 320), 8 MINOR → FOLLOWUPS; design review PASS WITH FIXES: 6 MEDIUM fixed (monogram logo, one content width, gilded KPI tiles, Overview §8.7 arrivals, profile meta row, empty charts), LOWs → FOLLOWUPS; flake lines: reduced-motion iphone14 not reproduced (20/20), celebration `@perf` quarantined on pixel7 (C-130, T-14: LoAF says React's Suspense reveal commit + `showModal()` layout, 47–88 ms); sweep doc comment. Landed on main `e3896c6` (`1f5991b` + `e3896c6`).
- **Half-done: 2 MEDIUM from the code review of `1f5991b` + `e3896c6` (APPROVE WITH FIXES, no BLOCK/HIGH), to fix in one commit before the tick, test first:** (M1) false §8.7 arrival: `use-arrivals.ts:26` diffs ids, but the Overview shows `rows.slice(0, 5)` of an oldest-first list (`dashboard/page.tsx:135`, `point-requests.ts:442`), so with ≥ 6 open requests an approve/reject/expiry brings an older row into view and it slides in + `tick`s; the Requests board has the same when a page-1 row leaves a full page. Fix: count only rows newer than the newest `requestedAt` seen (watermark), or diff before slicing; E2E: seed 6, approve one on the Overview, expect 0 `li[data-arrived]`. (M2) the new catch in `ApproveForm.tsx:252` / `RequestsQueue.tsx:263` (RejectForm) wraps the success path too (toast, `onRecorded`, `router.refresh`, `setPrinted`) and reports nothing: wrap only the action call in `withNetworkGuard` (`features/auth/network.ts:13`); also assert the Overview offline notice in dashboard.spec. **Then P2-05 tick + "P2-A closed" tick wait for the human's C-124** (staging Sentry: no new MOZREWARDS-E since the 2 Dec 05:30 deploy).
- **Tested:** CI 46834922174 green on every job (`e3896c6`); `gate:task` PASS (unit 2682/0, int 2710/0, sast, e2e 15/0); local E2E of the 5 touched specs desktop1440 20/0/1 + pixel7 19/0 (2 workers; at default workers they failed on load 116, KI-77); spec-repeat 46825869524 (reduced motion iphone14 20/20), 46824617872 + 46826461528 + 46827477035 (celebration perf, LoAF).
- **Not yet tested / NOT VERIFIED:** main CI + Deploy of `e3896c6` (running at this stop; staging then gets the fixes); the two new specs on CI WebKit came green in 46834922174, but the Mac's WebKit failed them in setup (KI-51 family, not the new steps); staging Sentry (C-124, human).
- **First thing next session:** `/resume`; `gh run list --branch main --limit 3` (red → fix first); fix M1 + M2 above (one commit on a `wip/` branch, CI green, then main). Then: human says C-124 done → tick P2-05 and "P2-A closed" in PHASES, SESSION_LOG line; then P2-B (move its rows from CARRIED_LATER, phase-file brief for P2-B tasks).
- **This Mac:** SSH to the VPS as `talha@` only (KI-132: two wrong user names got a 1 h fail2ban ban). Worktree `../moz-main` (`ckpt-main`, stale, can go). Remote scratch branches for H-38: `wip/dbg-celebration-longtask`, `wip/P2-A-close-2`, `wip/dbg-settings-rsc`.

## Status
- **Phase:** **P2 next.** P1 — Core loyalty **closed 27 Nov** (human; demo walkthrough H-55 and side-by-side H-54 with the human). PD closed 25 Nov. P0 closed 17 Nov (human).
- **Current sub-phase:** **P2-A · Shop operations** (brief review done 28 Nov; P2-A CARRIED rows moved here; P2-B/P2-C rows stay in CARRIED_LATER until their sub-phase starts, DECISIONS 28 Nov). **P1 closed 27 Nov** (P1-18 closed fast 27 Nov; P1-D, P1-C 26–27 Nov; P1-B 25 Nov). PD-C closed 25 Nov.
- **GITHUB_MODE:** `free` (H-25, 9 Nov; ENGINEERING §16).
- **Target:** none: no deadline (human, 20 Nov 2026; CLAUDE.md "Pace").
- **Last updated:** 2026-12-02, talha.syed (review stop: P2-A close done but the tick: staging smoke, QA + design review fixes on main `e3896c6`; C-124 human, code review APPROVE WITH FIXES: 2 MEDIUM left)
- **Staging and production:** one Hostinger VPS 72.61.17.208; staging live since 15 Nov (origin lock via Cloudflare proxy + firewall + AOP until launch, T-5). Production not deployed.

## Now
- **P2-A:** P2-01..P2-04 closed (30 Nov–1 Dec). **P2-06 and P2-07 closed 2 Dec.** **P2-05 on main, tick waits for C-124** (human Sentry check). **P2-A close (2 Dec):** reviews, staging smoke, QA (2 MAJOR fixed), design review (6 MEDIUM fixed) done, fixes on main `e3896c6`; left: code review's 2 MEDIUM (M1 arrivals, M2 catch), C-124 (human) → tick P2-05 and the sub-phase.
- **P1-D:** P1-14 closed 26 Nov (member QR, offline card); P1-15 closed 27 Nov (celebrations; C-86 fixed); P1-16 closed 27 Nov (rewards ready lists, redeem codes as HMAC, staff confirm on Requests, guessing budget, reward validity); P1-17 closed 27 Nov (nightly integrity reconciliation, admin trigger). **P1-D closed 27 Nov.** **P1-18 closed fast 27 Nov** (human).
- **P1-C:** closed 26 Nov (P1-10..P1-13, P1-19, the close; C-95 SSE through Cloudflare + Caddy verified on staging).
- **Staging live** (release `4a1a912` since 26 Nov, `c12dfc8` next once main's CI is green, P1-C close; real Sentry DSN verified 22 Nov; backups on: nightly dump, WAL, weekly base, drill): every release runs the demo sign-in check; weekly demo reset timer; auth-gated curls in deploy.yml. Demo guide `docs/DEMO_GUIDE.md`. Deploys succeed again (H-48 DSN real).
- **P1-B:** closed 25 Nov (P1-05..P1-09 + the close: reviews, QA fixes, Wallet header, H-49).
- **PD (Molten design):** PD-A closed 22 Nov; PD-B closed 23 Nov; **PD-C closed 25 Nov** (PD-11 closed fast, human; leftovers C-78, C-79, C-83 → P1-18, C-84, C-85 → P1-B close).

## Next (top 3)
1. Read main CI + Deploy for `e3896c6` (red → fix first); fix the code review's M1 (false arrivals) + M2 (catch only the action call, `withNetworkGuard`) in one commit (handoff note).
2. Human: C-124 staging Sentry check → tick P2-05 and "P2-A closed" (PHASES + SESSION_LOG).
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
| C-130 | P2-A close (CI 46258011949, scheduled 46414736770, spec-repeat 46824617872) | P2-16 (phase gate) | `[P1-15] the celebration plays under 4× CPU throttling with no long task over 65 ms @perf` quarantined on pixel7 (T-14): LoAF on CI shows one 47–88 ms task, React's throttled Suspense reveal committing the moment, 31–62 ms forced style + layout from the Overlay's layout-effect `showModal()` on /dev/motion (KI-133). Make the mount commit ≤ 50 ms (or measure where moments play), remove the fixme | spec-repeat pixel7 perf ×15 green, LoAF max ≤ 50 ms |

## Blockers
- Human: none blocking (H-48 human part done; staging deploys again). Now: H-45 (UptimeRobot staging monitors, after the `e9aa786` deploy), H-42 tail (delete the old `moz-backups` B2 key). Needed later: at the P0 close H-29 (`backup:verify`), H-13 (real devices), H-23 (drafts to the solicitor), H-14 (send demo notes).
- Technical: C-40, C-79 / T-7, C-83 / T-9, C-105 / T-12, C-106 and C-111 now block P2-16 (P1-18 fast close, human 27 Nov). Known risk: wal-g `wal-push` hangs without `ca-certificates` in the Postgres image (wal-g #2550).

## Map of the codebase
In **`progress/MAP.md`** (read when you need to locate code; add new important paths there).

## Last verified (2 Dec 2026)
_Latest evidence only (≤ 5 lines); older lines move to SESSION_LOG._
- CI 46834922174 green on every job (`e3896c6`, now main); `gate:task` PASS on it (unit 2682/0, int 2710/0, e2e 15/0).
- Staging release `a508c00` smoke (inside web-1-1): health 200, P2-A routes 307 → staff sign-in, `/s/` 200/404, `/api/test/shop` 404; no level ≥ 50 logs in 2 h (web ×2, worker).
- Main CI 46815850842 + Deploy 46817648960 green (`a508c00`, first green image job since P2-05).
- NOT VERIFIED: main CI + Deploy of `e3896c6`; staging Sentry (C-124, human). Code review of `1f5991b` + `e3896c6`: APPROVE WITH FIXES (2 MEDIUM open).

## Follow-ups (LOW)
In **`progress/FOLLOWUPS.md`** (read when the owner task starts and at every sub-phase close).

## Open questions / assumptions
- Launch-tier numbers await the client's written confirmation (H-21). Loyalty defaults pending H-22.
- Not yet tested: passkey sign-in (real device), real email provider (keys set; first send on staging, P0-15).
