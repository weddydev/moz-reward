# P5 in parallel mode — plan (human, 13 Dec 2026)

_Drafted 13 Dec 2026 by Claude (lane A, talha.syed, autopilot) on the human's word at 21:50 IST: "If you close P4, then shift to P5, plan accordingly, divide the parallel tasks, parallel lanes, and also give signal to the other one. If he is idle … create the parallel plan and make sure you both keep working and not sitting idle." Extends `docs/plans/parallel-mode.md` and `docs/plans/p4-parallel.md` (rules, tooling, Merge Steward, Lane Watcher, landing slot, demo stop: unchanged) from "through the P4 close" to "through the P5 close". Nothing about quality changes: every criterion, edge case, test, gate, review and security check stays as in CLAUDE.md and `docs/phases/P5.md`. The human may re-order the queues at any time (a progress commit on main changing `progress/PARALLEL.md`)._

## 1. Why P5 starts before the P4 close

Lane B finished its P4 queue (P4-C closed 12 Dec) and is on idle follow-ups; lane A still has P4-10 (phase hardening, `wip/P4-10`) and the P4 close. As P3 started before the P2 close (DECISIONS 3 Dec "Parallel mode"), a P5 task starts as soon as its requirements are on main (`scripts/lib/parallel.ts` `requirements`: the task's **Depends on:** IDs ticked, "P4 complete" = the P4 close ticked, plus the `P5 brief`). Only P5-01 says "P4 complete": it waits, because P4-10 changes the customer export and customer repos P5-01 builds on. P4-10's gate covers P5 code already on main (more coverage, never less), as P2-16's did for early P3 code.

## 2. Dependency picture (from `docs/phases/P5.md`)

- **Ready once the P5 brief is on main:** P5-05 (needs P4-05 ✓), P5-02 (needs P1-14 ✓).
- **Chains:** P5-05 → P5-06 → P5-07 → P5-12 → P5-11 → P5-13 → P5-14. P5-02 → P5-03, P5-04, P5-08. P4 close → P5-01 → P5-09, P5-10. P5-14 needs every P5 task.
- **Human-gated (not code dependencies; ordered after the unblocked work):** P5-04 (Play Console H-12, OAuth branding H-28b, a real Android phone), P5-07 (H-24 pen-test decision; two ZAP basic-auth secrets for C-211), P5-12 (origin lock and backup provider decisions, §4; UptimeRobot phones H-45; Cloudflare rules H-46), P5-11 (real-device checklist, H-67), P5-13 (support model in writing H-24; private repo plan, §4), P5-14 (H-53 staging password rotation for T-11; H-13 real-iPhone scan).

## 3. Lanes and queues

Split by area so the lanes rarely touch the same files. **Lane B: customer completeness, installable app, legal and compliance, the screen-wide passes (a11y, visual).** **Lane A: P4 hardening and close, then security, performance and production (infra, load, release, the P5 close).** Lane A keeps the heavy gates on the Mac that ran P3-14 and P4-10; lane B owns the customer screens and the PWA work it is already doing (`fu-B-pwa-staging`).

| # | Lane A — talha.syed | Needs on main | Lane B — Badshah | Needs on main |
|---|---|---|---|---|
| 0 | P4-10 Phase hardening (in progress) | — | finish `fu-B-idle4`, `fu-B-pwa-staging` (open claims) | — |
| 1 | P5 brief (this plan; docs only) | — | **P5-05 Legal pages and cookie notice — start now** | P4-05 ✓, P5 brief |
| 2 | P4 close (`/phase-complete`) | P4-10 | P5-06 Compliance audit | P5-05 |
| 3 | P5-07 Security checklist 🔒 | P5-06 (lane B) | P5-B close | P5-05, P5-06 |
| 4 | P5-08 Performance pass | P5-02 (lane B) | **P5-02 PWA 🔒 — also ready now** | P1-14 ✓, P5 brief |
| 5 | P5-12 Production infrastructure | P5-07; human §4 | P5-01 Me, privacy and data 🔒 | P4 close (lane A) |
| 6 | P5-11 Load test + cross-device | P5-12, P5-08 | P5-03 Install flows | P5-02 |
| 7 | P5-13 Runbook, release workflow | P5-11 | P5-04 Android TWA + Play listing | P5-02; human H-12, H-28b |
| 8 | P5-14 Release candidate (the gate) | every P5 task | P5-A close | P5-01..P5-04 |
| 9 | P5-D close | P5-11..P5-14 | P5-09 Accessibility pass | P5-01 |
| 10 | P5 close (`/phase-complete`) | everything | P5-10 Visual baselines | P5-01 |
| 11 | — | | P5-C close | P5-07..P5-10 |

🔒 = security-relevant list (CLAUDE.md §4): `security-reviewer` design check before building, full diff review before the tick.

**Lane B tonight:** after its open idle claims, `pnpm parallel next` offers **P5-05** (requirements on main once this brief lands); P5-02 is the skip-ahead if P5-05 is claimed or blocked. P5-05 → P5-06 first because lane A's P5-07 waits on P5-06; P5-02 right after because lane A's P5-08 and lane B's own P5-03/P5-04 wait on it.

**Lane A after the P4 close:** P5-07 if P5-06 has landed, else P5-08 if P5-02 has landed, else the fallback rule (`pnpm parallel next` takes lane B's last ready unclaimed plain task, e.g. P5-01) rather than idling. P5-12 sits after P5-07/P5-08 because it also needs the human decisions in §4.

Balance: lane B has 8 tasks + 3 sub-phase closes, mostly app code; lane A has P4-10, the P4 close, 6 tasks (P5-12 and P5-11 are multi-day host work, P5-14 is the heavy gate) + the P5-D and P5 closes.

## 4. Human decisions and tasks that block specific P5 tasks

Raised in HUMAN_TASKS by the owning lane (new IDs from the extended ranges in `progress/PARALLEL.md`: lane A H-100–119, lane B H-120–139; the old ranges are used up). Claude's suggested answer in brackets; nothing is decided here.

| Blocks | What the human decides or does | Suggested |
|---|---|---|
| P5-12 (T-5, C-44) | Origin lock for production: Cloudflare Zero Trust (card on file, Free plan) + Tunnel and Access for Umami, **or** accept the proxy design (ufw to Cloudflare ranges + zone-level origin-pull certificate) in DECISIONS + SECURITY §11 | Tunnel (what SECURITY §11 says; £0 on the Free plan) |
| P5-12 (T-1, C-41) | Backups: stay on Backblaze B2 (processor register + DPA/UK addendum + solicitor, H-23) or move to R2 (needs R2 enabled on the account) | Keep B2 and register it (works today; no migration) |
| P5-13 (T-2, C-43) | Repo back to private before launch: GitHub Pro (~$4/month, a paid service) or Free with trimmed CI | Decide at P5-13; either way the hook stays the guard |
| P5-04 | H-12 Play Console organisation account (owner talha.syed), H-28b OAuth branding, keystore passwords into the password manager, a real Android phone for the internal test | H-12 now (Google verification takes days) |
| P5-07 | H-24 pen test yes/no (client-funded); two ZAP basic-auth GitHub secrets from the password manager (C-211) | Decline unless the client funds it; record ZAP + checklist evidence |
| P5-11 | Real-device checklist incl. H-67 push (C-208), VoiceOver/TalkBack | With the P5-11 run |
| P5-14 | H-53 staging password rotation (T-11); H-13 real-iPhone scan (C-114) | Before the gate |

## 5. Where the lanes touch, and the rule for each

| Touch point | Rule |
|---|---|
| Migrations (P5-05 C-132, P5-08 indexes, P5-07 audit export, P5-12 C-305 stats) | Unchanged: the second lander rebases and runs `pnpm parallel:migrations` (KI-144). |
| `public/sw.js` (lane B's P5-02 extends it; lane A's P3-07 push handler lives there) | Lane B keeps the push handler and its tests; any change to it is a SIGNALS row to lane A. |
| `/.well-known/` (P5-04 `assetlinks.json`, P5-07 `security.txt`) | Separate files; the second lander merges. |
| Customer components (P5-09 a11y fixes vs P5-08 perf fixes) | Small separate edits; the second lander merges; same-line conflicts → "Decision needed". |
| Lock-required files (`next.config.ts` P5-08/P5-02; workflows P5-07/P5-12/P5-13; snapshots P5-10; root layout P5-05/P5-03) | `pnpm parallel lock` first, as always. |
| Admin System page (P5-12 C-305) | Lane A adds the per-route panel; lane B's admin work is done. |
| Staging and the shared host | P5-12, P5-11, P5-13 production steps and the P5-14 gate run inside `pnpm parallel staging freeze`; the other lane doesn't land until `staging open`. |
| Production | Set up only in P5-12 (lane A). Until then P5-04's internal test build points at staging. |
| IDs | Lane A C/KI-200–299, H-60–79 + **H-100–119**, T-20–29; lane B C/KI-300–399, H-80–99 + **H-120–139**, T-30–39. |

## 6. What changes in the rule files

- CLAUDE.md §1 "Parallel mode": "extended through the P4 phase close, human 10 Dec 2026, plan `docs/plans/p4-parallel.md`" → also "through the P5 phase close (human, 13 Dec 2026, plan `docs/plans/p5-parallel.md`)"; "Switched off … after the P4 close" → "after the P5 close" (backup `docs/backup/CLAUDE.md.2026-12-13.bak`; lock on CLAUDE.md taken).
- `docs/plans/parallel-mode.md` §7, `.claude/commands/parallel.md` G, `.claude/agents/lane-watcher.md`: P5 close and this file.
- `progress/PARALLEL.md`: the queues of §3, the H ranges of §5, the queue note naming this file.
- DECISIONS: "P5 in parallel mode; P5 starts before the P4 close (human, 13 Dec)".
