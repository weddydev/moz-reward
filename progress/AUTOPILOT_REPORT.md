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
- vault [PD-10] + celebrations [P1-15] @perf on slow CI runners (71–97 ms vs 65): optimise or a per-spec allowance? Blocks a fully green every-spec run (FOLLOWUPS #266). Suggested: optimise the celebration's `showModal()` frame first (KI-133); allowance only if that fails.
- <task> — why — what you must do or decide — suggested answer
### Decisions to review
- P3 gate E2E evidence: CI's every-spec 5-project run (scheduled.yml suite=e2e) on the landing commit, as the P2 close did — instead of the Mac's local 5-project run, which hit different load flakes each time (runs 2–3: 2/7 failures, all pass alone; KI-77). Other gate steps local. Undo: re-run `gate:phase --part local` with fewer workers.
- P3 close taken back by lane A (human 04:48); lane B's soft stop moved to 09:00 (human 04:38, CLAUDE.md + autopilot.md, backup `docs/backup/CLAUDE.md.2026-12-10.bak`).
- P3-14 criterion 3 claims: staging (H-71) saturated before any claim (ok 0) → capacity note (indicative rule, 8 Dec) + a claims-only medium-load k6 pass on a local production build for genuine errors — instead of a second staging run with you at the terminal. Undo: run H-71's k6 step with fewer VUs.
- Demo 4 (criterion 11) recorded from the journey specs on a local production build of the landing commit, as Demo 3 was (DECISIONS "P2-16 S": staging credentials live on the host only) — instead of on staging.
- <decision> — instead of <alternative> — undo: <how> (DECISIONS <date> "<title>")
### Questions
- <question> — went with: <default taken>
### Awaiting sign-off
- <phase close, or "none">
-->

## Lane A · talha.syed
Run: 2026-12-10 · started 21:33 IST · ended 11 Dec 10:03 IST (autopilot off: human checkpoint, continues later)
### Summary
P4-01 Listings landed (merge `61f00e6c`, CI green; security review no BLOCK/HIGH, 4 MEDIUM fixed + re-reviewed). P4-03 started: plan + security design check + steps B–D pushed on `wip/P4-03` `3b7870bc` (D's CI 48714050358 running at the stop). Usage limits ~01:25–04:35 and ~07:00–09:30; both restarts resumed the cut-off step. Human's new rule written: lanes don't wait on each other (CLAUDE.md `8ff39485`). Next: P4-03 step E.
### Done
- P4-01 Listings: create, browse, detail, manage — main `61f00e6c`, CI 48678098135 (green on `35f238ef`). Security review: no BLOCK/HIGH, 4 MEDIUM fixed, re-review OK.
- P4-03 steps A–D on `wip/P4-03` `3b7870bc` (pushed): plan + design check, B migration 0126, C 18+ confirmation, D reveal route.
- CLAUDE.md rule "Lanes don't wait on each other" + autopilot.md restart after soft stop — `8ff39485` (human, 11 Dec).
### Parked (needs you)
### Decisions to review
- P4-01 erasure by a trigger on the profile's erasing update instead of rewriting `customer_erase` (plan §9 MUST 8), the same pattern as lane B's game, so neither lane rewrites the function (DECISIONS 10 Dec "P4-01 step F")
- P4-01 read definers owned by `moz_listing`, not `moz_rls`, so moz_rls never sees listings/uploads/blocks (DECISIONS "P4-01 step E")
- An erased customer's own reveals of other people's listings stay, pseudonymous, until the 12-month rule (COMPLIANCE §2.2 reveal logs kept for safety); P4-03 may revisit (DECISIONS "P4-01 step F")
- Marketplace is customer-only: active shop-role or admin accounts are refused; ex-staff count as customers (DECISIONS "P4-01 step C")
### Questions
- P4-03 step B edited `docs/COMPLIANCE.md` §2.6 (new "Age-check refusals" row, 12 months; "Reveal logs" kept pseudonymous after listing purge / seller erasure, 12 months) — stricter or equal to before; OK? — went with: keep, as the design check required.
- PRODUCT §3's optional birth year was never built; P4-03 rewords docs to "birth month and year, checked once, not stored" instead of building it (design check (c)) — went with: reword.
- For the solicitor (H-23): 12-month lock after an under-18 answer; under-13 answers (refusal record + delete-account link); reveal logs kept 12 months after a seller's erasure — went with: build these defaults, DPIA entries.
### Awaiting sign-off
- none

## Lane B · Badshah
Run: 2026-12-11 · started 09:07 IST · ended — (running; soft stop 12 Dec 09:00)
- 09:40: red CI on the P4-B close fixed (KI-349, a UK-midnight test bug, not batch B); batch B checked item by item, all met; closing gate:task running.
- 10:51: P4-B close fix batch landed (merge `ff238dd2`); staging smoke + close commit next.
- 11:33: fu-B-ann landed (`b9f04b13`); P4-B staging smoke partial (signed-in screens + Sentry need the human); P4-08 plan + design check + human decisions done, step B running.
- 17:28: **P4-B closed** (Sentry clean per the human; signed-in staging screens → H-13). P4-08 steps B–E pushed; F running.
- 09:55: CI 48708545196 on `fdc3cfa6` green (WebKit + Chromium); main red from lane A's every-spec run taken by lane B (spec-repeat 48711872102, 48711876307).

Previous run: 2026-12-10 · started 19:59 IST · ended 11 Dec 08:55 IST (soft stop)
### Summary
P4-06 and P4-07 landed (P4-07 is security-relevant: design check + task review PASS). P4-B close started: reviews and QA done, fix batch A pushed (CI green), batch B pushed at the usage limit with CI red on one integration test (expected 1 fraud flag, got 2): first job of the next session (lane block Next). Usage limits hit at ~22:30 and ~03:50 IST; both restarts resumed the cut-off step. Nothing running now.
### Done
- P4-06 Stack the Gold — `bc777ebb` on main, CI 48571090294 (+ C-63 closed; C-306 carried to P4-07)
- P4-07 Leaderboards, game rewards, anti-cheat — `e5eec3f6` on main, CI 48646515416 (C-143, C-306 closed; C-307 → P4-08, C-308/C-309 → P5-05)
### Parked (needs you)
### Decisions to review
- P4-07 step B fixed a P4-06 game bug: an overlap of exactly 0 never happens with real frame times and a bar narrower than the perfect window stayed "perfect", so games could not end (200 random-tap games all passed 3,000). Now an overlap under 3 units (~1–2 px on a phone) ends the game and the perfect window shrinks on narrow bars; wide bars play as before. Please judge the feel (or the design review at the P4-B close). Undo: `STACK.minOverlap` in `src/lib/game/stack.ts` (DECISIONS 10 Dec, on `wip/P4-07`).
- P4-07: the score depends only on drop times (a mirrored bar gives the same score), so the seed only ties a submit to its session; a replayed drop list is limited by pace bounds, daily caps and P4-08's pattern rules, not by the seed. No separate 64 KB payload cap (zod bounds ≈ 50 KB under Next's 1 MB default; `next.config.ts` untouched).
- P4-07 step C: `game_rewards` is seeded on outside production only; in production it stays off until an admin switches it on (the plan said seeded on everywhere; every shop also starts with rewards off). Undo: the seed line (DECISIONS 10 Dec "P4-07 step C").
- P4-07 step E: the leaderboard opt-in switch lives on the leaderboard page (the start screen links there: "Join the leaderboard to see your rank"); game over shows a "Next game: …" line because Play again skips the start screen; any failed start falls back to a local "Offline practice" game that is never sent (DECISIONS 10 Dec "P4-07 step E").
### Questions
### Awaiting sign-off
- none
