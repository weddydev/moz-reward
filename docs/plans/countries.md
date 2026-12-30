# Phase IC: more countries, the bare minimum for real use

**Status: approved by talha.syed on 27 Dec 2026, with "just the bare minimum". Not started.** Anything not written here is not built: a new idea goes to `progress/FOLLOWUPS.md`, unless a shop or customer in these countries can't join, earn, redeem or be billed without it.

**29 Dec 2026, talha.syed: the client has agreed; build everything, block nothing.** All features work in all three countries. Legal, privacy and invoice wording is written by Claude as a draft and keeps its "Draft — requires legal review" status; the client deals with the solicitor and advisers, talha.syed only passes messages on. **All three countries are on, on staging and on production, and stay on when it opens to real customers.** The switch per country remains, to turn one off if ever needed.

**Goal:** real shops and customers in Saudi Arabia, India and Pakistan can use the live app beside the UK. There is no other country (talha.syed, 27 Dec). English only. Google Play availability is not part of this (talha.syed, 27 Dec). Featured places are paid (talha.syed, 27 Dec).

**Rule (talha.syed, 29 Dec):** each country has its own switch on production, and all three are on. No country waits for a legal sign-off of its own: the client's one written approval comes before production opens at all (`go-live.md` §2).

## What exists (demo, staging only)
Shop country on `/join`, approval, pin and postal code, phone numbers, money format, opening hours, announcement times, quiet hours, listing currency. `DEMO_MODE` turns all of it on and production refuses it (`src/server/env.ts`, `src/lib/countries.ts`).

## What we build

| Step | What | Share (estimate) |
|---|---|---|
| **IC-1 Switch per country** | A setting naming the countries that are on (`SHOP_COUNTRIES`, UK always), apart from `DEMO_MODE`, which keeps only the demo badge and notice. The server decides, as today | 10% |
| **IC-2 Each country sees its own shops** | Offers, shop search and Featured show one country at a time (today they mix all of them, and all share the 3 Featured places). A plain country choice, starting from the customer's own shops, remembered on the device. 3 Featured places per country. Near me outside the UK uses the phone's location only | 20% |
| **IC-3 Happy hours on the shop's clock** | Today an owner outside the UK has to enter them in London time. Existing UK windows don't change | 10% |
| **IC-4 Law and privacy** | See below | 25% |
| **IC-5 Billing** | The amount paid, the invoice and the credit note in the shop's currency (today pounds only); the shop's tax number on the invoice; no UK VAT line for a shop outside the UK, with the wording the accountant gives. Featured payments in the shop's currency too, still without an invoice from the app. Payment stays as it is: outside the app, recorded by an admin | 20% |
| **IC-6** | Dropped: no country beyond these three and the UK (talha.syed, 27 Dec). The number isn't reused | – |
| **IC-7 Check and release** | One full journey per country (apply, approve, join, earn, redeem, Featured, invoice), automatic tests, security review of IC-4 and IC-5, staging, then a real phone | 10% |

### IC-4 in detail
1. **A section per country** in the Privacy Policy, Terms of Use and Shop Terms: who runs the service, what is kept and why, that data is stored in the UK, the person's rights, how to complain and to whom, how gold is earned, redeemed and expires.
2. **Agreement recorded:** the customer agrees to the terms before joining and the version agreed is stored; the same for shops on `/join`.
3. **18 and over outside the UK.** India needs a parent's proven consent for anyone under 18. Asking for 18+ avoids building that. The UK stays at 13+.
4. **The Market stays UK only at first.** Person-to-person selling brings its own set of laws per country, and nobody needs it to earn and redeem.
5. **Paid places say so:** "Featured" becomes "Featured · Ad" everywhere, the UK included, because the places are paid.
6. **Our own records:** a short part per country in the existing data protection assessment and list of processing, no new documents.
7. A named contact for privacy complaints (one person can serve every country, if the adviser agrees).
8. **Where the data is stored:** the steps in the section below.

### The law, as found on 27 Dec 2026 (not legal advice; an adviser confirms)
- **Saudi Arabia:** the data protection law (PDPL) is enforced and covers foreign companies. Since October 2026 companies abroad can register with the regulator (SDAIA); draft rules would make it a duty for those moving data abroad. Terms on earning, redeeming and expiry must be accepted by a clear action. A new consumer law starts around the end of May 2027 (exact date unconfirmed); the e-commerce law applies until then.
- **India:** the data protection act (DPDP) applies to foreign companies serving people in India; its main duties start 13 May 2027. Before that, older rules with a named complaints officer.
- **Pakistan:** no general data protection law yet, only a draft. The cybercrime law (PECA) punishes disclosing personal data without permission.
- **Tax on our invoices:** in Saudi Arabia and India a VAT/GST-registered shop usually accounts for the tax itself. Shops that aren't registered, and Pakistan, are open questions for the accountant.

### Where the data is stored (checked 27 Dec 2026; not legal advice; **approved by talha.syed, 27 Dec**)

Our server is in London, files and backups are in Europe, email and error monitoring use US companies. **No rule in force found that makes a private company like ours keep the data only in Saudi Arabia, India or Pakistan.** Each has something else we don't do yet, or something coming:

| Country | Today | What we lack | Coming |
|---|---|---|---|
| Saudi Arabia | Storing abroad is allowed under conditions (PDPL Art. 29 and the Transfer Regulation). No list of approved countries is published, so a safeguard and a written risk assessment are needed. Two law-firm texts say no local storage duty; one US government page says there is one | The risk assessment, the legal ground, the check whether we must register with SDAIA | Draft of 6 Oct 2026: controllers store personal data in the Kingdom; transfers abroad stay allowed. Not found adopted; in force 60 days after publication if it is |
| India | Storing abroad is allowed; no country is on the blocked list. CERT-In (official FAQ, May 2022): logs may be outside India if handed over in reasonable time (Q35), but "logs and records of financial transactions in Indian jurisdiction" (Q36); a named contact (Q29) | Logs are kept 30 days, India asks for 180; no named contact; serious incidents are reported within 6 hours; whether Q36 touches our records (the app takes no payments) | DPDP from 13 May 2027: abroad stays allowed unless India blocks a country |
| Pakistan | No general law, so no storage rule for us | Nothing found | A draft law would keep "critical" data in the country |

**What we do (part of IC-4, before each country's switch goes on):**
1. London stays the one server. No server per country now.
2. **Saudi Arabia goes on last**, after its adviser has confirmed the legal ground, the risk assessment (Claude drafts it) and the registration.
3. **India:** security logs kept 180 days, a named contact, and the 6-hour report in the RUNBOOK's incident steps.
4. **If the Saudi draft is adopted:** an encrypted copy of the Saudi data on storage inside the Kingdom, if the final text accepts a copy; if not, a separate server there. Built only then. Google Cloud (Dammam) and Oracle (Riyadh, Jeddah) are reported as open there; prices not checked.
5. The privacy pages name London, Europe and the US providers for these countries too.

**The demo on staging:** the Saudi and Indian laws look at whose data it is, not at the word "demo". No real customers use the app now (talha.syed, 27 Dec), so nothing has to change there; until the adviser has answered, the demo in these countries keeps to made-up customers.

**The adviser's questions:** (1) Is collecting directly from a person in Riyadh into London a "transfer", and which ground and safeguard fit an ongoing service? (2) Must we register with SDAIA, with a representative? (3) Has the October draft been adopted, and is a copy in the Kingdom enough? (4) India: does Q36 cover purchase amounts, gold and shop invoices?

### Left as it is, on purpose
Daily limits, streak weeks, expiry and "today" on the dashboard keep changing day at midnight UK time: about 02:00 to 05:30 in these three countries, when most shops are shut, and an expiry always falls later than the date shown, never earlier. Moving all of them touches about 69 files. **Check in IC-7:** shops that are open past 02:00 (Saudi evenings, Ramadan).
**Checked 30 Dec 2026 (`tests/integration/late-night-countries.test.ts`):** in Riyadh the day turns at 02:00 in the British summer and at 03:00 in winter. A shop open past that keeps giving gold and rewards without a break. What the team can notice: a customer who reached the limit of five requests can ask again from that hour, in the middle of the same evening; and the analytics page puts a visit at 01:50 and a reward at 02:10 on two dates in summer, on one in winter. Nothing is lost or counted twice. Not changed (T-31).
Not built: other languages, right-to-left, online payment, local e-invoicing, storing data inside each country.

## What we need from people
- **Client:** a legal adviser per country and who pays; an accountant for the invoice wording; plan and Featured prices per currency; which country first.
- **Badshah:** the country journeys on a phone (part of IC-7), nothing before.

## Order
1. The go-live list comes first. 2. **Lane A's Claude builds this phase (talha.syed, 29 Dec; was lane B)**, whenever its go-live work waits, in two releases: IC-1 to IC-3 first, then IC-4 to IC-7. The security review covers IC-4 and IC-5 once, on the finished diff. 3. The client's advisers read the IC-4 drafts meanwhile. 4. All three are on in production from its first release that has them.

Migrations only add; the UK shops and today's demo shops keep working through every release. The demo shops from these countries stay demo and are not moved.

## Release 1 brief (IC-1 to IC-3)

**Security check, 29 Dec 2026: GO with the "Corrections" at the end of this brief. Read them first; where a step says otherwise, the correction wins.**

Written 29 Dec 2026 from the code on main (`cc5f22d7a`). One branch, one release, five commits in the order A to E; each one builds and passes `pnpm check`.

**Checks (CLAUDE.md "Lean process" 1): the whole release is sensitive**, so `pnpm gate:task` and `security-reviewer` on this brief and on the finished diff. Sensitive parts: A (deploy settings, who may open a shop, which phone numbers are accepted), B (migration, paid places), D (how much gold a request earns). C and E alone would be normal.
**Locks:** none of the `LOCK_REQUIRED` files change (`src/app/layout.tsx` keeps asking `demoModeForRequest()` for the badge). `drizzle/meta/` and `progress/MAP.md` are hot files: rebase just before landing.
**Migration:** one, `0162` (main and every `origin/wip/*` end at `0161` or lower on 29 Dec; look again when starting). It replaces one function; no table, column or row changes.

### Step A · IC-1, the switch
**What changes**
- `src/server/env.ts`: `SHOP_COUNTRIES`, a comma list of `SA`, `IN`, `PK`. The UK is always on and isn't written. Unset or empty = UK only. An unknown code, lower case or a repeat stops the boot with the setting's name.
- `src/server/demo-mode.ts`: `shopCountries()` and `shopCountriesForRequest()` (reads the request headers first, as `demoModeForRequest` does, so no page is prerendered with the build's setting). They replace `allowedCountries(await demoModeForRequest())` in `/join`, `/s/[code]`, `/shops/[id]`, `/me/profile`, `/market/sell`, `/admin/customers` and the actions in `features/{registration,join,customers,marketplace,me,admin/customers}`, and the default in `services/registration.ts`. `offeredCountries(demoMode)` in `src/lib/countries.ts` goes.
- `DEMO_MODE` keeps the badge, the notice, `/demo-terms` and the demo seed, and production still refuses it.
- `src/server/services/application-activation.ts`: approval is refused when the application's country is off (today: always refused in production outside the UK). The admin reads "Shops in India are switched off." instead of the demo wording.
- `scripts/deploy-env.mjs`: `SHOP_COUNTRIES` reaches web and worker. `infra/deploy/staging.env`, `production.env`: `SHOP_COUNTRIES=SA,IN,PK`; `.env.example`: a commented line.
- E2E: a new test flag `shop-countries` opens all three without the badge; `demo-mode` keeps opening both, so today's specs stay as they are.

**Acceptance criteria**
1. Unset: `/join` shows no country choice and a posted `SA` application is refused, as today without demo mode.
2. `SHOP_COUNTRIES=SA,PK`: `/join` offers the UK, Saudi Arabia and Pakistan; a posted `IN` is refused by the server.
3. `APP_ENV=production` with all three boots, accepts and approves a shop in each; no demo badge, and `/demo-terms` is a 404.
4. Staging with both settings behaves as before the release: same countries, same badge.
5. `DEMO_MODE=1` without `SHOP_COUNTRIES` opens no country.

### Step B · IC-2, three Featured places per country (database and admin)
**What changes**
- `drizzle/0162_ic_2_featured_per_country.sql`: `CREATE OR REPLACE` of `featured_slots_guard()`. The count of 3 looks only at slots of shops in the same country as the booked shop. Everything else in the function, the lock, its rights and the policies stay word for word. `shops.country` never changes after approval (0145), so a slot can't move country.
- `src/server/repos/featured-slots.ts`: `overlappingSlots` joins `shops` and takes the shop's country; `SlotShop` and `SlotRow` carry it. `services/featured-slots.ts` passes it to `assertRoom`.
- `src/lib/featured-slots.ts`: the "full" message names the country outside the UK. `src/features/admin/featured/{rows.ts,FeaturedBoard.tsx}`: a row outside the UK shows its country.

**Acceptance criteria**
1. With 3 UK slots running, a Saudi shop can be booked for the same hours; a 4th UK shop and a 4th Saudi shop are refused, by the service and by the trigger alone.
2. Two admins booking the last place of one country at once: one succeeds.
3. After the migration every booked, running, paid and cancelled slot has the same values as before.

### Step C · IC-2, one country at a time
**What changes**
- `src/lib/offers/country.ts` (new, pure): which country the page shows: `?country=` in the address, else the `moz-country` cookie, else the country where the customer has most current memberships (a tie: the latest joined), else the UK. A code that is unknown or off is skipped. A small scoped read in `repos/memberships.ts` gives the customer's own countries.
- `src/server/repos/offers-feed.ts`: `FeedFilter.countries` (a list) filters `shops.country`; `readFeatured` takes the country and its limit of 12 becomes 3 × the number of countries. `services/offers-feed.ts`: `loadFeed`, `loadDrops`, `loadFeatured` take the country and put it in the cache key; `KEY_VERSION` in `offers-feed-cache.ts` goes to `v4`. Reads of one shop, one offer and saved offers take no country.
- `src/app/(customer)/(pages)/offers/page.tsx`, `src/features/offers-feed/{OffersPage,OffersBrowser,OffersSearch,href,input,actions}`: a row of plain links, "Country", in the style of the category chips, shown only when more than one country is on. Search, categories and "Show more" keep the country. Tapping one also writes the cookie (180 days, `Path=/`, `SameSite=Lax`, `Secure` on https); without scripts the address carries it.
- Near me: when the page's country isn't the UK there is no postcode box, only "Allow your location in your browser to see offers near you." with "Try again"; the server refuses a postcode sent with such a country. The position decides what is shown, among all countries that are on.
- `src/content/legal/cookie-notice.ts`: one line for `moz-country`, which holds a country code and nothing about the person.

**Acceptance criteria**
1. With offers, Drops and Featured shops in the UK and Saudi Arabia, `/offers?country=SA` and a search there show only Saudi ones, `/offers?country=GB` only UK ones; pages 2 and later too.
2. Signed out, first visit: the UK. A customer whose only shop is in Pakistan: Pakistan. After choosing India and reloading `/offers`: India.
3. Two visitors with different countries within 60 seconds each get their own list (cache).
4. With only the UK on, `/offers` has no country row and today's screenshots don't change.
5. Three Featured shops each in four countries: every country shows its own three.

### Step D · IC-3, the rule for the clock
**What changes**
- `src/lib/loyalty/happy-hour.ts`: `HappyHours` gets an optional `clock` (`SA`, `IN` or `PK`; missing = London). `activeWindowAt`, `windowSpan`, `nextChangeAt` and `nextWindowAfter` read day and time on that clock through `shopWall`, `shopInstant` and `shopDate` in `src/lib/time.ts`. `canonicalHappyHours` keeps the field and leaves it out for London, so UK rows stay the same text; `sameHappyHours` and the version history notice a change of clock.
- The windows travel with their clock, so the approval (`services/approvals.ts`), approve panel, badges, wallet, Overview and start notices follow without a rule of their own. `untilOf` in `services/happy-hour-notices.ts` uses the clock too.
- `src/features/loyalty/happy-hour-input.ts` accepts `clock`; the move tool (`server/shop-move/app-rules.ts`) and the test API share it. No migration: the CHECK from 0106 allows the extra key, old versions are never rewritten, and `shop_happy_hours()` returns the whole value.
- `src/server/services/loyalty-programme.ts` `saveHappyHours`: the clock sent must be the shop's own country (from its row), or missing; anything else is refused. Missing = London, which is what an old page showed its owner.

**Acceptance criteria**
1. Saudi shop, Friday 15:00 to 17:00: a request at 12:00 UTC earns the multiplier, at 14:00 UTC it doesn't, in January and in July alike.
2. Same window in Pakistan: 10:00 to 12:00 UTC; in India: 09:30 to 11:30 UTC.
3. Every existing test in `happy-hour.test.ts` passes unchanged; a UK save writes no `clock`.
4. A version saved before the release gives the same multiplier as before, for a shop in any country.

### Step E · IC-3, the owner's form
**What changes**
- `src/features/loyalty/HappyHourEditor.tsx`: outside the UK it says "Saudi Arabia time" (the country's name) and sends the clock. Windows still in London time open changed to the shop's time as it is today, split in two when they cross midnight, with the line "These hours are now in your shop's own time. Check them and save." Until saved, the old hours go on.
- `src/features/happy-hour/HappyHourStatus.tsx`: "(London time)" only while the saved windows are still on London time. `ruleClock` stays for streak weeks and analytics. Test API and `demo-seed.ts`: nothing to change.

**Acceptance criteria**
1. A Saudi owner enters 15:00 to 17:00, saves, and reads 15:00 to 17:00 again after a reload and on the Overview, with no "London time".
2. A UK owner sees the same page as today (`loyalty-settings.spec.ts` and `happy-hour.spec.ts` unchanged and green).

### Edge cases (all steps)
- **Clock changes:** UK windows on 28 Mar and 31 Oct 2027 as today; a Riyadh window of 04:00 to 05:00 on those days lasts exactly 60 minutes, and so in Karachi and Kolkata.
- **Across midnight:** two windows (22:00 to 23:59, then 00:00 to 02:00 the next day), as in the UK today. The day is the shop's: Friday 21:30 UTC is Saturday 00:30 in Riyadh. The minute from 23:59 has no extra gold, as today.
- **A request sent before the owner saves the new clock** keeps the hours in force when it was sent.
- **A customer with shops in two countries:** wallet, shop pages, saved offers and direct offer links show both at all times; only the feed is one country at a time.
- **Signed out:** the choice works; no membership is read and nothing about the visitor is guessed from their network address.
- **An old page open during the deploy:** "Show more" and near me without a country answer from all countries that are on, as that page did; an old happy-hour form saves London time; an old badge reads the new hours as London time until a reload, while the gold is always worked out by the server.
- **A country switched off with shops in it:** members still join, earn, redeem and open the shop's page, and its team still signs in. Gone: new applications and approvals, its place in the country choice, its offers in feed, search, Featured and near me, and new phone numbers from there. Numbers already stored stay. Bookings are kept and show again when it is switched on.
- **Going back a release:** 0162 stays and the old service still counts 3 overall, so nothing breaks. New happy hours outside the UK are read as London time until the next release; say so in the release note.

### Tests
- **Unit:** `env.test.ts`, `demo-mode.test.ts`, `countries.test.ts`, `deploy-env.test.ts` (switch); `offers/country.test.ts` (new: order, tie, off and unknown codes); `featured-slots.test.ts`; `happy-hour.test.ts`, `time.test.ts` (three fixed clocks, both change days, midnight, missing clock = London, London hours to shop hours with a split); `happy-hour-editor.test.tsx`, `HappyHourStatus.test.tsx`; `near-postcode.test.tsx`.
- **Integration:** `registration-countries`, `applications-activation`, `join-countries`, `foreign-numbers`, `money-countries` move from `DEMO_MODE` to `SHOP_COUNTRIES` and gain "production" and "country off" cases; `featured-slots` (per country, two bookers, trigger alone, rows unchanged by 0162); `offers-feed` (country, cache, paging, near me, country off); `happy-hour` and `happy-hour-notices` (one shop per country, old version, one notice per run); `shop-move-import` (accepts `clock`).
- **Cross-shop and Row-Level Security:** `rls.test.ts`, `offers-feed-rls.test.ts` and `featured.authz.test.ts` stay green; new: a customer's country read never returns another customer's memberships (`offers-feed.authz.test.ts`), an owner can't save hours or a clock for another shop (`loyalty.authz.test.ts`), a visitor or shop owner still can't read or book a slot in any country.
- **E2E:** `offers-countries.spec.ts` (new: choose, reload, search, near me refused outside the UK, no scripts, phone width, axe); `happy-hour.spec.ts` + one Saudi owner journey; `join-countries.spec.ts`, `demo-notice.spec.ts`, `featured-slots.spec.ts` stay green. Titles carry `[IC-1]`, `[IC-2]`, `[IC-3]`.

### Verify
1. `pnpm gate:task` PASS, green CI on the exact commit, both reviews without an open BLOCK or HIGH.
2. Screenshots looked at: `/offers` with the country row at 390 and 1440, near me outside the UK, the happy-hour form of a Saudi shop.
3. Before the deploy, on staging, read only: count shops outside the UK whose latest version has windows, and the running slots. After it: health, `/offers` for each country, a UK and a Saudi shop page, `/join`, `/admin/featured`, the same slots still running, Sentry quiet.
4. Production gets the release with its next one; it is private until `go-live.md` list 2 is done.

### Choices made
- **The clock is stored with the windows**, not looked up from the shop: old versions keep their meaning, and no caller can forget to pass a country.
- **Old London hours are changed in the form, not by a migration:** programme versions are never rewritten, and the owner sees the hours before they count.
- **The country is a cookie, not browser storage:** the server draws the right list at once, without a flash of the wrong one.
- **Near me ignores the chosen country:** where the phone is already decides it, and 5 km never reaches a second one in practice.
- **Off means "nobody new"**, not "closed": members don't lose gold because of a setting.
- **"Shop search" is the search on `/offers`:** it is the only one customers have.
- **Order between releases:** the Market in these countries' currencies and customers under 18 are open there until IC-4 lands. No real customer uses production before that, so release 1 builds no stopgap; release 2 must land before it opens to them.

### Corrections from the security check (29 Dec 2026; they win over the steps above)

**H1, happy hours survive a rollback.** Old code (`src/lib/loyalty/happy-hour.ts`, `canonicalHappyHours`) drops unknown keys, so a Riyadh window would pay on London time, and an old programme save would lose the clock for good. So a window with a clock is stored as `paused: true` plus `clock` and `on: <real state>`; the new reader takes `paused = !on` when `clock` is set. Old code then sees "paused": no gold, badge or notice. The SQL filter in `src/server/repos/happy-hour-notices.ts` reads `on` for these rows. "Until the next release" about the rollback is wrong and falls away.

**M1, Featured when a country is off.** `src/server/repos/offers-feed.ts`: the limit stays 3 × `COUNTRY_CODES.length` (12, as now), and the country filter comes after it. Not "3 × countries on": kept bookings of an off country would push out paid places.

**M2, phone numbers.** Look-ups (staff search `services/customers.ts`, admin search `admin-customers.ts`, `account-recovery.ts`) accept every `COUNTRY_CODES` number, whatever is switched on. Only storing a **new** number uses `shopCountries`. With a country off: existing members go on as before, a new customer can't join its shops with a local number.

**M3, invoices before release 2.** Approving a shop outside the UK would issue a numbered invoice in pounds, perhaps with UK VAT. Until release 2 (IC-5) is live, only test approvals outside the UK, on staging; condition written in `go-live.md` list 2.

**M4, the shop-move tool refuses `clock`** (`shop-move/import.ts` takes UK shops only but shares the input schema in `app-rules.ts`). The planned `shop-move-import` test changes to that.

**Low, built in the same steps:** L1 approval gets its countries from the action (`shopCountriesForRequest`), like registration. L2 `shopCountries()` drops unknown codes at call time (UK only if nothing is left); `scripts/deploy-env.mjs` refuses a bad list. L3 cache key: the resolved code, or the sorted list of on countries when none is sent, never raw input; actions take a strict enum and refuse an off country. L4 cookie: host-only, exact-match read, written only on a tap, never from memberships; add it to `cookie-notice.ts` (new version and date), `docs/compliance/ROPA.md` and `site-legal.test.ts`. L5 a window ending exactly at shop midnight gives 23:59 and no empty second part; if a split passes 3 a day or 21 in all, the form says why it can't save. L6 `untilOf` in `happy-hour-notices.ts` takes the clock from the programme version in force at `startsAt`. L7 migration 0145 stops owners and staff changing `shops.country`, not an admin-scope write (no code does that). Release note: after a rollback the old feed shows only the 3 oldest places across all countries.

**Migration 0162** repeats `SET search_path`, stays `CREATE OR REPLACE` and invoker rights, never `SECURITY DEFINER`.

**Tests to add:** today's reader on a clocked row gives no window, also after an old programme save on top · a clocked shop gets its notice, a paused one doesn't · 4 countries × 3 places with one off: the others keep all 3 and the label · staff, admin and recovery find a stored +966 number with SA off · the move tool refuses `clock` · approval refused by the action for an off country · bad `SHOP_COUNTRIES` at call time · feed cache with and without a country · cookie with junk, lower case or an off code · a split at exact midnight and over 3 a day · 0162 keeps `proconfig`, grants and `prosecdef = false` · saving with another country's clock is refused.

## Release 2 brief (IC-4, IC-5, IC-7)

**Security check, 29 Dec 2026: GO with the "Corrections to release 2" at the end. Read them first; where a step says otherwise, the correction wins.**

Written 29 Dec 2026 from release 1's branch (`origin/wip/fu-A-countries1`, `fa749dc3f`); start from main once release 1 is on it. One branch, one release, eight steps A to H; each ends in a commit that builds and passes `pnpm check`, and fits one helper. **NOT CHECKED YET: the `security-reviewer` design check of this brief comes before step A; its corrections win over the steps.**

**Decided, not open (talha.syed):** all three countries on; our own draft wording, "Draft — requires legal review" stays, no wait for a solicitor or accountant; 18 and over outside the UK, 13 and over in the UK; Market UK only; "Featured · Ad" everywhere; payment outside the app; bare minimum of customer data.
**Checks:** the release is sensitive: `pnpm gate:task` and `security-reviewer` on the finished diff. **Sensitive steps: A and B (consent, age, migrations), E and F (money, migrations), G (host).** C and D are normal.
**Migrations: 0163 (A), 0164 (B), 0165 (E), 0166 (F)**; look again for taken numbers when starting. No row is rewritten. New columns are nullable or have a default; replaced functions keep `SET search_path`, invoker rights and their grants, and start from their **latest** version (`customer_profiles_guard`: 0074; `payments_guard`, `invoices_guard`: 0053; `memberships_customer_guard`: search for it). Replaced CHECKs only get wider.

### Step A · IC-4, the texts (sensitive, 0163)
**What changes**
- `src/content/legal/countries.ts` (new): one section each for Saudi Arabia, India and Pakistan, used by `privacy-policy.ts`, `terms-of-use.ts` and `shop-terms.ts`. Privacy: who runs the service, what is kept and why, stored in London with files and backups in Europe and US providers for email and error reports, rights, complaints to us and then to SDAIA (Saudi Arabia) or the Data Protection Board (India, from 13 May 2027); Pakistan: to us, no regulator named. Terms: 18 and over, how gold is earned, redeemed and expires, local consumer rights stay. Shop Terms: the person applying is 18 or over and may act for the business, fee in the shop's currency, taxes, its own local duties instead of the ICO fee.
- The same pages lose what is wrong abroad: "your own UK mobile number", "13 or over" without "18 outside the UK", 'labelled "Featured"' (now "Featured · Ad"), the Market without "UK only". `marketplace-rules.ts` gets the UK-only line.
- `operator.ts`: `privacyContactName: "[name of the privacy contact]"`, shown with `privacyEmail` on the Privacy Policy for every country. A placeholder until the client gives the name (add it to H-15's list).
- New `version` and `updated` on every changed page. `src/lib/consent-versions.ts`: append the Shop Terms version; new kind `terms-of-use` with its current version.
- `drizzle/0163_ic_4_shop_terms_version.sql`: `ALTER POLICY applications_public_insert` with the new version added and `2026-12-13` kept, as 0147 describes.
- `docs/COMPLIANCE.md` §2.5, §4, §6, §7 and `docs/PRODUCT.md` (Featured label, ages, Market): the new rules in a line each.

**Acceptance criteria**
1. `/privacy`, `/terms` and `/terms/shop` each show three country sections and the draft marker; no page names a country other than these and the UK (the US and Europe only as places of storage).
2. An application sent with the old or the new Shop Terms version is stored; an unknown or missing one is refused by the database.

### Step B · IC-4, agreement and age at joining (sensitive, 0164)
**What changes**
- `drizzle/0164_ic_4_terms_and_age.sql`: `customer_profiles.terms_version` (text, 1 to 32) and `terms_agreed_at`, both or neither. `customer_profiles_guard` lets the customer set only this pair, only with `terms_agreed_at = now()`. `memberships_customer_guard`: a new or re-opened membership at a shop with `country <> 'GB'` needs `is_adult_confirmed`.
- `src/features/join/{JoinSheet,ProfileFields}.tsx`, `actions.ts`, `profile-input.ts`: a required, unticked box "I agree to the Terms of Use" (link in a new tab), with a link to the Privacy Policy beside it, not inside the box. Shown when the customer's stored version isn't the current one. "I am 13 or over" stays for a UK shop with a UK number.
- **18 and over is asked when the shop is outside the UK or the mobile number isn't a UK one**: the existing birth month and year question (`src/features/age/AgeCheck.tsx`) instead of the 13+ box. `is_adult_confirmed` true → not asked.
- `src/server/services/join.ts`: checks the terms version like `consentVersion` (old wording → "The wording has just changed…"). New customer: `ageAnswer` (`src/lib/age.ts`) before any write, and an under-18 answer stores **nothing**; an adult's profile, `customer_confirm_adult`, then the membership, in one transaction. Existing customer: `confirmAdult` first, in its own transaction, so an under-18 answer is kept 12 months as today.
- `src/server/services/profile.ts`: changing to a number from outside the UK needs `is_adult_confirmed`; otherwise refused with a link to the age check.
- `src/lib/age.ts`: a message for joining, "Shops in Saudi Arabia are for people aged 18 or over." (today's names the Market).
- `/join` for shops (`src/features/registration/JoinFields.tsx`): outside the UK the terms box reads "I am 18 or over and agree to the Shop Terms"; the version stored stays as it is.
- `repos/dsar.ts` (export gets both fields), `docs/compliance/{ROPA,PRIVACY_COVERAGE,RETENTION_SCHEDULE}.md`: kept with the profile; erasure keeps the version and date, which name nobody.

**Acceptance criteria**
1. First join in the UK: without the box refused by the server too; with it, the current version and time are stored. A second shop doesn't ask again; after a new version it asks once.
2. Saudi, Indian and Pakistani shop: an adult joins; an under-18 answer creates no profile, no membership and no row of any kind for a new account.
3. A 13 to 17 year old in the UK joins UK shops as today; a shop abroad refuses, and their UK memberships and gold don't change.
4. A membership insert by the web role for a shop abroad without the 18+ flag is refused by the database alone.
5. No birth month or year in the database, logs, audit or Sentry.

### Step C · IC-4, the Market is UK only
**What changes**
- `src/server/services/listings.ts` and `/market/sell`: always `UK_ONLY` (pounds and a UK contact number), whatever is switched on.
- `src/server/repos/listing-reads.ts` (feed, search, seller profile, detail) and `services/listing-reveal.ts`: only `currency = 'GBP'`; anything else reads as not found. `KEY_VERSION` of `listing-feed-cache.ts` goes up.
- `src/server/services/marketplace-gate.ts` `requireMarketplaceCustomer`: refuses a customer whose current shops are **all** outside the UK (release 1's own-countries read in `repos/memberships.ts`). `/market` shows them "The Market is open in the UK only." with a link to Offers. No shop yet, or one UK shop: open. "Mine", its delete, reports and appeals stay open to everyone.

**Acceptance criteria**
1. A posted listing in SAR, INR or PKR, or with a number from there, is refused with every country on.
2. An existing one is gone from feed, search, seller page, direct link and number reveal; its owner still sees it under "Mine", marked "Not shown: the Market is UK only", and can delete it. Its row isn't changed.
3. A customer with only a Pakistani shop can't open, sell or reveal, by page or by request; with a UK shop added, they can.

### Step D · IC-4, "Featured · Ad"
**What changes:** one constant `FEATURED_LABEL` in `src/lib/featured-slots.ts`, used by `offers-feed/FeedCard.tsx` and `OfferBody.tsx` (four badges), `dev/UiGallery.tsx`, and the heading "Featured shops · Ad" in `OffersPage.tsx`. Admin's "Featured slots" keeps its name. The Molten reference has no such label, so parity isn't touched; the visual baselines are renewed.
**Acceptance criteria:** every paid place on `/offers`, the offer page and the shop's page says "Ad" as text a screen reader reads; no badge wraps or is cut off at 320 px beside a happy-hour badge; no other "Featured" is left on a customer page.

### Step E · IC-5, money in the shop's currency (sensitive, 0165)
**What changes**
- `drizzle/0165_ic_5_billing_currency.sql`: `payments.currency` and `invoices.currency`, `NOT NULL DEFAULT 'GBP'`, one of the four; `featured_slots.payment_currency`, nullable (NULL = pounds). Column grants for the web role. On INSERT `payments_guard` requires the currency of the shop's country and `invoices_guard` the currency of its payment. The amount CHECKs on payments, credit notes and featured slots go from 10,000,000 to the values of `LISTING_PRICE_MAX` in `src/lib/money.ts` per currency (2,000,000,000 fits an integer); credit notes have no currency, so theirs is the highest one and the "never more than the invoice" rule bounds them.
- **Credit notes get no column:** their currency is their invoice's, which never changes.
- `src/lib/billing.ts`: `PAYMENT_INPUT` keeps `amountPence` (minor units) and takes no currency: **the server takes it from the shop's row, never from the form**; the maximum is checked against it. The `*_pence` names stay.
- `src/server/services/{billing,application-activation,credit-notes,featured-slots}.ts`: store and audit the currency. `issueInvoice`: outside the UK no VAT split, no VAT rate, no supplier VAT number. The customer snapshot gets `taxNumber` when the shop has one (outside the UK only).
- The tax number is the existing `shops.vat_number`: `src/lib/shop-settings.ts` takes 5 to 20 letters, digits or hyphens outside the UK (label "Tax number", its three names in the hint, optional), the UK rule stays; the approve form gets the same optional field (check the insert grant on `shops`).
- `src/server/jobs/{invoice-pdf,credit-note-pdf}.ts`, `billing-mail.ts`, `emails/templates/shop.tsx`: `formatMoney` with the row's currency; in PDFs "INR" for "₹" (Helvetica has no such sign, as `receipt-pdf.ts` does). Outside the UK one line: "UK VAT not charged: the customer is outside the UK. The customer accounts for any local tax." No draft mark on the invoice itself.
- Invoices not in pounds use **new job names** for PDF and mail: a release rolled back to doesn't know them, so it can't print "£" on them.

**Acceptance criteria**
1. Approving and renewing in each country gives a payment, invoice, PDF and mail in SAR, INR or PKR, without a VAT line even when we are VAT-registered, with the tax number when there is one.
2. UK: with the same input, today's invoice, credit note and mail tests pass unchanged and the PDF has the same bytes.
3. Every invoice issued before the release has the same row values, number, PDF key and download as before.
4. Numbers go on in one series for all countries, `MOZ-` without a gap, also with a UK and a Saudi approval at once; credit notes keep `CN-<year>-`.
5. The database alone refuses a pound payment for a Saudi shop and an invoice whose currency isn't its payment's.
6. A Featured payment for an Indian shop shows in rupees and creates no invoice.

### Step F · IC-5, admin screens and prices (sensitive, 0166)
**What changes**
- `src/features/admin/billing-view.ts` `parsePounds`/`poundsText` take the currency. Labels, amounts and limits follow it in `ApplicationReview.tsx`, `RenewalDialog.tsx`, `CreditNotes.tsx` (`src/lib/credit-notes.ts` messages too), `InvoicesList.tsx`, `featured/{rows.ts,PaymentDialog.tsx}`, `/admin/plans` and `/admin/shops/[id]` (which writes "£" by hand today).
- **Answered 29 Dec (talha.syed), wins over the text here:** 0166 also saves provisional prices, month and lifetime: SAR 95 and 1,499, INR 1,999 and 29,999, PKR 6,999 and 99,999 (T-29); the "Price agreed" sentence stays for an emptied price. `privacyContactName` becomes "Privacy team". In `tests/perf/lighthouse.spec.ts` dashboard goes to 208.7 and dashboard-requests to 215.5 (accepted, DECISIONS 29 Dec).
- **Nothing is ever converted or added up across currencies.** No screen or export adds up billing today; one that ever does shows a line per currency.
- `drizzle/0166_ic_5_plan_prices.sql`: `plan_prices` (`currency` SAR, INR or PKR as key, `monthly_minor`, `lifetime_minor`, `updated_by`, `updated_at`), Row-Level Security: anyone reads, only the admin owner writes. Not in `content_settings`: moderators write those.
- `/admin/plans`: a card "Prices outside the UK", two amounts per currency, each may be empty; owner edits, finance reads, every change audited.
- `src/features/registration/PlanCards.tsx`: UK £19 and £299 as today, from code. Outside the UK the saved price, or, **while none is set, "Price agreed with you before you pay"**. No pound price is shown there, and none is worked out from pounds. The amount on the invoice is always what the admin records as paid.

**Acceptance criteria**
1. No "£" on any admin or `/join` screen for a shop outside the UK, except an old invoice issued in pounds.
2. An empty price shows the sentence; a saved one shows on the next load of `/join`; finance, moderator, support, shop owner and visitor can't write it, by action or directly in the database.
3. "SAR 1,250.5", "₹ 1250" and "1250" are read right; three decimals, zero and an amount over the limit are refused with that currency's name.

### Step G · IC-4, logs, incidents and our records (sensitive: host)
**What changes**
- `infra/host/files/journald/60-moz.conf`: `MaxRetentionSec=180day`, `SystemMaxUse=24G` (measure a day's size first; `SystemKeepFree` stays). `infra/caddy/common.caddy`: `roll_keep_for 4320h`, `roll_keep 1000`. One journal serves both environments and all countries, so 180 days applies to all of them. These logs hold no names, emails, phone numbers or customer IP addresses; audit logs already stay 2 years. `scripts/infra-compose.test.ts`, RUNBOOK §15, COMPLIANCE §2.6, RETENTION_SCHEDULE and the Privacy Policy's retention lines follow.
- `docs/RUNBOOK.md` §57, step 6: India, report to CERT-In within 6 hours of noticing, who sends it (the client, with our facts), what it holds; Saudi Arabia, SDAIA within 72 hours (from memory, not looked up: check the regulation when writing it); Pakistan, no duty found. The contact is the one on the Privacy Policy.
- `docs/compliance/{DPIA,ROPA}.md`: a short part per country, with the Saudi transfer risk assessment as a paragraph in the DPIA, marked draft.
- The host step (`harden.sh`) runs at the release inside `pnpm parallel staging freeze`, undo written first: the old file back and journald restarted.

**Acceptance criteria:** the config tests name 180 days; after the host step `journalctl` still shows the oldest entry from before it; disk use stays under 80% with 180 days of today's daily size.

### Step H · IC-7, check and release
**What changes:** `tests/e2e/countries-journey.spec.ts` (new), one run per country: apply, approve, invoice, join with terms and 18+, earn, redeem, Featured with payment. Then gate, reviews, landing, staging, and Badshah's phone walk (one human task with exact steps, all three countries).
**Acceptance criteria:** all three journeys pass on a production build; the UK's existing specs pass unchanged but for the terms box and the Ad label; **a Saudi shop open past 02:00** earns and redeems at 01:50 and 02:10 local time, and what the daily limit and dashboard do then is written down here, not changed; the condition in `go-live.md` list 2 is marked met.

### Edge cases (all steps)
- **Members from before the change** keep membership, gold, rewards and redeeming, and aren't interrupted. They are asked for the terms (and 18+) at their next new join. A repeat scan of a joined shop asks nothing. Real customers abroad can't exist before this release, so nobody is a member there without 18+.
- **Old invoices** stay exactly as they are, also pound ones of shops abroad; a credit note on one is in pounds, by the invoice.
- **Decimals:** all four currencies have two; amounts are whole minor units and nothing is rounded outside the UK. The VAT split stays UK only.
- **A country switched off:** its shops still renew, get invoices and credit notes in their currency, and their members still need 18+. Its price leaves `/join` and stays saved.
- **Going back a release:** the migrations stay. The old code can't approve or renew outside the UK (the database refuses a pound payment there) or join someone abroad without the 18+ flag; it shows amounts abroad with "£" on admin screens, and it stores no terms version, so that customer is asked later. Invoice jobs abroad wait; restart them after going forward (RUNBOOK §26). Say all this in the release note.
- **An old page open during the deploy:** a join without the terms field is refused with "Please reload the page and try again.", nothing lost; an old `/join` form with the old Shop Terms version gets the "wording has changed" answer.
- **Someone aged 13 to 17 opening a shop abroad:** they may look at its page and offers; joining is refused; applying as its owner is barred by the box and the Shop Terms.

### Tests
- **Unit:** `site-legal.test.ts`, `privacy-coverage.test.ts`, `consent-versions.test.ts` (texts, versions); `age.test.ts`; `billing.test.ts`, `credit-notes.test.ts`, `money.test.ts`, `billing-view.test.ts` (limits, parsing, no VAT abroad); `invoice-pdf` and `credit-note-pdf` tests (each currency, UK bytes the same); `shop-settings.test.ts` (tax number); `plan-cards.test.tsx`; `featured-slots.test.ts` (label); `infra-compose.test.ts`.
- **Integration:** `join-countries` (terms, 18+, nothing stored for a minor, foreign number at a UK shop, locked answer, rejoin); `profile-guard` (new columns); `money-countries` and the billing, credit note and activation tests (each country, one number series with two at once, double submit, old invoice credited, country off); `featured-slots` (payment currency, NULL = pounds); listing tests (existing SAR listing hidden, gate by shops).
- **Authorisation:** `registration.authz` (policy list equals the version list); `plan_prices` writes per role; a customer can't set another's terms or the 18+ flag; an owner reads only their own shop's invoices; `rls.test.ts` knows the new table.
- **Going back:** an insert as the old release writes it (no currency, no terms) works for the UK and is refused abroad.
- **E2E:** `countries-journey.spec.ts`; `featured-slots`, `offers-feed`, `visual-screens`, the join and Market specs updated. Titles carry `[IC-4]`, `[IC-5]`, `[IC-7]`.

### Verify
1. `pnpm gate:task` PASS, green CI on the exact commit, both reviews without an open BLOCK or HIGH.
2. Looked at: the join sheet in the UK and abroad at 390, `/offers` with the label at 320, `/admin/plans`, one invoice PDF per currency.
3. Staging, before: count invoices, payments and paid slots with their sums, listings not in pounds, invoices without a PDF. After: the same figures, health, `/market`, `/offers`, `/join`, a UK and a Saudi shop page, an old invoice downloads, Sentry quiet. Test approvals only on a test shop.

### Choices made
- **Terms on the profile, not a new table:** the last version agreed and its time are enough; a table would be more personal data to keep. A new version replaces the old one.
- **The birth question, not an "18+" box:** it exists, keeps only yes and the date, and India asks for more than a tick.
- **A foreign number also means 18+,** at a UK shop too: the Indian law looks at whose data it is, and the number is the only sign we have.
- **Market by the customer's shops,** not by the `moz-country` cookie, which anyone can change.
- **No price beats a wrong price** until the client gives them; an admin owner enters them without a release.
- **One invoice series** for all countries: gap-free and nothing new to explain; the currency is on the invoice.
- **180 days for all logs:** splitting one journal by country isn't possible and the logs name nobody.

### Corrections to release 2 from the security check (29 Dec 2026; they win over the steps above)

**H1, no "£" on foreign invoices, also after a rollback (E).** New job names alone don't stop the old release: its admin download queues `pdf:invoice` (`services/invoice-download.ts`) and a new credit note `pdf:credit-note` (`credit-notes.ts`, `credit-note-download.ts`); both print "£", and the PDF key is set once, so the error stays. So: PDFs not in GBP get a key with the currency in it; in 0165 `invoices_guard` and `credit_notes_guard` refuse any other `pdf_key` when the invoice isn't in GBP; the new job names cover credit notes too and are added to `repos/file-jobs.ts` and `ops-view.ts`.

**H2, the 18+ guard spares existing members (B).** `joinOwnMembership` (`repos/memberships.ts`) inserts with `ON CONFLICT DO NOTHING` on every scan, and a BEFORE INSERT trigger fires first. The guard skips the rule when a current membership (`left_at IS NULL`) exists; the service looks for one before asking for terms or age.

**H3, the tax number never in `shops.vat_number` (E).** That column goes onto every customer receipt (`repos/approvals.ts`, `jobs/receipt-pdf.ts`) and `shops_public` (0009) lets any web scope read it; for a sole trader the number can be a personal ID. Own table `shop_tax_numbers` with RLS (that shop's owner, admin owner and finance), never on receipts; the audit says only "has number".

**M1** Approval and renewal forms send the currency they **showed**; the server uses the shop's and refuses a mismatch (an old page would turn 299 pounds into SAR 299).
**M2** 0165 replaces `featured_slots_guard` from **0162**, not 0091, and adds `payment_currency` to its "recorded payment does not change" list; currency only together with an amount, equal to the shop's country (NULL = GBP).
**M3** The limit of 10,000,000 minor units in `CREDIT_NOTE_INPUT`, `invoice-pdf.ts` and `credit-note-pdf.ts` skips an invoice over ₹100,000 without PDF or mail: raise it in all three.
**M4** Two Market gates, with a list of which action uses which: looking, reveal (`listing-reveal-route.ts`), "more" and "near" (`features/marketplace/actions.ts`) and selling are refused outside the UK; delete, sold, unblock and report stay allowed. Edit and renew are refused on listings not in pounds.
**M5** `joinShopAction` is one transaction, so `confirmAdult` runs before it. For a new customer every outcome except confirmed/already throws, or a refusal row is committed. New accounts share `age.confirm`'s limit of 10 an hour.
**M6** Texts must be true: the sheet's "an under-18 date is kept 12 months" (`lib/age.ts`, `AgeCheck.tsx`) is false for a new account, and the sign-in account and session remain. Say so, offer deletion, update COMPLIANCE §7.
**M7** "No emails or IP addresses in the logs" is false for the shared journal (sshd, fail2ban, an operator's IP). Correct the sentence, set Postgres `log_error_verbosity=terse`, write the reason for UK users into the DPIA.
**M8** Log size: about `roll_keep 200`, not 1000 (up to 49 GB per environment on a 200 GB disk).

**Low, built in the same steps:** `plan_prices` with column SELECT without `updated_by`, FORCE RLS, `updated_by`/`updated_at` checked, no DELETE · `customer_profiles_guard` checks the terms pair on INSERT too · A's criterion 2 ("old version is stored") holds for the database only, the service refuses it (`registration.ts`) · release note: after a rollback, applications abroad lack the 18+ wording, check before approving · the 180-day text is published before the host step; its undo deletes logs over 30 days · unknown jobs fail after an hour, they don't wait · Saudi Arabia's 72-hour report is from memory: look it up at an official source before writing it.

**Tests to add:** old `pdf:invoice` and `pdf:credit-note` jobs on an INR invoice are refused by the database · a repeat scan by a member abroad without 18+ · receipt and public scope never show the tax number · a stale "£" form is refused · `payment_currency` fixed once recorded · a ₹200,000 invoice and its credit note · reveal, more and near refused but delete and report allowed for a customer with shops in Pakistan only · a new under-18 leaves no `age_refusals` row · the terms pair on INSERT with another time.

## Release 2: legal time limits against the code (30 Dec 2026, read-only check on `f23f00b3c`)

Every retention period and most deadlines match. All five fixed on 30 Dec (migration 0167). **The Privacy Policy now says 31 Dec 2026 / `2026-12-31`: change both if release 2 lands on another day.**

- [x] 1 (MEDIUM) Saudi rights requests: the text says 30 days (`src/content/legal/countries.ts:19`), `due_at` is one calendar month for everyone (`drizzle/0149_p5_14_deletion_self_confirmed.sql:35`), up to 31 days. Fix: the earlier of one month and 30 days (a function-only migration); staff log an emailed request the day it arrives.
- [x] 2 (MEDIUM) Tax number, "until the shop removes it or its record is deleted" (`privacy-policy.ts:194`, RETENTION_SCHEDULE §1). (a) `TaxNumberCard` sits inside `PlanLock` (`dashboard/settings/page.tsx:65`, `:108`), so a restricted shop's owner can't use the removal that `f23f00b3c` allows on the server: move it out, saving locked, removing allowed. (b) A closed shop's number stays for good and the admin card is hidden once archived: delete the row in `deleteReceiptsAndArchive` (`repos/shop-archive.ts`; check the worker's grant and RLS), and say so in the policy and the schedule.
- [x] 3 (MEDIUM) India complaints: "we answer within one month" (`countries.ts:24`), but only the acknowledgement is tracked. Fix: an India line in COMPLAINTS_PROCESS (answered, not only acknowledged, within a month), or the UK wording.
- [x] 4 (MEDIUM) The policy changes in this release (logs 180 days, tax number, 18+) under the date and version already on main (2026-12-29): set `updated` and `version` to the release day. `privacy-policy.ts:246` promises word in the app before a change applies; no such notice was found: add one or soften the sentence.
- [x] 5 (LOW, words only, in the same commit) RUNBOOK step 5 of a breach: tell shops within 24 hours, as `shop-terms.ts:114` says. Policy: audit logs "about 2 years (a locked copy: 25 months)", inbox notifications up to 13 months. RETENTION_SCHEDULE: G9 is 24 months, G2 is 90 days, G4 is 12 months, as the code has it.

Kept by people, not by code: emailed requests to correct, object or restrict; complaint acknowledgements and outcomes; breach notices; notice before an inactive account is erased; telling owners before the Shop Terms change. Not checked: whether the foreign periods are right in law.
