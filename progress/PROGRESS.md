# PROGRESS — read this first every session

_Current state only, ≤ 120 lines. History goes to SESSION_LOG.md. AUDIT.md is frozen history (open items live here)._

## Baton
Baton: parallel mode (progress/PARALLEL.md): no baton while it's on; each lane's handoff is its block under **Lanes**

## Handoff note
_Parallel mode is on (PX-01, human 3 Dec 2026; `docs/plans/parallel-mode.md`): `/resume` reads **your lane block** below and `pnpm parallel status`; `/handoff` isn't used, every stop is a `/checkpoint` that updates only your block._

## Lanes
### Lane A · talha.syed
- **Last updated:** 2026-12-03 20:45 IST, talha.syed (P2-B close fix batch landed on main; staging smoke next)
- **Now:** **P2-B close** claimed; fix batch **merged to main** (`wip/P2-B-close` `bfe367b`, CI 47109982370 green; perf job green on a fresh runner after the KI-48 A/B). Landing slot held until this push; locks `.github/workflows/`, `src/styles/molten.css` released at `parallel done`. This session: `fe0a98f` (check:bundle `--tw-duration`, KI-42), `b6b9e32` (dashboard flake, KI-49; spec-repeat 20/20), `bfe367b` (QA: /join Submit `data-hydrating`, answer email `wrap-anywhere`). QA (qa-engineer, Chromium + WebKit): 0 major, 6 minor (2 fixed, 4 → FOLLOWUPS).
- **Next:** (1) main CI + staging Deploy for the merge green (`gh run list --branch main --limit 3`); red → `pnpm parallel main red`, fix first. (2) `pnpm parallel staging freeze "P2-B close smoke"`, staging smoke of /join, admin applications + plans, owner banners/lock, Settings plan card; Sentry no new errors; `pnpm parallel staging open`. (3) progress commit: SESSION_LOG smoke line, tick "P2-B closed" in PHASES + close plan, then `pnpm parallel done "P2-B close"`, review stop. Next lane A item: P2-14.
- **Not yet tested:** main CI / staging deploy of the merge; staging smoke; Sentry.

### Lane B · Badshah
- **Last updated:** 2026-12-03 16:20 UTC, Syedbadeshah76 (P2-12 step E: C-133 credit notes, `wip/P2-12` `e59eef2`)
- **Now:** P2-12 claimed, on **`wip/P2-12`**, pushed HEAD **`e59eef2`** (base main `89ded00`, now **behind main**: lane A's P2-B close landed as `27720f6`). Steps A–F done. E (`e59eef2`, C-133): migration **0060** (`credit_notes`, `credit_note_counter` CN-<UK year>-NNNNN, guard with per-invoice advisory lock + READ COMMITTED only + cap), `issueCreditNote` (step-up `credit-note` bound to `invoiceId`), `pdf:credit-note` (`renderMoneyDocPdf` shared with invoices), `/api/admin/credit-notes/[id]`, UI `src/features/admin/plans/CreditNotes.tsx` (button wired into **PlansBoard's** InvoicesList, Credit notes card on /admin/plans). C-133 + C-144 rows removed from CARRIED_LATER. DECISIONS "P2-12 step E"; KI-303.
- **Next:** (1) **Rebase (steward BLOCK):** `git rebase origin/main` on `wip/P2-12`: take main's `drizzle/meta/*`; `progress/MAP.md` keep both; `src/server/emails/emails.test.tsx` keep both describe blocks; `src/server/repos/loyalty.ts` import = `AdminScope, ShopReadScope, ShopScope`; `PlansBoard.tsx` take main's, then put our "Correct" column (`CreditNoteButton`) and the mobile button next to the download link into main's new `src/features/admin/plans/InvoicesList.tsx`; credit-notes imports from `repos/billing` → wherever main moved them (`repos/invoices.ts`). Then `pnpm parallel:migrations` (ours 0057–0060 → 0059–0062), fix comments naming 0057–0060 (~10 src files: credit-notes, admin-shops, plan-guard, schemas), commit `chore(P2-12): renumber migrations after main`, `pnpm db:reset`, `pnpm fix:changed`, `pnpm check`, re-run `tests/integration/{credit-notes,db-foundation,admin-shops,admin-shops-plan,view-as}.test.ts` + `tests/authz/{credit-notes,admin-shops}.authz.test.ts`, push `--force-with-lease`. (2) gate:task, `security-reviewer` on the whole P2-12 diff (steps B–F), fix HIGHs, then land per parallel.md D.
- **Not yet tested:** CI on `e59eef2` (pushed at this checkpoint; it is pre-rebase, so only a signal). Locally on `e59eef2`: `pnpm check` PASS (unit 2993); credit-notes integration 12/12, db-foundation + credit-notes 29/29, authz credit-notes 60/60, credit-note PDF unit 4/4, invoice PDF unit 7/7 (layout refactor); E2E `credit-notes.spec.ts` production build chromium + desktop1440 + pixel7 3/3 (×2 after a strict-mode dialog fix); screenshots 320/390/1440 inspected. Full `test:int` not run after step E. Security review of B–F not yet run. `S3_PRIVATE_BUCKET=moz-rewards-private` inline for storage suites (KI-98, H-56).

## Status
- **Phase:** **P2 in progress.** P1 — Core loyalty **closed 27 Nov** (human; demo walkthrough H-55 and side-by-side H-54 with the human). PD closed 25 Nov. P0 closed 17 Nov (human).
- **Current sub-phase:** **P2-B · Onboarding and billing** in progress (P2-B rows still in CARRIED_LATER: move them at its start). **P2-A closed 2 Dec.** **P1 closed 27 Nov** (P1-18 closed fast 27 Nov; P1-D, P1-C 26–27 Nov; P1-B 25 Nov). PD-C closed 25 Nov.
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
1. Lane A: P2-B close (C-136, dashboard flake, full E2E, reviews), then P2-14, P3 brief.
2. Lane B: P2-12 Admin shops (first `/resume` on Badshah's laptop claims it).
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
| C-129 | P2-06 (DECISIONS 1 Dec "P2-06 step B") | P2-14 | Admin QR & NFC lists open `nfc_replacement` admin tasks and closes them: sent → old tag `replacement_sent`; replaced → task `done` (closed_by, audited); cancelled → tag back to `active` | integration + E2E |
| C-130 | P2-A close (CI 46258011949, scheduled 46414736770, spec-repeat 46824617872) | P2-16 (phase gate) | `[P1-15] the celebration plays under 4× CPU throttling with no long task over 65 ms @perf` quarantined on pixel7 and (main CI 46847944830) desktop1440 (T-14): LoAF on CI shows one 47–88 ms task, React's throttled Suspense reveal committing the moment, 31–62 ms forced style + layout from the Overlay's layout-effect `showModal()` on /dev/motion (KI-133). Make the mount commit ≤ 50 ms (or measure where moments play), remove the fixme | spec-repeat pixel7 + desktop1440 perf ×15 green, LoAF max ≤ 50 ms |
| C-136 | P2-09 security re-review MEDIUM (3 Dec) | P2-B close | A support re-send of the owner invite mails the shop's real plan: support can't read `plans`, so a lifetime shop's mail says "monthly" (repos/billing.ts:897, jobs/billing-mail.ts `invite.plan ?? "monthly"`). Narrow definer read of the plan type, or fail, never a default | integration: support re-sends for a lifetime shop |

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
