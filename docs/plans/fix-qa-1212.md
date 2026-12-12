# fix-qa-1212 — staging QA batch from the human (12 Dec 2026, lane A)

The human tested staging (signed-in customer, visitor, staff, owner, admin) and listed 22 issues. This file is the
triage: cause found (with evidence) or "repro first", the fix, and the human's decisions (12 Dec, AskUserQuestion).
Every acceptance criterion, test and gate rule applies as for any task (CLAUDE.md §1). Items are worked in the order
of **Build order** below; each group is one commit on `wip/fix-qa-1212-<n>` and lands through the slot.

## Root cause shared by 7 items: staging has no object storage (H-08b)

Evidence (12 Dec, `docker logs moz-staging-worker-1`): every job that writes a file dead-letters after 3 tries with
`Private storage is not configured (S3_ENDPOINT, S3_PRIVATE_BUCKET and a key)` or `Storage is not configured (…S3_BUCKET…)`:
`pdf/kit` (posters, table tent), `pdf/tag-batch` (NFC/QR batches), `pdf/invoice`, `pdf/receipt`,
`exports/customer-list`, `images/offer-banner`; 434 unresolved failed jobs (`health.failed_jobs`). Staging env files
hold no `S3_*` keys. The demo seed also skips every bannered offer without storage (KI-235), so the Offers feed is empty.

| # | Reported | Cause |
|---|---|---|
| Staff 1 | QR & NFC: poster and table tent stuck on "being prepared" | `pdf/kit` dead-lettered (no private bucket) |
| Admin 2 | NFC and QR stuck on "generating" | `pdf/tag-batch` dead-lettered |
| Owner 1 | Export customers stuck on "preparing your file" | `exports/customer-list` dead-lettered |
| Admin 1 | Can't download PDF invoices | `pdf/invoice` dead-lettered |
| Customer 4 | Receipt "Download PDF" shows a JSON "not available" error | `pdf/receipt` dead-lettered; the link navigates to the API, whose `NOT_READY` body is JSON |
| Owner 3 | New offer stuck loading on "Set offer" | `images/offer-banner` dead-lettered (likely; confirm after storage) |
| Customer 1 | Offers page empty | Seed skips bannered offers without storage (KI-235) |

**Human decision (12 Dec): Cloudflare R2 now, for these buckets only** (backups stay on Backblaze B2 until T-1/C-41
moves them). Steps: HUMAN_TASKS H-08b. Staging CDN host: `cdn-staging.mozrewards.com` (DECISIONS 12 Dec).
After the buckets: Claude writes the env (web: private bucket key only; worker: both; `S3_PUBLIC_BASE_URL` in both),
redeploys, applies nothing the dashboard already set, `db:seed --reset` on staging, retries or clears the dead jobs, and
smoke-tests every row above in a browser.

**Code fixes even with storage (group 1):** a dead-lettered file job must never leave a screen spinning. Each of the
six screens shows "Couldn't prepare the file" + **Try again** once the job has failed for good (the job row's status,
not a timer). The receipt download becomes a button that fetches the PDF and, on `NOT_READY`/failure, shows the
message inline (no navigation to raw JSON).

## Other items

| # | Reported | Finding | Fix |
|---|---|---|---|
| Customer 1b | Few demo offers | The seed already has them (blocked by storage) | Check after reseed; add 2–3 more if the feed looks thin |
| Customer 0 | Dock: Scan should be centre-aligned | 5 items, Scan 3rd in code; repro first (screenshot 320/390 on staging, signed in) | Fix what the screenshot shows |
| Customer 2 | Small frame lag entering a shop | Repro first (performance trace on staging `/shops/[id]`, 390 throttled) | Root cause, then fix |
| Customer 3 | Card images appear a fraction of a second late | Repro first (network panel: lazy images above the fold, no placeholder?) | `priority`/eager for the first cards, sized placeholder |
| Customer 5 | No settings / AI review fill | `/notifications/settings` exists but nothing links to it (Me's full menu is P5-01). Review help ("Help me write it ✦", written on our server, no outside AI) is off on staging: H-65 switch never flipped | Me gets a Settings row now (→ notification + marketing settings). Staging seed switches review help on (production stays off until launch, H-65) |
| Customer 6 | "Get offers" on by default | **Not allowed**: PECR/UK GDPR, COMPLIANCE §3 (`marketing_opt_in` false, unticked) | **Human decision: one-tap prompt.** A clear "Get offers from {shop}" button on the join sheet, the shop page and the Offers page for members not opted in (one tap = consent, recorded with wording version) |
| Customer 7 | Scan tab opens no camera | `/scan` is still a **placeholder**; no task owns the customer scanner (gap in the plan) | Build it: camera QR (reuse the staff scanner's camera + jsQR worker) that opens `/s/{code}` for a shop QR, plus "Enter shop code" (PRODUCT §3); permission denied / no camera → code entry |
| Customer 8 | Rating: 1–2 stars only "send privately", 3+ only Google | **Not allowed**: review gating, DMCC Act 2024 / CMA208, COMPLIANCE §1 | **Human decision: Submit step, same buttons.** Stars (+ chips, note) → one "Submit rating" → the same two equal buttons for every rating. Test: identical actions for 1–5 |
| Owner 2 | Private offer: customer taps the notification → "offer is no longer available" | `private_offer` (and `birthday_offer`, `winback_offer`) push to `/offers/{id}`; that page reads the public feed, which never includes private offers | The offer page shows the viewer's own private offer with Accept / Skip (same `ClaimFlow privateOffer`); anyone else still gets the same "no longer available" page |
| Visitor 1 | Rate without signing in | Landing "Rate your visit" goes through sign-in | **Human decision: Google without sign-in.** Visitors pick stars, chips, note, review help and Post on Google with no account; "Send to the shop privately" asks to sign in, for every rating alike. Review help for visitors rate-limited per IP (security design check) |
| Visitor 2 | Show the game at the end | — | A "Play Stack the Gold" card at the bottom of the landing page; signed out → sign-in, then the game for that shop (game needs an account, PRODUCT §12) |
| Visitor 3 | Social icons (Instagram, Facebook, WhatsApp…) | New scope (human's request) | Owner edits Instagram, Facebook, TikTok, WhatsApp, X and website links on the shop profile (host allowlist per network, https only, WhatsApp as `wa.me/<digits>`); landing shows the icons the shop set; demo shops seeded with a few. Migration |
| Visitor 4 | "Install now" button, direct install | Install flows are P5-03 (not built) | Pull the button forward: Android/desktop Chrome → the native install prompt on tap (`beforeinstallprompt`); iOS Safari has no install API → the Share → Add to Home Screen guide sheet; hidden when installed |

## Cross-lane

Lane B's P4-09 claim covers `src/features/reviews/`, `src/features/offers/`, `src/features/dashboard/`,
`src/server/notifications/`, `src/app/(customer)/(pages)/shops/[id]/page.tsx`, `review-help.ts`, `feedback.ts`,
`game.ts`, `demo-engagement.ts`. Items touching those (Customer 8, Visitor 1, Customer 6's shop-page prompt, the review
help seed) wait for P4-09 to land or go in with a SIGNALS row naming the files; everything else starts now.

## Build order

0. Land `fu-A-p410b` (gate:task + CI on `2b010154`, already in flight).
1. H-08b wiring once the human has made the buckets; reseed; smoke every storage row. Group 1 code (failed-job states, receipt button).
2. Customer scanner (`/scan`), dock check, Me → Settings row, private-offer page.
3. Landing: social links (migration + owner editor), game card, install button.
4. After P4-09 lands: rating Submit step, visitor rating, one-tap offers prompt, review help on in the staging seed.
5. Repro-first items (shop entry lag, late card images) with traces; fix what they show.
