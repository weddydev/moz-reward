# PROGRESS — read this first every session

_Current state only, ≤ 120 lines. History goes to SESSION_LOG.md. AUDIT.md is frozen history (open items live here)._

## Baton
Baton: parallel mode (progress/PARALLEL.md): no baton while it's on; each lane's handoff is its block under **Lanes**

## Handoff note
_Parallel mode is on (PX-01, human 3 Dec 2026; `docs/plans/parallel-mode.md`): `/resume` reads **your lane block** below and `pnpm parallel status`; `/handoff` isn't used, every stop is a `/checkpoint` that updates only your block._

## Lanes
### Lane A · talha.syed
- **Last updated:** 2026-12-16 16:40 IST, talha.syed (P5-12 steps A–C1, checkpoint)
- **Now:** **P5-12** (production infrastructure) claimed 15:35, on `wip/P5-12` (plan `docs/plans/p5-12.md`, steps A–L). Human decisions 16 Dec: **T-5 → Cloudflare Tunnel** (H-110), **T-4 → keep the 04:30 reboot** (DECISIONS "P5-12 start"). Done on the branch: **A** per-route stats C-305 (worker tails Caddy's access log into redis-queue minute buckets; System page "Requests, last hour"; Caddy log `mode 0640`, it was 0600 on staging so the worker couldn't read it; moz-deploy chmods old files); **B** retention: C-315 journald `MaxRetentionSec=30day` + Docker journald driver + Caddy daily roll (needs the host: harden.sh re-run + deploy), C-316 dated RUNBOOK §51 step (2.6-24 Met), C-117 `exports/` 2-day lifecycle (file + MinIO; R2 apply is step H); **C1** monthly email quota (`EMAIL_MONTHLY_CAP` 3000, `quota.email_month`). P5-08 leftovers checked 16:35: main CI 49766083594 green, Deploy 49770152247 green, staging `/robots.txt` Disallow, sitemap empty.
- **Next (exact):** (1) read CI for `wip/P5-12` `200b2b49` (pushed at this checkpoint; it cancelled 49778199953 on step A); red → fix first. (2) **Step C2**: hourly `provider-usage` sweep (src/server/ops/sweeps.ts pattern) reading R2 storage + Class A/B ops (Cloudflare GraphQL, `CLOUDFLARE_ANALYTICS_TOKEN`, account-wide) and UptimeRobot monitor count (read-only key); cached in redis-queue; health rules `quota.r2_storage`, `quota.r2_ops`, `quota.uptime_monitors` at 70%; System page rows; missing token = "not checked" (H-111 gives the tokens). GitHub Actions: daily `ci:usage` in scheduled.yml failing at ≥ 70% (lock `.github/workflows/`), public repo = no billing (note). Gemini: n/a (review help is local, RUNBOOK §36). (3) Steps D (synthetic checks + post-deploy production smoke), E (cost note, RUNBOOK), then F–K per the plan.
- **Half-done:** nothing uncommitted. `wip/P5-12` pushed at `200b2b49` (steps A, B, C1 = `9026ddb0`, `af11cf66`, `200b2b49`). Worktree `../moz-main-A` (detached main). Pushing `200b2b49` cancelled CI 49778199953 (step A only; the new run covers A–C1). Paths outside the claim's Areas (lane watcher 16:23; no widen command): `scripts/route-patterns.ts`, `scripts/lib/route-patterns.ts`, `scripts/infra-compose.test.ts`, `src/lib/route-patterns.generated.ts`, `src/server/{env.ts,services/system-page.ts,testing/factories.ts,testing/route-stats.ts}`, `src/worker/index.ts`, `.env.example`, `tests/e2e/system-page.spec.ts`, `tests/integration/{storage,usage-month}.test.ts`, `docs/COMPLIANCE_REPORT.md`, and `src/app/api/test/[action]/route.ts` (inside lane B's `src/app/`, additive; signal 16:45). Merged remote branches `wip/P5-07`, `wip/P5-08` await deletion (human step, like H-61).
- **Not yet tested:** CI on `200b2b49` (running); `gate:task` not yet run for P5-12 (at the task end); staging: worker reading the access log after the next deploy with the new Caddy file (NOT VERIFIED until deployed: the System page card on staging with live numbers is C-305's evidence); journald retention on the host (harden.sh re-run, inside a staging freeze). Carried from earlier: Lighthouse full 37-route run after the P5-07 rebase; real-phone srcset pick (KI-265); first scheduled ZAP Mon 21 Dec; SBOM at the first production deploy; k6 launch tier, rollback rehearsal, test:live, storage C-100/C-127/C-217, Demo 5 shots (C-221–C-226).
- **Human:** H-110 (Tunnel: Zero Trust card, two tunnels, tokens as GitHub secrets, Access for Umami) and H-111 (read-only Cloudflare analytics token + UptimeRobot key) added 16 Dec, owner Badshah per the handover unless talha.syed keeps them. H-102 (R2 backups, lane B's human) gates step H. talha.syed keeps H-30 and his own H-106 passkey.
- **Watch:** Times: `TZ=Asia/Kolkata date`, never guessed. zsh: quote `"origin/x:path"` refs and never `$B:src`. `pnpm parallel claim` refuses ad-hoc items (FOLLOWUPS). Cross-lane: `progress/SIGNALS.md`; never wait on lane B. P5-12 touches `src/features/admin/system/` (inside lane B's P5-09 claim `src/features/`; additive: new files + one Stat in SystemView.tsx; signal 15:52). New routes → run `tsx scripts/route-patterns.ts` (route-stats.test.ts fails while the list is stale). Staging SSH as `talha@<VPS_HOST>` (key works; never guess a user, KI-132). Every production or host step runs inside `pnpm parallel staging freeze`. Don't push while a gate's int or E2E step runs on this laptop.

### Lane B · Badshah
- **Last updated:** 2026-12-16 15:44 IST, Syedbadeshah76 (autopilot on, until 17 Dec 09:00; next timer 17:42)
- **Now:** **P5-04 closed** (H-124 done: fine on both phones; Play part → C-317, P5-14). CI fix landed (three Chromium shards), main CI 49747228554 green, Deploy 49750900287 green. **P5-09:** steps A and B (keyboard, focus) done and pushed, `wip/P5-09` `5303f24b`; CI 49765126094 **red**: `redemption.spec.ts:311` (focus doesn't reach the redeem code by keyboard, a step B regression), being fixed with step C.
- **P5-B close:** **closed 15 Dec 19:27** (Sentry glance clean). Main CI 49529204949 and staging Deploy 49533977065 green.
- **Next (exact):** (1) P5-09: fix `redemption.spec.ts:311`; rebase onto P5-08 (`73fc8ed7`, per-route JS ceilings); step C (live regions, form errors, touch targets, the `[P5-09` FOLLOWUPS); land; unlock `globals.css`. (2) P5-A close: the [PD-08], [PD-09] and [PD-03] perf flakes fixed or quarantined (FOLLOWUPS), QA of the screens the P5-A fixes changed. Waiting for Badshah: four text contrasts under 4.5:1 (three are exact Molten values); H-126 (1), (3), (4).
- **Human:** H-61 + H-38 + H-68 branch deletes. Reply-keyword moderation flag (FOLLOWUPS, needs your word). Rotate the staging login (H-53): it was exposed in a chat.
- **Half-done:** P5-09 step C in the main checkout (nothing of step B is uncommitted).
- **Not yet tested:** a page with no browser at all (WebView) in the Android app (only possible on production); P5-03: a real iPhone; P5-02: a real iPhone's storage eviction; the sweep's limits (contrast on gradients and images, a screen reader); step B's keyboard spec skips WebKit; its JS budgets and Lighthouse not measured yet.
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
