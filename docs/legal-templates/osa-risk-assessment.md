# Online Safety Act 2023 — risk assessment template (Moz Rewards)

> **Draft — requires legal review.** A template, not legal advice and not a completed assessment. Claude prefilled
> every feature, risk and control the build can answer (P4-05, 12 Dec 2026). **The client, as the provider of the
> service, completes, decides and signs both assessments** (H-75), with the solicitor's review (H-74). Fields marked
> **[CLIENT]** need the client's knowledge or decision; **[SOLICITOR]** needs legal judgement. Check every prefilled
> answer against the live service before signing: the build may have changed since this date.
>
> Follow Ofcom's current guidance when completing it: the *Risk Assessment Guidance and Risk Profiles* (illegal
> content), the *Children's Access Assessments Guidance* and the *Children's Risk Assessment Guidance*, and the
> *Register of Risks*. Ofcom's four steps: (1) understand the harms, (2) assess the risk of each, (3) decide and
> apply measures, (4) record, report, review and update.

## 0. About the service and this assessment

| Item | Answer |
|---|---|
| Service name | Moz Rewards (web app and installable PWA; Android app via Google Play as a Trusted Web Activity) |
| Provider (legal entity) | **[CLIENT]** |
| Named person accountable for online safety | **[CLIENT]** |
| Regulated part of the service | The **Market** (user-to-user: customers post listings that other users see). The rest of the app (loyalty cards, offers, feedback to shops, the game) is mainly provider and shop content; see §1.3. **[SOLICITOR]** confirm the scope. |
| UK users | UK-only service (UK English, GBP). Monthly active UK users: **[CLIENT]** (from analytics at the time of assessment) |
| Search service? | No. Search covers Market listings only, inside the service. |
| Date of this assessment | **[CLIENT]** |
| Completed by / reviewed by | **[CLIENT]** / **[SOLICITOR]** |
| Next review due | **[CLIENT]**: at least yearly, and before any significant change (see §5) |
| Evidence used | This template; COMPLIANCE §4, §7; the moderation records (`moderation_actions`, reports, appeals); report and SLA counts from the admin Overview; **[CLIENT]** any user complaints and incidents |

### 0.1 Features of the service (prefilled from the build)

| Feature | As built |
|---|---|
| User accounts | Email sign-in link or passkey; customers 13+ (required declaration at sign-up); shop staff and admins with 2FA |
| Listings (user-generated content) | Title ≤ 70, description ≤ 1,000 characters, up to 5 photos, price in £ or Free, category (10, admin-set), area (town or postcode district only), private or business seller (business name and address shown) |
| Listing limits | 3 active listings per user, 10 new listings a day, 30-day expiry (renewable) |
| Contact between users | **No in-app messaging.** A buyer taps Reveal number to see the seller's phone number; every reveal is logged |
| Payments | **None in the app** (deals are made off-platform, usually in person) |
| Search and discovery | Text search, categories, "Near me" by postcode-district centre (never a precise location) |
| Seller profile | First name, seller type, member since, active listings; Report and Block |
| Photos | Through the upload pipeline: location (EXIF/GPS) and camera data stripped; listing photos are public only while the listing is live |
| Age checks | 13+ declaration for the app; **18+ confirmation** (birth month and year, checked once, not stored) to list and to reveal a number. This is self-declaration, not age verification or estimation |
| Other user content | Private feedback from customers to a shop (seen by that shop's team only); public Google reviews are posted on Google, not here; game leaderboard names (opt-in; names of anyone not 18+ confirmed are hidden) |
| Recommender features | "Similar near you" on a listing (same category, nearby). No personalised feed |

## 1. Illegal content risk assessment

### 1.1 Step 1 — understand the harms

For each kind of priority illegal content (Ofcom's 17 kinds; **[SOLICITOR]** confirm the list against the current
Register of Risks) and for other relevant illegal content, record the risk factors that apply to the service.

Risk factors present in the Market (prefilled): user-generated listings with text and images; buying and selling
between users who don't know each other; a phone number shared on request; location to town or district level;
low-cost account creation (an email address). Absent: in-app messaging, livestreaming, group chats, file sharing,
payments, anonymous posting without an account, content recommendation feeds.

### 1.2 Step 2 — assess the risk of each harm

Likelihood and impact: Low / Medium / High, with the reason. Prefilled rows give the build's facts; the levels are
**[CLIENT]** decisions with **[SOLICITOR]** review.

| # | Harm (priority illegal content) | Relevant to the Market because… | Likelihood | Impact | Overall |
|---|---|---|---|---|---|
| 1 | Terrorism | Listings could advertise or glorify; no messaging, low reach | [CLIENT] | [CLIENT] | [CLIENT] |
| 2 | Child sexual exploitation and abuse (incl. grooming, CSAM) | Photos are uploaded; no messaging; 18+ to list and reveal numbers; app users may be 13+ | [CLIENT] | [CLIENT] | [CLIENT] |
| 3 | Hate | Listing text and photos | [CLIENT] | [CLIENT] | [CLIENT] |
| 4 | Harassment, stalking, threats and abuse | Phone number reveal; meeting in person | [CLIENT] | [CLIENT] | [CLIENT] |
| 5 | Controlling or coercive behaviour | Little scope (no messaging) | [CLIENT] | [CLIENT] | [CLIENT] |
| 6 | Intimate image abuse | Photos are uploaded | [CLIENT] | [CLIENT] | [CLIENT] |
| 7 | Extreme pornography | Photos are uploaded; adult products are prohibited | [CLIENT] | [CLIENT] | [CLIENT] |
| 8 | Sexual exploitation of adults | Adverts for "services"; adult and escort services are prohibited | [CLIENT] | [CLIENT] | [CLIENT] |
| 9 | Human trafficking | Adverts for jobs or services; jobs with upfront fees prohibited | [CLIENT] | [CLIENT] | [CLIENT] |
| 10 | Unlawful immigration | Adverts for documents or services; ID documents prohibited | [CLIENT] | [CLIENT] | [CLIENT] |
| 11 | Fraud and financial offences | **Main risk for a classifieds market**: fake listings, advance-payment scams, counterfeit goods, loans, crypto, investments | [CLIENT] | [CLIENT] | [CLIENT] |
| 12 | Proceeds of crime | Stolen goods, bank cards, accounts and logins | [CLIENT] | [CLIENT] | [CLIENT] |
| 13 | Drugs and psychoactive substances | Medicines, controlled drugs, paraphernalia | [CLIENT] | [CLIENT] | [CLIENT] |
| 14 | Firearms, knives and other weapons | Weapons, air guns, replica firearms, ammunition, bladed items | [CLIENT] | [CLIENT] | [CLIENT] |
| 15 | Encouraging or assisting suicide | Listing text; low relevance | [CLIENT] | [CLIENT] | [CLIENT] |
| 16 | Foreign interference | Low relevance | [CLIENT] | [CLIENT] | [CLIENT] |
| 17 | Animal cruelty | Live animals prohibited; listing photos | [CLIENT] | [CLIENT] | [CLIENT] |
| — | Other illegal content (e.g. unsafe or recalled products, IP infringement, fireworks) | Prohibited items list | [CLIENT] | [CLIENT] | [CLIENT] |

### 1.3 Other parts of the service

| Part | User-to-user? | Prefilled note | Risk level |
|---|---|---|---|
| Feedback to a shop | Customer to that shop's team only, never public | Shops can report abusive feedback into the moderation queue | [CLIENT] |
| Offers and private offers | Shop to customer | Customers can report an offer; private offers flagged for review | [CLIENT] |
| Game leaderboard | Names only, opt-in; not-18+ names hidden | No free text | [CLIENT] |
| Google reviews | Posted on Google, not hosted here | Out of scope **[SOLICITOR]** | — |

### 1.4 Step 3 — measures in place (prefilled from the build)

| Control | What it does | Harms it addresses |
|---|---|---|
| Prohibited items list and page | Published at `/legal/prohibited-items`; every COMPLIANCE §4 category | 7–14, 17, other |
| Keyword filter | Every new and edited title and description checked against the admin-maintained list, with disguised spellings (leetspeak, spacing, accents, zero-width characters); a hit holds the listing as Under review | 7–14, 17, other |
| Contact-details hold | Phone numbers, emails and links in listing text hold the listing for review (keeps contact inside the reveal flow) | 4, 11 |
| New-seller pre-moderation | A seller's first 3 listings are checked before anyone sees them | all |
| Reporting | Report on every listing and seller profile (and on offers and feedback); reason required; security check (Turnstile); acknowledgement on screen and in the inbox at once; review within **48 hours** (`REPORT_REVIEW_HOURS`); outcome notice to the reporter; reporter's identity never shown | all |
| Moderation queue | Moderator role; SLA timer; filters; item context; approve, remove (reason required), warn, suspend; illegal items removed on sight without a report | all |
| Appeals and complaints | Appeal within 30 days, decided by a different moderator where one exists; Reporting and complaints page at `/legal/reporting-and-complaints` | (complaints duty) |
| Strikes and suspension | Each upheld action is a strike; 3 strikes suspend the seller from the Market automatically (no listing, editing, renewing or revealing) | all, repeat offenders |
| Block | A user blocks a seller: their listings are hidden and neither can reveal the other's number | 4 |
| 18+ confirmation | Required to list and to reveal a number (self-declared; see §2) | 2, 4, 13, 14 |
| No payments, no messaging | Payment fraud and private grooming routes are not available in the app | 2, 5, 11 |
| Limits | 3 active listings, 10 a day per user; rate limits on reports and reveals | 11, spam |
| Privacy-preserving location | Town or postcode district only; photo location data stripped | 4 |
| Business seller labelling | Business name and address shown on the listing | 11 (consumer law) |
| Records | Every moderation action kept append-only with the audit log (actor, action, target, reason), 2 years | (record-keeping duty) |
| Safety guidance | "Meet in public. Never pay in advance." on every Market screen; safety tips on every listing; Marketplace Rules at `/legal/marketplace-rules` | 4, 11 |

**Gaps and further measures [CLIENT] / [SOLICITOR]:** e.g. hash-matching of known CSAM images (not built), proactive
image moderation (not built), staffing and training of moderators, the response when a report shows a crime (police
referral process), the named complaints contact. Record what is decided and by when.

### 1.5 Step 4 — record, report, review

| Item | Answer |
|---|---|
| Where this record is kept | **[CLIENT]** (with the compliance records) |
| Who is told about the outcome (senior body / named person) | **[CLIENT]** |
| How the controls are monitored | Admin Overview: open reports, reports past 48 hours, appeals waiting; moderation queue counts. **[CLIENT]** how often reviewed |
| Review triggers | Yearly; before a significant change (adding in-app messaging, payments, a new user-content feature, or opening the Market to under-18s); after a serious incident; when Ofcom's guidance or Register of Risks changes |

## 2. Children's access assessment

### 2.1 Stage 1 — is it possible for children to access the service (or part of it)?

Prefilled facts: the app is open to people **13 and over** (self-declared at sign-up). The Market can be **browsed
by anyone**, signed in or not; **listing and revealing a seller's number need an 18+ confirmation**, which is
self-declared (birth month and year). Ofcom's guidance treats self-declaration as **not** highly effective age
assurance.

Conclusion **[CLIENT] / [SOLICITOR]:** on these facts it appears possible for children to access the service,
including Market listings. Record the conclusion and the reason.

### 2.2 Stage 2 — the child user condition

Is there a significant number of children who are users of the service (or part of it), or is the service likely to
attract a significant number of children?

| Question | Answer |
|---|---|
| Share of users aged 13–17 (from the 18+ check and any other evidence) | **[CLIENT]** |
| Is the service designed for or marketed to children? | No: a loyalty app for local shops, aimed at adult customers **[CLIENT]** confirm |
| Content or features likely to appeal to children | The mini game (Stack the Gold); rewards **[CLIENT]** |
| Conclusion | **[CLIENT] / [SOLICITOR]** |

If the child user condition is met, a **children's risk assessment** is needed (Ofcom's Children's Risk Assessment
Guidance) and the children's safety duties apply. **[SOLICITOR]** advise.

### 2.3 Children's risk assessment (if required)

| Content harmful to children | Relevant to the service because… | Risk level | Existing controls |
|---|---|---|---|
| Primary priority: pornography | Photos uploaded to listings | [CLIENT] | Adult products prohibited; keyword filter; pre-moderation of new sellers; reports |
| Primary priority: suicide, self-harm, eating disorders | Listing text; low relevance | [CLIENT] | Keyword filter (cure claims, medicines); reports |
| Priority: abuse and hate, bullying | Listing text; feedback (private to shops) | [CLIENT] | Reports; moderation; block |
| Priority: violent content; weapons | Weapons prohibited | [CLIENT] | Keyword filter; removal on sight |
| Priority: harmful substances | Tobacco, vapes, alcohol, drugs prohibited | [CLIENT] | Keyword filter; removal on sight; age-restricted offers hidden unless 18+ |
| Priority: dangerous stunts and challenges | Low relevance | [CLIENT] | Reports |
| Contact risks (strangers, meeting in person) | Phone reveal; meeting to buy | [CLIENT] | 18+ to reveal (self-declared); no messaging; safety guidance; block |

Further measures to consider **[CLIENT] / [SOLICITOR]**: highly effective age assurance before showing listings or
revealing numbers; hiding the Market from accounts not confirmed 18+; restricting photo categories.

## 3. Sign-off

| | Name | Role | Date | Signature |
|---|---|---|---|---|
| Completed by | [CLIENT] | | | |
| Reviewed by (legal) | [SOLICITOR] | | | |
| Approved by (accountable person) | [CLIENT] | | | |
