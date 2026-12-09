# H-87 fast path: local part of gate:phase (P2-16; P3-14 criterion 1 local part)

Commit: origin/main `2b97bcb9` (= code `f42767d1`; only progress/PARALLEL.md + SIGNALS.md after it). Mac (lane A), 8–9 Dec 2026.
Worktree `moz-h87a`; `S3_PRIVATE_BUCKET=moz-rewards-private`; `flock` present (/opt/homebrew/bin).

| Step | Verdict | Evidence |
|---|---|---|
| check (typecheck, lint, format, titles strict, unit) | PASS | unit 368 files, 4297 passed / 9 skipped; titles: every test carries an ID (`check.log`) |
| test-int | PASS | 197 files, 6017/6017, 179 s (`int.log`) |
| production build (.next-e2e) | PASS | `e2e --build-only --rebuild` ok (`build.log`) |
| check:bundle | PASS | 66 server names x 151 files, OK (`bundle.log`) |
| live providers (require all) | NOT VERIFIED | storage round-trip PASS; primary + fallback email skipped (no real keys on a laptop) |
| Lighthouse CI | FAIL then PASS after the JS trim (acbe6e88; see update below) | 3 pass (join 165.0/170, landing 161.7/162 accepted, offer-detail 203.6/204 accepted); 4 over the human-accepted JS ceiling: offers 207.3/200, wallet-50 203.4/202.5, shop-page 229.3/228.5, dashboard 202.4/202 KB gzip. LCP 1.68–2.26 s, CLS ≤ 0.002, scores 97–99 all pass (`lighthouse.log`) |
| @visual | PASS after fix | first run 4/10: the 6 portal-shell darwin baselines were stale (linux refreshed in a6841fef, darwin not). Actuals checked against the approved linux baselines (same content); Linux container 6/6 against linux baselines unchanged; refreshed darwin on `wip/H-87-fix` f3cff12c (pushed); re-run 10/10 (`visual2.log`) |
| mutation (11 rules modules changed since P1 close; the P3 six from P3-14 G, unchanged since 3a42fdba) | PASS after fix | Stryker (untracked h87 configs: integration testTimeout 60 s, dryRun 40 min) 1372 mutants, 61 min, raw 70.38%; after the static check: engine 94.21, replay 76.39, admin-team 100, billing 80.00, codes 90.63, credit-notes 91.53, customer-admin 87.59, dsar 78.13, plan-state 93.07, retention 71.43, shop-admin 100. Tests added (`wip/H-87-fix` 6760605d); the 3 re-run: replay 88.89, dsar 85.94, retention 100.00; static check exit 0 (`static-check-3.log`) |
| coverage thresholds | PASS (CI) | ci.yml 48125654322 job 'migrations, unit + integration + authz (coverage)' success |
| e2e (every spec, WebKit + iphone14 + Chromium + @perf) | see CI | ci.yml 48125654322 attempt 1: 12/13 jobs green (Chromium x2, WebKit 1,2,4,5, @perf, parity); WebKit shard 3/5 cancelled at 45 min in confirm-flakes (KI-54: tests 41.1 min, 4 iphone14 flakes). Spec-repeat x10: 48143619186 announcements, 48143627099 celebrations, 48143633619 dashboard, 48143639756 feedback-inbox; rerun --failed = attempt 2. Confirmed flake: P3-11 referrals desktop1440 (FOLLOWUPS) |
| @fps | PASS (CI) | scheduled.yml suite=perf 48125662882 success |

## State at hand-back (9 Dec ~01:40 IST)
- Spec-repeat x10 on iphone14, all green: 48143619186, 48143627099, 48143633619, 48143639756.
- ci.yml 48125654322 attempt 2 (rerun of shard 3/5): in progress, NOT VERIFIED yet.
- `wip/H-87-fix`: f3cff12c (darwin baselines; CI 48131241225 green), 6760605d (mutation tests; CI 48148344164 in progress). Pushed, not landed.
- Decision needed (human): Lighthouse initial JS over the human-accepted ceilings (see table). Claude may not raise them.
- Overall: PASS WITH NOT VERIFIED + 1 decision needed (Lighthouse). Email live checks NOT VERIFIED (no keys).

## Update 9 Dec 01:58 IST (lane A orchestrator)
- ci.yml 48125654322 attempt 2: **WebKit shard 3/5 cancelled again** at the job time limit (KI-54: confirm-flakes runs past 45 min on that shard). E2E for that shard stays NOT VERIFIED; lane A is fixing the cause next (signal to follow).
- `wip/H-87-fix` CI 48148344164: **green** on `6760605d` (attempt 1). Landing next (rebase onto main after C-209, fresh CI, then merge; signal to follow).
- axe: not a separate step of this fast path; no separate axe verdict (NOT VERIFIED as its own step).
- Lighthouse numbers for `/join` and dashboard: join 165.0 / 170 KB (pass); dashboard 202.4 / 202 KB (over, human decision). Lane A is trying to trim the four over-ceiling routes overnight (`wip/P3-14-lh`); ceilings unchanged.
- Logs named above (`check.log`, `int.log`, …) stay in `../moz-h87a/.artifacts/H-87/` on lane A's Mac (not committed).

## Update 9 Dec 03:41 IST
- Lighthouse: **PASS** after the P3-14 JS trim (merge `acbe6e88`, KI-231), every ceiling unchanged: offers 199.4/200, wallet-50 201.1/202.5, shop-page 226.9/228.5, dashboard 201.2/202, landing 160.3/162, offer-detail 202.5/204, join 165.0/170 KB (Mac, mobile throttled).
- `wip/H-87-fix` landed in `acbe6e88` (CI 48168621527 green).
- WebKit shard 3 (every-spec run): still NOT VERIFIED; cause = a push to main cancels the manual run (concurrency) + shard 3 is the heaviest; fix on `wip/ci-webkit-shard`.

## Update 9 Dec 05:35 IST — E2E PASS
- Every-spec manual run on main `a14a2cfa`: **ci.yml 48188243421 success** (every spec, WebKit + iphone14 in 8 shards, Chromium projects, @perf, parity). H-87's E2E line is now **PASS**.
- One confirmed flake in that run (passed 5/5 alone): `[PD-08] the wipe in and back under 4× CPU throttling` @perf (FOLLOWUPS; KI-230 follow-up).
- Overall H-87: **PASS**, except live email providers NOT VERIFIED (no real keys on a laptop).
