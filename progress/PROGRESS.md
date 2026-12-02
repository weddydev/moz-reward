# PROGRESS — read this first every session

_Current state only, ≤ 120 lines. History goes to SESSION_LOG.md. AUDIT.md is frozen history (open items live here)._

## Baton
Baton: held by talha.syed since 2026-12-02 06:22 UTC

## Handoff note
_Overwritten by `/handoff` or `/checkpoint`. The next session reads this first._
- **Review stop by talha.syed (Mac), 2 Dec 2026 ~09:15 UTC. Baton held by talha.syed.** Nothing uncommitted; every branch pushed. On `main`.
- **P2-A closed (2 Dec).** This session: code review M1 + M2 fixed on main (`d985b00`, from `wip/P2-A-close-m`): M1 `freshArrivals` (`src/features/requests/arrivals.ts`): an arrival is a row not seen before and not older than every row seen; the Overview passes ids + times of all open requests and draws five; M2 ApproveForm / RejectForm guard only the server action with `withNetworkGuard`. Test API `shop.openRequests: n`. C-127's last part (R2 `incoming/` lifecycle, needs H-08b) moved to P2-16 (human); the other C-127 (weekly email → P3-12) renumbered C-131 (DECISIONS 2 Dec). KI-135: name the tasks for `gate:task` at a sub-phase-close fix.
- **Tested:** unit `arrivals.test.ts` 7/7 (red before the fix); new E2E `[P2-01] Overview with 6 open requests…` desktop1440 + pixel7 green, and red (1 `data-arrived`) with the old diff restored; `gate:task P2-01 P2-02` PASS (unit 2689/0, int 2710/0, sast, e2e 32/0); CI 46845272935 green on every job (`d985b00`).
- **Not yet tested / NOT VERIFIED:** main CI + Deploy of the closing commit (progress files only, rides on 46845272935); staging Sentry after the next award (FOLLOWUPS, C-124).
- **First thing next session:** `/resume`; `gh run list --branch main --limit 3` (red → fix first). Then **P2-B**: move the P2-B rows (target P2-08..P2-11 / P2-B close) from CARRIED_LATER into the CARRIED table, check the P2-B tasks' briefs in `docs/phases/P2.md` (Acceptance, Edge cases, Tests, Verify measurable), then P2-08 · Public registration page (P2-09 is security-relevant: design check first).
- **This Mac:** SSH to the VPS as `talha@` only (KI-132). Worktree `../moz-main` (`ckpt-main`, stale, can go). Remote scratch branches for H-38: `wip/dbg-celebration-longtask`, `wip/P2-A-close-2`, `wip/dbg-settings-rsc`; `wip/P2-A-close-m` landed on main (remote copy can go).

## Status
- **Phase:** **P2 next.** P1 — Core loyalty **closed 27 Nov** (human; demo walkthrough H-55 and side-by-side H-54 with the human). PD closed 25 Nov. P0 closed 17 Nov (human).
- **Current sub-phase:** **P2-B · Onboarding and billing** next (P2-B rows still in CARRIED_LATER: move them at its start). **P2-A closed 2 Dec.** **P1 closed 27 Nov** (P1-18 closed fast 27 Nov; P1-D, P1-C 26–27 Nov; P1-B 25 Nov). PD-C closed 25 Nov.
- **GITHUB_MODE:** `free` (H-25, 9 Nov; ENGINEERING §16).
- **Target:** none: no deadline (human, 20 Nov 2026; CLAUDE.md "Pace").
- **Last updated:** 2026-12-02, talha.syed (P2-A closed: code review M1 + M2 fixed on main; C-127 R2 part → P2-16 with H-08b, human)
- **Staging and production:** one Hostinger VPS 72.61.17.208; staging live since 15 Nov (origin lock via Cloudflare proxy + firewall + AOP until launch, T-5). Production not deployed.

## Now
- **P2-A closed 2 Dec** (P2-01..P2-07; close: reviews, staging smoke, QA, design review, code review M1 + M2 fixed). Next: P2-B.
- **P1-D:** P1-14 closed 26 Nov (member QR, offline card); P1-15 closed 27 Nov (celebrations; C-86 fixed); P1-16 closed 27 Nov (rewards ready lists, redeem codes as HMAC, staff confirm on Requests, guessing budget, reward validity); P1-17 closed 27 Nov (nightly integrity reconciliation, admin trigger). **P1-D closed 27 Nov.** **P1-18 closed fast 27 Nov** (human).
- **P1-C:** closed 26 Nov (P1-10..P1-13, P1-19, the close; C-95 SSE through Cloudflare + Caddy verified on staging).
- **Staging live** (release `4a1a912` since 26 Nov, `c12dfc8` next once main's CI is green, P1-C close; real Sentry DSN verified 22 Nov; backups on: nightly dump, WAL, weekly base, drill): every release runs the demo sign-in check; weekly demo reset timer; auth-gated curls in deploy.yml. Demo guide `docs/DEMO_GUIDE.md`. Deploys succeed again (H-48 DSN real).
- **P1-B:** closed 25 Nov (P1-05..P1-09 + the close: reviews, QA fixes, Wallet header, H-49).
- **PD (Molten design):** PD-A closed 22 Nov; PD-B closed 23 Nov; **PD-C closed 25 Nov** (PD-11 closed fast, human; leftovers C-78, C-79, C-83 → P1-18, C-84, C-85 → P1-B close).

## Next (top 3)
1. Read main CI + Deploy of the closing commit (red → fix first).
2. P2-B start: move P2-B rows from CARRIED_LATER, brief check of P2-08..P2-11 in docs/phases/P2.md.
3. P2-08 · Public registration page. Human any time: H-08b, H-56, H-45, H-53, H-38, H-51 (b).

## CARRIED (a task can't be ticked while a row targets it)
Rows that target P2–P5 live in `progress/CARRIED_LATER.md` (moved 23 Nov 2026, human-approved, to keep this file light): read it at every phase close and when a P2–P5 task starts, and move a phase's rows back here when that phase starts. The same rule applies there: a task can't be ticked while a row targets it.
| ID | From | To | Criterion | Proof |
|---|---|---|---|---|
| C-16 | B-CR-12 | passkey UI task | Passkey re-sign-in over a stale session | E2E |
| C-39 | P0-10 review | first P1 task that puts a menu, select or popover inside a Modal/SidePanel/BottomSheet | `Popover` portals to `<body>`, so inside a `showModal()` dialog it renders under the top layer and is inert: portal into the open dialog (or the top layer) and re-check placement | E2E: popover opened inside a modal is visible and clickable |
| C-113 | main CI 46126763689 (28 Nov) | P2-16 (phase gate) | `[P1-18] Enter on a Wallet card` quarantined on desktop1440: Enter sometimes doesn't navigate (URL stays /wallet, wipe never starts); root-cause from the spec's failure diagnostics, then un-quarantine (KI-83) | spec-repeat desktop1440 ×20 green after the fix |
| C-114 | P2-02 (KI-96, T-13) | P2-16 (phase gate) | scan.spec J4 camera-frame tests (jsQR worker, BarcodeDetector, request waiting) quarantined on webkit + iphone14: the Linux WebKit canvas-stream mock camera gives the video no frame; replace or fix the mock source, remove `quarantineCameraFrames`; plus H-13 real-iPhone scan | spec-repeat webkit + iphone14 ×10 green for the three tests |
| C-89 | P1-10 security design check (LOW) | P2-11 | `email:notification` / `notification-system` (today a logged no-op: no P1 type has email) get their template, and the handler re-checks the recipient's link to the shop the notice is about before resolving any email address (the recipient id came from a tenant producer) | integration |
| C-121 | P2-04 design check (Verify) | P2-11 | The staff invite mail uses the P2-11 template (P2-04 ships its own StaffInviteEmail); Mailpit shows it | E2E/Mailpit |
| C-122 | P2-04 design check MEDIUM 5 | P2-13 | Erasing a shop's last active owner: the shop_staff cascade passes the last-owner wall today; decide and test the answer ("transfer or close the shop first") | integration |
| C-123 | P2-04 design check MEDIUM 6 | P2-15 | Admin invites reuse the C-07 binding: an admin without TOTP can't enrol (the gate needs a staff invite); admin team invites must give the same invite-bound enrolment | integration + E2E |
| C-129 | P2-06 (DECISIONS 1 Dec "P2-06 step B") | P2-14 | Admin QR & NFC lists open `nfc_replacement` admin tasks and closes them: sent → old tag `replacement_sent`; replaced → task `done` (closed_by, audited); cancelled → tag back to `active` | integration + E2E |
| C-130 | P2-A close (CI 46258011949, scheduled 46414736770, spec-repeat 46824617872) | P2-16 (phase gate) | `[P1-15] the celebration plays under 4× CPU throttling with no long task over 65 ms @perf` quarantined on pixel7 and (main CI 46847944830) desktop1440 (T-14): LoAF on CI shows one 47–88 ms task, React's throttled Suspense reveal committing the moment, 31–62 ms forced style + layout from the Overlay's layout-effect `showModal()` on /dev/motion (KI-133). Make the mount commit ≤ 50 ms (or measure where moments play), remove the fixme | spec-repeat pixel7 + desktop1440 perf ×15 green, LoAF max ≤ 50 ms |

## Blockers
- Human: none blocking (H-48 human part done; staging deploys again). Now: H-45 (UptimeRobot staging monitors, after the `e9aa786` deploy), H-42 tail (delete the old `moz-backups` B2 key). Needed later: at the P0 close H-29 (`backup:verify`), H-13 (real devices), H-23 (drafts to the solicitor), H-14 (send demo notes).
- Technical: C-40, C-79 / T-7, C-83 / T-9, C-105 / T-12, C-106 and C-111 now block P2-16 (P1-18 fast close, human 27 Nov). Known risk: wal-g `wal-push` hangs without `ca-certificates` in the Postgres image (wal-g #2550).

## Map of the codebase
In **`progress/MAP.md`** (read when you need to locate code; add new important paths there).

## Last verified (2 Dec 2026)
_Latest evidence only (≤ 5 lines); older lines move to SESSION_LOG._
- CI 46845272935 green on every job (`d985b00`, M1 + M2); `gate:task P2-01 P2-02` PASS (unit 2689/0, int 2710/0, e2e 32/0).
- New Overview E2E (6 open requests) green desktop1440 + pixel7; red with the old arrival diff (1 `data-arrived`).
- Main CI 46837227187 + Deploy 46839705812 green (`e3896c6`: QA + design fixes on staging).
- Staging release `a508c00` smoke: health 200, P2-A routes 307 → staff sign-in, `/s/` 200/404, test API 404; no level ≥ 50 logs in 2 h.

## Follow-ups (LOW)
In **`progress/FOLLOWUPS.md`** (read when the owner task starts and at every sub-phase close).

## Open questions / assumptions
- Launch-tier numbers await the client's written confirmation (H-21). Loyalty defaults pending H-22.
- Not yet tested: passkey sign-in (real device), real email provider (keys set; first send on staging, P0-15).
