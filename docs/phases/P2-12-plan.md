# P2-12 plan: admin shops (list, detail, suspend/restore, close, view-as-shop)

_Written 3 Dec 2026 (step A, lane B); revised the same day after the `security-reviewer` design check (6 HIGH,
9 MEDIUM, 5 LOW, all folded in below; numbers in brackets). Brief: `docs/phases/P2.md` P2-12. Carried in: C-99,
C-109, C-120, C-133, C-144 (C-144 needs P2-10's `plan-guard.ts` / `planStatusOn`: step F, after P2-10 is on main)._

## 1. Who may do what (deny by default; authz matrix rows for every action and route)
| Action | Admin roles |
|---|---|
| Shops list, detail (audited `adminRead`) | owner, support |
| Plan, payments, plan filter on those pages | owner (support can't read `plans`/`payments`, RLS) |
| Suspend, restore (reason 10–500 chars) | owner, support |
| Close (reason, type the shop code, step-up `shop-close` bound to that shop id [19]) | owner |
| View as shop (start, exit: server actions, POST only [16]) | owner, support |
| Credit note (C-133; step-up `credit-note` [15]) | owner, finance |
Moderator, finance (except credit notes), customers, shop staff, anonymous: FORBIDDEN.

## 2. Suspend, restore, close (step B)
- **Transitions** (pure `src/lib/shop-admin.ts`, done): suspend from active | expiring | grace | restricted; restore
  from suspended only; close from those four or suspended; `closed` is terminal; `pending` is never touched here.
- **The database enforces them too [7]:** a `shops_status_guard` trigger (moz_app): the allowed transitions only,
  `closed` only when `app_admin_role() = 'owner'`, never out of `closed`, `archived_at` written only by the worker.
- **One transaction per action**, compare-and-set (`… WHERE id = $id AND status = $seen`; 0 rows → `CONFLICT`), audit
  row (`shop.suspend` / `shop.restore` / `shop.close`, meta: from, to, reason), owner email via the outbox
  (`shopStatusChanged`; a `restored` variant is added to the registry). Reasons: strict Zod, trimmed, 10–500 chars,
  escaped by the email renderer [19].
- **`shop_suspensions`** `(id, shop_id, suspended_at, suspended_by, reason, restored_at, restored_by,
  restore_reason)`: one open row per shop (partial unique index); admin owner/support INSERT via RLS, staff SELECT own
  shop; the restore columns are written only by the definer below (guard trigger).
- **C-109 reward pause [5]:** `restore_shop_rewards(p_shop uuid)` SECURITY DEFINER, `SET search_path`, `REVOKE FROM
  PUBLIC`, EXECUTE to moz_app, owned by a new NOLOGIN role `moz_reward_pause` that has only `UPDATE (expires_at)` on
  rewards plus the reads it needs. It checks `app_admin_role() IN ('owner','support')`, locks the shop's open
  suspension `FOR UPDATE`, sets `restored_at = now()`, `restored_by = app_user_id()`, and in the same call moves
  `expires_at` on by `now() − suspended_at` for unredeemed rewards with `expires_at > suspended_at`; no open row →
  no-op (a second call changes nothing). `rewards_guard` allows an `expires_at` change only when `current_user =
  'moz_reward_pause'` (no settings flag: any role can forge one). No caller timestamps.
- **Close of a suspended shop [13]** ends the open suspension and applies the same shift in the same transaction
  (the closure's 30 redeem days then start from a fair expiry).
- **Restore lands** in `planStatusOn(plan, today)` (C-144, step F; until P2-10 lands, `active`, pinned by a test).
- **Close:** status `closed` (trigger stamps `closed_at`); each active member gets an in-app `shop_closing` notice
  (new transactional notification type; payload shop id + redeem-until) from a tenant outbox job in bounded batches,
  deduped `shop-closing:<shop>`; open requests expire as normal. Push joins in P3-07.
- **Archive job** `scheduled:shops-archive` (daily 03:30 UK), audited as a cross-shop sweep [14]: closed shops with
  `closed_at ≤ now() − 30 days`, `archived_at IS NULL`. The receipt-PDF and upload jobs refuse closed shops first
  [14]. Per shop: delete `receipts/<shopId>/` and the shop's upload prefixes (trailing slash; never invoice or
  credit-note PDFs: tax retention), list again until empty, then delete receipt rows, then stamp `archived_at`.
  A storage failure leaves it for the next run.
- **C-99 everywhere [6]:** the same storage-then-rows helper runs in the demo reset (`db:seed --reset`) and any shop
  deletion path; integration test for each.
- **Landing:** closed → "This shop has closed" + reward deadline; archived → not found. Day 30 redeems, day 31
  refused (`shop_redeemable`, both sides of the boundary).
- **State matrix:** one integration test per PRODUCT §15 cell of `suspended` and `closed` for features that exist;
  the others land with their tasks (P2-10's CARRIED rows for offers, claims and push).
- **Suspended dashboard:** notice + support contact only; closed: redeem-only for 30 days, then the notice.

## 3. View as shop (step C)
- **Own scope kind [2]:** `ViewAsScope` (`kind: "viewas"`, adminUserId, adminRole, shopId, viewSessionId). Read repos
  the dashboard uses accept `ShopScope | ViewAsScope`; write repos and every action stay `ShopScope`-only, so the
  compiler refuses a write. `auditActor` → `admin:<role>` with `viewas: true` in meta. `assertSameScope` and
  `rlsSettings` handle the new kind.
- **RLS [1][9]:** `rlsSettings` sets `app.scope = 'viewas'`, `app.user_id` = admin, `app.view_session_id`;
  `app_shop_id()` is **not** widened (guards compare against it). New definers: `app_viewas_shop_id()` returns the
  shop of the active `admin_view_sessions` row whose id = `app.view_session_id`, owned by `app_user_id()`, not ended,
  `expires_at > now()`, admin active with role owner|support; else NULL. One SELECT-only `<table>_viewas` policy per
  shop-scoped table the dashboard reads (`shop_id = (SELECT app_viewas_shop_id())`). Every SECURITY DEFINER read
  function the dashboard calls (0030, 0032, 0040, 0041, 0049) is widened one by one (STABLE, view-as checked, one test
  each); no write function accepts `viewas`.
- **Read-only, both paths [8]:** view-as transactions open `READ ONLY` in `transaction()` and in `withScope()`
  without a tx; test: a write definer called under view-as fails with SQLSTATE 25006. Writes during render (read
  stamps, lazy enqueues) are found and skipped under view-as [18].
- **Session state** `admin_view_sessions (id, admin_user_id, shop_id, auth_session_id, started_at, expires_at =
  started_at + 30 min, ended_at, end_reason)`; partial unique index on `admin_user_id WHERE ended_at IS NULL` (start
  ends the older one, same transaction); admin INSERT/UPDATE own rows (RLS), no DELETE. Ended on exit, on every
  session deletion (sign-out, revoke-all, privilege-change revoke) through one session-delete hook; the 2 h age cap
  deletes no row, so `app_viewas_shop_id()` and the start check refuse a session past it; each
  tested [9]; expiry needs no row but `view_as.end` (expired) is written lazily on the next request [20].
- **Every request re-checks the admin [3]:** the shop gate runs `requireAdminRole(['owner','support'])` (IP
  allowlist, MFA, 2 h cap) and then the view-session lookup; the shop id comes only from that row, never the
  active-shop cookie. An admin with any active shop membership can't start view-as [10].
- **Audit before any read [4]:** one `cache()`d `recordViewAsPage(path)` awaited by both the layout gate and the page
  gate before they read; it writes `view_as.page` (admin, shop, path, entity e.g. `customers` [12]) in its own
  committed transaction; a failed write → the page errors. Any read endpoint inside view-as also writes it or is
  refused. Link prefetch is off in view-as [17]. Start/exit: `view_as.start`, `view_as.end`.
- **Actions and APIs:** `requireShopRole` / `requireStaffAwardLimit` read memberships only, so every shop server
  action and route handler is FORBIDDEN under view-as (C-120: phone reveal, step-up, export request/token/download,
  SSE, uploads, kit, invoices). The test enumerates every actions module **and** every shop `app/**/route.ts` [11].
  C-120 is met by the page audit row naming the entity, not by `adminRead` per query (DECISIONS line; row
  wording updated) [12].
- **Banner:** persistent top bar in the shop shell: "Viewing <shop> as admin · read-only · ends 17:42 · Exit view",
  `role="status"`; write controls disabled with the reason. No realtime stream in view-as.

## 4. Admin UI (step D)
- `/admin/shops`: filters (status, plan (owner only), region = postcode area, category) + search (name, trading
  name, shop code), keyset pages of 50 by name, empty state per filter. Repo `src/server/repos/admin-shops.ts`.
- `/admin/shops/[id]`: profile, plan + payments + invoices (owner), staff (names, roles, 2FA), KPIs (members, visits
  30 d, gold awarded 30 d, redeemed 30 d), suspension history, action dialogs, "View as shop".
- Screenshots 320/1440 of list, detail and the view-as banner, inspected.

## 5. Credit notes (step E, C-133) [15]
- `credit_notes (id, number, invoice_id, shop_id, amount_pence > 0, reason, issued_at, issued_by, pdf_key)`; gap-free
  `CN-YYYY-NNNNN` from its own counter; the invoice row locked `FOR UPDATE` and a trigger re-checks
  sum(credits) ≤ invoice total; append-only guard (`pdf_key` set once, by the worker); RLS INSERT for
  `app_admin_role() IN ('owner','finance')`; step-up; legal fields from `invoice_settings` at issue; PDF job like
  `pdf:invoice`. Invoices and payments stay immutable.
- Build notes (3 Dec, before E; DECISIONS at E): numbers per UK year, `credit_note_counter (year PK, last)` moved +1
  in the issuing transaction (insert 1 the first time) with the same guard + deferred "has a credit note" trigger as
  `invoice_counter`. The invoice can't be locked `FOR UPDATE` (moz_app has no UPDATE on invoices): the insert guard
  takes `pg_advisory_xact_lock` on the invoice, then re-sums its credits (≤ invoice total), and also requires: issued
  today (UK), seq = the counter's last for that year, same shop as the invoice, the invoice's VAT rate and customer
  snapshot, no PDF yet. Supplier block from `invoice_settings` at issue (VAT number from the invoice's snapshot when
  it was VAT'd). Step-up target `{ invoiceId, purpose: "credit-note" }`. PDF key `credit-notes/<shopId>/<id>.pdf`
  (the archive never lists that prefix). Delivery: admin download (`/api/admin/credit-notes/[id]`, route matrix row);
  no mail (C-133 asks none; FOLLOWUPS if the client wants one). Code in new files (`schema/credit-notes.ts`,
  `repos/credit-notes.ts`, `services/credit-notes.ts`, `jobs/credit-note-pdf*.ts`, `lib/credit-notes.ts`) because
  lane A's P2-B close moves the invoice repo to `repos/invoices.ts` and splits `PlansBoard.tsx`
  (`InvoicesList.tsx`): wire the dialog into `InvoicesList` after that lands. Owner/finance issue it from
  /admin/plans (finance can't open /admin/shops).

## 6. C-144 (step F, after P2-10 is on main)
- `assertPlanAllows` in approvals, scan awards, redeem confirm and claims for the suspended and closed columns;
  restore stores `planStatusOn(plan, today)`. Rebase onto main first (`merge-steward`, migration renumber).

## 7. Tests
- Unit: transitions, reasons, pause arithmetic (two suspensions), closure deadlines (done: `src/lib/shop-admin.test.ts`).
- Integration: each action + audit + outbox email; CAS races; status guard (support can't close, nothing leaves
  closed); C-109 (10 days → +10; app role can't move `expires_at`; second call no-op; close of a suspended shop);
  archive job + demo reset + shop deletion (C-99, storage then rows, idempotent, storage failure, PDF job refuses);
  state-matrix cells; view-as (every action and route FORBIDDEN, write under `viewas` refused by RLS and by READ ONLY
  25006, each widened definer, expiry, each session-deletion path, newer replaces older, one audit row per page view
  incl. layout reads, staff-admin refused); credit notes (gap-free, concurrent cap, immutable).
- Authz matrix: every new action and route × anonymous, customer, other-shop staff, staff, owner, each admin role.
- E2E: admin suspends → staff see the notice → restore; view-as banner + a write refused; screenshots.

## 8. Steps
A plan + rules + list repo (this commit) · B suspend/restore/close + archive + C-99 + C-109 · C view-as · D UI ·
E credit notes · F C-144 after P2-10 lands · gate:task, security review of the diff, land.
