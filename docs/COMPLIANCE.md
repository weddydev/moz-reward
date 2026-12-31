# UK compliance rules for the build — Moz Rewards

These are product rules the code must enforce. They are not legal advice; the client's solicitor reviews policies before launch. When a feature touches one of these areas, read the section first.

## 1. Reviews (DMCC Act 2024, CMA fake-review guidance CMA208, Google Maps content policy)

- **No review gating.** Every rating (1–5) gets the same steps, questions and buttons, with the same size, colour weight and order; only the name of the rating differs ("the shop hears first", human, 29 Dec 2026): stars, "Submit rating", then one pop-up, "What could {shop} do better?", with two equal buttons, "Send to the shop" and "Skip". After Send, "We heard you" (only once the feedback is really sent) with "Post on Google", if the shop has a Google link, in the sheet's fixed bottom bar, in view without scrolling; after Skip, the same two options, equal: "Post on Google" (if the shop has a Google link) and "Send to the shop privately". What comes next depends only on Send or Skip, never on the stars. No extra steps, questions, delays or exit buttons for low ratings. No logic anywhere branches on rating to change what the customer can do.
- **No incentives** for reviews: no points, offers, game plays or entries linked to rating or reviewing.
- **Review-incentive guard** (shops must not reward or punish feedback indirectly):
  - The feedback inbox has no "send offer" or reward action.
  - Star rating is never a customer segment, filter for offers, or offer audience.
  - Any private offer sent to a customer within 14 days of that customer's feedback is flagged to the moderation queue (the offer still sends; moderation reviews the pattern).
- The only rating-dependent behaviour allowed: alerting the shop to low ratings so it can resolve problems. Resolution is never conditional on changing a review.
- Review help only puts the customer's own chips and note into a draft, on our server (no outside AI service); never invents experiences; never defaults to 5 stars; the same for every rating; the customer edits before posting.
- Shops cannot delete or hide private feedback.
- We do not publish shop star ratings in the app at launch. If ever added: publish a fake-review policy, show all ratings including negative and recent ones, take reasonable steps against fake reviews.
- Add a test asserting that the review sheet renders identical actions for ratings 1–5: at the stars, in the pop-up, after Send and after Skip.

## 2. Personal data (UK GDPR, DPA 2018, Data (Use and Access) Act 2025)

- Privacy notice explains: what we collect, why, sharing with the joined shop (name, phone, member ID, visit history, birthday day+month if given), retention, rights.
- Data export and deletion available in-app; admin queue tracks deadlines (1 month, or 30 days if sooner).
- Minimise: no precise location stored; birthday day+month only; the birth month and year asked by the 18+ check are checked once and not stored (only the flag and its date); phone not shown in share cards or public pages.
- Shops are told (Shop Terms) how they may use customer data (only for their own loyalty/offers, no export for other purposes). Customer list export is owner-only, 2FA re-auth, audit-logged.

**Drafts and review.** Claude drafts the ROPA, DPIA, processor register and retention schedule in task P0-21 under `docs/compliance/`. The client's solicitor reviews them (human task H-23). Code follows the defaults below until the solicitor confirms or changes them.

### 2.1 Controller roles

- **Platform (Moz Rewards) = controller** for accounts, sign-in, security, fraud prevention, the Offers feed, marketplace, game, notifications delivery and admin.
- **Each shop = independent controller** for its member data (membership, visits, notes, its marketing). Shop Terms set this out, with data-sharing terms: purpose limits, security duties, no onward export, help with rights requests, prompt breach notice to each other.
- Privacy notice and Shop Terms state these roles in plain words.

### 2.2 ROPA and lawful basis

The ROPA lists every purpose. Lawful basis per purpose (draft, solicitor to confirm):

| Purpose | Lawful basis | Controller |
|---|---|---|
| Account, sign-in, profile | Contract | Platform |
| Loyalty membership, points, rewards, receipts | Contract | Shop (platform delivers) |
| Marketing push / inbox from shops (never email) | Consent (`marketing_opt_in`) | Shop |
| Transactional messages | Contract | Platform / shop |
| Fraud and abuse prevention, device signals | Legitimate interests (LIA in DPIA) | Platform |
| Security, audit and application logs | Legitimate interests; legal obligation where it applies | Platform |
| Private feedback, review help | Contract (feature the customer chooses) | Platform; shop for feedback it receives |
| Marketplace listings, reveal logs, reports | Contract; legitimate interests (safety) for reveal logs | Platform |
| Game and leaderboard | Contract; consent for leaderboard display (opt-in) | Platform |
| 18+ flag (birth month and year, checked once, not stored; an under-18 answer's date for 12 months), 13+ declaration | Legitimate interests (child safety) | Platform |
| Birthday treats | Consent (optional field + marketing opt-in) | Shop |
| "Near me" location | Consent on tap; never stored | Platform |
| First-party analytics | Legitimate interests (statistical purposes, with opt-out) | Platform |
| Shop applications, plans, invoices | Contract; legal obligation (accounting) | Platform |
| Rights requests and complaints | Legal obligation | Platform |

### 2.3 Processor register

Each processor is listed with: purpose, data categories, location, transfer basis, DPA signed (yes/no), sub-processors link. Transfer basis is one of: UK adequacy (incl. EU/EEA and the UK–US data bridge for certified US companies), IDTA, or the UK Addendum to the EU SCCs. No processor goes live without an entry.

Processors to register:

| Processor | Purpose | Notes |
|---|---|---|
| Hostinger | VPS host for the app, worker, Postgres, Redis, logs and Umami (production and staging) | Server located in the UK; confirm the contracting entity and any support-access locations in its DPA |
| Cloudflare | DNS, CDN, Tunnel, WAF, Turnstile, R2 (uploads and encrypted backups) | Backups are encrypted before upload; retained 35 days |
| Resend, Brevo | Email (primary, failover) | Transactional and auth mail only; marketing is never emailed (§3) |
| Sentry | Error monitoring | PII scrubbing on; choose the EU data region at sign-up where offered |
| UptimeRobot | Uptime monitoring | Receives public URLs and the developers' contact details only; no customer data |
| Google | OAuth sign-in; Business Profile API only if that optional feature is enabled | Review help sends nothing to Google or any other provider (drafts are written on our server, P3-02b) |
| GitHub | Code and CI only | No production personal data; test data is synthetic. Staging data is synthetic except while TEMPORARY T-23 is open (DR, from 17 Dec 2026): the client's demo shop owners and their customers use staging, so it holds real personal data under the same controls as production (never copied into CI, logs, issues or artifacts) |

Umami analytics is self-hosted on our VPS, so it adds no processor. postcodes.io receives postcodes only and OpenStreetMap's tile servers receive map tile requests from the owner's Settings page and from an applicant's `/join` page; both are noted as third parties, not processors.

### 2.4 DPIA

A DPIA is completed **before Phase 1 goes live** to real customers. It covers at least: fraud monitoring and device signals, children and age checks, review help, marketing notifications, marketplace reveal logs. It is updated when a feature changes the risk.

### 2.5 Complaints (Data (Use and Access) Act 2025)

- A data protection complaints process: in-app and email route, acknowledgement within 30 days, decision without undue delay, records kept.
- The privacy notice explains how to complain to us and then to the ICO. It names one contact for privacy questions and complaints, for every country (IC-4; `operator.ts`, a placeholder until the client gives the name). Outside the UK it names the local body: SDAIA (Saudi Arabia), the Data Protection Board (India, from 13 May 2027), none for Pakistan.

### 2.6 Retention schedule

Defaults — solicitor to confirm. Removal is a scheduled job per row, except audit logs.

| Data | Kept for |
|---|---|
| Magic-link tokens | 24 h |
| Sessions | Role session lifetime + 30 days |
| Notifications (inbox) | 12 months |
| Rejected / expired requests | 24 months |
| Cancelled requests and expiry warnings | 24 months (after the decision / after the warning was sent) |
| Private feedback | 24 months |
| Game sessions | 12 months |
| Marketplace listings | 30 days after end |
| Reveal logs | 12 months (a marketplace reveal log keeps ids, the day and the time only, and stays its 12 months after the listing is purged or the seller erased, pseudonymous; C-215) |
| Age-check refusals | The date of an under-18 answer to the 18+ check, nothing else (the birth month and year are never stored): 12 months, so the customer isn't asked again; deleted at once on erasure (P4-03) |
| Moderation records | Reports, queue items, moderation actions, appeals, strikes and removed-listing snapshots (P4-04, Online Safety Act records): 2 years after the item's latest decision, an appeal's included (a removal snapshot: 2 years after the removal); open items and items with an open appeal stay, and so does an item whose action still holds a seller's suspension. On erasure the reporter's and the seller's ids are cut (an appeal's text becomes "[erased]") and their strikes and suspension go; the records stay. The customer's export holds the reports they made (what, why, outcome) and the decisions about their listings or seller profile (action, reason, appeal), their strikes, a suspension and their removed listings' snapshots; never who reported or which moderator decided. Solicitor to confirm |
| Device signals | 90 days (a session's IP address and user agent; the hashed device signals of the fraud rules, from when last seen; deleted at once on erasure) |
| Fraud flags | 24 months after the flag is closed (dismissed or confirmed); open flags stay |
| Platform broadcasts | An admin owner's notices to shop teams (title, text, times, the admin who created or cancelled it) and which shops each reached (P4-09): 24 months after the banner's last day. The team's inbox rows follow the inbox's 12 months |
| Fraud rule counters | The fraud rules' award markers and counts, ids only (P4-08): award markers 90 days; a shop's daily award totals 35 days; a customer's daily award count 7 days; a team member's weekly count per customer 6 weeks. A customer's counts are deleted at once on erasure |
| Rejected shop applications | 12 months after the rejection, with their review notes (C-134) |
| Account recoveries and data requests | 24 months after they finished (an export's file goes after 7 days) |
| Receipts and receipt PDFs | With the shop's records; removed with the shop's receipts when the shop is closed or deleted |
| Receipt photos | 12 months |
| Audit logs | 2 years (monthly partitions; dropping a partition is the only removal, and only once the hourly write-once export has covered that month with a matching row count, P5-07). The exported copy (hourly objects in the locked audit bucket, the same scrubbed rows) is kept 25 months by the bucket's lock rule and lifecycle, then deleted |
| Application logs | 180 days (IC-4: India's CERT-In asks for 180, and one journal serves every country; the server's own sign-in log is in it too) |
| Backups (dumps, base backups and WAL) | 35 days |
| Shop invoices and payment records | 6 years (accounting) |
| Saved offers | A customer's bookmarks: 30 days after the offer ends (or is stopped or removed); deleted at once on erasure or when the customer removes one |
| Suggestions | A shop's birthday and win-back drafts for a customer (P3-10): 12 months after they were made, whatever the owner did with them; deleted at once on erasure |
| Referrals | Who referred whom at a shop and what each referral paid, membership ids only (P3-11): 24 months after the friend's qualifying approval, or after the friend joined when none came; kept pseudonymous on erasure like the ledger. A member's invite code: while the membership exists; deleted at once on erasure |
| Offer claims and private offers | 24 months after the offer ends (or is stopped or removed): claims with their claim codes, a customer's private offers (Accept / Skip) and the shop's private-offer targets. On erasure a customer's private offers go at once; their claims stay, pseudonymous like the ledger (live claim codes voided) |
| Push subscriptions and push records | A device's push subscription (endpoint and keys): until its session ends (sign-out, revocation, or 30 days after expiry), 90 days unused, or at once on erasure. Push delivery records and the marketing-push cap count: 30 days (P3-07) |
| Notification preferences | The customer's global categories while the account exists; deleted on erasure. Each category change is a consent record, kept pseudonymous like marketing consents (P3-07) |
| Monthly recaps | A customer's monthly numbers (visits, gold earned, ingots filled, favourite shop's name) (P3-12): 13 months after each was made, so last year's same month can still be shown; deleted at once on erasure |
| Weekly owner email records | Which shop owner was sent which week's summary and when, ids and times only (P3-12): 90 days after each was made; removed with the shop or the account |
| Announcements and notice slots | A shop's announcements with their author, and its weekly notice slots with the team member whose announcement or offer notification used each one (`announcements.created_by`, `shop_notices.used_by`; P3-04, P3-14): with the shop's records, removed with the shop. The author link points at the account: an erased member stays a scrubbed name, a deleted account clears it |
| Data protection complaints | A customer's complaint about how their data was handled (P5-01, §2.5): what it was about, its text, when it was made, acknowledged and closed. Kept 3 years after it was closed (open ones stay until closed). On erasure the text is removed at once and the record stays pseudonymous |
| Inactive customer accounts | Reviewed at 24 months of inactivity (no sign-in, no visit or redemption): flagged for an admin, who may open an erasure request (notice, then erasure); never deleted automatically |
| Copies on the customer's own phone | For use without signal: the member card with its latest QR token and a short copy of the Wallet, not used after a day and deleted the next time the app opens after that; up to 60 of the app's own sample shop photos. The card, the Wallet copy and the sample photos are all removed at sign-out, when a page loads signed out, and when another account signs in (P5-02, P5-13); notifications still showing from the app are closed at sign-out (P5-14). The `moz-push` cookie (this browser had notifications on for this sign-in; no personal data readable in it): 30 days at most |
| Password reset links | 30 days after a shop team member or admin asked for one: ids, times and the token's hash, never the address (P5-14) |
| Tax number saved for a shop outside the UK | Until the shop removes it, or 30 days after the shop closes; the copy printed on an invoice stays with the invoice (IC-5) |
| Closed team invites | A shop's team invite after it was accepted, revoked or expired: the address it was sent to for 30 days, then a placeholder in its place; the record itself (ids, role, times) stays with the shop's records. An invite that expired unused is closed (revoked) at that moment, so it leaves the owner's Staff list and can't be re-sent; the owner sends a new one. Kept longer only while an admin may still re-send a new shop's owner invite, at most until 30 days after that shop closed. Two-step set-up links and admin invites keep the address for now (FOLLOWUPS P2-04) |

### 2.7 Ledger, erasure and DSAR

- The ledger holds no personal data: membership / subject IDs only. Receipts carry the approving staff member's initials (at most 3 letters), kept after that staff member's erasure.
- **Erasure** anonymises the user and the customer profile (name, email, phone ciphertext, birthday, the 18+ flag and its date, any under-18 answer's date). Ledger and audit rows stay, pseudonymous.
- **Deletion cascade**: marketplace listings removed; feedback text redacted; live redeem and claim codes voided; sessions and push subscriptions revoked; a sole shop owner must transfer or close the shop first; backups age out within 35 days. Completed within 1 month of the request, or 30 days if sooner.
- **DSAR export scope**: profile, memberships, ledger, requests (incl. a reject's preset reason and the shop's note), receipts (incl. their PDFs), rewards, redemptions, claims, feedback, listings, reveal logs, notifications, consents, devices, fraud flags (where lawful to disclose), notes about the customer, referrals and invite codes (P3-11), moderation records (P4-04: reports the customer made, decisions about their listings or seller profile with their appeals, strikes, a suspension and removed-listing snapshots; never the reporter's or the moderator's identity).
- Google Play requires a public web URL for account deletion: `/delete-account` (PRODUCT.md §17).

### 2.8 Device signals

Device signals (fingerprint hash, user agent, IP hash) are used **only** for fraud and security, never for marketing or analytics. They are disclosed in the Cookie Notice. Whether they fall under the PECR storage/access exemptions (as amended by DUAA 2025) is checked in the DPIA. Kept 90 days.

**As built (P4-08, decision H1, 11 Dec 2026):** option b of DPIA §7. A signal is the browser family (not the full user agent) and a keyed hash of the IP address, taken server-side at sign-in, approval and points request; nothing is read from the device. The passive header fingerprint hash is built behind `FRAUD_DEVICE_FINGERPRINT`, off by default and in every environment, until the solicitor's view (H-23). Only fraud jobs, the sign-in hook and the two in-shop capture services may import the module (ESLint rule + static test).

## 3. Marketing messages and cookies (PECR as amended)

- **Marketing goes by push and in-app inbox only, never by email** (email budget, ARCHITECTURE §10).
- **One marketing-consent rule for every channel** (push, in-app inbox, and email if marketing email is ever added):
  - `membership.marketing_opt_in` defaults to false and is asked clearly at join (unticked). It can be changed any time.
  - Marketing (announcements, offer notifications, private offers, birthday, win-back, happy-hour push, saved-offer and Daily Drop reminders) goes only to opted-in, unmuted members.
  - Transactional messages (approval, rejection, expiry, redeem, receipt, sign-in, security) ignore opt-in but respect mute for push.
  - Consent, mute and category checks run at send time; a change takes effect immediately.
  - Every consent change is recorded (who, when, how, wording version) and included in the DSAR export.
- If marketing email is ever added, every marketing email has a one-click unsubscribe. The weekly owner email (to shop owners, not customers) has an opt-out: the Settings toggle, and a signed one-click unsubscribe in every mail (footer link to a confirm page, plus RFC 8058 `List-Unsubscribe` / `List-Unsubscribe-Post` headers); opting out works whatever the shop's plan state.
- Announcement cap: 2 per shop per rolling 7 days.
- **Quiet hours**: no marketing push 21:00–08:00 on the shop's clock (UK shops: Europe/London).
- **Cross-shop cap**: at most 5 marketing pushes per customer per rolling 7 days across all shops.
- Cookies: strictly necessary + privacy-friendly first-party analytics with a visible notice and opt-out (no advertising or cross-site tracking). If any non-exempt tracker is ever added, a consent banner is required before setting it.

## 4. Marketplace (Online Safety Act 2023, consumer law, HMRC platform reporting)

- Report button on every listing and seller profile; Block on the seller profile; reporter acknowledgement with a stated timeframe (default 48 h — client to confirm) and a decision update; complaints and appeals flow.
- EXIF/GPS metadata stripped from every upload before it is served.
- Moderation queue with recorded decisions (`moderation_actions`); illegal items removed on sight.
- Prohibited items enforced by keyword filter + review (list maintained in admin content settings): weapons and bladed items, crossbows, air guns, replica firearms, ammunition, fireworks; tobacco, vapes, e-liquids, alcohol; medicines, prescription items, controlled drugs, paraphernalia, cure claims; live animals; counterfeit/replica goods, pirated software/media; stolen goods, ID documents, bank cards, accounts/logins; adult products/services; recalled/unsafe products, used child car seats and helmets; event tickets, gift cards, vouchers; loans, investments, crypto, gambling, jobs with upfront fees; hazardous chemicals, gas canisters, ivory/protected wildlife.
- 18+ confirmation required to list AND to reveal a number; business sellers labelled and show business name and address. The Market is UK only (IC-4): closed to customers whose shops are all outside the UK.
- **No payments in the app** (keeps the platform outside HMRC digital platform reporting rules as a listing/advertising-only site). Adding payments later requires a compliance review.
- Marketplace Rules, Prohibited Items and Reporting and Complaints pages (marked for solicitor review) **ship with the marketplace in Phase 4**. The marketplace cannot go live without them.
- Keep records needed for the Online Safety Act assessments: the illegal-content risk assessment AND the children's-access assessment (the client completes both; you provide draft templates in `docs/legal-templates/` in Phase 4).

## 5. Mini game (Gambling Act 2005)

- Free to play. No purchase, payment or points stake to play. No paid extra plays.
- Rewards (if enabled by a shop) are small, skill-based score thresholds, paid at most once per day per shop. No random prize draws. The leaderboard has no prizes.
- Game Rules page published.

## 6. Offers and advertising (CAP Code, DMCC unfair practices)

- Featured placements are paid and always labelled "Featured · Ad", in every country (IC-4).
- Countdown/expiry text must reflect the real end time.
- Admin can remove misleading offers; Shop Terms make shops responsible for accuracy.

## 7. Children

- Customer app 13+: a required "I am 13 or over" declaration at sign-up; without it no profile is stored. Outside the UK it is 18+ (IC-4): joining a shop there, or using a mobile number from there, needs the 18+ confirmation instead (India asks for a parent's proven consent under 18; we don't build that).
- The 18+ confirmation asks for the birth month and year once (P4-03): they are checked against this month (UK time) and not stored; only the 18+ flag (`is_adult_confirmed` + date) is kept, or for an under-18 answer only the date it was given (12 months, so the customer isn't asked again; at a first join nothing is kept, only the sign-in account remains; an under-13 answer is told "Moz Rewards is for people aged 13 or over"). The flag is never shown to shops or used for segments, offers or ads.
- Age-restricted offers (alcohol, etc.) are hidden unless 18+ is confirmed.
- Marketplace listing AND number reveal require 18+ confirmation.
- Leaderboard is opt-in; names of anyone not 18+ confirmed are always hidden (anonymous handle).
- Online Safety Act: a children's-access assessment is done alongside the illegal-content assessment (§4).
- High-privacy defaults; no profiling for ads.

## 8. Policy pages (templates you generate, clearly marked "Draft — requires legal review")

Store in `src/content/legal/*.mdx`, rendered at `/legal/*`. Each page ships with the feature it covers:
- **Phase 4, with the marketplace**: Marketplace Rules, Prohibited Items, Reporting and Complaints.
- **Phase 5**: Terms of Use, Shop Terms (incl. controller roles and data-sharing terms, §2.1), Privacy Policy (incl. the complaints process, §2.5), Cookie Notice (incl. device signals, §2.8), Review and Fake Review Policy, Game Rules, Acceptable Use.
