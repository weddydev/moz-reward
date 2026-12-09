# Autopilot report

_Written by autopilot while it runs (`.claude/commands/autopilot.md`, PX-02); read first by the morning `/resume` (your lane's section first). Each lane edits only its own section, on main, in its progress commits. A new run resets its own section from the template below; the last run's text stays in git history._

<!-- Template for a lane section:
## Lane <id> · <developer>
Run: <YYYY-MM-DD> · started <HH:MM> · ended <HH:MM> (<soft stop | usage limit | autopilot off | nothing ready>)
### Summary
<2–4 lines: what got done, what stopped the run, anything still running (CI, deploy)>
### Done
- <task> — <commit on main>, CI <run id>
### Parked (needs you)
- <task> — why — what you must do or decide — suggested answer
### Decisions to review
- <decision> — instead of <alternative> — undo: <how> (DECISIONS <date> "<title>")
### Questions
- <question> — went with: <default taken>
### Awaiting sign-off
- <phase close, or "none">
-->

## Lane A · talha.syed
Run: 2026-12-08 · started 21:40 · ended 2026-12-09 08:12 (nothing ready without you)
### Summary
P3-14's remaining code is on main. That covers the feedback follow-ups and security fixes, the JS trim (every Lighthouse route is under your ceilings and none was raised), and the fan-out tooling for criterion 4. **H-87 PASS**, with live email NOT VERIFIED. Staging went red from 02:03 to 06:59 because the demo seed needs storage; it is fixed and green. The cross-lane SIGNALS process works both ways. No P4. What is left needs you: the 10k fan-out run on staging, the gilded-gate decision, H-67 for the P3-14 tick.
### Done
- P3-14 code (wipe @perf fix KI-230 and earlier steps) — merge `45985a04`, CI 48106444987
- `wip/P2-16-H87` (H-87 minimal scope) — merge `f42767d1`, CI 48119749415
- H-87 local fast path — verdict in SIGNALS 01:32, `docs/evidence/H-87-verdict.md`
- JS trim + feedback follow-ups + H-87 fixes — merge `acbe6e88`, CI 48168621527
- CI manual runs fix + C-119 + happy-hour flake — merge `a14a2cfa`, CI 48184591774
- H-87 every-spec run 48188243421 green → **H-87 PASS** (live email NOT VERIFIED)
- Staging demo seed without storage (KI-235; staging was red 02:03–06:59 IST) — `85a20182`, deploy 48204275527
- Wipe @perf flake (KI-234) — merge `eb4ca38e`, CI 48201621279
- P3-14 fan-out tooling for criterion 4 (security review APPROVE, 5 LOWs fixed) — merge `ccc43bc4`, CI 48211045873, staging deploy 48214292349
### Parked (needs you)
- (deferred by you to P4 with H-08b) Staging demo **reset** (`db:seed --reset`: weekly `moz-seed-reset.timer` and RUNBOOK §16 pre-demo reset) needs object storage: it deletes the demo shops' files and fails closed without a bucket (C-99), so it fails on staging until H-08b — make the buckets (H-08b), or allow skipping file removal only when neither bucket is configured (a deletion-path change: security decision) — suggested: H-08b (buckets), no code change
- Process note (lane A): lane B's urgent "staging deploy red" signal (04:27) was read only at 05:54; lane A now reads SIGNALS after every subagent returns, as autopilot.md says
- P3-14 criterion 4 (announcement fan-out to 10,000 members < 10 min **on staging**) — the tooling is on main (`ccc43bc4`); the run needs your SSH key and a staging freeze, after lane B's P2-16 S: commands in PROGRESS lane A "Next" (1), ~15 min
- Gilded-gate `[PD-09]` @perf: the letter forge's render frame misses 65 ms about 1 run in 8–15 **on main too** (66–73 ms; KI-48; spec-repeat main 28/30, branch 26/30) — trim the forge's per-frame relayout (C-91), or approve a render-only frame allowance — suggested: trim (Claude, P3-14 or P5 perf)
- (resolved overnight) Lighthouse ceilings: the 4 over-ceiling routes are back under by optimising (KI-231 Buffer polyfill leak), no ceiling raised — nothing to decide
### Decisions to review
- H-08b skipped until after the P3 demo (your call, 06:37): the P3 demo on staging shows only Brew & Bloom's private offer (no bannered offers) and the staging demo reset fails until storage exists — recorded in HUMAN_TASKS H-08b
- Low-rating alert cap: 30 distinct members a shop a UK day, 3 alerts per member (worst case 90/day) — instead of the reviewer's distinct-members-only — undo: drop the per-member cap (DECISIONS 8 Dec "low-rating alert flood cap")
- H-87: darwin portal-shell baselines refreshed (only linux were refreshed before), checked by eye against the approved linux set (`wip/H-87-fix`)
### Questions
- none
### Awaiting sign-off
- none yet (P3 close after P3-14)

## Lane B · Badshah
Run: 2026-12-08 · started 22:20 IST · ended 2026-12-09 06:37 IST (nothing ready; no usage limit hit, restart timers fired without a cut-off)
### Summary
Landed 4 items overnight: **C-209** (approvals under load answer "busy, try again", never INTERNAL), the **scheduled 5-project E2E in 8 shards** (the twice-weekly run finishes again), **WebKit parity harness fixes**, and the **P2-16 step Q** DoD walk; step J recorded; H-87 is PASS (lane A). Stopped early (06:40): P2-16 now waits only on you (H-94, S Demo 3, R remainder on staging, H-23), then T and the P2 close. Lane A fixed the staging deploy (demo seed needed storage); main stays marked red until that deploy passes.
### Done
- WebKit Molten parity: intro + seal-checkbox harness bugs fixed (no tolerance touched); spec-repeat runs parity projects — merge on main, CI 48176891535
- P2-16 step Q: DoD walk from the H-87 report — `docs/evidence/P2-16-Q.md` (26 met / 8 not met / 7 NOT VERIFIED)
- Scheduled 5-project E2E split into 8 shards + extras (the twice-weekly run finishes again instead of being cancelled at 60 min) — merge `bf5f7f0c`, CI 48151894896
- C-209 (approve INTERNAL under load → `SHOP_BUSY` try-again) — merge `da39a2ea`, CI 48134447198
### Parked (needs you)
- (now H-94 in HUMAN_TASKS) - WebKit Molten parity (P2 close; `docs/plans/parity-webkit.md` on `wip/parity-webkit`) — two checks have never passed on CI's Linux WebKit (CI never ran them there until the sharded scheduled run): wallet stack 5.57% vs 5% (only the shop photos/logos differ: WebKit resamples `<img>` photos differently from the reference's CSS backgrounds; the allowance's 4.3% was a laptop number) and shop page at 0 ms 2.10% vs 2% (photos 1.89% + our deliberate contrast colours: greeting `--ink-2`, bell count obsidian) — decide: (a) allowances measured on CI with a DECISIONS line, (b) mask the photos in those two comparisons, or (c) give /dev/molten the reference's colours — suggested: (b), it keeps every non-photo pixel at today's strictness
- ~~P2-16 Lighthouse ceilings~~ resolved by lane A overnight: all routes back under your accepted ceilings, none raised (merge `acbe6e88`); no decision needed
### Decisions to review
- Lane A may add the one-shop 10,000-member fan-out seed + timer in lane B's `scripts/load-*` (P3-14 criterion 4) — instead of lane B building it (lane B missed the open wait from 03:20 until 06:36; too close to the soft stop to build safely) — undo: ask lane A to hand it back
- Local and CI test Postgres runs with `fsync=off` (dev compose only; staging/production untouched) — instead of re-running gate:task until the WSL disk was quick enough — undo: drop the `command:` line in `infra/docker-compose.dev.yml` (DECISIONS 9 Dec "Local and CI test Postgres runs with fsync=off")
- C-209 busy alert counts all busy answers (≥ 20 in 5 min, any shops) and reuses `error.unexpected` — instead of a new alert type — undo: change `busy.ts` (DECISIONS 8 Dec "C-209 fixed")
### Questions
- Staging deploys red since 02:03 IST (demo seed needs storage after P3-14 B2; staging still serves the previous release) — went with: signal to lane A (their claim area), not marked main red by lane B
### Awaiting sign-off
- none
