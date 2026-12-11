# P4-01 plan — Listings (marketplace): create, browse, detail, manage

Lane A, 🔒 (security design check before building; full diff review before the tick). Brief: `docs/phases/P4.md` § P4-01.
Steps land as lettered commits on `wip/P4-01`; progress files are written once, in the closing commit.

**§9 (security design check, 10 Dec) overrides §1–§7 wherever they differ.**

## 1. Data model (one migration, `drizzle/0121_p4_01_listings.sql`, renumbered by the second lander)

| Table | Columns (main) | Notes |
|---|---|---|
| `listings` | `id`, `seller_id` → users (cascade), `status` enum `pending_review · active · sold · ended · removed`, `title` (1–70), `description` (1–1,000), `price_pence` int ≥ 0 ≤ 10,000,000, `category` text, `area_label` text (≤ 40), `area_district` text NULL (outcode, upper-case), `area_point` geography(Point) NULL (district centroid, never a buyer's), `seller_type` `private · business`, `business_name` / `business_address` (both required iff business), `contact_phone_enc` + `contact_phone_key_id` (AES-256-GCM, key id; both or neither), `expires_at`, `ended_at` NULL (sold / ended / removed / deleted), `version` int (optimistic lock), timestamps | CHECKs for every limit; `ended_at` drives the 30-day purge; trigram GIN on `title || ' ' || description`; keyset index `(created_at DESC, id DESC) WHERE status='active'`; GiST on `area_point` |
| `listing_photos` | `listing_id` → listings (cascade), `upload_id` → uploads (restrict), `position` 0–4 | PK (listing_id, position); unique upload_id; ≤ 5 per listing (CHECK position 0–4) |
| `listing_reveals` | `id`, `listing_id`, `viewer_id`, `created_at` | table only (P4-03 writes it; RLS: none for moz_app yet) |
| `user_blocks` | `blocker_id`, `blocked_id` (both → users, cascade), `created_at` | PK (blocker, blocked); CHECK blocker ≠ blocked; separate from admin `account_blocks` |
| `uploads` (altered) | `shop_id` becomes NULL-able; new `owner_user_id` → users (cascade) | CHECK: `purpose = 'listing'` ⇔ `shop_id IS NULL AND owner_user_id IS NOT NULL`; every existing purpose keeps `shop_id NOT NULL` |

- **Active = DB rule:** a listing counts towards the 3 while `status IN ('pending_review','active') AND expires_at > now()` (held-for-review counts: DECISIONS). Enforced by a BEFORE INSERT/UPDATE trigger that takes `pg_advisory_xact_lock(hashtext('listings:'||seller_id))` then counts; over → `RAISE` with a fixed SQLSTATE/constraint name the service maps to the friendly refusal. 10 parallel creates serialise on the lock: exactly 1 of 9 extra succeeds for a seller with 2.
- **Photo guard trigger** on `listing_photos` INSERT: the upload is `purpose='listing'`, `status='ready'`, `owner_user_id = listings.seller_id`; else refused (defence in depth behind the service check).
- **RLS (moz_app, `app_user_id()`):** `listings` — SELECT own rows (any status) + other sellers' rows where `status='active' AND expires_at > now()` and no `user_blocks` row either way; INSERT/UPDATE/DELETE only own rows (`seller_id = app_user_id()`), UPDATE never changes `seller_id`/`status` to `removed` (column grants: status transitions through the service only: `sold`, `ended`; `removed` is P4-04's moderator path). `listing_photos` follows its listing. `user_blocks` — own rows (blocker) only. `uploads` — new `uploads_owner_*` policies: `owner_user_id = app_user_id()` for read/insert/update of `purpose='listing'` rows. Visitors (moz_rls public read role) — a `SECURITY DEFINER` read function or `moz_rls` SELECT policy limited to active, unexpired listings and the columns a card/detail shows (no `contact_phone_enc`, no `seller_id` beyond what's needed for the profile link — see §4).
- **Column grants:** `contact_phone_enc`/`_key_id` are never selected by the public/browse queries (explicit column lists; a test greps the browse SQL); moz_rls gets no grant on them.

## 2. Content settings read API (`src/server/services/content-settings.ts`, lane A creates, P4-09 adds the editor)

- One module: `readSetting(key)` with a zod schema per key; invalid or missing stored value → the seeded default (never throws to the page); cache in redis-cache 60 s, key `cs:<key>`, `bumpContentSetting(key)` for P4-09. Redis down → read the DB.
- Key `marketplace_categories`: array of 10 `{ slug, label }` (PRODUCT §13 list), seeded by `seed.ts`. Create/edit validate the category slug against the current list (server-side).

## 3. Photos (P2-05 pipeline extended to customer-owned uploads)

- New purpose `listing`. `issueListingUpload(customerScope, { contentType, size })`: presigned PUT to `incoming/users/<userId>/<uploadId>` (key from the row, never the request), same 8 MB / content-type / magic-byte / sharp re-encode / EXIF-GPS strip / pixel limit; variants to `public/listings/<userId>/<uploadId>/` served from `cdn.`.
- Limits now: presigned-URL requests 20 / 10 min / user fail closed; ≤ 20 open uploads per user (P4-02 adds the storage quota). Unattached `listing` uploads are swept by the existing sweeper (24 h).
- `/market` joins `UPLOAD_PAGE_PATHS` (CSP `connect-src` gets the storage origin there only).
- Attach: the service checks each upload id is the caller's own `listing` upload and `ready` (another user's id → FORBIDDEN, nothing attached; still processing → "still uploading", form keeps fields; rejected → message per reason).

## 4. Services and actions (`src/server/services/listings.ts`, actions in `src/features/marketplace/actions.ts`)

All via `defineAction` + `requireCustomer`; flag `marketplace` (new key in `FLAGS`, default off; env override) checked first → NOT_FOUND when off (routes 404, nav entry hidden).

| Action | Walls | Limit (fail mode) |
|---|---|---|
| create | 18+ confirmed (`customer_profiles.is_adult_confirmed`), not `users.blocked_at`, not erased; zod schema; category in settings; area validator; business fields; rules ticked; photos own+ready; DB 3-active trigger | 10 / UK day / user (Redis counter keyed by London day, `londonDay(now)`; **fails closed** 503 + Retry-After, as brief) + 30 / min / user burst |
| edit | owner (RLS + service), `version` matches (stale → CONFLICT "changed elsewhere, reload"), same validation; re-pending not in P4-01 (P4-04 keyword re-check) | 30 / min / user, closed |
| renew | owner; `expires_at = now()+30d`; re-enters the 3-active rule (trigger) | same |
| mark sold / delete | owner; sets `status`, `ended_at = now()` (delete is soft: `status='ended'`, row purged by retention; photos unlinked from view at once) | same |
| block / unblock | caller ≠ target; target exists and is a customer | 30 / min / user, closed |
| browse/search/near/detail/profile (reads) | flag; RLS; expiry + block filter in SQL | public reads 300 / min / IP fail open |

- **Area validator** (`src/lib/marketplace/area.ts`, pure): accepts a postcode district (outward code, `^[A-Z]{1,2}\d[A-Z\d]?$` normalised) or a town (letters, spaces, `'`, `-`, 2–40 chars, no digits); refuses a full postcode (outward + inward), anything with a digit that isn't a district (house numbers), or > 40 chars. A district gets a centroid from the postcode provider's outcode lookup (postcodes.io `/outcodes/<d>`, fixture provider in tests); a town has no centroid and never appears in near-me results (DECISIONS: simplest sensible; PRODUCT says "postcode district distance").
- **Seller name:** first name + initial from `customer_profiles.full_name`, or the business name; computed in SQL/service, surname, email and phone never leave the server. Seller profile URL uses an opaque listing-scoped/profile token? → **Simplest:** profile by `seller_id` UUID (not guessable, not an identifier anyone can use elsewhere); profile only shows sellers with ≥ 1 visible listing (else 404), so it is no user directory.
- **Phone:** sealed with `sealField(keyring, digits, "listing.contact_phone:<listingId>")` (context binds to the row); UK mobile/landline validated and normalised before sealing; never returned by any P4-01 read (P4-03 reveals); logger redaction list gains `contactPhone`; a test spies the logger and Sentry `beforeSend`.
- **Search:** `%`/`_` escaped (`escapeLike`), trigram `ILIKE`/`similarity` on title+description; query ≤ 80 chars. **Near me:** buyer types a district or full postcode → reduced to its district → outcode centroid (lookup cached by district only, the existing 24 h postcode cache) → `ST_DWithin` 25 km, nearest first; the buyer's district is never stored, logged or put in a data-cache key (anonymous browse cache keys hold category + cursor + query hash only; near-me never cached).
- **Expiry:** every read filters `expires_at > now()` and `status='active'` (not only a job); an ended detail URL renders "This listing has ended" (no reveal, no contact).
- **Pagination:** keyset `(created_at, id)` cursor, page 24; base64url JSON cursor validated by zod.

## 5. Retention, DSAR, erasure

- Retention rule `listings`: delete listings with `ended_at` (or `expires_at` if never ended) older than 30 days → `listing_photos` cascade; their uploads marked `discarded` and storage prefixes deleted by the existing sweeper path (objects gone by day 31; injected clock test day 29/31). Registry row "Marketplace listings" → `by: "retention"`.
- DSAR export: the customer's listings (title, description, price, category, area, seller type, business fields, status, dates; phone decrypted for the owner's own export), photos as URLs, blocks they made.
- Erasure: listings + photos + blocks deleted at once (trigger or erasure repo), uploads discarded.

## 6. Failure modes

| Failure | Behaviour |
|---|---|
| Redis down on create | 503 + Retry-After (daily limit fails closed); reads fall back to DB |
| Postcode provider down on create with a district | listing saved without a centroid? **No:** refuse with "We couldn't check that area, try again" (so near me stays truthful); town entries unaffected |
| Postcode provider down on near me | friendly message, the normal feed still shows |
| Field-crypto key missing | create fails closed (500 logged without the number) |
| Photo still processing at publish | "A photo is still uploading" — nothing saved, form keeps fields |
| Seller erased/blocked mid-view | next action refused; listing gone on reload (RLS/filters) |

## 7. Authz matrix entries (cross-user case each)

create / edit / renew / sold / delete / block / unblock / issue-listing-upload × owner, other customer, visitor, shop staff, moderator, admin: only the owning customer (or any signed-in customer for create/block) succeeds; staff, admins and visitors get FORBIDDEN/UNAUTHENTICATED; edits on another's id → NOT_FOUND with no change.

## 8. Steps

- **A** plan + design check (this file), DECISIONS.
- **B** migration (tables, triggers, RLS, uploads alter), schema, content-settings API + seed, `marketplace` flag; integration tests for the 3-active trigger (parallel), RLS, photo guard.
- **C** upload pipeline for `listing` (issue, worker variants, sweeper, CSP path); EXIF test.
- **D** listings service + actions (create/edit/renew/sold/delete, area, phone sealing, daily limit with DST tests), authz matrix.
- **E** reads: home, search, category, near me, detail, similar nearby, seller profile, block/unblock (+ Me entry), expiry and block filters.
- **F** retention, DSAR, erasure hooks.
- **G** screens 9–11, seller profile, My listings (Molten look, m09–m11 / d09–d11), E2E `[J9][P4-01]`, Report/Block E2E, grid E2E; screenshots 320/390/1440.
- **H** gate:task, security-reviewer diff review, landing.

## 9. Security design check (10 Dec 2026): resolutions (override §1–§7)

`security-reviewer` design check: 8 MUST, 13 SHOULD, 13 LOW. All MUST and SHOULD are taken into the build as below; LOW as noted.

**MUST**
1. **Photo attach / release.** `uploads_guard` gains a `listing` branch: moz_app may set `attached_at` only when a `listing_photos` row naming the upload exists in the same transaction, the upload is `ready`, not released, and `processed_at > now() - 20 h`; it may set `released_at` only as owner and only when no `listing_photos` row refers to it. Every unlink (edit remove/replace, end/delete, retention purge, erasure) releases in the same transaction. Sweeper safety net: a `listing` upload attached but referenced by no `listing_photos` row for > 24 h is released.
2. **Storage keys.** One key function over `{ purpose, shopId | null, ownerUserId | null, id }` (`incomingKeyOf`, `variantPrefixOf`); `UploadRecord` and `SweepRow` carry `ownerUserId`; no `!` on `shopId`. Listing keys: `incoming/listings/<uploadId>`, private variants `listing-photos/<uploadId>/`, public copy `public/listings/<uploadId>/` (no user id in any path). Tests: sweep, retention and erasure each delete a `listing` upload's MinIO objects.
3. **`listings_guard` trigger** (moz_app): INSERT forces `created_at = now()`, `expires_at = now() + 30 d`, `ended_at` NULL, `version = 1`, and decides `status` itself (`pending_review` for a seller's first 3 listings ever, else `active`; P4-04 adds the keyword hold); UPDATE allows only the content columns + `version + 1`, and the transitions `active|pending_review → ended`, `active → sold`, renew (`expires_at = now() + 30 d` while `active`); never to `active` or `removed`; nothing at all on `sold`/`ended`/`removed` rows.
4. **Blocks both ways.** `app_blocked_between(a, b)` STABLE SECURITY DEFINER (narrow owner role, SELECT on `user_blocks` only) used by policies and read definers; index `(blocked_id, blocker_id)`; `user_blocks` SELECT stays blocker-only.
5. **Near-me privacy.** `lookupOutcodePrivately` (no cache, no value in logs, regex-checked, `encodeURIComponent`) mirroring `lookupPostcodePrivately`; the district travels only in a server-action POST body; the near-me cursor holds `(distance, id)` only.
6. **No unmoderated public images (fixed, not accepted).** `listing` joins `PRIVATE_PURPOSES`: variants are written to the private bucket. A worker job copies them to `public/listings/<uploadId>/` when the listing becomes `active` (outbox row in the same transaction) and deletes the public copy when it ends or is removed. The owner's form and their own pending listing preview through short-lived signed URLs; cards and detail show a photo only once published.
7. **No internal ids in public URLs.** A random `seller_code` (crypto-random, unique, on `customer_profiles`) addresses the seller profile; block/unblock take a listing id or seller code and answer the same whether or not the target exists; variant paths carry the upload id only.
8. **Erasure and the phone column.** `customer_erase()` (CREATE OR REPLACE of the latest) deletes the user's listings, `listing_photos`, `user_blocks` both ways, releases their `listing` uploads and expires open ones (grants for `moz_erasure`); the image job refuses an upload whose owner is erased or blocked. `REVOKE SELECT (contact_phone_enc, contact_phone_key_id) ON listings FROM moz_app`; owner edit/DSAR reads go through a definer checking `seller_id = app_user_id()`; P4-03's reveal will be a definer that checks 18+, blocks, active and writes `listing_reveals`.

**SHOULD** (all built): customer-scope upload policies (`app_scope() = 'customer'`, `purpose = 'listing'`, `shop_id IS NULL`, owner = requester = `app_user_id()`), and `app_scope() = 'customer'` on every listings/`user_blocks` policy · customer submit/state endpoints + image job customer branch, rate-limited, authz rows · 3-active trigger fires only when a row enters the counted set, counts excluding `NEW.id` in a definer, asserts READ COMMITTED · daily 10 via the review-help London-day INCR + EXPIRE 48 h script on redis-queue, reserved before insert and refunded on refusal; DB double-count from `created_at` under the same advisory lock · composite FK `(upload_id, seller_id) → uploads(id, owner_user_id)`; moz_app UPDATE on `listing_photos(position)` only · `listings.contact_phone_enc` in `ENCRYPTED_FIELDS`, context `listings.contact_phone|<id>` via `field-keys.ts`, E.164 only, never in audit payloads · ids-only `moz_rls` definers for trigram search and `ST_DWithin`; queries < 3 chars skip trigram; statement timeout · signed-in customers never read the anonymous cache; cached pages re-filtered by status/expiry at read time · non-owners get one 404 for pending/removed/missing; "This listing has ended" (state only) for sold/ended/expired · blocked or erased sellers' listings excluded in the read definers (test) · **`marketplace` flag forced off in production** until a readiness constant P4-05 sets (CARRIED row to P4-05) · business field and price CHECKs, strict size-limited cursor schema · authz matrix incl. non-owner pending/removed detail, My listings, upload submit/state, moderator/admin; an "RLS without the app filter" test per new policy.

**LOW:** `hashtextextended` for the advisory lock (done in build) · `listing_reveals` RLS enabled + forced with an own-read policy (build) · `purpose::text` comparisons and NOT VALID → VALIDATE for the new CHECKs (build) · `UPLOAD_PAGE_PATHS` narrowed to the create and edit routes (build) · area validator NFKC + Latin letters; street words accepted (DECISIONS) · bidi, zero-width and control characters refused in text fields (build) · CARRIED to P4-04: numbers/URLs/emails in descriptions, edits of active listings re-enter review, `removed` snapshot past the purge · `uploads.owner_user_id` ON DELETE RESTRICT, seeds delete objects first (build) · `cdn.` Cache-Control checked against the day-31 purge (FOLLOWUPS if longer) · DSAR blocks export display name + date only (build) · `readSetting` re-validates after a cache read (built in `contentSettingValue`) · optional 18+ DB second wall in the listings INSERT guard (build: cheap) · blocks capped at 500 per user (build).
