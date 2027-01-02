# Testing and self-verification — Moz Rewards

Goal: nothing is called done, and nothing reaches production, without proof — and no heavy suite runs twice for the same code. Claude verifies its own work continuously: tests first for logic, the task's own E2E against a **production build**, screenshots it actually inspects, and CI on every push. Heavy suites run once per level (§4). "It compiles" or "the tests I just wrote pass" is never enough on its own.

Sections: [1 Layers and tools](#1-layers-and-tools) · [2 Coverage and test strength](#2-coverage-and-test-strength) · [3 Critical journeys](#3-critical-e2e-journeys) · [4 Gates](#4-gates) · [5 Load](#5-load-tests) · [6 Test data and isolation](#6-test-data-and-isolation) · [7 Rules](#7-rules) · [8 Self-verification loop](#8-self-verification-loop) · [9 External services in tests](#9-external-services-in-tests) · [10 Production verification](#10-production-verification)

---

## 1. Layers and tools

| Layer | Tool | What |
|---|---|---|
| Unit | Vitest | Pure services: points calculation, multipliers, streaks, milestones, ingot overflow, tiers, expiry, plan state machine, Daily Drop limits, caps, fraud rules, code generators, time logic, open status, output filters |
| Integration | Vitest + real Postgres/PostGIS + Redis (Docker) | Actions and jobs end to end with the DB: constraints, transactions, locking, idempotency, concurrency, scoping, outbox delivery |
| Authorisation | Vitest (`tests/authz/`) | Matrix: every action and route × every role → allow/deny. Coverage script (in `pnpm lint`) fails on any action, route handler or `"use server"` export missing from the matrix. **Library-mounted routes count too:** a route-allowlist test fails when Better Auth (or any library) serves an unreviewed route. An RLS test proves cross-shop reads fail even with the app filter bypassed. |
| Security conformance | Vitest + Playwright against the production build | Every value SECURITY.md specifies, checked at runtime: cookie names/flags/Max-Age per role, session limits per role, client IP under spoofed headers, security headers, rate limits. Catches library defaults (ENGINEERING §14). |
| Component | Testing Library | Forms, overlays, critical UI states, accessibility wiring |
| End-to-end | Playwright, **against a production build** (`next build` + `next start`, NODE_ENV=production, APP_ENV=test) | Projects: `chromium`, `webkit` (iOS Safari proxy), `pixel7`, `iphone14`, `desktop1440`; happy and unhappy paths. `pnpm e2e:dev` (on `next dev`) is the fast inner loop only and never counts as evidence. |
| Accessibility | axe-core inside the shared E2E guard | Every page any E2E visits; zero serious/critical violations (WCAG 2.2 AA) |
| Visual | Playwright screenshots | 20 key screens × mobile WebKit, mobile Chromium, desktop; threshold 0.2%; deterministic data, animations disabled (phase gate) |
| Design parity (PD-01) | Playwright projects `parity-chromium` / `parity-webkit` (`pnpm test:parity`, DSF 2) + Vitest `molten-spec.test.ts` | `/dev/molten` against the frozen Molten reference, page to page in the same browser and OS: static parts ≤ 1% pixels (`tests/parity/static.spec.ts`), frames at 0/25/50/75/100% ≤ 2% (`frames.spec.ts`), transform/opacity curves every 50 ms of animation time ≤ 2 px / 0.03 (`curves.spec.ts`); DESIGN §7.4 values equal the reference and, for `required` rows, production. Animations are paused and seeked, the page clock is installed and `Math.random` is seeded, so results never depend on machine speed. `gate:task` runs a PD task's `[PD-nn]` specs; CI runs Chromium on every push and both browsers twice weekly. |
| Performance | Lighthouse CI + bundle size check | Customer routes vs DESIGN §12; bundle check fails at > 15% over budget (CLAUDE.md §3); Lighthouse at phase gate |
| Test strength | Stryker (mutation testing) | Money/rules modules (see §2) |
| Load | k6 | Smoke against staging at every phase end and twice weekly (scheduled CI); launch-tier load at P2-16 and P5-11 (§5) |
| Security scanning | Semgrep (SAST), OSV, gitleaks (CI); CodeQL only if available for the repo (private repos need GitHub Code Security — not assumed); OWASP ZAP baseline (weekly scheduled run against staging, and at every phase gate); authenticated ZAP once (P5-07) | No manual ZAP runs per phase |
| Data integrity | Reconciliation job + test | Ledger sums vs cached balances, receipt numbering, reward states, outbox rows older than 2 min |

## 2. Coverage and test strength

- `server/services/**`: ≥ 90% lines and branches; loyalty engine ≥ 95%. Overall ≥ 70%. Enforced by CI.
- **Mutation testing** (Stryker) on: loyalty engine, plan state machine, offers/Daily Drop limits, announcement caps, referral rules, fraud rules, game score validation. Target ≥ 80%. Runs at the phase gate **only for rules modules changed since the last passed phase gate** (the module or its unit test, or a module that joined the list since; found with git, the skipped ones are printed: `LAST_PHASE_GATE` in `scripts/lib/mutation-scope.ts`, set to the new merge at every phase close) and **with the unit tests only** (`pnpm test:mutation`; `--all` for the whole list); surviving mutants get a test or a written reason.
- Coverage and mutation scores are signals; a test that cannot fail is worse than no test.

## 3. Critical E2E journeys

Must always pass. Unhappy paths in brackets are part of the journey.

1. Scan landing (`src=qr`) → Gilded Gate → Collect points → magic-link sign-in (Mailpit; confirm page, token consumed on POST) → profile → joined. [Expired link; invalid shop code; suspended shop.]
2. Request points → staff approves in a second browser context → customer sees points credited live → ledger + receipt correct. [Double tap; approval while customer offline → celebration on next open; server error on approve shows retry and no double award; self-award refused.]
3. Ingot fills → reward unlocked → redeem code → staff confirms. [Expired code; code from another shop; second code voids the first.]
4. Member QR scan award at the counter (mocked camera stream). [Forged token; expired token; camera denied → manual entry.]
5. Rate visit with 1 star and 5 stars → identical actions → private feedback reaches shop. [Clipboard denied; review help unavailable.]
6. Create Daily Drop → second the same UK day blocked → appears in Offers near me → claim → staff confirms. [Expired offer hidden; second claim by the same customer refused.]
7. Happy hour active → award uses multiplier by server `requested_at` (request before end, approve after).
8. Birthday and win-back suggestions → owner sends one, skips one → only the sent one reaches the customer. [Muted shop or no marketing opt-in receives nothing.]
9. Marketplace: create listing (pre-moderation) → moderator approves → buyer (18+) reveals number → report → moderator removes → seller sees appeal. [21st reveal blocked; prohibited keyword held; under-18 cannot reveal.]
10. Shop registration → admin records payment → activate → owner invite → owner signs in with TOTP. [Duplicate application; activation failure leaves nothing partial.]
11. Plan expiry → grace → restricted: matches the PRODUCT §15 state matrix.
12. Customer data export and account deletion (DSAR scope; ledger kept pseudonymous).
13. PWA install (Chromium prompt), iOS guide sheet (WebKit), standalone hides install chip.
14. Reduced motion: every signature moment renders its end state.
15. Session expiry mid-action → friendly re-auth → action completes once.
16. Offline at the counter: member card renders offline; queued request sends once when back online.

E2E test titles start with the journey number and task IDs: `[J2][P1-12] approves request and credits gold once`.

## 4. Gates

This section is the **single source** for gates. CLAUDE.md, commands and agents link here and never restate the list. Heavy suites run **once per level**; nothing is re-run "to be sure".

**Which checks a change gets (human, 27 Dec 2026).** The size of the change decides, in doubt the higher row. Every row still needs a green CI run on its branch, which runs the full set below.

| Change | On the laptop | Review |
|---|---|---|
| **Small:** text, layout, one screen's behaviour, a test, a helper script | `pnpm check`, the tests of what changed, a look at the screenshot | none now; `/subphase-complete` step 3 reads it with the other unreviewed commits |
| **Normal:** new behaviour in one area | the same, plus its E2E spec | one `code-reviewer` run over the release's diff |
| **Sensitive:** sign-in, sessions, permissions and RLS, money and gold, personal data, uploads, crypto, migrations, deploy, host and CI rules, and CLAUDE.md §4's security list | `pnpm gate:task` | `security-reviewer` on the plan and on the diff; again only for the fix of a BLOCK/HIGH |

Small changes travel together, about ten to a release. **Main doesn't repeat a green run:** when main's code is what the branch run tested (docs/progress files aside), CI on main runs only the secrets scan and the production image with Trivy, then staging deploys (`scripts/ci-reuse.ts`; 49 of 49 main runs from 21 to 25 Dec were such repeats).

**While working (inner loop):** typecheck, lint, the unit/integration tests for the area, `pnpm e2e:dev` for the spec you are editing.

**Sensitive task done — `pnpm gate:task`** (small and normal changes: the table above)**:**
1. `pnpm check` (typecheck + lint incl. coverage/migration/css checks + `format:check` + unit).
2. `pnpm test:int`, then `pnpm db:release-check` (a release's database steps on a throwaway Postgres: bootstrap, every migration as the non-superuser `moz_owner`, the seed as `moz_worker`; KI-120, 2 Dec).
3. `pnpm build` (+ `check:bundle`) and `pnpm sast` (Semgrep, the same command CI runs; Docker).
4. E2E for specs tagged with the task ID, against the production build, on the three Chromium projects (chromium, pixel7, desktop1440) **with the browsers in the Linux Playwright container** (`startLinuxBrowsers`, the same as `pnpm e2e:linux`), so a local pass means what CI's pass means (process audit 21 Nov: 11 of 18 red CI runs in a week were Linux-only E2E failures a host-OS gate couldn't see). The WebKit projects (webkit, iphone14) run on **CI for every push** (`pnpm e2e:ci-webkit`: the pushed commits' task specs + the changed specs; every spec when the push touches an every-page file, `EVERY_PAGE_GLOBS`), never on a laptop: no laptop WebKit is evidence (Windows: DECISIONS 12 Nov; Linux WebKit in a laptop's Docker VM renders ~1 frame/s after a load: 21 Nov) (DECISIONS 22 Nov). The specs whose own files changed since main run on CI only (every spec on Chromium there; 23 Nov, human: no second local run). Then the task's `@perf` specs alone, one worker (PERF=1), in the Linux container, so parallel load never decides a budget. **`@perf` vs `@fps` (DECISIONS 22 Nov):** `@perf` asserts what the code does under the calibrated 4× CPU throttle (particle caps, frame counts, no long task > 50 ms); `@fps` asserts the frame rate itself (fps, p95 frame time) and needs `FPS=1`: it runs on CI's runners **nightly** and in `gate:phase`, never in a push or task gate, because it measures the machine as much as the code. A host slower than the reference device even unthrottled (`canEmulate` in `tests/e2e/support/cpu-throttle.ts`) skips throttled specs with its score as the reason; on CI it fails instead, so CI's verdict can never be skipped. `gate:phase` fails on such a skip, so the phase gate always carries a frame-rate verdict (run it on a host that can emulate the reference, e.g. the Mac). The budgets themselves (DESIGN §12: 60 fps, no long task > 50 ms) never move.
5. Every acceptance criterion has evidence; tests named with the task ID exist and pass; new/changed UI screenshotted **and inspected** (§8).
6. `security-reviewer` on the task diff when the task is on the security-relevant list in CLAUDE.md §4 (background; no BLOCK/HIGH open). Other tasks are reviewed at the sub-phase close.
No full regression, no exploratory QA agent at task level (the task's own specs run on all five projects: Chromium in the gate, WebKit on CI; the full 5-project run stays for every-page changes).

**Step time limits (both gates, 21 Nov 2026):** every step runs under a watchdog with a limit of about 3× a normal run (`STEP_LIMITS` in `scripts/lib/gate.ts`: default 20 min, integration 25, build 25, task E2E 45, coverage 30, mutation 90, 5-project E2E 240, Lighthouse 120). Past it the whole process tree is killed and the step fails as **TIMED OUT** (a hung process: fix the cause, never just raise the limit; Vitest steps add the hanging-process report to the step log). `GATE_TIMEOUT_SCALE` scales every limit for one run. CI jobs keep their own `timeout-minutes`.

**Every push (CI, from P0-14):** frozen install, `pnpm check`, integration + authz matrix, migration test + migration linter (§6) + `db:release-check`, build, `check:bundle`, coverage thresholds, `test:titles --strict`, full E2E on the production build on **Chromium mobile (pixel7) and Chromium desktop (desktop1440)** in 4 shards, the task's and the changed specs on **WebKit (webkit + iphone14)** in 10 shards (a manual `workflow_dispatch` run: every spec, never cancelled by a push; DECISIONS 9 Dec and 23 Dec), the `@perf` specs alone, the `@visual` specs (20 key screens × iphone14, pixel7, desktop1440 + the Chromium-only shells, token page and ingot) against the committed `-linux` baselines on their own runner (`--update-snapshots none`: CI compares, never writes a baseline; P5-10, 21 Dec), gitleaks, OSV, Semgrep (CodeQL only where available); since 23 Nov as parallel jobs in one workflow (checks; tests; Chromium E2E in 4 shards since 1 Jan (3 before); WebKit in 10 shards since 31 Dec (8 since 23 Dec, 6 since 15 Dec, 5 since 7 Dec, 4 since 25 Nov); `@perf` alone on its own runner; parity), so the verdict comes in ~15–20 min and stays one conclusion; a test that passes only on retry is re-run alone 5× (`pnpm e2e:confirm-flakes`): red if it fails again, else a "Confirmed flake" warning logged in FOLLOWUPS and fixed or quarantined before the sub-phase close (process fixes 1–2, human 23 Nov) → deploy staging → staging smoke (journeys 1, 2, 5 + the area changed). Budget (GitHub Free Actions credit, ARCHITECTURE §10): `concurrency` with cancel-in-progress; path filters (docs/progress-only changes skip build and E2E); pnpm and Playwright browser caches; 1-core runners for light jobs; sharding only if it saves wall time; target ≤ 75% of the monthly credit (the repo is public until launch, so minutes are free; revisit the parallel jobs before it goes private, C-43). In `pro` mode `main` merges only on green; in `free` mode the pre-push hook runs `gate:task` **and lets main take only a commit CI has already passed** (push it to its `wip/` branch first; a commit that differs from a green one only in docs/progress files rides on it; `ciVerdict` in `scripts/pre-push.ts`, DECISIONS 22 Nov), and production deploys refuse a commit without a green run. The developer does not wait: they start the next task and check the result before their next push; a red CI is fixed before anything else.

**Nightly (scheduled CI):** `@perf` + `@fps` alone on one worker (pixel7 + desktop1440): the frame-rate verdict (each `@fps` test measures 3 times and the median decides, bounds unchanged; `medianFrameRate`, process fix 3, 23 Nov). A red nightly is fixed first, like red CI; a failure seen once re-runs once (`gh workflow run scheduled.yml -f suite=perf`) before it drives any change. **Twice weekly (scheduled CI):** E2E on all 5 projects (every spec on WebKit/iPhone, not only the pushed tasks'; 5 Chromium and 7 WebKit shards, KI-342) + `@perf`/`@fps` + parity in a job beside them + k6 smoke against staging. **Weekly:** ZAP baseline against staging. The staging reconciliation job runs on the VPS (no Actions minutes). Failures open an issue and are fixed the next working session.

**Sub-phase done (`/subphase-complete`) — light:**
1. CI green on the last commit (CI already ran the full suite — do **not** re-run it locally). Print the Actions credit used this month (`gh api` billing usage, or the repository's Actions usage page); at ≥ 80% stop scheduled runs and tell the human.
2. Staging deploy succeeded, staging smoke passed, no new Sentry errors in the release.
3. `code-reviewer` (+ `security-reviewer` if server code) on commits not already reviewed at task level; no BLOCK/HIGH open.
4. Exploratory QA **only if the sub-phase added or changed screens**, scoped to those screens (320/390/1440, Chromium + WebKit).
5. Progress files updated in the same commit.
No gate may be "pending": if CI or staging does not exist yet, the infrastructure task moves earlier (P0 order A → B → E → C → D).

**Phase done (`/phase-complete`) — the one heavy gate; the phase's hardening task is this run:** `pnpm gate:phase` (runs **locally**, so it costs no Actions minutes) = sub-phase checks + E2E on all 5 projects + ZAP baseline + axe on all routes + visual snapshots + Lighthouse CI + mutation (changed rules modules) + k6 smoke on staging + `test:live --require-all` + reconciliation clean + rollback rehearsal (deploy N, roll back to N-1, smoke passes) + **demo** (§8.7). It runs in two parts (P2-16): `pnpm gate:phase --part local` (every step on this machine) and `pnpm gate:phase --part staging` (k6 smoke 200 VUs × 5 min with queue lag sampled over SSH, < 60 s; ZAP baseline; reconciliation via `integrity-check` in the staging worker + the System page; rollback rehearsal through `deploy.yml`), the staging part only inside the lane's `pnpm parallel staging freeze` in parallel mode, with `VPS_SSH_USER` set to your own VPS admin user (never guessed, KI-132); reports in `--out .artifacts/<dir>` (default `.artifacts/<task>/gate-phase`). Both parts green = the gate. Failures are fixed, or explicitly deferred with a DECISIONS entry, a CARRIED row and a HUMAN_TASKS item if the client must know — never silently skipped.

**Pre-production release (P5):** phase gate + launch-tier load test (§5) against production behind the maintenance page + authenticated ZAP + the SECURITY checklist and reviewers (an independent penetration test only if the client funds one — never promised) + the full rebuild-and-restore rehearsal meeting RPO ≤ 5 min / RTO ≤ 2 h (ARCHITECTURE §9) + human real-device run-through (Android, iPhone Safari, iPhone installed PWA, desktop browsers, VoiceOver and TalkBack passes).

Repeated runs (`--repeat-each`, ×3) are a **diagnostic for a suspected flake**, never a routine gate.

## 5. Load tests

**Human's rule (8 Dec 2026, CLAUDE.md §3 "Load tests are indicative"):** every target below is a guide, not a gate: medium load handled is enough, a high-load miss is a capacity note, only genuine code errors found under load are fixed, and a load run is not repeated just to meet a number.

Targets come from the **launch tier** in ARCHITECTURE §12.1 (200 shops, 50,000 members, 30 req/s peak, 1,000 concurrent SSE, a 10,000-member announcement fan-out in < 10 min, 10 scans/s on one shop). The scale tier (2,000 shops / 500,000 members) is documented with its upgrade path but **not tested before launch**.

- **Smoke (every phase end + twice weekly):** 200 virtual users for 5 minutes against staging on the busiest endpoints built so far. Pass: actions p95 < 300 ms, p99 < 800 ms, errors < 0.5%, queue lag < 60 s. Staging has CPU/memory limits; the smoke never runs while production serves real users.
- **First launch-tier load (P2-16):** the P5 scenario at launch-tier numbers against staging, to find limits while there is time to fix them.
- **Release load (P5-11):** from a developer machine or a GitHub runner against production behind the maintenance page, before go-live. Mix 70% browse (landing, offers feed, wallet), 20% customer actions (request, claim, rate), 10% staff actions (approve, requests list with SSE open). Runs: 2× launch peak for 30 min; 1 h soak; a short 5× spike; 1,000 concurrent SSE; the 10,000-member fan-out; a **restart test** — restart one web replica, the worker, redis-queue and Postgres in turn during load. Dataset at launch-tier volume. Pass: actions p95 < 300 ms, p99 < 800 ms; page server time p95 < 800 ms; errors < 0.5% outside restarts; no lost jobs or outbox rows; recovery within target after each restart; SSE clients reconnect; queue lag < 60 s; no DB connection exhaustion.

## 6. Test data and isolation

- **Factories** in `tests/fixtures/` (owned by P0-17) for every entity; tests build exactly the data they need.
- **Integration isolation:** each Vitest worker gets its own database (template DB cloned per worker) and is truncated between test files; Redis keys prefixed per worker, object storage buckets per worker (KI-359). A test that changes a shared service instance-wide (Redis `CONFIG SET`, a fill to `maxmemory`, a flush) goes in a `*.exclusive.test.ts` file: the `integration-exclusive` Vitest project runs those alone, after `integration` (KI-360). One integration run at a time per machine: a run holds a lock on its databases and a second one stops at once, naming the first (KI-275). Tests never depend on order.
- **E2E isolation:** each spec creates its own shop/users via a test-only seeding API (enabled only when `APP_ENV=test`, 404 for every method otherwise, verified by a test) — never relies on demo seed data. Rate limiters stay **on** in E2E; the seeding API partitions or resets limiter keys per spec.
- **Determinism:** injectable clock everywhere; fixed random seeds; Playwright `clock` API for time-dependent UI; no `sleep`.
- **Demo seed** (staging): 3 shops (Brew & Bloom Café — Camden, Patel's Corner Store — Leicester, Glow Studio — Manchester), 40 customers, 90 days of history, offers, listings, feedback, one pending application, fraud examples; idempotent; reset weekly and before each demo.
- **Migration test (CI):** apply all migrations to an empty DB and to a DB restored from the previous release's schema with seed data; app boots and smoke tests pass. A **migration linter** fails on locking operations without `lock_timeout`, non-concurrent indexes on existing tables, and destructive steps without a `-- contract:` line.
- Never use real personal data.

## 7. Rules

- **Test first for logic.** For services, rules and bug fixes: write the failing test(s) from the acceptance criteria, run them and see them fail, then implement until they pass without editing the tests' intent.
- A bug fix always starts with a failing regression test.
- **Gates we build** (coverage scripts, guards, linters, conformance tests) ship negative fixtures — one per form they must catch — and are shown failing once.
- Test titles include task IDs (`[P1-11]`) or journey IDs (`[J2]`) for traceability.
- Flaky tests are root-caused or quarantined the same day with a PROGRESS note; a quarantined test blocks the phase gate until fixed. Long flows are split rather than given longer timeouts unless they cannot be split (then the reason is written beside the timeout).
- Time logic tests include Europe/London DST transitions (last Sunday of March and October) and month/year boundaries.
- Never weaken an assertion, skip a test, or widen a timeout to get green without the root cause (CLAUDE.md debugging rule).
- A provider skipped for missing keys is reported as **NOT VERIFIED**, never as a pass.
- **Motion specs assert the animation, not drawn frames (human, 25 Nov 2026; KI-59, KI-10).** On every push, a motion spec proves what the code *started* and where it *ended*: the keyframes, duration, delay, easing and fill from the `animate()` call or `getAnimations()`, the element's end state, and reduced motion. Checks that need a frame to be **drawn** ("at least one frame showed X", a mid-animation pixel or position sample) and wall-clock timing are allowed only in Chromium-only assertions or in `@perf` / `@fps` / parity specs: a busy Linux WebKit runner may draw no frame for a second, so such a check there fails at random. Upper bounds stay everywhere ("it stops within N frames", §10 timing specs: a stuck loop must still fail by frame count), since fewer frames never break them. A motion spec that fails on CI is converted to this form, not patched with a longer wait, within the flake limit (CLAUDE.md §4: 20 min); if it doesn't fit, it is quarantined with a CARRIED row to P1-19 (or, after P1-19, the task that owns the spec). Never weaker: a mutation that removes the animation must still fail the spec.

## 8. Self-verification loop

For every UI or flow task (scaled to the task — no exploratory agent at task level):

1. **Run it** against the production build through Playwright, not just unit tests.
2. **Console, network and accessibility guard.** A shared Playwright fixture fails any test on: uncaught exceptions, `console.error`, unhandled rejections, failed requests (≥ 500 or network errors) unless expected, hydration warnings, and axe serious/critical violations.
3. **Look at it.** For new or changed screens: screenshots at 320, 390 (Chromium + WebKit) and 1440; **open and inspect them** (alignment, truncation, fixed bars and safe areas, contrast, empty/loading/error states, DESIGN.md match). Fix and re-capture until right.
4. **Unhappy-path kit.** Every form or flow spec calls the shared kit: offline submit, double submit, 320 px, reduced motion, keyboard-only. (Slow 3G, back/refresh mid-flow and two tabs belong to the sub-phase exploratory pass.)
5. **Check side effects.** DB rows (ledger, audit log, outbox), queued jobs, emails in Mailpit, push payloads in the fake sink.
6. **After push:** CI runs everything else. Check its result before the next push; fix red first.
7. **Demo (phase end):** record the existing journey specs for the phase's demo on staging with video (mobile and desktop) into `.artifacts/demo/`, review key frames, then write DEMO_NOTES.md. A full scripted rehearsal only for P2, P3 and P5.

## 9. External services in tests

Every integration sits behind an interface with a fake used in local and test environments:

| Service | Local / test |
|---|---|
| Email | Mailpit (assert via its API); secondary provider exercised through the same interface |
| Object storage | MinIO (S3-compatible) in Docker |
| Web Push | Fake push sink recording payloads |
| Review help | The real built-in writer (deterministic, no network); failures simulated by spying on it or by `page.route` in E2E |
| Postcodes | Fixture-backed fake |
| Google OAuth | Stubbed token and JWKS endpoints so the full callback runs in CI (incl. an unverified-email case); ID-token sign-in stays disabled and is asserted refused |
| Turnstile | Official test keys locally/test only; staging and production fail closed without a real secret |
| Google Places (optional) | Fixture fake |

A small **live smoke suite** (`pnpm test:live --require-all` at the phase gate, on staging) calls the real providers in scope once each with test data. A provider without keys fails the gate as NOT VERIFIED.

## 10. Production verification

- Post-release smoke on production (read-only checks + a dedicated test shop) after every deploy; automatic rollback trigger on failure (S-03 thresholds).
- **Uptime and synthetic checks (free tiers):** UptimeRobot monitors every 5 minutes (the landing page, `/api/health/live`, the worker heartbeat, staging), alerting both developers (email + mobile app); synthetic checks every 10 minutes on the VPS (`moz-synthetic@<env>.timer`, no Actions minutes) through the public URL: landing, sign-in and dashboard login anonymously, Wallet and Offers with a sealed test account's 15-minute session; a failure, or no pass for 30 minutes, mails both developers (health.synthetic). The production deploy runs them once as its smoke (P5-12 step D, DECISIONS "P5-12 step D", RUNBOOK §52).
- Nightly **data-integrity reconciliation** job on the VPS (ledger sums = cached balances; receipt numbers gapless per shop; no reward redeemed twice; no outbox row older than 2 min); any mismatch emails both developers and shows on the admin System page.
- **Monthly restore drill** (automated): latest dump restored into a scratch database, integrity + reconciliation checks run, result on the admin System page and in SESSION_LOG (ARCHITECTURE §9).
- SLOs are internal targets measured from logs and synthetic checks (ARCHITECTURE §11).

## 10. Gate, CI and machine rules (moved word for word from CLAUDE.md §4, 23 Nov 2026)

Standing rules from the human; CLAUDE.md §4 points here. Read before any gate, CI, hook, Docker or tooling work.

- **No duplicate gate:** `gate:task` stamps the exact tree it passed (`scripts/lib/gate-stamp.ts`); the pre-push hook skips re-running it only for byte-identical code with the same task IDs (≤ 12 h old). Any change re-runs it; CI runs on every push.
- **Quiet hooks:** lefthook prints failures only.
- **Every gate step has a time limit** (`STEP_LIMITS` in `scripts/lib/gate.ts`, about 3× a normal run; `watchdog.mjs` kills the whole process tree). A step that hits it fails as **TIMED OUT**, which means a hung process, not a slow machine: read the step log (Vitest steps carry the hanging-process report), fix the cause at the root, then re-run. Never raise a limit just to get past a hang; a limit grows only when a suite really grew, with a DECISIONS line. `GATE_TIMEOUT_SCALE=2` is for a one-off run on a loaded machine, never a default.
- **Don't wait blind on a background gate:** while it runs, glance at `.artifacts/gate/` step timestamps when you check in; a step whose log hasn't moved for longer than its limit means something is wrong, so look then, not an hour later.
- **Docker stays tidy (human, 21 Nov 2026):** `pnpm docker:tidy --apply` at every `/subphase-complete` (step 7), never while a gate, E2E run or test container is running. It only removes what nothing uses (anonymous volumes, dangling images, unreferenced `moz-*` images, build cache older than 7 days and then down to 5 GB, least recently used first), so no build or test gets slower. Leave `.artifacts/screens/` alone (human: not worth it).
- **Semgrep runs over a tar stream, not a bind mount (21 Nov 2026):** the same files CI scans; it was 20+ min on Windows through the mount, ~1.5 min now. Don't switch `pnpm sast` back to `-v`.
- **Process audit rules (human, 21 Nov 2026; no check removed).** The week's logs showed main red on 5 of 7 days, almost all from local evidence that CI judges differently. So: (1) `gate:task` runs the task's E2E on the three Chromium projects in the Linux container (the changed specs run on CI only since 23 Nov: CI runs every spec on Chromium and main only takes a commit CI passed; human, process speed), and CI runs the task's and the changed specs on WebKit for every push (TESTING §4; no laptop WebKit is evidence: Linux WebKit in a laptop's Docker VM stalls at ~1 fps, 21 Nov; Windows WebKit, 12 Nov; DECISIONS 22 Nov); (2) `wip/*` pushes run `pnpm check` **and** `pnpm sast`; (3) **perf-budget specs** carry `@perf` and run only alone on one worker (`PERF=1 … --grep @perf --workers 1`; gate:task, gate:phase, CI, nightly); **frame-rate assertions** (fps, p95) carry `@fps` and run only on CI's runners nightly and in gate:phase (`FPS=1`; human, 22 Nov), since they measure the machine as much as the code, and the median of 3 runs decides, with the bounds unchanged (process fix 3, human 23 Nov 2026); a host too slow to emulate the reference device gives no verdict (skips locally, fails on CI); **timing specs** bound frames or animation time, never wall-clock time alone (a slow runner may be slow; a stuck loop must fail by frame count), and a perf-budget failure seen only on the Windows laptop or under a parallel local run is confirmed with `pnpm e2e:linux <spec> --project chromium` before it is treated as real or drives a redesign; (4) **hand over only at a clean boundary:** CI green on the last code push, or the handoff names the one failing item with its cause; never hand over a fix nobody has verified.
- **Linux check for motion and visual specs (14 Nov; changed 23 Nov, human):** the gate's E2E already runs the task's specs in the Linux container, and CI gives the Linux and WebKit verdict on motion, overlay and `@visual` specs on the early checkpoint push (process fix 5) and on every push. A separate `pnpm e2e:linux <specs> --project chromium` run before pushing is for debugging a Linux-only difference, not routine (the Mac's host WebKit while iterating is never evidence).
- **Debug CI-only failures on CI's machines, one spec at a time (human, 25 Nov 2026).** A failure seen only on CI (Linux WebKit above all; a laptop's WebKit is no evidence) is never debugged by guess-and-push: each guess cost a full CI round (up to ~30 min; 96 runs in 5 days, 35% green). Run the one spec with `gh workflow run spec-repeat.yml --ref <branch> -f spec=<file> -f project=webkit -f repeat=10` (~5–8 min, no retries). To try a fix, push it to a scratch branch `wip/dbg-<task>-<n>` (CI ignores `wip/dbg-*`, the hook runs only the fast checks there) and run spec-repeat on that ref, so the task branch's own CI run is not cancelled (KI-14); once confirmed, put the fix on the task branch, push once, and delete the scratch branch. It is evidence for a hypothesis, never a substitute for the task's green CI run.
- **Windows laptop works inside WSL2 (human, 22 Nov 2026).** Native Windows caused a class of failures the Mac and CI never see (Docker bind mounts, cmd.exe/`pnpm.cmd` spawns, process trees that can't be killed, Git Bash path rewriting, suites skipped there, Windows WebKit not being evidence, a slower CPU deciding perf verdicts). On the Windows laptop the repo lives on WSL2's Linux filesystem (`~/…`, never `/mnt/c`), and node, pnpm, Docker (Desktop's WSL integration), git, gh, ssh and Claude Code all run inside WSL2 (VS Code "WSL" window). Same gates, same checks, same evidence as the Mac. `gate:task` warns on native Windows; setup: HUMAN_TASKS H-51. No new Windows-only workaround code: a Windows-only failure is fixed by moving that work into WSL2.
