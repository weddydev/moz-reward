# Privacy Policy coverage

**Status: Draft — requires legal review (H-23, H-74). Not legal advice.** P5-05. Last updated 29 Dec 2026 (IC-4: a section per country); 14 Dec 2026 (P5-06: ROPA 39a, backups on Backblaze).

Every processing row of the [ROPA](ROPA.md) and every table in ARCHITECTURE §4 is listed here with the words the Privacy Policy (`src/content/legal/privacy-policy.ts`, served at `/privacy`) uses for it, or with the reason it is not named there. The unit test `src/content/legal/privacy-coverage.test.ts` reads this table: it fails when a ROPA row or a §4 table is missing here, when a listed phrase is not on the page, or when a row has neither words nor a reason. When a feature adds a ROPA row or a table, add it here in the same commit.

Columns: **Sources** are `ROPA <row>` and table names, separated by `;`. **Privacy Policy words** are phrases, separated by `;`, each of which must appear on the page (case ignored). **Excluded because** is filled only when there are no words.

| Sources | Category | Privacy Policy words | Excluded because |
|---|---|---|---|
| ROPA 1; `users`; `accounts`; `verifications` | Account and sign-in | email address; Google account identifier; one-time sign-in links | |
| ROPA 2; `sessions` | Signed-in sessions | signed-in sessions; browser name; hashed IP address | |
| ROPA 3; `customer_profiles` | Customer profile | full name; mobile number (stored encrypted; version of our Terms of Use; member ID; sound and motion settings | |
| ROPA 4 | Age declarations and the 18+ check | I am 13 or over; birth month and year once; do not store them; date of that answer | |
| ROPA 5; `memberships`; `loyalty_programs`; `shops`; `shop_hours`; `shop_closures`; `happy_hours` | Loyalty membership and the shop's programme | the shops you join; each shop's programme; tiers and streaks | |
| ROPA 6; `point_requests` | Points requests | points requests; amount spent; turned down | |
| ROPA 7; `ledger_entries` | Points ledger | gold added to or taken from your progress; keeps only a membership number | |
| ROPA 8; `receipts` | Receipts and receipt photos | digital receipts; receipt photo | |
| ROPA 9; `rewards`; `redemption_codes` | Rewards and redemption codes | rewards and the one-time codes | |
| ROPA 10 | Marketing from shops | agreed to that shop's marketing; never by email; exact wording you were shown | |
| ROPA 11; `notifications`; `announcements` | Service messages and the inbox | your inbox; service messages | |
| ROPA 12; `push_subscriptions` | Push subscriptions | push address and keys | |
| ROPA 13; `feedback`; `feedback_replies` | Private feedback | star rating; your note and the shop's reply | |
| ROPA 14 | Review help | Review help; on our own server; outside AI service | |
| ROPA 15; `offers`; `offer_claims`; `saved_offers`; `private_offers` | Offers | offers you claim; offers you save; private offers you accept or skip | |
| ROPA 16 | "Near me" search | Near me; never stored or logged; postcodes.io | |
| ROPA 17; `suggestions` | Birthday treats | birthday (day and month, optional) | |
| ROPA 18 | Win-back suggestions | win-back | |
| ROPA 19; `referrals` | Refer a friend | Refer a friend; who referred whom; invite code | |
| ROPA 20 | Monthly recap and share cards | Monthly recap; Share cards never show | |
| ROPA 21; `game_scores` | Game and leaderboard | Stack the Gold; Show me on leaderboards; We keep each game for 12 months | |
| ROPA 22; `listings`; `listing_photos` | Market listings | your listings; location data removed; contact number stored encrypted | |
| ROPA 23; `listing_reveals`; `reports`; `moderation_actions` | Market safety | revealed a seller's number; blocks, reports, moderation decisions | |
| ROPA 24 | First-party analytics | Umami analytics; If you choose No thanks, it never loads | |
| ROPA 25; `data_requests` | Rights requests | Rights requests; export file | |
| ROPA 26 | Inactive account review | no activity for 24 months | |
| ROPA 27; `applications` | Shop applications | shop application; Companies House number; Cloudflare Turnstile | |
| ROPA 28; `plans`; `payments`; `invoices`; `shop_tax_numbers` | Plans, payments, invoices, tax number outside the UK | payment records and invoices; accounting law; its tax number for invoices | |
| ROPA 29; `shop_staff`; `two_factor`; `passkeys` | Staff and admin accounts | staff accounts; second-factor secret; passkeys | |
| ROPA 30 | Shop customer list and notes | notes its team writes about you; phone number is hidden until | |
| ROPA 31 | Shop reports and the weekly owner email | weekly summary email | |
| ROPA 32 | Platform support | every such look is recorded | |
| ROPA 33 | Account recovery | Account recovery after lost access | |
| ROPA 34; `fraud_flags` | Fraud prevention and device signals | device signals; browser family; keyed hash of your IP address; fraud flag | |
| ROPA 34a | Location on a points request (C-311) | Add my location; Your position itself is never stored or logged; We keep only the distance | |
| ROPA 35 | Review-rule guard | | A platform control on shops (private offer within 14 days of feedback flagged to moderators). The customer-facing rule is in the Review and Fake Review Policy; the policy's fraud and moderation wording covers the record. Solicitor to confirm (H-23) |
| ROPA 36; `audit_logs` | Audit log | audit log | |
| ROPA 37 | Application logs | application logs | |
| ROPA 38 | Error monitoring | error reports; Sentry | |
| ROPA 39; ROPA 39a | Backups and the restore check | encrypted backups; Backblaze | |
| ROPA 40 | Data protection complaints | Complaints; acknowledge your complaint within 30 days; Information Commissioner's Office | |
| ROPA 41 | Incident and breach records | | Kept to meet the legal duty to record breaches; it holds no new category of data about a person beyond what the other rows describe, and a person affected is told directly (RUNBOOK). Solicitor to confirm (H-23) |
| `nfc_tags` | NFC tags in shops | | Shop equipment (tag ids and status); no personal data |
| `featured_slots` | Featured placements | | Shop and dates only; no personal data |
| `outbox` | Background job queue | | Holds ids only, never personal data (ARCHITECTURE §4) |
| `feature_flags`; `content_settings` | Platform settings | | Configuration; no personal data |
| `integrity_issues` | Nightly integrity checks | | Ids of records that disagree; no new personal data |
