# P2 close (`/phase-complete`)

Written 9 Dec 2026 (lane B, Badshah) on `wip/P2-close` from main `0a1edd5`. P2-16 was the phase's heavy-gate run (`docs/phases/P2.md`: "this task IS the phase-close run; `/phase-complete` adds only DoD and demo"), so nothing heavy is re-run here: the close reads P2-16's evidence (`docs/evidence/H-87-verdict.md`, `docs/evidence/P2-16-Q.md`, `docs/evidence/P2-16-T.md`) and adds the steps it didn't cover. Phase sign-off is Claude's (DECISIONS 9 Dec "Phase sign-off for P2 and P3 delegated to Claude"), with every NOT VERIFIED item named.

## 1. Completeness

| Check | Result |
|---|---|
| Every P2 task ticked | met: P2-01 … P2-16 all `[x]` in `docs/PHASES.md` (P2-16 ticked 9 Dec, main `ceb4f2a2`) |
| Last sub-phase closed | met: P2-C closed with `/subphase-complete` 6 Dec (lane B); P2-A 2 Dec, P2-B 3 Dec |
| No CARRIED row targets P2 | met after this close: C-136 (target "P2-B close") was still in PROGRESS although fixed on main (`61ed3eed`, migration 0057 `owner_invite_plan`, int tests `[P2-09] support's re-send mails the shop's real plan (C-136)` and `[P2-09] the plan definer answers only an admin re-sender … (C-136)` in `tests/integration/billing-jobs.test.ts`): row removed in the close commit. Every P2-16 row closed or moved by the human (C-304 → P5-11, C-305 → P5-12, C-100/C-127 → P4-10, C-114 → P5-14) |
| Next phase's rows into PROGRESS | nothing to move: no `progress/CARRIED_LATER.md` row targets P3 |
| FOLLOWUPS `[P2 close]` | 8 lines closed (fixed, proven by scheduled run 48256400722 with `--fail-on-flaky-tests`, 0 flaky); 5 LOW lines and the db-session watch line re-tagged `[P3 close]` (lane B; LOWs aren't fixed by policy); the C-124 Sentry glance moved to H-96 |
| TEMPORARY | no open line targets P2 (T-9, T-12, T-14, T-7, T-30 resolved in P2-16; T-13 → P5-14) |

## 2. Heavy gate (from P2-16, not re-run)

| Part | Result | Evidence |
|---|---|---|
| E2E all 5 projects (production build) | PASS | every-spec manual run ci.yml 48188243421 on main `a14a2cfa` (WebKit + iphone14 8 shards, Chromium, @perf, parity); scheduled 5-project run 48256400722 on `158a4b94` (= main + P2-16 T): 8 shards + extras green, 2,322 passed, 0 flaky, incl. the `chromium` Desktop project |
| axe all routes | PASS | in the same runs (Q rows 6, 15) |
| @visual | PASS | lane A's `acbe6e88` (H-87 fix): 10/10 |
| Lighthouse CI | PASS | every route under the human-accepted ceilings, none raised (`acbe6e88`, KI-231) |
| Mutation (rules modules changed in P2) | PASS | all 11 ≥ 80% (dsar 85.94, replay 88.89, retention 100) |
| Molten parity | PASS | Chromium CI 48125654322; WebKit in 48256400722 (214 passed) with the human's H-94 (a) allowances |
| k6 smoke on staging | PASS (indicative) | H-88 run 5 (8 Dec); DECISIONS 8 Dec "Load tests are indicative" |
| Rollback rehearsal | PASS | H-88 run 5: N → N-1 → N, 298 s / 258 s |
| Reconciliation clean | PASS | H-88 run 5 |
| `test:live --require-all` | **NOT VERIFIED (email)** | storage round-trip PASS; primary + fallback email keys aren't on laptops by the secrets rule; staging's real sign-in mail stands in (DECISIONS "H-87 minimal scope"; demo sign-in check OK on `85d3559a`, step S) |
| Scheduled results since the P1 close | reviewed | 48256400722 green; earlier failures root-caused (KI-342 sharding, KI-79 budget job, parity WebKit H-94). **The first cron run on main** with all fixes is Fri 11 Dec 03:17 UTC: issue #3 closes then |
| Weekly ZAP | reviewed | runs inside each phase gate's staging part instead (T-20, KI-227): H-88 run 5 ZAP PASS |

## 3. Whole-phase review (only commits not reviewed before)

| Pass | Scope | Verdict |
|---|---|---|
| code, security, design | P2 tasks at task level and at the P2-A, P2-B, P2-C closes; P2-16 steps A–T | recorded in `docs/evidence/P2-16-T.md` "Reviews" |
| code | `82c170ff`, `158a4b94` (P2-16 T's own fixes, never reviewed) | APPROVE WITH FIXES: MEDIUM (once the repo is private, `ci:usage`'s estimate times out the budget job again) → added to C-43's criteria (P5, `progress/CARRIED_LATER.md`); LOW (`always()` opens an issue on a deliberate cancel → `!cancelled()`) → FOLLOWUPS `[P3 close]`. Checked: issue job fires on failure or cancelled (timed-out) jobs incl. budget; public repo skips the estimate, private/unknown still estimates, `gh` failure fails the job; 27/27 tests, both assertions fail on revert |

Security- or UI-relevant commits outside those passes: none (`git log 431ed639..main -- src drizzle infra` = `3554390a` only, security-reviewed at task level 9 Dec 09:45).

## 4. Definition of done (`docs/phases/P2.md`)

| Line | Status | Evidence |
|---|---|---|
| Cross-shop isolation tested for every dashboard action | met | Q #23 (authz coverage lint + `tests/authz/*`; int 6053/0 at P2-16 T) |
| Admin role matrix enforced | met | Q #24 |
| Activation atomic | met | Q #25 |
| Uploads hardened (P2-05), served from the `cdn.` origin | met | Q #26 (staging storage buckets for receipt PDFs are H-08b / C-100, C-127 → P4-10, human 8 Dec) |
| Deletion complete and retention purge running | met | Q #27; retention: `sweep:retention` heartbeat on staging 07:01 UTC 9 Dec (lane A, H-95) |
| Launch-tier load test recorded in the capacity model | met (re-scoped by the human) | Q #29: ARCHITECTURE §12.1 "Measured (P2-16, H-88 run 5)" |
| Reviewer passes recorded | met | §3 above |
| HUMAN_TASKS updated for P3 | met | Q #31: no Gemini key (H-60/H-63), VAPID pairs by Claude (H-66 note open), no Places key, no marketing mail (plan v5) |

P0 and P1 definition-of-done evidence owed to P2-16 (C-49 gate half, C-111): Q §3 rows 32–41 all met or re-decided (H-23 solicitor drafts → P4 by the human 9 Dec; H-29 `backup:verify` → after the P3 close by the human) → the P1 DoD line in PHASES is ticked in the close commit.

## 5. Staging

| Check | Result |
|---|---|
| Latest green main deployed | met: Deploy 48278166957 green on main `701d7f7e` (app code = release `97a36819` + CI/scripts only); health URLs 200, containers healthy (lane A, 14:08) |
| Demo seed fresh | plain `db:seed` on release `85d3559a` (step S; `--reset` needs storage, H-08b) |
| Sentry clean | met: H-96, the human (talha.syed) "no new errors in Sentry" (9 Dec 16:45 IST) for the releases since H-86; MOZREWARDS-E (C-124) not named → FOLLOWUPS `[P3 close]` |
| Backups / health | C-35, C-48 closed 9 Dec: every backup heartbeat inside health.backup's windows (`docs/evidence/P2-16-T.md`) |
| RUNBOOK for P2 | §25 activation, §26 invoices, §27 uploads, §28 data requests, §29 retention, §30 view as shop, §31–32 load test |

## 6. Demo

Demo 3 = P2-16 step S (DECISIONS 9 Dec "P2-16 S"): 23 journey-test videos on a production build of main `785f6781`, `DEMO_NOTES.md` "Demo 3"; watched by talha.syed (H-84, "it's okay"). Client hand-over and real-phone round stay the human's: H-14, H-13.

## 7. Sign-off

**P2 signed off by Claude (lane B), 9 Dec 2026**, on the evidence above (DECISIONS 9 Dec "Phase sign-off for P2 and P3 delegated to Claude"). **NOT VERIFIED:** `test:live --require-all` email (no provider keys on laptops; staging's real sign-in mail stands in); the first scheduled cron run on main with all P2-16 fixes (Fri 11 Dec 03:17 UTC; the same suite was green on main + T, 48256400722); MOZREWARDS-E (C-124) not named in H-96. **Still the human's:** H-13 (real Android + iPhone round), H-14 (demo notes to the client). Deferred by the human: H-23 solicitor drafts → P4, H-29 `backup:verify` → after the P3 close, receipt-PDF storage (H-08b, C-100/C-127) → P4-10.
