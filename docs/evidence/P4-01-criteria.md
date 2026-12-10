# P4-01 criteria walk (steps H1–H2, 11 Dec 2026, lane A)

Written in step H1 before the rebase onto main `443e2e80` (lane B's P4-07); re-checked in step H2 after it. The rebase
renumbered P4-01's migrations to 0122–0125 (+ `drizzle/concurrent/` 0122, 0125); the migration numbers below are the
new ones. Every criterion and edge case below was re-checked against the rebased branch by the gate run (all its
integration, authz, unit and E2E files are in the counts).

Branch `wip/P4-01` (rebased onto `443e2e80`, HEAD before H2 `36a7163c`). Brief: `docs/phases/P4.md` P4-01. No CARRIED row targets P4-01
(PROGRESS CARRIED table and `progress/CARRIED_LATER.md` read; C-212 and C-213 come from P4-01 and target P4-04 / P4-05).
Gate (step H2, 11 Dec, on `36a7163c` + the H2 docs): `pnpm gate:task` — typecheck, lint, format:check, test:titles:strict
PASS; test-unit 4657/0/11/0; test-int 6675/0/0/0; db:release-check, production build, check:bundle, sast, lint:sh PASS;
e2e P4-01 (Linux Chromium) 18/0/0/0; e2e perf P4-01 0 specs (none tagged). Its last step, "working tree unchanged",
failed because these docs were edited while it ran (no code changed); the gate re-runs on the H2 commit for the stamp.

Test files (all `[P4-01]`): integration `listings`, `listings-db`, `listing-reads`, `listing-own`, `listing-lifecycle`,
`listing-uploads`, `content-settings`, `rls`, `key-rotation`; authz `listings`, `listing-uploads`, `market-routes`;
unit `src/lib/marketplace/{area,listing,feed}.test.ts`, `src/features/marketplace/{sell-model,view}.test.ts`,
`routes.test.ts`, `flags.test.ts`; E2E `marketplace.spec.ts`, `marketplace-sell.spec.ts`.

## Acceptance criteria

| # | Criterion | Evidence | Verdict |
|---|---|---|---|
| 1 | 4th active refused by the DB under 10 parallel creates; 11th/day refused; Redis down → 503 + Retry-After | `listings.test` "10 parallel creates by a seller with 2 active → exactly 1 succeeds; 9 get the friendly refusal, no row or photo link", "the 11th create in one UK day is refused", "the database counts today's listings too", "Redis unreachable → … 503 with Retry-After, nothing written"; `listings-db.test` "10 parallel creates … exactly one succeeds"; authz "the create action fails closed when Redis is down" | met |
| 2 | Expired hidden from home, search, category, similar, profile; detail "This listing has ended" with no Reveal; renew = now + 30 d, owner only | `listing-reads.test` "an expired listing leaves home, search, category, similar and the profile; its page says it has ended", "a visitor's cached page drops a listing whose time ran out"; `listings.test` "renew sets expires_at to now + 30 days … only the owner can renew"; E2E "a listing page: … ended and unknown listings". Reveal is P4-03's (not on the page) | met |
| 3 | Contact data purged 30 days after end: day 29 present, day 31 row, photo objects and number gone | `listing-lifecycle.test` "day 29 kept, day 31 gone: the row, its sealed number, its photo rows and objects, its reveals" (injected clock) | met |
| 4 | Area: town or district only; full postcode / house number refused server-side; Business needs name + address, labels | unit `area.test` (district, town, "Town, DISTRICT"; refuses `NW1 7AB`, `SW1A 1AA`, `12 High Street`); `listing.test` "a Business seller needs a business name and address"; `listings.test` "a town has no centre …; a Business seller's name and address are kept"; labels in E2E grid + `listing-1440` screenshot ("Private seller", "Business") | met |
| 5 | First name + initial or business name; never surname, email, number in HTML | unit `listing.test` / `feed.test` "seller name … never the surname"; `listing-reads.test` "detail shows … never the surname, email or number", "a private seller's profile: first name + initial"; screenshot `listing-1440` ("Aisha K.") | met |
| 6 | Number AES-256-GCM with key id; no plaintext digits in the row; never in logs/Sentry | `listings.test` "the contact number is sealed with the listing's own context: no plaintext digits in the row", "creates, edits, a refused create and a crashed create (key missing) log no digits; the error carries none" (logger spy + the error Sentry would get); `listing-uploads.test` "the listing contact number is a registered encrypted field"; `key-rotation.test` | met |
| 7 | No 18+ → refused server-side; `blocked_at` can't create/edit/renew; P4-04 suspension | `listings.test` "without 18+ confirmation the create is refused server-side", "an admin-blocked account can't create, edit or renew", "an erased account can't create"; `listings-db.test` "refuses a seller without the 18+ confirmation". Marketplace suspension is P4-04's own criterion ("Suspension blocks listing, editing and reveal"; DECISIONS 10 Dec "P4-01 step D") | met (suspension → P4-04 brief) |
| 8 | Blocked seller absent from home, search, similar, profile; unblock from Me restores; own table | `listing-reads.test` "home, search, near me, similar and the profile drop a blocked seller for both sides; unblock restores", "RLS alone (no app filter) hides a blocked seller's listings both ways"; `listings-db.test` "a block hides listings both ways"; E2E "seller profile: Report and Block; … Me unblocks"; table `user_blocks` (0122) | met |
| 9 | Field limits by zod and DB checks; price 0 → "Free" | unit `listing.test` (title 1–70, description 1–1,000, price negative/fractional, 6th photo, Rules box, unknown fields, "price label: 0 is Free"); `listings.test` "a category outside the content setting is refused"; DB CHECKs in 0122; E2E grid shows "Free" | met |
| 10 | Only own ready uploads attach (other's → FORBIDDEN, nothing attached); served variant has no EXIF/GPS | `listings.test` "another user's upload id → FORBIDDEN: no listing, nothing attached (cross-user)"; `listings-db.test` "takes the seller's own ready, unreleased listing upload; never another's"; `listing-uploads.test` "… processed privately with no EXIF or GPS" (reads the metadata), "streams the owner's ready photo (… no EXIF)" | met |
| 11 | Owner-only edit/sold/renew/delete: other customer, visitor, staff → FORBIDDEN/404, no change | authz `listings.authz.test` "owner-only: another customer's edit, renew, sold and delete answer NOT_FOUND and change nothing" (+ matrix rows for visitor, staff, moderator, admin); `listings.test` cross-user cases; `listing-uploads.test` "another customer and every shop team are refused" | met |
| 12 | Trigram search with `%`/`_` escaped; near me by district centroid, district never stored/logged/cached | `listing-reads.test` "finds words in the title or description; % and _ are text, not wildcards", "nearest district first within 25 km", "the buyer's district reaches no log line, no redis-cache key or value, and no answer"; unit `feed.test` cursor carries metres and id only | met |
| 13 | Flag off → every Market route 404, nav entry hidden | authz `market-routes.authz.test` "flag off: every Market URL is a real 404 from the layout", "production: the Market stays off whatever the environment says (C-213 until P4-05)"; `listings.authz.test` "with the marketplace off, every listing, read and block action answers NOT_FOUND"; `routes.test` `customerNav(false)` drops `/market` | met |
| 14 | Listings and photos in DSAR export and erasure; retention row "30 days after end" | `listing-lifecycle.test` "deletes their listings, photos and files, blocks both ways and seller record", "lists each listing's photo files … in files/", "the export zip holds those files, byte for byte"; `listing-uploads.test` "exports the customer's listings with the number opened, …"; retention rules `listings`, `listingPhotos`, `listingReveals` (DECISIONS 10 Dec "P4-01 step F") | met |

## Edge cases

| Edge case | Evidence | Verdict |
|---|---|---|
| Held for review counts towards the 3 | DECISIONS 10 Dec "P4-01" (1); `listing-own.test` "the sell form's standing counts live and pending unexpired listings (the database's 3)"; `listings-db.test` 3-active wall | met |
| Renew an expired listing while 3 others are active | `listings.test` "renewing an expired listing while 3 others are active is refused by the same limit"; `listings-db.test` "an expired one only under the 3-active wall" | met |
| Daily count at 23:59:59 / 00:00:00 UK, both DST days | `listings.test` "daily count at the London day's edges (… both DST change days)", "Retry-After … 23 h on the spring-forward day, 25 h on the fall-back day" | met |
| Photo still processing at Publish | `listings.test` "a photo still processing → 'still uploading'"; the form keeps its fields and Publish waits while a photo uploads (`SellForm.tsx` `if (busy \|\| uploading) return`; code reading, no E2E of this path) | met (client part by code reading) |
| Photo rejected by the pipeline | `listings.test` "rejected, released or stale → 'couldn't be used'" | met |
| Emoji, RTL, `<script>` stored as text, rendered escaped | unit `listing.test` "refuses control characters but keeps RTL text, emoji and markup as plain text", "emoji count once"; screenshot `listing-1440` shows `<script>alert("x")</script>` as text | met |
| 10,000 listings: keyset pages, no dupes/gaps as new listings arrive | keyset order and cursor tested at page scale: `listing-reads.test` "keyset pages: no duplicates or gaps when new listings arrive between pages", "near me pages by distance, newest first within a district, with no duplicates or gaps" (step H1: a listing posted between pages), "search pages keep their order". No run at 10,000 rows | NOT VERIFIED at 10,000 rows → CARRIED **C-216** (P4-10, `test:scale`) |
| Empty search / nothing nearby | E2E `marketplace.spec` "Nothing matches: the empty state" (`market-empty`, "No listings match"); nothing nearby renders "Nothing within 25 km" with a way back to all listings (`MarketBrowser.tsx`, code reading; the near-me empty answer `[]` is tested in `listing-reads.test`, far listings never show) | met (near-me empty screen by code reading) |
| Seller erased or suspended while the detail is open | `listing-reads.test` "an admin-blocked or erased seller's listings leave every view"; Block on a gone target answers the same ("block and unblock answer the same for an unknown listing"); suspension is P4-04's | met (suspension → P4-04) |
| Unknown postcode district for near me | `listing-reads.test` "the buyer types a district or full postcode; unknown and unavailable are answered kindly" | met |
| Two tabs editing the same listing | `listings.test` "two tabs: the stale save is refused with 'changed elsewhere, reload' and changes nothing" | met |

## Tests and Verify

- Unit, integration, authz matrix and the three E2E specs named by the brief: present and green in the step H2 gate (counts above). E2E `[J9][P4-01]` create → pending review: `marketplace-sell.spec` "a customer sells an item with a photo: it waits for review"; grid 2 at 390 / 4 at 1440: `marketplace.spec` "[J9] a visitor browses the Market"; Report and Block: "seller profile: Report and Block".
- Screenshots 320 / 390 / 1440 (`.artifacts/screens/P4-01/{market,listing,seller,me-blocked}-*`, `report-sheet`; `.artifacts/screens/J9/{sell-empty,sell-filled,sell-edit,mine}-*`; per project). Inspected 11 Dec (steps G1/G2 runs): `market-1440`, `listing-1440`, `sell-filled-1440`: layout, grid, labels and escaped markup as specified; at 1440 the hover-opened rail covered the left column, fixed in step H1 (the shots park the pointer and wait for the rail to close); re-inspected 11 Dec (step H2, the gate's run, `chromium` project): `market-{320,390,1440}`, `listing-{320,1440}`,
  `seller-1440`, `me-blocked-390`, `sell-filled-{320,1440}`: rail closed at 1440 (no overlap), grid 2 columns at 320/390 and
  4 at 1440, price chips incl. "Free" and "£120.50", "Private seller"/"Business" labels, `<script>` shown as text, "Aisha K."
  only, safety box, Report/Block on the seller profile, Me's Blocked sellers with Unblock. In full-page shots the fixed
  bottom nav, rail and backdrop are drawn at the viewport's place mid-page (capture artefact, not layout).
- Staging: one listing photo uploaded and served from `cdn.` without EXIF: NOT VERIFIED (needs H-08b, the staging R2 + `cdn.` set-up) → CARRIED **C-217** (P4-10, with C-100/C-127). The FOLLOWUPS `[P4-01 F]` `cdn.` Cache-Control check needs the same and goes with it.
- Step H1 change: near me and similar nearby order equal distances newest first (`listing_feed_near`, 0124 after the renumbering, `ORDER BY d.m, d.id DESC`, keyset flipped); FOLLOWUPS `[P4-01 G2]` struck.
- Step H1 security review fixes (task diff review, 4 MEDIUM, no BLOCK/HIGH): M1 Market per-IP limit (`src/proxy.test.ts` "[P4-01] proxy: the Market's public pages have a per-IP limit"); M2 the sweep withdraws public copies of run-out or blocked sellers' listings (`listing-uploads.test` "withdraws the public copy of a listing that ran out or whose seller was blocked"); M3 `listing_admit` own-listing check (`listings-db.test` "listing_admit (definer) admits only the calling customer's own listings"); M4 no DELETE for moz_app (`listings-db.test` "… the web role deletes none", `db-foundation.test` grants); L6 cache bump (`admin-customers.test` "[P4-01] both replace the Market feed cache generation", `listing-lifecycle.test` erasure); L9 raw cap (`listing.test` "an oversized raw text is refused").
- Security review lows carried: L7 (listing-upload quota + 18+/blocked gate on `issueListingUpload`) → CARRIED **C-214**
  (P4-02); L8 (reveal log retention past the listing) → CARRIED **C-215** (P4-03). Re-review L-new (fixed 48 h resync window)
  → FOLLOWUPS `[P4-01 H2, re-review L-new]`, owner P4-A close.
- Customer shell `@visual` baselines (darwin, step H2): `shell-customer-{390,1440}-chromium-darwin.png` regenerated on the
  Mac with the Wallet's Stack the Gold card (lane B's P4-06; SIGNALS 10 Dec 21:00) and the Market nav entry; inspected:
  same content as lane B's linux pair (which already shows both), so the linux pair is unchanged.

## Verdict

14/14 acceptance criteria met; 10/11 edge cases met (two parts by code reading, as noted); NOT VERIFIED: 10,000-row
paging (C-216) and the staging `cdn.` photo check (C-217). Security lows L7/L8 carried as C-214/C-215.
