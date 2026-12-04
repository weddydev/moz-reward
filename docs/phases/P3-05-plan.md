# P3-05 plan: Offers feed, near me, featured, offer detail

_Written 4 Dec 2026 (step A). Brief: `docs/phases/P3.md` P3-05 (+ C-74, C-138). Builds on P3-04 (`P3-04-plan.md`)._

## 1. Who sees an offer (one rule, every surface)
An offer is **visible** to a viewer at `now` when all hold:
- `status = 'live'` and `starts_at <= now < ends_at` (injected clock, re-checked at render, also on cached data);
- the shop's status allows `offer-listing` (C-138: active, expiring, grace, restricted; suspended, closed, pending hidden);
- not age-restricted, or the viewer is a customer with `is_adult_confirmed`;
- audience `all`; or `members` and the viewer is a current member; or `segment` and the viewer's active membership is
  in that segment now (P2-03's rules; `top` from the nightly snapshot with the same fallback as the Customers page).

Surfaces: feed, search, Drops strip, featured, near me, detail, "more from this shop", shop page carousel (C-74), shop
landing "Today's offer" (visitor rule only: its data is cached).

## 2. Schema (step B, one migration, next free number; `pnpm parallel:migrations` after a rebase)
- **RLS on `offers`** (clock-free second wall; the repo adds time, shop status and the exact segment):
  `offers_public_read` (scope public or customer; live, audience `all`, not age-restricted) and `offers_customer_read`
  (scope customer; live; age-restricted only when the caller's own profile is adult-confirmed; `members`/`segment` only
  for shops where the caller has an active membership). `offers_team_read` is unchanged.
- **`customer_segment_offers(p_now, p_month_start)`**: SECURITY DEFINER (moz_rls), customer scope only; the ids of live
  segment offers whose segment the caller's own membership is in. Reuses `shop_ingot_steps`.
- **`offer_banner_variants(p_offer_ids uuid[])`**: definer; only the public variants of live offers' banners (the
  `uploads` table itself stays team-only: no uploader ids or render specs reach customers). At most 60 ids.
- **`offer_feed_near`, `offer_feed_search`** (added in step C, KI-203): index-backed lookups, ids only.
- **`featured_slots`**: id, shop_id, starts_at, ends_at, cancelled_at. Public read; no web writes yet. P3-13 adds the
  admin writes, the max-3 lock and payment columns. Until then rows come from seed and test factories.
- **`saved_offers`**: (user_id, offer_id) PK, created_at; RLS own rows; insert only for an offer the caller can read.
  P3-06 adds reminders and the saved list. Customer data: CARRIED row to P2-13 (DSAR export, erasure, retention).
- **Indexes:** `offers (starts_at DESC, id DESC) WHERE status = 'live'`; concurrent trigram GIN on `offers.title`,
  `shops.name`, `shops.trading_name`; `shops_location_gist` exists.

## 3. Reads and caching (step C)
- `src/server/repos/offers-feed.ts`: one query builder (filters: search, category group, near, shop, kind) over
  `offers ⋈ shops`; `src/server/services/offers-feed.ts`: caching, viewer, banners, bookmarks.
- **Visitors** read cached anonymous data: redis-cache, 60 s, key = version + generation + query kind + category + hash
  of the normalised search + cursor. **Signed-in customers** read the database directly (their audience, 18+ and
  bookmarks are personal), so no cached value is ever user-specific.
- **Invalidation:** a generation counter in redis-cache, bumped after commit by create/publish/update/end (P3-04's
  service), shop status changes and P3-06's removal. Redis down → read through (fail open).
- **Order:** newest start first, id as tie-break; keyset cursor (offers starting between pages appear on top only, so
  no duplicates or gaps). Near me: distance, then id. Page size 20.
- **Search:** trimmed, ≤ 60 characters, `%`/`_`/`\` escaped, ILIKE on title, shop name and trading name.
- **Categories:** chips are groups of `SHOP_CATEGORIES` (Cafés · Restaurants · Pubs & bars · Beauty · Shops · Other), pure map
  + unit test that every category is in exactly one group.

## 4. Near me (step C) — location is used once and dropped
- Public server action (POST body): `{ lat, lng }` from geolocation (asked only on tap) or `{ postcode }`. Radius 5 km,
  `ST_DWithin` on the geography column. Coordinates are never in a URL, log line, cache key/value, Sentry event or DB row.
- `lookupPostcodePrivately`: the same provider and 3 s timeout, **without** `cached()` and without the postcode in the
  log line (P2-05's owner lookup caches and logs it; that function stays as it is).
- Per-IP limit on the action (fails open, public read). Denied geolocation → postcode field; unknown postcode, timeout →
  friendly message, the feed stays. Nothing within 5 km → empty state with "See all offers".
- The client keeps the position in memory only (for the next page); a reload asks again.

## 5. Screens (step D; screens 7–8, references m07/d07, m08/d08, Molten controls and tokens)
- **`/offers`** (public): server-rendered; search form (GET `?q=`, `?c=`), All / Near me · 5 km choice, category chips,
  Today's Drops strip with countdowns, featured block (≤ 3, each labelled "Featured"), offer cards (16:9 banner uncropped,
  shop, town or distance, "Ends 7 Nov 2026", bookmark), "Show more". Desktop: filter column + magazine grid.
- **`/offers/[id]`** (public): banner, title, shop row (logo, distance when known, open status), validity/countdown, claim
  slot, terms, Directions and Call, more from this shop. Not visible to this viewer, expired, removed or unknown → the
  same "This offer is no longer available" page (no claim button; age-restricted ids can't be told apart).
- **Claim slot:** visitors get "Sign in to claim" (returnTo). The signed-in Claim button arrives with P3-06 (its action
  doesn't exist yet, so no dead button here): CARRIED row to P3-06.
- **Countdown:** `useCountdown(endsAt, serverNow)`: server clock offset taken at hydration, monotonic timer after; at 0 the
  card shows "Ended" and the claim slot goes. No animation beyond the Molten quiet tier; reduced motion respected.
- **Bookmark:** signed-in toggle (optimistic, reverts on error); visitor → sign in with returnTo.
- **Shop page** carousel (C-74, hidden when empty) and **shop landing** "Today's offer" (newest Drop, else newest offer).

## 6. Steps
A plan (this file) · B migration, RLS, seed/factories, RLS tests · C repo, service, cache, near me, actions, authz rows ·
D screens, shop page and landing slots · E E2E, screenshots, p95 on 5k offers, `gate:task`.

## 7. Tests (criterion / edge case → test)
- Expired, ended, removed never shown, also from a warm cache after the clock moves → integration (injected clock) + E2E.
- Countdown with the client clock ±1 h → unit. Ended while open → component test.
- p95 < 200 ms on 5k offers for default, search, category, near me; EXPLAIN shows index use → `tests/scale`.
- Location absent: logger spy, request URLs, redis-cache key + value scan after geolocation and postcode runs → integration.
- Nonce differs per request, `private, no-store`; cached data has no user state → header spec + integration.
- Age gate per surface (visitor, customer not confirmed, customer confirmed) → integration table test + detail 404.
- Audience per surface (non-member, member, left member, in/out of segment) → integration; cross-user `saved_offers` → authz.
- Plan states per surface: restricted listed but never featured; suspended/closed hidden (C-138) → integration.
- Featured ≤ 3, each labelled; outside its slot window hidden → integration + component test.
- Edges: geolocation denied, postcode timeout/unknown, nothing near, new offers between pages, `%`/`_` search, visitor
  bookmark, redis-cache down → integration or E2E each.
- `/offers` initial JS within DESIGN §12 → build manifest check.

## 8. Step D notes (written 4 Dec, after steps B–C)
- **Data is ready:** `src/server/services/offers-feed.ts` (`loadFeed`, `loadNearMe`, `loadDrops`, `loadFeatured`, `loadShopOffers`,
  `loadTodaysOffer`, `loadOfferDetail`, `loadSavedIds`; `Viewer` = `CustomerScope | null`), actions in
  `src/features/offers-feed/actions.ts`, rules and the `OfferCard` type in `src/lib/offers/feed.ts`. The UI goes in
  `src/features/offers-feed/`.
- **`/offers` exists** as a placeholder: `src/app/(customer)/(pages)/offers/page.tsx` (public route in
  `src/features/portal/routes.ts`; `gateCustomerRoute("/offers")` returns the principal or null). `/offers/[id]` needs a hidden
  public route (`navParent: "/offers"`), as `/shops/[id]` has; `routes.test.ts`, `pages.test.ts` and the authz matrix follow the table.
  A missing offer is rendered, never `notFound()` (React #419, see the shop page's comment).
- **Reuse:** `SegmentedControl` (All / Near me · 5 km), `Chip`/`ChipGroup`, `TextField`, `IconButton` with `pressed` (bookmark
  burst), `Badge tone="featured"`, `EmptyState`, `ShopImage`/`ShopCoin`, `TransitionLink`, `directionsUrl`/`telHref`; `components/ui/OfferCard`
  is the reference's small photo card (shop page carousel). Detail's open status, phone and address: `loadShopLanding(shopCode)`.
- **Slots:** `MemberShopPage.tsx` (offers carousel, C-74) and `ShopLanding.tsx` ("Today's offer", cards row).
- **References:** mobile `Moz Rewards_ Golden Offers in London.png`, `Brew & Bloom Brunch Offer.png`; desktop `Moz Rewards Offers
  Marketplace.png`, `Moz Rewards Brunch Offer Dashboard.png`. Not built: the sort menu, 10/25 km, "Ending today" (not in PRODUCT §8/the brief).

## 9. Step E notes (written 4 Dec, after step D)
- **Built:** `/offers`, `/offers/[id]`, the shop page carousel (C-74), the landing's "Today's offer"; UI in `src/features/offers-feed/`;
  `tests/e2e/offers-feed.spec.ts` seeds through `/api/test/offers`. Screens inspected at 320/390/1440 (landing at 1440 only).
- **`/offers` initial JS:** 202.0 → 196.0 KB gzip (`ShopCoin` split from `next/image`, no `next/form`). The category tables left the
  bundle after that reading: not re-measured. Target 170 KB; the 15% judgment ends at 195.5 KB and needs a DECISIONS line plus
  `judgment` on the `offers` route in `tests/perf/lighthouse.spec.ts`.
- **`/offers` LCP:** 3.61 s simulated (limit 2.5 s) in all three runs; the element is the first Drop's photo, painted at about 150 ms
  unthrottled. Open: is it KI-86's simulation effect? One run with `throttlingMethod: "devtools"` answers it (temporary edit, never committed).
- **Other routes, before → after step D** (ceilings: C-91): landing 167.4 → 168.6 KB (162), shop page 220.3 → 223.4 KB (219.5). Step D's
  share is 1.2 and 3.1 KB: trim it. Join 174.6 KB and Wallet 196.0 KB (194) were over before it (FOLLOWUPS).
- **Left:** the two measurements above, `pnpm gate:task`, criteria walk, CARRIED rows, landing.
