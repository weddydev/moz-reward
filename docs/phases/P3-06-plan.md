# P3-06 plan: Claims, saved offers, reminders, private offers, admin removal

_Written 4 Dec 2026 (step A). Brief: `docs/phases/P3.md` P3-06 (+ C-139, C-71, C-201). Builds on P1-16 (redeem codes), P3-04 (offers), P3-05 (feed). Security-relevant: design check 4 Dec, OK with changes (3 HIGH, 10 MEDIUM, LOWs), all taken below._

## 1. Decisions to check
- **A claim needs a current membership of the shop.** The team can only identify its own members (0032), leaving voids codes (C-71), and every consent rule hangs on the membership. A signed-in non-member sees "Join <shop> to claim" (the existing join sheet).
- **The claim and its code are separate.** The claim is permanent (counts towards stock and the per-customer limit, never given back). Its code is shown once; "Show code" makes a new one and voids the old, as Redeem does, because only an HMAC is stored. A code is valid until the offer ends.
- **Leaving voids the codes, not the claims** (as C-70 for rewards): after a rejoin, "Show code" works while the offer runs. Leave and rejoin never gives a second claim.
- **Private offer = an `offers` row with audience `private`** plus one `private_offers` row per recipient. Claims, codes, stock, expiry and removal then work unchanged.

## 2. Guessing claim codes (SECURITY §6; the open question from the P3 brief)
P1-16's guard charges each attempt `max(L, 1) + 1` against 700 a day per shop, L = live codes the attempt could hit. 200 claim codes living 30 days would cost 201 an attempt: three typos would pause the shop.
- **A claim confirm names the member first** (member ID from the claim card, or the scanned member QR), then the code. It can only match that member's live claim codes in this shop, so L = that member's live claim codes. Count and confirm share one predicate (code live, offer live, now < the offer's `ends_at`), so an extended offer's codes keep counting.
- **At most 10 live claim codes per member per shop** (a typo then costs at most 11 of 700); the next claim is refused until one is used or ends.
- **A redeem confirm matches reward codes only**, and its L counts reward codes only. The two lookups can't reach each other's codes: separate HMAC input (`claim|shop|membership|code`) and separate predicates.
- **One shared budget** (same Redis keys): the summed weight over redeem and claim attempts stays ≤ 700 in 24 h, so P(any live code guessed) ≤ 700 / 30^6 < 1 in 1,000,000. Team-member lock and one-third share unchanged.
- Unknown member, former member, other shop's member, wrong code: one answer ("Code not recognised"), all charged (L = 0 costs 2). Only a committed confirm gives its attempt back.
- Redis down: claim issue and confirm answer 503 + `Retry-After`.
- Test: 200 live claim codes from 200 members; 20 wrong codes by several team members, then a correct confirm succeeds. A second test asserts the bound for redeem and claim attempts mixed, also after an offer's end is extended.

## 3. Schema (step B; next free migration number, renumber after a rebase)
- **`offer_claims`**: id, offer_id, shop_id, membership_id, seq (1..n), created_at, confirmed_at, confirmed_by. Unique (offer_id, membership_id, seq). The guard pins the offer and the membership to the same shop.
- **Claim guard (BEFORE INSERT, definer as `moz_rls`, no role exemption: `current_user` is never `moz_app` inside it)**: locks the offer row, then checks: live, started, not ended (`clock_timestamp()`), shop state allows claims, caller's own current membership, audience (exact segment, recipient for private), 18+ confirmed, existing claims < `claims_per_customer`. Sets `seq`. An AFTER INSERT trigger adds 1 to `claimed_count`, so a conflicting insert never burns stock (`moz_rls` may update that column only). The existing `offers_stock` CHECK is the last wall for stock.
- **`redemption_codes`**: `reward_id` becomes nullable; new `offer_claim_id`; CHECK exactly one is set. The 15-minute window CHECK applies to reward codes; a claim code's `expires_at` is the offer's end when issued. The one-live-code-per-member index becomes reward codes only; one live code per claim is a new unique index. The codes guard gets a claim branch for insert, void and confirm; the reward branch stays word for word.
- **One confirm per claim:** partial unique index on `offer_claim_id` where `confirmed`; a new code needs `confirmed_at IS NULL`; `confirmed_at` goes null → now() once, only beside this user's confirm in the same transaction.
- **Ledger guard:** a `redeem` row is also refused when the code has no `reward_id` (NULL would compare equal).
- **Redeem voids reward codes only**; leaving voids every live code. The claim branch uses the `offer-claim` states, never `shop_redeemable` (that allows closed shops).
- **Lock order everywhere: membership → code → offer.** Claim, Accept and Show code start with `lockOwnCurrentMembership`; removal never touches codes.
- **Expiry comes from the offer, not the code.** Confirm locks and reads the offer through a narrow definer (own shop only; staff can't row-lock `offers` under RLS): now < `ends_at` and status `live`. An edited end date moves with it; End early and removal take effect at once.
- **`offer_audience` gains `private`** (compared as `::text` in DDL, KI-201). `offers_published_complete` lets a private offer go without a banner. Customer read policies show a private offer to its recipients only; visitors never. `offer_feed_search` and `offer_banner_variants` leave private offers out. A private Daily Drop is refused.
- **`private_offers`**: (offer_id, membership_id) PK, shop_id pinned to both by its guard, status `sent` → `accepted` | `skipped` (final; a normal Claim after Skip is refused), decided_at, created_at. The customer reads and decides their own. **The shop can neither read nor write it** (who received an offer would reveal 18+ and mute state); only the worker inserts.
- **`private_offer_targets`**: what the shop asked for (offer, one membership or a segment), written by the send action.
- **`saved_offers.reminded_at`**: set once by the job.
- **Admin removal policy on `offers`**: admin scope, role owner or moderator, only `status`, `removed_at`, `removed_reason`: RLS `WITH CHECK (status = 'removed')` plus an admin branch in `offers_guard`, since column grants are shared by every scope.
- RLS ENABLE + FORCE, column grants, worker grants on every new table.

**As built (step B, 0068 + 0069):** no `source` column (the offer's audience says it). Guard refusals carry named constraints for the service: `offer_claims_open`, `offer_claims_limit`, `offer_claims_stock`, `redemption_codes_claim_cap`. Accept sets the `private_offers` row first, then inserts the claim. Confirm updates the code first, then the claim. A code's `expires_at` is set by the guard. A claimed offer stays readable to its claimant after End early; a removed one doesn't. The Offers page and editor never read private offers.

**Migration notes (read before writing it):**
- `offers` and `memberships` have no unique (id, shop_id) index, and an index on an existing table must be built CONCURRENTLY, after the migration. So the guards (every role, no exemption) pin offer, membership and shop to one shop instead of composite foreign keys.
- `redemption_codes_live_member_uq` is dropped in the migration (`-- contract:` line). Its reward-only replacement gets a **new name** and, like the other new indexes on `redemption_codes`, goes in `drizzle/concurrent/`.
- A new foreign key on `redemption_codes` is NOT VALID, then validated in a follow-up migration (KI-117). New enum value only as `::text` (KI-201).
- Add every new definer to the inventory in `tests/integration/rls.test.ts`, and new tables to the grants table in `tests/integration/db-foundation.test.ts`.
- `wip/P2-13` also adds migrations 0067–0073: whoever lands second runs `pnpm parallel:migrations` + `pnpm db:reset`.

## 4. Services and actions (step C)
| Action | Who | Plan row | Limit |
|---|---|---|---|
| Claim, Accept private offer | customer, own membership | `offer-claim` (C-139) | 20 / day / user, fails closed |
| Show code | customer, own claim | `offer-claim` | 10 / 15 min, fails closed |
| Skip private offer, saved list | customer | none | open |
| Confirm claim | owner or staff of the shop, never their own claim | `offer-claim` | P1-16 guard + 30 / min, fails closed |
| Send private offer | owner, or staff with `can_manage_offers` | `offer-create` | 30 / 10 min, fails closed |
| Remove offer | admin owner or moderator | none | admin default |
- **Confirm transaction:** member → code row lock → offer lock → checks → code `confirmed`, claim `confirmed_at`, realtime hint, in-app notice, audit. A parallel loser reads "Already confirmed". No ledger row (no gold moves).
- **Refusals:** offer over → "This offer has expired"; removed → "This offer is no longer available"; stock → "All claimed"; stale Accept after Skip → CONFLICT.
- **`leaveShop`** voids live claim codes in its transaction (C-71).
- **Removal:** reason (10–300 characters) on the offer row; owners get an in-app notice carrying ids only; audit row; `bumpOffersFeed` after commit.

**As built (step C):** services `offer-claims.ts` and `redeem-attempts.ts` (the guessing guard both confirms share), repo `offer-claims.ts`, actions `features/offer-claims/actions.ts` and `features/admin/offers/actions.ts`. The confirm takes a member ID only: the scanner already turns a member QR into one, and the code is the proof. The customer's open code card listens for `redemption_confirmed` (its `redemptionId` is the code's id), as Redeem does. New notices `offer_claim_confirmed` and `offer_removed`; policy `notifications_admin_offer_notice` was added to 0068, so a database migrated before it needs `pnpm db:reset`. Accept, Skip and Send private offer are step D.

## 5. Marketing consent (step D)
`notify()` refuses marketing today and P3-07 builds push, categories, quiet hours and the cross-shop cap. Private offers and reminders need the consent rule now, so this task adds the gate P3-07 extends, in one place:
- `notifyMarketing()` (in-app only): at send time it keeps only current, opted-in, unmuted members of a shop whose state allows `push-marketing`. It runs in jobs only: `notifications_shop_insert` stays transactional-only, so a shop can't probe one person's consent. The filter is part of the job's INSERT … SELECT. Never writes an email outbox row.
- **Private offer send:** the action stores the offer and its target and always answers "Sent to members who accept offers". The job picks recipients (one member, or P2-03's segment rules), applies consent, 18+ and the cap, then writes recipients and notices in batches of 100, deduplicated. The shop sees claims made, never recipient counts.
- **Cap:** at most 2 private offers per member per shop in 7 days (as the announcement cap).
- **Reminders:** a scheduled job every 10 minutes. Due = 24 h before the end; for a Daily Drop, 17:00 UK that day. The offer must still be live, and the 18+ rule applies (an offer can turn 18+ after it was saved). A row saved after its due time is never due. Each due row is stamped `reminded_at` in the transaction that writes its notice, also when consent refused it, so a re-run sends nothing and an unmute later sends nothing late.

**As built (step D):** `notifications/marketing.ts` (`notifyMarketing`, the gate P3-07 extends), `repos/marketing.ts` (the consent rule inside each INSERT … SELECT), `services/private-offers.ts` (send, deliver, Skip), `services/offer-reminders-job.ts` (every 10 minutes). **Accept is `claimOfferAction`**: claiming a private offer accepts it, so both share the 20-a-day limit. The once-only marks are the `private_offers` row and `reminded_at`. The send job (`notifications:private-offer`) is a tenant job whose shop comes from the sender's scope; it acts only on the stored target. 0068 also lets `moz_worker` run the two segment functions (a database migrated before it needs `pnpm db:reset`).

## 6. What this task can't finish
- **The 14-day feedback flag.** The `feedback` table arrives with P3-01 (lane B). Until then no customer can have feedback, so there is nothing to flag. Carried to **P3-01** with its criteria: one moderation flag per recipient with feedback in the last 14 days, none at day 15, the offer still sends. The send job writes recipients in one place, so the flag is one insert there. A test fails if a `feedback` table exists while the job writes no flag; if P3-01 lands first, the flag is built here.
- **DSAR export, erasure, retention** for `offer_claims` and `private_offers`: carried to **P2-13** if it isn't on main when this lands (as C-200), else done here.
- **Push** for reminders and private offers: P3-07.

## 7. Screens (step E; Molten controls)
- `/offers/[id]`: Claim button, then the claim card (code, member ID, "Show this to the team", ends date); All claimed; Join to claim. Its script is loaded by this route only (C-201: `/offers` JS unchanged, checked in the bundle report and an E2E).
- `/offers/saved` (server-rendered; linked from `/offers` with a plain link): saved offers with end dates, claims with "Show code", private offers with Accept / Skip.
- Requests page code box: "Reward" or "Offer"; Offer adds the member ID field or the scanner.
- Customer profile and Customers page: "Send private offer" (hidden without the permission). No entry point on any feedback screen (COMPLIANCE §1).
- Dashboard "Offers claimed", the Analytics claims column and the Offers list show claims made.
- Admin shop detail: the shop's live offers with "Remove" and a reason.

**As built (step E):** `ClaimFlow` (`features/offer-claims/`) is the one claim control: offer page, claims list and private offers; it shares the code's state machine with Redeem (`features/rewards/use-code-flow.ts`). The Requests box and the scanner share `ConfirmCodeForm`. Reads for the customer: `services/own-offers.ts`. "Remove" lives on `/admin/moderation`, not the shop page, because a moderator can't open that one. `ReasonDialog` is exported from `ShopActions.tsx` until lane B's `features/admin/ReasonDialog.tsx` lands: then import it from there.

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
