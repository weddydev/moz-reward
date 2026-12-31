# Record of processing activities (ROPA)

**Status: Draft — requires legal review (H-23). Not legal advice.** UK GDPR Art. 30. Last updated 29 Dec 2026.

## Controller details

| | |
|---|---|
| Platform controller | [Client legal name], [registered address], company number [ ] |
| ICO registration number | [to add once the data protection fee is paid] |
| Contact for data protection | [name, email] |
| Data protection officer | [none appointed / name] — question 10 in the README |
| Shop controllers | Each shop is its own controller for its member data ([CONTROLLER_ROLES.md](CONTROLLER_ROLES.md)). A shop keeps its own record; this document shows what the platform does for it. |

## How to read the table

- **Basis** is the draft lawful basis under UK GDPR Art. 6, from COMPLIANCE §2.2. "LI" means legitimate interests.
- **Controller**: P = platform, S = shop. "S (P delivers)" means the shop decides the purpose and the platform runs the system.
- **Kept for** points to [RETENTION_SCHEDULE.md](RETENTION_SCHEDULE.md). A row marked ⚠ has no period in the product rules yet; the schedule proposes one.
- **Recipients** are named in [PROCESSOR_REGISTER.md](PROCESSOR_REGISTER.md). Every row also passes through the host (Hostinger), the network edge (Cloudflare) and encrypted backups (Backblaze B2 today; R2 if P5-12 moves them, C-41); those three are not repeated in each row.
- No special category data (health, ethnicity, religion and so on) is requested anywhere. Free-text fields (feedback notes, listing descriptions, shop notes) could contain it if a person types it; they are length-limited and never used for segments.

## Customers

| # | Activity and purpose | People | Data | Basis | Controller | Other recipients | Kept for |
|---|---|---|---|---|---|---|---|
| 1 | Account and sign-in (Google or email link) | Customers | Email, name, Google account identifier, sign-in link tokens, sessions | Contract | P | Google (sign-in), Resend / Brevo (the link email) | Account life; tokens 24 h; sessions per schedule |
| 2 | Signed-in devices list and session security | Customers, staff, admins | Session records: browser name, hashed IP address, last seen | LI (security) | P | — | Session life + 30 days |
| 3 | Customer profile | Customers | Full name, mobile (encrypted, plus a keyed hash for lookup), member ID, sound and motion preferences, the version of the Terms of Use agreed at joining and when (IC-4; the latest only) | Contract | P; shared with each joined shop | — | Account life |
| 4 | Age declarations | Customers | "I am 13 or over" tick; the 18+ check (P4-03): birth month and year, used once to set an 18+ flag and its date and never stored; an under-18 answer keeps only the date it was given | LI (child safety) | P | — | Flag and date: account life. Under-18 answer date: 12 months (so the person isn't asked again; support can clear it), deleted on erasure. The month and year: not stored |
| 5 | Loyalty membership | Customers | Which shops joined, join date, visit count, last visit, progress, tier, streak, leave date | Contract | S (P delivers) | — | Account life; frozen progress 30 days after leaving |
| 6 | Points requests, approvals and reversals | Customers, staff | Request time, status, amount spent, items, approving staff member, reject or reversal reason | Contract | S (P delivers) | — | Rejected or expired: 24 months. Approved ⚠ |
| 7 | Points ledger | Customers (by membership ID only) | Gold earned, bonus, reversal and expiry entries. No names, emails, phones or free text | Contract | S (P delivers) | — | Kept; pseudonymous after erasure |
| 8 | Digital receipts and receipt photos | Customers, staff | Shop, date, items, amount, gold, staff initials, receipt number; optional photo | Contract | S (P delivers) | — | Photos 12 months. Receipt records ⚠ |
| 9 | Rewards and redemption codes | Customers, staff | Reward unlocked and redeemed, one-time code, confirming staff member | Contract | S (P delivers) | — | Account life; codes 15 min |
| 10 | Marketing messages from shops (push and in-app inbox, never email) | Customers who opted in | Opt-in per shop with history (who, when, how, wording version), mute, categories, messages sent | Consent | S | Browser push services | Consent history: account life. Messages: 12 months |
| 11 | Service messages (approval, rejection, expiry, redeem, security, programme changes) | Customers | Inbox items; push text with no personal data beyond the message | Contract | P and S | Browser push services; Resend / Brevo for sign-in and security mail only | 12 months |
| 12 | Push subscriptions | Customers, staff | Push address and keys issued by the browser, browser name, last seen | Consent (browser permission) | P | Browser push services | Until removed ⚠ |
| 13 | Private feedback to a shop | Customers | Star rating, chosen phrases, note, shop's reply, whether the Google button was pressed | Contract | P; S for feedback it receives | — | 24 months |
| 14 | Review help: a suggested draft (built; staging on, production off until launch) | Customers confirmed 18 or over who press the button | Stars, chosen phrases and the note, used on our server to write the draft; a flag on private feedback that a draft was used; a daily count of uses per account | Contract (optional feature) | P | None (nothing leaves our server) | Draft: not stored by us, unless the customer sends it as private feedback (then it is kept as the note, 24 months). Flag: 24 months, with the feedback. Daily count: 48 h |
| 15 | Offers: claims, saved offers, private offers | Customers | Offer claimed, claim code, saved list, accept or skip of a private offer | Contract; consent for private offers and reminders | P for the feed; S for its offers | — | Claims and private offers 24 months after the offer ends (G3, proposed); saved offers 30 days after it ends |
| 16 | "Near me" search | Customers and visitors | Location or postcode, used for one search | Consent on tap | P | postcodes.io (postcode only) | Never stored or logged |
| 17 | Birthday treats | Customers who gave a birthday and opted in | Birthday day and month; a draft offer shown to the shop 7 days before | Consent | S | — | Account life; drafts ⚠ |
| 18 | Win-back suggestions | Customers who opted in | Last visit date compared with the shop's threshold; a draft offer | Consent for the message; LI of the shop for the suggestion | S | — | Drafts ⚠ |
| 19 | Refer a friend | Referrer and friend | Who referred whom, when the bonus was paid; device hash for the self-referral check | Contract; LI (abuse) | S (P delivers) | — | Account life; device hash 90 days |
| 20 | Monthly recap and share cards | Customers | Visits, gold earned, ingots, favourite shop. Cards never carry phone, email or member ID | Contract; consent for the recap push | P | — | Regenerated on demand |
| 21 | Mini game and leaderboard | Customers | Each game the server issued: start and send times, chosen shop (none = practice), seed, score, the drop times (to check the score is possible), outcome and any bonus; best score; leaderboard choice with the time it was switched on, and a 4-digit handle. On a shop's weekly leaderboard (only if opted in): the display name (first name and last initial only if 18+ confirmed, otherwise "Stacker" and the handle) and that week's best score | Contract for the game and any bonus; consent for the leaderboard (off by default; the switch and its time are the consent record; switching off takes the player off every board at once) | P | Other current members of the same shop see the leaderboard rows (display name, weekly best, rank); never the account, email or full name | Games 12 months after the start; open fraud evidence until the flag closes. Best score, choice and handle: account life. Erasure deletes them all; the paid bonus stays in the ledger without personal data |
| 22 | Marketplace listings | Sellers | Photos (location data stripped), title, description, price, town or postcode district, contact number (encrypted), seller type; business name and address for business sellers | Contract | P | — | 30 days after the listing ends |
| 23 | Marketplace safety: number reveals, blocks, reports, moderation | Buyers, sellers, reporters | Who revealed which number and when; blocks; report reason and outcome; moderation decisions, strikes, appeals | Contract; LI (safety) for reveal logs; legal obligation (Online Safety Act records) | P | — | Reveal logs 12 months. Reports, moderation decisions, appeals and strikes 2 years after the latest decision, an appeal's included, and never while an appeal is open or a suspension is in force; removed-listing snapshots 2 years after the removal (P4-04; identities cut on erasure) ⚠ |
| 24 | First-party analytics | Visitors and customers who agree | Page views and events with the IP address anonymised; no advertising identifiers | As built: consent. Product rule: LI with opt-out — README question 2 | P | None (self-hosted) | ⚠ |
| 25 | Account deletion, data export and other rights requests | Requesters | Request type, dates, status, export file | Legal obligation | P | Resend / Brevo (the notice email) | Export files 7 days ⚠; request records ⚠ |
| 26 | Inactive account review | Customers inactive 24 months | Last activity date | LI (data minimisation) | P | — | Notice, then erasure |

## Shops, staff and the platform team

| # | Activity and purpose | People | Data | Basis | Controller | Other recipients | Kept for |
|---|---|---|---|---|---|---|---|
| 27 | Shop applications | Applicants | Business and trading name, owner name, email, phone, address, optional Companies House number, plan choice | Contract (steps before a contract) | P | Cloudflare Turnstile (bot check), postcodes.io (a UK postcode only), OpenStreetMap tile servers (map tiles for the shop's pin), Resend / Brevo | Rejected applications ⚠; accepted: shop life |
| 28 | Plans, manual payment records and invoices | Shop owners | Amount, method, reference, dates, invoice; outside the UK the shop's tax number, if it gives one (for a sole trader it can be a personal ID): seen by the shop's owner and our admin owner and finance only, printed on invoices and credit notes, never on a customer's receipt | Contract; legal obligation (accounts) | P | — | 6 years; the saved tax number until the shop removes it or its record is deleted |
| 29 | Staff and admin accounts | Shop staff, platform team | Email, password hash, second-factor secret and recovery codes (encrypted), passkeys, role, award limit | Contract; LI (security) | P; S for who its staff are | Resend / Brevo (invites, lockout notices); Have I Been Pwned (5 characters of a password hash, never the password) | While active; then per schedule |
| 30 | Shop customer list, segments, notes and export | Members of the shop | Name, member ID, phone (masked; each reveal logged), visits, spend, progress, opt-in status, shop's notes. Star rating is never a segment | Contract; S's LI for notes | S | — | Account life; notes removed on erasure |
| 31 | Shop reports and weekly owner email | Shop owners; members in totals only | Counts and totals; owner's email | Contract; LI (owner may opt out) | P and S | Resend / Brevo | Totals are not personal data |
| 32 | Platform support: customer lookup, view as shop, blocking | Customers, staff | Any account data needed to resolve a case; every cross-shop read is logged | Contract; LI | P | — | Audit log 2 years |
| 33 | Account recovery after lost access | Customers | Member ID, last shop visited, phone; two different admins; 72-hour hold with a notice to the old email | Contract; LI (security) | P | Resend / Brevo | Audit log 2 years |

## Security, fraud and operations

| # | Activity and purpose | People | Data | Basis | Controller | Other recipients | Kept for |
|---|---|---|---|---|---|---|---|
| 34 | Fraud and abuse prevention | Customers, staff | Device signals (P4-08: browser family and a keyed hash of the IP address, IPv6 by /64, with where each was captured: sign-in, approval or points request; a passive header fingerprint hash only if switched on after the solicitor's view, off, DPIA §7), rule results, flags and their evidence (ids and counts); rate-limit counters. The referral self-check still compares recent sessions' IP and user agent server-side (P1-12, P3-11) | LI — assessment in [DPIA.md](DPIA.md) §6 | P | Cloudflare (Turnstile, traffic filtering) | Signals 90 days; flags ⚠ |
| 34a | Fraud check on a points request: distance from the shop (P4-08 rule 10) | Customers who tap "Add my location" on a points request | The browser position (latitude, longitude, accuracy), sent only when the customer taps "Add my location" on that one request (off by default on every request; no stored preference). The server works out the distance to the shop and drops the position: it is never stored, logged (logger and Sentry redact it) or put in a job. Only when the distance is over 3.0 km (accuracy 1 km or better) does a job carry the distance (km, rounded to 0.1) and the request ID, and a flag keeps that distance as evidence | LI (fraud prevention) — [DPIA.md](DPIA.md) §4, §8; consent-like control: asked by tap each time (H2) | P | — | Position: not stored. Distance: with the flag (flags ⚠) |
| 35 | Review-rule guard | Customers, shops | A flag when a private offer goes to a customer within 14 days of their feedback | Legal obligation; LI | P | — | With moderation records ⚠ |
| 36 | Audit log | Staff, admins, customers by ID | Who did what to which record, when, hashed IP | LI; legal obligation where it applies | P | — | 2 years (whole months removed) |
| 37 | Application logs | All users | Request ID, hashed user ID, shop ID, action, timing. Tokens, phones, emails and codes are redacted. The same journal holds the server's own sign-in log (sshd, fail2ban): developers' user names and IP addresses, and the IP addresses of anyone who tries to sign in to the server | LI (security, fault finding) | P | — | 180 days |
| 38 | Error monitoring | All users and visitors | Error reports from our server and, on production, from every visitor's browser: the error, the page address, the last clicks, page changes and network requests (addresses only), which field was typed in (never the text), and the browser, operating system and sometimes device model (user agent). Element labels, emails, phone numbers, tokens and invite codes are scrubbed in the browser and again on our server, which forwards named fields only; free text in an error can remain. No IP address or account is sent, and nothing is stored on the device | LI | P | Sentry | 30 days at the provider |
| 39 | Backups | All | Encrypted copies of the databases | LI; legal obligation (security of processing) | P | Backblaze B2 (EU Central; R2 if P5-12 moves them, C-41) | 35 days |
| 39a | Backup restore check (`pnpm backup:verify --env production`, C-45) | All | A developer's laptop downloads the newest encrypted dump and decrypts it into a throwaway database container whose data lives in memory only (tmpfs, no network), runs the restore checks and removes everything on exit; no plaintext file is written and nothing is kept. Run only on an encrypted disk: enforced on macOS (FileVault) and Linux (LUKS), asserted with `--disk-encrypted` on Windows (BitLocker) (SECURITY §11) | LI; legal obligation (security of processing: proof that backups can be restored) | P | — (the developer's own laptop; the private key is in the password manager, never on the server) | Minutes: removed when the check ends |
| 40 | Complaints about data protection | Complainants | Complaint, correspondence, outcome | Legal obligation | P | Resend / Brevo | ⚠ |
| 41 | Incident and breach records | Affected people | What happened, who was affected, actions taken | Legal obligation | P | — | ⚠ |

## Storage on the person's device

Listed here so the Cookie Notice (Phase 5) can be written from one place. Everything is our own except `cf_clearance`, which Cloudflare sets on our domain.

| Item | Purpose | Needs consent? (draft view) |
|---|---|---|
| Session cookie | Keeps the person signed in | No: strictly necessary |
| `cf_clearance` cookie (Cloudflare, on `.mozrewards.com`; 365 days as seen on staging, 24 Dec 2026) | Cloudflare's proof that the browser passed its bot check | No: strictly necessary (security; Cloudflare's docs list it so) |
| `moz_consent` cookie | Remembers the analytics choice | No: strictly necessary |
| Preference storage (sound, reduced motion) | Remembers settings before sign-in. While a customer is signed in, the sync marker also holds a one-way tag of the account, so one account's settings aren't saved to another's; removed at sign-out | No: the person asked for it |
| Per-shop entry-animation marker (this browser session only) | Stops the welcome animation replaying | No: appearance only |
| Offline member card and last QR token (not used after a day, then deleted when the app next opens) | Lets the member card show without signal | No: the person asked for it |
| Offline Wallet copy: shops, gold, next reward (not used after a day, then deleted when the app next opens) | Lets the Wallet show without signal | No: the person asked for it (solicitor, H-23) |
| Photo cache: up to 60 of the app's own sample shop photos | Photos load faster | Open question for the solicitor (H-23): a speed cache may not count as strictly necessary |
| `moz-push` cookie (30 days at most) | Turns notifications back on when the browser has cleared its own storage, only for the same sign-in | No: the person turned notifications on (solicitor, H-23) |
| `moz:install` (storage): installed, or the date "Install" was declined | Keeps the Install button away after that (14 days when declined) | No: remembers the person's own choice |
| `moz:android-app` (this browser session only) | Hides the Install button inside the Android app | No: appearance only |
| `moz-country` cookie (180 days) | Remembers the country chosen on the Offers page: a country code, nothing about the person. Written only when they tap a country | No: remembers the person's own choice |
| Push subscription | Notifications | Asked through the browser permission, after a pre-prompt |
| Analytics script | Visit statistics | Yes as built — README question 2 |
| Device signals | Fraud and security only. As built (option b): nothing stored on or read from the device; browser family and hashed IP come from the request itself. A passive header fingerprint is built but off (DPIA §7) | No for option b (draft view); the fingerprint stays off until README question 4 is answered |

## Notice lines drafted with a feature

Lines the Privacy Policy (P5-05) must carry, drafted when the feature was built. Same status as this document: draft, for the solicitor (H-23).

- **Stack the Gold leaderboard (row 21; P4-07).** "If you switch on *Show me on leaderboards*, other members of each shop you have joined can see your best Stack the Gold score that week, with your first name and the first letter of your last name if you have confirmed you are 18 or over, otherwise an anonymous name such as "Stacker 4821". We use your consent for this: it is off until you switch it on, and you can switch it off at any time on the leaderboard page, which takes you off every leaderboard at once. We keep each game for 12 months to check scores and stop cheating. The leaderboard has no prizes." The same words, shorter, sit by the switch in the app.

## Shops and customers outside the UK (IC-4; draft, requires legal review)

The rows above apply unchanged: the same activities, data, recipients and periods. What differs:

| Country | People | Law and regulator | Stored | Different from the UK |
|---|---|---|---|---|
| Saudi Arabia | Adults (18+) who join a shop there, its owner and staff | PDPL; SDAIA | London; files and backups in the EU | Transfer risk assessment in DPIA section 5H; breach report within 72 hours; ground for storing abroad and registration open (adviser) |
| India | The same | IT rules and CERT-In's directions; DPDP Act, main duties from 13 May 2027 | The same | Incident report to CERT-In within 6 hours; logs kept 180 days (row 37) |
| Pakistan | The same | No general law in force; PECA | The same | Nothing found |

No Market, no under-18s and no online payment in these countries. A shop there is the controller of its own member data, as in the UK.

## International transfers

Customer data is stored in the United Kingdom (host), in Cloudflare R2 with a Europe location hint (uploads) and, encrypted, in Backblaze B2's EU Central region (backups; C-41). Some providers are based in the United States or route through it. The basis for each is in [PROCESSOR_REGISTER.md](PROCESSOR_REGISTER.md) and must be confirmed from the signed agreement.

## Security measures (summary; detail in SECURITY.md)

Encryption in transit; field-level encryption for phone numbers; encrypted backups with the private key held off the server; row-level security in the database so one shop cannot read another's data; mandatory second factor for staff and admins; per-role session limits; rate limits; redacted logs; append-only audit log; tested restore.
