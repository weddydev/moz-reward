# P3-D close — findings and status

Sub-phase close of P3-D (P3-09, P3-10, P3-11, P3-12, P3-13 + the one-click unsubscribe for the weekly owner email),
lane A. Branch `wip/P3-D-close` (stacked on `wip/weekly-unsubscribe` `5b6c2c0f` until that lands), claim on main
`e4202a68`. P3-10 and P3-13 were reviewed at the P3-C close (`code-review done 8255eb7c`); this close reviews
`e22a78c6..5b6c2c0f`: 864eb252 (P3-C close fix batch), 8be78d37 (P3-09), 915c324f (P3-11), 1364880e (P3-12),
dd8c4f8b + e9083fac (lane A FOLLOWUPS batches 7 Dec), c92f453c, c77dd193, and `wip/weekly-unsubscribe` (security-reviewed
at task level, APPROVE).

Reviews (7 Dec 2026): code review (code-reviewer, `e22a78c6..5b6c2c0f`): **APPROVE WITH FIXES**, 0 BLOCK/HIGH,
3 MEDIUM, 9 LOW; acceptance of P3-09, P3-11 met, P3-12 met but M2, unsubscribe AC1–AC4 met (AC6 staging NOT VERIFIED,
FOLLOWUPS [P3-14]); code-review done 5b6c2c0f. Security review (security-reviewer, `e22a78c6..08771886`, unsubscribe
excluded as reviewed at task level): **APPROVE WITH CHANGES**, 0 BLOCK/HIGH, 1 MEDIUM, 6 LOW; security-reviewed
08771886. Design review (design-reviewer, existing screenshots P3-09/P3-11/P3-12 + code): **PASS WITH FIXES**, 0 HIGH,
5 MEDIUM, 8 LOW; no motion added.

Status: **DONE** = fixed on `wip/P3-D-close` (SHA), lands with the fix batch. **OPEN** = still to do in this close.
**DECISION** = waits for the human. **FOLLOWUPS** = a LOW, written to `progress/FOLLOWUPS.md` in the close's progress
commit (not fixed, unless the line is already being changed).

## FOLLOWUPS tagged [P3-D close]

| ID | Finding | Status |
|---|---|---|
| F1 | Security review LOW 4 (unsubscribe): `no-restricted-imports` matched only the `@/server/authz/scope` specifier; a relative `../authz/scope` or a dynamic `import()` dodged every scope rule | DONE (relative-path pattern in every import block, dynamic-import ban in `scopeCastRules`; `scripts/eslint-scope-rules.test.ts` "[P3-D close]", red before, 11/11 green; whole-repo ESLint clean) |
| F2 | Confirmed flake `motion.spec.ts:432` [P0-10] second slide keeps the page from widening (webkit): a one-off read of the clip right after `settled()`, which can pass in the frame before the second slide starts | DONE (clip end state polled, 15 s; a clip left on for good still fails) — CI WebKit to confirm |
| F3 | Confirmed flake `admin-shops.spec.ts:123` [P2-12] view as shop read-only (iphone14): `pageerror: …/dashboard/kit due to access control checks` = KitBoard's `prepareKitAction` poll cut off by the next `goto` (KI-64 family) | DONE (guard's WebKit allowlist + KI-64 note) — CI WebKit to confirm |
| F4 | Confirmed flake `motion-primitives.spec.ts:280` [P0-10] AC5 reduced motion ≤ 150 ms (iphone14): `clickAndRead` read the stagger demo's old items when React committed late (0 animations) | DONE (new elements only + MutationObserver; KI-222) — CI WebKit to confirm |
| F5 | Found in the close gate: share-cards E2E 500 after any upload spec in the same server (`next/og` uses sharp; the test upload endpoints load `process.ts`, whose libvips block list is process-wide) | DONE (`src/server/testing/image-pipeline.ts` + unit test; requests + share-cards on one worker 17/17; KI-224) |

## Code review — MEDIUM

| ID | Task | Finding | Fix asked | Status |
|---|---|---|---|---|
| M1 | P3-12 | `services/weekly-owner-email-job.ts:114-144`: read `sent_at IS NULL` → send → stamp, no claim: a stalled-job redelivery during a send, or a failed stamp after the provider accepted, mails the owner twice (ENGINEERING §5) | Claim (lease) before the send, and/or a provider idempotency key `weekly:<shop>:<user>:<week>`; integration test: two concurrent sends → one mail | DONE (`claimed_at` lease, migration 0114; claim/release in repo + service; `weekly-owner-email.test.ts` three "[P3-D close M1]" tests, overlap + crashed claim red before; 18/18) |
| M2 | P3-12 | `server/db/demo-seed.ts:711-739`: the demo recap is fixed numbers with no visits last month, so Me's recap contradicts the demo ledger; AC "reconciles with the ledger (seed data)" only holds on fixtures; `favouriteShopName` uses `shops.name`, not the trading name | Seed last month's earns for the demo customer and produce the recap with `runMonthlyRecap(...)`; extend `demo-seed.test.ts` to reconcile | DONE (seed writes 6 last-month earns at Brew & Bloom, opening reduced by 180, recap via `buildRecap` only in the run that writes them; `demo-seed.test.ts` reconciles against the ledger, red before; demo-seed + integrity 36/36; demo recap now 0 ingots) |
| M3 | P3-09 | `services/happy-hour-notices.ts:63-64,90-120`: a start notice is planned whenever a window is running with no notice, so a late sweep or a window saved mid-way sends "Happy hour started" with minutes left and spends one of the shop's 2-per-7-days slots | Plan only within a grace after the start; past it record a skip, no slot; test: sweep 30 min late → no notice, no slot | DONE (`startNoticeInTime`: first half of the window; `happy-hour-notices.test.ts` "[P3-D close M3]", red before; 38/38 with happy-hour.test) |

## Security review — MEDIUM

| ID | Task | Finding | Fix asked | Status |
|---|---|---|---|---|
| S1 | P3-12 | `authz/scope.ts:100-105`: `ownerScopeForJob` is a mint in all but name; no lint rule bans its import and it never reads its `SystemScope` argument, so `ownerScopeForJob({} as never, …)` in web code would pass ESLint and hand a request an owner scope | Restricted import lifted only for `services/weekly-owner-email-job.ts`; runtime `kind === "system"` check; lint fixture test | DONE (rule + block in eslint.config.mjs; throw in scope.ts; `scope.test.ts` + `eslint-scope-rules.test.ts` "[P3-D close] … S1", red before) |

## Design review — MEDIUM

| ID | Task | Finding | Fix asked | Status |
|---|---|---|---|---|
| D1 | P3-12 | `features/me/RecapCard.tsx:36`: in `flex-col-reverse` a wrapped label ("gold earned") lifts its number above its neighbours at 320 (`me-recap-320--webkit.png`) | `justify-end` on that div so numbers line up at the top | DONE (`justify-end`; screenshot to check) |
| D2 | P3-12 | `server/share-cards/render.tsx:82-83`: the share-card ingot is drawn upside down (front face narrows downwards; the app's Ingot widens to the base) | Redraw: narrow top face, front widening to the base, matching the in-app Ingot | DONE (in-app Ingot's TOP_FACE + MOULD scaled; screenshot to check) |
| D3 | P3-09 | `features/loyalty/HappyHourEditor.tsx:212`: "Gold multiplier" is only an `aria-label` (owners see a bare "1.5× 2× 3×"); at 320 the delete IconButton sits alone on its own row | Visible caption via `labelledBy`; delete button in one row with the control | DONE (visible caption like BannerBuilder; delete beside the control; screenshot to check) |
| D4 | unsubscribe | Done card still shows the intro question (`app/(public)/email/weekly-unsubscribe/page.tsx:35`, `features/email-unsubscribe/WeeklyUnsubscribeForm.tsx:32`) | Intro only while not done, or a "Weekly email stopped" heading once done | DONE (intro in the form, gone once answered; `weekly-unsubscribe.spec` asserts it) |
| D5 | P3-09/P3-13 | `features/offers-feed/FeedCard.tsx:57,62`, `OfferBody.tsx:63,70`: "Featured" uses `tone="happy-hour"`, identical to "Happy hour now" side by side | `tone="featured"` (DESIGN §6) | DONE (`tone="featured"`) |

## Design review — LOW (→ FOLLOWUPS)

- Recap share-card tiles (`render.tsx:108-118`): a shrunk number puts its label ~20px higher; fixed-height line box or baseline align.
- Invite card (`InviteCard.tsx:143`): empty status `<p>` adds 16px under the buttons; `empty:mt-0` like ShareCardButton.
- Referral hint (`ReferralSettings.tsx`): "1–1000" → "1–1,000".
- Share-card IngotArt gradient stops (`render.tsx:71-84`) are hex with no drift test; take from tokens or test them.
- Screenshot locale (`playwright.config.ts`): no `locale: "en-GB"`, so time inputs show "03:00 PM".
- "Add a window" (`HappyHourEditor.tsx:226`) fires the celebration burst; `celebrate={false}`.
- Me placeholder "Nothing here yet" under a filled recap reads as a contradiction; replace when Me's next section lands.
- Happy-hour badge pops in/out at window edges; optional quiet-tier fade.
- Not verified (no screenshots): wallet card badge at 320, Overview "On now", Scan "Happy hour now · 2×".

## Code review — LOW (→ FOLLOWUPS unless the line is being changed)

- L1 `repos/shop-settings.ts:168`: unsubscribe confirm page shows `shops.name`, the email the trading name; same coalesce.
- L2 `proxy.ts:151`: `isWeeklyUnsubscribePath(pathname)` checks the raw path; use the decoded `routed` (page metadata mitigates).
- L3 `emails/templates/weekly-owner.tsx:72,76,91`: dashboard links don't select the shop (owner of two shops).
- L4 `emails/send.ts:34-46`: pace / 70% checks read then act; deferred mails can overshoot by the worker concurrency.
- L5 `repos/happy-hour-notices.ts:19-41`: every minute each running-window shop takes the lock just to find its notice; filter in the SELECT.
- L6 `drizzle/0103_p3_c_offers_end_guard.sql`: `greatest(NEW.ended_at, now())` unbounded; cap at `now() + 1 day`.
- L7 `share-card-route.ts` + `ShareCardButton.tsx:77-79`: hover prefetch renders on the web process; warm on focus/pointerdown only.
- L8 `services/happy-hour-notices.ts:167`: `as 150 | 200 | 300` cast; narrow with `HAPPY_HOUR_PERCENTS.includes`.
- L9 `repos/recaps.ts:31-50` vs `116-145`: a customer erased between candidate read and insert still gets a recap; re-check `erased_at` in the INSERT … SELECT.

## Security review — LOW (→ FOLLOWUPS unless the line is being changed)

- L1 weekly email KPI read: owner demoted to staff mid-run gets aggregate KPIs once (DB checks "active staff"); accept or re-check the role inside the KPI transaction.
- L2 weekly email at-least-once (provider send vs stamp not atomic): provider idempotency key (overlaps code M1).
- L3 `saveReferralSettingsAction`: `bonusGold` → `z.number().int().min(1).max(1000).nullable()` (SECURITY §4).
- L4 share-card limits fail open on Redis down and renders are CPU-heavy: fail closed or cap concurrent renders.
- L5 referral reversal keeps both bonus rows (DECISIONS 4 Dec, flagged only): confirm the accepted risk in the fraud runbook.
- L6 `recapCandidates` / `memberAcceptsMarketing` don't exclude `users.blocked_at`.

## QA (qa-engineer, 7 Dec, production build on e17120f0, Chromium + WebKit 320/390/1440 + iPhone 14; 77 loads, axe 0 serious/critical; screenshots `.artifacts/screens/P3-D-close/`)

| ID | Sev | Finding | Status |
|---|---|---|---|
| Q1 | MAJOR | A Settings tab opened before a one-click unsubscribe turned the weekly email back on when another switch was saved (the card sent all four switches from mount-time state) | DONE (the card sends only changed switches, `changedNotifications`; the action takes any subset, refuses none; the service writes only the given columns, refuses an empty save; `notification-changes.test.ts` red before, `shop-settings.test.ts` "[P3-12] … Q1"; settings + authz + plan-guard 212/212) |
| Q2 | MAJOR | Wallet "Happy hour now" badge hidden under the next stacked card on phones | DONE (`ShopCard` `flag` slot in the top strip; `happy-hour.spec` seeds a second card and hit-tests the badge centre, red before, green chromium + pixel7 + desktop1440; the shop name now truncates sooner beside the badge → FOLLOWUPS) |
| Q3–Q11 | MINOR | Session expiry dead end (no Sign in link) and misleading share-card 401 text; referral settings no stale check; unbroken long name overflows the recap card; unsubscribe page after Done asks again; demo `joined_at` after the recap month; "More from" cards lack the badge, "Happy hour now" beside "Closed"; SSE 429 after quick reloads (P1-10); "Add a window" burst; Add a window when every day has one | FOLLOWUPS |

## Security re-review of the fix range (security-reviewer, 7a: `7224dbe8..a6447a5a`)

**APPROVE WITH CHANGES**, 0 BLOCK/HIGH/MEDIUM, 5 LOW; security-reviewed a6447a5a. F-1 (`.js` / `..` spellings of the scope path and a `.js` dynamic import dodged the rules) and F-3 (the unsubscribe-token block lacked the dynamic-import ban): DONE (one pattern for every spelling but the exact alias; selector widened; tests red before, 14/14). F-2 (`systemScope` through the `@/server/authz` barrel had no rule): DONE for the lint (barrel rule beside the scope module's; test). F-2 runtime half, F-4, F-5 → FOLLOWUPS.
