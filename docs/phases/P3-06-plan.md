# P3-06 plan: Claims, saved offers, reminders, private offers, admin removal

_Written 4 Dec 2026 (step A). Brief: `docs/phases/P3.md` P3-06 (+ C-139, C-71, C-201). Builds on P1-16 (redeem codes), P3-04 (offers), P3-05 (feed). Security-relevant: design check before step B._

## 1. Decisions to check
- **A claim needs a current membership of the shop.** The team can only identify its own members (0032), leaving voids codes (C-71), and every consent rule hangs on the membership. A signed-in non-member sees "Join <shop> to claim" (the existing join sheet).
- **The claim and its code are separate.** The claim is permanent (counts towards stock and the per-customer limit, never given back). Its code is shown once; "Show code" makes a new one and voids the old, as Redeem does, because only an HMAC is stored. A code is valid until the offer ends.
- **Leaving voids the codes, not the claims** (as C-70 for rewards): after a rejoin, "Show code" works while the offer runs. Leave and rejoin never gives a second claim.
- **Private offer = an `offers` row with audience `private`** plus one `private_offers` row per recipient. Claims, codes, stock, expiry and removal then work unchanged.

## 2. Guessing claim codes (SECURITY §6; the open question from the P3 brief)
P1-16's guard charges each attempt `max(L, 1) + 1` against 700 a day per shop, L = live codes the attempt could hit. 200 claim codes living 30 days would cost 201 an attempt: three typos would pause the shop.
- **A claim confirm names the member first** (member ID from the claim card, or the scanned member QR), then the code. It can only match that member's live claim codes in this shop, so L = that member's live claim codes.
- **A redeem confirm matches reward codes only**, and its L counts reward codes only. The two lookups can't reach each other's codes: separate HMAC input (`claim|shop|membership|code`) and separate predicates.
- **One shared budget** (same Redis keys): the summed weight over redeem and claim attempts stays ≤ 700 in 24 h, so P(any live code guessed) ≤ 700 / 30^6 < 1 in 1,000,000. Team-member lock and one-third share unchanged.
- Unknown member, former member, other shop's member, wrong code: one answer ("Code not recognised"), all charged (L = 0 costs 2). Only a committed confirm gives its attempt back.
- Redis down: claim issue and confirm answer 503 + `Retry-After`.
- Test: 200 live claim codes from 200 members; 20 wrong codes by several team members, then a correct confirm succeeds. A second test asserts the bound for redeem and claim attempts mixed.

## 3. Schema (step B; next free migration number, renumber after a rebase)
- **`offer_claims`**: id, offer_id, shop_id, membership_id, seq (1..n), source (`feed` | `private`), created_at, confirmed_at, confirmed_by. Unique (offer_id, membership_id, seq). Composite keys pin the offer and the membership to the same shop.
- **Claim guard (BEFORE INSERT, definer as `moz_rls`)**: locks the offer row, then checks: live, started, not ended (`clock_timestamp()`), shop state allows claims, caller's own current membership, audience (exact segment, recipient for private), 18+ confirmed, existing claims < `claims_per_customer`. Sets `seq`, adds 1 to `claimed_count`. The existing `offers_stock` CHECK is the last wall for stock.
- **`redemption_codes`**: `reward_id` becomes nullable; new `offer_claim_id`; CHECK exactly one is set. The 15-minute window CHECK applies to reward codes; a claim code's `expires_at` is the offer's end when issued. The one-live-code-per-member index becomes reward codes only; one live code per claim is a new unique index. The codes guard gets a claim branch for insert, void and confirm; the reward branch stays word for word.
- **Expiry comes from the offer, not the code.** Confirm reads `offers` (locked `FOR SHARE`): now < `ends_at` and status `live`. An edited end date moves with it; End early and removal take effect at once.
- **`offer_audience` gains `private`** (compared as `::text` in DDL, KI-201). `offers_published_complete` lets a private offer go without a banner. Customer read policies show a private offer to its recipients only; visitors never.
- **`private_offers`**: (offer_id, membership_id) PK, status `sent` → `accepted` | `skipped` (final), decided_at, created_at. The customer reads and decides their own; the shop's offer managers insert and read theirs.
- **`saved_offers.reminded_at`**: set once by the job.
- **Admin removal policy on `offers`**: admin scope, role owner or moderator, only `status`, `removed_at`, `removed_reason`.
- RLS ENABLE + FORCE, column grants, worker grants on every new table.

## 4. Services and actions (step C)
| Action | Who | Plan row | Limit |
|---|---|---|---|
| Claim, Accept private offer | customer, own membership | `offer-claim` (C-139) | 20 / day / user, fails closed |
| Show code | customer, own claim | `offer-claim` | 10 / 15 min, fails closed |
| Skip private offer, saved list | customer | none | open |
| Confirm claim | owner or staff of the shop, never their own claim | `offer-claim` | P1-16 guard + 30 / min, fails closed |
| Send private offer | owner, or staff with `can_manage_offers` | `offer-create` | 30 / 10 min, fails closed |
| Remove offer | admin owner or moderator | none | admin default |
- **Confirm transaction:** member → code row lock → offer `FOR SHARE` → checks → code `confirmed`, claim `confirmed_at`, realtime hint, in-app notice, audit. A parallel loser reads "Already confirmed". No ledger row (no gold moves).
- **Refusals:** offer over → "This offer has expired"; removed → "This offer is no longer available"; stock → "All claimed"; stale Accept after Skip → CONFLICT.
- **`leaveShop`** voids live claim codes in its transaction (C-71).
- **Removal:** reason (10–300 characters) on the offer row; owners get an in-app notice carrying ids only; audit row; `bumpOffersFeed` after commit.

## 5. Marketing consent (step D)
`notify()` refuses marketing today and P3-07 builds push, categories, quiet hours and the cross-shop cap. Private offers and reminders need the consent rule now, so this task adds the gate P3-07 extends, in one place:
- `notifyMarketing()` (in-app only): at send time it keeps only current, opted-in, unmuted members of a shop whose state allows `push-marketing`. RLS repeats the opt-in, mute and membership checks on the insert. Never writes an email outbox row.
- **Private offer send:** recipients chosen in the transaction (one member, or P2-03's segment rules) after the same filter, plus 18+ when age-restricted. Notices go out from a job in batches of 100, filtered again, deduplicated per recipient.
- **Reminders:** a scheduled job every 10 minutes. Due = 24 h before the end; for a Daily Drop, 17:00 UK that day. A row saved after its due time is never due. Each due row is stamped `reminded_at` in the transaction that writes its notice, also when consent refused it, so a re-run sends nothing and an unmute later sends nothing late.

## 6. What this task can't finish
- **The 14-day feedback flag.** The `feedback` table arrives with P3-01 (lane B). Until then no customer can have feedback, so there is nothing to flag. Carried to **P3-01** with its criteria: one moderation flag per recipient with feedback in the last 14 days, none at day 15, the offer still sends. The send path returns its recipient list from one function so the flag is one insert.
- **DSAR export, erasure, retention** for `offer_claims` and `private_offers`: carried to **P2-13** if it isn't on main when this lands (as C-200), else done here.
- **Push** for reminders and private offers: P3-07.

## 7. Screens (step E; Molten controls)
- `/offers/[id]`: Claim button, then the claim card (code, member ID, "Show this to the team", ends date); All claimed; Join to claim. Its script is loaded by this route only (C-201: `/offers` JS unchanged, checked in the bundle report and an E2E).
- `/offers/saved` (server-rendered; linked from `/offers` with a plain link): saved offers with end dates, claims with "Show code", private offers with Accept / Skip.
- Requests page code box: "Reward" or "Offer"; Offer adds the member ID field or the scanner.
- Customer profile and Customers page: "Send private offer" (hidden without the permission). No entry point on any feedback screen (COMPLIANCE §1).
- Dashboard "Offers claimed", the Analytics claims column and the Offers list show claims made.
- Admin shop detail: the shop's live offers with "Remove" and a reason.

## 8. Steps
A plan + design check · B migration, guards, RLS tests · C claim, code, confirm, leave, removal + authz rows · D consent gate, private offers, reminders · E screens · F E2E journey 6, screenshots, `gate:task`, `security-reviewer` on the diff.

## 9. Tests (criterion or edge case → test)
- Second claim refused; two devices at once; stock 1 with two customers; claim in the last second → integration, parallel transactions, injected clock.
- Parallel confirms: one wins, the other "Already confirmed"; expired; removed; other shop's code; own claim; shop suspended mid-confirm → integration.
- Offer edited after claims: code still confirms, also past the old end date → integration.
- Plan states active / restricted / suspended / closed for claim and confirm (C-139) → table test.
- Direct SQL as `moz_app`: no claim for someone else's membership, no `claimed_count` write, no confirm by a customer, no private offer read by a non-recipient → RLS tests.
- Reminders twice in a row, DST days, muted, opted out, not joined, saved late → job tests.
- Limits fail closed with Redis down → integration. Every action → authz matrix incl. cross-shop.
- E2E journey 6: claim → staff confirms; second claim refused; expired offer hidden.
