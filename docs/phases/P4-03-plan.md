# P4-03 plan — Reveal number, seller types, 18+ confirmation

Lane A, security-relevant (CLAUDE.md §4): `security-reviewer` design check before building (§9), full diff review before the tick. Brief: `docs/phases/P4.md` § P4-03. Builds on P4-01 (`docs/phases/P4-01-plan.md`, migrations 0122–0125, DECISIONS 10–11 Dec "P4-01 step …").
Steps land as lettered commits on `wip/P4-03`; progress files are written once, in the closing commit.

**§9 (security design check) overrides §1–§8 wherever they differ.**

## 1. Scope vs the brief

| Brief item | Where | Already in P4-01 |
|---|---|---|
| Reveal number: signed in, 18+, 20 / UK day, Turnstile from the 6th, each reveal logged | §3 | `listing_reveals` table (no writer; RLS own-read), retention rule `listingReveals` (12 months + worker guard), DSAR source `marketplace_reveals`, sealed number (`listingPhoneContext`, moz_app has no column grant), `app_blocked_between`, `listing_seller_open` |
| Number never in HTML/RSC/JSON until revealed; `no-store`; never in logs/Sentry | §3.5 | no read selects the number; logger redacts `contactPhone` |
| Seller hides the number at any time | §5.1 | nothing (new column) |
| 18+ confirmation (year + month, boolean + date only), before first listing or reveal; under-18 path | §4 | `customer_profiles.is_adult_confirmed` + `adult_confirmed_at` (no writer for moz_app: `customer_profiles_guard`); `listing_admit` refuses a non-adult seller (`listings_adult_required`); the sell page shows a stopgap notice (`sell-adult`) |
| Seller types: Business name + address, "Private seller" | §5.2 | built (`sellerTypeLabel`, `SellerTypeBadge`, `listing-business` card, `listings_business` CHECK); P4-03 adds the brief's tests only |
| Reveal logs: retention 12 months, DSAR, erasure; **C-215** (reveals must not go with the listing's 30-day purge) | §6 | cascade from `listings` (the C-215 defect) |

Not in scope: the marketplace suspension (P4-04 adds it to the reveal walls, §7 CARRIED), moderator/fraud reads of reveal logs (P4-04/P4-08 may read them), a profile birth-year field (PRODUCT §3's optional birth year was never built; see D4).

### 1.1 Proposed defaults (orchestrator decides; each becomes a DECISIONS line)

- **D1 Repeat reveal:** the same listing revealed again by the same buyer on the same UK day is free (not counted, no Turnstile, no second log row); the limit counts distinct listings per UK day. Double tap → one row (unique `(viewer_id, listing_id, reveal_day)`).
- **D2 Under-18 answer locks:** an under-18 answer stores `age_refusals(user_id, refused_at)` (no birth data) and the confirm form isn't offered again for 12 months (then purged by retention, which unlocks it); support (admin Owner/Support) can clear it, audited; erasure deletes it. The form double-checks on the client before sending ("You were born in Jan 2009? That makes you under 18"). Alternative for the design check: allow retries, bounded by the confirm rate limit only.
- **D3 Own listing:** the seller sees no Reveal button on their own listing; the route refuses (`CONFLICT` "This is your listing"), not counted, not logged.
- **D4 One age setter:** the confirm step is the only writer of the 18+ flag for customers; it is not behind the `marketplace` flag (review help and 18+ offers use the same flag) and is offered from the Market (sell, reveal) and as a row on Me ("Confirm you're 18 or over"). No profile birth-year field; DPIA/ROPA wording moves from "birth year" to "birth month and year, used once".
- **D5 No withdrawal in the app:** a confirmed customer can't un-confirm (a declaration; withdrawing only relocks features); erasure clears it (0074 already sets false/NULL).
- **D6 Reveal is a POST route** (`/api/market/reveal`), not a server action: explicit `Cache-Control: private, no-store`, same-origin check, JSON, no RSC payload, nothing in the router cache.
- **D7 Limits (SECURITY §6 rows added):** reveal 20 distinct listings / UK day / user (fails closed) + burst 10 / min / user + 100 / h / IP (both fail closed); confirm age 10 / h / user (fails closed); hide/show uses the listing write limit (30 / min / user, closed); admin clear 30 / h / admin.
- **D8 Hide toggle** doesn't bump `version` (an open edit form isn't made stale by it) and is allowed on `pending_review`/`active` listings only.
- **D9 Seller types:** no further legal fields (PRODUCT/COMPLIANCE ask name + address only; no Companies House or VAT number).
- **D10 Two new definer owner roles** (`moz_reveal`, `moz_age`) rather than widening `moz_listing` (which owns the public read definers and must never see the number).

## 2. Data model (one migration, `drizzle/0126_p4_03_reveals_age.sql`, renumbered by the second lander)

| Object | Change | Notes |
|---|---|---|
| `listing_reveals` | **drop** FK `listing_id → listings` (C-215); add `seller_id uuid NOT NULL → users (cascade)`, `reveal_day date NOT NULL` (London date, set by the definer); unique `(viewer_id, listing_id, reveal_day)` (CONCURRENTLY, `drizzle/concurrent/0126`) + index `(seller_id, created_at)` (concurrent) | `listing_id` becomes a plain pseudonymous reference. The table has had no writer since 0122, so the migration asserts it is empty (DO block raising otherwise) and adds NOT NULL directly (contract note) |
| `listings` | add `contact_phone_hidden boolean NOT NULL DEFAULT false` (metadata-only in PG ≥ 11) | moz_app SELECT + UPDATE column grants; `listings_guard` (CREATE OR REPLACE of 0122's latest) allows a hidden toggle on `pending_review`/`active` rows without the version rule (D8) and nothing else in the same update |
| `age_refusals` (new) | `user_id uuid PK → users (cascade)`, `refused_at timestamptz NOT NULL DEFAULT now()` | RLS on + forced: moz_app own read (customer scope); admin scope (Owner/Support) read + delete; writes only by `customer_confirm_adult` |
| `customer_profiles` | none (columns exist) | `customer_profiles_guard` unchanged: it only limits moz_app; the definer's owner role writes |

**Definers** (all `SECURITY DEFINER`, `SET search_path = pg_catalog, public, pg_temp`, `REVOKE ALL … FROM PUBLIC`, `GRANT EXECUTE … TO moz_app` only; owner changes inside the KI-120 `GRANT/REVOKE CREATE ON SCHEMA` wrap):

- `listing_reveal(p_listing uuid) RETURNS TABLE(outcome text, phone_enc text, phone_key_id text)`, owner **`moz_reveal`**. Refuses unless `app_scope() = 'customer'`; viewer = `app_user_id()`. Under `pg_advisory_xact_lock(hashtextextended('reveals:' || viewer, 0))` (READ COMMITTED asserted): viewer has a profile, `is_adult_confirmed`, not erased, `users.blocked_at IS NULL` → else `adult_required` / `forbidden`; listing exists, `status = 'active' AND expires_at > now()`, `listing_seller_open(seller_id)` → else `not_found` (missing, pending, removed, blocked/erased seller) or `ended` (sold/ended/expired of an open seller, state already public); `seller_id = viewer` → `own`; `app_blocked_between(viewer, seller_id)` → `not_found`; `contact_phone_hidden` or no sealed number → `hidden`; a row for `(viewer, listing, today)` exists → `ok` (repeat, D1) without a new row; else today's distinct rows for the viewer ≥ 20 → `limit` (the DB's second count behind Redis); else INSERT the row (`seller_id` snapshot, `reveal_day`, `created_at = now()`) and return `ok` with the ciphertext and key id. Only `ok` returns ciphertext.
  Grants to `moz_reveal`: SELECT `(id, seller_id, status, expires_at, contact_phone_enc, contact_phone_key_id, contact_phone_hidden)` on listings; SELECT `(user_id, is_adult_confirmed, erased_at)` on customer_profiles; SELECT `(id, blocked_at, erased_at)` on users; SELECT, INSERT on listing_reveals; EXECUTE on `app_blocked_between`, `listing_seller_open`, `app_user_id`, `app_scope`; one PERMISSIVE policy per table `TO moz_reveal`.
- `customer_confirm_adult(p_year int, p_month int) RETURNS text`, owner **`moz_age`**. Customer scope, `app_user_id()`; profile exists, not erased; already confirmed → `already`; an `age_refusals` row younger than 12 months → `locked`; invalid (month ∉ 1–12, year/month after the current London month, year < current − 120) → `invalid` (nothing stored); `(p_year*12 + p_month) <= (y − 18)*12 + m` for the current London `(y, m)` → set `is_adult_confirmed = true, adult_confirmed_at = now()`, delete any stale refusal, `confirmed`; else upsert `age_refusals` → `under_18`. The arguments are never stored or logged. Grants to `moz_age`: SELECT `(user_id, is_adult_confirmed, erased_at)` + UPDATE `(is_adult_confirmed, adult_confirmed_at, updated_at)` on customer_profiles; SELECT, INSERT, UPDATE, DELETE on age_refusals; policies `TO moz_age`.
- `listing_admit` is unchanged (its 18+ wall stays the second wall for create).
- **KI-66, five places per new role** (`moz_reveal`, `moz_age`): `infra/postgres/bootstrap.sql` (`\gexec` create + `GRANT … TO moz_owner WITH ADMIN OPTION`; `check-migrations` refuses the migration otherwise), the migration's `IF NOT EXISTS` block, `src/server/boot.ts` `DATA_ROLES`, `infra/backup/checks.sql` definer owners (run on the dev DB after editing), `tests/integration/rls.test.ts` catalog list.
- **Worker/erasure grants:** `moz_worker` DELETE on age_refusals (retention) with a guard trigger refusing rows younger than 12 months (as `listing_reveals_retention_guard`); `moz_erasure` DELETE on age_refusals (policy `TO moz_erasure`).

## 3. Reveal flow (`POST /api/market/reveal`, service `src/server/services/listing-reveal.ts`)

1. `assertSameOrigin` (SECURITY §5); flag `marketplace` (off → 404); session → visitor 401 `{ signIn: "/sign-in?returnTo=/market/<id>" }`; `requireMarketplaceCustomer` (staff/admin accounts refused).
2. zod body: `listingId` uuid, `turnstileToken` string ≤ 2,048 optional; size-capped body.
3. Burst 10 / min / user and 100 / h / IP (`unknown` IP = one strict bucket), both fail closed (503 + `Retry-After`).
4. If a token came: `verifyTurnstile(token, ip)` once, with the expected `action = "reveal"` (verifier gains an optional action check; tokens are single-use at Cloudflare). Invalid → `TURNSTILE_REQUIRED`, nothing counted.
5. Redis (limiter Redis) one Lua script on the set `reveals-day:<London date>:<user>` (EXPIRE 48 h): member → `repeat`; `SCARD ≥ 20` → `RATE_LIMITED` (Retry-After to London midnight, "You can reveal 20 numbers a day…"); `SCARD ≥ 5` and no verified token → `TURNSTILE_REQUIRED` (not counted); else `SADD` → `counted`. Redis unreachable → `UNAVAILABLE` 503 + `Retry-After` (fails closed: SECURITY §1 risk 4, scraping).
6. One transaction: `listing_reveal(listingId)`. Any outcome but `ok` → `SREM` refund (only when step 5 counted) and the mapped answer: `adult_required` FORBIDDEN `ADULT_REQUIRED` (opens the age sheet), `hidden` "The seller has hidden their number", `ended` "This listing has ended", `own` CONFLICT, `not_found` NOT_FOUND, `limit` RATE_LIMITED. A failed refund is logged (the DB count still holds).
7. `ok` → `openField(fieldKeyring(), { keyId, ciphertext }, listingPhoneContext(listingId))`; answer `{ e164, display }` (national format) with `Cache-Control: private, no-store`, `Vary: Cookie`. Key missing / open fails → 500, logged without the value, the reveal row stays (the buyer was counted for an attempt; DECISIONS if the reviewer prefers rollback).

### 3.5 Where the number may and may not be

- Only in the step-7 response body and the client component's state; never in the page's HTML, RSC payload, `moreListingsAction`/`nearListingsAction` JSON, the feed cache, `localStorage`, the URL or the router cache; gone on reload (a same-day repeat is free, D1).
- Logger redaction gains `e164`, `display`, `phone`, `turnstileToken`; the route never logs its body or response; Sentry `beforeSend` scrubs request/response data (spy test on server and client config; no Replay).
- Service worker: `/api/*` POSTs are never cached (test reads the SW route table).
- Redis holds listing ids only (no number); its key holds the user id for 48 h (same data as the DB log).
- Turnstile runs inside the existing `<Turnstile>` component; CSP already allows `frame-src https://challenges.cloudflare.com` and nonce'd scripts (no proxy/CSP change: both are lock-required).

## 4. 18+ confirmation

- **Rule (pure, `src/lib/age.ts`):** `isAdultByMonth({ year, month }, londonToday)`; valid inputs only (month 1–12, not in the future, ≤ 120 years ago). On 10 Dec 2026: Dec 2008 passes, Jan 2009 fails. Month granularity is the brief's rule (someone born late in the month may pass up to 30 days early; DECISIONS). The DB definer applies the same rule (the authority); the client copy only drives the double-check (D2).
- **Capture:** an age sheet (bottom sheet on mobile, modal on desktop: DESIGN §6) with month and year selects (no day), the line "We only keep that you're 18 or over and the date you told us. We don't store your date of birth." and a privacy link. Server action `confirmAdultAction` (`requireCustomer`, not flag-gated, D4; 10 / h / user, fails closed) → `customer_confirm_adult`. Answers: confirmed (the sheet closes and the pending action continues: reveal retries once, sell shows the form), under 18 (the under-18 message), locked (the same message), invalid (field error), already (continue).
- **Stored:** `is_adult_confirmed`, `adult_confirmed_at` (existing); a refusal date only in `age_refusals`. Schema test: no column named like `birth_year`/`birth_month`/`dob` anywhere in `public`.
- **Changed:** never by the customer (D5); erasure clears both; support clears a refusal (admin action `clearAgeRefusalAction`, Owner/Support, audit log `customer.age_refusal_cleared`, no birth data).
- **Under-18 path (COMPLIANCE §7):** browsing stays open; Sell and Reveal show "Selling and contacting sellers on the Market are for people aged 18 or over. You can still browse listings." No other feature changes (the 13+ app stays usable).
- **Consumers:** the same flag keeps unlocking age-restricted offers, 18+ announcements, review help and the leaderboard name; a regression test per consumer reads the flag set by the new definer.

## 5. Hide number, seller types

### 5.1 Hide / show
- `setListingPhoneHiddenAction({ listingId, hidden })`: owner (RLS `listings_own_update` + service), `pending_review`/`active` only (else NOT_FOUND / state answer), listing write limit. Effective for the next reveal at once (the definer reads the column; no cache). Controls: a switch per listing in My listings and a checkbox "Hide my number" in the sell/edit form. The listing page shows "The seller has hidden their number" instead of Reveal (the hidden state isn't secret).

### 5.2 Seller types
- Built in P4-01; P4-03 adds the brief's assertions: a Business listing shows the "Business" badge, business name and address on the detail; a Private one "Private seller" and no address; the seller profile labels each listing card by its type (a seller may have both).

## 6. Retention, DSAR, erasure (KI-239 for every new table and column)

| Data | Retention (registry) | DSAR export | Erasure |
|---|---|---|---|
| `listing_reveals` (viewer side) | 12 months after the reveal (rule `listingReveals`, guard) — no longer cut short by the listing's purge (**C-215 closed**: no FK) | viewer: listing title (LEFT JOIN; "A listing that has ended" once purged) + date | viewer erased: rows stay, pseudonymous, until 12 months (P4-01 F(2)) |
| `listing_reveals` (seller side) | same rows | seller: new source `marketplace_reveals_of_my_listings`: listing title (if still there) + date, **no viewer identity** (other people's data, dsar.ts [6]) | seller erased: their listings go (0125 trigger) and the reveal rows stay, pseudonymous (`seller_id` → the anonymised user), until 12 months |
| `listings.contact_phone_hidden` | with the listing (30 days after end) | added to the listings source | with the listing |
| `age_refusals` | 12 months after `refused_at` (new rule `ageRefusals` + worker guard; registry row "Age-check refusals: 12 months") | new source `age_check`: "You told us you were under 18 on <date>" | deleted in the erasure transaction (the 0125 trigger function `listings_erase_seller`, CREATE OR REPLACE of its latest, gains the DELETE; grant + policy for `moz_erasure`) |
| 18+ flag + date | lifetime of the profile (existing) | existing profile source | existing (0074 sets false/NULL) |

Tests: the retention rule at day 364 kept / day 366 gone for reveals **after the listing itself was purged at day 31** (the C-215 case) and after the seller's erasure; `dsar-export.test.ts` coverage passes with the new table; `key-rotation.test.ts` unchanged (no new sealed column); the profile-guard classification test unchanged (no new profile column). Docs: COMPLIANCE §2.6 registry row, `docs/compliance/{ROPA,DPIA,DSAR_AND_ERASURE}.md` (DPIA C4/C7 rows, "birth month and year, used once").

## 7. Screens, failure modes, authz

**Screens** (Molten look; DESIGN §6 sheet/modal, badges; §15 screen 10; references `mobile-view/Moz Rewards Road Bike Listing.png`, `desktop-view/Moz Rewards Road Bike Marketplace.png`):
- Listing detail seller card, by state: visitor "Sign in to reveal number" (link with `returnTo`); signed in, not 18+ "Reveal number" → age sheet; adult "Reveal number" → the number as a `tel:` link ("Call 07700 900123") with a copy button, safety tips beside it; Turnstile widget inline in the card when asked; hidden "The seller has hidden their number"; limit reached message with "tomorrow"; own listing: no Reveal, "Hide my number" link to My listings. The button's press/loading follows DESIGN §6 Button (quiet tier, reduced motion respected).
- Sell page: P4-01's `sell-adult` notice replaced by the age sheet's inline form; under-18 message.
- My listings: "Number shown / hidden" switch. Sell form: "Hide my number" checkbox.
- Me: "Confirm you're 18 or over" row (hidden once confirmed; shows the under-18 message while locked).
- Screenshots at 320, 390, 1440: age sheet, revealed number, under-18 message (brief's Verify), plus hidden and limit states.

**Failure modes:** Redis down → reveal 503 + Retry-After (closed); confirm age 503 (closed). Turnstile/Cloudflare down from the 6th → "Please try again in a minute" (not counted). Field key missing → 500, no number logged. Seller hides between load and tap → hidden message, not counted, card updates. Seller erased or admin-blocked mid-view → NOT_FOUND, card says the listing is no longer available. Session expired before the tap → 401 → sign-in with `returnTo` → one reveal on the next tap (no auto-reveal). Postgres statement timeout on the definer → 503.

**Authz matrix (one row per action/route, cross-user case each):**

| Actor | `POST /api/market/reveal` | `confirmAdultAction` | `setListingPhoneHiddenAction` | `clearAgeRefusalAction` |
|---|---|---|---|---|
| visitor | 401 + sign-in `returnTo` | UNAUTHENTICATED | UNAUTHENTICATED | UNAUTHENTICATED |
| customer, not 18+ | FORBIDDEN `ADULT_REQUIRED` | ok (own profile only) | NOT_FOUND (no listings possible) | FORBIDDEN |
| customer, 18+ | ok | `already` | own: ok; another's: NOT_FOUND, no change | FORBIDDEN |
| blocked pair (either side blocked) | NOT_FOUND, not counted | — | — | — |
| seller on own listing | CONFLICT, not counted | — | ok | — |
| admin-blocked or erased customer | FORBIDDEN | FORBIDDEN | FORBIDDEN | — |
| shop staff (active role) | FORBIDDEN | FORBIDDEN (customer scope only) | FORBIDDEN | FORBIDDEN |
| admin Owner / Support | FORBIDDEN | FORBIDDEN | FORBIDDEN | ok (audited) |
| admin Moderator / Finance | FORBIDDEN | FORBIDDEN | FORBIDDEN | FORBIDDEN |
| cross-site POST | 403 before anything | Next action origin check | same | same |
| flag off | 404 | (not flag-gated, D4) | NOT_FOUND | (not flag-gated) |

Plus "RLS without the app filter" tests for `age_refusals` and the new listing column, and a test that moz_app still can't `SELECT contact_phone_enc` and can't call `customer_confirm_adult` as admin/staff scope.

**CARRIED out:** to P4-04: its marketplace suspension joins `listing_reveal`'s viewer and seller checks (`listing_seller_open`) and the confirm/hide actions' walls.

## 8. Tests and steps

**Tests:** unit `src/lib/age.test.ts` (month boundaries on 10 Dec 2026, Jan/Dec, future, > 120 years, leap-free), Turnstile action check, reveal outcome mapping; integration `tests/integration/listing-reveal.test.ts` (25 parallel with room for 3 → exactly 3 numbers, distinct listings; Turnstile from the 6th, missing/invalid not counted; repeat free; double tap one row; London midnight 23:59:59/00:00:00 and both DST days via injected clock on the Redis key and backdated rows for the DB count; Redis down → 503; DB second count after a Redis flush; hidden; not-live states; seller admin-blocked/erased; blocks both ways; own listing; logger + Sentry spies; number absent from HTML, RSC (`RSC: 1`), feed/near JSON and feed cache as an adult buyer, before and after a reveal, in E.164, national and spaced forms), `tests/integration/age-confirm.test.ts` (definer rules, lock, clear, erasure, schema has no birth columns, consumers unlocked), lifecycle (C-215 retention, DSAR both sides, erasure); authz `tests/authz/listing-reveal.authz.test.ts` (matrix above); E2E `tests/e2e/marketplace-reveal.spec.ts` `[J9][P4-03]` adult reveals, under-18 cannot reveal (Jan 2009 → message, browsing still works), 21st reveal blocked (test hook presets today's set to 20).

**Steps:**
- **A** this plan + design check (§9), DECISIONS (D1–D10 as decided).
- **B** migration 0126 (reveals reshape + C-215, hidden column + guard, `age_refusals`, both definers, roles in KI-66's five places, worker/erasure grants, concurrent indexes), schema, retention rule, DSAR sources, erasure function; integration tests for the definers, RLS, retention day 364/366 after purge, DSAR coverage, `pnpm db:release-check`.
- **C** age rule + `confirmAdultAction` + limit + admin clear (audit) + authz rows; unit + integration.
- **D** reveal route + service (Redis script, Turnstile action, burst/IP limits, definer, open, no-store, redaction); integration (limits, parallel, DST, Redis down, leak checks) + authz.
- **E** hide/show action + My listings switch + form checkbox; tests.
- **F** screens (seller card states, age sheet, under-18, sell page, Me row; the admin customer page's age-check row with Clear, on step C's `readAdminAgeCheck` / `clearAgeRefusalAction`), E2E `[J9][P4-03]`, screenshots 320/390/1440 inspected against the references.
- **G** docs: SECURITY §6 rows (D7), COMPLIANCE §2.6 registry row, ROPA/DPIA/DSAR_AND_ERASURE, FOLLOWUPS/CARRIED (P4-04 suspension).
- **H** `pnpm gate:task`, `security-reviewer` on the task diff, criteria walk (incl. C-215), landing.

## 9. Security design check

_security-reviewer, 11 Dec 2026, on plan `4ddd59af`. Read SECURITY §1–§7, §14; COMPLIANCE §2, §4, §7; PRODUCT §3, §13; P4-01's 0122/0124/0125, marketplace-gate, policies, turnstile, field-keys, dsar.ts, log.ts, sentry-scrub. **§9 overrides §1–§8 wherever they differ.** Verdict: **build may start**._

**MUST (8)**
1. **Reveal transaction:** open the ciphertext inside the reveal transaction, before COMMIT; if the open fails (missing key, bad tag) roll back the reveal row and refund the Redis slot (a log row saying a number was revealed when it wasn't is inaccurate personal data, Art 5(1)(d)). AAD = `listingPhoneContext(<the request's validated listingId>)`, never an id the definer returns.
2. **Sentry leak:** DOM breadcrumbs record `aria-label`/`title`/`name`/`alt` (`@sentry/browser-utils` 11.11 `htmlTreeAsString.js:103`) and `sentry-scrub.ts` `LONG_DIGITS = /\d{10,}/` misses "07700 900123" and "+44 7700 900123": the `tel:` link and copy button carry no number in those attributes; the scrubber also catches spaced, national and E.164 UK numbers; a browser-scrub test clicks the revealed link and checks all three forms are gone from the breadcrumb.
3. **listing_reveals read grant:** revoke 0122's table-level `GRANT SELECT ON listing_reveals TO moz_app` (it would cover the new `seller_id`); no web code reads the table (only the dsar and retention repos). Sellers never get a read of who revealed their number.
4. **C-215, keep only what's needed:** rows that outlive the listing purge or the seller's erasure keep only id, viewer_id, seller_id, listing_id, reveal_day, created_at (no title, phone, phone hash, IP, UA, token). Lawful as default (COMPLIANCE §2.2 legitimate interests, §2.6 12 months, not in §2.7's deletion list). Record in DPIA (LIA), ROPA and DSAR_AND_ERASURE as "kept pseudonymous after erasure, 12 months". Any later moderator read uses AdminScope and is audited per read (carry to P4-04/P4-08).
5. **Neutral age gate:** D2's client double-check never shows the outcome before sending; the same neutral confirm for every answer ("January 2009, is that right?"); selects start empty, no default year that passes.
6. **confirmAdultAction authz:** `requireCustomer` lets staff/admin through: use the market-customer decision without the flag; `customer_confirm_adult` also refuses `users.blocked_at`.
7. **Transparency:** the sheet says what is kept for both outcomes (adult, and "If you're under 18 we keep only the date you answered, for 12 months, so you aren't asked again"); ROPA row 4 and DPIA C7 → "month and year used once; refusal date 12 months".
8. **Under-13 answers:** same refusal record and nothing more; show "Moz Rewards is for people aged 13 or over" with a link to `/delete-account`; record in the DPIA; flag for the solicitor (H-23).

**SHOULD (6)**
1. Per-IP cap on distinct reveals per UK day (e.g. 60), failing closed, with the unknown-IP strict bucket; SECURITY §6 row.
2. Definer policies scoped to the caller: customer_profiles and age_refusals `user_id = app_user_id()`; listing_reveals INSERT `WITH CHECK (viewer_id = app_user_id())`.
3. Admin read/clear of refusals: AdminScope, audit row per read, Owner/Support only; the clear's audit row has a reason code and no birth data.
4. More leak tests: 500 body never carries the ciphertext or key id; no number in analytics events; `no-store` + `Vary: Cookie`; the 401 `returnTo` built only from the validated uuid.
5. Unique index (viewer_id, reveal_day, listing_id) so it also serves the DB daily count.
6. Me row copy neutral; doesn't list the perks it unlocks.

**LOW (4)** → FOLLOWUPS
1. age_refusals erasure in its own trigger function, not by widening `listings_erase_seller`.
2. Require `Content-Type: application/json` on the reveal route.
3. If slow-query logging is ever turned on, set `log_parameter_max_length=0`; keep a logger-spy test on a forced definer error.
4. After a Redis flush a same-day repeat costs a slot (stricter than D1; accepted).

**D1–D10:** all accepted, with conditions: D2 needs MUST 5, 7, 8; D4 needs MUST 6; D7 needs SHOULD 1; D10: `moz_reveal` and `moz_age` NOLOGIN, never granted to moz_app, their functions EXECUTE for moz_app only; D5 holds (a declaration; erasure clears it; support can clear a refusal but never set the flag).

**Open questions, resolved**
- (a) Under-18 answer: **lock** (retries make the gate meaningless; the brief requires the under-18 path to block). 12-month length is a judgement: default + DECISIONS + DPIA; solicitor confirms via H-23. Not blocking.
- (b) Me row outside the flag: **build it** (PRODUCT §3 puts age on the profile; COMPLIANCE §7 uses the flag for age-restricted offers and the leaderboard). Same rules as MUST 5–8.
- (c) Birth year: **reword, don't build**: PRODUCT §3/§13, COMPLIANCE §2, §2.2, §2.7, §7, ROPA/DPIA → "birth month and year, checked once, not stored". COMPLIANCE change is stricter (allowed); the PRODUCT §3 change needs a DECISIONS line and a mention to the human at the next review stop.
- (d) Open failure after the row is written: **roll back** (MUST 1).
- (e) Marketplace suspension: CARRIED row C-218 + P4-04 criteria (suspension joins `listing_reveal`'s viewer check and `listing_seller_open`, blocks create/edit/renew; hide/show and confirm-age stay allowed; P4-04 lands before the `marketplace` flag goes on in any shared environment).

For the solicitor (H-23, not blocking): the 12-month refusal lock, under-13 handling, reveal logs kept after a seller's erasure.
