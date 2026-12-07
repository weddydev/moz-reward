# PROGRESS — read this first every session

_Current state only, ≤ 120 lines. History goes to SESSION_LOG.md. AUDIT.md is frozen history (open items live here)._

## Baton
Baton: parallel mode (progress/PARALLEL.md): no baton while it's on; each lane's handoff is its block under **Lanes**

## Handoff note
_Parallel mode is on (PX-01, human 3 Dec 2026; `docs/plans/parallel-mode.md`): `/resume` reads **your lane block** below and `pnpm parallel status`; `/handoff` isn't used, every stop is a `/checkpoint` that updates only your block._

## Lanes
### Lane A · talha.syed
- **Last updated:** 2026-12-07 07:38 IST, talha.syed (autopilot: FOLLOWUPS batch 2 pushed)
- **Now:** **Lane A FOLLOWUPS batch landed** as merge `dd8c4f8b` (CI 47723151361 green on `1b540f02`; FOLLOWUPS 101–103, 253, 299–300 closed, KI-220). **P3-12 Share cards, monthly recap, weekly owner email landed** on main as merge `1364880e` (CI 47710125950 green on `205bc2c3`; steps A–E, plan `docs/plans/P3-12.md`; C-131 closed; migrations 0109 `monthly_recaps`, 0110 `weekly_owner_emails`). P3-11 landed earlier (`915c324f`). Lane A's queue is finished; P3-14, the P3-D close and the P3 close are lane B's.
- **Next:** (1) **FOLLOWUPS batch 2** on `wip/lane-a-followups-7dec-2`, pushed HEAD `63cb086a` (L191 migration 0111 admin no-drafts, L190 part, L194, L197 sweep heal + proxy decoded-path guard, L193 part (20 publishes/shop/24 h), L167, L273, L274 part); `gate:task P3-04 P3-06 P3-07 P3-13 P2-10` PASS; security-reviewer design + diff + fix re-review: no BLOCK/HIGH; every-page push (proxy) → CI 47733386354 running → when green, land via parallel.md D (`slot take lane-a-followups-7dec-2`, merge, progress, `pnpm parallel unlock src/proxy.ts`). (2) For the P3-D close (lane B): P3-12's new `ownerScopeForJob` (authz/scope.ts) deserves a security look in its review.
- **Half-done:** FOLLOWUPS batch 2 built, gated, reviewed and pushed; not landed (waits for CI 47733386354). Lock `src/proxy.ts` held by lane A for it.
- **Not yet tested:** CI 47733386354 on `63cb086a` (WebKit + every-page E2E) NOT VERIFIED. Main CI on `dd8c4f8b` green. Main CI on the P3-12 merge green (47720415560). Weekly owner email with real numbers (demo week has 0 visits) NOT VERIFIED. Real-device push + QN iOS guide (H-67 → C-208, P3-14), staging review help (H-65): NOT VERIFIED.
- **Human:** H-66 VAPID note (before the P3 close), H-65, H-67, H-68 (also `wip/P3-09`, `wip/dbg-P3-09`, `wip/P3-11`, `wip/P3-12` once main CI is green). Question: one-click unsubscribe for owners' weekly email (DECISIONS 7 Dec "P3-12 step D").
- **Watch:** local push E2E needs a VAPID pair in the shell (KI-218). A spec that saves then reloads needs `trackRsc` (KI-52). A marketing push type without offer/announcement/happy-hour content needs its own branch in `consented()` (KI-219). Playwright `download.path()` fails in the Linux container: use `saveAs` (KI-315). A second worktree must not run `test:int` while another checkout uses the shared test DBs. Lane B's `wip/P2-16` adds migration 0106 + `budget.ts` edits: they rebase + `pnpm parallel:migrations` after P3-11/P3-12.

### Lane B · Badshah
- **Last updated:** 2026-12-06 (17:10 UTC), Syedbadeshah76 (autopilot checkpoint)
- **Now:** **P2-16 in progress** on `wip/P2-16`, pushed HEAD `40f000d8` (on main `4f169229`; main since then has lane A's P3-09 incl. **migrations 0106/0107**); plan `docs/plans/P2-16.md`. Done: A–I, L (RUNBOOK §25–30, `04d63e9a`), K batch part 1 (`40f000d8`: `/join` mail ceiling 50/UK day + alert `email.application_ceiling`; IPv6 /48 aggregate limiter bucket + `health.redis_memory`; tag batch Regenerate + status read, **migration 0106**; FOLLOWUPS 40, 41, 146, 217, 218 closed; KI-332). **Running:** `gate:phase --part local` on `40f000d8` (qa-engineer agent, started 17:05 UTC, ~3–4 h, reports to `.artifacts/P2-16/gate-phase`). First gate run (15:58) was stopped: node_modules relinked through a worktree symlink broke `next build` (KI-145, fixed).
- **Next:** (1) gate report → K part 2 (gate failures, root cause, test first; re-run only failed steps); (2) **rebase onto main → `pnpm parallel:migrations`** (our 0106 clashes with lane A's 0106/0107) + FOLLOWUPS.md hand-merge; (3) remaining F1 K item: erasure race (`FOR KEY SHARE` on `users.erased_at`, FOLLOWUPS 169 / plan F1 "Erasure race"); (4) M (freeze 1), N (needs H-83 part 2), O–T. **Closing commit must:** close CARRIED_LATER C-40, C-83, C-105, C-106 (perf green ×3: 47643969287, 47651066317, 47655164200) and TEMPORARY T-9, T-12; C-302 closes with F2; CLAUDE.md §7 + `test:load:launch` (lock + backup). Step T security review must cover K (limiter change, migration 0106, view-as reading for the new admin actions).
- **Human:** H-83 🟠 part 2 (Cloudflare skip rule + Bot Fight Mode check); H-80 🟢 delete leftover remote branches.
- **Half-done:** nothing uncommitted; gate running.
- **Not yet tested:** CI on `40f000d8` (47676721065) NOT VERIFIED (queued). K local evidence: typecheck + lint green, unit 168/168, int 286/286, all authz 3862/3862, db:release-check 7/7, E2E qr-nfc + registration chromium 6/6.
- **Watch:** `.env.local` lacks `S3_PRIVATE_BUCKET=moz-rewards-private` (KI-98; H-56): set it in the shell for int/gate. Use `pnpm typecheck`, not plain tsc. **Never symlink node_modules into a worktree** (KI-145; check `readlink node_modules/next` starts with `.pnpm/`). Clock: user times are IST (+05:30), the shell is UTC. Lane A: `SlotDialog.tsx` + `PaymentDialog.tsx` still use `Modal` (FOLLOWUPS).
- **Leftover:** remote branches for the human to delete: H-80. Old worktrees `../moz-dbg`, `../moz-dbg-G`, `../moz-main-B` (symlinks removed).

## Status
- **Phase:** **P2 in progress.** P1 — Core loyalty **closed 27 Nov** (human; demo walkthrough H-55 and side-by-side H-54 with the human). PD closed 25 Nov. P0 closed 17 Nov (human).
- **Current sub-phase:** **P2-B · Onboarding and billing closed 3 Dec** (lane A); **P2-C closed 6 Dec** (lane B). **P3-C closed 6 Dec** (lane A). **P2-A closed 2 Dec.** **P1 closed 27 Nov** (P1-18 closed fast 27 Nov; P1-D, P1-C 26–27 Nov; P1-B 25 Nov). PD-C closed 25 Nov.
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
1. Lane A: P3-11, then P3-12 (P3-09 landed 6 Dec).
2. Lane B: P2-16 (P2-C closed 6 Dec).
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
| C-301 | P2-13 security review MEDIUM 1 (offers half) | P3-C close | `offers_guard` sets `ended_at := now()` on live→ended and freezes `ended_at`/`removed_at` afterwards; narrow moz_worker's UPDATE on `offers` to the columns its jobs need (a backdated `ended_at` lets the retention purge delete claims, codes and private offers early) | integration: backdated `ended_at` refused |
| C-302 | P2-C close (KI-324) | P2-16 | The limiter's 750 ms Redis deadline fails healthy requests when the event loop is stalled (fail-closed actions then refuse; quarantined "[P1-09] mute notifications…" on CI WebKit). Make the deadline tolerate a stalled loop (e.g. its own timer that lets an already-arrived reply win; 750 ms and fail-closed stay), security-reviewed; then lift the fixme in shop-page.spec. Human decision on the approach pending. | integration: a reply that arrived during a stalled loop wins; spec-repeat CI WebKit green for the lifted test |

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
