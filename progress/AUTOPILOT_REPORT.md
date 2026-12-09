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
Run: 2026-12-10 · started 00:17 · ended <running> (soft stop 09:30)
### Summary
Goal (human, 00:15): finish P3-14 and close P3 with lane B via SIGNALS; no P4. P2 was already closed 9 Dec (lane B). Started with CI 48371587565 on `wip/P3-14-L` `fa5da46a` running and spec-repeat 48375010449 (gilded-gate forge @perf ×15) queued.
### Done
- P3-14 L: molten-controls double-click flake root-caused (KI-20 fifth face: /dev/* hydrate in their own Suspense) and fixed, `7fca66e5` (wip)
### Parked (needs you)
### Decisions to review
### Questions
- vault [PD-10] / celebrations [P1-15] @perf 71–72 ms on slow CI runners: optimise, or a per-spec allowance over `LONG_TASK_MS` 65? — went with: neither (65 is your ceiling, not raised); KI-70 path (slow-runner gauge, re-run the perf job on a fresh runner). CI 48371587565 had them at 59/55 ms and 0 long tasks.
### Awaiting sign-off
- none yet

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
