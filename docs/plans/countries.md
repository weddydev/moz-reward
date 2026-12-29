# Phase IC: more countries, the bare minimum for real use

**Status: approved by talha.syed on 27 Dec 2026, with "just the bare minimum". Not started.** Anything not written here is not built: a new idea goes to `progress/FOLLOWUPS.md`, unless a shop or customer in these countries can't join, earn, redeem or be billed without it.

**29 Dec 2026, talha.syed: the client has agreed; build everything, block nothing.** All features work in all three countries. Legal, privacy and invoice wording is written by Claude as a draft and keeps its "Draft — requires legal review" status; talha.syed takes care of the solicitor, advisers and accountant. The switches are on for all three on staging, and on production while it is private. Before production opens to real customers, talha.syed says which countries stay on.

**Goal:** real shops and customers in Saudi Arabia, India and Pakistan can use the live app beside the UK. There is no other country (talha.syed, 27 Dec). English only. Google Play availability is not part of this (talha.syed, 27 Dec). Featured places are paid (talha.syed, 27 Dec).

**Rule:** each country has its own switch on production, off by default. It goes on for real customers only when talha.syed says that country's legal side is settled (29 Dec); building and private use don't wait. So this never holds up the UK launch, and one slow country never holds up another.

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
Not built: other languages, right-to-left, online payment, local e-invoicing, storing data inside each country.

## What we need from people
- **Client:** a legal adviser per country and who pays; an accountant for the invoice wording; plan and Featured prices per currency; which country first.
- **Badshah:** the country journeys on a phone (part of IC-7), nothing before.

## Order
1. The go-live list comes first. 2. **Lane A's Claude builds this phase (talha.syed, 29 Dec; was lane B)**, whenever its go-live work waits, in two releases: IC-1 to IC-3 first, then IC-4 to IC-7. The security review covers IC-4 and IC-5 once, on the finished diff. 3. The client's advisers read the IC-4 drafts meanwhile. 4. Each country is switched on when its sign-off is in, after point 7 of `go-live.md`.

Migrations only add; the UK shops and today's demo shops keep working through every release. The demo shops from these countries stay demo and are not moved.
