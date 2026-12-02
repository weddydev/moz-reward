# PROGRESS — read this first every session

_Current state only, ≤ 120 lines. History goes to SESSION_LOG.md. AUDIT.md is frozen history (open items live here)._

## Baton
Baton: held by Syedbadeshah76 since 2026-12-02 16:24 local (~16:24 UTC)

## Handoff note
_Overwritten by `/handoff` or `/checkpoint`. The next session reads this first._
- **Checkpoint by Syedbadeshah76 (WSL laptop), 2 Dec 2026 ~17:05 UTC. Baton held by Syedbadeshah76.** P2-09 not started in code; its design is done and security-checked.
- **Branch `wip/P2-09`, HEAD `5e7ab94`** (on main `f9fe94d` + one docs commit): `docs/phases/P2-09-design.md` + DECISIONS 2 Dec "P2-09 design" (the security design check's 2 HIGH, 7 MEDIUM, 4 LOW folded in; **the DECISIONS amendments win over the design file**), P2.md brief points to both, CARRIED_LATER C-133 (credit notes → P2-12), C-134 (rejected-application retention → P2-13). Rebase it onto main before building (main has moved by the Deploy fix + this checkpoint; docs only, no conflict expected).
- **Deploy + pre-push fix (KI-138):** Deploy 46925278146 refused the P2-08 release: GitHub's runs API with `status=success` hid `980f68f`'s green CI run for 30+ min. `deploy.yml` now counts `conclusion == "success"` itself (`84c2f91`, CI 46930217351 green; lines run locally against 3 SHAs). The same lag (`--commit`/`--status` filters) made the pre-push hook refuse main, so `scripts/pre-push.ts` now reads the plain latest-100 run list (`027ee13`, hook tests 24/24). Both land on main with this checkpoint once `027ee13`'s CI is green; main's next green CI deploys staging (P2-08 + migration 0052). **Not yet verified:** that Deploy run (check `gh run list --workflow deploy.yml --limit 2` first). Remote `wip/ci-deploy-status` can then go (H-38).
- **First thing next session:** `/resume`; check the Deploy above (red → fix first). Then build **P2-09** from the design: migration 0053 first (policies per H1/M1/M2, `invoice_settings` per H2, `invoice_counter`, VALIDATE `outbox_scope_kind`), tests first (atomicity, 20-parallel numbering, authz finance/support can't touch existing shops), then services, jobs, pages. Security-relevant: full `security-reviewer` on the final diff.
- **This laptop:** worktree `../moz-dbg` (`wip/dbg-settings-rsc`, scratch, clean) can go; `../moz-main` removed this session (main is checked out in `~/moz-reward`).

## Status
- **Phase:** **P2 next.** P1 — Core loyalty **closed 27 Nov** (human; demo walkthrough H-55 and side-by-side H-54 with the human). PD closed 25 Nov. P0 closed 17 Nov (human).
- **Current sub-phase:** **P2-B · Onboarding and billing** next (P2-B rows still in CARRIED_LATER: move them at its start). **P2-A closed 2 Dec.** **P1 closed 27 Nov** (P1-18 closed fast 27 Nov; P1-D, P1-C 26–27 Nov; P1-B 25 Nov). PD-C closed 25 Nov.
- **GITHUB_MODE:** `free` (H-25, 9 Nov; ENGINEERING §16).
- **Target:** none: no deadline (human, 20 Nov 2026; CLAUDE.md "Pace").
- **Last updated:** 2026-12-02, Syedbadeshah76 (checkpoint: P2-09 design security-checked; Deploy fix KI-138)
- **Staging and production:** one Hostinger VPS 72.61.17.208; staging live since 15 Nov (origin lock via Cloudflare proxy + firewall + AOP until launch, T-5). Production not deployed.

## Now
- **P2-B:** P2-11 closed 2 Dec (email registry + budget); P2-08 closed 2 Dec (`/join`, applications, public outbox job). **P2-09 in progress:** design security-checked on `wip/P2-09` (no code yet). Then P2-10, then the P2-B close.
- **P2-A closed 2 Dec** (P2-01..P2-07; close: reviews, staging smoke, QA, design review, code review M1 + M2 fixed).
- **P1-D:** P1-14 closed 26 Nov (member QR, offline card); P1-15 closed 27 Nov (celebrations; C-86 fixed); P1-16 closed 27 Nov (rewards ready lists, redeem codes as HMAC, staff confirm on Requests, guessing budget, reward validity); P1-17 closed 27 Nov (nightly integrity reconciliation, admin trigger). **P1-D closed 27 Nov.** **P1-18 closed fast 27 Nov** (human).
- **P1-C:** closed 26 Nov (P1-10..P1-13, P1-19, the close; C-95 SSE through Cloudflare + Caddy verified on staging).
- **Staging live** (release `4a1a912` since 26 Nov, `c12dfc8` next once main's CI is green, P1-C close; real Sentry DSN verified 22 Nov; backups on: nightly dump, WAL, weekly base, drill): every release runs the demo sign-in check; weekly demo reset timer; auth-gated curls in deploy.yml. Demo guide `docs/DEMO_GUIDE.md`. Deploys succeed again (H-48 DSN real).
- **P1-B:** closed 25 Nov (P1-05..P1-09 + the close: reviews, QA fixes, Wallet header, H-49).
- **PD (Molten design):** PD-A closed 22 Nov; PD-B closed 23 Nov; **PD-C closed 25 Nov** (PD-11 closed fast, human; leftovers C-78, C-79, C-83 → P1-18, C-84, C-85 → P1-B close).

## Next (top 3)
1. Check the Deploy of main after the KI-138 fix (P2-08 + migration 0052 to staging); red → fix first.
2. P2-09: rebase `wip/P2-09` onto main, build from `docs/phases/P2-09-design.md` + DECISIONS 2 Dec "P2-09 design" (migration 0053 + tests first).
3. Human any time: H-08b, H-56, H-45, H-53, H-38, H-51 (b).

## CARRIED (a task can't be ticked while a row targets it)
Rows that target P2–P5 live in `progress/CARRIED_LATER.md` (moved 23 Nov 2026, human-approved, to keep this file light): read it at every phase close and when a P2–P5 task starts, and move a phase's rows back here when that phase starts. The same rule applies there: a task can't be ticked while a row targets it.
| ID | From | To | Criterion | Proof |
|---|---|---|---|---|
| C-16 | B-CR-12 | passkey UI task | Passkey re-sign-in over a stale session | E2E |
| C-39 | P0-10 review | first P1 task that puts a menu, select or popover inside a Modal/SidePanel/BottomSheet | `Popover` portals to `<body>`, so inside a `showModal()` dialog it renders under the top layer and is inert: portal into the open dialog (or the top layer) and re-check placement | E2E: popover opened inside a modal is visible and clickable |
| C-113 | main CI 46126763689 (28 Nov) | P2-16 (phase gate) | `[P1-18] Enter on a Wallet card` quarantined on desktop1440: Enter sometimes doesn't navigate (URL stays /wallet, wipe never starts); root-cause from the spec's failure diagnostics, then un-quarantine (KI-83) | spec-repeat desktop1440 ×20 green after the fix |
| C-114 | P2-02 (KI-96, T-13) | P2-16 (phase gate) | scan.spec J4 camera-frame tests (jsQR worker, BarcodeDetector, request waiting) quarantined on webkit + iphone14: the Linux WebKit canvas-stream mock camera gives the video no frame; replace or fix the mock source, remove `quarantineCameraFrames`; plus H-13 real-iPhone scan | spec-repeat webkit + iphone14 ×10 green for the three tests |
| C-122 | P2-04 design check MEDIUM 5 | P2-13 | Erasing a shop's last active owner: the shop_staff cascade passes the last-owner wall today; decide and test the answer ("transfer or close the shop first") | integration |
| C-123 | P2-04 design check MEDIUM 6 | P2-15 | Admin invites reuse the C-07 binding: an admin without TOTP can't enrol (the gate needs a staff invite); admin team invites must give the same invite-bound enrolment | integration + E2E |
| C-129 | P2-06 (DECISIONS 1 Dec "P2-06 step B") | P2-14 | Admin QR & NFC lists open `nfc_replacement` admin tasks and closes them: sent → old tag `replacement_sent`; replaced → task `done` (closed_by, audited); cancelled → tag back to `active` | integration + E2E |
| C-130 | P2-A close (CI 46258011949, scheduled 46414736770, spec-repeat 46824617872) | P2-16 (phase gate) | `[P1-15] the celebration plays under 4× CPU throttling with no long task over 65 ms @perf` quarantined on pixel7 and (main CI 46847944830) desktop1440 (T-14): LoAF on CI shows one 47–88 ms task, React's throttled Suspense reveal committing the moment, 31–62 ms forced style + layout from the Overlay's layout-effect `showModal()` on /dev/motion (KI-133). Make the mount commit ≤ 50 ms (or measure where moments play), remove the fixme | spec-repeat pixel7 + desktop1440 perf ×15 green, LoAF max ≤ 50 ms |

## Blockers
- Human: none blocking; new 🟢 H-57 (plan prices). (H-48 human part done; staging deploys again). Now: H-45 (UptimeRobot staging monitors, after the `e9aa786` deploy), H-42 tail (delete the old `moz-backups` B2 key). Needed later: at the P0 close H-29 (`backup:verify`), H-13 (real devices), H-23 (drafts to the solicitor), H-14 (send demo notes).
- Technical: C-40, C-79 / T-7, C-83 / T-9, C-105 / T-12, C-106 and C-111 now block P2-16 (P1-18 fast close, human 27 Nov). Known risk: wal-g `wal-push` hangs without `ca-certificates` in the Postgres image (wal-g #2550).

## Map of the codebase
In **`progress/MAP.md`** (read when you need to locate code; add new important paths there).

## Last verified (2 Dec 2026)
_Latest evidence only (≤ 5 lines); older lines move to SESSION_LOG._
- Checkpoint 2 Dec (WSL): main CI 46920844367 on `980f68f` green; local `pnpm check` PASS on main `f9fe94d`; Deploy fix query run locally: `980f68f` → 1, `26a091e` → 1, baton commit `f9fe94d` → 0 (correctly refused).
- P2-08: CI 46908721022 on `6cd7355` green on every job (perf job re-run on a fresh runner: C-106/KI-48); registration E2E 6/6 webkit + desktop1440 (host), unit 11/11, int 17/17, authz 29/29 + jobs 23/23.
- `/join` Lighthouse mobile: LCP 1.21 s, CLS 0, JS 164.4 KB gzip (≤ 170), score 100. Screenshots 320/390/1440 (empty, filled, errors, received, already) inspected.
- join.spec J1 iphone14 flake: spec-repeat ×10 green on branch (46908720964) and main (46908727877).

## Follow-ups (LOW)
In **`progress/FOLLOWUPS.md`** (read when the owner task starts and at every sub-phase close).

## Open questions / assumptions
- Launch-tier numbers await the client's written confirmation (H-21). Loyalty defaults pending H-22.
- Not yet tested: passkey sign-in (real device), real email provider (keys set; first send on staging, P0-15).
