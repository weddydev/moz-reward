# PROGRESS — read this first every session

_Current state only, ≤ 120 lines. History goes to SESSION_LOG.md. AUDIT.md is frozen history (open items live here)._

## Baton
Baton: parallel mode (progress/PARALLEL.md): no baton while it's on; each lane's handoff is its block under **Lanes**

## Handoff note
_Parallel mode is on (PX-01, human 3 Dec 2026; `docs/plans/parallel-mode.md`): `/resume` reads **your lane block** below and `pnpm parallel status`; `/handoff` isn't used, every stop is a `/checkpoint` that updates only your block._

## Lanes
### Lane A · talha.syed
- **Last updated:** 2026-12-16 06:40 IST, talha.syed (autopilot **resumed** 05:58 on the human's word, until 09:30; next restart timer 11:03). **Since 06:00:** merge-steward rebased both branches onto main `79f78312`: `wip/P5-07` **`4ce159e4`** (CI 49685930084 running; replaces `a7becfa7` below) and `wip/P5-08` **`12e258e0`** (CI 49687291726; replaces `b65b6fbd`; CI 49680228767 on `b65b6fbd` green). P5-08 **step H running**; then C (incl. gilded-gate convergence FOLLOWUPS line, lane B's 06:12 data) and D. P5-07 not ticked: still parked for the human's landing decisions.
- **Now:** **P5-07** (security-relevant) on `wip/P5-07`: pushed HEAD **`a7becfa7`** = rebased onto main `c91acdaf` 04:19 by merge-steward (2 mechanical FOLLOWUPS conflicts; no migration renumber, main ends at 0140; `pnpm check` green; CI 49667461991 **green**; pre-rebase `6f5b1c21` CI 49653774128 green); `6f5b1c21` = H4 review LOW (recovery codes proven stored as ciphertext, int test). Done: A–E, E2, F1, F2, G1, **H1** gate:task + walk `docs/evidence/P5-07-walk.md`, **H2** final-review MEDIUMs fixed (re-review: no findings), **H3** `adcc5eca` SECURITY_REPORT 83 evidence / 19 deferred (DECISIONS "P5-07 step H3": → P5-12, P5-13, P5-14) / 13 open (each on a human or a first run), new tests `scripts/supply-chain.test.ts`, `scripts/sql-raw.test.ts`, Google PKCE; **H4** `43e07e62` recovery-code options explicit (= library defaults; re-review running). **PARKED for the human (landing):** see AUTOPILOT_REPORT lane A "Parked". Locks: `package.json`, `pnpm-lock.yaml`, `tsconfig.json`, `.github/workflows/{codeql,deploy,scheduled}.yml`. **Also now: P5-08** (Performance pass; ready since P5-02 landed) claimed `7c5cea4`, `wip/P5-08` from main `7c5cea49`; `wip/P5-08` HEAD **`b65b6fbd`** (CI 49680228767 running; `dbde879a` CI 49673744911 green; `4bb846a3` CI 49665202269 green): done A plan, E images audit (`c7b4cf10`: covers must state `sizes`, demo covers ≤ 64 KB), **E2** (`dbde879a`: uploaded photos served at the displayed size, `<picture>` AVIF/WebP srcsets from self-describing file names, no migration; KI-265), B robots/sitemap, F caching-headers spec (6/6), **G** `pnpm db:explain` on the launch-tier seed (top 20 + all 42,999 plans: no seq scan on a table >10k rows, slowest p95 2.85 ms session refresh; no index migration; KI-264). **E3** `b65b6fbd` (pushed 05:35; CI 49680228767 running; `dbde879a` CI 49673744911 green): per-width cover encoder settings, 1280 ≤ 98 KB AVIF on all samples; **1920 most-detailed sample 167.7 KB = Decision needed** (AUTOPILOT_REPORT lane A Questions). Next: **H** motion FOLLOWUPS (the step-H subagent was cut off by the weekly limit at its start; nothing committed, start H afresh) + C-225; C Lighthouse + D bundles after lane B's P5-03 lands.
- **Next (exact):** (1) P5-07 rebased `a7becfa7` is green (CI 49667461991): ready to land once the human decides. (2) Morning, the human decides: land P5-07 with carries (P5-12/P5-13/P5-14 CARRIED rows per DECISIONS "P5-07 step H3" + the walk's proposals), CSP `style-src 'unsafe-inline'`, the recovery-code compare (A accept / B mitigate), demo-owner passkey. Then: rebase on main (+ `pnpm parallel:migrations` if lane B added any), full gate, landing slot, `gh variable set STAGING_URL`, CARRIED rows, PHASES tick, release locks. (3) Meanwhile P5-08 on `wip/P5-08` (read CI 49680228767 before its next push; `next.config.ts` locked `c7136e0`; Areas stay out of lane B's `src/features/{portal,install,pwa}/`; a P5-08 index migration would also be 0141: whichever of P5-07/P5-08 lands second runs `pnpm parallel:migrations`). P5-12 waits for P5-07.
- **Half-done:** nothing uncommitted or unpushed. Staging break-glass account not created yet (step G, H-105). Worktree `../moz-main-A` (detached origin/main, for progress commits).
- **Not yet tested:** CI 49680228767 on `b65b6fbd` (P5-08, running); real-phone srcset pick (Chromium `isMobile` emulation picks before the meta viewport, KI-265); a real CodeQL/ZAP/SBOM run on GitHub (step G; the first Monday ZAP 21 Dec). Verified this session: `break-glass.spec.ts` 2/2 and `vulnerability-disclosure.spec.ts` 2/2 (Chromium, production build), screens 320/390/1440 inspected; backup files 29/29; E2 re-review done; passkey E2E on WebKit/Firefox impossible (H-106); R2 If-None-Match + bucket lock (step G, H-103) and the staging S3 secret-equality boot check. Carried from P4: k6 launch tier, rollback rehearsal, test:live, ZAP, storage C-100/C-127/C-217, Demo 5 shots (C-221–C-226, P5-12); staging smoke of fix-qa groups 1–5 signed-in flows; 0130 backfill on staging; P4-05 startup check in a real production boot.
- **Human:** **Decision needed (asked 15 Dec ~11:55, still open):** the staging demo admin owner will need a passkey (the weekly demo reset likely removes it): the presenter registers a real passkey after each reset (secure), or demo accounts are exempt on staging (weaker)? Built secure until answered. **Please glance at DECISIONS "P5-07 step E2" item 3** (break-glass may not open/approve account recoveries; took the secure option). Staging-login delivery to lane B; H-78, H-77, H-12, T-5/T-1/T-2; old remote wip branch deletes (Bash guard refuses them for Claude). Lane A H range H-100–119; P5-07 human tasks H-103–H-107 (H-107 new: the `security@mozrewards.com` mailbox).
- **Watch:** Times: `TZ=Asia/Kolkata date`, never guessed. zsh: quote `"origin/x:path"` refs and never `$B:src` (zsh `:s` modifier). `pnpm parallel claim` refuses ad-hoc items (FOLLOWUPS). Cross-lane: `progress/SIGNALS.md`; never wait on lane B. `src/server/emails/{registry,ids}.ts` are HOT, not lock-required. Don't push (pre-push `pnpm check`) while a gate's int or E2E step runs on this laptop. The break-glass E2E runs in the `chromium` project only, serial (one account per environment). `package.json` + `scripts/release-db-check.ts` change on both P5-07 and P5-08: the `package.json` lock (held under P5-07) is NOT released at P5-07's landing; it moves to P5-08 (relock), and P5-08's rebase keeps both sides. A new role writing users/accounts/two_factors/passkeys needs EXECUTE on `is_break_glass_user` (guard test says so).

### Lane B · Badshah
- **Last updated:** 2026-12-16 06:04 IST, Syedbadeshah76 (autopilot on until 09:00; next timer 07:36)
- **Now:** **P5-04** (Android app) on `wip/P5-04`, pushed HEAD `c55cdd14`: everything that needs no account, key or phone is built; `gate:task` PASS; CI **49679409333** red on two things outside the diff (Microsoft apt server 403; the fraud plan test, FOLLOWUPS): the two jobs are re-running. The app itself has never been compiled. Beside it: the P2-02 "offline counter" flake on `wip/P5-A-offline-flake` (stacked on `wip/P5-04`). P5-03 closed 16 Dec.
- **P5-B close:** **closed 15 Dec 19:27** (Sentry glance clean). Main CI 49529204949 and staging Deploy 49533977065 green.
- **Next (exact):** (1) CI 49679409333 green → land `wip/P5-04`, staging check of `/.well-known/assetlinks.json` without the login. P5-04 is **not ticked**: it waits for H-122–H-126 (key, build, phone, Play). (2) The flake fix: CI, land. (3) The rest of the P5-A close that needs no human, then P5-09.
- **Human:** H-61 + H-38 + H-68 branch deletes. Reply-keyword moderation flag (FOLLOWUPS, needs your word). Rotate the staging login (H-53): it was exposed in a chat.
- **Half-done:** nothing uncommitted or unpushed.
- **Not yet tested:** P5-03: a real Chrome install prompt, a real iPhone, the Android app; the other customer specs on WebKit now that iPhones show the chip (twice-weekly run). P5-02 signed in on staging (H-121), real push service, a real iPhone's storage eviction.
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
