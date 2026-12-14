# Compliance report — Moz Rewards (P5-06)

_Evidence per rule of `docs/COMPLIANCE.md` §1–§8. Not legal advice; the client's solicitor reviews the policies and the compliance drafts (H-23). Plan: `docs/plans/p5-06.md`._

**Rules counted: 120 · Rows: 120** (Met 37 · Deferred 0 · Open 83; status as of step B, 14 Dec 2026)

## How to read it

- **Counting rule** (`docs/plans/p5-06.md` §2): under each numbered heading of COMPLIANCE.md (`## 1.` … `## 8.`, `### 2.1` … `### 2.8`), every non-blank line that is not a heading, a table's header or separator row, or a lead-in (a line ending in ":", whose items below carry its words) is one rule. A table row is one rule; a nested bullet is one rule. Ids are `<section>-<nn>` in document order, and "(Lnn)" is the rule's line in COMPLIANCE.md today. `src/lib/compliance/compliance-report.test.ts` (`[P5-06]`) recounts the rules and fails unless the rows are exactly those ids, in order, and the counts above match.
- **Status:** **Met** — evidence is a named test (`path:line` and its title), a file:line, a screenshot or a SESSION_LOG line; the test refuses a Met row without a `path:line`. **Deferred** — met only by a human or client action: a DECISIONS entry and an H- item in HUMAN_TASKS (the test refuses a Deferred row without an H- id). **Open** — not yet proven; the step or task named gathers or builds the proof. A rule whose only test is quarantined is not Met (CARRIED to its fix).
- The rule text is shortened; COMPLIANCE.md is the wording that counts.

## §1 Reviews

| Id | Rule (COMPLIANCE.md line) | Status | Evidence |
|---|---|---|---|
| 1-01 | No review gating. Every rating (1–5) shows the same two options with equal size, colour weight and order: "Post on … (L7) | Met | `src/features/reviews/review-sheet.test.tsx:164` "[P3-01] COMPLIANCE §1: no review gating" (actions byte-identical for ratings 1–5, with and without a Place ID); `src/features/reviews/review-sheet.test.tsx:217` "[P3-01] nothing in the review code branches on the rating, only on whether there is one" |
| 1-02 | No incentives for reviews: no points, offers, game plays or entries linked to rating or reviewing. (L8) | Open — step D | So far: `tests/integration/feedback.test.ts:120` "[P3-01] a rating earns nothing (no ledger or claim row), and 1 star queues the same job as 5". Step D adds the static test (no reward, offer, points or game path reads a review or rating) |
| 1-03 | The feedback inbox has no "send offer" or reward action. (L10) | Met | `src/features/feedback/guard.test.ts:39` "[P3-03] no offer, claim or ledger action is reachable from the Feedback pages" |
| 1-04 | Star rating is never a customer segment, filter for offers, or offer audience. (L11) | Met | `src/features/feedback/guard.test.ts:57` "[P3-03] the star rating of feedback is read by the feedback code only, never by a segment or an audience"; `src/lib/offers/rules.test.ts:21` "[P3-04] segment audiences are exactly P2-03's segment builders minus 'all' (no rating segment exists)"; `src/features/customers/view.test.ts:36` (no star-rating segment or sort) |
| 1-05 | Any private offer sent to a customer within 14 days of that customer's feedback is flagged to the moderation queue … (L12) | Met | `tests/integration/private-offers.test.ts:301` "[P3-01] flags each recipient who left feedback here in the last 14 days; the offer still sends"; `tests/integration/suggestions.test.ts:431` (suggestion sends flagged the same way) |
| 1-06 | The only rating-dependent behaviour allowed: alerting the shop to low ratings so it can resolve problems. Resolution … (L13) | Open — step D | So far: `tests/integration/feedback-alert.test.ts:44` "[P3-03] 1 and 2 stars tell each active team member once"; `tests/integration/feedback-inbox.test.ts:187` "[P3-03] one reply, whatever the rating". Step D's static test shows no other rating branch |
| 1-07 | Review help only puts the customer's own chips and note into a draft, on our server (no outside AI service); never … (L14) | Open — step C | So far: `src/server/integrations/ai/draft-writer.test.ts:61` "[P3-02b] drafts for ratings 1 to 5 with the same chips and note differ only in N (COMPLIANCE §1)"; `src/server/integrations/ai/draft-writer.test.ts:121` (no network call); `src/features/reviews/review-sheet.test.tsx:293` (help identical for ratings 1–5). Still to show: no default of 5 stars, the customer edits before posting |
| 1-08 | Shops cannot delete or hide private feedback. (L15) | Met | `tests/integration/feedback.test.ts:156` "[P3-01] no shop role can change or delete feedback"; `tests/integration/feedback-inbox.test.ts:268` "[P3-03] no shop role can change or delete feedback or a reply" (hiding would be a change: refused) |
| 1-09 | We do not publish shop star ratings in the app at launch. If ever added: publish a fake-review policy, show all … (L16) | Open — step C | Check no customer screen shows a shop star rating (the inbox average at `tests/integration/feedback-inbox.test.ts:172` is the shop's own Feedback page, not public) |
| 1-10 | Add a test asserting that the review sheet renders identical actions for ratings 1–5. (L17) | Met | `src/features/reviews/review-sheet.test.tsx:164` "[P3-01] COMPLIANCE §1: no review gating" (`it.each` over ratings 1–5, one distinct HTML) |

## §2 Personal data

| Id | Rule (COMPLIANCE.md line) | Status | Evidence |
|---|---|---|---|
| 2-01 | Privacy notice explains: what we collect, why, sharing with the joined shop (name, phone, member ID, visit history, … (L21) | Open — step C | So far: `src/content/legal/privacy-coverage.test.ts:30` "[P5-05] Privacy Policy coverage (every ROPA row and ARCHITECTURE §4 table)". Still to show the shared-with-shop list (name, phone, member ID, visit history, birthday day+month) in the policy text |
| 2-02 | Data export and deletion available in-app; admin queue tracks deadlines (1 month). (L22) | Open — step C | So far: export `tests/integration/dsar-export.test.ts:508` "[P2-13] the export job", `tests/integration/dsar-export.test.ts:295` "[P2-13] opening data requests"; deletion `tests/integration/erasure.test.ts:571` "[P2-13] erasure: the one routine". Still to cite: P5-01's in-app deletion E2E and the admin deadline queue |
| 2-03 | Minimise: no precise location stored; birthday day+month only; the birth month and year asked by the 18+ check are … (L23) | Open — step C | So far: `tests/integration/fraud-request-distance.test.ts:198` "[P4-08] the request row keeps no position"; `tests/integration/offers-feed.test.ts:376` "[P3-05] the position and postcode reach no log line and no redis-cache key or value". Still to cite: birthday day+month only, birth month/year not stored, phone off share cards |
| 2-04 | Shops are told (Shop Terms) how they may use customer data (only for their own loyalty/offers, no export for other … (L24) | Open — step C | So far: `tests/integration/customers.test.ts:815` "[P2-03] customer_exports walls"; `tests/integration/customer-actions.test.ts:310` "[P2-03] export request". Still to cite: Shop Terms wording, owner-only + 2FA re-auth + audit |
| 2-05 | Drafts and review. Claude drafts the ROPA, DPIA, processor register and retention schedule in task P0-21 under … (L26) | Met | Drafts: `docs/compliance/ROPA.md:1`, `docs/compliance/DPIA.md:1`, `docs/compliance/PROCESSOR_REGISTER.md:1`, `docs/compliance/RETENTION_SCHEDULE.md:1`. The solicitor's review is H-23 (open, human) |

## §2.1 Controller roles

| Id | Rule (COMPLIANCE.md line) | Status | Evidence |
|---|---|---|---|
| 2.1-01 | Platform (Moz Rewards) = controller for accounts, sign-in, security, fraud prevention, the Offers feed, marketplace, … (L30) | Open — step C | `docs/compliance/CONTROLLER_ROLES.md`; Privacy Policy / Shop Terms text |
| 2.1-02 | Each shop = independent controller for its member data (membership, visits, notes, its marketing). Shop Terms set … (L31) | Open — step C | `docs/compliance/CONTROLLER_ROLES.md`; Shop Terms data-sharing terms |
| 2.1-03 | Privacy notice and Shop Terms state these roles in plain words. (L32) | Open — step C | Privacy Policy and Shop Terms pages (`src/content/legal/`) |

## §2.2 ROPA and lawful basis

| Id | Rule (COMPLIANCE.md line) | Status | Evidence |
|---|---|---|---|
| 2.2-01 | Account, sign-in, profile — Contract — Platform (L40) | Open — step C | ROPA row with this purpose, lawful basis and controller (`docs/compliance/ROPA.md`) |
| 2.2-02 | Loyalty membership, points, rewards, receipts — Contract — Shop (platform delivers) (L41) | Open — step C | ROPA row with this purpose, lawful basis and controller (`docs/compliance/ROPA.md`) |
| 2.2-03 | Marketing push / inbox from shops (never email) — Consent (marketing_opt_in) — Shop (L42) | Open — step C | ROPA row with this purpose, lawful basis and controller (`docs/compliance/ROPA.md`) |
| 2.2-04 | Transactional messages — Contract — Platform / shop (L43) | Open — step C | ROPA row with this purpose, lawful basis and controller (`docs/compliance/ROPA.md`) |
| 2.2-05 | Fraud and abuse prevention, device signals — Legitimate interests (LIA in DPIA) — Platform (L44) | Open — step C | ROPA row with this purpose, lawful basis and controller (`docs/compliance/ROPA.md`) |
| 2.2-06 | Security, audit and application logs — Legitimate interests; legal obligation where it applies — Platform (L45) | Open — step C | ROPA row with this purpose, lawful basis and controller (`docs/compliance/ROPA.md`) |
| 2.2-07 | Private feedback, review help — Contract (feature the customer chooses) — Platform; shop for feedback it receives (L46) | Open — step C | ROPA row with this purpose, lawful basis and controller (`docs/compliance/ROPA.md`) |
| 2.2-08 | Marketplace listings, reveal logs, reports — Contract; legitimate interests (safety) for reveal logs — Platform (L47) | Open — step C | ROPA row with this purpose, lawful basis and controller (`docs/compliance/ROPA.md`) |
| 2.2-09 | Game and leaderboard — Contract; consent for leaderboard display (opt-in) — Platform (L48) | Open — step C | ROPA row with this purpose, lawful basis and controller (`docs/compliance/ROPA.md`) |
| 2.2-10 | 18+ flag (birth month and year, checked once, not stored; an under-18 answer's date for 12 months), 13+ declaration — … (L49) | Open — step C | ROPA row with this purpose, lawful basis and controller (`docs/compliance/ROPA.md`) |
| 2.2-11 | Birthday treats — Consent (optional field + marketing opt-in) — Shop (L50) | Open — step C | ROPA row with this purpose, lawful basis and controller (`docs/compliance/ROPA.md`) |
| 2.2-12 | "Near me" location — Consent on tap; never stored — Platform (L51) | Open — step C | ROPA row with this purpose, lawful basis and controller (`docs/compliance/ROPA.md`) |
| 2.2-13 | First-party analytics — Legitimate interests (statistical purposes, with opt-out) — Platform (L52) | Open — step C | ROPA row with this purpose, lawful basis and controller (`docs/compliance/ROPA.md`) |
| 2.2-14 | Shop applications, plans, invoices — Contract; legal obligation (accounting) — Platform (L53) | Open — step C | ROPA row with this purpose, lawful basis and controller (`docs/compliance/ROPA.md`) |
| 2.2-15 | Rights requests and complaints — Legal obligation — Platform (L54) | Open — step C | ROPA row with this purpose, lawful basis and controller (`docs/compliance/ROPA.md`) |

## §2.3 Processor register

| Id | Rule (COMPLIANCE.md line) | Status | Evidence |
|---|---|---|---|
| 2.3-01 | Each processor is listed with: purpose, data categories, location, transfer basis, DPA signed (yes/no), … (L58) | Open — step E | Register columns (purpose, data categories, location, transfer basis, DPA signed, sub-processors) in `docs/compliance/PROCESSOR_REGISTER.md`; no processor live without an entry |
| 2.3-02 | Hostinger — VPS host for the app, worker, Postgres, Redis, logs and Umami (production and staging) — Server located … (L64) | Open — step E | Register row (Hostinger, UK server, DPA entity) |
| 2.3-03 | Cloudflare — DNS, CDN, Tunnel, WAF, Turnstile, R2 (uploads and encrypted backups) — Backups are encrypted before … (L65) | Open — step E | Register row; R2 vs Backblaze B2 for backups is C-41 (decided in P5-12) |
| 2.3-04 | Resend, Brevo — Email (primary, failover) — Transactional and auth mail only; marketing is never emailed (§3) (L66) | Open — step E | Register row (Resend, Brevo) |
| 2.3-05 | Sentry — Error monitoring — PII scrubbing on; choose the EU data region at sign-up where offered (L67) | Open — step E | Register row (Sentry, PII scrubbing, EU region) |
| 2.3-06 | UptimeRobot — Uptime monitoring — Receives public URLs and the developers' contact details only; no customer data (L68) | Open — step E | Register row (UptimeRobot) |
| 2.3-07 | Google — OAuth sign-in; Business Profile API only if that optional feature is enabled — Review help sends nothing to … (L69) | Open — step E | Register row (Google OAuth; review help sends nothing) |
| 2.3-08 | GitHub — Code and CI only — No production personal data; staging and test data are synthetic (L70) | Open — step E | Register row (GitHub, synthetic data only) |
| 2.3-09 | Umami analytics is self-hosted on our VPS, so it adds no processor. postcodes.io receives postcodes only and … (L72) | Open — step E | Register note (Umami self-hosted; postcodes.io and OSM tiles as third parties) |

## §2.4 DPIA

| Id | Rule (COMPLIANCE.md line) | Status | Evidence |
|---|---|---|---|
| 2.4-01 | A DPIA is completed before Phase 1 goes live to real customers. It covers at least: fraud monitoring and device … (L76) | Open — step E | `docs/compliance/DPIA.md` coverage of the five named areas; C-45 line |

## §2.5 Complaints

| Id | Rule (COMPLIANCE.md line) | Status | Evidence |
|---|---|---|---|
| 2.5-01 | A data protection complaints process: in-app and email route, acknowledgement within 30 days, decision without undue … (L80) | Open — step C | `docs/compliance/COMPLAINTS_PROCESS.md`; in-app and email route |
| 2.5-02 | The privacy notice explains how to complain to us and then to the ICO. (L81) | Open — step C | Privacy Policy text (P5-05 coverage list) |

## §2.6 Retention schedule

| Id | Rule (COMPLIANCE.md line) | Status | Evidence |
|---|---|---|---|
| 2.6-01 | Defaults — solicitor to confirm. Removal is a scheduled job per row, except audit logs. (L85) | Met | `src/lib/retention.test.ts:18` "[P2-13] retention schedule coverage (COMPLIANCE §2.6)" maps every row to a rule, job, later task or infrastructure (`src/lib/retention.ts:66`); audit logs by partition drop only: `tests/integration/retention.test.ts:760` |
| 2.6-02 | Magic-link tokens — 24 h (L89) | Met | `tests/integration/retention.test.ts:116` "[P2-13] retention purge: row rules at their boundaries" (rule `verifications`, `src/lib/retention.ts:67`) |
| 2.6-03 | Sessions — Role session lifetime + 30 days (L90) | Met | `tests/integration/retention.test.ts:116` (rule `sessions`); `tests/integration/session-lifetime.test.ts:31` |
| 2.6-04 | Notifications (inbox) — 12 months (L91) | Met | `tests/integration/retention.test.ts:694` "[P2-13] C-90 notifications go by whole months" |
| 2.6-05 | Rejected / expired requests — 24 months (L92) | Met | `tests/integration/retention.test.ts:116` (rule `closedRequests`) |
| 2.6-06 | Cancelled requests and expiry warnings — 24 months (after the decision / after the warning was sent) (L93) | Met | `tests/integration/retention.test.ts:116` (rules `closedRequests`, `expiryWarnings`) |
| 2.6-07 | Private feedback — 24 months (L94) | Met | `tests/integration/retention.test.ts:562` "[P3-01] private feedback goes after 24 months" |
| 2.6-08 | Game sessions — 12 months (L95) | Met | `tests/integration/game-db.test.ts:928` "[P4-07] retention: sessions go 12 months after their start, not before" |
| 2.6-09 | Marketplace listings — 30 days after end (L96) | Met | `tests/integration/listing-lifecycle.test.ts:213` "[P4-01] retention: a listing goes 30 days after it ends, with its photos and number" |
| 2.6-10 | Reveal logs — 12 months (a marketplace reveal log keeps ids, the day and the time only, and stays its 12 months after … (L97) | Met | `tests/integration/listing-lifecycle.test.ts:301` (reveal log day 364 kept, 366 gone, after the listing's purge); `tests/integration/retention.test.ts:116` (rule `revealLogs`) |
| 2.6-11 | Age-check refusals — The date of an under-18 answer to the 18+ check, nothing else (the birth month and year are … (L98) | Open — step C | So far: `tests/integration/reveals-age-db.test.ts:554` (12-month lock). Still to cite: the `ageRefusals` purge and erasure delete |
| 2.6-12 | Moderation records — Reports, queue items, moderation actions, appeals, strikes and removed-listing snapshots (P4-04, … (L99) | Open — step C | So far: `tests/integration/moderation-db.test.ts:955` "the worker purges an item only 2 years after its decision". Still to cite: erasure cuts identities, suspension holds the item |
| 2.6-13 | Device signals — 90 days (a session's IP address and user agent; the hashed device signals of the fraud rules, from … (L100) | Met | `tests/integration/fraud-db.test.ts:736` "purges signals at 90 days and each counter past its window"; `tests/integration/retention.test.ts:116` (rule `deviceSignals`) |
| 2.6-14 | Fraud flags — 24 months after the flag is closed (dismissed or confirmed); open flags stay (L101) | Met | `tests/integration/retention.test.ts:116` (rule `fraudFlags`); `tests/integration/retention.test.ts:633` "[P2-13] C-103 fraud flag closing time" |
| 2.6-15 | Platform broadcasts — An admin owner's notices to shop teams (title, text, times, the admin who created or cancelled … (L102) | Met | `tests/integration/retention.test.ts:994` "[P4-09] platform broadcasts go 24 months after the banner's last day"; `tests/integration/rls-broadcasts.test.ts:490` |
| 2.6-16 | Fraud rule counters — The fraud rules' award markers and counts, ids only (P4-08): award markers 90 days; a shop's … (L103) | Met | `tests/integration/fraud-db.test.ts:736` "purges signals at 90 days and each counter past its window; the guard refuses younger rows" |
| 2.6-17 | Rejected shop applications — 12 months after the rejection, with their review notes (C-134) (L104) | Met | `tests/integration/retention.test.ts:116` (rule `rejectedApplications`) |
| 2.6-18 | Account recoveries and data requests — 24 months after they finished (an export's file goes after 7 days) (L105) | Met | `tests/integration/retention.test.ts:116` (rules `recoveries`, `dataRequests`); `tests/integration/dsar-export.test.ts:756` "refuses a download after 7 days, and the sweep deletes the file then" |
| 2.6-19 | Receipts and receipt PDFs — With the shop's records; removed with the shop's receipts when the shop is closed or deleted (L106) | Met | `tests/integration/admin-shops.test.ts:676` "archives a shop 30 days after closing: files, then receipt rows, then the stamp (invoices kept)" |
| 2.6-20 | Receipt photos — 12 months (L107) | Open — step C | Job `uploads-sweep` (`src/lib/retention.ts:122`); cite the 12-month receipt-photo case |
| 2.6-21 | Audit logs — 2 years (monthly partitions; dropping a partition is the only removal) (L108) | Met | `tests/integration/retention.test.ts:760` "[P2-13] step F2: audit_logs go by whole months past 2 years" (the drop waits for the hourly export: P5-07, CARRIED) |
| 2.6-22 | Application logs — 30 days (L109) | Open — P5-12 | Infrastructure: host log rotation (`src/lib/retention.ts:129`); proven on production infrastructure |
| 2.6-23 | Backups (dumps, base backups and WAL) — 35 days (L110) | Open — P5-12 | Infrastructure: backup pruning 35 days (`src/lib/retention.ts:130`); C-41 |
| 2.6-24 | Shop invoices and payment records — 6 years (accounting) (L111) | Open — P5-12 | No row reaches 6 years before 2032; rule added with production infrastructure (`src/lib/retention.ts:134`) |
| 2.6-25 | Saved offers — A customer's bookmarks: 30 days after the offer ends (or is stopped or removed); deleted at once on … (L112) | Open — step C | So far: `tests/integration/retention.test.ts:409` "[P2-13] C-200 saved offers go 30 days after the offer ends". Still to cite: deleted at once on erasure or removal |
| 2.6-26 | Suggestions — A shop's birthday and win-back drafts for a customer (P3-10): 12 months after they were made, whatever … (L113) | Open — step C | Rule `suggestions` (`src/lib/retention.ts:76`); cite its purge test |
| 2.6-27 | Referrals — Who referred whom at a shop and what each referral paid, membership ids only (P3-11): 24 months after the … (L114) | Met | `tests/integration/referrals.test.ts:503` "retention deletes a referral 24 months after it closed (or the friend joined)"; `tests/integration/referrals.test.ts:487` (erasure deletes invite codes) |
| 2.6-28 | Offer claims and private offers — 24 months after the offer ends (or is stopped or removed): claims with their claim … (L115) | Met | `tests/integration/retention.test.ts:456` "[P2-13] C-204 offer claims and private offers go 24 months after the offer ends" |
| 2.6-29 | Push subscriptions and push records — A device's push subscription (endpoint and keys): until its session ends … (L116) | Open — step C | So far: `tests/integration/push-subscriptions.test.ts:484` "purges deliveries and cap rows after 30 days and subscriptions unused for 90". Still to cite: ends with its session, deleted at once on erasure |
| 2.6-30 | Notification preferences — The customer's global categories while the account exists; deleted on erasure. Each … (L117) | Open — step C | So far: `tests/integration/notification-consent.test.ts:343` "[P3-07] category changes are consent records". Still to cite: deleted on erasure (0099 trigger) |
| 2.6-31 | Monthly recaps — A customer's monthly numbers (visits, gold earned, ingots filled, favourite shop's name) (P3-12): 13 … (L118) | Open — step C | Rule `monthlyRecaps`; cite its 13-month purge test |
| 2.6-32 | Weekly owner email records — Which shop owner was sent which week's summary and when, ids and times only (P3-12): 90 … (L119) | Met | `tests/integration/weekly-owner-email.test.ts:526` "[P3-12] weekly owner email records: worker-only, kept 90 days (COMPLIANCE §2.6)" |
| 2.6-33 | Announcements and notice slots — A shop's announcements with their author, and its weekly notice slots with the team … (L120) | Open — step C | Kept with the shop's records (`src/lib/retention.ts:157`); cite the scrubbed-author case |
| 2.6-34 | Inactive customer accounts — Reviewed at 24 months of inactivity (no sign-in, no visit or redemption): flagged for an … (L121) | Met | `tests/integration/retention.test.ts:926` "[P2-13] inactive accounts: flagged for review at 24 months, never deleted" |

## §2.7 Ledger, erasure and DSAR

| Id | Rule (COMPLIANCE.md line) | Status | Evidence |
|---|---|---|---|
| 2.7-01 | The ledger holds no personal data: membership / subject IDs only. Receipts carry the approving staff member's … (L125) | Open — step C | To gather in step C |
| 2.7-02 | Erasure anonymises the user and the customer profile (name, email, phone ciphertext, birthday, the 18+ flag and its … (L126) | Open — step C | So far: `tests/integration/erasure.test.ts:571` "[P2-13] erasure: the one routine"; `tests/integration/erasure.test.ts:1064` (C-57 13+ declaration). Cite the field-by-field case |
| 2.7-03 | Deletion cascade: marketplace listings removed; feedback text redacted; live redeem and claim codes voided; sessions … (L127) | Open — step C | So far: `tests/integration/listing-lifecycle.test.ts:372` "[P4-01] erasure removes the customer's marketplace data at once"; P5-01 deletion tests |
| 2.7-04 | DSAR export scope: profile, memberships, ledger, requests (incl. a reject's preset reason and the shop's note), … (L128) | Met | `tests/integration/dsar-export.test.ts:263` "[P2-13] DSAR export coverage (schema-driven)"; fraud flags `tests/integration/fraud-db.test.ts:735`; moderation records `tests/integration/moderation-db.test.ts:912`; marketplace `tests/integration/listing-uploads.test.ts:591`; game `tests/integration/game-db.test.ts:880` |
| 2.7-05 | Google Play requires a public web URL for account deletion: /delete-account (PRODUCT.md §17). (L129) | Open — step C | P5-01's `/delete-account` E2E `[J12][P5-01]` |

## §2.8 Device signals

| Id | Rule (COMPLIANCE.md line) | Status | Evidence |
|---|---|---|---|
| 2.8-01 | Device signals (fingerprint hash, user agent, IP hash) are used only for fraud and security, never for marketing or … (L133) | Open — step C | Fraud-only import rule (ESLint + static test); Cookie Notice text (`tests/e2e/cookie-notice.spec.ts:49`); DPIA §7 |
| 2.8-02 | As built (P4-08, decision H1, 11 Dec 2026): option b of DPIA §7. A signal is the browser family (not the full user … (L135) | Open — step C | `FRAUD_DEVICE_FINGERPRINT` off in every environment; browser family + keyed IP hash; import rule test |

## §3 Marketing messages and cookies

| Id | Rule (COMPLIANCE.md line) | Status | Evidence |
|---|---|---|---|
| 3-01 | Marketing goes by push and in-app inbox only, never by email (email budget, ARCHITECTURE §10). (L139) | Met | `tests/integration/notification-consent.test.ts:310` "[P3-07] marketing never reaches the email channel (class table)" |
| 3-02 | membership.marketing_opt_in defaults to false and is asked clearly at join (unticked). It can be changed any time. (L141) | Open — step C | So far: `tests/integration/join.test.ts:297` "[P1-04] consent walls (0020)". Cite default false + unticked at join + change any time |
| 3-03 | Marketing (announcements, offer notifications, private offers, birthday, win-back, happy-hour push, saved-offer and … (L142) | Open — step C | So far: `tests/integration/notification-consent.test.ts:119` "[P3-07] the consent predicate agrees with mayNotify"; `tests/integration/private-offers.test.ts:169` "[P3-06] a segment send reaches only opted-in, unmuted, current members, once". Cite each named marketing kind |
| 3-04 | Transactional messages (approval, rejection, expiry, redeem, receipt, sign-in, security) ignore opt-in but respect … (L143) | Open — step C | So far: `tests/integration/notification-consent.test.ts:215` "transactional push: a customer notice skips a muted shop"; `tests/integration/notification-consent.test.ts:163` "[P3-14] a blocked account gets no marketing; its transactional push still goes". Still to cite: transactional messages ignore marketing opt-in |
| 3-05 | Consent, mute and category checks run at send time; a change takes effect immediately. (L144) | Open — step C | Send-time checks in the dispatcher; cite a change-then-send case |
| 3-06 | Every consent change is recorded (who, when, how, wording version) and included in the DSAR export. (L145) | Open — step C | So far: `tests/integration/notification-consent.test.ts:344` "a change writes the preference and its record (who, when, wording version); the DSAR export shows it"; `tests/integration/join.test.ts:212` "refuses an answer given to an outdated consent wording". Covers notification categories; still to cite the marketing consent record (how = source) and its DSAR row |
| 3-07 | If marketing email is ever added, every marketing email has a one-click unsubscribe. The weekly owner email (to shop … (L146) | Met | `tests/integration/weekly-unsubscribe.test.ts:86` "[P3-12] weekly email one-click unsubscribe (RFC 8058 POST)"; `tests/integration/weekly-unsubscribe.test.ts:113` (never plan-gated); `tests/integration/weekly-unsubscribe.test.ts:365` (one-click headers). No marketing email exists (row 3-01) |
| 3-08 | Announcement cap: 2 per shop per rolling 7 days. (L147) | Met | `tests/integration/announcements.test.ts:273` "[P3-08] the shop's cap: 2 notices per rolling 7 days"; `tests/integration/offer-notices.test.ts:376`; `src/lib/announcements.test.ts:18` |
| 3-09 | Quiet hours: no marketing push 21:00–08:00 Europe/London. (L148) | Met | `tests/integration/push-dispatch.test.ts:428` "[P3-07] quiet hours 21:00–08:00 UK time, injected clock (MUST 11)"; `tests/integration/announcements.test.ts:757` |
| 3-10 | Cross-shop cap: at most 5 marketing pushes per customer per rolling 7 days across all shops. (L149) | Met | `tests/integration/push-dispatch.test.ts:537` "[P3-07] cross-shop marketing cap: 5 per rolling 7 days (MUST 10)" |
| 3-11 | Cookies: strictly necessary + privacy-friendly first-party analytics with a visible notice and opt-out (no … (L150) | Met | `tests/e2e/cookie-notice.spec.ts:49` "final copy: strictly necessary cookies, Umami, device signals"; `tests/e2e/cookie-notice.spec.ts:94` "opt-out: after 'No thanks' … no request to the Umami path" (`[P5-05]`) |

## §4 Marketplace

| Id | Rule (COMPLIANCE.md line) | Status | Evidence |
|---|---|---|---|
| 4-01 | Report button on every listing and seller profile; Block on the seller profile; reporter acknowledgement with a … (L154) | Open — step C | So far: `tests/integration/moderation.test.ts:334` "[P4-04] reports: acknowledged at once". Cite Report on listing + seller profile, Block, 48 h timeframe, appeals |
| 4-02 | EXIF/GPS metadata stripped from every upload before it is served. (L155) | Met | `tests/integration/listing-uploads.test.ts:177` "processed privately with no EXIF or GPS"; `tests/integration/uploads.test.ts:158` "every output re-encoded with no EXIF/GPS" |
| 4-03 | Moderation queue with recorded decisions (moderation_actions); illegal items removed on sight. (L156) | Open — step C | `tests/integration/moderation-db.test.ts:912`; cite the recorded-decision case |
| 4-04 | Prohibited items enforced by keyword filter + review (list maintained in admin content settings): weapons and bladed … (L157) | Open — step C | So far: `tests/integration/moderation.test.ts:260` "[P4-04] listings: the keyword matcher on create and on every edit"; `tests/integration/content-settings-admin.test.ts:259`. Check the seeded list covers every named category |
| 4-05 | 18+ confirmation required to list AND to reveal a number; business sellers labelled and show business name and address. (L158) | Open — step C | So far: `tests/integration/reveals-age-db.test.ts:184` (reveal: adult_required without the 18+ flag); `tests/integration/listings.test.ts:241` (business name and address kept). Cite list 18+ and the business label |
| 4-06 | No payments in the app (keeps the platform outside HMRC digital platform reporting rules as a … (L159) | Open — step C | Static check: no payment path in the marketplace |
| 4-07 | Marketplace Rules, Prohibited Items and Reporting and Complaints pages (marked for solicitor review) ship with the … (L160) | Open — step C | `tests/e2e/marketplace-legal.spec.ts`; production guard `marketplaceLegalProblem` |
| 4-08 | Keep records needed for the Online Safety Act assessments: the illegal-content risk assessment AND the … (L161) | Open — step C | Templates in `docs/legal-templates/osa-risk-assessment.md` (children's-access template to check); the client's assessments (H- item) |

## §5 Mini game

| Id | Rule (COMPLIANCE.md line) | Status | Evidence |
|---|---|---|---|
| 5-01 | Free to play. No purchase, payment or points stake to play. No paid extra plays. (L165) | Open — step C | Game start: no purchase, payment or points stake |
| 5-02 | Rewards (if enabled by a shop) are small, skill-based score thresholds, paid at most once per day per shop. No random … (L166) | Open — step C | So far: `tests/integration/game-db.test.ts:597` "[P4-07] reward pending only for a scored rewarded play at or over its threshold; one per shop per customer per UK day". Cite no random draw, no leaderboard prize |
| 5-03 | Game Rules page published. (L167) | Open — step C | Game Rules page (P5-05 `tests/e2e/legal-pages.spec.ts`, C-310) |

## §6 Offers and advertising

| Id | Rule (COMPLIANCE.md line) | Status | Evidence |
|---|---|---|---|
| 6-01 | Featured placements always labelled "Featured". (L171) | Open — step C | So far: `tests/e2e/featured-slots.spec.ts:37` "[P3-13] finance books a slot → the feed shows the shop labelled Featured". Cite every featured placement |
| 6-02 | Countdown/expiry text must reflect the real end time. (L172) | Open — step C | Countdown from the stored end time |
| 6-03 | Admin can remove misleading offers; Shop Terms make shops responsible for accuracy. (L173) | Open — step C | Admin offer removal; Shop Terms accuracy clause |

## §7 Children

| Id | Rule (COMPLIANCE.md line) | Status | Evidence |
|---|---|---|---|
| 7-01 | Customer app 13+: a required "I am 13 or over" declaration at sign-up; without it no profile is stored. (L177) | Open — step C | So far: `tests/integration/profile-guard.test.ts:120` (no back-dated 13+ declaration). Cite sign-up refusal without the declaration |
| 7-02 | The 18+ confirmation asks for the birth month and year once (P4-03): they are checked against this month (UK time) … (L178) | Open — step C | So far: `tests/integration/age-confirm.test.ts:96` "the month after is under 18: the refusal date only"; `tests/integration/age-confirm.test.ts:228`. Cite never shown to shops or segments |
| 7-03 | Age-restricted offers (alcohol, etc.) are hidden unless 18+ is confirmed. (L179) | Open — step C | So far: `tests/integration/age-confirm.test.ts:264` "age-restricted offers, review help, 18+ marketing and the leaderboard name" |
| 7-04 | Marketplace listing AND number reveal require 18+ confirmation. (L180) | Open — step C | See row 4-05 |
| 7-05 | Leaderboard is opt-in; names of anyone not 18+ confirmed are always hidden (anonymous handle). (L181) | Open — step C | So far: `tests/integration/game-db.test.ts:664` "opt-in off by default"; `tests/integration/age-confirm.test.ts:264` (leaderboard name). Cite the anonymous handle for not-18+ |
| 7-06 | Online Safety Act: a children's-access assessment is done alongside the illegal-content assessment (§4). (L182) | Open — step C | See row 4-08 |
| 7-07 | High-privacy defaults; no profiling for ads. (L183) | Open — step C | High-privacy defaults (opt-ins off); no ad profiling |

## §8 Policy pages

| Id | Rule (COMPLIANCE.md line) | Status | Evidence |
|---|---|---|---|
| 8-01 | Phase 4, with the marketplace: Marketplace Rules, Prohibited Items, Reporting and Complaints. (L188) | Open — step C | `tests/e2e/marketplace-legal.spec.ts`; pages are typed modules, not `.mdx` (DECISIONS P4-05) |
| 8-02 | Phase 5: Terms of Use, Shop Terms (incl. controller roles and data-sharing terms, §2.1), Privacy Policy (incl. the … (L189) | Open — step C | `src/content/legal/legal.test.ts` (seven Phase 5 pages, draft marker; P5-05) |
