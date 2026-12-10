# P4 in parallel mode — plan (APPROVED by the human, 10 Dec 2026)

_Drafted 10 Dec 2026 by Claude (lane A, talha.syed) at the human's request: "complete P4 also in parallel mode … make sure nobody is working while I give a demo". Extends `docs/plans/parallel-mode.md` (rules, tooling, Merge Steward, landing slot, unchanged) from "through the P3 close" to "through the P4 close". Nothing about quality changes: every criterion, edge case, test, gate, review and security check stays as in CLAUDE.md and `docs/phases/P4.md`._

## 1. Dependency picture (from `docs/phases/P4.md`)

P4 splits cleanly into two tracks that share almost no code:

- **Marketplace track:** P4-01 listings → P4-03 reveal / 18+ and P4-04 moderation → P4-05 legal pages; P4-02 upload quota (independent); P4-09 content settings (needs P4-04).
- **Game and trust track:** P4-06 Stack the Gold → P4-07 leaderboards / anti-cheat → P4-08 fraud monitor (also needs P1-12, P3-11: on main).
- P4-10 phase hardening needs everything; every task needs the **P4 brief** review first (phase-start rule).

## 2. Lanes and queues (proposal)

| # | Lane A — talha.syed (marketplace) | Lane B — Badshah (game, trust, admin settings) |
|---|---|---|
| 0 | PX-03 demo freeze (§4) + P4 brief review | waits for the P4 brief (≈ 1 h); meanwhile idle batch: FOLLOWUPS `[P4 brief]` lines in its own area |
| 1 | P4-01 Listings 🔒 | P4-06 Stack the Gold (+ C-63 Wallet game card) |
| 2 | P4-03 Reveal, seller types, 18+ 🔒 | P4-07 Leaderboards, rewards, anti-cheat 🔒 |
| 3 | P4-02 Upload quota | P4-B close |
| 4 | P4-04 Moderation (journey 9) | P4-08 Fraud monitor 🔒 (+ C-98, C-101, C-102) |
| 5 | P4-05 Legal drafts + OSA template | P4-09 Content settings and broadcasts (needs lane A's P4-04) |
| 6 | P4-A close | P4-C close |
| 7 | P4-10 Phase hardening (the heavy gate) | fallback / FOLLOWUPS; staging half of the gate if asked (as H-71 in P3) |
| 8 | P4 close (`/phase-complete`) | — |

🔒 = security-relevant list (CLAUDE.md §4): `security-reviewer` design check before building, full diff review before the tick.

Why this split: lane A already owns the upload pipeline and customer-facing screens it builds on (offers, notifications), and its Mac ran the P3 heavy gate; lane B owns admin (P2-12–P2-15), so the admin editors of P4-09 and the fraud monitor's admin views sit in its area, and the game is self-contained. Each lane has 6 build tasks/closes before P4-10. P4-10 and the P4 close stay in lane A (same laptop and set-up as P3-14); lane B may take the staging half of the gate as in P3.

## 3. Where the lanes touch, and the rule for each

| Touch point | Rule |
|---|---|
| Migrations (both lanes add tables) | Unchanged: whoever lands second rebases and runs `pnpm parallel:migrations` (KI-144). |
| Content settings store | **Lane A creates it** in P4-01 (categories) / P4-04 (prohibited keywords, allowed exceptions) with seeded defaults and a read API; lane B's P4-09 adds only the admin editors, cache invalidation and broadcasts on top. P4-09's brief names that API. |
| Game settings | Lane B's (P4-07 creates them, P4-09 edits them). |
| Customer navigation (Marketplace entry, Wallet game card C-63) | The shared shell/dock files are lock-required where `LOCK_REQUIRED` says so; otherwise each lane adds its own entry; the second lander merges (mechanical). |
| Admin overview alert tiles (P4-04 moderation counts, P4-08 fraud flags) | Each lane adds its own tile; second lander merges. |
| Fraud rules over marketplace events | None in P4-08's list; a later need is a CARRIED row, not a cross-lane edit. |
| IDs | Unchanged ranges (A: C/KI-200–299, H-60–79, T-20–29; B: C/KI-300–399, H-80–99, T-30–39). |
| Staging storage | **H-08b (human, 🟠) is needed before P4-01's staging check and the P4-A close**: listing photos, receipt PDFs (C-100, C-127, Sentry MOZREWARDS-F). |

## 4. Demo safety: PX-03 "demo freeze" (lane A, first item, small)

Today `pnpm parallel staging freeze` is only a flag between the lanes: **it does not stop a deploy**, because staging deploys automatically after every green CI on main. PX-03 makes a demo a hard stop:

1. **`pnpm parallel demo start "<why>"`** (run by either Claude when the human says "I'm starting the demo"):
   - sets the GitHub repo variable `STAGING_DEPLOY_PAUSED=true` (`gh variable set`); the Deploy workflow's staging job skips while it is true (one `if:` on the job; manual production deploys unaffected; `.github/workflows/` is lock-required, so PX-03 takes that lock);
   - takes `staging freeze` and writes a SIGNALS row "DEMO — stop now" for the other lane;
   - checks and prints: no Deploy run in progress, staging's last deploy = the latest green main, health live/ready/worker 200, main green.
2. **Each lane on "demo starts"** (both Claudes, the human tells each one): stop at the nearest clean point, `/checkpoint` (wip branches only; nothing to main), stop local heavy jobs (gates, E2E, builds, dev servers) so the Mac stays fast if it plays the fallback videos, and reply "stopped for the demo".
3. **`pnpm parallel demo end`** (human says "demo over"): clears the variable, opens staging, and if main moved meanwhile triggers one deploy of the latest green main (`gh workflow run deploy.yml`); both lanes resume with `/resume`.
4. **Tests first:** unit tests for the command (variable set/cleared, refuses while a deploy is running, idempotent); the workflow `if:` checked by the existing workflow tests.

Until PX-03 lands, a demo is covered by hand: the human tells both Claudes, neither pushes code to main, and Claude checks that no Deploy run is in progress before the demo starts (docs/progress pushes never deploy: `ci.yml` paths-ignore).

## 5. What changes in the rule files on approval

- CLAUDE.md §1 "Parallel mode": "through the P3 phase close" → "through the P4 phase close" (backup first, 10 Dec; the lock on CLAUDE.md is taken), plus one line for the demo freeze.
- `docs/plans/parallel-mode.md` §7: switches off after the P4 close; points to this file for P4 queues.
- `progress/PARALLEL.md`: the queues in §2 (through `pnpm parallel`/a progress commit on main), Done list keeps P3.
- DECISIONS: "P4 in parallel mode (human, 10 Dec)".

## 6. Answers (human, 10 Dec 2026)

Plan approved as written: split as in §2, P4-10 and the P4 close in lane A. H-08b stays the human's open task (🟠, needed before the P4-A close).

## 7. Lane watcher (human, 10 Dec 2026)

The human asked that the two Claude sessions keep track of each other and that something watches both lanes are heading the right way, in normal work as well as in autopilot.

- **Agent:** `.claude/agents/lane-watcher.md`, read-only. It reads PARALLEL.md, both lane blocks, SIGNALS, both claimed wip branches (commits, files, last push) and CI, and reports per lane **OK / WATCH / ACT**: right item (queue order, requirements), on scope (task Build list, claimed areas, locks, ID ranges, no progress files on wip), alive and saved (pushes, lane block current), healthy (CI, slot, staging), talking (SIGNALS rows answered within 30 min), collisions ahead (migrations, same files), demo freeze respected.
- **When:** every `/resume`, every claim/task start, every step commit (at least once an hour of work), before every landing, every `/checkpoint`; in autopilot after each step (`.claude/commands/parallel.md` A–D, `.claude/commands/autopilot.md`).
- **Acting on it:** the calling session fixes ACT lines for its own lane at once, writes the watcher's "Signals to post" into SIGNALS (the other lane reads SIGNALS at every step), and tells the human only the "For the human" line. A finding about the other lane is a SIGNALS row, never an edit of its branch.
- **Later (PX-03):** the watcher's checks that need no judgment (push ages, CI age, slot/staging age, unanswered SIGNALS) can move into `pnpm parallel status` with tests; the agent keeps the judgment checks (scope, direction).
