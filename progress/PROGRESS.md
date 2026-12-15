# PROGRESS — read this first every session

_Current state only, ≤ 120 lines. History goes to SESSION_LOG.md. AUDIT.md is frozen history (open items live here)._

## Baton
Baton: parallel mode (progress/PARALLEL.md): no baton while it's on; each lane's handoff is its block under **Lanes**

## Handoff note
_Parallel mode is on (PX-01, human 3 Dec 2026; `docs/plans/parallel-mode.md`): `/resume` reads **your lane block** below and `pnpm parallel status`; `/handoff` isn't used, every stop is a `/checkpoint` that updates only your block._

## Lanes
### Lane A · talha.syed
- **Last updated:** 2026-12-15 11:56 IST, talha.syed (checkpoint; P5-07 step D1 done: passkey server core)
- **Now:** **P5-07** (security-relevant) on `wip/P5-07` HEAD `3766d509` (pushed; **branch CI on it running**, read it before the next push). Done: A `4557a5fb` + design check `7cfe21db`; B `10265c26`; C `546fcf5d` + `d0cb4226` + B finding fix `4fdc3675` + red-CI fixes `4d51624e`, `9e6579f8` (CI 49464761255 green); **D1 `3766d509`**: passkey step-up for every purpose (`src/server/auth/{step-up-proof,passkey-step-up,passkey-rp,passkeys}.ts`, `src/lib/{step-up-proof,passkeys}.ts`), admin owner rule in `decideAdminRole` (`passkey_required` → `/staff/security?passkey=required`), `decideOwnSecurity`/`requireOwnSecurity`, actions `src/features/auth/passkey-actions.ts`, passkey-add grant used up at registration start, removal with last-owner refusal, `email:passkey-changed` + `auth.passkey_*` audit, `@simplewebauthn/{server 13.3.3, browser 13.3.0}` pinned (DECISIONS 15 Dec "P5-07 D"); tests `tests/integration/passkey-step-up.test.ts` 18/18, `tests/authz/passkeys.authz.test.ts` 30/30, `pnpm check` PASS (unit 5,373). Locks held: `package.json`, `pnpm-lock.yaml` (keep through D2).
- **Next (exact):** (1) read CI on `3766d509` (`gh run list --branch wip/P5-07 --limit 1`); red → fix first. (2) **D2**: (a) every existing step-up action takes the proof (`stepUpProofFields` + `refineStepUpProof` + `stepUp()` from `@/server/auth/step-up-proof`; first call returns `{ passkeyOptions }`): `src/features/admin/{customers,broadcasts,fraud,content,shops,system,audit,team,applications}/actions.ts`, `src/features/admin/plans/credit-note-actions.ts`, `src/features/staff/actions.ts`, `src/server/services/customer-export.ts` (C-118); `src/features/admin/StepUpDialog.tsx`, `src/features/staff/StaffBoard.tsx` and the customer export dialog get "Use a passkey" (`startAuthentication` from `@simplewebauthn/browser`); (b) `/staff/security` passkey section (list via `listOwnPasskeys`, add = step-up then `authClient.passkey.addPasskey`, remove) and the `?passkey=required` enrolment state; (c) "Sign in with a passkey" on staff sign-in (`authClient.signIn.passkey`); (d) Chromium E2E with a CDP virtual authenticator: enrolment gate, C-16 stale-session re-sign-in, C-118 passkey-only owner export (WebKit has none: DECISIONS). Then E (break-glass), F, G, H. After P5-07: P5-08, P5-12, P5-11, P5-13, P5-14.
- **Half-done:** D2 not started (nothing uncommitted). Worktree `../moz-main-A` (detached origin/main, for progress commits).
- **Not yet tested:** CI on `3766d509` (running); full `test:int` locally (ran only: passkey-step-up, passkeys authz, audit-checklist, privileged-endpoints, auth-routes, email-templates, view-as, listing-own, customer-actions, admin-team, mfa-bypass, auth-flows: all green); R2 If-None-Match + bucket lock (step G, H-103) and the staging S3 secret-equality boot check NOT VERIFIED. Carried from P4: k6 launch tier, rollback rehearsal, test:live, ZAP, storage C-100/C-127/C-217, Demo 5 shots (C-221–C-226, P5-12); staging smoke of fix-qa groups 1–5 signed-in flows; 0130 backfill on staging; P4-05 startup check in a real production boot.
- **Human:** **Decision needed (asked 15 Dec ~11:55):** the staging demo admin owner will need a passkey once D ships (the weekly demo reset likely removes it): the presenter registers a real passkey (secure; redo after each reset), or demo accounts are exempt on staging (weaker)? Built secure until answered. Lane B ACKed 11:51 (back, healthy, rebasing `wip/P5-B-close`). Staging-login delivery to lane B; H-78, H-77, H-12, T-5/T-1/T-2; old remote wip branch deletes (Bash guard refuses them for Claude). Lane A H range H-100–119; P5-07 human tasks H-103–H-106.
- **Watch:** Times: `TZ=Asia/Kolkata date`, never guessed. `pnpm parallel claim` refuses ad-hoc items (FOLLOWUPS). Cross-lane: `progress/SIGNALS.md`; never wait on lane B. `src/server/emails/{registry,ids}.ts` are HOT, not lock-required. Don't push (pre-push `pnpm check`) while a gate's int or E2E step runs on this laptop.

### Lane B · Badshah
- **Last updated:** 2026-12-15 12:33 IST, Syedbadeshah76 (P5-B close rebased on main and pushed; CI running)
- **Now:** **P5-B close** on `wip/P5-B-close`, HEAD `02ce0eda` (rebased on main 15 Dec, pushed; **CI 49484454393 running**, NOT VERIFIED). COMPLIANCE_REPORT rows 2-02 and 2.7-05 Met (P5-01 landed); header 121 rows: Met 110 · Deferred 6 · Open 5. Reviews done (code CHANGES REQUIRED → H1 fixed; security PASS WITH FIXES; design PASS WITH FIXES; QA 2 major / 7 minor), all HIGH/MEDIUM + cheap QA minors fixed with tests, LOWs in FOLLOWUPS; evidence `docs/evidence/P5-B-close.md`. devices.spec fix: spec-repeat iphone14 ×20 49246445511 green. Staging smoke PASS (H-120 login). CI 49246445595 on `06b8cbd4` red on 3 of the close's own E2E assertions (copy pin, Cookie settings testid, Game Rules box during the wide remount): fixed in `2bbdb192`, CI 49257372369 **green**.
- **Next:** (1) Read CI 49484454393 on `02ce0eda`; red → fix. (2) `pnpm gate:task P5-05 P0-06 P0-13 P4-06 P2-08` (the gate picks P5-01 by itself: pass the close's tags). (3) Inspect 1440 `game-start-rules-link` + 320 notice shots. (4) Land through the slot (section D): PHASES tick P5-B, SESSION_LOG, `pnpm parallel done "P5-B close"`. (5) P5-02.
- **Human:** Sentry glance (release `7cf843c9`) for the P5-B close: NOT VERIFIED until then. H-61 + H-38 + H-68 branch deletes. Reply-keyword moderation flag (FOLLOWUPS, needs your word). Rotate the staging login (H-53): it was exposed in a chat.
- **Half-done:** P5-B close: everything is on `wip/P5-B-close` `02ce0eda`; gate:task not yet passed on it. One pre-push run on 15 Dec had 2 red unit tests (names not captured); the next two full unit runs on the same commit were green. Unexplained: if it returns, save the full log.
- **Not yet tested:** CI on the rebased commit; gate:task E2E for the new specs (cookie-notice same-visit opt-out + 320 page end; leaderboard empty-state link); macOS Chromium date-input language; KI-349 across a real UK midnight.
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
