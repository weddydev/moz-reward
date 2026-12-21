# Phase DI — International demo (Saudi Arabia, India, Pakistan)

_Human talha.syed, 21 Dec 2026: the client takes the demo to Saudi Arabia after 23 Dec and shows it to a few shops (3–4); India and Pakistan join the same way. It runs on **staging** as a **demo only**: English only, no local legal or compliance work yet (that comes before any real launch in those countries). Bare minimum: a shop from these countries can apply, be approved, print its QR, and its customers can join, earn and redeem, with the right local time, money and phone numbers. Aim: on staging by **23 Dec 2026** (before the trip). Runs before every other open task (P6 waits; `wip/P5-13` step A stays parked). Serial mode._

**Decisions (human, 21 Dec 2026; DECISIONS 21 Dec "International demo"):** a country per shop (GB default; SA, IN, PK). Non-UK shops are approved on the same no-charge plan as the UK demo (£0.01 "Demo – no charge", billing stays in £). The demo notice shows on all of staging (UK shops too). English only. Non-UK shops' data is **demo only**: never moved to production (P6-01), deleted after the demo on the human's word.

## How to work this phase
- Scope test for every item: **does a shop owner or customer from these countries hit it in the demo?** No → FOLLOWUPS `[P6]` or the later internationalisation work, not DI.
- **Everything is behind one switch, `DEMO_MODE`** (server env, on for staging only): the non-UK countries, the foreign mobile numbers and the demo notice exist only while it is on. Production's env validation refuses `DEMO_MODE=1`. With it off the app behaves exactly as today (UK only), so no UK behaviour changes.
- Each task: test first, `pnpm gate:task`, green CI, Deploy, then the staging check of CLAUDE.md "Staging stays unbroken" (health, `/market`, a UK shop page, sign-in pages, plus what the task touched) and Sentry.
- Migrations are **expand-only** (new columns with a default; nothing existing changes), so the UK demo shops on staging keep working through every Deploy.
- Security: DI-01 and DI-02 are security-relevant (CLAUDE.md list): `security-reviewer` checks the plan before building and the final diff. COMPLIANCE §1 (no review gating) unchanged.
- No `gate:phase`, QA agent sweep, k6, parity or autopilot (as DR). The P5-10 visual job runs on every push and must stay green **without** snapshot updates (`DEMO_MODE` is off in tests by default).
- **Out of scope (later):** Arabic or any other language, right-to-left layout, Saudi PDPL / India DPDP / Pakistan data-protection compliance, local VAT/GST and e-invoicing (ZATCA), charging in local currency, local legal pages, Hijri dates, Play Store in those countries, per-shop time zone for background rules (T-31).

### DI-01 · Shop country and sign-up outside the UK
**Build:** (1) `src/lib/countries.ts`, the one registry: code (`GB`, `SA`, `IN`, `PK`), name, time zone (Europe/London, Asia/Riyadh, Asia/Kolkata, Asia/Karachi), currency (GBP, SAR, INR, PKR), dialling code (+44, +966, +91, +92), postal-code label and optional format (UK "Postcode", required; SA "Postal code", 5 digits; IN "PIN code", 6 digits; PK "Postal code", 5 digits), company-number label (UK Companies House; others "Company registration number"), map centre (London, Riyadh, New Delhi, Karachi) and a rough bounding box. `DEMO_MODE` off → only GB is offered or accepted. (2) Migration (expand-only): `country text NOT NULL DEFAULT 'GB'` with a CHECK on the four codes, on the shop applications table and on shops. (3) `/join`: a Country field (United Kingdom first and default; shown only with `DEMO_MODE` on). For a non-UK country: postal code optional (format-checked only when typed), **no postcodes.io call**, map pin **required** and inside the country's box (no 2 km postcode check), company number free text with the country's label, map opens on the country's centre. (4) Approval copies the country to the shop; admin application details and the admin shop view show it. (5) Shop settings location card: the same rules for a non-UK shop. (6) A non-UK shop page shows the country name in its address.
**Acceptance criteria:**
1. `DEMO_MODE` off: `/join` has no Country field; a request with `country` ≠ `GB` is refused with a field error (int); every existing registration test passes unchanged.
2. `DEMO_MODE` on: an application per country (SA, IN, PK) with no postal code and a pin in that country submits; approving it gives a shop with that country (int, one per country).
3. A non-UK application without a pin → "Place the pin on your shop." field error; a pin outside the country's box → "The pin isn't in <country>." (int).
4. A UK application still needs a real postcode and a pin within 2 km of it (existing tests unchanged).
5. The migration only adds columns: existing rows read `GB`; `pnpm db:release-check` passes.
6. `/join` with Saudi Arabia chosen, at 320, 390 and 1440, inspected.
**Edge cases:** the country changed back to UK after typing → UK rules apply again (postcode required, lookup runs); a typed postal code in the wrong format → field error; postcodes.io is never called for a non-UK application (spy in the int test); a tampered country (`US`, lower case, empty) → refused; map tiles load for Riyadh, Delhi and Karachi (check the tile provider covers them); the registration rate limits and Turnstile apply unchanged.
**Tests:** unit (registry, per-country validation), int (registration per country, `DEMO_MODE` off), E2E one Saudi application on the production build.
**Verify:** `gate:task`, CI, Deploy, staging `/join` with `DEMO_MODE` on.

### DI-02 · Mobile numbers from the four countries
**Build:** `parseMobile(input, defaultCountry)` replaces `parseUkMobile` (`src/server/services/phone.ts`): a mobile from GB, SA, IN or PK (libphonenumber full metadata, type mobile), stored as E.164 as today; a local-format number (`05…`, `03…`, `98…`) resolves with the default country; non-UK numbers only with `DEMO_MODE` on. Default country: the shop's country on join and in staff search; GB for admin search and account recovery unless a `+` code is typed. All callers switch: join, Me (profile), profiles repo, customer search, account recovery, admin customers. Display: national format and masking for all four. Copy: "UK mobile number" → "Mobile number", with the hint "Include your country code if your number isn't from <country>."
**Acceptance criteria:**
1. Every existing UK number gives the same E.164 and the same blind index as before (unit, against recorded values): no existing customer is affected.
2. At a Saudi shop "050 123 4567" → `+966501234567`; India "98765 43210" → `+919876543210`; Pakistan "0301 2345678" → `+923012345678` (unit + int join).
3. A landline, or a number from any other country (e.g. `+1…`) → "Enter a mobile number from the UK, Saudi Arabia, India or Pakistan."; `DEMO_MODE` off → only UK mobiles, today's message.
4. Staff at a Saudi shop find a member by "0501234567" (int); the cross-shop test still finds nothing in another shop.
5. Account recovery and admin customer search accept the new numbers (int).
6. Masking shows the national format with the middle hidden for all four (unit).
**Edge cases:** a UK customer joining a Saudi shop types `+44 7…` (works) or `07…` (invalid in SA → the country-code hint); the same digits in two countries are two different numbers; the length cap still runs before parsing; Pakistani `03xx` and Indian 10-digit numbers starting 6–9; no flow sends SMS (TOTP/passkey only), so no provider coverage is needed.
**Tests:** unit (parse, format, mask, blind-index fixtures), int (join, search, recovery, admin search).
**Verify:** `gate:task`, CI, security review of the diff, Deploy.

### DI-03 · Local time, money and wording
**Build:** (1) `src/lib/time.ts` stays the one module that names zones; it gains zone-aware helpers taking the shop's country. A shop's **visible** times use its zone: open/closed status and opening hours (shop page, Market cards) and announcement scheduling (the owner picks a time in the shop's zone). Background rules (daily limits, streaks, expiry, scheduled jobs) stay on UK time (T-31). (2) Money: `formatMoney(minor, currency)` (en-GB number style: "SAR 25.00", "₹25.00", "PKR 25.00"). Marketplace listings get `currency text NOT NULL DEFAULT 'GBP'` (expand-only; CHECK on the four); the seller picks the currency (non-GBP only with `DEMO_MODE` on); cards and details show it; the price cap per currency in the registry. Plans and invoices stay in £. (3) Wording: no "UK", "postcode" or "Companies House" on a non-UK shop's customer screens and dashboard.
**Acceptance criteria:**
1. A Saudi shop open 09:00–22:00 shows Open at 21:30 Riyadh (18:30 UK) and Closed at 22:30 Riyadh (unit with an injected clock; E2E on the shop page).
2. An announcement a Pakistani shop schedules for 10:00 is stored as 05:00 UTC and sends then (int); India's half-hour offset (+5:30) is right (unit).
3. UK shops' times and prices are unchanged (existing tests green).
4. Prices format as above for SAR, INR, PKR; existing listings read GBP (unit + migration check).
5. A non-UK shop's customer screens and dashboard show none of the UK words (E2E text check on the screens the demo walk uses).
**Edge cases:** no daylight saving in SA, IN and PK, while the UK changes clocks (a UK clock-change day leaves a Saudi shop's hours unaffected); a time near midnight in Riyadh is the previous day in the UK; the price cap per currency; a GBP listing stays GBP when its seller later uses a non-UK shop.
**Tests:** unit (zone helpers, money), int (announcement scheduling, listing currency), E2E (shop page status, listing price).
**Verify:** `gate:task`, CI, Deploy.

### DI-04 · Demo notice and demo terms
**Build:** with `DEMO_MODE` on: (1) a small floating "Demo version" badge on every customer, shop and public page (not admin), which opens the notice; (2) the notice as a bottom sheet the first time on each device (versioned local storage key), with a "Continue" button; (3) a `/demo-terms` page. English only, plain text, no motion beyond the existing sheet tier (reduced motion: none). The staging Deploy sets `DEMO_MODE=1`; the production env validation refuses it.
**Notice text (human to approve at the task's start; DECISIONS 21 Dec):** "**This is a demo version of Moz Rewards.** It is provided only so you can see how the service works. It is not the final service: features, content and data may change or be removed. The legal, privacy and regulatory requirements of your country will be met in the full release before it launches there. Please don't rely on it for real business. For shops outside the UK, the information entered is used only for this demo, is stored on servers in Europe, and is deleted after the demo; you can ask us to delete it sooner." `/demo-terms` repeats it with the contact address and the date.
**Acceptance criteria:**
1. `DEMO_MODE` off: no badge, no sheet, `/demo-terms` answers 404 (E2E); the CI visual job stays green with no snapshot update.
2. On: the badge shows on `/`, `/market`, a shop page, `/join`, the member card and the shop dashboard at 320, 390 and 1440 and covers no button, nav or dock (screenshots inspected).
3. The sheet shows once; Continue or Esc closes it; after a reload it doesn't come back; focus moves into it and back; axe finds nothing new.
4. It never blocks navigation: links under the badge work, and the sheet closes without a network call.
5. Production env validation refuses `DEMO_MODE=1` (unit).
**Edge cases:** local storage blocked (private browsing) → the sheet shows at most once per page load, never on every navigation; the installed web app and the Android app show the same; the notice text version changes → shown once more.
**Tests:** unit (env rule), E2E on (`DEMO_MODE=1` project or fixture) and off.
**Verify:** `gate:task`, CI (visual job green), Deploy, staging pages at 390 and 1440.

### DI-05 · Staging check and hand-over
**Build:** after the last Deploy: Claude's staging check (health, `/market`, a UK shop page, sign-in pages, `/join` with each country, `/demo-terms`) and Sentry. Human walk (H-136, ~20 min): apply as a Saudi test shop (pin in Riyadh) → approve in admin with DEMO_HANDOVER §2 values → owner signs in → QR → on a phone, join with a Saudi-format test number → request points → approve → redeem. Claude adds a short international section to `docs/DEMO_HANDOVER.md` (choose the country on `/join`; data is demo only; billing as the UK demo) and the client message.
**Acceptance criteria:** the walk is done once with no error page; Sentry shows no new issue from it; the UK demo shops' pages still answer 200 and look unchanged; DEMO_HANDOVER updated; the client has the note before the trip.
**Edge cases:** the walker has no Saudi phone: any valid-format Saudi mobile works (no SMS is sent); the test shop stays (its data is demo only, P6-01 removes non-UK shops).
**Verify:** H-136 notes, Sentry list, Deploy id.
