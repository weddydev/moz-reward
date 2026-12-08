# PROGRESS — read this first every session

_Current state only, ≤ 120 lines. History goes to SESSION_LOG.md. AUDIT.md is frozen history (open items live here)._

## Baton
Baton: parallel mode (progress/PARALLEL.md): no baton while it's on; each lane's handoff is its block under **Lanes**

## Handoff note
_Parallel mode is on (PX-01, human 3 Dec 2026; `docs/plans/parallel-mode.md`): `/resume` reads **your lane block** below and `pnpm parallel status`; `/handoff` isn't used, every stop is a `/checkpoint` that updates only your block._

## Lanes
### Lane A · talha.syed
- **Last updated:** 2026-12-07 22:58 IST, talha.syed (autopilot run stopped by the human; P3-14 checkpoint)
- **Now:** **P3-14 in progress** on `wip/P3-14`, pushed HEAD **`015aae9b`** (4 commits on main `e997a270`'s base: A `5624076f` parity holdNew KI-225 · B `5b816c51` demo engagement seed · C1 `0ab61089` unsubscribe follow-ups, migration 0116 · C2 part 1 `015aae9b` server follow-ups, migration 0117). Step plan, run log and the B2 security design check: **`docs/plans/p3-14-steps.md`** (read it first). Claim P3-14 held; lock `src/proxy.ts` held (release when P3-14 lands).
- **Next:** (0) **Main is RED (mine):** CI 47922397573 on `5a6a19c6` (P2-16 F landing): WebKit shard 2/5, `[PD-06] slider drag` (`tests/e2e/molten-fields.spec.ts:613`, "the pointer is over the slider's input where it was measured") failed again when re-run alone. F only changed the label-float test in that spec, so the changed-spec run picked the whole file up; same class as KNOWN_ISSUES lines 169/249. Root-cause on CI with `spec-repeat.yml` (TESTING §10, a `wip/dbg-*` branch), fix, `pnpm parallel main green`. Then land **`wip/parallel-main-sync` `45bbcf51`** (KI-304 fix, rebased on `b392fe5b`, CI 47924064826 green; rebase again first). (1) CI on `015aae9b` (`gh run list --branch wip/P3-14 -L 1`): red → fix first. (2) `security-reviewer` on `5624076f^..015aae9b` (C1 unsubscribe token + proxy, C2 scope/process guard, render gate, 0117 banner rules, consent/recaps) before landing. (3) Step **B2 offers seed, human chose option (a)** 22:20 — build to the 12 required changes in the plan (no-arg `ownerScopeForDemoSeed`, env+process guard, `eslint.config.mjs` lock, Brew & Bloom only, `notify:false`, idempotent, audit row), test first, security-reviewer on the diff. (4) C2 rest: L228 L8; QA Q9 SSE cap (design check first). (5) D1, D2, E, F, G, H. Land only when staging is open (lane B froze it 22:13 for H-88 run 3).
- **Half-done:** nothing uncommitted. Draft for B2 on `wip/dbg-P3-14-offers-draft` is NOT usable (security check: rewrite). Re-decisions waiting for step H: DECISIONS 7 Dec "P3-14 step C1" (L228 L3, L228 L4, L229 L2/L233 F-4) and "P3-14 step C2 part 1".
- **Not yet tested:** CI on `015aae9b` (pushed 22:55; it superseded run 47873311541 on `0ab61089`, whose WebKit shard 2/5 failed in `playwright install`, KI-204 class, no test ran; all other finished jobs green incl. parity Chromium on `5624076f`'s run 47865097366). Full 5-project E2E for the `src/proxy.ts` change = that CI run. Seed on staging NOT VERIFIED. Unsubscribe staging criterion 6, weekly owner email real numbers, real-device push (H-67 → C-208), staging review help (H-65): NOT VERIFIED.
- **Human:** H-66 VAPID note (before the P3 close), H-65, H-67, H-68 (also `wip/P3-09`, `wip/dbg-P3-09`, `wip/P3-11`, `wip/P3-12`, `wip/weekly-unsubscribe`, `wip/P3-D-close`, `wip/P3-followups`).
- **Watch:** local push E2E needs a VAPID pair in the shell (KI-218). A spec that saves then reloads needs `trackRsc` (KI-52). `spec-repeat.yml` can't run parity specs (needs the `.github/workflows/` lock to add them). Migrations 0116/0117 are on the branch: after any rebase run `pnpm parallel:migrations`; local DB has 0116+0117 applied (`db:reset` if main renumbers). P3-14 must not fork P2-16's load/staging tooling (`tests/load/`, `scripts/load-*`, the staging wrapper) and waits for lane B's `playwright.config.ts`/`package.json` locks (D13). Old worktrees `../moz-cifix`, `../moz-main` (clean, removable), `../moz-gate-P2-16` (H-87).

### Lane B · Badshah
- **Last updated:** 2026-12-08 10:10 IST, Syedbadeshah76 (H-88 run 5 done; load tests now indicative, human's rule; C-209 approve INTERNAL being root-caused)
- **Now:** **P2-16 in progress.** Code on main (merge `296dd355`, no tick). **Step M run 1 (H-88, 7 Dec ~15:30 IST): exit 1** — ZAP PASS; k6 smoke FAIL (avg 20.9 s, 11.75% failed: the smoke paced 1 s per iteration so 200 VUs flooded 2 × 0.4 CPU web; `/s/<code>` 429 from one IP vs 60/min); rollback rehearsal FAIL (deploy's demo seed refused the load seed's staff without TOTP, KI-336; staging kept serving N `2d4ab43f`; second leg ssh timeout from the runner, transient); reconciliation NOT VERIFIED (System page 307: stale admin cookie). Staging reopened (`d89423e`). **Step K** on `wip/P2-16-K` `4d813476` (security design check APPROVE option b, diff review APPROVE; DECISIONS "P2-16 K"; KI-336, KI-337): load staff skipped by the C-07 seed check only on staging while the backstop timer is active; smoke paced to RATE 30 req/s (VUs, thresholds unchanged); every failed check logs status/code/redirect.
- **Next:** (1) **C-209:** root-cause the 48 × approve `INTERNAL` from run 5 (Postgres log of `moz-staging-postgres-1` 04:08–04:16 UTC via the human's ssh; web logs gone with the rollback) and fix only if it is a genuine code error (human's rule 8 Dec, CLAUDE.md §3 "Load tests are indicative"). (2) Human: delete the Cloudflare skip rule (H-83 part 3). (3) Step N **not run** (human's rule); O: rollback rehearsal done in run 5, no separate under-load run; P capacity note from run 5 (staging saturated below 30 req/s: actions p95 39 s); Q, R (H-85), S (Demo 3, H-84), H-87 (gate on the Mac), T close.
- **Human:** (H-89 + H-90 done 18:35); H-83 🟠 part 2 (Cloudflare skip rule at each load run); H-88 🟠 re-run; H-87 🟠 (gate on the Mac).
- **Half-done:** nothing uncommitted. **H-88 run 5 (8 Dec 09:38–09:56 IST, `9eec6a9f`):** ZAP PASS, reconciliation PASS, rollback rehearsal PASS (298 s / 258 s); k6 smoke missed the numbers on a saturated staging (actions p95 39 s, errors 2.56%; 48 × approve INTERNAL, 503s, k6 timeouts), report `~/moz-main-B/.artifacts/P2-16/gate-staging/`. Staging reopened (`3ff9203`). **Main-red fix landed 8 Dec** (`wip/fix-slider-lift` `b4586070`, spec-repeat 20/20 webkit 47969947521, CI 47971182127 green): the tile's 4 px hover lift, not a flake (KNOWN_ISSUES KI-11); main CI 47974264385 green, main marked green (`c99d900`). **KI-304 fix landed** (`10ee74fa`, CI 47975814152 green). `~/moz-main-B` repaired by the human 08:50 IST (clean at `c99d9009`); killed 198377 285194 and did **H-91** (host `moz-deploy` `5f1bf4bd…` = main's); `--cleanup-only` next, then run 5. P2-16 F landed (merge of `1f026e3c`, CI 47916168618 green) → **H-91** (harden.sh for `moz-deploy`) before run 5. CI fix landed (`wip/ci-pw-install` `37ca0f9d`, CI 47904528955 green): `scripts/ci/playwright-install.sh` retries `install-deps` 3×200 s with a mirror switch (KI-204); its first main CI run is the real proof. Main was marked green at 02:20 IST: the stuck re-run 47894212633 (GitHub Actions outage 01:00–02:00 IST) can't be cancelled or re-run; 2ba650ee's code = CI 47887983064-proven 17edba97 + progress. `~/moz-main-B`: stale (13 files staged; KI-304) → human repair, HUMAN_TASKS Steps "H-91". K3 + K4 landed (merge of `17edba97`, CI 47887983064 green on attempt 2: attempt 1 lost a WebKit shard to the Playwright install timeout, KNOWN_ISSUES line 333; K3's own run 47884012402 the same). K2, N, K, flakes landed. Code review of flakes/K/N/K2/K3 (7 Dec): APPROVE WITH FIXES, all MEDIUMs + LOWs 6/7/9 fixed in K4, LOW 8 + run nonce → FOLLOWUPS. Scratch: `wip/dbg-P2-16-flakes`, `wip/dbg-settings-lazy`, `wip/dbg-c114`.
- **Not yet tested:** the exemption's set path on the host (first used in the H-88 re-run; prune path proven, H-90); whether `/cdn-cgi/trace` answers on staging; the paced smoke on staging; gate:phase (H-87) NOT VERIFIED; staging steps N–S not run.
- **Watch:** `.env.local` lacks `S3_PRIVATE_BUCKET=moz-rewards-private` (KI-98): set it in the shell for int/gate. **Never symlink node_modules into a worktree** (KI-145). Lane A keeps adding migrations: rebase + `pnpm parallel:migrations` before landing. Clock: IST (+05:30), shell UTC. The VPS admin key `badeshah` is the Windows-side key, not WSL's (H-88).
- **Leftover:** old worktrees `../moz-dbg`, `../moz-dbg-G`. (`../moz-main-B` re-synced by the human 7 Dec; if the `parallel` script moves main under it again, `git reset --hard HEAD` there is the human's.)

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
| C-130 | P2-A close (CI 46258011949, scheduled 46414736770, spec-repeat 46824617872) | P2-16 (phase gate) | `[P1-15] the celebration plays under 4× CPU throttling with no long task over 65 ms @perf` quarantined on pixel7 and (main CI 46847944830) desktop1440 (T-14): LoAF on CI shows one 47–88 ms task, React's throttled Suspense reveal committing the moment, 31–62 ms forced style + layout from the Overlay's layout-effect `showModal()` on /dev/motion (KI-133). Make the mount commit ≤ 50 ms (or measure where moments play), remove the fixme | spec-repeat pixel7 + desktop1440 perf ×15 green, LoAF max ≤ 50 ms |
| C-136 | P2-09 security re-review MEDIUM (3 Dec) | P2-B close | A support re-send of the owner invite mails the shop's real plan: support can't read `plans`, so a lifetime shop's mail says "monthly" (repos/billing.ts:897, jobs/billing-mail.ts `invite.plan ?? "monthly"`). Narrow definer read of the plan type, or fail, never a default | integration: support re-sends for a lifetime shop |
| C-301 | P2-13 security review MEDIUM 1 (offers half) | P3-C close | `offers_guard` sets `ended_at := now()` on live→ended and freezes `ended_at`/`removed_at` afterwards; narrow moz_worker's UPDATE on `offers` to the columns its jobs need (a backdated `ended_at` lets the retention purge delete claims, codes and private offers early) | integration: backdated `ended_at` refused |
| C-302 | P2-C close (KI-324) | P2-16 | The limiter's 750 ms Redis deadline fails healthy requests when the event loop is stalled (fail-closed actions then refuse; quarantined "[P1-09] mute notifications…" on CI WebKit). Make the deadline tolerate a stalled loop (e.g. its own timer that lets an already-arrived reply win; 750 ms and fail-closed stay), security-reviewed; then lift the fixme in shop-page.spec. Human decision on the approach pending. | integration: a reply that arrived during a stalled loop wins; spec-repeat CI WebKit green for the lifted test |
| C-209 | P3-D close Sentry check (H-70, MOZREWARDS-G) | P2-16 | During step M's k6 smoke (~15:30 IST 7 Dec) the receipt-counter upsert (`nextReceiptNumber`, `approvals.ts`) was cancelled twice by the web's 5 s `statement_timeout`: every smoke approval hits the one scan shop's `shop_receipt_counters` row, held until each approval commits, on a starved web (KI-337). Decide in P2-16: spread load-seed approvals over shops (realistic per-shop rate) or accept with a capacity note; H-86 must not show it for the P2-16 release | staging smoke re-run: no `shop_receipt_counters` statement timeout in Sentry; a one-shop approval burst measured if kept |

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
