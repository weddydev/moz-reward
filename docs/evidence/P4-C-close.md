# P4-C close — review findings and the fix batch (12 Dec 2026, lane B autopilot)

Scope: P4-08 + fu-B-p408 + P4-09 (commits not reviewed at task level). Screens judged from the task E2E shots
(Chromium): P4-08 `.artifacts/screens/P4-08/`, P4-09 `.artifacts/screens/P4-09/`. No Molten reference for these
screens: consistency with Molten. C-312 (staging p95 < 60 s, H-97), the staging smoke and QA are the orchestrator's,
not this batch's.

## design-reviewer (~18:55 IST) — PASS, 0 BLOCK/HIGH, 4 MEDIUM, 4 LOW
Passes: no hex, text classes/Badge tones, hit-44, every state (empty / filtered-empty / failed / in progress / closed /
conflict `role=alert` + reload / moderator read-only), preview hidden from AT, no new motion (tab-switch dim on
`--dur-quiet`, reduced motion fine).
- MED D1 `BroadcastBanner.tsx:24-28` flat `border-line bg-surface rounded-md` (retired in PD-11), the only flat card on the dashboard → placed `Card`, keep role/testid; the preview reuses it (outerHTML test holds)
- MED D2 `admin/fraud/[id]/page.tsx:127-255` below lg the Actions card is ~1,100 px down at 320, behind the dock → one grid, mobile order evidence, actions, records, history; at lg actions in the right column across three rows (desktop unchanged)
- MED D3 `admin/content/page.tsx:46` one `max-w-3xl` column at 1440 (~400 px empty, page ~5,000 px) → sticky anchor list in a right column, or two columns at lg
- MED D4 `LabelList.tsx:78-103` keyboard focus lost: Remove unmounts the focused button; a move to the top/bottom disables the focused arrow → focus the next row's field (or Add), the other arrow at an end; polite live line
- LOW D5 `FraudBoard.tsx:199` full-width metal "Show flags" visible at 320 while filters are folded (same on ShopsBoard, audit page)
- LOW D6 `BroadcastBanner.tsx:25` `role="status"` on content present at load → `role="note"` or an `aside`
- LOW D7 E2E browsers en-US → "Date (UK)" and fraud date filters show mm/dd/yyyy → `locale: "en-GB"` (playwright config, lock-required)
- LOW D8 `fraud/view.ts:118-126` terminal outcomes use the neutral badge like "Confirmed" → a `closed` tone

## code-reviewer (~19:00 IST) — APPROVE WITH FIXES, 0 BLOCK/HIGH, 2 MEDIUM, 5 LOW
All P4-08/P4-09 criteria met except C-312 (staging, H-97).
- MED C1 device sweep can lose a rule 6b flag: `fraud-device-sweep.ts:81-84` counted 6b from `londonDayStart(now)` / `ukDayKey(now)`, not the signal's day (a run after midnight or a backlog > 500 → yesterday's 50th counted in today → no flag, never retried); `newDeviceSignals` pages by `first_seen_at DEFAULT now()` (transaction start), so a capture committing after the bookmark moved past it is skipped
- MED C2 a `fraud.flag` alert is lost for good when email stays down: `fraud-flags.ts:72` throws → retries → dead-letter; `unalertedFlags` read only by the producing job
- LOW C3 `content-settings.ts:88` `review_chips` cap 200 incl. retired, never pruned → after ~180 rewordings every save answers VALIDATION
- LOW C4 `fraud-device-sweep.ts:61-90` per-key + per-user queries (~1,000 per 5 min worst case) → batch with unnest / GROUP BY
- LOW C5 `FRAUD_LIMITS.deviceLookbackDays = 90` not pinned to the SQL 90-day interval in `shared_device_signals` → pg_proc source assertion
- LOW C6 `BroadcastComposer.tsx:212` preview `aria-hidden`: screen reader users can't check the preview
- LOW C7 `services/fraud-monitor.ts` `requireRole` twice (action + `onFlag`)

## Carried in: P4-09 security review L1–L4 (FOLLOWUPS, owner "P4-C close fix batch")
- L1 chip labels accept link-like text and bidi/control characters (they flow into Google review drafts)
- L2 the chip NUDGE list misses incentive words (COMPLIANCE §1)
- L3 category labels and banner template names have no control/bidi check
- L4 `testWorkerTransaction` not in ESLint's restricted imports like `testOwnerDb`

## Fixed in the batch (`wip/P4-C-close`, commit `774ffe35` after the rebase onto main `79456739`, was `5903317e`; test first for every logic fix)
| Finding | Fix | Tests |
|---|---|---|
| D1 | `BroadcastBanner` is the placed `Card` (`m-placed m-card`), testid kept | `broadcast-banner.test.tsx` "[P4-09] is a note with…" (class checks); composer outerHTML test unchanged and green |
| D6 (LOW, same lines) | `role="note"` (DECISIONS 12 Dec P4-C close 2) | same test; `broadcasts.spec.ts` dashboard banner `role` = note |
| C6 (LOW, same lines) | preview is `role="group"` labelled "How it looks on a shop's dashboard", no `aria-hidden`, no live region inside | `broadcast-composer.test.tsx` "[P4-09] the preview is the dashboard BroadcastBanner…" |
| D2 | one grid on `/admin/fraud/[id]`: evidence, actions, records, history; from lg the actions column `lg:col-start-2 lg:row-start-1 lg:row-span-3`, rows `auto auto 1fr`, `items-start` | `admin-fraud.spec.ts` `flagLayout` (320: actions between evidence and records; 1440: actions right of and level with the evidence, records under it) |
| D3 | two columns from xl, related cards paired, banner texts span both (DECISIONS P4-C close 1) | `admin-content.spec.ts` `cardColumns` (1440: categories ∥ chips, keywords ∥ phrases, banner spans; 320: one column in order) |
| D4 | `LabelList`: focus to the next row's field or Add after Remove; the same arrow after a move, the other one at an end; `aria-live="polite"` line | `content-editor-cards.test.tsx` "P4-C close: keyboard focus survives remove and move…", "…moving the last-but-one row to the end…" |
| C1 | `newDeviceSignals` reads only rows `first_seen_at < clock_timestamp() - 30 s` (`FRAUD_DEVICE_SETTLE_MS`); rule 6b per (user, signal's UK day) within that day's bounds (`signalsFirstSeenBetween`) | `fraud-device-sweep.test.ts` "P4-C close: a signal whose capture commits after a sweep moved on is still swept (30 s settle margin)", "…yesterday's 50th signal swept after midnight…" (both red on the old sweep) |
| C2 | `realertStaleFlags` in the device sweep: unstamped > 10 min, oldest first, ≤ 50 a run, failures logged not thrown; `realerted` in the sweep's audit counts | "P4-C close: the device sweep alerts a dead-lettered flag once, 10 minutes on…", "…batch-limited, oldest first, and a failed delivery doesn't fail the sweep" |
| L1 + L3 | `hasHiddenChar` (`broadcast-text.ts`) refused in chip labels, category labels, banner template names; `linkLike` refused in chip labels; editor field errors | `content-settings.test.ts` "security L1/L3…" (4 cases), "security L1: a chip label with a link…"; `content-editor-model.test.ts` "security L1–L3…" |
| L2 | NUDGE adds gold, point(s), bonus(es), offer(s), prize(s), win(s), discount(s), plays (whole words); one `CHIP_NUDGE_MESSAGE` | "security L2 (COMPLIANCE §1)…" (8 cases), "…only starts like an incentive word is allowed" (4 cases) |
| L4 | `testOwnerRule` also restricts `testWorkerTransaction` (`@/server/repos/_base`); lock `eslint.config.mjs` held by lane B | `eslint-scope-rules.test.ts` "P4-C close: keeps the test hooks' worker transaction…" (red on the old config) |

Also: `src/features/feedback/guard.test.ts` (P3-03 star-rating readers) drops `content-editor-model.ts` from its list, since the chip rule's words now live only in `content-settings.ts` (the first gate run caught it: unit 5081/1).

## To FOLLOWUPS (one line each, not fixed)
D5, D7, D8, C3, C5, C7 → `fu-B` idle batch; C4 → P5-11 (load run).

## Batch evidence
`pnpm gate:task P4-08 P4-09` on `0dedb057` (12 Dec 2026, 19:25 UTC, WSL2) → `[gate:task] PASS`: typecheck PASS ·
lint PASS · format:check PASS · test:titles:strict PASS · test-unit 5112/0/2/0 · test-int 7803/0/0/0 · db:release-check
PASS · production build PASS (.next-e2e) · check:bundle PASS · sast PASS · lint:sh PASS · e2e P4-08,P4-09 (Linux
Chromium) 33/0/0/0 · e2e perf 0/0/0/0 (no @perf spec carries these tags) · working tree unchanged PASS (pass/fail/skip/flaky).
Every fix-batch test above is in those counts and passed (read from `.artifacts/gate/test-unit.json` and
`test-int.json`: the 10 unit titles, 21 cases; the 4 `fraud-device-sweep` integration cases).

Task E2E (production build, chromium + pixel7 + desktop1440 in the Linux container): 33 passed, 0 failed, 0 flaky —
`admin-fraud.spec.ts` 21 (incl. `flagLayout` at 320 and 1440), `admin-content.spec.ts` 6 (incl. `cardColumns`),
`broadcasts.spec.ts` 6 (dashboard banner `role` = note). WebKit (webkit + iphone14) for these specs runs on CI on the push.

Files outside the claim's Areas that are part of this close (the fix batch needed them): `src/server/repos/fraud.ts`
(C1/C2 repo reads), `src/features/feedback/guard.test.ts` (P3-03 reader list), `tests/e2e/admin-fraud.spec.ts` (D2
layout check), and `scripts/eslint-scope-rules.test.ts` with `eslint.config.mjs` (L4; the `eslint.config.mjs` lock held
by lane B).
