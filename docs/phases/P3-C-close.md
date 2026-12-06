# P3-C close — findings and status

Sub-phase close of P3-C (P3-07, P3-08), lane A. Branch `wip/P3-C-close`, claim on main f1cae81a.
Reviews (6 Dec 2026, on origin/main c74e9e4d): code review (code-reviewer, P3-07 + P3-08 commits cef5bf26…8255eb7c):
**APPROVE WITH FIXES**, 0 BLOCK/HIGH, 3 MEDIUM, 10 LOW; code-review done 8255eb7c. Security review (security-reviewer,
P3-08 commits 0620a3cd…8255eb7c; P3-07 was reviewed at task level): **PASS WITH FIXES**, 0 BLOCK/HIGH, 2 MEDIUM, 4 LOW;
security-reviewed 8255eb7c. Design review (design-reviewer, 9893e092, 4911ba08, f32f209b): **pass with fixes**, 0
BLOCK/HIGH, 5 MEDIUM, 9 LOW; no motion added.

Status: **DONE** = fixed on `wip/P3-C-close` (SHA), lands with the fix batch. **OPEN** = still to do in this close.
**DECISION** = waits for the human. **FOLLOWUPS** = a LOW, written to `progress/FOLLOWUPS.md` in the close's progress
commit (not fixed, unless the line is already being changed).

## Incoming CARRIED

| ID | Finding | Status |
|---|---|---|
| C-301 | `offers_guard`: a backdated `ended_at`/`removed_at` let the retention purge delete claims early; moz_worker could write offers | DONE (migration 0103, `offers.test.ts` "[P2-13] C-301", DECISIONS 6 Dec "C-301") |

## Code review — MEDIUM

| ID | Task | Finding | Fix asked | Status |
|---|---|---|---|---|
| M1 | P3-08 | `repos/offer-notices.ts:73-96` (from `endOfferEarly` services/offers.ts:359, `moveOfferNotice` services/offer-notices.ts:82): End early / a moved start at the notice's send moment deletes the slot while the worker holds the notice row; after the worker commits `sending` the notice delete matches nothing and the deferred `shop_notices_offer_release` raises → owner's action 500s. | Lock `offer_notices` row `FOR UPDATE` first; delete slot + notice only if still `scheduled`. Concurrency test. | DONE 68471b29 (one CTE statement; int test green locally) |
| M2 | P3-08 | `jobs/handlers.ts:206-215`, `services/announcements.ts:331`, `services/offer-notices.ts:199`: the minute sweep sends due rows in sequence with no per-item isolation; one throwing announcement blocks every later announcement and all offer notices (ENGINEERING §5 poison isolation). | Catch per id (log + Sentry, count); `not_sent` after N failures or skip; run the offer-notice loop even when the announcement loop fails. Test. | DONE (skip + log + Sentry + `failed` count; `sweepNotices` in services/notice-sweep.ts, unit test; no `not_sent` after N, which needs a failure-count column) |
| M3 | P3-08 | `services/offer-notices.ts:115-210` vs `services/announcements.ts:230-345`: paged send loop + due sweep duplicated (race-critical copies); `planOfferNotice` (47-75) repeats `takeNoticeSlot`'s lock and window read. | One `sendInPages` helper + one sweep helper; `takeNoticeSlot` returns `{ok:false, freesAt}`, `planOfferNotice` uses it. | FIXED: the due sweep is one helper (`sweepNotices`, M2); the paged loop is `sendInPages` + `pageProgress` (`notice-sweep.ts`); `takeNoticeSlot` returns `{ok:false, freesAt}` and `planOfferNotice` uses it (row out again on a full cap) |

## Security review — MEDIUM

| ID | Finding | Fix asked | Status |
|---|---|---|---|
| S1 | `0101` `announcements_guard` and `0102` `offer_notices_guard` INSERT branches don't bound `send_at`: a moz_app insert with a past `send_at` counts in a closed window and is sent at once (past the 2-per-week cap "whatever the caller"); 30-day limit app-only. | moz_app inserts: `send_at` between `now() - 2 min` and `now() + 30 days` (offer notices: the offer's start or now). Integration test. | DONE a96f1027 (migration 0104: floor only, `send_at` ≥ now() − 2 min; ceiling stays app-side, DECISIONS 6 Dec "P3-C close S1"; int test green locally) |
| S2 | `services/announcements.ts:247`: an unlinked announcement ("2-for-1 pints tonight") reaches declared 13–17 members (COMPLIANCE §7 hides age-restricted offers from them); no admin takedown of an announcement (COMPLIANCE §6 covers offers only). | "18+ only" switch on announcements and/or prohibited-keyword check on the text; DECISIONS. | DONE (human chose the switch, 6 Dec): migration 0105 `adults_only`, composer switch, history "18+ only", send + push dispatch; int tests green locally, E2E change NOT YET RUN; admin takedown → FOLLOWUPS (P5) |

## Design review — MEDIUM

| ID | Finding | Fix asked | Status |
|---|---|---|---|
| D1 | `InboxView.tsx:238-243`: on phones a row always navigates to `item.path`; an unlinked announcement goes to `/shops/:id`, the fallback back to `/notifications`; the 300-char body is clamped to 2 lines → a long message is never readable on mobile. | On mobile open `inboxHref({filter,id})` (detail renders `order-first` with its Open button), at least when `path` is the inbox or a shop page. | FIXED, narrowed: on phones a shop's announcement, or a row whose path is the inbox, opens in the inbox detail (`opensInInbox`); other rows (e.g. Points added → shop) still go to their page |
| D2 | `InboxView.tsx:141-149`: "Mark all read" ghost button with a leading icon; `.m-btn-ghost` expects a trailing arrow (underline stops 22px short, icon slides into the label). | Drop the icon or put it after the label. | DONE (icon dropped) |
| D3 | `notifications/settings/page.tsx:27`: desktop is the mobile single `max-w-2xl` column. | `lg`: two columns ("On this device" + "In the app" / "Kinds of offers" + "Your shops") in `max-w-5xl`. | FIXED: `lg` two columns in `max-w-5xl` (device: push + In the app · offers: kinds + shops); one DOM order on every width, so phones now show In the app second (E2E "D3", shots 320/390/1440) |
| D4 | `InboxView.tsx:242, 299-341`: opening a row in the desktop panel leaves focus on the list, nothing announced. | Detail `<h2>` `tabIndex={-1}`, focus on `selected.id` change after a click (not first load). | FIXED: detail `<h2 tabIndex={-1}>` focused after a click (phone in-place too), not on a first load |
| D5 | `dashboard/announcements/page.tsx:63`: at 1440 the composer gets the narrow column (2fr vs 3fr). | `lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]` (or phone preview beside the form, d17). | DONE (3fr/2fr) |

## QA (qa-engineer, 6 Dec, production build, Chromium + WebKit 320/390/1440 + iPhone 14; screenshots `.artifacts/screens/P3-C-close/`)

| ID | Sev | Finding | Fix asked | Status |
|---|---|---|---|---|
| Q1 | MAJOR | Desktop (md+) shows no unread count anywhere: the Wallet bell is `md:hidden` and `features/portal/shell/CustomerRail.tsx` never renders `NavCount`, though `server/portal/shell.ts` computes `counts["/notifications"]` (shots `wallet-99plus-1440--chromium.png`). | Render `<NavCount n={chrome.counts[r.path]} path={r.path} />` on CustomerRail items as SideNav does; E2E at 1440. | FIXED (rail `NavCount` on the icon corner; E2E "Q1/Q2" at 1440) |
| Q2 | MAJOR | Wallet bell badge fails AA: white 10px/800 on `--ember` ≈ 2.6:1 (axe serious, `i[data-testid="wallet-bell-badge"]`); `.m-bell i` (`src/styles/molten.css:3296`) copies the reference's `#fff`; `.m-nav-count` already uses obsidian (DECISIONS 26 Nov). C-87 test ends at count 0. | Obsidian text as `.m-nav-count` (molten.css is LOCK_REQUIRED: `pnpm parallel lock src/styles/molten.css`); axe check with a count > 0; DECISIONS line (deviation from the reference). | FIXED (obsidian figures; axe on the bell with 3 unread; DECISIONS 6 Dec "Q1/Q2") |
| Q3 | MINOR | 320: an 80-char shop name squeezes the row title into ~100px beside the time, 9 lines, mid-word breaks (`[overflow-wrap:anywhere]`). | `break-word` + line-clamp, or time under the title below `sm`. | FIXED: below `sm` the time goes under the title; title `break-word` + `line-clamp-3` (shot inbox-long-name-320) |
| Q4 | MINOR | Opening a row offline clears its dot silently (optimistic `markRead` in `InboxView.tsx`, no revert); dot returns on reload. | Revert / keep the dot when `withNetworkGuard` fails. | FIXED: a failed mark-read gives the dot back (E2E aborts the action) |
| Q5 | MINOR | Stale Cancel in a second tab: correct refusal toast, but the row stays "Scheduled" and quota unchanged. | `router.refresh()` after a refused cancel; wording "This one was already cancelled." | FOLLOWUPS (moved 6 Dec) |
| Q6 | MINOR | At "0 of 2 left" Send now is still offered; refused only on submit. | Note or disable Send now at 0 left. | FOLLOWUPS (moved 6 Dec) |
| QN | NOT VERIFIED | iOS Add-to-Home-Screen guide and push explainer: the local E2E build has no `NEXT_PUBLIC_VAPID_PUBLIC_KEY` (`readPushState` → "unsupported" before the iOS check; KI-218). | Re-check with a VAPID pair in the shell (KI-218), or on staging with H-67. | OPEN |

## LOW → FOLLOWUPS (moved 6 Dec, owners P3-09 / P3-14)

Code: L4 `notification-inbox.ts:4` imports the cursor codec from `features/requests/tabs` (ENGINEERING §3; move to `src/lib`) · L5 `offer-notices.ts:182` `sendShopOfferNotice` takes a tx + `FOR UPDATE` only to read `shopId` · L6 `integrations/push/index.ts:73,91` `as unknown as RequestOptions`; VAPID JWT + TLS per send (cache per origin) · L7 `repos/notifications.ts:217` `countOwnUnreadByType` uncapped group-by per page render (partial index `WHERE read_at IS NULL` or cap 100) · L8 `announcements.test.ts:592` C-141 asserts `fakePushSink` empty but no push job runs (vacuous) · L9 `announcements.test.ts:633` title says "opting out or muting", only muting tested · L10 `announcements.ts:258-290` a `sending` row of a shop that closes mid-send walks every page writing nothing (mark `sent` early) · L11 `ops/sweeps.ts:102`, `jobs/scheduler.ts:72` P3-08 entries split the P3-06 `offer-reminders` doc comments · L12 `push-subscriptions.ts:38,54-60` `moved` dead field · L13 `announcements.ts:149` cancel allowed once `sendAt <= now` before the sweep (refuse, CONFLICT `alreadySent`; = security L6).
Security: L3 `features/announcements/input.ts:12-17` no raw `.max()` before the code-point refine; bidi/control chars stored and shown in the inbox · L4 `push-dispatch.ts:128` `announcementContentById` doesn't check `a.shop_id` against the row's shop · L5 staff with `can_manage_offers` spend the owner's 2 weekly notices via offer notify; the quota line doesn't say who used a slot.
Design: D6 inbox rows repeat the shop name; titles Manrope vs Fraunces in m13/d13 · D7 `lib/announcements.ts:109-112` `formatDayTime` drops the year (history ambiguous across years) · D8 `InboxView.tsx:234` `rounded-[18px]`, `rounded-2xl/xl` in `AnnouncementComposer.tsx:195,200`, `announcements/page.tsx:57,123` (radius tokens) · D9 (FIXED with D4) `InboxView.tsx:318` detail title lacks `[overflow-wrap:anywhere]` · D10 `InboxView.tsx:151-158` settings link not `.m-ico-btn` · D11 `InboxView.tsx:172-186` filter chips lack the `GROUP_ICON` icons · D12 `announcements/page.tsx:122-125` empty history not `EmptyState` · D13 Playwright evidence runs en-US (set `locale: "en-GB"`, `timezoneId: "Europe/London"`) · D14 P3-07 evidence lacks 320 shots of explainer/settings, WebKit shots, iOS needs-install state.

## Still to do in this close

QA done (above); main CI + staging deploy + smoke inside `pnpm parallel staging freeze`, Sentry, seed a notice for H-67, H-65 smoke, fix batch (M1–M3, S1, D1–D5, S2 per the human's answer) in one commit + one gate run, land via the slot.
