# P3-02 plan: AI review help

_Written 5 Dec 2026 (step A, lane A). Brief: `docs/phases/P3.md` P3-02. Security-relevant (CLAUDE.md §4). It takes every
finding of the security design check of 5 Dec; `[1]`–`[13]` mark where each one lands, §8 maps them to steps and tests._

**Not live until H-60.** The task can be built and landed with the fake provider and the `ai_review_help` flag off. The
flag stays off on staging and production until a human has decided the under-18 question (H-60) and the decision is in
DECISIONS. Nobody creates the Gemini key (H-09) before that, and without a key the feature can't be switched on.

## 1. What the code says today (checked 5 Dec on `wip/P3-01`)
- Only an admin owner may write `feature_flags` (RLS, 0011). `isEnabled` lets `FLAG_<KEY>=true` override the database.
- A customer request may only produce `tenant` jobs (`assertProducer`). Such a job may do its work as the system, as
  `private-offer` does, so it must re-check everything it relies on.
- `content_settings` is writable by moderators. `award_cap` is kept owner-only by three RESTRICTIVE policies (0029).
- `defineAction` opens a transaction whenever `audit` is set. `lockOwnMembershipForRequest` takes `FOR UPDATE`.
- **No screen lets a customer confirm they are 18+ yet.** The profile form asks no birth year and the database refuses
  the flag on a new profile; only the demo seed sets it. The confirm step comes with P4 (listings and reveal, PRODUCT
  §13). Until then no real customer sees the button, even with the flag on. P3-02 doesn't build that step.
- `/admin/content` is a placeholder. P2-15 step E (lane B) builds its first card.
- `pnpm db:seed` never runs in production, so a seeded cap would be missing there.

## 2. Request flow (`POST /api/me/review-help`, name `reviews.draft`)
A route since step F: Next.js runs a page's server actions one at a time, so a slow draft would hold up the private
feedback. Same template, plus an Origin check, a 4 KB body limit and `no-store`.
No `transaction`, no `audit` `[4]`. Steps in order; each refusal happens before the provider is called.
1. Template: session, strict zod, `requireCustomer`, 20 per hour per user, fails closed. Input: `shopId`, `stars` 1–5,
   chip **ids** from the list, `note` ≤ 500 `[8]`.
2. (Merged into step 5.)
3. Flag off or no key → "AI help is off right now" `[2]`.
4. One short scoped read, no lock `[4]`: current membership, shop status, profile name, `is_adult_confirmed` with
   `adult_confirmed_at`, and the cap. Not a member, shop away, or not 18+ → FORBIDDEN `[1]`.
5. Redact the note `[6]`. Nothing left (a blank note included) and no chip → VALIDATION `[5]`.
6. Reserve in Redis (§3) `[3] [4] [11]`.
7. Call the provider, 8 s, once `[3] [9]`. No database connection is held.
8. Settle the reservation, filter the draft `[8]`, return it. An error, timeout, blocked or empty answer gives the same
   "We couldn't write a draft. You can type your own." for every rating, and still counts towards the 5.

## 3. Budget (`src/server/services/ai-budget.ts`, on redis-queue)
One Lua script decides and records everything, so parallel calls can't overshoot `[3]`. It refuses, in this order: cap
latch set today; the user has a call running; 10 calls running overall; 5 calls used today; no room for the worst-case
cost. Only the last one sets the latch. Otherwise it counts the call and reserves the cost.
- Keys use the London date (`londonDay`) and expire after 48 h `[11] [12]`. A running call's slot expires by itself after
  15 s, so a crashed process frees it.
- A second script settles the call once: it frees the slot and replaces the reservation with the cost of the reported
  usage. A timeout or missing usage keeps the full reservation.
- Costs are whole micro-pounds. One US dollar counts as one pound, which overstates the cost.
- Redis unreachable → refused (UNAVAILABLE), no provider call.

**Reaching the cap `[2]`.** The latch refuses every later call that day at once. The refused request then writes one
`notifications:ai-cap-reached` outbox job (tenant; payload: the London date) in its own short transaction, guarded by a once-a-day
Redis marker; if that write fails the marker is removed and the next refused call tries again. The worker re-reads that
day's latch, switches the flag off as the system (only if it is on), writes one audit row in the same transaction, and raises
one `ai.cap_reached` alert. The latch lasts until midnight, so a flag turned back on the same day works the next day.

## 4. Flag and cap settings
- `ai_review_help` is "force off only" `[2]`: `FLAG_AI_REVIEW_HELP=false` turns it off, `true` is ignored. No
  `AI_API_KEY` always means off, and `setFlag` refuses to enable it.
- Cap: `content_settings.ai_daily_cap_pence`, whole pence 0–2000 `[10]`. Three RESTRICTIVE policies make it owner-only,
  as for `award_cap`. Missing or invalid counts as 0. Turning the flag on writes 200 when no cap is stored, which gives
  the £2 default in production too.
- `setAiDailyCapAction`: admin owner, audited. An "AI review help" card on `/admin/content` holds the flag toggle and the
  cap (moderator: read-only). It is its own component, added to the page after P2-15 is on main. If P2-15 isn't there by
  step F, the card waits as a CARRIED row to the P3-A close.

## 5. Text rules (`src/server/review-help/`, pure functions)
- **Redaction `[6]`:** NFKC, strip zero-width characters; then replace emails, phones (any spacing), postcodes, member
  IDs and codes, the customer's own name parts in any case, and capitalised words in mid-sentence. `redactText` isn't
  reused. A code of letters only is replaced only when it is the customer's own member ID, or "WASTED" would go; an own
  name that is also an ordinary word (Will, May) is treated like any other word. A staff name that opens a sentence can
  get through: redaction is best effort, and the documents say so. The note is cut to 500 characters after NFKC.
- **Prompt `[5] [8]`:** one fixed system instruction. It allows only the given phrases and note, forbids inventing,
  softening criticism and mentioning rewards, and asks for plain UK English, ≤ 60 words. Stars, chip labels and the
  redacted note go as delimited data in the user turn. The only difference between ratings is the star value.
- **Output filter `[8]`:** strip control, bidi and zero-width characters, markup, URLs and bare domains, emails, phones,
  leftover placeholders, emojis after the first; the 60-word cut comes last. The text only ever goes in the textarea.

## 6. Provider (`src/server/integrations/ai/`)
- `ReviewAssistant.draft({ stars, chips, note })` returns the text and the token usage. `AI_API_KEY=fake` selects the fake
  and is refused outside local/test; tests always use the fake. The fake writes its text from its input `[5]`.
- Gemini by plain `fetch` `[9]`: fixed host, `redirect: "error"`, 8 s abort, response ≤ 64 KB, key in the
  `x-goog-api-key` header, no user, shop or request id. Errors carry a status code only, as in the email client.
- Model and price are constants in code `[3]`; `AI_MODEL` and `AI_PROVIDER` leave `.env.example`. Pinned in step D:
  `gemini-3.5-flash-lite`, $0.30 in and $2.50 out per million tokens, thinking included (DECISIONS 5 Dec).
- Output ≤ 512 tokens including thinking, thinking at its lowest setting, no tools, no retries. Safety thresholds are set
  explicitly to the same lenient level for every category and rating `[5]`.
- A full call costs at most about 0.2p, so £2 covers about 1,100 calls a day.

## 7. Steps (each ends in a pushed commit that builds)
- **A** This plan.
- **B** Settings: migration (`feedback.ai_used`, cap policies; next free number), env key, flag rules, cap action, feedback
  action and export take `ai_used`.
  Files: `drizzle/00NN_p3_02_ai_help.sql`, `db/schema/feedback.ts`, `env.ts`, `.env.example`, `services/flags.ts`,
  `services/ai-cap.ts`, `features/admin/ai-help/actions.ts`, `features/reviews/actions.ts`, `services/feedback.ts`,
  `repos/feedback.ts`, `repos/dsar.ts`.
- **C** Budget: both scripts, latch, worker job, alert kind.
  Files: `services/ai-budget.ts`, `jobs/ai-cap-job.ts`, `jobs/registry.ts`, `jobs/handlers.ts`, `ops/alert-kinds.ts`,
  `security/alert.ts`.
- **D** Text rules and provider: `server/review-help/{redact,prompt,filter}.ts`,
  `integrations/ai/{index,gemini,fake}.ts`, the live smoke in `tests/live`.
- **E** Service and endpoint: `services/review-help.ts`, `repos/review-help.ts` (the unlocked read), authz matrix.
- **F** Sheet: "Help me write it ✦" under the note with the privacy line `[7]`; a draft replaces the note with an undo that
  restores the customer's own words; `ai_used` is sent while a draft is in the note. The button is off until there are
  stars and a chip or note. It shows only when the flag is on and the customer is 18+, whatever the rating. P3-01's static rating check
  covers the new files. The owner card (§4) is C-205, for the P3-A close. E2E journey 5, "AI provider down".
- **G** Documents and deploy: SECURITY §7 inventory and §9, DPIA, ROPA and processor register ("best effort"; Google logs
  paid prompts for a limited time and may store them in any country), RUNBOOK (kill switch, cap reached), `AI_API_KEY`
  as an optional **web-only** secret in `deploy-env.mjs` and `deploy.yml` `[13]` (`deploy.yml` needs
  `pnpm parallel lock`).
- **H** Evidence: screenshots at 320, 390 and 1440, `pnpm gate:task`, `security-reviewer` on the task diff, land. The live
  smoke is NOT VERIFIED until H-60 and H-09 are done.

## 8. Findings → step and test
| # | Finding | Step | Test |
|---|---|---|---|
| 1 BLOCK (live use) | 18+ on the server; provider terms are a human decision (H-60) | E | no 18+ flag → FORBIDDEN, 0 provider calls, for ratings 1–5 |
| 2 HIGH | Latch, then worker switches the flag off; env only forces off | B, C | cap hit → next call refused before the worker runs; then flag off, 1 audit row, 1 alert; env `true` + database off → off; no key → off; a job sent with no latch changes nothing |
| 3 HIGH | Worst-case reservation in one script; pinned model and price; no retries | C, D | 20 parallel calls with room for 3 → exactly 3 sent; timeout keeps the reservation; a 5xx is sent once |
| 4 HIGH | No transaction or lock during the call; 1 per user, 10 overall | C, E | provider hanging → an approval for that member commits; a second call by the user and an 11th overall are refused |
| 5 HIGH | Chip or note needed; same prompt, settings and fallback for 1–5 | D, E, F | stars only → refused, 0 calls; requests for 1–5 differ only in the star value; the fake reflects its input; live: a 1-star draft stays negative |
| 6 MEDIUM | Own redaction, best effort | D, G | spaced phone, full-width digits, lower-case own name, staff name in mid-sentence, postcode, member ID; placeholder gone from the draft |
| 7 MEDIUM | Privacy line by the button; register and DPIA | F, G | the line is byte-identical for ratings 1–5 |
| 8 MEDIUM | Chip ids only, delimited note, output filter | D, E | `evil.co/x`, `<script>` and bidi fixtures; unknown chip refused; 90 words → ≤ 60 after the other rules |
| 9 MEDIUM | Plain `fetch`, status-only errors | D | URL, headers and body inspected; logger and Sentry spies on a 4xx that echoes the note; redirect and oversized answer refused |
| 10 MEDIUM | Cap owner-only, bounded, audited | B, F | moderator refused at the action and by RLS; 2001, −1 and 1.5 refused; missing or invalid → 0 |
| 11 LOW | Daily limit by London date, after flag and membership | C, E | 6th call refused; new allowance after midnight on both DST days; refusals before step 6 use none of the 5 |
| 12 LOW | `ai_used`, no stored text | B, F | a queued entry without it is accepted; it is in the export; undo restores the words; Redis keys expire within 48 h |
| 13 LOW | Key in `env.ts` and the inventory, web container only | B, G | `deploy-env` test: the worker's env has no `AI_API_KEY`; `pnpm check:bundle` |

**Findings judged wrong:** none. Two needed an addition. `[1]`: the 18+ flag exists but nothing sets it yet (§1).
`[10]`: a seeded default never reaches production, so turning the flag on writes it (§4).

## 9. Failure modes
| What fails | What happens |
|---|---|
| Redis down | Refused; typing a review works as before |
| Provider slow, down, blocked or empty | The same friendly line for every rating; the call counts |
| Web process dies during a call | Slot frees after 15 s; the reservation stays |
| Worker down when the cap is reached | The latch keeps refusing; the flag goes off when the worker is back |
| Worker down past midnight | The job still finds that day's latch (kept 48 h): the flag goes off late and the alert is sent |
| Flag switched off during a call | That draft returns; the next is refused |
