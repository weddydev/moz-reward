# W7 (C-327): one locked test account for Google Play's reviewers

_Status: design, waiting for the `security-reviewer` design check (lane B, 30 Dec 2026). Nothing is built before the check's BLOCK/HIGH points are answered here._

**Why.** Google Play's reviewers sign in to check the app. Customers have no password, and a reviewer can't open an email link or use their own Google account for us, so the Play Console's "App access" section must give them a fixed sign-in (DECISIONS 25 Dec "Play listing: a locked test customer"). A fixed sign-in is a new way into production, so it gets the same care as any other sign-in.

## What the reviewer gets

1. One customer account, **the review account**: fixed id and email (`play-review@mozrewards.invalid`, never mailed: `.invalid` can't receive mail and the email sender refuses it), compile-time constants like `synthetic-account.ts`.
2. One shop, **the review shop**: fixed id, a made-up café with its own programme, two offers and a few weeks of stamps/gold history for the review account, so every customer screen has something to show (wallet, card, offers, Daily Drop, history, rate a visit, settings, notifications). It has no staff, no real members, no billing and no listing in anyone else's Market.
3. A page `/review-sign-in` (not linked from anywhere, `noindex`, not in the sitemap) with two fields: the review email and a **review code**. The Play Console's "App access" gets the address, the email and the code, typed in by Badshah; none of it is in the repo.

## The walls

**W1. The sign-in.**
- The code is a 32-character random string Claude makes on the laptop and puts straight into a GitHub secret (`gh secret set REVIEW_CODE_SHA256` gets only its SHA-256; the code itself goes into the password manager and the Play Console). The server keeps only the hash and compares with `timingSafeEqual`. A code this long needs no slow hash.
- The page accepts **only** the review email. Any other email gets the same answer as a wrong code ("That didn't work"), so the page tells nobody anything about other accounts.
- Rate limits (existing `auth-limit.ts` / `ip-bucket.ts`): 5 tries per IP per 15 min and 30 per day for the whole page. Over the limit: the usual "Too many tries" answer, and an alert (`security/alert.ts`) on the 10th failure in a day.
- Every try writes an audit row (`auth.review_sign_in`, outcome ok / wrong code / off / limited, IP bucket, never the code or the typed email).
- A session made here lives at most **2 hours** whatever Better Auth's refresh says (the same check as `SYNTHETIC_SESSION_MAX_MS` in `privileged.ts`), and the health job deletes older ones. Signing in again ends the earlier session (one session at a time).

**W2. The switch.** A new platform switch `review_access` on `/admin/content` (the existing switches, `flag-switches.ts`), **off by default**, on only while a Play review runs. Off: the page answers 404, any open review session is refused at the next request and deleted, and the review account can't be used at all. The env var `REVIEW_CODE_SHA256` missing also means off. A second switch-off is the secret itself: rotating it ends every way in.

**W3. The seal (migration, like 0144).** Database triggers refuse, for the review account: a password, passkey, Google account, second factor, staff or admin row, any change of id or email, being erased, and **any membership except in the review shop**. For the review shop: any staff row, any membership except the review account's, any billing row. These run under every pool, so a bug in the app can't break them.

**W4. Nothing real in reach.**
- The review account's Market, search and shop pages show only the review shop; it can't open or join a real shop (the join action refuses it with a friendly line, and the seal refuses it anyway).
- Everyone else's Market, search, sitemap, shop pages, the share cards and the public listings never show the review shop (one filter in the listing repo, tested).
- Its feedback, ratings and "rate a visit" go only to the review shop, which nobody reads; the Google review button still shows (COMPLIANCE §1: identical choices for every star) but points at a placeholder place id, never a real business.
- The admin portal shows both with a "Play review" label; they are left out of every count, report, metric and export that adds up customers or shops (the same filter as the synthetic and load accounts).
- "Delete my account" shows a line that this is a test account and does nothing (Google's reviewers may try it; the seal refuses the erase).
- Notifications: the review account may turn on push on the reviewer's own phone; nothing else ever sends to it.

**W5. The private lock (go-live point 8).** While production is private, the review email must get past the lock: it is let through by the code above, never by being added to `ACCESS_ALLOWLIST_PRODUCTION`, so the allow list stays real addresses only.

## Data

The review account holds no personal data: made-up name, `.invalid` email, no phone, no postcode. The reviewer's own phone sends only what any visit sends (IP for the rate limit and the audit row, kept as long as other audit rows). Nothing new to tell in the Privacy Policy.

## Tests (built test first)

- Sign-in: right email and code → session for the review account only; wrong code, other email, switch off, secret missing, over the limit → the same refusal, an audit row each, no session.
- Session older than 2 hours refused; switch turned off → the next request refused and the session gone.
- Seal (integration, every pool): every refused insert or update above raises.
- Authz: the review account can't read or join another shop, see another customer, or open staff or admin pages; other customers never see the review shop (Market, search, shop page by slug, sitemap).
- Counts: an admin report run with the review shop present has the same totals as without it.
- E2E: the reviewer's path on a phone size: sign in, wallet, card, offers, rate a visit, sign out.
- On staging: one sign-in with the switch on, then off again.

## Open for the design check

1. Is a fixed code (rotated per review) enough, or should the code also expire by itself (for example 30 days after it was set)?
2. Should the review shop be a migration (fixed rows on staging and production) or a one-off CLI run on production only? The draft says migration, so tests and staging have the same rows.
3. Anything in W4 that misses a place where shops or customers are listed or counted.
