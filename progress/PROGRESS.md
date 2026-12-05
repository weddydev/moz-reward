# PROGRESS — read this first every session

_Current state only, ≤ 120 lines. History goes to SESSION_LOG.md. AUDIT.md is frozen history (open items live here)._

## Baton
Baton: parallel mode (progress/PARALLEL.md): no baton while it's on; each lane's handoff is its block under **Lanes**

## Handoff note
_Parallel mode is on (PX-01, human 3 Dec 2026; `docs/plans/parallel-mode.md`): `/resume` reads **your lane block** below and `pnpm parallel status`; `/handoff` isn't used, every stop is a `/checkpoint` that updates only your block._

## Lanes
### Lane A · talha.syed
- **Last updated:** 2026-12-05 16:10 IST, talha.syed (process guard + C-207 on main; P3-A smoke done; P3-02b step A pushed)
- **Now:** **Landed** `wip/process-guard` (KI-209) and `wip/P3-A-close` (C-207) on main as `815277c9` (CI 47503417318 / 47503627157 green); main CI 47505686949 green; Deploy 47507576030 → staging `815277c9`; staging smoke (frozen) OK; CLAUDE.md unlocked. **P3-02b claimed**: design check done (OK with HIGH-1 + MEDIUM 2–4, folded into the brief `067ba74f`; card cap = option (b) `review_help_daily_per_user` 1–20, DECISIONS at build). Step A on `wip/P3-02b` HEAD `32fd89a1` (worktree `../moz-P3-02b`, `.env.local` symlinked per KI-128): `draft-writer.ts` + tests, filter no longer cuts words, test-title tag allows `[P3-02b]`, guard list +2.
- **Next:** (1) **Human: Sentry clean for release `815277c9`?** → P3-A close commit: PHASES tick, C-207 CARRIED row closed, SESSION_LOG, `pnpm parallel done "P3-A close"`. (2) P3-02b step B: wire `draftWriter` into `review-help.ts`; per-user daily counter (HIGH-1) replacing `withAiBudget`; delete gemini/prompt/redact/ai-budget/ai-cap job + `AI_API_KEY` (lock `.env.example`, `.github/workflows/deploy.yml` first); migration dropping `ai_daily_cap_pence` + adding the per-user cap; flags MEDIUM-2; copy without "AI"; compliance docs; C-205 card; then gate, security review, screenshots, staging flag on. (3) KI-48 perf-job root cause (one-hour time-box).
- **Half-done:** P3-A close: only the Sentry glance and the close commit left. P3-02b: step A only (writer not wired in; Gemini still the live adapter in code).
- **Not yet tested:** CI 47507135310 on `wip/P3-02b` `32fd89a1`, NOT VERIFIED (running).
- **Watch:** P3-02b migration: number it 0095+ (lane B's `wip/P2-C-close` adds 0090–0094) or `pnpm parallel:migrations` after lane B lands; lock `.github/workflows/deploy.yml` before editing (merge-steward CLEAR 16:15). LOW-6 checked: staging has 0 `ai-cap-reached` outbox rows ever (safe to remove). `db:release-check` needs `S3_PRIVATE_BUCKET=moz-rewards-private`. `wip/P3-01`, `wip/P3-02`, `wip/P3-03`, `wip/process-guard`, `wip/P3-A-close` can go (H-61 pattern).

### Lane B · Badshah
- **Last updated:** 2026-12-05 10:09 UTC, Syedbadeshah76 (autopilot run end; P2-C close in progress)
- **Now:** **P2-C close in progress** on `wip/P2-C-close`, pushed HEAD **`65e30157`**; claim 5f2ca1d3. Done: completeness (8 met CARRIED_LATER rows C-57, C-90, C-103, C-104, C-115, C-116, C-134, C-135 to remove in the close's progress commit); main-red fixed (`603667d3`: parseItem P3-02b, system-page spec KI-316; main CI 47495142696 green); code review APPROVE WITH FIXES (code-review done 6e660399) + design review pass with fixes; fix batch: 7 server/data MEDIUMs + D4, D5, D6 done, plus job_cursors' updated_at trigger + reviewed grants (migration 0094, the red db-foundation cause of CI 47502687416). Findings list: `docs/phases/P2-C-close.md`.
- **Next:** (1) branch CI 47507856602 on `65e30157`: green, or fix what it names; (2) rebased onto main at 10:01 UTC (KNOWN_ISSUES: kept KI-209 and KI-317); rebase again if main moves; (3) D3 bottom sheets, D2 phone card lists, D1 iPhone overlay check (QA); (4) QA (qa-engineer) on P2-C screens incl. QR & NFC (no screenshots yet) and Audit/System/admin-invite on WebKit/iPhone; (5) `gate:task`, land the fix batch via the slot; (6) staging: deploy of P2-15+ on main, smoke inside `pnpm parallel staging freeze` (smoke script to rewrite), Sentry; (7) close progress commit (FOLLOWUPS LOWs from P2-C-close.md, CARRIED_LATER cleanup, HUMAN_TASKS review, PHASES tick), docker tidy.
- **Half-done:** D1, D2, D3 open; QA, gate, landing, staging smoke and the close's progress commit not started.
- **Not yet tested:** CI 47507856602 on `65e30157` (running at handoff; 47507122660 on the pre-rebase `4681c192` superseded), NOT VERIFIED; D6 E2E wording; D4/D6 screenshots at 320. Local: db-foundation integration 17/0 and `pnpm check` on the 0094 fix.
- **Watch:** this laptop's IP was banned by staging fail2ban ~06:38 UTC after an agent guessed SSH user names (KI-132; lane B user is badeshah@): check it has lifted before any SSH. Lane B fixed lane A's red-main cause parseItem (DECISIONS 5 Dec) and lane A's unit test feedback-detail (KI-317, `d66b0f19`): lane A to review.
- **Leftover:** remote branches `origin/wip/P2-13-f2` and scratch `origin/wip/dbg-P2-13-1`: human task **H-80** (unchanged); `origin/wip/P2-13` and `origin/wip/P2-15` can be deleted (both landed).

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
2. Lane B: P2-C close (P2-15 landed 5 Dec).
3. Human any time: H-08b, H-56, H-45, H-53, H-38, H-51 (b).

## CARRIED (a task can't be ticked while a row targets it)
Rows that target P2–P5 live in `progress/CARRIED_LATER.md` (moved 23 Nov 2026, human-approved, to keep this file light): read it at every phase close and when a P2–P5 task starts, and move a phase's rows back here when that phase starts. The same rule applies there: a task can't be ticked while a row targets it.
| ID | From | To | Criterion | Proof |
|---|---|---|---|---|
| C-16 | B-CR-12 | passkey UI task | Passkey re-sign-in over a stale session | E2E |
| C-39 | P0-10 review | first P1 task that puts a menu, select or popover inside a Modal/SidePanel/BottomSheet | `Popover` portals to `<body>`, so inside a `showModal()` dialog it renders under the top layer and is inert: portal into the open dialog (or the top layer) and re-check placement | E2E: popover opened inside a modal is visible and clickable |
| C-114 | P2-02 (KI-96, T-13) | P2-16 (phase gate) | scan.spec J4 camera-frame tests (jsQR worker, BarcodeDetector, request waiting) quarantined on webkit + iphone14: the Linux WebKit canvas-stream mock camera gives the video no frame; replace or fix the mock source, remove `quarantineCameraFrames`; plus H-13 real-iPhone scan | spec-repeat webkit + iphone14 ×10 green for the three tests |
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
