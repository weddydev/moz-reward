# P5-B close — review findings and the fix batch (14 Dec 2026, lane B)

Scope: P5-05 (Legal pages and cookie notice) and P5-06 (Compliance audit), 27 commits picked by task ID, none
reviewed at task level (neither is on the security-relevant list). Base `05fc8b67`. No Molten reference for these
screens: consistency with Molten.

## code-reviewer — CHANGES REQUIRED, 1 HIGH, 2 MEDIUM, 5 LOW
Ran 14 unit/static files (76 tests) green. All P5-05 criteria met except the opt-out (H1); P5-06 criteria 1–2 partial (M2, M3).
- **HIGH H1** `CookieNotice.tsx` "No thanks" in Cookie settings only rewrote the cookie: the loaded Umami tracker kept
  counting client-side navigations until a full reload (PECR / UK GDPR; report row 3-11 cited a test that couldn't
  see it). **Fixed:** `localStorage["umami.disabled"]` set on "No thanks", cleared on "Allow"; reload fallback when
  storage refuses with the tracker running. Unit tests red on the old component (3 fail), green after; new E2E
  "opt-out takes effect in the same visit" with a stub that sends on `history.pushState` like Umami.
- **MED M2** `review-incentive.test.ts` chose reward code by filename only (missed `jobs/game-reward.ts`,
  happy-hour notices, redeem attempts) and ignored raw SQL. **Fixed:** reward side = named or writes a reward table
  (Drizzle or raw SQL); raw-SQL feedback reads on the reward side and raw-SQL reward writes on the feedback side are
  crossings; four new seeded red cases. Three real crossings found and named (demo seed; private-offer moderation flag,
  row 1-05; 24-month retention sweep): none is an incentive.
- **MED M3** `compliance-report.test.ts` accepted any Open row. **Fixed:** Open needs `Open — P5-nn` and a `C-nnn` or
  the task's criterion; red cases added. All 8 Open rows already comply.
- LOW: insert-policy comment (fixed, `applications.ts:33`); `/join` stale page `termsVersion` (FOLLOWUPS); "v0" never
  shown (FOLLOWUPS); focus after a reopened choice (fixed: back to Cookie settings, unit test); free-to-play migration
  scan (FOLLOWUPS).

## security-reviewer — PASS WITH FIXES, 0 BLOCK/HIGH, 1 MEDIUM, 7 LOW
Clean: fixed-slug legal routes (`Object.hasOwn` registry), server-owned Shop Terms version (strict Zod, DB CHECK),
expand-only 0137 with RLS, Game Rules guard in a transaction with `requireShopRole`, Umami only on `granted` v2,
explicit cookie attributes, 18+ count nulled for shops, no secrets (gitleaks), P5-06 tests proven red first.
- MED 1 = code-review H1 (fixed above).
- LOW 2 Game Rules guard blocks switching rewards on, not paying them once on (FOLLOWUPS → P5-07).
- LOW 3 comment (fixed). LOW 4–8 static test blind spots (FOLLOWUPS → P5-10; raw SQL in the incentive test fixed by M2).

## design-reviewer — PASS WITH FIXES, 0 BLOCK/HIGH, 3 MEDIUM, 3 LOW
From code (no P5-05 shots in this checkout). Tokens, type scale, no new motion, focus ring, hit areas, 320 wrap OK.
- **MED D1** cookie notice ~290 px (about 40%) of a 320×720 screen, with the page end unreachable behind it. **Fixed:**
  copy cut to the same three disclosures (consent stays v2, DECISIONS 14 Dec), plus a spacer the notice's height
  while it shows; E2E "at 320 the open notice never hides the end of the page".
- **MED D2** desktop Game Rules icon level with the title? Checked against the 1440 shot (see QA).
- **MED D3** `/join` Shop Terms and Privacy links ~21 px tall. **Fixed:** `hit-44 inline-flex min-h-10`, row gap 3.
- LOW L1–L3 (focus ring on the reopened panel, icon styling, inline link hit area) → FOLLOWUPS (P5-09).

## qa-engineer (exploratory, on `05fc8b67`, before the batch) — 2 major, 7 minor
Production build, Chromium (320, 390, 1440) + WebKit (320, 390, 1440); 170 shots in `.artifacts/screens/P5-B-close/`.
Clean: 7 pages + `/terms`, `/terms/shop`, `/privacy` (200, H1, marker, canonical, axe 0, no sideways scroll), 404s
(`/legal/unknown`, `%2e%2e%2f`, `/legal/constructor`, 3,000-char slug), keyboard order and rings, opt-out on the next
full load, slow 3G (CLS 0), JS off renders, `/join` links, Game Rules links 44×44, console/network clean.
- **Major 1** notice covers the page end until a choice (JS off: forever). **Fixed:** the reserve (D1) plus a fixed
  fallback height (`h-80 sm:h-48`) in the server HTML, before hydration and without JS.
- **Major 2** = code-review H1 (fixed).
- Minor 3 double tap on "No thanks" fell through to Cookie settings: fixed by the reserve. Minor 4 consent buttons
  fired the coin burst: `celebrate={false}`. Minor 5 focus after a choice: fixed (H1 batch). Minor 6 Esc on the
  reopened notice: closes it, keeps the choice, focus back (unit). Minor 7 another tab's choice: re-read on `focus` /
  `visibilitychange` (unit). Minor 8 leaderboard empty state had no Game Rules link: added (E2E). Minor 9 JS-off
  notice ~60 px of empty space round its line → FOLLOWUPS.

## Staging smoke (14 Dec, H-120 login, staging frozen 95b6907 → open d17438f)
Deploy 49235013443 green on `7cf843c9` (P5-05 + P5-06); health live/ready 200. Seven `/legal/*` pages, `/terms`,
`/terms/shop`, `/privacy` 200 with the draft marker; `/legal/unknown` 404; `/join` links `/terms/shop` and `/privacy`
with `target="_blank"`. No cookie notice on staging by design (Umami is production-only; E2E covers the notice).
Sentry: Badshah's glance, 15 Dec 19:27 IST: staging, last 24 h (covers the 17:24 IST deploy), unresolved: no issues.

## Follow-ups closed by this close
- `devices.spec` [P0-06] iphone14 flake: KI-233's race (the old tab's realtime stream sends it to sign-in while the
  spec `goto`s there). Fixed in the test: the next request comes from a fresh tab.
- PD-08 wipe / P1-15 celebration `@perf`: one red on `wip/P5-05`, then 21 green perf jobs (KI-234 contention). Closed.
