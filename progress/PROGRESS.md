# PROGRESS — read this first every session

_Current state only, ≤ 120 lines. History goes to SESSION_LOG.md. AUDIT.md is frozen history (open items live here)._

## Baton
Baton: parallel mode (progress/PARALLEL.md): no baton while it's on; each lane's handoff is its block under **Lanes**

## Handoff note
_Parallel mode is on (PX-01, human 3 Dec 2026; `docs/plans/parallel-mode.md`): `/resume` reads **your lane block** below and `pnpm parallel status`; `/handoff` isn't used, every stop is a `/checkpoint` that updates only your block._

## Lanes
### Lane A · talha.syed
- **Last updated:** 2026-12-14 11:42 IST, talha.syed (checkpoint: P5-01 step C committed + pushed, step D next)
- **Now:** **P5-01** (Me, privacy and data, help; 🔒) on `wip/P5-01`, HEAD `f2d2c283` (pushed; CI 49225014871 NOT VERIFIED until it reports; step B's CI 49215861726 green). Steps B + C done. Step C: `requestMyDataExportAction` + pending notice, DSAR promised-category map test, expired-link "Ask for a new copy", `updateOwnProfile` + `account-phone-changed` mail (tenant job), `signOutOtherDevices`, last active by day, C-55 wording v2026-12-14 (DECISIONS 14 Dec step C); int profile-edit/signed-in-devices/dsar-export/join/notification-inbox/account-deletion + authz me/sessions green, `pnpm check` PASS. **Next step: D** (screens: Me, profile, privacy and data, delete confirm, `/delete-account`, help; plan §5, §10 + §11 "Step D owes"; E2E `[J12][P5-01]`, C-220 links, C-55 toggle; screenshots 320/390/1440), test first.
- **Next:** after P5-01: P5-07 (lane B's P5-06 landing + signal), P5-08 (P5-02), P5-12 (human T-5/T-1 decisions), P5-11, P5-13, P5-14. C-314 part of P5-01 after P5-06 lands.
- **Half-done:** P5-01 steps D–F (plan §8). Step E owes the privacy-policy + DSAR_AND_ERASURE.md marketing wording (lane B's P5-06 files) and C-314, after P5-06 lands. Worktree `../moz-main-A` (detached origin/main, for progress commits; remove when done). DECISIONS.md on the branch will conflict with P5-06's append at the rebase: keep both (signal 10:27).
- **Not yet tested:** P4's skipped staging steps (k6 launch tier, rollback rehearsal, test:live, ZAP, storage C-100/C-127/C-217, Demo 5 shots) — carried to P5 (C-221–C-226, P5-12), NOT VERIFIED until then. Staging smoke of fix-qa groups 1–5 signed-in flows; 0130 backfill on staging; P4-05 startup check in a real production boot.
- **Human:** staging-login delivery to lane B (your call: send it yourself; Badshah has no public SSH key for an encrypted copy). H-100 demo photos, H-79, H-78 (now only for P5 staging steps), H-74/H-75/H-77 + OSA, H-65, H-12 (start now, gates P5-04), P5 money decisions T-5/T-1/T-2. Delete old remote wip branches (Bash guard refuses it for Claude: `wip/P4-10`, `wip/P5-brief`, `wip/P4-10-a4`, `wip/fix-qa-1212-*`, `wip/dbg-*`, `wip/fu-A-p410{a,b}`, `wip/P4-0{1..5}`, `wip/P4-A-close`, `wip/A-darwin-shell`). Lane A's H range is now H-100–119 (P5 plan).
- **Watch:** Times: `TZ=Asia/Kolkata date`, never guessed. `pnpm parallel claim` refuses ad-hoc items (FOLLOWUPS). Cross-lane: `progress/SIGNALS.md`; never wait on lane B. Don't push (pre-push `pnpm check`) while a gate's int or E2E step runs on this laptop.

### Lane B · Badshah
- **Last updated:** 2026-12-14 08:30 IST, Syedbadeshah76 (autopilot run 2 ended at the 09:00 soft stop; checkpoint)
- **Now:** **P5-05 landed** (merge `a78aa316`; main CI 49193518555 green). **P5-06 · Compliance audit** on `wip/P5-06` `cc52ce4e` (worktree `../moz-P5-06`): `docs/COMPLIANCE_REPORT.md` 120 rules = 120 rows (Met 94 · Deferred 3 · Open 23) + `[P5-06]` report test; `security-reviewer` compliance pass: no BLOCK/HIGH; **M1 fixed** (`cc52ce4e`: no recipient count for adults-only announcements / 18+ offer notices; int 94/94, unit 35/35); **M2** → C-314 on P5-01. Findings list: `docs/plans/p5-06.md` §6.
- **Next:** (1) read CI 49201727096 on `cc52ce4e` (CI 49196372481 on `95b3e0d4` was green). (2) P5-06 step D rest (`docs/plans/p5-06.md` §6): static incentive test over `src/app` + `drizzle/*.sql` (rows 1-02/1-06), 7-02 `is_adult_confirmed` readers test, 4-06 no-payment test + `package.json` SDK check, 2.7-01 receipt initials + ledger `reason` codes, 2.6-12 "[erased]" appeal test, LOW citation fixes; mark M1 fixed in §6. Then E (C-45 ROPA/DPIA, processor register vs C-41), F close (gate:task, DECISIONS for Deferred 4-08, 7-06, 2.2-13), land, **signal lane A** (their P5-07). (3) P5-B close (FOLLOWUPS: devices.spec iphone14, PD-08 wipe @perf, celebration @perf).
- **Human:** H-98 done. Decide Demo 3 invoice-details seeding (doc only, recommended). H-13, H-14; H-83 🟠 part 2 at each load run.
- **Half-done:** `wip/P5-06` `cc52ce4e` pushed (plan, report, step C, compliance findings, M1 fix); CI 49201727096 running (NOT VERIFIED). Use `pnpm vitest run --project integration <files>` to run a few int files (`pnpm test:int -- <files>` runs the whole suite).
- **Not yet tested:** CI on `77ef5a69` and `943b9965` (running). macOS Chromium date-input language. H-72 steps 2+4 / H-67 on real phones (talha.syed). KI-349 across a real UK midnight.
- **Watch:** `.env.local` has `S3_PRIVATE_BUCKET` since 8 Dec 22:20 IST (H-56 part 1, KI-98). **Never symlink node_modules into a worktree** (KI-145). Lane A keeps adding migrations: rebase + `pnpm parallel:migrations` before landing. Clock: IST (+05:30), shell UTC. The VPS admin key `badeshah` is the Windows-side key, not WSL's (H-88).
- **Leftover:** none (`../moz-gate-P2-16` already gone). Old worktrees and lane B's merged/scratch branches removed 13 Dec (H-93). **Run `pnpm parallel` from `~/moz-main-B`.**

## Status
- **Phase:** **P2 — Shop operations, onboarding, admin closed 9 Dec** (lane B; Claude signed off, `docs/evidence/P2-close.md`). **P3 in progress** (parallel; P3-14 hardening with lane A). P1 — Core loyalty **closed 27 Nov** (human; demo walkthrough H-55 and side-by-side H-54 with the human). PD closed 25 Nov. P0 closed 17 Nov (human).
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
2. Lane B: next per `pnpm parallel next` (queue after the P2 close; no P4 until the human says so).
3. Human any time: H-08b, H-56, H-45, H-53, H-38, H-51 (b).

## CARRIED (a task can't be ticked while a row targets it)
Rows that target P2–P5 live in `progress/CARRIED_LATER.md` (moved 23 Nov 2026, human-approved, to keep this file light): read it at every phase close and when a P2–P5 task starts, and move a phase's rows back here when that phase starts. The same rule applies there: a task can't be ticked while a row targets it.
| ID | From | To | Criterion | Proof |
|---|---|---|---|---|
| C-16 | B-CR-12 | passkey UI task | Passkey re-sign-in over a stale session | E2E |
| C-39 | P0-10 review | first P1 task that puts a menu, select or popover inside a Modal/SidePanel/BottomSheet | `Popover` portals to `<body>`, so inside a `showModal()` dialog it renders under the top layer and is inert: portal into the open dialog (or the top layer) and re-check placement | E2E: popover opened inside a modal is visible and clickable |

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
