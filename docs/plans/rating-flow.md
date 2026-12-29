# Rating flow: the shop hears first (human talha.syed, 27 Dec 2026)

**Status: design approved; texts done (29 Dec), screens in progress on `wip/fu-A-rating` (see "Build notes").** Built after production is live (`docs/plans/go-live.md` list 3). No real customer sees it before the solicitor has approved it (H-15). Until then the rating sheet stays as it is.

**Goal:** the shop hears about a bad visit at once and can put it right, and posting on Google stays easy for everyone.

**29 Dec 2026, talha.syed: the client has agreed; build it now**, exactly as written here (the pop-up included), without waiting for the solicitor (the client deals with the solicitor and advisers, talha.syed only passes messages on). The review policy keeps its draft status. The rules below stay: the same steps and choices for every star rating.

## The flow, the same for 1 to 5 stars

1. Stars, then "Submit rating".
2. A pop-up: **"What could {shop} do better?"** with the quick choices (the admin's chip list) and a note. Two buttons of equal size: **Send to the shop** and **Skip**. The chips, the note and review help move here from the first screen.
3. **After Send:** a warm "We heard you" screen: a big emoji or icon, "Your feedback is with {shop} now. Thank you for helping them improve.", as much text as wanted, the close button at the top. **"Post on Google" is in the sheet's fixed bottom bar** (`Overlay` `footer`), so only the text scrolls and the button is always in view.
4. **After Skip:** both choices, "Post on Google" and "Send to the shop privately", equal, as today.

## Rules (COMPLIANCE §1)

- Nothing the customer sees or can do depends on the stars: not the pop-up, its words, the order, the size, a "Recommended" label or where the Google button stands. What comes next depends only on Send or Skip.
- The Google button needs no scrolling, on the smallest phone and with large text.
- "We heard you" shows only once the feedback is sent. Saved offline: it says it will be sent.
- Unchanged: no reward for a review, the alert to the shop at 1–2 stars, a shop without a Google Place ID shows no Google button, a signed-out visitor signs in to send or skips.

## When it is built

- First, in the same change: COMPLIANCE §1 (the choices after Send), PRODUCT §7 and the draft review policy (`src/content/legal/review-policy.ts`).
- Tests first: the steps, words and buttons are identical for 1 to 5 stars, after Send and after Skip; the Google button is in view without scrolling at 320 px and at 200% text; offline, signed-out and no Place ID; reduced motion.
- Sensitive change (COMPLIANCE §1): full gate and reviews.

## Why this shape (checked 27 Dec 2026; not legal advice)

- Google, in every country: businesses may not "discourage or prohibit negative reviews, or selectively solicit positive reviews" ([policy](https://support.google.com/contributionpolicy/answer/7400114?hl=en)). The penalties fall on the shop's profile ([restrictions](https://support.google.com/business/answer/14114287?hl=en)).
- UK: CMA208 4.4 and 4.5, on interfering with negative reviews and "encouraging just those who are satisfied to leave reviews" ([guidance](https://assets.publishing.service.gov.uk/media/67eeb64fe9c76fa33048c790/CMA208_-_Fake_reviews_guidance.pdf)).
- India (dark-pattern guidelines) and Saudi Arabia (new consumer law, in force around the end of May 2027) point the same way; read in legal commentary only. Pakistan: no rule on reviews found.
- No official text found that approves this exact flow, so the solicitor is asked.

## Build notes (29 Dec 2026, lane A; the texts step is done, the code is not)

Done: COMPLIANCE §1, PRODUCT §7, DESIGN §15 row 6, `review-policy.ts` (version 2026-12-29, still a draft) and its test.

The code, all in `src/features/reviews/ReviewSheet.tsx` (no migration, nothing new stored):

- Steps: `stars` → `ask` (pop-up open) → `sent` or `choices`. The pop-up is a second `Overlay` (BottomSheet on phones, Modal on desktop) over the stars sheet, `open={open && step === "ask"}`; it holds the chips (heading "What stood out?" kept), the note, the visitor's help line, `ReviewHelpAge` and `ReviewHelp`. ✕ and Esc go back to the stars with the words kept; Back closes everything (`RateVisit` unchanged). The 860 px two-column class goes.
- Equal buttons: make `RatingChoices` generic over its labels and use it for Send to the shop / Skip, for the two choices, and alone for Post on Google after Send. No Place ID: no footer button after Send, only "Send to the shop privately" after Skip.
- `sent`: sheet title "We heard you", big icon (`aria-hidden`), message as `role="status" tabIndex={-1}`. While the feedback only waits on the phone (offline, or session ended): the "saved, will be sent" line under another title, with the Sign in link; `FEEDBACK_SENT_EVENT` without an error turns it into "We heard you", with an error goes to `choices` with the error in the status line. "Send to the shop privately" after Skip ends in the same `sent` step.
- A failed send, or one the phone can't save, stays where it was pressed with the message. Skip works while a send is in flight; `inFlight` and the key stop a second one. A visitor's Send asks to sign in (`review-visitor-sign-in`); Skip goes on.
- Focus: the pop-up's trigger (Submit) is gone after Send or Skip, so give it `fallbackFocus` (the message, else `review-actions`).
- A kept draft with stars and words reopens the pop-up; with stars only, the stars with Submit on. The rating is never compared, only `stars === 0` (the source guard in `review-sheet.test.tsx`).
- Motion: the overlay's own, and `m-pop` for the icon (`molten.css` handles reduced motion; check).

Specs that walk the sheet and need the new steps: `review-sheet.test.tsx`, `review-sheet`, `a11y/keyboard`, `feedback-inbox`, `admin-content`, `visual-screens` (screen 6: new baselines, `gate:phase` only) in `tests/e2e/`. Then repoint COMPLIANCE_REPORT 1-01, 1-07 and 1-10 (they cite `review-sheet.test.tsx` by line and title).
