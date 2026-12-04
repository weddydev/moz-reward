# P3-B close — findings to fix (4 Dec 2026)

Reviews of `7b8f5c54^..32acd3f4` at `d5ce9a62`: code (BLOCK until H1), security (PASS WITH FIXES, P3-04/05; P3-06 reviewed at its task), design (changes needed). QA: see the end. Tick a line when its fix and test are in.

## HIGH (test first)
- [ ] H1 (code + unit test in; E2E open) A live offer published with "start now" can't be edited: `editor-model.ts` (`initialDraft` → `toOfferFields`) drops the seconds of `startsAt`, so `liveFields` refuses. Send the original instant when the date/time fields are unchanged (`endsAt` too). Unit round trip with seconds; E2E publish now → edit title → save.
- [ ] H2 (code in; E2E open) Offer detail: the save heart shrinks beside a long title (`OfferDetailPage.tsx:69`); `flex: none`, ≥ 44 px at 320 with a 60-character title.

## MEDIUM (one batch)
- [x] S1 `/offers*` per-IP limit in `src/proxy.ts` (fail open); 3-character search minimum.
- [x] S2 `normaliseSearch` strips control characters (`?q=%00` → 500); near-me cursor bounded (`::int` overflow).
- [x] S3 `sentry-scrub.ts`: strip Drizzle's `params:` values, multi-line; same for the pino regex.
- [x] S4 Banners no offer references are never swept and escape the 50 cap (`repos/uploads.ts`): sweep after a grace period, count by "not referenced".
- [ ] S5 Sold-out offers read "All claimed" in the feed, landing page and visitor page; limits shown; feed cache refreshed when stock runs out.
- [x] C2 Feed invalidation proven through the create, update, publish and end-early actions.
- [ ] D2 Editor "Card"/"Detail" preview matches the real feed card and detail page (`OfferPreview.tsx`).
- [ ] D3 (code in; screenshots open) Shop offers list at 320/390: dates and titles cut off (`OffersBoard.tsx:226`).
- [ ] D4 (code in; screenshots open) Feed card focus ring uses `--focus` / `--focus-ring` (`offers-feed.css:51`).
- [ ] D5 (code in; screenshots open) Feed card touch feedback (`:active`, reduced motion dims).
- [ ] D6 (code in; screenshots open) Offer strips at 1440: scrollable with a mouse.
- [ ] D7 Offers feed at 1440: featured first card spans two columns (DESIGN §15 screen 7).
- [ ] D8 Banner builder radio groups: roving tabindex, arrow keys, tick on the selected swatch.

## LOW (to FOLLOWUPS at the close, unless the line is being changed)
GPS rounded to 3 decimals (`OffersBrowser.tsx:117`) · `offer_banner_variants` definer repeats audience/age · `bannerUploadId: null` on a live edit → `bannerNeeded` · publishes per shop per day · removed private offer stops mid-send · reminders skip sold-out/used/left-segment offers · scale test names its indexes · list thumbnails `rounded-sm` · preview frame `shadow-lift` · visitor header "Sign in" wraps at 320 · `.m-panels` clips card shadows · shop page offers in the right column at 1440.

## QA
Running.
