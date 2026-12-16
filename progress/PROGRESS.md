# PROGRESS — read this first every session

_Current state only, ≤ 120 lines. History goes to SESSION_LOG.md. AUDIT.md is frozen history (open items live here)._

## Baton
Baton: parallel mode (progress/PARALLEL.md): no baton while it's on; each lane's handoff is its block under **Lanes**

## Handoff note
_Parallel mode is on (PX-01, human 3 Dec 2026; `docs/plans/parallel-mode.md`): `/resume` reads **your lane block** below and `pnpm parallel status`; `/handoff` isn't used, every stop is a `/checkpoint` that updates only your block._

## Lanes
### Lane A · talha.syed
- **Last updated:** 2026-12-16 10:33 IST, talha.syed (checkpoint; human leaving, limit nearly used)
- **Now:** **P5-07** (security-relevant) on `wip/P5-07` **`2160b006`** (pushed): rebased by merge-steward onto main `b85c2799` (P5-04 + P5-A fixes; 5 append-only conflicts, both sides kept; migrations 0141–0143 unchanged), `pnpm check` 5562 green; **CI 49719478748 running**. Landing rows drafted (below). **P5-08** on `wip/P5-08` **`5b8a916f`** (pushed; CI running; `26ecde92` CI 49718533838 green): done A, B, C, **D** (D1 `26ecde92`: zod + passkey client out of customer/dashboard JS, guard `src/lib/client-bundle.guard.test.ts`; me 260.4 → 213.5, me-security → 195.2, me-privacy-complaint → 195.0, dashboard-offers → 199.1. D2 `9631977d`: bundle report from the analyzer's own initial chunks, 37 routes, 0 unexplained. **Human accepted ceilings for the 21 remaining routes 16 Dec ~10:30**, `5b8a916f`, DECISIONS "P5-08 step D ceilings"), E, E2, E3, F, G, H. Locks: P5-07 `package.json`, `pnpm-lock.yaml`, `tsconfig.json`, `.github/workflows/{codeql,deploy,scheduled}.yml`; P5-08 `next.config.ts`.
- **Next (exact):** (1) **Land P5-07** once CI 49719478748 on `2160b006` is green (if Chromium shard 1 times out, `gh run rerun <id> --failed`, KI-267; if main moved, rebase again first): landing slot (parallel.md D), merge, then on main: CARRIED rows **C-227–C-231** (T-21 → P5-14; signed-in staging ZAP → P5-12; H3 production-infra rows → P5-12; incident section → P5-13; schema sweep + §14 inventories + assurance → P5-14; text in DECISIONS "P5-07 step H3" + "landing decisions") and **retarget C-211 P5-07 → P5-12** (first Monday ZAP review); PHASES tick; release locks except `package.json` → relock for P5-08; `gh variable set STAGING_URL`; SIGNALS row to lane B. (2) **P5-08 close:** rebase onto main after P5-07, `pnpm gate:task`, criteria + CARRIED walk (incl. C-225), landing. Then P5-12.
- **Half-done:** nothing uncommitted or unpushed. Worktrees: `../moz-main-A` (detached origin/main), `../moz-P5-07` (`wip/P5-07`).
- **Not yet tested:** CI 49719478748 (P5-07 `2160b006`) and CI on P5-08 `5b8a916f`, both running; P5-08 gate:task; real-phone srcset pick (KI-265); first CodeQL/ZAP/SBOM runs on GitHub (after P5-07 lands). Carried from P4: k6 launch tier, rollback rehearsal, test:live, storage C-100/C-127/C-217, Demo 5 shots (C-221–C-226, P5-12). Open questions to the human (AUTOPILOT_REPORT lane A): 1920 cover bytes (E3), secret scanning, three old wait loops.
- **Human:** Handed to Badshah 16 Dec (human's word; SIGNALS row): every Windows-doable task; talha.syed keeps H-30 and his own H-106 passkey. P5-07 decisions given 16 Dec ~06:50 (land with carries; CSP inline styles kept for launch; recovery-code compare option A; staging demo accounts exempt from the passkey for now).
- **Watch:** Times: `TZ=Asia/Kolkata date`, never guessed. zsh: quote `"origin/x:path"` refs and never `$B:src` (zsh `:s` modifier). `pnpm parallel claim` refuses ad-hoc items (FOLLOWUPS). Cross-lane: `progress/SIGNALS.md`; never wait on lane B. `src/server/emails/{registry,ids}.ts` are HOT, not lock-required. Don't push (pre-push `pnpm check`) while a gate's int or E2E step runs on this laptop. The break-glass E2E runs in the `chromium` project only, serial (one account per environment). `package.json` + `scripts/release-db-check.ts` change on both P5-07 and P5-08: the `package.json` lock (held under P5-07) is NOT released at P5-07's landing; it moves to P5-08 (relock), and P5-08's rebase keeps both sides. A new role writing users/accounts/two_factors/passkeys needs EXECUTE on `is_break_glass_user` (guard test says so).

### Lane B · Badshah
- **Last updated:** 2026-12-16 09:41 IST, Syedbadeshah76 (autopilot on, until 17 Dec 09:00; next timer 12:37)
- **Now:** **P5-A review fixes landed** as `370c2245` (CI 49711532489 green on `1d9de2c4`, @perf on attempt 2 after a Microsoft apt 403, KI-204); local `gate:task` had failed at E2E (two pixel7 timeouts: one test split, the other passes alone) and was not re-run. Main CI and the staging Deploy pending. **P5-04** not ticked: H-121, H-122, H-123 done 16 Dec; H-124 waits for the Deploy. Beside it: **P5-09** step A on `wip/P5-09` (stacked on `wip/P5-A-close`; rebase onto main) and `wip/ci-apt-vendor` `9714a009` (CI 49714463769).
- **P5-B close:** **closed 15 Dec 19:27** (Sentry glance clean). Main CI 49529204949 and staging Deploy 49533977065 green.
- **Next (exact):** (1) main CI on `370c2245` green → Deploy → `pnpm tsx scripts/twa.ts check staging 23:28:B6:CF:73:C1:3C:7C:94:FB:E7:CC:0C:70:A0:2E:5D:17:4D:05:A1:B3:CB:11:42:D9:FC:40:1B:7B:1F:CD` must PASS, then tell Badshah to start H-124. (2) QA of the changed screens, then the P5-A close once P5-04 is ticked. (3) land `wip/ci-apt-vendor` after that main CI run ends. (4) P5-09.
- **Human:** H-61 + H-38 + H-68 branch deletes. Reply-keyword moderation flag (FOLLOWUPS, needs your word). Rotate the staging login (H-53): it was exposed in a chat.
- **Half-done:** nothing uncommitted or unpushed.
- **Not yet tested:** The Android app (never compiled). P5-03: a real Chrome install prompt, a real iPhone; the other customer specs on WebKit now that iPhones show the chip (twice-weekly run). P5-02: real push service, a real iPhone's storage eviction.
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
