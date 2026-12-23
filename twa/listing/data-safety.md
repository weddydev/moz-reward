# Play data safety form — draft

**Status: draft for the client and the solicitor (H-74). Not legal advice.** The developer account's owner answers for this form. Sources: `docs/compliance/ROPA.md` (row numbers below) and ARCHITECTURE §4. Change this file in the same commit as a ROPA change; `scripts/twa.test.ts` checks that every row cited exists and every customer and shop row (1–33) is covered.

Play's words: **collected** = sent off the phone; **shared** = passed to another organisation, not counting companies that only work for us (hosting, email, error reports; PROCESSOR_REGISTER §1); **optional** = the person can use the app without giving it.

## Overview questions

| Question | Answer | Why |
|---|---|---|
| Does the app collect or share user data? | Yes | Below |
| Is all of it encrypted in transit? | Yes | HTTPS only (SECURITY; ROPA "Security measures") |
| Can people create an account? | Yes: Google sign-in or an email link | ROPA 1 |
| Can they ask for their data to be deleted? | Yes: in the app, and at `https://app.mozrewards.com/delete-account` | ROPA 25 |
| Independent security review? | No | None has been done |
| Is any of it used for advertising or marketing? | Only messages from a shop the person said yes to | ROPA 10, 17, 18 |

## Data types

"Shops" means the shops the person has joined. Each is its own controller (CONTROLLER_ROLES.md), so data they see is marked as shared, the more open answer.

| Play category | Data type | Collected | Shared | Optional | Purpose | ROPA rows |
|---|---|---|---|---|---|---|
| Location | Approximate location | Yes: position or a typed postcode | postcodes.io (a typed postcode only, with no account attached) | Yes | App functionality | 16 |
| Location | Precise location | Yes | No | Yes | App functionality; fraud prevention | 16, 34a |
| Personal info | Name | Yes | Shops | No | App functionality; account management | 1, 3, 21, 27, 30, 32 |
| Personal info | Email address | Yes | No | No | Account management; security; a shop owner's weekly report | 1, 11, 25, 27, 29, 31, 32, 33 |
| Personal info | User IDs | Yes | Shops (member ID) | No | App functionality; account management | 1, 3, 29, 30, 32, 33 |
| Personal info | Address | Yes: a shop's address when it applies to join; a business seller's (Market) | Buyers (business sellers); postcodes.io (the shop's postcode only) | Yes | App functionality; account management | 22, 27 |
| Personal info | Phone number | Yes | Shops; buyers a seller's number is revealed to | No | App functionality; fraud prevention | 3, 22, 23, 27, 30, 32, 33 |
| Personal info | Race, politics, religion, sexual orientation | No | No | — | — | — |
| Personal info | Other info | Yes: birthday (day and month); 18+ answer | Shops (a treat a week before) | Yes | App functionality; marketing (birthday treats) | 4, 17 |
| Financial info | Purchase history | Yes: date, amount, items, receipt | Shops | No | App functionality; fraud prevention | 6, 7, 8, 9, 15, 28, 30 |
| Financial info | Payment info, credit score, other | No (see "To settle" for shop owners) | No | — | — | — |
| Health and fitness | Any | No | No | — | — | — |
| Messages | Emails, SMS, other in-app messages | No | No | — | — | — |
| Photos and videos | Photos | Yes: receipt and listing photos | Shops; Market visitors | Yes | App functionality | 8, 22 |
| Audio files; files and docs; calendar; contacts | Any | No | No | — | — | — |
| App activity | App interactions | Yes | Shops (visits, progress) | No | App functionality; analytics (only if agreed); marketing (only if agreed) | 5, 10, 18, 19, 20, 24, 26 |
| App activity | Other user-generated content | Yes: feedback, listings, reports, complaints | Shops; Market visitors | Yes | App functionality; safety | 13, 14, 22, 23, 35, 40 |
| App activity | Other actions | Yes: game plays and scores | Other members, if the leaderboard is on | Yes | App functionality; fraud prevention | 21 |
| App activity | In-app search history; installed apps | No | No | — | — | — |
| Web browsing | Web browsing history | No | No | — | — | — |
| App info and performance | Crash logs | Yes | No | No | Fault finding | 38 |
| App info and performance | Diagnostics | Yes | No | No | Fault finding; security | 37 |
| Device or other IDs | Device or other IDs | Yes: push address, session record, hashed IP address | Browser push services (deliver the message) | No | App functionality; fraud prevention and security | 2, 11, 12, 34, 36 |

## To settle before the form is sent

- [ ] **Location "processed ephemerally":** the position is never stored, but a distance worked out from it may be kept with a fraud flag (34a), so the draft does not claim it.
- [ ] **Shared with shops:** Play lets an app leave out sharing the person starts themselves (joining a shop). The draft declares it; the solicitor may prefer otherwise.
- [ ] **postcodes.io:** it gets a postcode and nothing about the person, and is a third party, not a processor (COMPLIANCE §2.3). The draft declares it; the solicitor may prefer otherwise.
- [ ] **Shop owners and staff** use the same app. The draft covers their data too: the application (27), plan payments (28: amount, method, reference, invoice; no card or bank details in the app), staff sign-in (29: password hash, second-factor secret, passkeys, for which Play has no data type) and the weekly report (31). Confirm that plan payments belong under "Purchase history" and not "Other financial info". Also confirm whether the 5 characters of a staff password's hash sent to Have I Been Pwned need declaring.
- [ ] **The Market is off in production** until its legal pages are signed off. The rows that mention it stay in, so that turning it on does not make the form wrong.
- [ ] **"Contains ads":** shops can be given a labelled "Featured" place in Offers (`featured_slots`). The client says whether that is paid for; if it is, the answer is Yes.
- [ ] Re-read against ROPA on the day the form is sent.
