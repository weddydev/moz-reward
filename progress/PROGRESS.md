# PROGRESS — read this first every session

_Current state only, ≤ 120 lines. History goes to SESSION_LOG.md. AUDIT.md is frozen history (open items live here)._

## Baton
Baton: parallel mode (progress/PARALLEL.md): no baton while it's on; each lane's handoff is its block under **Lanes**

## Handoff note
_Parallel mode is on (PX-01, human 3 Dec 2026; `docs/plans/parallel-mode.md`): `/resume` reads **your lane block** below and `pnpm parallel status`; `/handoff` isn't used, every stop is a `/checkpoint` that updates only your block._

## Lanes
### Lane A · talha.syed
- **Last updated:** 2026-12-15 15:45 IST, talha.syed (checkpoint; P5-07 step E built and pushed, review findings → E2)
- **Now:** **P5-07** (security-relevant) on `wip/P5-07` HEAD `58743bba` (pushed; **branch CI 49515576510 on it queued**, read it before the next push). Done: A, B, C (+ fixes), D1 `3766d509`, D2 `8d873958` (CI 49507667671 green); **E `59850107`**: sealed break-glass owner (migration 0142 + `drizzle/concurrent/0142_*`: `admin_members.break_glass`, seal trigger allowlist moz_worker/moz_owner/superuser, last-owner exclusion, 2FA reset 'sealed', `admin_team()` + break_glass), sign-in alert = audit + `email:ops-alert` outbox in one tx in `session.create.before` (`src/server/auth/break-glass.ts`; refuses on failure), failed-attempt alerts (`staff-login.ts`), 30-min limit via `privilegedSessionMaxMs` (cookie, streams, account endpoints, `decideAdminRole`), passkey-rule exempt + no passkey registration, banner `src/features/admin/break-glass/BreakGlassBanner.tsx`, team UI sealed, CLI `scripts/break-glass.ts` (generate/create/remove; `cli/break-glass.mjs`), RUNBOOK §48, DECISIONS "P5-07 step E", FOLLOWUPS D2 LOW 6 closed; `58743bba` = plan §"E review". Tests: int break-glass 16/16 + affected 79 files 5702/5702; unit check PASS; E2E `tests/e2e/break-glass.spec.ts` + admin-team + passkeys chromium 6/6; `db:release-check` PASS. Security review of E: no BLOCK/HIGH; **MED-1..4 + LOW-5..7 open → step E2**. Locks held: `package.json` (step F `sbom`).
- **Next (exact):** (1) read CI 49515576510 on `58743bba`; red → fix first. (2) **Step E2** = the E review fixes, test-first, exactly as `docs/plans/p5-07.md` §"E review" lists: MED-1 seal triggers on users/accounts/two_factors/passkeys for the break-glass user (+ int as moz_auth); MED-2 refuse `/change-password` for break-glass; MED-3 conformance spec cookie Max-Age ≤ 1800 + 30-min cut-off, int `streamDeadline` + `/update-user` at 31 min; MED-4 failure alerts one per account per 15 min (Redis SET NX) + DECISIONS amend; LOW-5/6 fix; LOW-7 decide (refuse break-glass in two-person rules, or DECISIONS). Re-review the E2 diff only. (3) Step F: `security.txt` needs a public security contact (OPERATOR emails are H-23 placeholders) → config var (`SECURITY_CONTACT`, `SECURITY_TXT_EXPIRES`, production only) + a new lane A H- task for the mailbox; VDP page; CodeQL; ZAP in scheduled.yml; SBOM. Then G, H. After P5-07: P5-08, P5-12, P5-11, P5-13, P5-14.
- **Half-done:** E2 not started (nothing uncommitted). Staging break-glass account not created yet (step G: Claude runs `generate` + `create` over SSH, H-105 imports the file; break-glass mailbox address to pick then). Worktree `../moz-main-A` (detached origin/main, for progress commits).
- **Not yet tested:** CI on `58743bba` (queued); E review MEDIUMs open (above); passkey E2E on WebKit/Firefox impossible (H-106); full `test:int` locally; R2 If-None-Match + bucket lock (step G, H-103) and the staging S3 secret-equality boot check NOT VERIFIED. Carried from P4: k6 launch tier, rollback rehearsal, test:live, ZAP, storage C-100/C-127/C-217, Demo 5 shots (C-221–C-226, P5-12); staging smoke of fix-qa groups 1–5 signed-in flows; 0130 backfill on staging; P4-05 startup check in a real production boot.
- **Human:** **Decision needed (asked 15 Dec ~11:55, still open):** the staging demo admin owner will need a passkey once D ships (the weekly demo reset likely removes it): the presenter registers a real passkey (secure; redo after each reset), or demo accounts are exempt on staging (weaker)? Built secure until answered. Staging-login delivery to lane B; H-78, H-77, H-12, T-5/T-1/T-2; old remote wip branch deletes (Bash guard refuses them for Claude). Lane A H range H-100–119; P5-07 human tasks H-103–H-106.
- **Watch:** Times: `TZ=Asia/Kolkata date`, never guessed. `pnpm parallel claim` refuses ad-hoc items (FOLLOWUPS). Cross-lane: `progress/SIGNALS.md`; never wait on lane B. `src/server/emails/{registry,ids}.ts` are HOT, not lock-required. Don't push (pre-push `pnpm check`) while a gate's int or E2E step runs on this laptop. The break-glass E2E runs in the `chromium` project only (one account per environment, shared E2E DB).

### Lane B · Badshah
- **Last updated:** 2026-12-15 15:09 IST, Syedbadeshah76 (P5-B close: gate:task red on time limits only, fixing)
- **Now:** **P5-B close** on `wip/P5-B-close`, HEAD `2374f1d1` (pushed; CI 49513754319 running; `125ddd58` CI 49500656045 green; adds the me.spec fix KI-365 and the backup-verify fix KI-366). COMPLIANCE_REPORT rows 2-02 and 2.7-05 Met (P5-01 landed); header 121 rows: Met 110 · Deferred 6 · Open 5. Reviews done (code CHANGES REQUIRED → H1 fixed; security PASS WITH FIXES; design PASS WITH FIXES; QA 2 major / 7 minor), all HIGH/MEDIUM + cheap QA minors fixed with tests, LOWs in FOLLOWUPS; evidence `docs/evidence/P5-B-close.md`. devices.spec fix: spec-repeat iphone14 ×20 49246445511 green. Staging smoke PASS (H-120 login). CI 49246445595 on `06b8cbd4` red on 3 of the close's own E2E assertions (copy pin, Cookie settings testid, Game Rules box during the wide remount): fixed in `2bbdb192`, CI 49257372369 **green**.
- **Next:** (1) Two time-limit failures on the loaded WSL laptop: `legal-pages.spec` on `125ddd58` (split per page in `2374f1d1`, KI-367), then `demo-seed.test` [P3-12] on `2374f1d1` (15 s limit, 6 s alone; own limit next, KI-368). (2) Then a green `pnpm gate:task P5-05 P0-06 P0-13 P4-06 P2-08` (the gate picks P5-01 by itself: pass the close's tags). (3) 1440 `game-start-rules-link` + 320 notice shots inspected 15 Dec, OK. (4) Land through the slot (section D): PHASES tick P5-B, SESSION_LOG, `pnpm parallel done "P5-B close"`. (5) P5-02.
- **Human:** Sentry glance (release `7cf843c9`) for the P5-B close: NOT VERIFIED until then. H-61 + H-38 + H-68 branch deletes. Reply-keyword moderation flag (FOLLOWUPS, needs your word). Rotate the staging login (H-53): it was exposed in a chat.
- **Half-done:** P5-B close: everything is on `wip/P5-B-close` `2374f1d1` except the KI-368 edit; gate:task not yet passed on it. One pre-push run on 15 Dec had 2 red unit tests (names not captured); the next two full unit runs on the same commit were green. Unexplained: if it returns, save the full log.
- **Not yet tested:** the gate's perf E2E step (not run after the timeout); macOS Chromium date-input language; KI-349 across a real UK midnight.
- **Watch:** staging login is in `~/.config/moz/staging-auth` (WSL). **Never symlink node_modules into a worktree** (KI-145). Lane A keeps adding migrations: rebase + `pnpm parallel:migrations` before landing. Clock: IST (+05:30). VPS SSH as `badeshah` works from WSL; the key has a passphrase, so ask Badshah when SSH is needed.
- **Leftover:** WSL worktree `~/moz-main-B` (main, progress commits); the older worktrees went with the reset. **Run `pnpm parallel` from the main checkout.**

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
