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

## QA (00:xx IST 13 Dec) — qa-engineer, scoped, local production build, Chromium + WebKit
Screens: the P4-08 / P4-09 admin screens (`/admin/fraud` list and flag page, `/admin/content`, `/admin/broadcasts`).
Verdicts: fraud list PASS · fraud flag page FAIL → fixed (QA1) · content editor FAIL → fixed (QA1, QA2) · broadcasts
FAIL → fixed (QA1, QA3). axe: 0 violations across 22 states per browser.

Found, and fixed in this step (test first for each):
- **QA1 MAJOR a11y (WCAG 2.2 AA 2.4.11 Focus Not Obscured)**, admin shell below lg: at 320×844 keyboard focus landed on
  controls behind the fixed dock (fraud "Confirm, no action" 9/9 points covered in both browsers; content
  `content-categories-label` / `content-chips-label` in WebKit; broadcast Send now / Submit 6/9). Fix:
  `src/features/admin/admin-shell.css` (imported by `src/app/(admin)/layout.tsx`): below lg,
  `html:has([data-portal="admin"]) { scroll-padding-bottom: var(--bottom-bar-clear) }` (dock gap + height +
  `env(safe-area-inset-bottom)` + 12 px), scoped to the admin shell (no global CSS change; `Dock.tsx` untouched). Test:
  `expectTabFocusClearOfDock` (`tests/e2e/support/occlusion.ts`) tabs from the top to the control and asserts its rect
  doesn't intersect the dock's; E2E `[P4-08] … P4-C close QA (WCAG 2.4.11): at 320 the keyboard reaches 'Confirm, no
  action' clear of the dock` and `[P4-09] P4-C close QA (WCAG 2.4.11): at 320 the keyboard reaches the label fields
  clear of the dock` (Chromium project). Red check: with the rule overridden (`scroll-padding-bottom:0`) the fraud case
  fails (button 778–824 px vs dock 760–830 px); with it both pass. The content case passed in Chromium either way (the
  QA saw it in WebKit only). Shop and customer shells have the same gap: FOLLOWUPS "P4-C close QA1" (not fixed here).
- **QA2 MINOR data, content editor double submit**: a second Save/Enter after the first response but before
  `router.refresh` re-keyed the card posted again (2 toasts, 2 `content.setting_update` audit rows; a new chip resent
  without its id stored as `<slug>-2` with `<slug>` retired). Fix in the shared `useVersionedSave` (every card): a
  synchronous lock against same-tick double submits, and after a success the card stays "saving" (`aria-busy`) and
  refuses to send until the refreshed page passes a different version. Tests (`content-editor-cards.test.tsx`): `P4-C
  close QA: a second Save or Enter before the page's refresh lands sends nothing more (one POST, one toast)` (chips:
  double Enter in one tick, then Save + Enter after the response → 1 POST, 1 toast; after the refresh's new version a
  save sends again with base V2) and `P4-C close QA: a quick second Save after the first response sends nothing more`
  (categories). Both failed before the fix (4 POSTs / 2 POSTs).
- **QA3 MINOR UX, broadcasts at 320**: a refused draft left focus on Send now with the field errors off-screen. Fix:
  `BroadcastComposer` focuses the first field to fix (title, message, date or the checked When choice, banner days)
  after the render that shows the errors, for the form's own checks and the server's field errors. Test
  (`broadcast-composer.test.tsx`): `P4-C close QA: a refused draft moves focus to the first field to fix (not left on
  Send)` (title, then message, then the spring-forward date); failed before the fix.

NOT VERIFIED: real iOS Safari (emulated WebKit only); the 5-waiting cap and 10-a-day broadcast limits through the UI
(integration tests only); session expiry mid-action on these screens.

QA fix batch gate: `pnpm gate:task P4-08 P4-09` (13 Dec, WSL, load average ~7, 12 clock jumps in `dmesg`) twice
FAIL at `test:int` only, on unrelated timing tests of the KNOWN_ISSUES load family (first run 7802/1 `announcements`
[P3-08] 57014; second 7801/2 `offers.authz` [P3-05] + `demo-seed` [P3-14]); every one passes alone (32/32, 93/93,
38/38). Both runs: typecheck, lint, format:check, test:titles:strict PASS, test-unit 5115/0/2/0. The new E2E ran on the
production build before the gate (`pnpm e2e --project=chromium -g "WCAG 2.4.11"`: 2/0). Third run, on the
committed `cca15d8b` (13 Dec, ~02:50 IST) → `[gate:task] PASS`: typecheck PASS · lint PASS · format:check PASS ·
test:titles:strict PASS · test-unit 5115/0/2/0 · test-int 7803/0/0/0 · db:release-check PASS · production build PASS
(.next-e2e) · check:bundle PASS · sast PASS · lint:sh PASS · e2e P4-08,P4-09 (Linux Chromium) 35/0/4/0 (the 2 new
focus tests run on the chromium project; the 4 skips are those two on pixel7 and desktop1440) · e2e perf 0/0/0/0 ·
working tree unchanged PASS. CI on `cca15d8b`: run 49025170661.

## C-312 — flag latency on staging (13 Dec 2026, lane B)
- **Run 1** (12:10 IST, staging `a32de57b`, right after `moz-seed-reset` (journal `seed-reset staging: done`), inside a
  staging freeze): `node cli/fraud-latency.mjs --make-awards 20` → 20/20 made, **p50 57.8 s, p95 78.6 s, max 79.4 s,
  FAIL** (exit 1).
- **Diagnosis** (read-only on the host): outbox rows dispatched within ~2 s; checks finished in lockstep batches of 4
  (the fraud queue's concurrency) every ~13 s. A 4-award run (16.6/17.1 s) sampled with `pg_stat_activity`: each job's
  first statement (`readAwardParties`, `moz_app`) active ~12 s on CPU. `EXPLAIN ANALYZE` of it as `moz_app` with the
  shop's settings: 3,292 ms, `Seq Scan on ledger_entries` (300,409 rows removed by the policy filter); as the owner
  (no RLS) 0.1 ms. Cause: the join key `pr.id::text || ':earn'` isn't leakproof, so it can't be pushed into the
  policy-guarded scan (KI-358). The P4-08 scale test missed it because it EXPLAINed on the owner connection.
- **Fix**: the key is built in the app (`${ids.requestId}:earn`); the same plan on staging data as `moz_app`: Index
  Cond on `ledger_entries_idempotency_key_uq`, **2.4 ms**. Tests: `fraud-award-check.test.ts` "[P4-08] C-312: every
  statement of the check uses an index under its own role and RLS, never a ledger scan" (failed before the fix on the
  whole-index walk of the ledger, passes after; 15/15); `fraud-rules.scale.test.ts` now EXPLAINs under each
  statement's role and RLS settings (`tests/support/explain.ts`) and rejects unkeyed reads of the grown tables:
  PASS at 50k and 500k (140 s); with the fix reverted it FAILS (`Seq Scan on ledger_entries`, cost 460,288).
- **Review** (code-reviewer, 13 Dec ~13:20 IST): APPROVE WITH FIXES, 0 BLOCK/HIGH. MED 1 `unkeyedScans` had no negative
  fixtures → moved to `tests/support/plan-scan.ts` + `plan-scan.test.ts` (7 cases: seq scan, index walk with only a
  Filter, index-only and bitmap scans without a cond, keyed child not credited to its parent; keyed shapes, InitPlan,
  partitions and index names pass); with the cond check broken 2 of them fail. MED 2 `explainAs` now throws for an app
  statement without recorded RLS settings. L1 (on a changed line) key lower-cased + test (fails without it); L3 the
  integration test pins `ledger_entries_idempotency_key_uq`; L2/L4/L3-note → FOLLOWUPS; L5 noted in the doc comment.
- **Run 2** (13 Dec 14:36 IST, staging image `fdf9e1ff` = merge `43325fb1` + progress, Deploy 49090025657 green, after
  `moz-seed-reset` (`seed-reset staging: done`), inside a staging freeze): `node cli/fraud-latency.mjs --make-awards 20`
  → 20/20 made, **p50 3.4 s, p95 4.1 s, max 4.2 s, PASS** (exit 0). C-312 closed.

## Sentry + staging screens (H-98, 13 Dec 2026 ~18:12 IST, Badshah)
- Sentry, project moz-rewards, environment **staging**, last 24 h (from 12 Dec 18:12 IST, covering the whole P4-C window from 12 Dec 18:35 IST; releases up to `fdf9e1ff`), `is:unresolved`: **no issues**. All Envs / 7 d showed only the known "(Private) storage is not configured" worker class (MOZREWARDS-F/M/N/P/Q/R, staging before H-08b's R2 storage; triaged as F in H-76) and `shop_receipt_counters` G (5 d ago), all last seen before the window. No code change.
- Staging screens `/admin/content`, `/admin/broadcasts`, a shop `/dashboard`: "screens fine" (human).
- **P4-C close: every check met; closed 13 Dec 2026.**
