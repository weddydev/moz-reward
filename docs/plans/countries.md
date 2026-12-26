# Phase IC: more countries, the bare minimum for real use

**Status: approved by talha.syed on 27 Dec 2026, with "just the bare minimum". Not started.** Anything not written here is not built: a new idea goes to `progress/FOLLOWUPS.md`, unless a shop or customer in these countries can't join, earn, redeem or be billed without it.

**Goal:** real shops and customers in Saudi Arabia, India, Pakistan and one more country (**not named yet**) can use the live app. English only. Google Play availability is not part of this (talha.syed, 27 Dec). Featured places are paid (talha.syed, 27 Dec).

**Rule:** each country has its own switch on production, off by default. It goes on only when that country's legal text is signed off. So this never holds up the UK launch, and one slow country never holds up another.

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
| **IC-6 The other country** | One entry: name, clock, currency, phone and postal format, map area; database checks widened (add only) | 5% |
| **IC-7 Check and release** | One full journey per country (apply, approve, join, earn, redeem, Featured, invoice), automatic tests, security review of IC-4 and IC-5, staging, then a real phone | 10% |

### IC-4 in detail
1. **A section per country** in the Privacy Policy, Terms of Use and Shop Terms: who runs the service, what is kept and why, that data is stored in the UK, the person's rights, how to complain and to whom, how gold is earned, redeemed and expires.
2. **Agreement recorded:** the customer agrees to the terms before joining and the version agreed is stored; the same for shops on `/join`.
3. **18 and over outside the UK.** India needs a parent's proven consent for anyone under 18. Asking for 18+ avoids building that. The UK stays at 13+.
4. **The Market stays UK only at first.** Person-to-person selling brings its own set of laws per country, and nobody needs it to earn and redeem.
5. **Paid places say so:** "Featured" becomes "Featured · Ad" everywhere, the UK included, because the places are paid.
6. **Our own records:** a short part per country in the existing data protection assessment and list of processing, no new documents.
7. A named contact for privacy complaints (one person can serve every country, if the adviser agrees).

### The law, as found on 27 Dec 2026 (not legal advice; an adviser confirms)
- **Saudi Arabia:** the data protection law (PDPL) is enforced and covers foreign companies. Since October 2026 companies abroad can register with the regulator (SDAIA); draft rules would make it a duty for those moving data abroad. Terms on earning, redeeming and expiry must be accepted by a clear action. A new consumer law starts around the end of May 2027 (exact date unconfirmed); the e-commerce law applies until then.
- **India:** the data protection act (DPDP) applies to foreign companies serving people in India; its main duties start 13 May 2027. Before that, older rules with a named complaints officer.
- **Pakistan:** no general data protection law yet, only a draft. The cybercrime law (PECA) punishes disclosing personal data without permission.
- **Tax on our invoices:** in Saudi Arabia and India a VAT/GST-registered shop usually accounts for the tax itself. Shops that aren't registered, and Pakistan, are open questions for the accountant.

### Left as it is, on purpose
Daily limits, streak weeks, expiry and "today" on the dashboard keep changing day at midnight UK time: about 02:00 to 05:30 in these three countries, when most shops are shut, and an expiry always falls later than the date shown, never earlier. Moving all of them touches about 69 files. **Check in IC-7:** shops that are open past 02:00 (Saudi evenings, Ramadan). To confirm again for the fourth country.
Not built: other languages, right-to-left, online payment, local e-invoicing, storing data inside each country.

## What we need from people
- **Client:** the fourth country; a legal adviser per country and who pays; an accountant for the invoice wording; plan and Featured prices per currency; which country first.
- **Badshah:** the country journeys on a phone (part of IC-7), nothing before.

## Order
1. Lane A goes on with the go-live list. 2. Lane B's Claude does the 10 fixes, then this phase in two releases: IC-1 to IC-3 first, then IC-4 to IC-7. IC-6 waits only for the country's name; without it the rest goes on. The security review covers IC-4 and IC-5 once, on the finished diff. 3. The client's advisers read the IC-4 drafts meanwhile. 4. Each country is switched on when its sign-off is in, after point 7 of `go-live.md`.

Migrations only add; the UK shops and today's demo shops keep working through every release. The demo shops from these countries stay demo and are not moved.
