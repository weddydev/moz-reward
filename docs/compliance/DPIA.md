# Data protection impact assessment (DPIA)

**Status: Draft — requires legal review (H-23). Not legal advice.** UK GDPR Art. 35; ICO Children's code. Source: COMPLIANCE §2.4, §2.8, §7. Last updated 29 Dec 2026 (section 5H, countries).

**This assessment must be completed and signed before Phase 1 goes live to real customers.** It is updated when a feature changes the risk and reviewed in the Phase 5 compliance audit (P5-06).

## 1. Why an assessment is needed

| Trigger | Applies because |
|---|---|
| Children's data | Customers may be 13–17; the service is "likely to be accessed by children", so the Children's code applies and requires a DPIA |
| Systematic monitoring | Visits, spend and progress are recorded per customer per shop; fraud rules watch awards, devices and game scores |
| Invisible processing | Device signals are read without the person doing anything |
| New technology | None: review help writes drafts on our server from the customer's own choices (P3-02b) |
| Scale | Launch tier: 200 shops and 50,000 members |
| Combining data | One account spans many shops; the platform sees across them even though a shop does not |

## 2. What the processing is

- **Who:** customers (13+), shop owners and staff, platform administrators, marketplace sellers and buyers, shop applicants.
- **What:** listed row by row in [ROPA.md](ROPA.md). The most sensitive items are the mobile number, purchase history per shop, private feedback, device signals, the 18+ flag and marketplace contact numbers. No special category data is requested.
- **How:** one web app on one server in the United Kingdom, with the providers in [PROCESSOR_REGISTER.md](PROCESSOR_REGISTER.md).
- **Who sees what:** a customer sees their own data; a shop sees its own members; platform administrators see by role, and every cross-shop read is logged.
- **How long:** [RETENTION_SCHEDULE.md](RETENTION_SCHEDULE.md).

## 3. Who was consulted

| Party | Status |
|---|---|
| Development team | Wrote this draft |
| Client (controller) | Accepted the loyalty rule defaults on 10 Nov 2026; has not yet reviewed this document |
| Solicitor | Pending (H-23) |
| Customers or shops | Not consulted. Suggested: ask the pilot shops and a few customers during acceptance testing (S-01) whether the join screen and the marketing question are clear |
| ICO | Prior consultation is needed only if a high risk remains after mitigation; none is expected |

## 4. Necessity and proportionality

| Area | Could the purpose be met with less? | Position |
|---|---|---|
| Mobile number | Staff need a way to identify a customer at the counter when the QR fails, and shops expect a contact detail | Kept, but encrypted, masked to staff by default, each reveal logged, never in exports beyond the shop's own list |
| Birthday | Only day and month, optional | Minimised |
| Age | A tick for 13+; birth month and year used once to set an 18+ flag (P4-03) | No date of birth, month or year is stored; an under-18 answer keeps only its date, 12 months |
| Location | Used for one search, never stored | Minimised |
| Location on a points request (P4-08 rule 10) | A request made far from the shop is a fraud signal, but the rule only needs a distance, not a place, and most requests need no check at all | Optional and off by default: sent only when the customer taps "Add my location" on that request (a visible line says why), never automatically and never remembered. The server turns it into a distance and drops it (not stored, logged or queued); only a distance over 3.0 km, rounded to 0.1 km, is kept, with the flag. Not tapping, refusing or a browser error never blocks the request |
| Device signals | Rules could run on account data alone, but multi-account farming and staff collusion are not detectable without a device link | Kept for fraud and security only, hashed, 90 days |
| Review help | Optional; the customer can always type their own text | Nothing leaves our server; the draft uses only what the customer chose and wrote |
| Marketing | Push and in-app only, opt-in per shop, limits and quiet hours | No email marketing at all |
| Analytics | Self-hosted, no advertising identifiers, IP anonymised | No third party |

## 5. Risks, safeguards and the task that builds each one

Likelihood (L) and severity (S) are Low, Medium or High **before** safeguards. "Residual" is our view after them.

### A. Fraud monitoring and device signals

| ID | Risk to people | L | S | Safeguard | Built in | Residual |
|---|---|---|---|---|---|---|
| F1 | A person is wrongly flagged and loses points or their account | M | M | Rules only raise a flag; a person reviews it before any action; the customer is told of a reversal; an unlocked reward is never revoked | P1-12, P4-08 | Low |
| F2 | Device signals are reused for marketing or analytics | L | H | Used only by fraud and security code: an ESLint import rule and a static test let only the fraud rule jobs, the sign-in hook and the approval / points-request capture use them (P1-12, P4-08); stored only as keyed hashes, read back only as counts by the fraud jobs; never joined to segments or analytics; disclosed in the Cookie Notice | P4-08, P5-05 | Low |
| F3 | A device hash links accounts of people who share a phone (family, shop tablet) | M | L | A shared device raises a flag for review, never an automatic block; the same-device staff award is allowed and flagged; a match seen only in the shop (shop Wi-Fi) is medium, not high, and in-shop captures never count towards "many accounts on one device"; an unknown IP never matches | P1-12, P4-08 | Low |
| F4 | Signals kept too long | L | M | 90 days from the last sighting, removed by the retention job with a guard and a boundary test; deleted at once when the account is erased | P2-13, P4-08 | Low |
| F5 | People do not know the monitoring happens | M | M | Privacy Policy and Cookie Notice describe it in plain words | P5-05 | Low |

**What a device signal is (P4-08, option b in use; human decision H1, 11 Dec 2026).** Taken server-side from the request the browser sends anyway, at sign-in, when a team member approves points and when a customer asks for points (each signal records which of the three): the **browser family** ("Safari", "Chrome" …, never the full user agent) and a **keyed hash of the IP address** (HMAC-SHA256 under its own derived key, never the audit log's; an IPv6 address by its /64 network; an unknown address is stored as nothing and never matches). No cookie, no script, nothing stored on or read from the device. A third item, a **passive header fingerprint** (a keyed hash of the user agent, language and two client-hint headers), is built but **switched off** (`FRAUD_DEVICE_FINGERPRINT`, default off; section 7); it is switched on only after the solicitor's view and an update of section 7.

### B. Children and age checks

| ID | Risk to people | L | S | Safeguard | Built in | Residual |
|---|---|---|---|---|---|---|
| C1 | A child under 13 creates an account | M | M | Required "I am 13 or over" tick; without it no profile is stored. This is a declaration, not verification | P1-04 | Medium — accepted as proportionate for a loyalty app; solicitor to confirm |
| C2 | A person under 18 sees alcohol or other age-restricted offers | M | M | Age-restricted offers are hidden in the feed, the shop page and notifications unless the 18+ flag is set, including for visitors | P3-04, P3-05, P3-07 | Low |
| C3 | A 13–17-year-old receives shop marketing and is placed in shop segments | M | M | Marketing is opt-in per shop, unticked by default; no advertising profiling; star rating is never a segment. README question 5 asks whether accounts without the 18+ flag should be excluded from marketing and from spend-based segments | P1-04, P2-03, P3-07 | Medium until decided |
| C4 | A child deals with an adult stranger through the marketplace | L | H | Listing and number reveal both need the 18+ flag; without it only browsing is possible | P4-01, P4-03 | Low |
| C5 | A child's name appears on a public leaderboard | M | M | Leaderboard is opt-in (off by default) and seen only by current members of that shop; anyone without the 18+ flag always shows as an anonymous handle; a name that looks like an email or has digits shows the handle; switching off removes the player at once | P4-07 | Low |
| C6 | Streaks and the game push a child to keep coming back or to hand over more data | M | L | The game is free, has no purchases or stakes, and is never required; streaks need a real purchase approved by staff; no feature asks for extra data as a condition | P1-06, P4-06 | Low |
| C7 | The birth month and year are used for something else | L | M | Checked once against this month (UK time) by the database and not stored, logged or audited; they set the 18+ flag and its date and nothing else; never shown to shops, never a segment. An under-18 answer keeps only its date (12 months, so the person isn't asked again); the form says so for both outcomes; the double-check before sending is the same neutral question whatever the answer | P1-04, P4-03 | Low |
| C8 | A child under 13 answers the 18+ check | L | M | The same refusal record as an under-18 answer and nothing more; they are told "Moz Rewards is for people aged 13 or over" with a link to delete the account (P5-01 builds the page). The 13+ tick stays a declaration (C1) | P4-03 | Medium — solicitor to confirm (H-23) |

### C. Review help (P3-02b: built-in draft writer)

| ID | Risk to people | L | S | Safeguard | Built in | Residual |
|---|---|---|---|---|---|---|
| A1 | Personal data in the customer's note reaches a third party | L | M | Nothing is sent anywhere: the draft is written on our server from the stars, the chosen phrases and the note. No provider, no key, no network call (unit test) | P3-02b | Low |
| A3 | The draft invents an experience or pushes a higher rating | L | M | Every sentence comes from a chosen phrase, the note or "N out of 5" (unit test over every phrase subset and rating); drafts for ratings 1–5 differ only in N; the note is never cut; the draft never selects stars; the customer edits before posting; every rating shows identical actions | P3-01, P3-02b | Low |
| A4 | The customer takes the draft for their own words without noticing | L | L | The draft is marked "Suggested wording, edit it to make it yours"; the line by the button says where it comes from; an `ai_used` flag is stored with private feedback; Undo brings their own words back | P3-02b | Low |
| A6 | A person under 18 uses the feature | L | L | The server still refuses anyone not confirmed as 18 or over, the same for every rating (kept from P3-02; until P4 sets the flag, only seeded adults see the button) | P3-02 | Low |

### D. Marketing notifications

| ID | Risk to people | L | S | Safeguard | Built in | Residual |
|---|---|---|---|---|---|---|
| M1 | Marketing reaches someone who did not agree or who withdrew | M | M | One consent rule checked at send time in one place; a later opt-out or mute always wins; a test per message category | P3-07 | Low |
| M2 | Too many messages, or messages at night | M | L | 2 announcements per shop per 7 days; 5 marketing pushes per customer per 7 days across all shops; no marketing push 21:00–08:00 | P3-07, P3-08 | Low |
| M3 | Consent cannot be proved later | L | M | Every change records who, when, how and the wording version, and is in the data export | P1-04, P2-13 | Low |
| M4 | Birthday and win-back messages feel intrusive | M | L | Only for opted-in members; the owner sends each one by hand; nothing sends automatically; one win-back per 60 days | P3-10 | Low |

### E. Marketplace and number reveals

| ID | Risk to people | L | S | Safeguard | Built in | Residual |
|---|---|---|---|---|---|---|
| R1 | Seller phone numbers are harvested | M | M | Number is never in the page, its data or a cache until revealed (sealed in the database, opened only in the reveal answer, `no-store`); sign-in and 18+ required; 20 listings a day per person and 60 per connection; bot check after 5; every reveal logged; the seller can hide the number at any time; never in logs or error reports (tested) | P4-03 | Low |
| R2 | A photo gives away where the seller lives | M | H | Every upload is re-encoded and location data stripped; area is a town or postcode district, never a full address for private sellers | P2-05, P4-01 | Low |
| R3 | Harassment after a reveal | L | H | Block stops either side revealing the other's number; report on every listing and profile; three upheld violations suspend the seller | P4-01, P4-04 | Low |
| R4 | Reveal logs are a record of who was interested in what | L | M | Used for safety only; keep only ids, the day and the time (no title, number, IP or device); 12 months, also after the listing is purged or either side is erased (pseudonymous: legitimate interests, safety; C-215); in the data export (a seller sees reveals of their number without the buyer's identity); sellers never see who revealed it; any moderator read is audited (P4-04/P4-08). Solicitor to confirm keeping them after a seller's erasure (H-23) | P2-13, P4-03 | Low |

### F. Shops and the platform team

| ID | Risk to people | L | S | Safeguard | Built in | Residual |
|---|---|---|---|---|---|---|
| S1 | Staff of one shop read another shop's customers | M | H | Every action checks the role and scopes the query; row-level security in the database blocks it even if the code forgets; a test per table | P0-07, P0-20, every later task | Low |
| S2 | A shop exports its customer list and uses it elsewhere | M | M | Owner only, fresh second-factor check, logged; Shop Terms forbid onward use | P2-03, P5-05 | Medium — depends on the shop |
| S3 | A staff member looks up customers out of curiosity | M | M | Phone masked by default; each reveal logged; staff accounts are personal with a second factor | P0-06, P2-03 | Low |
| S4 | A platform administrator misuses cross-shop access | L | H | Access by role; every cross-shop read writes an audit row; "view as shop" is read-only, time-limited and logged; 2-hour admin sessions | P0-20, P2-12 | Low |
| S5 | A shop notes something sensitive about a customer | L | M | Notes are length-limited, never a segment, included in the data export and removed on erasure | P2-03, P2-13 | Low |
| S6 | Someone takes over an account through the recovery process | L | H | Three proofs; two different admins; 72-hour hold; notice and cancel link to the old email | P2-13 | Low |

### G. General

| ID | Risk to people | L | S | Safeguard | Built in | Residual |
|---|---|---|---|---|---|---|
| G1 | A breach exposes phone numbers | L | H | Field-level encryption with a key held outside the database; backups encrypted with a key that is never on the server | P1-04, P0-15 | Low |
| G2 | Personal data leaks into logs, error reports or share images | M | M | Redaction list in the logger; scrubbing before error reports; share cards never take phone, email or member ID; tests for each | P0-05, P0-13, P3-12 | Low |
| G3 | A deleted person's data survives | M | M | One erasure routine with a test that scans every table; backups age out in 35 days | P2-13 | Low |
| G4 | Single server: an outage or loss | M | M | Encrypted off-site backups, write-ahead log archiving, monthly restore drill; the client accepted about 2 hours' outage and up to 5 minutes' data loss | P0-15, P5-12 | Low to people; an availability risk for the business |
| G5 | A backup restore check exposes customer data on a developer's laptop (`pnpm backup:verify --env production`, C-45) | L | H | The dump is decrypted only into a throwaway database container with in-memory storage and no network; no plaintext file is written; the container, downloads and key copy are removed on every exit; it runs only on an encrypted disk (enforced on macOS and Linux, asserted on Windows); the private key lives in the password manager, never on the server; the backups themselves sit encrypted on Backblaze B2 (or R2 after P5-12, C-41, with the solicitor's review under H-23) | P0-15, P5-12 | Low |

### H. Shops and customers outside the UK (IC-4)

**Draft — requires legal review.** What is the same everywhere: the same app, the same customer data as in the UK, nothing extra collected; from the shop one optional extra, its tax number for invoices (for a sole trader it can be a personal ID, so only the shop's owner and our admin owner and finance see it, and it is never on a customer's receipt); 18 and over; no Market; the server in London, files and backups in Europe, some email and error-report providers in the United States. No local copy is kept in any of the three countries.

- **Saudi Arabia.** Law: the Personal Data Protection Law (PDPL); regulator SDAIA. A breach that may harm people is reported within 72 hours (RUNBOOK §57). Open for the adviser: the legal ground for storing abroad and whether we must register with SDAIA.
  **Transfer risk assessment (draft).** *What goes abroad:* name, email, phone, birthday if given, visits, purchase amounts, gold and rewards of adults who join a Saudi shop; no payment cards, no health or other sensitive data asked for. *Why:* one service on one server; it can't run without the data. *Where and how often:* to London continuously, encrypted backups to the EU, single emails and scrubbed error reports to US providers. *Risks:* someone breaks in, a provider or a foreign authority sees data, or people find it harder to use their rights from abroad. *Safeguards:* encryption in transit, phone numbers encrypted in the database, backups encrypted with a key kept off the server, each shop sees only its own members, few people with access, every admin look across shops logged, contracts with the providers (still to be signed, section 9 action 2), export and deletion in the app from anywhere, UK data protection law on top. *Result:* low to medium likelihood, medium harm, **low risk left**. It is reviewed when the adviser has answered, when SDAIA publishes a list of approved countries, or when the draft of 6 Oct 2026 (data to be stored in the Kingdom) is adopted.
- **India.** Law: older IT rules now, the Digital Personal Data Protection Act's main duties from 13 May 2027. Storing abroad is allowed unless India blocks a country; none found blocked. The Act protects under-18s with a parent's proven consent, so we ask for 18 and over instead. CERT-In: serious incidents reported within 6 hours, logs kept 180 days, which may be outside India if handed over in reasonable time.
- **Pakistan.** No general data protection law in force, only a draft; the cybercrime law (PECA) punishes disclosing personal data without permission. We give people there the same rights as in the UK.

**Logs for 180 days, UK users included.** India asks for 180 days. The server has one journal for every country and can't split it, so UK users' log lines stay 180 days too, not 30. *Why that is acceptable:* the lines hold no customer's name, email, phone number or IP address, only a hashed user ID, record and shop IDs, action and time; only the two developers can read them; and a longer log helps to find out what happened when a break-in is noticed late. The same journal holds the server's own sign-in log: the developers' user names and IP addresses, and the IP address of anyone who tries to sign in to the server. The basis is legitimate interests (security). Residual risk: low.

## 6. Legitimate interests assessment: fraud prevention and device signals

1. **Purpose.** Points and rewards have real value to shops and customers. The interest is to stop fake requests, staff collusion, multi-account farming, referral abuse and game cheating. This protects shops and honest customers as well as the platform.
2. **Necessity.** Account-level rules catch some abuse, but one person with several accounts, or staff awarding their own second account, can only be seen through a device link. The signals are limited to two items, the browser family and a keyed hash of the IP address (section 5A; option b, section 7), captured server-side at sign-in, approval and points request, and kept 90 days from the last sighting; a fingerprint hash is added only if the switch is turned on after the solicitor's view (H1). They survive signing out, which the session records P1-12 first compared did not; that session comparison (IP address and user agent of recent sessions, server-side, a match count only) now serves only the referral self-check (P3-11). Flags store ids and counts only.
3. **Balance.** People would expect a rewards scheme to check for cheating. The impact is low: a flag leads to human review, not automatic action; nothing is shared with advertisers; the data is not used for any other purpose. Children are in scope, so the safeguards in section 5A apply to everyone equally. **What reaches a shop (P4-08 "Contact shop").** When the platform team asks a shop to look into a flag, the shop's owners get an in-app notice with only the receipt number (when the flag is about a receipt) and the admin's own message (plain text, at most 500 characters; the dialog tells the admin not to name customers). No flag details, device signals, distances, scores or other customers' data reach the shop, and the push notification says only that a message is waiting. A team member suspended after a review is named to the owners only through their own Team page. These are the minimum a shop needs to check its own records, and the shop is already the controller of its receipts.
4. **Outcome (draft).** Legitimate interests can be relied on. Alternative for the solicitor: the "recognised legitimate interest" for preventing crime added by the Data (Use and Access) Act 2025, which needs no balancing test.
5. **Right to object.** A person can object; the request is handled under [COMPLAINTS_PROCESS.md](COMPLAINTS_PROCESS.md). If fraud checks cannot be switched off for one account without breaking the scheme, the practical result is closing the account, and the notice must say so.

## 7. PECR: reading information from the device

Device signals involve reading information from the person's device, which PECR allows without consent only when strictly necessary for a service the person asked for, or under one of the exemptions added in 2025. Draft view: fraud prevention and security are within "strictly necessary" **only if** the signals are used for nothing else. That is why the single-purpose rule in risk F2 matters. If the solicitor disagrees, the options are (a) ask for consent, which weakens fraud detection, or (b) drop the fingerprint and keep only server-side signals (browser name, hashed IP), which need no device access.

**As built (P4-08): option b is in use.** The device signals are the browser family and a keyed hash of the IP address, both from the request itself; nothing is stored on or read from the device. The keyed hash of request headers (user agent, language, two client hints) is a **passive fingerprint**, not option b: it is built behind `FRAUD_DEVICE_FINGERPRINT`, **off by default** and off on staging and production, and is switched on only after the solicitor answers README question 4 (H-23 pack, decision H1) and this section is updated.

## 8. Children's code: where each standard is met

| Standard | Position |
|---|---|
| Best interests | No advertising profiling; no paid or staked play; marketplace closed to under-18s |
| DPIA | This document |
| Age-appropriate application | 13+ declaration; protections applied to everyone who has not confirmed 18+ |
| Transparency | Plain-language notices and join screen (P5-05) |
| Detrimental use | No review incentives; no pressure messaging; urgency text must be true |
| Policies and community standards | Marketplace rules, reporting and moderation (P4-04, P4-05) |
| Default settings | Marketing off; leaderboard off; location not stored |
| Data minimisation | Section 4 |
| Data sharing | Only with shops the person joined; no advertisers |
| Geolocation | Asked only on tap, used once, never stored. "Near me" search and the points-request distance check (P4-08) are both off by default and per use: the request form shows a visible line and an "Add my location" button, the browser is asked only on that tap, for that one request; no setting keeps it on; the position becomes a distance on the server and is dropped |
| Parental controls | None offered; not needed for the features open to under-18s |
| Profiling | Shop segments by visits and spend only; README question 5 asks whether to exclude under-18s |
| Nudge techniques | Risk C6 |
| Connected toys and devices | Not applicable |
| Online tools | Export, deletion and complaints in the app (P5-01) |

## 9. Actions before sign-off

| # | Action | Owner | Status |
|---|---|---|---|
| 1 | Solicitor answers the ten questions in the [README](README.md) | Client's solicitor (H-23) | Open |
| 2 | Sign processing agreements and confirm transfer bases | Client | Open |
| 3 | Decide README question 5 (under-18s, marketing and segments) before P3-07 | Client and solicitor | Open |

## 10. Sign-off

| Role | Name | Date | Outcome |
|---|---|---|---|
| Controller (client) | | | |
| Solicitor | | | |
| Developer lead | | | |

Residual risk after safeguards: **Low**, with three Medium items awaiting a decision (C1, C3, S2). No prior consultation with the ICO is expected to be needed.
