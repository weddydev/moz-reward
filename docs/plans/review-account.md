# W7 (C-327): one locked test account for Google Play's reviewers

_Status: design, revised after the `security-reviewer` design check of 30 Dec 2026 (4 HIGH, 6 MEDIUM, 8 LOW; answered in "Design check answers" below, which wins over the draft above it). A10 decided by Badshah 30 Dec: (a). Ready to build._

**Why.** Google Play's reviewers sign in to check the app. Customers have no password, and a reviewer can't open an email link or use their own Google account for us, so the Play Console's "App access" section must give them a fixed sign-in (DECISIONS 25 Dec "Play listing: a locked test customer"). A fixed sign-in is a new way into production, so it gets the same care as any other sign-in.

## What the reviewer gets

1. One customer account, **the review account**: fixed id and email (`play-review@mozrewards.invalid`, never mailed: `.invalid` can't receive mail and the email sender refuses it), compile-time constants like `synthetic-account.ts`.
2. One shop, **the review shop**: fixed id, a made-up café with its own programme, two offers and a few weeks of stamps/gold history for the review account, so every customer screen has something to show (wallet, card, offers, Daily Drop, history, rate a visit, settings, notifications). It has no staff, no real members, no billing and no listing in anyone else's Market.
3. A page `/review-sign-in` (not linked from anywhere, `noindex`, not in the sitemap) with two fields: the review email and a **review code**. The Play Console's "App access" gets the address, the email and the code, typed in by Badshah; none of it is in the repo.

## The walls

**W1. The sign-in.**
- The code is a 32-character random string Claude makes on the laptop and puts straight into a GitHub secret (`gh secret set REVIEW_CODE_SHA256_<ENV>` gets only its SHA-256; the code itself goes into the password manager and the Play Console). The server keeps only the hash and compares with `timingSafeEqual`. A code this long needs no slow hash.
- The page accepts **only** the review email. Any other email gets the same answer as a wrong code ("That didn't work"), so the page tells nobody anything about other accounts.
- Rate limits (existing `auth-limit.ts` / `ip-bucket.ts`): 5 tries per IP per 15 min and 30 per day for the whole page. Over the limit: the usual "Too many tries" answer, and an alert (`security/alert.ts`) on the 10th failure in a day.
- Every try writes an audit row (`auth.review_sign_in`, outcome ok / wrong code / off / limited, IP bucket, never the code or the typed email).
- A session made here lives at most **2 hours** whatever Better Auth's refresh says (the same check as `SYNTHETIC_SESSION_MAX_MS` in `privileged.ts`), and the health job deletes older ones. Signing in again ends the earlier session (one session at a time).

**W2. The switch.** A new platform switch `review_access` on `/admin/content` (the existing switches, `flag-switches.ts`), **off by default**, on only while a Play review runs. Off: the page answers 404, any open review session is refused at the next request and deleted, and the review account can't be used at all. The env var `REVIEW_CODE_SHA256` missing also means off. Rotating the secret stops new sign-ins with the old code but doesn't end a session already made with it (up to 2 hours). To rotate: switch off, wait for one health-job run (about a minute), rotate, switch on.

**W3. The seal (migration, like 0144).** Database triggers refuse, for the review account: a password, passkey, Google account, second factor, staff or admin row, any change of id or email, being erased, and **any membership except in the review shop**. For the review shop: any staff row, any membership except the review account's, any billing row. These run under every pool, so a bug in the app can't break them.

**W4. Nothing real in reach.**
- The review account's Market, search and shop pages show only the review shop; it can't open or join a real shop (the join action refuses it with a friendly line, and the seal refuses it anyway).
- Everyone else's Market, search, sitemap, shop pages, the share cards and the public listings never show the review shop (one filter in the listing repo, tested).
- Its feedback, ratings and "rate a visit" go only to the review shop, which nobody reads; the shop has no Google place id (the seal keeps it empty), so no star gets "Post on Google": every rating has the same choices in the same order (COMPLIANCE §1).
- The admin portal shows both with a "Play review" label; they are left out of every count, report, metric and export that adds up customers or shops (the same filter as the synthetic and load accounts).
- "Delete my account" shows a line that this is a test account and does nothing (Google's reviewers may try it; the seal refuses the erase). The button shows however old the sign-in is: the reviewer has no email to sign in again with.
- Notifications: the review account may turn on push on the reviewer's own phone; nothing else ever sends to it.

**W5. The private lock (go-live point 8).** While production is private, the review email must get past the lock: it is let through by the code above, never by being added to `ACCESS_ALLOWLIST_PRODUCTION`, so the allow list stays real addresses only.

## Data

The review account holds no personal data: made-up name, `.invalid` email, no phone, no postcode. The reviewer's own phone sends only what any visit sends (IP for the rate limit and the audit row, kept as long as other audit rows). Nothing new to tell in the Privacy Policy.

## Tests (built test first)

- Sign-in: right email and code → session for the review account only; wrong code, other email, switch off, secret missing, over the limit → the same refusal, an audit row each, no session.
- Session older than 2 hours refused; switch turned off → the next request refused and the session gone.
- Seal (integration, every pool): every refused insert or update above raises.
- Authz: the review account can't read or join another shop, see another customer, or open staff or admin pages; other customers never see the review shop (Market, search, shop page by slug, sitemap).
- Counts: an admin report run with the review shop present has the same totals as without it.
- E2E: the reviewer's path on a phone size: sign in, wallet, card, offers, rate a visit, sign out.
- On staging: one sign-in with the switch on, then off again.

## Design check answers (30 Dec 2026; these win over the draft above)

**A1 (HIGH, Market).** `/market` is real customers' classifieds. The migration also makes a sealed **review seller** (never signs in: no session can be made for it) with three seeded listings. For the review account, the Market feed, search and seller pages show only the review seller's listings; reveal, report, block and create work only against that seller and its listings. Everyone else never sees them. The seal refuses `listings`, phone reveals, reports and blocks of the review user against anyone else.

**A2 (HIGH, sign-in).** Built as a Better Auth plugin endpoint (`__Host-` cookie, origin check, our session-create hook all apply). The mint function takes no user id. The session-create hook refuses any session for the review account unless it comes from that endpoint with the switch on, so a magic link or any later sign-in path can't reach it. The 2-hour limit and the switch-off check live in the same four places as the synthetic account's: `privileged.ts` `sessionPastRoleLimit`, `stream-sessions.ts` `streamDeadline`, the `auth.ts` before-hook (get-session refresh, KI-329), and the `repos/sessions.ts` health clean-up.

**A3 (HIGH, switch).** The environment can only force `review_access` **off** (like `ai_review_help`); `FLAG_REVIEW_ACCESS=true` does nothing. On only when the stored value is on, the env doesn't say off, `REVIEW_CODE_SHA256` is 64 hex characters, and the stored `until` (at most 14 days after it went on) hasn't passed. Only an admin owner can turn it on; audited, and it raises an alert.

**A4 (HIGH, actions).** Deny by default: in `execute()` after `authorize`, the review account runs only an explicit list of actions (wallet, card, offers, Daily Drop, rate a visit, notifications on or off, the Market actions of A1, sign out), each scoped to its own user or the review shop. In the `auth.ts` before-hook it may reach only `/get-session` and `/sign-out` (no `update-user`, session lists, `delete-user`, passkeys). The authz matrix runs every action as the review account.

**A5 (MEDIUM, what a reviewer leaves behind).** The migration makes a complete profile (a fictional Ofcom drama number 07700 900xxx, the 13+ tick); profile edits are refused. Switching off deletes the account's sessions and push subscriptions, and the feedback text, point requests and listings made since it went on. Listings with a photo, held for their words or opened by a moderator stay until they are decided, for up to 30 days after they ended or ran out (reviews of parts 3b and 4b); they run out when the switch goes off, so their photos leave the public bucket within the hour and they take no place in the next reviewer's three.

**A6 (MEDIUM, limits).** 5 tries per IP per 15 min plus the `ipAggregateBucket` /48 bucket; no page-wide cap that a stranger could use up. Failures across the page only alert (10th in a day) and turn the switch off by themselves at 100. Fails closed when Redis is down. No Turnstile (the reviewers and Google's pre-launch robot may not pass it): DECISIONS line.

**A7 (MEDIUM, one filter).** One SQL helper and constant set (`REVIEW_USER_ID`, `REVIEW_SELLER_ID`, `REVIEW_SHOP_ID`), applied in: `admin_overview()` (a new migration redefines it from `0129`), `admin-shops.ts`, `admin-customers.ts`, `offers-feed.ts`, `featured-slots.ts` (the review shop can't be featured), `sitemap.ts` (repo and service), the public `s/[code]` and `t/[id]` pages and referral links (404 for everyone but the review account), `shop-move.ts` `neverMoves` and `shop-move-import.ts`, `recaps.ts` / `monthly-recap-job.ts` (no recap to it), `tag-batches.ts`, and the `jobs/fraud-*.ts` jobs (no device fingerprints of the reviewers). Each gets a test.

**A8 (MEDIUM, mail).** `magic-link.ts` `deliver()` skips the review email as it skips `SYNTHETIC_EMAIL`, and the sender refuses every `*.invalid` address.

**A9 (MEDIUM, seal).** Also refused for the review account: deletion-request rows, referrals, Market rows outside A1. For the review shop: featured slots, tag batches, plan or billing rows, owner transfer, status or country change. `blocked_at` stays open as the emergency stop.

**A10 (MEDIUM, needs the human).** Google expects a review login to keep working, and its policy checks can come outside a submission. Choices: (a) switched on with an `until` of 14 days around each submission, with a RUNBOOK checklist for Badshah (safest, small risk that a late re-check finds it off); (b) on all the time once the app is in the Play Store, renewed every 14 days by a reminder (Google can always sign in, the way in is always open). Claude's suggestion: (a). **Decided 30 Dec 2026, Badshah: (a).**

**LOW, taken into the build:**
- A wrong email does the same hash-and-compare work as a wrong code.
- The code is 32 base62 characters from a crypto RNG, written to a temp file, set with `gh secret set` from it, then the file is deleted. `REVIEW_CODE_SHA256` is added to the SECURITY §7 inventory and checked at boot (a bad value means off, plus a log line).
- The audit row stores a keyed hash of the IP.
- `/review-sign-in` is `openWhilePrivate` and passes `portal/gate.ts`. It sends `X-Robots-Tag: noindex` and stays out of `robots.ts` and `sitemap.ts`.
- The Google button has no place id, the same for all 5 stars, with the COMPLIANCE §1 test run against the review shop.
- Delete my account runs the real flow up to the last confirm, then shows the test-account note.
- The health job alerts when a review session exists while the switch is off or past its `until`.

**Answers to the open questions.**
- **Q1:** the switch expires (A3), not the code. The code is rotated after an alert, a suspected leak, or a change in who can open the Play Console.
- **Q2:** a migration for the fixed rows and the seal (insert-only, so backward-compatible). The dated content (stamps, offers, Daily Drop) is refreshed by a worker job when the switch goes on, limited to the review shop.
- **Q3:** A7.

**Size.** About 5 parts on `wip/fu-B-review`, one release, sensitive (sign-in, migration): `gate:task` and full reviews.
1. Migration with the rows, seal and constants.
2. Sign-in endpoint and session walls.
3. Switch and limits.
4. Action list and filters.
5. Page and E2E.

## Part 2, settled before building (31 Dec 2026)

Part 1's release rehearsal failed on 31 Dec and is fixed in 0169 (KI-309). Choices for part 2, from reading the code:

- **The switch is read in one function**, `reviewAccessOpen()` in a new `src/server/auth/review-access.ts`; every wall calls it. Open only when all hold: the environment doesn't force it off (`envOverride`: `review_access` joins `ai_review_help` as off-only), `REVIEW_CODE_SHA256` is 64 hex characters, the `feature_flags` row is on, and its `updated_at` is less than 14 days old. So A3's `until` is `updated_at` + 14 days: no new column, and switching on again renews it. `review_access` joins `FLAGS` and `FLAG_STOP` (stop = off).
- **Endpoint** `POST /api/auth/sign-in/review` (`REVIEW_SIGN_IN_PATH`), a Better Auth plugin in `src/server/auth/review-sign-in.ts`, `use: [formCsrfMiddleware]`, added to `ALLOWED_AUTH_ROUTES`. Order: closed → 404; limits (5 per IP per 15 min with `ipLimit`, and the `ipAggregateBucket` /48; `onError: "closed"`); SHA-256 of the trimmed code compared with `timingSafeEqual` whatever the email is; then the email. Every refusal is the same 401. Success: delete the account's sessions, create one, `setSessionCookie` with a 2 h max age.
- **Session-create hook** (`auth.ts`): refuses `REVIEW_SELLER_ID` always, and `REVIEW_USER_ID` unless `ctx.path` is the endpoint and the switch is open.
- **Before-hook** (`auth.ts`, beside the synthetic check): with a review session only `/get-session` (inside the limit) and the review endpoint itself (signing in again); `/sign-out` already returns earlier.
- **`sessionPastRoleLimit`**: past 2 h or switch closed → true. **`streamDeadline`**: closed → 0, else start + 2 h. **Health job** (`health-monitor.ts`, beside `deleteStaleSyntheticSessions`): closed → all review sessions go, open → those past 2 h.
- **`magic-link.ts` `deliver()`** skips both review emails (A8). The sender's refusal of `*.invalid` needs care: the tests' own addresses end in `.invalid`; it goes with part 4.
- **Audit** `auth.review_sign_in` (new in `src/lib/audit-catalog.ts`): outcome only; `recordAudit` hashes the IP itself. The rows for "off" and "limited" come after the limiter, so a stranger can't fill the log.
- Tests: `tests/integration/review-sign-in.test.ts`, modelled on `synthetic-check.test.ts`, with `authRoute.POST`.

## Part 4a, as built (1 Jan 2027)

- **The list** is `REVIEW_ACTIONS` in `src/server/auth/review-actions.ts`: name → which targets it may name. `execute()` refuses an unlisted name before `authorize` (so "Delete my account" shows the test-account note, not a sign-in the reviewer can't repeat) and an outside target after it. Customer routes outside the template (number reveal, receipt PDF, data download, share cards) call the same two checks.
- **Allowed and cleaned** when access goes off (0169): offer claims with their codes, saved offers, blocks, number reveals. A reward's code runs out by itself after 15 minutes.
- **The game** is allowed as practice or for the review shop, which has no game reward, so nothing reaches a ledger; its games raise no fraud flag. The best score stays (harmless).
- **Refused though a customer screen shows it:** the marketing categories and shop marketing consent (consent records), leaving the shop (the next reviewer needs it), "Show me on leaderboards" (a consent record), saving sound and motion choices to the profile (they still work, kept on the device), suggestions, AI review help, invites, share cards, data export, complaints.
- **Mail (A8):** `createEmailSender` drops `.invalid` for every provider but smtp, which `env.ts` refuses outside local and test.
- **Matrix:** the `review_account` role is refused by every entry except `REVIEW_MAY` in `tests/authz/harness.ts`.

## Part 4b, in work (1 Jan 2027)

- **The wall is in the database too** (0169): `shops_review_wall` and `offers_review_wall`, restrictive read policies for `moz_app`, and one new line in `listing_seller_open()`, which every Market read, reveal and report already asks. So the release before this one, and any read that forgets the app filter (`src/server/repos/review-wall.ts`), hides the review rows as well. Workers and definers other than those are not covered: they need the app filter.
- **Admin lists leave the review shop out** (no label): admins read as `moz_app`, behind the same wall.
- **The review seller has a profile** ("Sample Seller", no other data): `listing_sellers()` names no seller without one, so the reviewer's Market was empty.
- **The offers feed ignores the country** for the reviewer, who may sit anywhere; the one shop is in the UK.
- **Part 4b-2 (shop page, blocks, places):** pages read `loadShopLandingFor(viewer, code)`: the shared cache holds the public's answer only, the reviewer reads uncached under their own scope. `readBlockTarget` answers null across the wall. `shop_happy_hours`, `shop_reward_preview` and `offer_banner_variants` keep the wall themselves (0169); the near, search and featured definers return ids only, joined to walled tables.
- **Speed:** the two policies are written as two halves (`<>` / `IS DISTINCT FROM`) on purpose: `(id = …) = (…)` made the offers feed ten times slower on 5k offers. Check `tests/scale/offers-feed.scale.test.ts` after any change to them.
- **Market near me, decided 1 Jan: the wall's line stays in `listing_seller_open()`.** `tests/scale/market-feed.scale.test.ts` misses its 200 ms limit on near me (Camden, 25 km, 10k listings) on main too: p95 305 / 322 / 352 ms there, 342 to 458 ms with the line on a quiet laptop (feed 17 to 20 ms, search 42 to 44 ms: within it). Moving the comparison into near me's own query saved about 25 ms of 240 per page side by side, still over the limit, and needed a second function without the wall: put back (DECISIONS 1 Jan). Near me's own slowness is a P5-14 line in FOLLOWUPS.
- **Part 4b-3, jobs (point 1 done):** `moz_worker` isn't behind the wall, so the app filter leaves the review rows out of the monthly recap, broadcasts (`shops_reached`), the weekly owner email and offer suggestions; the `request-distance` fraud job skips the reviewer like the two game jobs; the shop move refuses the shop (`isSeededShop`) and both people. Test: `tests/integration/review-wall-jobs.test.ts`.
- **Part 4b-4, admin lists and totals:** the customer lookup leaves out both review users (the account page opens by its link: blocking is the emergency stop). The moderation queue, its counts and the Overview hide a review user's item only when it is an open report or listing without a held word or a photo, the rule of `moderation_items_review_clean`; a held word, a photo or an item opened on sight shows in all three, and a decided item always shows. Every new photo on the reviewer's listing has an item: a held listing's own, or the one `review_photo_enqueue()` (0169) opens for a fourth listing or a photo added to an approved one. So each Play review that lists something with a photo leaves one item to decide. Test: `tests/integration/review-wall-admin.test.ts`, which also proves the overview, recap, broadcast reach and weekly figures don't move, and that none of those sends picks a review user.
- **Left unfiltered on purpose:** the nightly ledger reconciliation (the account must add up); retention, uploads, the top-spenders snapshot and saved-offer reminders (the reviewer's own shop and ordinary notices); points expiry and happy-hour notices (the review programme has neither); billing, plan states, tags, featured slots, referrals, complaints and data requests (sealed by 0169 or refused by `review-actions.ts`, so no row exists); the category-in-use count (the sample listings do use the category).

## The deploy (1 Jan 2027)

- `deploy.yml` and `scripts/deploy-env.mjs` send `REVIEW_CODE_SHA256_STAGING` / `_PRODUCTION` to the web role only, as an optional secret. A malformed value is sent as it is and not refused (the lock on production's list is): A3 wants "off, plus a log line", and a switched-off extra must not hold back a release. Steps: RUNBOOK §66.

## Part 5, in work (1 Jan 2027)

- **Built:** the page `src/app/(public)/review-sign-in/page.tsx` (404 while closed, no portal gate, so it also opens while the site is private), `ReviewSignInForm.tsx`, the proxy's `noindex` and `no-store`. robots.txt doesn't name the page: that file is public. Unlike the emailed-link pages it sends no `no-referrer`.
- **Its E2E**, `tests/e2e/review-account.spec.ts`: 404 while off, the admin card, the page (axe, 320 px), a wrong code, the reviewer's path, switched off. `pixel7` only: the account has one session at a time, so two projects would sign each other out. The E2E server holds the hash of a made-up code (`E2E_REVIEW_CODE`, `tests/e2e/support/server-env.ts`). It runs no worker, so `/api/test/review-content` runs the same `review_content_refresh()`, with a stub banner; `/api/test/review-close` turns the switch off and cleans up after the spec, also after a failure. The switch is on for part of a run: `admin-content.spec.ts`, the one other spec that shows its state, accepts both.
- **The number reveal (A1), built 1 Jan:** 0169 seeds the review customer as 18+. The number, Ofcom's drama number 07700 900123, is sealed by `sealSampleNumbers` (`src/server/services/review-numbers.ts`) at the end of `refreshReviewContent`, because the app encrypts it per listing and the keys are never in SQL. No new secret or grant: the worker already has the field keys and may write these columns (`keys:reencrypt`, the data export). Only the three sample listings, only while live, and only a number that is missing or doesn't open; one under an old key that still opens is left to the rotation job. A reveal goes through the ordinary route with its ordinary limits and is deleted when access goes off.
- **What 18+ opens for this account:** nothing outside the walls. Offers and the Market stay the review shop's and seller's (the 0169 policies), announcements skip the review shop's members, "Show me on leaderboards" stays refused, and the seal still refuses any change of the flag. It may now list an item, which only it sees and the clean-up removes. "Help me write it" shows on the rating sheet when `ai_review_help` is on and is refused, like the other refused buttons of part 4a.
