# P4-A close — review and QA findings (12 Dec 2026, lane A)

Scope: the P4-01..P4-05 commits on main (by task ID; main interleaves lane B). Branch `wip/P4-A-close`.

## code-reviewer (P4-01..P4-05) — APPROVE WITH FIXES, 0 BLOCK/HIGH
- MED C1 drizzle/0129 `moderation_appeal_decide` (:878-883): a granted appeal on a removed listing restores it to `active` without the 3-active check (definer as moz_moderation skips `listings_guard`/`listing_admit`) → seller can end with 4 live listings. Fix: new migration counts the seller's other open unexpired listings; at ≥ 3 revoke the strike but don't restore (`restored=false`), notice says to end one first; test.
- MED C2 drizzle/0129 (:757-761, :868-873): 3 strikes auto-suspend → manual suspend turns it into a manual row (ON CONFLICT) → appeal on the manual action granted deletes the row → 3 active strikes, no suspension. Fix: after lifting, if active strikes ≥ 3, re-insert the automatic suspension (latest strike's action); test.
- MED C3 drizzle/0129 `moderation_decide` (:723-749): `warn`/`suspend` on an item whose listing is `pending_review` decides the item, leaves the listing in review with no open item (counts towards 3, nobody can approve). Fix: refuse `warn`/`suspend` on a held listing (`invalid`, "Approve or remove it first"); test.
- MED C4 drizzle/0129 (:513-552): the queue fills only from new triggers; P3-06 `private_offer_flags` rows and P4-01 `pending_review` listings from before 0129 never get a `moderation_items` row. Fix: backfill migration, one open item per flagged offer / held listing without one (`ON CONFLICT DO NOTHING`); test.
- LOW C5 tests/integration/moderation.test.ts:372, moderation-db.test.ts:211: SLA `interval '48 hours'` hard-coded 4× in SQL; tests assert literal 48 → assert against `REPORT_REVIEW_HOURS`.
- LOW C6 src/lib/moderation/matcher.test.ts: best-of batches can hide a regression → median of three batch p95s (line already changed in this close: taken).
- LOW C7 src/server/services/uploads.ts ~201: `issueListingUpload` doesn't refuse a suspended seller.
- LOW C8 src/server/services/uploads.ts: `takeUploadQuota` (Redis) inside the open transaction → reserve before the transaction.
- LOW C9 src/server/jobs/moderation-notice.ts:68: `appeal.sellerId as string` after a null check → narrow into a const.

## security-reviewer (P4-02, P4-04, P4-05, 487dbee8, 36a7163c) — PASS WITH FIXES, 0 BLOCK/HIGH
- MED S1 src/lib/moderation/normalise.ts:12-44,62: matcher bypasses (confirmed with tsx): Hangul fillers U+115F/U+3164/U+FFA0 and Braille blank U+2800 aren't `\p{Cf}` and split words (`vaㅤpe` → [], `07700ㅤ900ㅤ123` → no phone); look-alikes missing (ı, ɡ, small capitals ᴠᴀᴘᴇ, Armenian օ, Cyrillic һ); non-ASCII digits (Devanagari, Arabic-Indic) pass `contact:phone`. Fix: strip Default_Ignorable_Code_Point + fillers, fold `\p{Nd}` to ASCII, extend the look-alike map; a test each.
- LOW S2 drizzle/0129:1102: reporter-id cut fires only on `customer_profiles.erased_at`; a shop team reporter with no customer profile keeps `reporter_id` after erasure → also on `users.erased_at`.
- LOW S3 = C7 (suspended seller still gets listing-photo upload URLs).
- LOW S4 drizzle/0129:622-634: offer report doesn't check the reporter can see the offer (draft `not_found` vs ended `ended`: existence/state oracle on private offers, low value) → `not_found` unless visible.
- LOW S5 src/server/repos/retention.ts `moderationItems`: purge counts 2 years from the first decision; a later or open appeal is cascaded away sooner → count from the latest action/appeal, skip open appeals. **Lane B's file (P4-09).**
- LOW S6 src/features/moderation/actions.ts:16: appeals sit behind the marketplace flag; flag off → sellers can't appeal past decisions (OSA complaints duty) → `appealAction` + `/market/appeals/[id]` skip the flag (keep `requireMarketCustomer`).

## design-reviewer (Market, legal, moderation screens) — PASS WITH FIXES, 0 BLOCK/HIGH
Molten shows none of these screens: layout judged against design/reference images 9–11 and DESIGN.md (matches). Only quiet-tier motion added; reduced motion handled.
- MED D1 ListingCard.tsx:23 + ListingGallery.tsx:36-41: no-photo listing = dark obsidian block + Lucide `ImageOff` (reads broken; full 4:3 slab on the listing page) → gold-deep line-art category glyph / metal monogram (DESIGN §6, §6.4), shorter banner on detail.
- MED D2 me/page.tsx:99-105: "Nothing here yet" card still shows above the AgeRow and Blocked sellers cards → only when nothing else shows.
- MED D3 ListingCard.tsx:74-77,111: area + distance on one line, cut at 320/390 ("Camden, NW1 · Unde…") → distance on its own line, or drop the area when a distance shows.
- MED D4 MarketPolicyLinks.tsx:13, LegalPageView.tsx:71: `gap-y-1` with `hit-44` → wrapped rows' 44 px hit areas overlap ~20 px (§13) → `gap-y-3` or `min-h-11`.
- MED D5 admin/moderation/[id]/page.tsx:204: one `max-w-3xl` column at 1440, Decision below Content/Seller/Reports (§5) → from `lg` two columns, sticky Decision + History on the right.
- LOW D6–D21 → FOLLOWUPS (hover media query, focus ring, literal rgba, off-scale font sizes, radius 14, gallery thumbs from md, ReportSheet double "Thanks"/counter format/duplicate label, AgeCheck fieldset, reveal limit as status not alert, appeal "Reason" heading, "Market" vs "Marketplace" copy, MyListings switch far from label at 1440, DecisionPanel ghost buttons at 320, legal page back link at the top).
- Not covered by a usable screenshot: overview moderation alerts, ReasonDialog, Block confirm, under-13 path, appeal outcomes, blocked/suspended seller profile, gallery with photos; `J9/admin-age-check-*`, `J9/reveal-hidden-*` caught on skeletons; J9 sell/reveal/age/mine + P4-02 sell-photo-limit Chromium only → QA covers these.

## security re-review of the fix batch (`da8bcc4d..41bf67ea`) — PASS, 0 BLOCK/HIGH/MEDIUM
- Lock order (strikes: → listings: → row) can't deadlock today; definer hygiene, owners, grants and the schema CREATE wrap fine; backfill not callable by moz_app/moz_worker (42501 test); all 11 `app_blocked_between` call sites pass the caller; normaliser linear (5000-char probes ~20 ms).
- LOW L1 restore lock key from `subject_user_id` (NULL after erasure = no lock) → fixed: key from the listing's `seller_id`.
- LOW L2 the decide-vs-appeal lock order holds only because removed listings get no open item → fixed: comment in 0130.
- LOW L3 a restore kept `held_terms` (next edit back to review) → fixed: cleared as on approve, test.
- LOW L4 `app_blocked_between` false with no signed-in user → FOLLOWUPS (P4-10). L5 explicit `app_user_id` grant is redundant (PUBLIC has it): kept. L6 hand-picked look-alikes → FOLLOWUPS (P5-07).

## qa-engineer (Market, legal, moderation screens) — 2 MAJOR, 8 MINOR
Production build (APP_ENV=test), Chromium + WebKit, 320/390/1440 (admin 320/1440); 331 shots in `.artifacts/screens/P4-A-close/`. Console clean (expected 403/429/offline only), 0 responses ≥ 500, 0 hydration warnings, 0 serious/critical axe on ~20 screens and dialogs, no horizontal overflow. Passed: Market search/near me/Show more/back+refresh, report sheet, Block, age sheet incl. under-18/under-13, reveal incl. the 21st, sell form offline/double submit/two tabs, hide-number switch, suspension notice and appeal states, admin tabs/ReasonDialog/grant/refuse, overview alerts, legal pages 200 with draft banners, reduced motion.
- MAJOR Q1 a refused appeal's reason never reaches the seller though the refuse dialog says it does → fixed: 0130 `moderation_own_actions` returns `appeal_reason` for a refused appeal; `/market/appeals/<id>` shows "Why: …" (integration + unit tests). The notice text → FOLLOWUPS (P4-09's area).
- MAJOR Q2 keyboard focus on a listing card invisible (ring on `::after` clipped by the card's overflow) → fixed: ring on the card via `:has(:focus-visible)` (E2E asserts it).
- MINOR Q3–Q10 → FOLLOWUPS (P4-10).
- Admin full-page background: screenshot artifact only (fixed layers); FOLLOWUPS line closed.
- Not checked: slow 3G on WebKit (CDP only), SLA-breached alert (no test API to age an item), session expiry mid-action, report/reveal/appeal in two tabs, a gallery with photos, DB/audit/outbox rows (UI evidence only).

## FOLLOWUPS owned by this close
- Done: vault pour flake (KI-10, `pourStarted` 15 s readiness wait), KI-204 apt diagnosis, `parallel:migrations` concurrent renames (KI-144), matcher timing test (DECISIONS 12 Dec).
- Open: `[P4-01 H1, L5]` `app_blocked_between` / `listing_seller_open` caller check; `[P4-01 H2, L-new]` resync watermark; `[P4-01 F]` cdn Cache-Control (needs H-08b staging); admin full-page background (QA to look).

## Batch (wip/P4-A-close)
- Step 1 `da8bcc4d`: FOLLOWUPS owned by the close (vault flake, matcher timing, concurrent renames, apt diagnosis).
- Steps 2–6: C1–C4 + S1 (0130, normaliser), D1–D5, `app_blocked_between` caller rule, CI fix (apt-cache knob), re-review L1–L3.
- Step 7: QA Q1 (appeal reason) + Q2 (card focus ring).
- LOWs and MINORs: FOLLOWUPS, owners named.
