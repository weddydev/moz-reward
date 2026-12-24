# fu-A-privacy: upload ownership and races, postcodes.io limits, a team reporter's id after erasure

Lane A, 24 Dec 2026, from `progress/FOLLOWUPS.md`. One batch, one gate, one migration (item 5). No new setting, no host step, no screen
change, no retention period changed. Failing test first. Line numbers are main at `f410030a5`.

| FOLLOWUPS line | Today | Here |
|---|---|---|
| 116 `requested_by` not checked | holds | item 1 |
| 117 receipt photo attach races the sweep | holds | item 2 |
| 121 `OPEN_UPLOADS_MAX` without a lock | holds | item 3 |
| 118 postcodes.io result and body size | holds | item 4 |
| 327 team reporter's id kept after erasure | holds | item 5, migration |
| 292 `issueListingUpload` for blocked or not 18+ accounts | **stale**, fixed by `2278f7fc3` | delete the line |
| 377 game rewards after the page goes back to draft | fixed on `wip/fu-A-switches`, not yet on main | see "Game rewards" |
| 112 terminal `uploads` rows, 328 moderation items' 2 years | hold | **human decides**, not built |

## Build

### 1. An upload is submitted and attached only by the person who started it
- **Now:** `markSubmitted` (`src/server/repos/uploads.ts`) and `attachReceiptPhoto` match the shop, not the person. A teammate with the id
  can submit it; the job then refuses it as `scope-mismatch` (`images-pipeline.ts:253`), so the real uploader's photo is lost. A teammate
  can also put someone else's photo on their own receipt.
- **Rule:** SECURITY §3 (scoped access). Same shop only, so no cross-shop leak; the shop wall and RLS are unchanged.
- **Fix, no migration:** both `WHERE`s get `requested_by = scope.userId`. `submitUpload` checks `row.requestedBy` right after its read, before
  it answers a finished row's state, and says `NOT_FOUND` / `UPLOAD_NOT_FOUND`. Reading the state stays open to the team.
- **Done when:** a teammate's submit answers NOT_FOUND, the row stays `issued`, no outbox row, and the uploader's own submit then works. A
  teammate's approval naming the photo is refused with `RECEIPT_PHOTO_UNUSABLE` and writes nothing; the uploader's own approval works.
- **Edge cases:** the owner is refused too (when an award is routed to them they add their own photo); a customer's listing photo is unchanged
  (`requested_by` is always its owner); a rendered banner is still never submitted here; a row whose `requested_by` is NULL is refused.
- **First tests:** `uploads.test.ts` "a teammate can't submit another member's upload"; `receipt-photo.test.ts` "a teammate's photo is refused".

### 2. A receipt photo can't be attached while the sweep is deleting it
- **Now:** the sweep picks ready photos never attached and processed over 24 h ago, deletes the files, then marks the row
  (`sweepUploads`). `attachReceiptPhoto` has no age limit, so an approval in between leaves a receipt naming a discarded photo.
- **Rule:** COMPLIANCE §2.6 "Receipt photos: 12 months"; the photo of a real receipt must last that long.
- **Fix, no migration:** the C-61 window that `attachRewardImage` already has: `status = 'submitted' OR processed_at > now() - interval '20 hours'`.
  The 4 h gap to `UNUSED_KEEP_MS` closes the race. **Not** `attached_at IS NULL` in `markSwept`: the files are already gone by then, so the
  row would say `ready` with nothing behind it.
- **Done when:** a photo processed 21 h ago is refused with `RECEIPT_PHOTO_UNUSABLE` and the approval writes nothing; at 19 h it is attached.
- **Edge cases:** a photo still `submitted` attaches as today; one attached before processing is never "unused"; the staff member can take the
  photo again or approve without one (the message already says so).
- **First test:** `receipt-photo.test.ts` "a photo processed 21 hours ago is refused, 19 hours is taken".

### 3. A shop's upload limits hold when requests arrive together
- **Now:** `admitUpload` (`src/server/services/uploads.ts`) counts, then `insertIssuedUpload` inserts. Two at once can both pass. The same goes
  for the loose-banner and gallery counts in that function.
- **Rule:** SECURITY §6, "a shop's open uploads ≤ 20 per hour".
- **Fix, no migration:** in `admitUpload`, after the permission and plan checks and before the first count, take
  `pg_advisory_xact_lock(hashtextextended('uploads_open:' || shop_id, 0))` through a small repo function. `issueUpload` and
  `renderBannerUpload` both insert in that transaction, so both are covered. **Not** `FOR UPDATE` on the shop: every insert that references the
  shop (awards, receipts) would wait for it.
- **Customers' listing photos: accepted, no lock.** Their count and insert are in two transactions because the Redis quota runs between
  them. The quota is atomic (30 files a day) and the route allows 20 per 10 minutes. One DECISIONS line.
- **Done when:** with 19 open, two issues at once give one URL and one `LIMIT_REACHED`; 20 rows.
- **Edge cases:** another shop never waits; a refused or rolled-back issue releases the lock; signing is local, so no network call runs under it.
- **First test:** `uploads.test.ts`: transaction A issues the 20th and stays open, B starts and must wait, A commits, B is refused.

### 4. postcodes.io can't choose the stored postcode or send an endless body
- **Now:** `src/server/integrations/postcodes/index.ts:78` returns the provider's `postcode` text, which registration
  (`registration.ts:161`) and Settings (`shop-settings.ts:281`) store. Lines 74 and 187 read the body with no size limit.
- **Rule:** SECURITY §4 (outside input is validated).
- **Fix, no migration:** return the postcode we asked for, which is already normalised; simpler than normalising the echo with a fallback. Read
  both bodies through `readBody` (`src/server/security/body.ts`) with a 64 KB limit, its parameter widened to `Pick<Request, "headers" | "body">`.
- **Done when:** an answer with another or malformed `postcode` still gives the one asked for; a body over 64 KB, with or without
  `Content-Length`, throws, so the lookup says `unavailable` and the manual pin still works. Same for districts.
- **Edge cases:** the 3 s timeout still covers the body; bad JSON still throws; "near me" lookups still log the error's name only.
- **First tests:** `postcodes.test.ts`, one for the postcode and one for the size on each of the two providers.

### 5. Erasure cuts the reporter's id for a team member with no customer profile (migration)
- **Now:** `customer_profiles_erase_moderation` (`drizzle/0129_p4_04_moderation.sql:1102`) fires on `customer_profiles.erased_at` only. Shop team
  members report feedback, and one who never joined a shop as a customer has no profile, so `moderation_reports.reporter_id` stays.
- **Rule:** COMPLIANCE §2.6 "Moderation records": on erasure the reporter's id is cut, the record stays.
- **Fix:** as `users_erase_complaints` (0140) does for the same gap. A new trigger function `moderation_erase_reporter()` sets
  `reporter_id = NULL` where it equals `NEW.id`; trigger `users_erase_moderation_reports` AFTER UPDATE OF `erased_at` ON `users`, when it goes from
  NULL to set. 0129's grants and policy for `moz_erasure` already cover it. The old trigger stays. `customer_erase` isn't touched:
  `wip/fu-A-pwreset` replaces it in 0157.
- **Rows left behind:** the same migration cuts `reporter_id` where the account is already erased, `SET LOCAL ROLE moz_erasure` … `RESET ROLE`
  between `backfill:begin` / `backfill:end`, as 0130 does (under FORCE RLS the migrating role would match no row). It only does what §2.6
  already says; no row is deleted.
- **Locking and order:** `SET lock_timeout = '5s'`; `CREATE TRIGGER` holds off writes to `users` until the migration commits, so the trigger comes
  first and the short backfill second (users, then reports: the order an erasure takes). Expand only: the running release works unchanged.
- **Number:** 0157 on main today, and `wip/fu-A-pwreset` holds its own 0157–0159: see "Landing order" below.
- **Done when:** after erasing an owner or staff member with no profile, their report has `reporter_id` NULL and keeps its reason, details, shop
  and item; other people's reports are untouched; the backfill clears an old row and a second run changes nothing.
- **Edge cases:** an account with a profile (both triggers run, same result); several reports; one that is still open; a refused erasure
  (sole owner) cuts nothing.
- **First test:** `moderation-db.test.ts` "erasure cuts a team reporter's id when they have no customer profile", using the no-profile
  erasure in `complaints.test.ts:399`; then the block between the backfill markers, run as written.

## Nothing to build
- **292:** `issueListingUpload` reads `readSellerStanding` first and refuses blocked, erased, not 18+ and suspended accounts before
  anything is counted. Tests: `upload-quota.test.ts:327`, `:337`, `:346`.
- **Game rewards (377):** on `wip/fu-A-switches`, `isEnabled("game_rewards")` is off while `gameRulesProblem()` answers (`flags.ts:121`). The start
  screen (`game.ts:86`), the start of a play (`game.ts:165`) and the payout (`src/server/jobs/game-reward.ts:73`) all ask it, so nothing is
  paid. A bonus still waiting when the page goes to draft is refused for good, as the switch card says. **Left:** delete the line when that
  branch lands. Optional there, not here (it would fail on main): one test in `game-play.test.ts` that a play under production with a
  draft page pays nothing; today only `isEnabled` itself is tested.

## For the human (retention periods, not built)
1. **Finished upload records (112).** Expired, rejected, failed and discarded `uploads` rows are kept forever; COMPLIANCE §2.6 has no row for them.
   The follow-up is also wrong on one point: erasure keeps the `users` row, so `requested_by` is not cleared; it still points at the pseudonym.
   *Question:* delete them after 30 days? Recommended: yes, except rows a receipt, reward, offer or listing still names. Needs a COMPLIANCE row,
   a purge rule and probably an index.
2. **Moderation records (328).** The 2 years run from the item's decision (`src/server/repos/retention.ts`, `moderationItems`; guard in 0129), so an
   appeal decided later is kept for less than 2 years, and an item whose appeal is still undecided could be purged. *Question:* count from the
   last decision, appeals included, and never purge while an appeal is open? Recommended: yes. It keeps some records longer than §2.6
   says. Nothing is due before late 2028, so it can wait.

Both lines stay in FOLLOWUPS, marked "human decides".

## Order and close
Commits: items 1 and 2, item 3, item 4, item 5. If the batch must be split: items 1–4 first (no migration), item 5 on its own.
**Landing order:** whichever of this branch and `wip/fu-A-pwreset` lands second runs `pnpm parallel:migrations` after its rebase, in both
orders: ours second (its 0157–0159 are on main) or pwreset second (our 0157 is on main). Otherwise the later one's older entries sit
behind main's newest and Drizzle skips them without an error (KI-144).
Review: `security-reviewer` on the whole diff (uploads and erasure). Gate: `gate:task P5-14`, then CI. After the Deploy: approve with a photo on
staging, look up a postcode in Settings, check Sentry. Closing commit: delete FOLLOWUPS lines 116, 117, 118, 121, 292, 327; one DECISIONS line (item 3).
