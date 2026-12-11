# P4-04 plan — Moderation: keywords, pre-moderation, reports, actions, appeals, strikes

Lane A. Not on the security-relevant list (CLAUDE.md §4): its diff is reviewed at the P4-A close with the other unreviewed commits. Brief: `docs/phases/P4.md` § P4-04. Builds on P4-01 (`docs/phases/P4-01-plan.md`: `listings_guard`, `listing_admit`, `listing_seller_open`, content settings read API) and P4-03 (`docs/phases/P4-03-plan.md`: `listing_reveal`, migration 0126). CARRIED in: C-212, C-218 (CARRIED_LATER); FOLLOWUPS `[P4-04]` line 318 (age lock end read from SQL).
Steps land as lettered commits on `wip/P4-04`; progress files are written once, in the closing commit (CLAUDE.md "Progress files live on main").

## 1. Scope vs the brief

| Brief item | Where | Already there |
|---|---|---|
| Prohibited keywords + allowed exceptions (content settings), normalised matcher, hold with matched term | §3, §4.2 | content settings read API (`src/lib/content-settings.ts`, P4-01); no matcher |
| A new seller's first 3 listings pre-moderated | §4.2 | **built in P4-01** (`listing_admit` returns `pending_review` for listings 1–3); P4-04 adds the queue item and the decision |
| Reports on listings, sellers, feedback, offer banners; acknowledgement (screen + inbox) with 48 h; outcome notice | §5 | Report button opens a placeholder sheet (`SellerActions.tsx`) |
| Queue (Moderator role): SLA, filters, context, approve / remove / warn / suspend; seller notice + appeal link; appeals by a different moderator; strikes 3 → suspension; `moderation_actions` + audit | §4, §6, §7 | `/admin/moderation` page lists live offers with Remove (P3-06); nav entry for owner + moderator |
| Admin overview alerts fed by moderation counts | §8 | `admin_overview()` (0089; lane B's P4-08 replaces it with a fraud section: the second lander merges) |
| C-212 (contact details held, edit re-check, removed snapshot, definers), C-218 (suspension walls) | §3, §4 | — |
| Back closes every BottomSheet | §9 | the review sheet only (`RateVisit.tsx` pushState/popstate) |

### 1.1 Defaults (each becomes a DECISIONS line; PRODUCT/COMPLIANCE are silent on them)

- **D1 Timeframe:** one constant `REPORT_REVIEW_HOURS = 48` in `src/lib/moderation/policy.ts`, used by the acknowledgement copy, the SLA timer and P4-05's Reporting page.
- **D2 Strikes:** an upheld **remove** or **warn** adds one strike; approve and dismiss add none; a **suspend** action suspends at once (and adds a strike). The 3rd active strike suspends automatically, exactly once (advisory lock per seller). A granted appeal revokes its strike; an automatic suspension lifts when active strikes fall below 3; a manual one lifts only when its own appeal is granted.
- **D3 Suspension is marketplace-only** (brief's simplest default): `marketplace_suspensions`; blocks create, edit, renew and reveal (as buyer); hide/show and confirm-age stay allowed (C-218); the seller's listings vanish from every buyer surface through `listing_seller_open` in the same transaction.
- **D4 A granted appeal on a removal** restores the listing to `active` when it hasn't expired (else it stays removed, the strike still goes); the appeal is open for 30 days after the action, also after the listing expired (edge case: the appeal still revokes the strike).
- **D5 Appeals:** one per action, free text ≤ 1,000; decided by a different moderator; the original moderator may decide only when no other active Moderator/Owner exists (counted in the definer, `sole_moderator = true` on the action).
- **D6 Report targets and who may report:** listing and seller: any signed-in customer (not their own); offer banner: a signed-in customer; feedback: the shop team that received it (owner or staff of that shop). Reason categories per target (`REPORT_REASONS`, §5). One open report per reporter and target (a repeat returns the same acknowledgement). A report on a removed or ended target is refused kindly ("This has already been taken down" / "This listing has ended").
- **D7 Acknowledgement inbox item** is written in the report's own transaction (customer/team scope, a narrow INSERT policy for type `report_received` to oneself, no push): "immediately" is literal. Outcome, seller and appeal notices go through an outbox job (`moderation:notice`, system scope, push if the recipient allows transactional push), never email (plan v5).
- **D8 Contact details** (C-212a) are matcher hits with the term `contact:phone`, `contact:url` or `contact:email` (UK phone shapes incl. spaced/dotted digits and `+44`, `www.`/scheme URLs and bare domains with a known TLD, emails incl. ` at `/` dot ` spellings).
- **D9 Retention (COMPLIANCE §2.6 new row, solicitor to confirm):** reports, queue items, actions, appeals, strikes and removed-listing snapshots kept **2 years** after the item is decided (Online Safety Act records); the reporter's identity is cut at erasure (`reporter_id` → NULL, report kept); a seller's erasure keeps actions and snapshots without identity (the seller id is nulled, the snapshot's text stays). DSAR: the reporter's own reports; the seller's actions, strikes and appeals.
- **D10 Limits (SECURITY §6 rows):** report 10 / h and 30 / UK day per user (fail closed) + Turnstile on every report; appeal 3 / UK day per user (closed); moderator decisions 120 / min per admin (open, audited).
- **D11 Removal on sight:** a moderator can open any listing or seller by link or id from the queue page and act without a report (item source `on_sight`).
- **D12 Private offer flags** (P3-06 `private_offer_flags`, PRODUCT §16) appear in the queue as their own kind with Dismiss or Remove offer (P3-06's removal path); they add no strikes (a shop, not a seller).

## 2. Data model (migration `drizzle/0129_p4_04_moderation.sql`, written as 0127 and renumbered after P4-08 landed first, KI-144)

| Object | Shape | Notes |
|---|---|---|
| `moderation_items` | `id`, `kind` enum `listing · seller · feedback · offer · private_offer_flag`, `target_id uuid`, `subject_user_id uuid NULL → users (set null)` (the seller / shop owner side, for strikes), `shop_id NULL`, `source` enum `keyword · new_seller · report · on_sight · flag`, `matched_terms text[]`, `status` enum `open · decided`, `opened_at`, `sla_due_at` (`opened_at + 48 h`, earliest report), `decided_at`, `version int` | Partial unique `(kind, target_id) WHERE status = 'open'` (one open item per target; reports and holds attach to it). Index `(status, sla_due_at)`. |
| `moderation_reports` | `id`, `item_id → moderation_items`, `reporter_id NULL → users (set null)`, `reporter_shop_id NULL`, `reason` enum, `details text ≤ 500 (CHECK)`, `status` enum `open · upheld · dismissed`, `created_at`, `decided_at` | Unique `(reporter_id, item_id)` → the repeat-report answer. |
| `moderation_actions` | `id`, `item_id`, `actor_id → users`, `action` enum `approve · remove · warn · suspend · dismiss · appeal_grant · appeal_deny · lift`, `reason text NULL`, `sole_moderator bool`, `listing_version int NULL`, `created_at` | **Append-only**: moz_app has SELECT only (no UPDATE/DELETE grant, guard trigger refuses both for every role but `moz_worker`'s retention purge past 2 years). CHECK: `action IN ('remove','warn','suspend','appeal_deny') → reason IS NOT NULL AND length(reason) BETWEEN 3 AND 500`. |
| `moderation_appeals` | `id`, `action_id unique → moderation_actions`, `seller_id NULL`, `text ≤ 1,000`, `status` `open · granted · denied`, `created_at`, `decided_at` | Open for 30 days after the action (definer check). |
| `seller_strikes` | `id`, `user_id → users (cascade)`, `action_id unique`, `created_at`, `revoked_at NULL`, `revoked_by NULL` | Active = `revoked_at IS NULL`. |
| `marketplace_suspensions` | `user_id PK`, `action_id`, `automatic bool`, `suspended_at` | Row present = suspended; lifting deletes it (the action is the record). |
| `moderation_snapshots` | `listing_id PK` (plain uuid, no FK: survives the 30-day purge), `seller_id NULL`, `title`, `description`, `photo_keys text[]`, `reason`, `removed_at` | C-212c. |
| `listings` | add `held_terms text[] NULL` | set by the app on insert/edit when the matcher hits; the guard forces `pending_review` when non-empty and refuses clearing it (only the decide definer clears). |
| `notifications` types | `report_received`, `report_decided`, `moderation_notice`, `appeal_decided` (`src/server/notifications/types.ts`) | `report_received`: INSERT policy for moz_app, `user_id = app_user_id() AND type = 'report_received'`. |

**Triggers and definers** (all `SECURITY DEFINER`, `SET search_path = pg_catalog, public, pg_temp`, `REVOKE ALL … FROM PUBLIC`, `GRANT EXECUTE … TO moz_app`; owner **`moz_moderation`** (new NOLOGIN role, KI-66 five places: bootstrap, migration `IF NOT EXISTS`, `boot.ts` `DATA_ROLES`, `infra/backup/checks.sql`, `rls.test.ts`), owner changes inside the KI-120 wrap):

- `listings_guard` (CREATE OR REPLACE of 0126's latest): INSERT keeps `listing_admit`'s status unless `held_terms` is non-empty (→ `pending_review`); UPDATE of title/description on an `active` listing with new `held_terms` → `pending_review` (C-212b); `held_terms` never cleared by moz_app; a suspended seller (`marketplace_suspensions`) can't insert, edit or renew (hide/show allowed: C-218).
- `listing_admit` (CREATE OR REPLACE): refuses a suspended seller (`listings_suspended`).
- `listing_seller_open` (CREATE OR REPLACE): false for a suspended seller → every buyer read definer (feed, near, detail, similar, profile, reveal) hides their listings in the same transaction (C-218).
- `listing_reveal` (CREATE OR REPLACE of 0126): a suspended **viewer** → `forbidden` (C-218).
- `listings_enqueue` AFTER INSERT OR UPDATE on listings (owner moz_moderation): a row entering `pending_review`, or edited while `pending_review`, upserts the open `listing` item (source `keyword` when `held_terms`, else `new_seller`) and merges `matched_terms`; bumps `version` on edit (a decision on an older version is refused, edge case "edited while under review").
- `moderation_report(kind, target, reason, details)` → `(outcome, report_id, item_id)`: scope check (customer for listing/seller/offer, shop team for feedback), target exists and is reportable (own listing / own profile → `own`; removed/ended → `gone`), upserts the open item (source `report`, `sla_due_at = least(existing, now() + 48 h)`), inserts the report (`ON CONFLICT (reporter_id, item_id)` → `repeat`, same answer). The service then writes the `report_received` notice in the same transaction (policy above).
- `moderation_decide(item, action, reason, expected_version)` → outcome: `app_scope() = 'admin'` and role owner/moderator (`admin_role()`); `SELECT … FOR UPDATE` on the item: `decided` → `already_decided`; version mismatch → `changed`; actor is a reporter of the item → `conflict`; applies the action: listing approve (`pending_review → active`, `held_terms` cleared) / remove (`→ removed`, `ended_at = now()`, snapshot row, outbox photo withdrawal) (C-212d: the guard lets the owner role through); warn; suspend (suspension row, strike); dismiss (reports → dismissed); strike + automatic suspension under `pg_advisory_xact_lock(hashtextextended('strikes:' || seller, 0))`; reports → upheld/dismissed; action row; audit row; outbox `moderation:notice` rows (seller, each reporter).
- `moderation_appeal(action, text)` → outcome (customer, the action's seller, within 30 days, one per action).
- `moderation_appeal_decide(appeal, grant, reason)` → outcome: different moderator rule (D5), grant revokes the strike, lifts suspensions per D2, restores the listing per D4; action row + audit + notices.
- Reads for the queue: `moderation_queue(filters, cursor)`, `moderation_item_context(item)` (listing text and photos; reports with the reporter's first name + member code, so moderators can spot abuse; the seller never sees who reported), `moderation_appeals_queue(cursor)`; all admin scope, owner/moderator. Reads of `listing_reveals` (C-219, P4-08's) are not added here.
- RLS: every new table forced; customer reads: own reports (`reporter_id = app_user_id()`), own actions/appeals/strikes as `subject_user_id`/`seller_id` (reason, never reporter); admin reads through the definers only.
- Worker: retention purge rules (2 years after `decided_at`; guards refuse younger rows), erasure trigger nulls `reporter_id` / `seller_id` / `subject_user_id`.

## 3. Matcher (`src/lib/moderation/matcher.ts`, pure, client-safe)

1. `normalise(text)`: NFKD, strip combining marks (`vápe → vape`), drop zero-width and format characters (`\p{Cf}`), lower-case, map leetspeak (`4→a 3→e 1→i 0→o 5→s 7→t $→s @→a !→i`), everything else non-alphanumeric → space.
2. **Spaced/dotted letters**: runs of single characters separated by one separator (`v a p e`, `V.A.P.E`, `v-a-p-e`) are joined into a word before matching.
3. Terms are normalised the same way and matched on word boundaries, with plural `s`/`es`/`-ies` and `-ing` forms (`vape` hits `vapes`, `vaping`; `puppy` hits `puppies`; nothing else is stemmed); multi-word terms match as token sequences.
4. **Allowed exceptions** (content setting `allowed_keyword_exceptions`, e.g. "vapour barrier"): a term hit inside a span covered by a listed allowed phrase doesn't count; nothing else is exempt.
5. Contact details (D8) run on the raw and normalised text.
6. Compiled once per settings version (a map from first token to candidate terms, so a check is one pass with O(1) lookups), so 1,000 terms × 1,000 chars stays < 5 ms p95 (unit timing, 200 runs, warm).
7. Returns the sorted unique matched terms (the stored `held_terms`), never the text.
Content settings keys (`src/lib/content-settings.ts`): `prohibited_keywords` (array of 1–60-char terms, ≤ 2,000, unique after normalising; default = COMPLIANCE §4's categories as a term list, documented in `src/lib/moderation/default-terms.ts`), `allowed_keyword_exceptions` (≤ 500 phrases; default list incl. "vapour barrier", "knife edge", "gun metal grey", "fire extinguisher"…). An empty keyword list matches nothing (edge case) but contact details still hold.

## 4. Flows

### 4.1 Create and edit (`src/server/services/listings.ts`)
Matcher runs on create and on every edit of title or description (C-212b); hits go into `held_terms`; the seller sees "Under review" with no term shown (the term is for moderators). Fixtures: create with "v4pe" → `pending_review` + item with `vape`; 4th listing with no hit → `active`; active listing edited to include an email → `pending_review`.

### 4.2 Queue and decisions (admin, `/admin/moderation`)
- Tabs: **Queue** (open items: kind, source, matched terms, report count, SLA left / breached; filters type, status, SLA breached; cursor), **Appeals**, **Offers** (P3-06's live-offer list, unchanged).
- Item page `/admin/moderation/<id>`: listing text + photos (private variants via a signed admin URL, as P2-05 does), seller card (strikes, suspension), reports (reason, details, time; reporter first name + member code), history (actions). Actions: Approve, Remove (reason required), Warn (reason), Suspend (reason), Dismiss; step-up not required (moderation is routine; audited). Concurrent decide → second sees "Already decided".
- Removal on sight: "Open by link" field (listing URL or seller code) → `on_sight` item.

### 4.3 Seller side
Inbox `moderation_notice` with reason and an appeal link (`/market/appeals/<actionId>`): appeal form (≤ 1,000 chars), one per action; My listings shows "Under review" / "Removed — <reason>" and the appeal state; a suspended seller sees a suspension notice on the Sell page and My listings (no create/renew).

## 5. Reports (customer + shop team)

- Report sheet (BottomSheet) from listing detail, seller profile, offer detail (banner) and the shop's feedback inbox item: reason chips (required) + details (≤ 500, counter) + Turnstile (action `report`) + links to Reporting and Complaints (P4-05 page; until then the anchor exists as a route stub owned by P4-05: link only).
- `REPORT_REASONS`: listing/offer — prohibited item, scam or fraud, misleading, offensive, contact details in text, other; seller — scam or fraud, harassment, impersonation, other; feedback — abusive, personal information, spam, other.
- Answer: the sheet turns into the acknowledgement ("Thanks. We'll review this within 48 hours and let you know the outcome.") and the inbox gets the same text (D7). A repeat report shows the same acknowledgement (no second row, not counted towards the limit).
- Server action `reportAction` (zod: kind, target id, reason enum, details ≤ 500, token ≤ 2,048) → Turnstile → limits (D10) → definer → notice → `{ ok, repeat }`. 5,000-char details refused by zod (edge case).

## 6. Notices (outbox job `moderation:notice`, `src/server/jobs/moderation-notice.ts`)
System-scope `notify()` per row with a dedupe key `(action_id, recipient)`; types `report_decided` (reporter: "We reviewed your report about <listing title / a seller / an offer>: we took it down / it didn't break our rules"), `moderation_notice` (seller: action, reason, appeal link), `appeal_decided`. Push for these types: transactional class (`src/server/notifications/types.ts`). An erased reporter gets nothing (no recipient).

## 7. Audit
`src/lib/audit-catalog.ts`: `moderation.decide`, `moderation.appeal_decide`, `moderation.on_sight_open` (actor, action, target kind + id, reason). Written by the definers (audit row in the same transaction).

## 8. Admin overview
`admin_overview()` gains a `moderation` section (owner, moderator): open reports, SLA breached, appeals waiting; `OVERVIEW_SECTIONS.moderation`, schema fields `moderationOpen`, `moderationBreached`, `appealsWaiting`; Overview alert tiles link to the queue filters. Lane B's P4-08 adds `fraud` in its own replacement: whoever lands second writes one CREATE OR REPLACE with both sections (SIGNALS 12:30, 17:45).

## 9. Back closes every BottomSheet
`BottomSheet` gains an opt-in `historyBack` (default on for customer sheets): opening pushes one history state; Back (popstate) closes the sheet; closing by other means pops that state once (no double Back). Applied to the report sheet, `ReceiptSheet`, `JoinSheet`, and every other customer BottomSheet (`RedeemSheet`, `MembershipControls`); the review sheet keeps its own URL-based handling. E2E: Back closes each, and a second Back navigates as normal.

## 10. Tests (per brief)
- **Unit:** matcher fixtures (`v4pe`, `V.A.P.E`, `v a p e`, `vápe`, zero-width, mixed case, contact details, allowed list: "vapour barrier", "gun metal grey"), empty list, timing < 5 ms p95; reasons/policy; notice copy.
- **Integration** (`tests/integration/moderation*.test.ts`): keyword hold on create and on edit of an active listing; first-3 pre-moderation + 4th live; edit while under review (old version refused, new text reviewed); report → acknowledgement row in the same tx; repeat report; own target refused; removed target; decide: approve, remove (snapshot kept after the 30-day purge, reason required by zod and by the DB CHECK), warn, suspend; two concurrent decisions → one `already_decided`; strikes: 3 → exactly one suspension, also two upheld at once (two connections); appeal by a different moderator; sole-moderator case recorded; moderator who reported can't decide; granted appeal revokes strike + restores listing; appeal after expiry; suspended seller hidden from feed/detail/profile/reveal at once, can't create/edit/renew, can hide/show (C-218); erased reporter (report kept, no identity, no notice); SLA across the 29 Mar 2027 DST change (UTC due time, London display); `moderation_actions` UPDATE/DELETE refused; retention and DSAR rows.
- **Authz** (`tests/authz/moderation.authz.test.ts`): queue/item/decide/appeal-decide × owner, moderator, support, finance, seller, reporter, other customer, shop staff, visitor; report × customer, own-target customer, shop team (feedback: own shop only, cross-shop refused), admin; appeal × the seller, another customer.
- **E2E** `[J9][P4-04]` (`tests/e2e/moderation.spec.ts`): prohibited keyword held ("Under review"); report → acknowledgement → moderator removes → seller sees the notice and appeals; `bottom-sheet-back.spec.ts`: Back closes each BottomSheet.
- **Verify:** screenshots of the report sheet and acknowledgement at 320, 390 and 1440; moderation queue, item and appeals at 320 and 1440.

## 11. Steps
- **A** this plan (+ DECISIONS lines D1–D12).
- **B** matcher + content-settings keys + default term lists; unit tests incl. timing.
- **C** migration 0129 (tables, role, guards, definers, RLS, notification policy, retention/erasure) + DB integration tests.
- **D** services, actions, notice job, audit catalogue, limits; integration + authz tests.
- **E** customer UI: report sheet + acknowledgement, Under review / Removed / appeal, suspension notices, BottomSheet Back; feedback and offer report entries.
- **F** admin UI: queue, item, appeals, overview tile; E2E J9; screenshots.
- **G** docs: COMPLIANCE §2.6 row (solicitor), SECURITY §6 rows, FOLLOWUPS line 318 (age lock end from SQL), MAP; walk of criteria + C-212/C-218; gate:task; land.
