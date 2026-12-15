# PROGRESS — read this first every session

_Current state only, ≤ 120 lines. History goes to SESSION_LOG.md. AUDIT.md is frozen history (open items live here)._

## Baton
Baton: parallel mode (progress/PARALLEL.md): no baton while it's on; each lane's handoff is its block under **Lanes**

## Handoff note
_Parallel mode is on (PX-01, human 3 Dec 2026; `docs/plans/parallel-mode.md`): `/resume` reads **your lane block** below and `pnpm parallel status`; `/handoff` isn't used, every stop is a `/checkpoint` that updates only your block._

## Lanes
### Lane A · talha.syed
- **Last updated:** 2026-12-15 18:06 IST, talha.syed (checkpoint on the human's word; P5-07 step E2 committed and pushed)
- **Now:** **P5-07** (security-relevant) on `wip/P5-07` HEAD **`173b6076`** (pushed; **branch CI 49541488293 running**, read it before the next push; the previous run 49534197712 on `fbb0869a` was green). Rebased onto main `d92e4636` today (merge-steward, FOLLOWUPS both sides kept; `pnpm-lock.yaml` lock retaken `faf9ebc`). Done: A, B, C, D1, D2, E, **E2 `173b6076`** = every E review fix: MED-1 migration **0143** (credential seal triggers on users/accounts/two_factors/passkeys for the break-glass user, definers `is_break_glass_user` + `break_glass_forget_devices`, EXECUTE for every writer role + guard test), MED-2 `/change-password` + `/two-factor/enable` 403, MED-3 int + E2E (`tests/e2e/break-glass.spec.ts`, Max-Age + 30-min cut-off), MED-4 failure alerts once per account per 15 min (`suppressed` count; Redis down → alert), LOW-5 `admin-ip-allowlist` on the code step, LOW-6 remove clears passkeys/trusted devices + `auth.break_glass_changed` alert, LOW-7 break-glass refused in account recovery; the CLI service now takes a `SystemScope` (`scripts/break-glass.ts`). DECISIONS "P5-07 step E2", RUNBOOK §48, COMPLIANCE_REPORT 2.6-21 evidence, plan §"E review" E2 line. Locks held: `package.json`, `pnpm-lock.yaml` (step F `sbom`).
- **Next (exact):** (1) read CI 49541488293 on `173b6076`; red → fix first. (2) **Re-review the E2 diff only** (`security-reviewer` on `58743bba..173b6076` minus the rebase, i.e. `git diff fbb0869a 173b6076`); fix any HIGH test-first. (3) Run the E2E `tests/e2e/break-glass.spec.ts` on a production build (chromium) — not run yet. (4) Step F: `security.txt` (config `SECURITY_CONTACT`, `SECURITY_TXT_EXPIRES`, production only; new lane A H- task for the mailbox), VDP page, CodeQL, ZAP in scheduled.yml, SBOM. Then G, H. After P5-07: P5-08, P5-12, P5-11, P5-13, P5-14.
- **Half-done:** nothing uncommitted. The full `test:int` after the grant fix was stopped part-way (human asked to stop): the earlier full run found 55 failures, all one cause (definer roles without EXECUTE on `is_break_glass_user`, plus `rls.test` pinned definer list), both fixed; re-run of break-glass, rls, referrals, game-db, magic-link files green (109/109) — **full `test:int` NOT VERIFIED** until CI 49541488293 reports. Staging break-glass account not created yet (step G, H-105). Worktree `../moz-main-A` (detached origin/main, for progress commits). Local DB was `db:reset` (0143 edited after first apply).
- **Not yet tested:** CI on `173b6076` (running); full `test:int` (CI); E2E `break-glass.spec.ts` incl. the new MED-3 test; E2 re-review; passkey E2E on WebKit/Firefox impossible (H-106); R2 If-None-Match + bucket lock (step G, H-103) and the staging S3 secret-equality boot check. Carried from P4: k6 launch tier, rollback rehearsal, test:live, ZAP, storage C-100/C-127/C-217, Demo 5 shots (C-221–C-226, P5-12); staging smoke of fix-qa groups 1–5 signed-in flows; 0130 backfill on staging; P4-05 startup check in a real production boot.
- **Human:** **Decision needed (asked 15 Dec ~11:55, still open):** the staging demo admin owner will need a passkey (the weekly demo reset likely removes it): the presenter registers a real passkey after each reset (secure), or demo accounts are exempt on staging (weaker)? Built secure until answered. **Please glance at DECISIONS "P5-07 step E2" item 3** (break-glass may not open/approve account recoveries; took the secure option). Staging-login delivery to lane B; H-78, H-77, H-12, T-5/T-1/T-2; old remote wip branch deletes (Bash guard refuses them for Claude). Lane A H range H-100–119; P5-07 human tasks H-103–H-106.
- **Watch:** Times: `TZ=Asia/Kolkata date`, never guessed. zsh: quote `"origin/x:path"` refs and never `$B:src` (zsh `:s` modifier). `pnpm parallel claim` refuses ad-hoc items (FOLLOWUPS). Cross-lane: `progress/SIGNALS.md`; never wait on lane B. `src/server/emails/{registry,ids}.ts` are HOT, not lock-required. Don't push (pre-push `pnpm check`) while a gate's int or E2E step runs on this laptop. The break-glass E2E runs in the `chromium` project only, serial (one account per environment). A new role writing users/accounts/two_factors/passkeys needs EXECUTE on `is_break_glass_user` (guard test says so).

### Lane B · Badshah
- **Last updated:** 2026-12-15 18:00 IST, Syedbadeshah76 (checkpoint; P5-02 step A built and pushed; P5-B close held on the Sentry glance)
- **Now:** **P5-02** (PWA; security-relevant) on `wip/P5-02`, pushed HEAD `d88545e6` (**CI 49540226362 on it queued**, read it before the next push). Plan `docs/plans/p5-02.md`: design check done (OK with changes; §5 wins over §2). **Step A done:** `public/sw.js` rewritten (shell built whole, promoted on activate; two snapshots with owner + generation guards; public shop photos, 60 at most; updates wait for `apply-update`), `GET /api/me/wallet-snapshot`, `syncOwner` / `clearCardCache` / `PERSONAL_CACHES` in `card-cache.ts`, `src/features/pwa/` warm-up in `PortalShell`, `OfflineWallet`. **Also done:** offline QR to its exact expiry, no Google button in a WebView (`src/lib/webview.ts`), update holds (`src/lib/update-hold.ts`, `use-update-hold.ts`) wired in the five flows. Tests: unit `sw-cache` 27, `sw-push` 16; authz + int 58/58; E2E Chromium `pwa.spec` 4/4 + `member-card.spec` 9/9 on the production build; offline Wallet inspected at 320.
- **P5-B close:** code on main `8886be6d`; main CI 49529204949 and staging Deploy 49533977065 green; staging smoke 15 Dec (401 without the login; `/`, health, policy pages, `/delete-account`, `/sign-in`, `/join`, `/offline`, manifest, `sw.js` 200; `/legal/unknown` 404). **Not ticked: Sentry glance NOT VERIFIED (awaiting human).**
- **Next (exact):** (1) Read CI 49540226362; red → fix first (first WebKit run of `pwa.spec`). (2) **Step B:** `UpdateHost` in `src/features/pwa/`, mounted in `PortalShell`: watches the registration for a waiting worker, shows a persistent "Update available" toast with an Update button (the shared `Toast` closes itself after 3.6 s, so it needs its own), hidden while `updatesHeld()`; tap → `apply-update` → one reload of this tab on `controllerchange`; E2E: one per flow, two tabs, update while offline, 404 asset, upgrade from the P1-14 worker. (3) Step C: push restore (cookie bound to the session id, H1/M2/M3), `ready` timeout in `push-client.ts` (H3), WebView push text. (4) Step D: maskable icons, Apple touch icon, screenshots, staging `@pwa` list incl. `/offline`. (5) Step E: DECISIONS (cache limits, residual, `/offline` on staging), RUNBOOK §19, Cookie Notice + COMPLIANCE §2.6, SECURITY §6, MAP; security review of the diff; `gate:task`; close. Any time: Sentry glance done → tick P5-B in PHASES, `pnpm parallel done "P5-B close"`, `pnpm docker:tidy`.
- **Human:** Sentry glance for the P5-B close (last 7 days, incl. up to 2 rows below the fold, nothing new since the 15 Dec deploy). H-61 + H-38 + H-68 branch deletes. Reply-keyword moderation flag (FOLLOWUPS, needs your word). Rotate the staging login (H-53): it was exposed in a chat.
- **Half-done:** nothing uncommitted. `EnrolTotp` sign-out clean-up asked of lane A (SIGNALS 15 Dec 17:42; no reply yet). Until step B lands, a new worker on this branch waits with no toast to apply it. Laptop: the move off drive E is prepared and waits for Badshah to run it at a clean stop.
- **Not yet tested:** CI on `d88545e6` (queued); P5-02 on WebKit and Firefox; signed-in staging smoke of the P5-B merge; macOS Chromium date-input language; KI-349 across a real UK midnight.
- **Watch:** staging login is in `~/.config/moz/staging-auth` (WSL). **Never symlink node_modules into a worktree** (KI-145). Lane A keeps adding migrations: rebase before landing. Clock: IST (+05:30), read with `TZ=Asia/Kolkata date`. VPS SSH as `badeshah` works from WSL; the key has a passphrase, so ask Badshah when SSH is needed.
- **Leftover:** WSL worktree `~/moz-main-B` (main, progress commits). **Run `pnpm parallel` from the main checkout.**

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
