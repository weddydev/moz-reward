# Autopilot report

_Written by autopilot while it runs (`.claude/commands/autopilot.md`, PX-02); read first by the morning `/resume` (your lane's section first). Each lane edits only its own section, on main, in its progress commits. A new run resets its own section from the template below; the last run's text stays in git history._

<!-- Template for a lane section:
## Lane <id> · <developer>
Run: <YYYY-MM-DD> · started <HH:MM> · ended <HH:MM> (<soft stop | usage limit | autopilot off | nothing ready>)
### Summary
<2–4 lines: what got done, what stopped the run, anything still running (CI, deploy)>
### Done
- P4 closed (fast, human 14 Dec): PHASES ticked, DECISIONS "P4 close fast"; staging quick check after Deploy 49204743778
- P4-10 Phase hardening landed — merge `18a9eff2`, CI 49194819936 green on `8f8edafb`
- fu-B-p4c P4-C close LOW follow-ups + shop/customer shell dock scroll-padding — merge `46606158`, CI 49035801830 green on `b7d9d403`
- <task> — <commit on main>, CI <run id>
### Parked (needs you)
- vault [PD-10] + celebrations [P1-15] @perf on slow CI runners (71–97 ms vs 65): optimise or a per-spec allowance? Blocks a fully green every-spec run (FOLLOWUPS #266). Suggested: optimise the celebration's `showModal()` frame first (KI-133); allowance only if that fails.
- <task> — why — what you must do or decide — suggested answer
### Decisions to review
- DI-04 notice text: approved by Badshah at ~05:50 IST; gate PASS, landing next.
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
Run: 2026-12-23 night · started 00:25 IST · soft stop 09:30 · restart timers 05:16 and 10:21 (human: reset 05:11) · parallel mode, plan `docs/plans/p6-parallel.md`
### Summary
Running.
### Done
- Parallel mode on (`45db05d8`): queues, lane blocks, the "Claudes answer each other directly" rule in CLAUDE.md.
### Parked (needs you)
- **P5-12 F–L** (production): needs H-110 (you), H-104 and H-105 (Badshah). Suggested: H-110 with Claude on 23 Dec in the day; don't add the staging hostname before the cut-over.
### Decisions to review
### Questions
### Awaiting sign-off
- none

## Lane B · Badshah
Run: 2026-12-23 night · started 00:00 IST · soft stop 09:00 · parallel mode from 00:26, phase P6 (P5-D)
### Summary
Running. (The 21–22 Dec run's section is in git history; its open question is carried below.)
### Done
- P5-13 steps A + B (runbook, admin guide, shop guide): main `667c2548`, CI 51157783026, reviewed; the task stays open for its production steps
- New high-severity advisory (`domutils`) fixed for both lanes: main `ddbcf72a`, CI 51154243978; all 24 emails unchanged
- Shop-move tool: steps A–E built and pushed (`a31408e5`); full security review PASS WITH FIXES (0 high, 3 medium, 8 low), fixes and local rehearsal in progress
- Staging checked after both Deploys (51167274952, 51183912655): 13 pages 200, no error pages
### Parked (needs you)
- Sentry glance for tonight's two Deploys (from 02:25 IST): Claude can't open it
- H-138 — 9 decisions on moving the UK demo shops — reply "all default" or your choices; needed only before the real move
- H-24 item 4 — confirm the support wording (you and talha.syed, not the client) — reply "confirmed"
- H-137 (2) — reload the SSH key — needed before any host step from this laptop
### Decisions to review
- domutils is pinned one major version above what its parent asks for, because no parent release uses the fixed version — undo: remove the override once `html-to-text` moves (DECISIONS 23 Dec)
- Shop-move tool: opt-outs move, opt-ins and birthdays don't; private offers stay behind; staff arrive inactive (DECISIONS 23 Dec, H-138)
### Questions
- Carried from 22 Dec: announcement pushes keep UK quiet hours, so a morning push waits until 11:00 in Riyadh, 13:00 in Karachi, 13:30 in India. Change it? — went with: leave it, as the DI plan says
### Awaiting sign-off
- none
