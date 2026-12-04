# PROGRESS — read this first every session

_Current state only, ≤ 120 lines. History goes to SESSION_LOG.md. AUDIT.md is frozen history (open items live here)._

## Baton
Baton: parallel mode (progress/PARALLEL.md): no baton while it's on; each lane's handoff is its block under **Lanes**

## Handoff note
_Parallel mode is on (PX-01, human 3 Dec 2026; `docs/plans/parallel-mode.md`): `/resume` reads **your lane block** below and `pnpm parallel status`; `/handoff` isn't used, every stop is a `/checkpoint` that updates only your block._

## Lanes
### Lane A · talha.syed
- **Last updated:** 2026-12-04 15:05 IST, talha.syed (P3-06 step D done)
- **Now:** **P3-06 in progress** on `wip/P3-06`, pushed HEAD **`6c8540b6`** (base main `0bf74786`; main since moved by progress-only commits). Done: A plan + design check; B migrations 0068–0069, guards, RLS; C claim, Show code, confirm, admin removal; **D** `notifyMarketing()` consent gate, private offers (send, job, Accept = `claimOfferAction`, Skip), saved-offer reminders every 10 min.
- **Next:** (1) CI **47307380035** on `6c8540b6`: check it before the next push. (2) P3-06 **step E**, the screens: plan §7 (and "As built" in §4, §5). Then step F: E2E journey 6, screenshots, `gate:task`, `security-reviewer` on the diff.
- **Half-done:** no screens yet: Claim button and claim card, `/offers/saved`, the Requests code box, "Send private offer", claims counts, admin Remove.
- **Not yet tested:** CI 47307380035 NOT VERIFIED (CI 47303816906 on step C green). Full `test:int` on step D had one failure of 4,221 (a step C test expecting the old Accept rule); fixed and both offer files re-run green (45), the full suite not repeated. `gate:task`, E2E and the diff review come at the task close. From P3-04: `cli/banner-render.mjs` in the Docker image (P3-B close). Lighthouse `/offers` stays red on simulated LCP until P2-16 (KI-86).
- **Watch:** `wip/P2-13` (lane B) holds migrations up to 0074: whoever lands second runs `pnpm parallel:migrations` + `pnpm db:reset`, and keeps both sides' entries in `handlers.ts`, `registry.ts`, `sweeps.ts`. Its 0070 erasure voids codes as `moz_erasure` and relies on the first line of `redemption_codes_guard`. Its `dsar-export.test.ts` needs `offer_claims`, `private_offers` and `private_offer_targets` classified (erasure and retention too). Lane B holds the `package.json` and `pnpm-lock.yaml` locks. `db:release-check` needs `S3_PRIVATE_BUCKET=moz-rewards-private` in the shell. 0068 was edited in place in steps C and D: a local database migrated before `6c8540b6` needs `pnpm db:reset` (done on this Mac).

### Lane B · Badshah
- **Last updated:** 2026-12-04 10:25 UTC, Syedbadeshah76 (P2-13 step G2 pushed)
- **Now:** **P2-13 in progress** on `wip/P2-13`, pushed HEAD **`3bc8cd1`** (on main `01dfea9`; main since has only progress commits). Done: A–F2, G1 (see SESSION_LOG 3–4 Dec; migrations **0068–0074**); `699696f` DSAR exports `saved_offers` (**C-200 DSAR part**); **G2** `3bc8cd1`: lookup page "Move an account to a new email" (`OpenRecovery.tsx`, shop picker `findRecoveryShopsAction`), customer page recovery Approve (step-up `customer-recovery`) / Cancel (`CustomerRecoveryActions.tsx`), export + deletion requests and admin-owner Erase now (email or member ID typed + step-up `customer-erase`; `CustomerDataActions.tsx`), shared `src/features/admin/StepUpDialog.tsx` (shop close uses it), `ReasonDialog withoutReason`, `/admin/customers/requests` (`listPendingCustomerRequests`, overdue first, max 200); authz rows for all 8 actions + page. DECISIONS 4 Dec "P2-13 step G2". Claim + locks package.json, pnpm-lock.yaml (fflate) stay until P2-13 lands.
- **Next:** step **G3**: public `/account/recovery/confirm` and `/account/recovery/cancel` (client page reads fragment `<recoveryId>.<token>`, clears it with `history.replaceState`, POSTs form `recoveryId`+`token` to `/api/account/recovery/{confirm,cancel}`, shows `?result=confirmed|cancelled|invalid|limited|unavailable`; GET reveals nothing; paths in `src/lib/customer-admin.ts`); `/my-data/download` (fragment `<requestId>.<token>` → POST `/api/data-export`, `?reason=` from `backTo(DSAR_DOWNLOAD_PATH, …)` in `src/server/services/dsar-download.ts`); Me's recovery notice + Cancel (`cancelOwnAccountRecovery`) and export-ready notice (POST `/api/me/data-export`, refusals back to `/me`); route table + authz rows; screenshots 320/390/1440; then the full two-admin recovery E2E (needs admins ≥ 7 days old: a test-API option to backdate `admin_members`, and the recovery job run via the test API). Then **H**: FOLLOWUPS `[P2-13]` (plan §10) + **C-200** erasure + retention for `saved_offers` (migration 0075 for `customer_erase`, a `PURGE_RULES`/§2.6 row or recorded exemption), `gate:task`, `security-reviewer` on the E–H diff, land via the slot.
- **Half-done:** G3 not started; C-200 erasure/retention part open.
- **Not yet tested:** CI **47314270165** on `3bc8cd1` running at stop, NOT VERIFIED: check before the next push (CI 47305567487 on `699696f` green). Local on G2: `pnpm check` PASS (3201 unit), authz admin-customers + admin-shops 315/315, routes.authz 1015/1015, `admin-customers.test.ts` 23/23 (needs `S3_PRIVATE_BUCKET=moz-rewards-private` in the shell, H-56), E2E `admin-customers.spec` chromium 4/4, webkit 4/4, iphone14 4/4 (two only alone: local load, KI-77); screenshots `.artifacts/screens/P2-13` (erasure-pending, requests, erase dialog, recovery form) inspected. NOT VERIFIED: `gate:task`, full E2E (task close).
- **Leftover:** remote branch `origin/wip/P2-13-f2` — human task **H-80**.
- **Overlap with lane A (merge-steward 4 Dec 10:30):** `wip/P3-06` imports `ReasonDialog`/`problemOf` from `../shops/ShopActions` in `src/features/admin/offers/RemoveOffer.tsx`; P2-13 moved them to `src/features/admin/ReasonDialog.tsx`. Whichever lands second repoints that import (props match) and runs `pnpm parallel:migrations` (both add 0068–0069). Rest mechanical (schema index, job registry/handlers, sweeps, notification types, MAP, FOLLOWUPS).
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
1. Lane A: P3-06 Claims, saved offers, reminders, private offers, admin removal (P3-05 landed 4 Dec).
2. Lane B: P2-13 Admin customers (P2-12 landed 3 Dec).
3. Human any time: H-08b, H-56, H-45, H-53, H-38, H-51 (b).

## CARRIED (a task can't be ticked while a row targets it)
Rows that target P2–P5 live in `progress/CARRIED_LATER.md` (moved 23 Nov 2026, human-approved, to keep this file light): read it at every phase close and when a P2–P5 task starts, and move a phase's rows back here when that phase starts. The same rule applies there: a task can't be ticked while a row targets it.
| ID | From | To | Criterion | Proof |
|---|---|---|---|---|
| C-16 | B-CR-12 | passkey UI task | Passkey re-sign-in over a stale session | E2E |
| C-39 | P0-10 review | first P1 task that puts a menu, select or popover inside a Modal/SidePanel/BottomSheet | `Popover` portals to `<body>`, so inside a `showModal()` dialog it renders under the top layer and is inert: portal into the open dialog (or the top layer) and re-check placement | E2E: popover opened inside a modal is visible and clickable |
| C-113 | main CI 46126763689 (28 Nov) | P2-16 (phase gate) | `[P1-18] Enter on a Wallet card` quarantined on desktop1440: Enter sometimes doesn't navigate (URL stays /wallet, wipe never starts); root-cause from the spec's failure diagnostics, then un-quarantine (KI-83) | spec-repeat desktop1440 ×20 green after the fix |
| C-114 | P2-02 (KI-96, T-13) | P2-16 (phase gate) | scan.spec J4 camera-frame tests (jsQR worker, BarcodeDetector, request waiting) quarantined on webkit + iphone14: the Linux WebKit canvas-stream mock camera gives the video no frame; replace or fix the mock source, remove `quarantineCameraFrames`; plus H-13 real-iPhone scan | spec-repeat webkit + iphone14 ×10 green for the three tests |
| C-122 | P2-04 design check MEDIUM 5 | P2-13 | Erasing a shop's last active owner: the shop_staff cascade passes the last-owner wall today; decide and test the answer ("transfer or close the shop first") | integration |
| C-123 | P2-04 design check MEDIUM 6 | P2-15 | Admin invites reuse the C-07 binding: an admin without TOTP can't enrol (the gate needs a staff invite); admin team invites must give the same invite-bound enrolment | integration + E2E |
| C-130 | P2-A close (CI 46258011949, scheduled 46414736770, spec-repeat 46824617872) | P2-16 (phase gate) | `[P1-15] the celebration plays under 4× CPU throttling with no long task over 65 ms @perf` quarantined on pixel7 and (main CI 46847944830) desktop1440 (T-14): LoAF on CI shows one 47–88 ms task, React's throttled Suspense reveal committing the moment, 31–62 ms forced style + layout from the Overlay's layout-effect `showModal()` on /dev/motion (KI-133). Make the mount commit ≤ 50 ms (or measure where moments play), remove the fixme | spec-repeat pixel7 + desktop1440 perf ×15 green, LoAF max ≤ 50 ms |
| C-136 | P2-09 security re-review MEDIUM (3 Dec) | P2-B close | A support re-send of the owner invite mails the shop's real plan: support can't read `plans`, so a lifetime shop's mail says "monthly" (repos/billing.ts:897, jobs/billing-mail.ts `invite.plan ?? "monthly"`). Narrow definer read of the plan type, or fail, never a default | integration: support re-sends for a lifetime shop |
| C-71 | P1-09 | P3-06 | Leaving voids the member's live offer claim codes for that shop in `leaveShop`'s transaction | integration |
| C-72 | P1-09 | P3-11 | Referral bonuses are never re-earned after leaving and rejoining | integration |
| C-87 | P1-B close design HIGH (Wallet header) | P3-07 | The Wallet bell (`WalletHeader` `unread`) shows the unread notification count: ember badge with its ping (reference `.bell i`), label "Notifications, N new", "99+" above 99; none at 0 | E2E 390 |
| C-126 | P2-05 C2 | P3-07 | Shop-team push honours the shop's Settings preferences (`shops.notify_requests`: new request + 30-min reminder; `notify_owner_approvals`: awaiting-owner push to owners; `notify_feedback`: private feedback and the ≤ 2-star alert); a preference off still leaves the in-app badge/inbox | integration: pref off → no push row, inbox row kept |
| C-131 | P2-05 C2 (was C-127, duplicate ID, renumbered 2 Dec) | P3-12 | The Monday weekly owner email goes only to shops with `shops.weekly_email = true` (Settings toggle, PRODUCT §10 opt-out) | integration: toggle off → no email queued |
| C-139 | P2-10 | P3-06 | Offer claims allowed while restricted, refused when suspended or closed (`offer-claim`) | integration |
| C-140 | P2-10 | P3-07 | Marketing push refused when restricted, suspended or closed (`push-marketing`); transactional push always allowed | integration |
| C-141 | P2-10 | P3-08 | Announcements refused when restricted, suspended or closed (`announcement`); a closed shop gets only the system's closure notice | integration |
| C-142 | P2-10 | P3-13 | Admin Featured slots refuse a restricted, suspended or closed shop (`featured`) | integration |
| C-200 | P3-05 | P2-13 | `saved_offers` in the DSAR export, erasure and retention purge | integration |
| C-201 | P3-05 | P3-06 | Signed-in Claim button on `/offers/[id]`; no script added to `/offers` | E2E |
| C-202 | P3-05 | P3-13 | `featured_slots` admin writes, max-3 lock, payment columns | integration |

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
