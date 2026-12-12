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
Run: 2026-12-11 · started 22:57 IST · ended 12 Dec 09:25 IST (soft stop; usage limits 00:30–02:10 and 06:30–07:10, restarted by timer)
### Summary
Rating fix first (staging verified: five demo shops show "Post on Google"; AI help needs your switch, H-65). Then **P4-04 Moderation** and **P4-05 Marketplace legal drafts** landed (P4-04 on staging; P4-05 deploying). On the way: a real iPhone/WebKit Back bug fixed (KI-243), coverage and rebase onto lane B's P4-08. Next: the P4-A close.
### Done
- P4-05 Marketplace legal drafts + OSA template — merge `5b9590e5`, CI 48922523133 green on `6d174b19`
- P4-04 Moderation — merge `a19cd41a`, CI 48903344347 green on `2f66b2e4` (gate:task PASS; fixes on the way: KI-243 WebKit Back race, services coverage)
- fix-rate-google — merge `ef7f243b` (CI 48833855861 green on `36025f94`; gate:task PASS: unit 4713, int 6866, e2e P3-01/P3-02b 30/30)
### Parked (needs you)
- H-74 / H-75 / H-77 — the marketplace legal drafts and the OSA template are on main for the solicitor and the client; production keeps the Market off until the drafts are signed off (`draft: false`). Do: send H-74 to the solicitor, H-75 + H-77 to the client.
- H-65 — review help ("Help me write it") is OFF on staging (`feature_flags.ai_review_help = f`), by design switchable only from the admin card with your TOTP. Do: sign in on staging as the demo admin owner → Content settings → Review help on; then rate a visit as the demo customer (18+). Self-registered customers (13+ declared) never see it.
### Decisions to review
- P4-05 legal pages are typed modules in `src/content/legal/*.ts` (quote the live constants), not `.mdx` as COMPLIANCE §8 names — instead of adding an MDX pipeline — undo: convert to MDX (DECISIONS 12 Dec "P4-05")
- Production treats a draft legal page as not live (marketplace stays off until the solicitor signs off) — instead of "page exists = live" — undo: drop `draftMarketplaceLegalPages` from `marketplaceLegalProblem` (DECISIONS "P4-05")
- Every demo shop gets a not-real Google place id (was Brew & Bloom only) and each seed run fills an empty one, never over an owner's — instead of Brew only / a manual `seed-reset` — undo: drop the ids from DEMO_SHOPS 1–4 (DECISIONS 11 Dec "Every demo shop gets a not-real Google place id")
### Questions
- P4-04 step D added a COMPLIANCE §2.6 "Moderation records" retention row (the purge rules need it) — went with: the plan's periods, solicitor to confirm with the H-23 items
### Awaiting sign-off
- none

## Lane B · Badshah
Run: 2026-12-11 · started 09:07 IST · ended 12 Dec 20:45 IST (human: "stop autopilot then continue")
- 09:40: red CI on the P4-B close fixed (KI-349, a UK-midnight test bug, not batch B); batch B checked item by item, all met; closing gate:task running.
- 10:51: P4-B close fix batch landed (merge `ff238dd2`); staging smoke + close commit next.
- 11:33: fu-B-ann landed (`b9f04b13`); P4-B staging smoke partial (signed-in screens + Sentry need the human); P4-08 plan + design check + human decisions done, step B running.
- 17:28: **P4-B closed** (Sentry clean per the human; signed-in staging screens → H-13). P4-08 steps B–E pushed; F running.
- 12 Dec 20:45: autopilot off (human). P4-09 landed + verified (main CI 48977843306, Deploy 48980136612 green); P4-C close: reviews in (0 BLOCK/HIGH), fix batch `5903317e` in its gate; H-97 (ssh-add + Sentry glance) asked.
- 12 Dec 18:40: **P4-09 landed** (merge `51a7aed0`, CI 48973507724 green; gate:task PASS; security review PASS, 4 LOWs → FOLLOWUPS). Landing waited ~15 min for lane A's staging freeze (human relayed talha.syed's go). Next: P4-C close.
- 12 Dec 13:21: P4-09 step H pushed (`c251c8fe`, broadcast UI; KI-352 worker-bundle recurrence fixed); step I (docs, gate, security review, landing) next.
- 12 Dec 12:24: P4-09 steps F (`728cdc1c`) and G (`dc4fa6e9`) pushed; step H next. CI on F red only on a KI-70 perf flake (celebration 76 ms > 74).
- 12 Dec 11:18: run 3 after `/clear` (human: `/resume` + `/autopilot`); P4-09 step F resumed from its staged work; restart timer 16:17 IST.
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
