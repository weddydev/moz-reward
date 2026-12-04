# P3-B close — findings to fix (4 Dec 2026)

Reviews of `7b8f5c54^..32acd3f4` at `d5ce9a62`: code (BLOCK until H1), security (PASS WITH FIXES, P3-04/05; P3-06 reviewed at its task), design (changes needed). QA: see the end. Tick a line when its fix and test are in.

## HIGH (test first)
- [x] H1 A live offer published with "start now" can't be edited: `editor-model.ts` (`initialDraft` → `toOfferFields`) drops the seconds of `startsAt`, so `liveFields` refuses. Send the original instant when the date/time fields are unchanged (`endsAt` too). Unit round trip with seconds; E2E publish now → edit title → save.
- [x] H2 Offer detail: the save heart shrinks beside a long title (`OfferDetailPage.tsx:69`); `flex: none`, ≥ 44 px at 320 with a 60-character title.

## MEDIUM (one batch)
- [x] S1 `/offers*` per-IP limit in `src/proxy.ts` (fail open); 3-character search minimum.
- [x] S2 `normaliseSearch` strips control characters (`?q=%00` → 500); near-me cursor bounded (`::int` overflow).
- [x] S3 `sentry-scrub.ts`: strip Drizzle's `params:` values, multi-line; same for the pino regex.
- [x] S4 Banners no offer references are never swept and escape the 50 cap (`repos/uploads.ts`): sweep after a grace period, count by "not referenced".
- [x] S5 Sold-out offers read "All claimed" in the feed, landing page and visitor page; limits shown; feed cache refreshed when stock runs out.
- [x] C2 Feed invalidation proven through the create, update, publish and end-early actions.
- [x] D2 Editor "Card"/"Detail" preview matches the real feed card and detail page (`OfferPreview.tsx`).
- [x] D3 Shop offers list at 320/390: dates and titles cut off (`OffersBoard.tsx:226`).
- [x] D4 Feed card focus ring uses `--focus` / `--focus-ring` (`offers-feed.css:51`).
- [x] D5 Feed card touch feedback (`:active`, reduced motion dims).
- [x] D6 Offer strips at 1440: scrollable with a mouse.
- [x] D7 Offers feed at 1440: featured first card spans two columns (DESIGN §15 screen 7).
- [x] D8 Banner builder radio groups: roving tabindex, arrow keys, tick on the selected swatch.

## LOW (to FOLLOWUPS at the close, unless the line is being changed)
GPS rounded to 3 decimals (`OffersBrowser.tsx:117`) · `offer_banner_variants` definer repeats audience/age · `bannerUploadId: null` on a live edit → `bannerNeeded` · publishes per shop per day · removed private offer stops mid-send · reminders skip sold-out/used/left-segment offers · scale test names its indexes · list thumbnails `rounded-sm` · preview frame `shadow-lift` · visitor header "Sign in" wraps at 320 · `.m-panels` clips card shadows · shop page offers in the right column at 1440.

## QA (done 4 Dec, Chromium + WebKit, 320/390/1440; screenshots in `.artifacts/screens/P3-B-close/`)
- [x] Q1 BLOCKER: claims refused for everyone once a connection reused `offers_guard`'s plan (KI-205): migration `p3_b_offers_guard_plan`, test under `force_generic_plan`. Staging has the bug until this lands.
- [x] Q2 MAJOR: editor publish error (390): validate the fields before `bannerFor()` in `OfferEditor.tsx`, then focus the first error (a 61-character title shows it).
- [x] Q3 Claim button disabled until hydrated (slow 3G).
- [x] Q4 Offer removed while open: `ClaimFlow` refreshes on CONFLICT only; NOT_FOUND too.
- [x] Q5 = H2 (heart 26 px wide with a 60-character title).
- [x] Q6 Closing the End early dialog returns focus to its button (the admin Remove dialog does).
- [x] Q7 Editor "Description" label overlaps the text once it scrolls (320, 290 characters).
- [x] Q8 = D3.

Not tested by QA: real banner rendering, reminders, notifications, Daily Drop creation and Re-post, own-photo upload, editing a live offer, private offers to a segment, a successful postcode search, WebKit on slow 3G.

## Left to do, in order
1. Done: the whole integration suite passes with reused plans forced on every connection (4254 tests), so no other trigger has the KI-205 fault.
2. Done: every finding above; E2E for H1 and H2; screenshots inspected at 320/390/1440.
3. `gate:task`, rebase, security re-review done at `49e8c4f9` (PASS WITH FIXES: card prefetching off, the rest in FOLLOWUPS), CI green, land through the slot, staging smoke with a real claim.
4. LOWs to FOLLOWUPS, PHASES tick, `pnpm docker:tidy`, unlock `ci.yml`, `pnpm parallel done "P3-B close"`.
