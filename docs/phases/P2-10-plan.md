# P2-10 plan: plan state machine and restricted mode

_Written 3 Dec 2026 (step A). Decision record: DECISIONS 3 Dec "P2-10 plan". Brief: `docs/phases/P2.md` P2-10._

## 1. The rule (step A, `src/lib/plan-state.ts`)
- A plan is paid up to the **end of its `expires_on` UK day**. With `left = expires_on − today` (UK days, `daysBetween`):
  `left > 14` → `active`; `0 ≤ left ≤ 14` → `expiring`; `−7 ≤ left < 0` → `grace`; `left < −7` → `restricted`.
  Lifetime plans are always `active`. `pending`, `suspended` and `closed` are admin-held: dates never move them.
- **Effective status.** Every server check and the banner read `effectiveShopStatus(stored, plan, now)`, so a
  state turns at exactly 00:00 UK (incl. the clock-change days) even before the 07:00 job has stored it. The
  stored `shops.status` is what the job last wrote; for admin-held states the two are always equal. Existing
  checks that treat `active | expiring | grace | restricted` alike (join, requests, redeem, landing) keep
  reading the stored status: no transition between those four changes their answer.
- **Reminders.** 14, 7 and 1 days before the expiry, each at most once per expiry date. Owed when its day has
  come, the expiry hasn't passed, and its day wasn't already past when this expiry was set
  (`plans.expiry_set_on`: defaults to the activation day, and a renewal sets it with the new expiry; 0056). Of the owed
  ones only the nearest is sent, so a missed day catches up with one correct mail, never "14 days left" with 5
  left. A renewal sets a new expiry, so its reminders start afresh.
- **The matrix.** `PLAN_MATRIX` mirrors PRODUCT §15 row by row (plus "Dashboard access" as `dashboard-edit`);
  `expiring`/`grace` read the active column, `pending` allows only a customer's own export. The unit test walks
  every cell against a literal copy of the PRODUCT table.

## 2. Daily job (step B)
- Schedule `plan-states`, queue `scheduled`, `0 7 * * *` Europe/London. Payload empty; the job uses
  `londonDate(now)` (tests inject the clock).
- **Candidates, bounded:** shops in a dated status (`active | expiring | grace | restricted`) whose plan is
  monthly **and** either `expires_on ≤ today + 14` or the stored status isn't `active` (a renewal to undo).
  Keyset batches of 500 by shop id; lifetime and far-off plans are never read. Index `plans_expires_idx` exists.
- **Transition:** per batch, one `UPDATE shops SET status = v.next FROM (VALUES …) v WHERE id = v.id AND
  status = v.current` (compare-and-set: a concurrent admin suspend wins), audited as one `plan.transition` row
  per changed shop (from, to, today). Applying it twice changes nothing.
- **Reminders:** new table `plan_reminders (shop_id, expires_on, days_before, sent_at)`, PK on the first three
  (migration 0056; worker INSERT/SELECT only, RLS on, no web access). Per due reminder, in one transaction:
  `INSERT … ON CONFLICT DO NOTHING RETURNING`; only when a row came back, `notify()` the shop's active owners
  with `plan_reminder` (dedupe key `plan-reminder:<shop>:<expires_on>:<days>`, `createdAt` = that UK day's
  00:00), which queues the "plan-reminder" email (P2-11, budget-shed first) and the in-app notice. A job run
  twice or retried sends nothing twice.
- **Renewal (P2-09's transaction):** queues `scheduled:plan-state-shop { shopId }` (tenant job; the worker
  re-checks an admin owner/finance scope) which runs the same sweep for that shop, so the stored state is right
  within seconds (the effective status already was). Finance can't write `shops`, hence the job, not an UPDATE.
- **Restore from suspension (P2-12):** lands in `planStatusOn(plan, today)` (unit-tested here), wired by
  P2-12 (CARRIED_LATER C-144).

## 3. Server enforcement (step C)
- `assertPlanAllows(scope, shopId, action, now)` in `src/server/services/plan-guard.ts`: one read of the shop's
  status, `closed_at` and plan under the caller's scope, `effectiveShopStatus`, `planAllows`; refused →
  `AppError("PLAN_RESTRICTED", planBlockedMessage(status))` (402). Called inside the action's transaction
  before any write.
- **Blocked when restricted, wired now** (each with one integration test proving the refusal, plus the same
  action passing in `grace`):
  - `staff-invite`: `inviteStaffAction`, `resendInviteAction`.
  - `dashboard-edit`: every Settings save (`saveProfile`, `saveLocation`, `saveBusiness`, `saveQuickPicks`,
    `saveHours`, `saveClosures`, `saveNotifications`, `reorderGallery`, `removeGalleryPhoto`,
    `removeShopPhoto`), shop photo uploads (`/api/uploads` for the shop-photo kinds only; a customer's receipt
    photo stays allowed), `saveLoyaltyProgramme`, `saveMemberNoteAction`, `updateStaffMemberAction`,
    `changeStaffRoleAction`, `requestTagReplacementAction`.
- **Still allowed when restricted** (PRODUCT §15: approvals, redeem, claims, read-only views): approve /
  reject / reverse / scan award, redeem codes, the owner's customer export, reads (pages, analytics, kit PDF
  download, invoices), and access hygiene: `revokeInviteAction`, `deactivateStaffAction`,
  `transferOwnershipAction` (removing access or handing the shop over must never wait on a payment).
- **Not built yet** (CARRIED_LATER rows to the task that builds each): offers create (P3-04) and Daily Drop
  (P3-04), Featured (P3-05 / P3-13), offer listing "existing until they end, never Featured" (P3-05), offer
  claims (P3-06: allowed when restricted), announcements (P3-08), marketing push (P3-07), game rewards (P4-07).
- Suspended/closed columns: `assertPlanAllows` already refuses them for the actions above; wiring it into
  approvals/redeem/claims for suspended and closed is P2-12's (it builds suspend and close; CARRIED_LATER).
- Fix found while planning: `findActiveShopName` (sign-in) matches `status = 'active'` only, so an expiring or
  grace shop's code isn't found there; it reads `LANDING_LIVE_STATUSES` instead (unit/integration test).

## 4. Dashboard (step D)
- The owner's banner reads the effective status and the plan: expiring "Your plan ends on 17 Dec 2026"
  (days left), grace "Your plan ended on … · read-only from …", restricted (existing copy). Staff never get it
  (P2-01 rule). Renewal → banner gone on the next render.
- Settings' read-only plan card shows the plan type and renewal date (DECISIONS 1 Dec "P2-05" consequence).
- Restricted dashboard: the blocked controls are disabled with the reason (server check stays the wall).
- E2E journey 11 (TESTING §5 #11): test clock moves a shop active → expiring → grace → restricted; banner at
  each step; a restricted owner's settings save and staff invite are refused, an approval and a redeem still
  work; a renewal returns it to active. Screenshots of the three banners at 320/1440, inspected.

## 5. Tests
- Unit: every transition and boundary (incl. 29 Mar / 25 Oct 2026 and 2027 clock changes), lifetime, admin-held,
  reminders (short first period, missed day, run twice, renewal), the PRODUCT §15 matrix cell by cell.
- Integration (job, injected clock): catch-up after a missed day, run twice, concurrent suspend wins,
  reminders once each with dedupe rows, email outbox rows; one refusal test per wired restricted action.
- Authz matrix rows for `plan_reminders` (worker only) and the guard.
