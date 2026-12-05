# PROGRESS — read this first every session

_Current state only, ≤ 120 lines. History goes to SESSION_LOG.md. AUDIT.md is frozen history (open items live here)._

## Baton
Baton: parallel mode (progress/PARALLEL.md): no baton while it's on; each lane's handoff is its block under **Lanes**

## Handoff note
_Parallel mode is on (PX-01, human 3 Dec 2026; `docs/plans/parallel-mode.md`): `/resume` reads **your lane block** below and `pnpm parallel status`; `/handoff` isn't used, every stop is a `/checkpoint` that updates only your block._

## Lanes
### Lane A · talha.syed
- **Last updated:** 2026-12-05 12:25 IST, talha.syed (H-60/H-62 recorded; open question to the human as H-64; process guard KI-209 pushed)
- **Now:** The human answered at `/resume` (5 Dec): **H-60** → AI help must work and follow Google's terms: Google's terms bar Gemini for a 13+ app on every route, so it moves to Anthropic Claude: new task **P3-02b** (brief in P3.md, queued after the P3-A close; C-205 retargeted to it). **H-62** → carry the customer's stars and words to Google: Google's link can't, so the sheet names the stars to tap and copies the words: **C-207** (P3-A close). **H-61** later. **Process slips** (fake system reminder in `gh` output; `--no-verify` delete): root-caused, KI-209; Bash guard hook + CLAUDE.md §3 rules on `wip/process-guard` HEAD `0a92ecbd`, CI 47489094473 running. CLAUDE.md lock held by lane A until it lands.
- **Next:** (1) CI 47489094473 green → land `wip/process-guard` (slot, merge, `pnpm parallel unlock CLAUDE.md`). (2) P3-A close: C-207 on `wip/P3-A-close` (test first), then the staging smoke (journeys 1, 2, 5 + feedback) in a staging freeze, Sentry for the release, `pnpm docker:tidy`, the tick, `pnpm parallel done "P3-A close"`. (3) P3-02b: the security design check first; the model question is H-64 (human replies later; build with Opus 5.5, one constant). (4) KI-48 perf-job root cause (one-hour time-box) before more landings.
- **Half-done:** `wip/process-guard` pushed, not landed. The P3-A close (claimed): C-207, staging smoke, Sentry, tick open. `wip/P3-A-close` HEAD `b6d7f815` (merged).
- **Not yet tested:** CI 47489094473 on `0a92ecbd`, NOT VERIFIED (unit 25/25 for the guard locally; hook CLI exit 2/0 checked by hand); the staging deploys of P3-03 and the fix batch, NOT VERIFIED; the live AI provider (waits for P3-02b and H-63).
- **Watch:** lane B's `wip/P2-15` adds migrations from 0084 (main has 0084, 0085): whoever lands second runs `pnpm parallel:migrations`. `db:release-check` needs `S3_PRIVATE_BUCKET=moz-rewards-private` in the shell. `wip/P3-01`, `wip/P3-02`, `wip/P3-03` and `wip/P3-A-close` can go once main's CI is green (H-61 pattern).

### Lane B · Badshah
- **Last updated:** 2026-12-05 03:44 UTC, Syedbadeshah76 (autopilot run; P2-15 steps B–E done, step F next)
- **Now:** **P2-15 in progress** on `wip/P2-15`, pushed HEAD **`1383360f`**, rebased onto main `03a8d82d`. Done: **A** plan + security design check (`aa98a777`, `74455b57`). **B1** admin team server `68929ba8` (was `58fbd34` before the rebases) + DSAR/rotation fix `aadb0e97`; **B2** Team page `07c22fc2`. **C** audit log viewer + CSV export `e1e918ca`, fix `3897769e` (export in FILE_ROUTES with the file CSP and the WebKit download allowance; refusal reasons covered). **D** System page (failed jobs, worker health, integrity) `2e5d29ef`. **E** award cap C-97 + Overview `1383360f`. Migrations renumbered after lane A's P3-01/P3-02 (`cc903ef7`): now `0084_p2_15_admin_team`, `0085_p2_15_audit_log`, `0086_p2_15_system`, `0087_p2_15_overview` + `drizzle/concurrent/0087_ledger_entries_created_idx.sql`. `fdf5ae02` catalogues main's `ai_help.cap_set` audit action (label/category chosen by merge-steward: security, not sensitive; lane B may revise).
- **Next:** step **F**: check CI 47474862246 on `1383360f` → E2E specs (invite → enrolment, last owner, audit export, failed-job retry, admin console) → screenshots 320/1440 (invite page also 390), all inspected → `pnpm gate:task` → `security-reviewer` on the full task diff against every plan §14 row → land via the slot (`merge-steward` "land"). Lane A's `wip/P3-03` also adds 0084: whoever lands second runs `pnpm parallel:migrations`.
- **Half-done:** nothing uncommitted; step F not started.
- **Not yet tested:** CI 47474862246 on `1383360f` running, NOT VERIFIED (47460186614 on `fdf5ae02` green; 47426119188 earlier red only from the perf job = KI-48 slow-runner flake, noted in KI-48). Step D's System page E2E assertions never run yet; 320 screenshots of Overview and the cap card not inspected; full invitee journey E2E not written.
- **Leftover:** remote branches `origin/wip/P2-13-f2` and scratch `origin/wip/dbg-P2-13-1` — human task **H-80**; `origin/wip/P2-13` can go.
## Status
- **Phase:** **P2 in progress.** P1 — Core loyalty **closed 27 Nov** (human; demo walkthrough H-55 and side-by-side H-54 with the human). PD closed 25 Nov. P0 closed 17 Nov (human).
- **Current sub-phase:** **P2-B · Onboarding and billing closed 3 Dec** (lane A); P2-C in progress (lane B). **P2-A closed 2 Dec.** **P1 closed 27 Nov** (P1-18 closed fast 27 Nov; P1-D, P1-C 26–27 Nov; P1-B 25 Nov). PD-C closed 25 Nov.
- **GITHUB_MODE:** `free` (H-25, 9 Nov; ENGINEERING §16).
- **Target:** none: no deadline (human, 20 Nov 2026; CLAUDE.md "Pace").
- **Last updated:** 2026-12-03 20:45 IST, talha.syed (P2-B close fix batch landed)
- **Staging and production:** one Hostinger VPS 72.61.17.208; staging live since 15 Nov (origin lock via Cloudflare proxy + firewall + AOP until launch, T-5). Production not deployed.

## Now
- **Parallel mode on** (PX-01 landed 3 Dec as `845acee`): lane A talha.syed, lane B Badshah, queues in `progress/PARALLEL.md`, through the P3 close.
- **P2-B:** P2-11 closed 2 Dec (email registry + budget); P2-08 closed 2 Dec (`/join`, applications, public outbox job). P2-09 closed 3 Dec (applications, activation, payments, invoices). **P2-10 closed 3 Dec** (plan state machine, 07:00 job + reminders, server walls, dated banners, read-only lock, J11; `5aed8b7`); the P2-B close next (lane A).
- **P2-A closed 2 Dec** (P2-01..P2-07; close: reviews, staging smoke, QA, design review, code review M1 + M2 fixed).
- **P1-D:** P1-14 closed 26 Nov (member QR, offline card); P1-15 closed 27 Nov (celebrations; C-86 fixed); P1-16 closed 27 Nov (rewards ready lists, redeem codes as HMAC, staff confirm on Requests, guessing budget, reward validity); P1-17 closed 27 Nov (nightly integrity reconciliation, admin trigger). **P1-D closed 27 Nov.** **P1-18 closed fast 27 Nov** (human).
- **P1-C:** closed 26 Nov (P1-10..P1-13, P1-19, the close; C-95 SSE through Cloudflare + Caddy verified on staging).
- **Staging live** (release `4a1a912` since 26 Nov, `c12dfc8` next once main's CI is green, P1-C close; real Sentry DSN verified 22 Nov; backups on: nightly dump, WAL, weekly base, drill): every release runs the demo sign-in check; weekly demo reset timer; auth-gated curls in deploy.yml. Demo guide `docs/DEMO_GUIDE.md`. Deploys succeed again (H-48 DSN real).
- **P1-B:** closed 25 Nov (P1-05..P1-09 + the close: reviews, QA fixes, Wallet header, H-49).
- **PD (Molten design):** PD-A closed 22 Nov; PD-B closed 23 Nov; **PD-C closed 25 Nov** (PD-11 closed fast, human; leftovers C-78, C-79, C-83 → P1-18, C-84, C-85 → P1-B close).

## Next (top 3)
1. Lane A: P3-01 (P3-B closed 4 Dec).
2. Lane B: P2-15 (P2-13 landed 4 Dec).
3. Human any time: H-08b, H-56, H-45, H-53, H-38, H-51 (b).

## CARRIED (a task can't be ticked while a row targets it)
Rows that target P2–P5 live in `progress/CARRIED_LATER.md` (moved 23 Nov 2026, human-approved, to keep this file light): read it at every phase close and when a P2–P5 task starts, and move a phase's rows back here when that phase starts. The same rule applies there: a task can't be ticked while a row targets it.
| ID | From | To | Criterion | Proof |
|---|---|---|---|---|
| C-16 | B-CR-12 | passkey UI task | Passkey re-sign-in over a stale session | E2E |
| C-39 | P0-10 review | first P1 task that puts a menu, select or popover inside a Modal/SidePanel/BottomSheet | `Popover` portals to `<body>`, so inside a `showModal()` dialog it renders under the top layer and is inert: portal into the open dialog (or the top layer) and re-check placement | E2E: popover opened inside a modal is visible and clickable |
| C-114 | P2-02 (KI-96, T-13) | P2-16 (phase gate) | scan.spec J4 camera-frame tests (jsQR worker, BarcodeDetector, request waiting) quarantined on webkit + iphone14: the Linux WebKit canvas-stream mock camera gives the video no frame; replace or fix the mock source, remove `quarantineCameraFrames`; plus H-13 real-iPhone scan | spec-repeat webkit + iphone14 ×10 green for the three tests |
| C-123 | P2-04 design check MEDIUM 6 | P2-15 | Admin invites reuse the C-07 binding: an admin without TOTP can't enrol (the gate needs a staff invite); admin team invites must give the same invite-bound enrolment | integration + E2E |
| C-130 | P2-A close (CI 46258011949, scheduled 46414736770, spec-repeat 46824617872) | P2-16 (phase gate) | `[P1-15] the celebration plays under 4× CPU throttling with no long task over 65 ms @perf` quarantined on pixel7 and (main CI 46847944830) desktop1440 (T-14): LoAF on CI shows one 47–88 ms task, React's throttled Suspense reveal committing the moment, 31–62 ms forced style + layout from the Overlay's layout-effect `showModal()` on /dev/motion (KI-133). Make the mount commit ≤ 50 ms (or measure where moments play), remove the fixme | spec-repeat pixel7 + desktop1440 perf ×15 green, LoAF max ≤ 50 ms |
| C-136 | P2-09 security re-review MEDIUM (3 Dec) | P2-B close | A support re-send of the owner invite mails the shop's real plan: support can't read `plans`, so a lifetime shop's mail says "monthly" (repos/billing.ts:897, jobs/billing-mail.ts `invite.plan ?? "monthly"`). Narrow definer read of the plan type, or fail, never a default | integration: support re-sends for a lifetime shop |
| C-72 | P1-09 | P3-11 | Referral bonuses are never re-earned after leaving and rejoining | integration |
| C-87 | P1-B close design HIGH (Wallet header) | P3-07 | The Wallet bell (`WalletHeader` `unread`) shows the unread notification count: ember badge with its ping (reference `.bell i`), label "Notifications, N new", "99+" above 99; none at 0 | E2E 390 |
| C-126 | P2-05 C2 | P3-07 | Shop-team push honours the shop's Settings preferences (`shops.notify_requests`: new request + 30-min reminder; `notify_owner_approvals`: awaiting-owner push to owners; `notify_feedback`: private feedback and the ≤ 2-star alert); a preference off still leaves the in-app badge/inbox | integration: pref off → no push row, inbox row kept |
| C-131 | P2-05 C2 (was C-127, duplicate ID, renumbered 2 Dec) | P3-12 | The Monday weekly owner email goes only to shops with `shops.weekly_email = true` (Settings toggle, PRODUCT §10 opt-out) | integration: toggle off → no email queued |
| C-140 | P2-10 | P3-07 | Marketing push refused when restricted, suspended or closed (`push-marketing`); transactional push always allowed | integration |
| C-141 | P2-10 | P3-08 | Announcements refused when restricted, suspended or closed (`announcement`); a closed shop gets only the system's closure notice | integration |
| C-142 | P2-10 | P3-13 | Admin Featured slots refuse a restricted, suspended or closed shop (`featured`) | integration |
| C-202 | P3-05 | P3-13 | `featured_slots` admin writes, max-3 lock, payment columns | integration |
| C-301 | P2-13 security review MEDIUM 1 (offers half) | P3-C close | `offers_guard` sets `ended_at := now()` on live→ended and freezes `ended_at`/`removed_at` afterwards; narrow moz_worker's UPDATE on `offers` to the columns its jobs need (a backdated `ended_at` lets the retention purge delete claims, codes and private offers early) | integration: backdated `ended_at` refused |
| C-206 | P3-03 | P3-07 | The customer's `feedback_reply` notice opens `/shops/<shopId>#feedback-<feedbackId>` (the reply in view), with the customer notice inbox | E2E |
| C-205 | P3-02 step F (P2-15 not on main yet) | P3-02b (H-60, 5 Dec: the card is where the feature is turned on) | "AI review help" card on `/admin/content` (`docs/phases/P3-02-plan.md` §4): flag toggle and daily cap for the admin owner (`setAiDailyCapAction`), read-only for a moderator. The card says that a cap of 0 counts as reached on the first call, and that raising the cap after it was reached works from the next day | E2E (owner sets both, moderator reads) + screenshots at 320 and 1440 |
| C-207 | H-62 (human, 5 Dec) | P3-A close | After "Post on Google" the sheet says exactly what is left on Google, the same template for every rating (COMPLIANCE §1): "Your words are copied. On Google, tap N stars, paste, then Post." (N = the stars chosen; without words: "tap N stars, then Post"; clipboard refused: the existing copy-yourself fallback plus the stars line). Google's review link can't carry stars or text (DECISIONS 2026-12-05 "H-62"), so this is the shortest path Google allows | unit (each rating 1–5 gives the same text but N) + E2E 390 + screenshots 320/390/1440 |

## Blockers
- Human: none blocking; new 🟢 H-57 (plan prices). (H-48 human part done; staging deploys again). Now: H-45 (UptimeRobot staging monitors, after the `e9aa786` deploy), H-42 tail (delete the old `moz-backups` B2 key). Needed later: at the P0 close H-29 (`backup:verify`), H-13 (real devices), H-23 (drafts to the solicitor), H-14 (send demo notes).
- Technical: C-40, C-79 / T-7, C-83 / T-9, C-105 / T-12, C-106 and C-111 now block P2-16 (P1-18 fast close, human 27 Nov). Known risk: wal-g `wal-push` hangs without `ca-certificates` in the Postgres image (wal-g #2550).

## Map of the codebase
In **`progress/MAP.md`** (read when you need to locate code; add new important paths there).

## Last verified (3 Dec 2026)
_Latest evidence only (≤ 5 lines); older lines move to SESSION_LOG._
- 3 Dec: P2-10 CI 47052792456 green on `41e16ae` (perf job re-run once, KI-48); `gate:task` PASS (unit 2979, int 3004, e2e J11 3/0 Linux Chromium); J11 2/2 chromium + desktop1440; banners at 320/390/1440 inspected; landed as `5aed8b7`.
- 3 Dec: PX-01 parallel mode: CI 47039235396 green on `60e7527`; `gate:task` PASS (unit 2863, int 2983, build, SAST); renumber rehearsal (0056 clash → 0057, lint red→green, chain intact, no-op re-run) and claim race on a local bare repo verified; landed as `845acee`.
- 3 Dec: main CI 47016990769 green on `4e424f7` (P2-09); staging Deploy 47020485366 of `6527045` success (migrations 0053–0055 on staging).
- 3 Dec: P2-09 CI 46986488209 green on `e6c3a91` (every job that ran; image build skipped on wip); `gate:task` PASS (unit 2822, int 2983, e2e 15/0); landed as `4e424f7`.
- 3 Dec: main CI 46955920820 green on `6c41197` (deploy-resolve + night-mode landed); staging Deploy 46959439877 success via the workflow_run fix (KI-138 verified), health/live 200.

## Follow-ups (LOW)
In **`progress/FOLLOWUPS.md`** (read when the owner task starts and at every sub-phase close).

## Open questions / assumptions
- Launch-tier numbers await the client's written confirmation (H-21). Loyalty defaults pending H-22.
- Not yet tested: passkey sign-in (real device), real email provider (keys set; first send on staging, P0-15).
