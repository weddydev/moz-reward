# P2-13 plan: admin customers (lookup, block, recovery, DSAR export, erasure, retention purge)

_Written 3 Dec 2026 (step A, lane B), before the `security-reviewer` design check. Brief: `docs/phases/P2.md`
P2-13. Carried in: C-57, C-90, C-103, C-104, C-115, C-116, C-122, C-134, C-135; FOLLOWUPS `[P2-13]` lines (consents
kept as evidence, cancelled requests + expiry warnings retention, receipt photos in DSAR/erasure, exports prefix, worker
INSERT on `accounts`/`two_factors`, `/join` `already_received`, `uploads` terminal rows, `redemption_codes` FK)._

## 1. Who may do what (deny by default; authz matrix rows for every action and route)
| Action | Admin roles |
|---|---|
| Lookup, customer detail (audited `adminRead`, no PII in audit meta) | owner, support |
| Block, unblock (reason 10–500 chars) | owner, support |
| Recovery: open (with the customer's proofs), cancel | owner, support |
| Recovery: approve (a different admin from the opener; DB CHECK + guard) | owner, support |
| Data export request (on the customer's behalf) | owner, support |
| Deletion request (open) | owner, support |
| Erase now (step-up `customer-erase` bound to the user id; type the member ID) | owner |
| Data requests list (due dates), recoveries list | owner, support |
| DSAR download | **the customer only** (own session + unexpired link); no admin can download a DSAR file |
| Recovery cancel (old-email link) | anyone holding the link token (public page, POST) |
Moderator, finance, customers (except their own download), shop staff, anonymous: FORBIDDEN. View-as sessions: no
admin action at all (they are shop-scoped). An admin account can't be blocked, recovered or erased here (Team page).

## 2. Lookup and detail (step B)
- One search box, kind chosen by shape: member ID (6 chars, `normaliseCode`), email (exact, lower-cased), UK mobile
  (`parseUkMobile` → `phoneBlindIndex`, never a LIKE on ciphertext), else name (escaped ILIKE on the trigram index,
  ≥ 2 chars). 20 results, keyset by (full_name, user_id). Audit row `customer.search` with the kind only (never the
  query). Per-admin limit 60 searches / 10 min (the P2-03 phone-search limiter pattern), refusal audited.
- Filters: blocked, erased, inactive (flagged at 24 months), open data request, open recovery.
- Detail (audited `customer.view`): name, email, masked phone, member ID, birthday month only, created, last active,
  memberships (shop, tier, balance), state (active / blocked / erasure pending / erased), data requests, recoveries, the
  customer's last 20 audit rows as subject. Erased rows show "Former member" and no PII.

## 3. Block / unblock (step B)
- `users.blocked_at` (+ `blocked_by`); reason in the audit meta (`customer.block` / `customer.unblock`). One transaction:
  compare-and-set on `blocked_at IS NULL` (0 rows → CONFLICT), delete the user's sessions (existing revocation path).
- `session.create.before` (auth.ts) refuses a blocked or erased user: `FORBIDDEN` "This account is blocked. Contact
  support at <support email>." No session row is written. Every request with an older session is already dead (rows
  deleted); the stream-session check covers SSE.
- C-135: `staff_invite_accept` refuses an account that is blocked, erased or erasure-pending.
- Blocking an admin (any `admin_members` row) is refused; blocking a shop's sole owner is allowed (the shop keeps
  running; the brief only gates deletion).

## 4. Account recovery (step D)
- Table `account_recoveries` (id, user_id, new_email lower-case CHECK, opened_by, opened_at, approved_by, approved_at,
  hold_until, cancel_token_hash (SHA-256 of 32 random bytes), cancelled_at, cancelled_by (null = old-email link),
  completed_at, failure, status `open | approved | cancelled | completed | failed`). CHECK `approved_by <> opened_by`;
  partial unique index: one `open | approved` row per user. RLS: admin owner/support SELECT; writes only through
  definers/guards: a guard trigger allows only the transitions open→approved (by a different admin, sets
  `hold_until = now() + 72 h` itself), open|approved→cancelled, approved→completed|failed by the worker and only
  when `now() >= hold_until`. No row is ever deleted (audit trail; kept 24 months, then removed by the purge).
- **Open:** the admin types member ID, last shop visited (picked from a shop search), phone, and the new email. The
  server checks all three together: member ID → user; phone blind index equals the profile's; the shop is the shop
  of the member's latest ledger entry. Any mismatch → one generic "Those details don't match a member" (no hint which
  part failed), audit `customer.recovery_refused` (no PII), per-admin limit 10 opens / hour. Also refused: blocked,
  erased or erasure-pending user, an admin account, a new email that already belongs to any account or to another
  open recovery, a new email equal to the current one.
- **Approve:** a second admin (CHECK + guard) → `hold_until` set; the old address gets `account-recovery-notice`
  (cancel link `/account/recovery/cancel?t=…`, `changesAt` = hold_until) through the outbox in the same transaction.
- **Cancel:** admin (owner/support) at any time before completion, or the link: the public page shows a button; POST
  with the token (constant-time hash compare, rate-limited per IP), valid until completion; GET never mutates (mail
  scanners). Audit `customer.recovery_cancel`.
- **Complete:** `scheduled:account-recovery` (every 15 min, worker) takes approved rows past `hold_until`, re-checks
  the new email is still free (else `failed`, audited, admin notice), then in one transaction: `users.email` = new,
  `email_verified = false`, Google `accounts` links deleted (the lost Google account can't sign in any more), sessions
  deleted, magic-link `verifications` for the old address deleted, emails `account-email-changed` to the old and the
  new address (new template), audit `customer.recovery_complete`. Sign-in afterwards is by magic link to the new email.

## 5. Data requests: DSAR export (step C)
- Table `data_requests` (id, user_id, kind `export | deletion`, source `admin | self`, requested_by, requested_at,
  due_at = requested_at + 1 calendar month, status, finished_at, file_key, link_expires_at, downloaded_at, swept_at,
  failure). Partial unique index: one open request per (user, kind) → "requested twice" returns the existing row (same
  due date). Admin owner/support SELECT + INSERT through RLS; status columns written only by the worker (guard).
- Job `dsar:export` (queue `exports`, worker role, `defineJob`): collects every category from a **schema-driven
  registry** `DSAR_SOURCES` (category, table, select by user/membership ids, columns). A test reads
  `information_schema` for every column that holds a user or membership id (`user_id`, `*_user_id`, `membership_id`,
  `subject`-style) and fails unless that table is in `DSAR_SOURCES` or in `DSAR_EXCLUDED` with a reason (credentials,
  TOTP secrets, tokens). Categories present now: profile, memberships (+ consents and opt-in history), ledger,
  requests (incl. reject preset + shop note), receipts (+ their PDFs), receipt photos (files), rewards, redemptions,
  notifications (C-90), devices (sessions: created, expires, user agent, IP), fraud flags (closed flags only: open
  ones are withheld under the crime-prevention exemption, DPA 2018 Sch 2 para 2; DECISIONS), shop notes about the
  customer (C-115) and the reveal log of their number (C-115), data requests, recoveries. Claims, feedback,
  listings, push subscriptions arrive later and join the registry in their task.
- Output: one zip (`fflate`, new small dependency, DECISIONS) with `data.json` and one CSV per category (the P2-03
  CSV writer, formula-injection escaping), files under `files/`. Stored at `dsar/<userId>/<requestId>.zip` in the
  private bucket. Size cap 200 MB (fail → `failed`, ops alert).
- Delivery: email `data-export-ready` (link to `/me/privacy/export/<id>`, expiry 7 days) + an in-app notification.
  Download route: signed-in customer whose user id matches, status ready, before expiry → short-lived signed URL;
  else refused. Audit `customer.export_download`. Sweep: files deleted 7 days after ready (hourly sweep extended).
- A user with no memberships gets a valid export of mostly empty files.

## 6. Erasure (step E) — one routine for admin, self-service and `/delete-account` (P5-01)
- `eraseCustomer(userId, { requestId, actor })` (service, runs in the worker job `customer:erase`; the admin's "Erase
  now" queues it after step-up). Refused: sole active owner of a shop that isn't closed → "Transfer ownership or
  close the shop first" (C-122: decided here, checked before the cascade so the last-owner trigger never fires);
  admin account; already erased (idempotent no-op).
- One transaction: capture the address, write the `deletion-confirmed` email to the outbox; `users`: name "Former
  member", email `erased+<id>@erased.invalid`, image null, `email_verified` false, `erased_at`; `customer_profiles`:
  name "Former member", phone ciphertext/key id/blind index null, birthday null, `age_declared_at` and adult flags
  cleared (C-57: the profile is no longer complete, the next join asks again), `erased_at`; delete `accounts`,
  `two_factors`, `passkeys`, `sessions`, `verifications` for the address; delete `member_notes` (C-115); void live
  `redemption_codes` (new void reason `erased`); cancel open `point_requests`; remove non-owner `shop_staff` rows;
  scrub the address from `staff_invites` and pending `outbox` rows addressed to it (except the confirmation);
  mark the deletion request `completed`; audit `customer.erase` (counts only). `marketing_consents` stay
  (evidence, pseudonymous by user id, COMPLIANCE §3). Ledger, rewards, receipts, memberships, audit rows: untouched.
- After commit: delete the user's DSAR files and receipt photos from storage (idempotent, retried by the job).
- `shop_member_cards` (0030) returns no card for an erased user (C-104); everywhere else erased already reads as
  "Former member" (0040).
- Proof: an integration test seeds a customer with every category, erases, then scans **every text/jsonb column of
  every table** for the email, phone (E.164 and national), name and birthday string → zero hits; ledger rows and
  per-shop totals identical before/after.

## 7. Retention purge (step F)
- `scheduled:retention` daily 04:15 Europe/London, worker, a registry `RETENTION_RULES` (category, period, run).
  Each rule deletes in keyset batches of 1 000 until done or the run's 10-minute budget ends (the next run resumes;
  interruption is safe because each batch is its own transaction). One audit row per category with the count
  (`retention.purge`). Runtime alarm: heartbeat + ops alert when a run fails or hits the budget twice in a row.
  Never touches the ledger, rewards or receipts (test).
- Rules now: magic-link `verifications` 24 h after expiry; `sessions` 30 days after expiry; `notifications` whole
  partitions past 12 months (C-90: `drop_notifications_partitions_before()` SECURITY DEFINER owned by
  `moz_partitions`, no table-name input, fixed 12-month floor, worker EXECUTE only); rejected / expired / cancelled
  `point_requests` 24 months after deciding; `points_expiry_warnings` 24 months; `phone_reveals` 12 months (C-116);
  `fraud_flags` 24 months after `closed_at` (new column, set by a trigger when the status leaves `open`; C-103);
  rejected `applications` + their notes 12 months after rejection (C-134, row added to COMPLIANCE §2.6); recoveries
  and finished data requests 24 months; receipt photos: already the uploads sweep (registry entry points to it);
  `audit_logs`: whole monthly partitions older than 2 years (below); inactive accounts: flagged
  (`customer_profiles.inactive_flagged_at`) after 24 months without sign-in or ledger entry, never deleted;
  a sign-in clears the flag.
- A coverage test maps every COMPLIANCE §2.6 row to a rule, an existing job, or "later task <id>" / "infrastructure".
- **`audit_logs` becomes partitioned by month** (ARCHITECTURE §4, SECURITY §7): migration renames the table, creates
  the partitioned one owned by `moz_partitions` (PK `(id, at)`), partitions from the oldest row's month to +2,
  copies rows, recreates indexes, the append-only guard and RLS, drops the old table. `ensure_audit_partitions` joins
  `scheduled:partitions-ensure`; `drop_audit_partitions_before()` (definer, 24-month floor). Release check proves it.

## 8. UI (step G)
`/admin/customers` (search, filters, results; empty states), `/admin/customers/[id]` (detail, block, recovery,
data requests, erase), `/admin/customers/requests` (data requests by due date, overdue first), public
`/account/recovery/cancel`, customer `/me/privacy/export/[id]` (download). Screenshots 320/1440.

## 9. Tests
- Unit: search-kind detection, due date (+1 month, month-end), recovery transitions, retention cutoffs.
- Integration: block (session refused, sessions gone, C-135); recovery (one admin, same admin, before 72 h, cancel
  link, new email taken at open and at completion, generic refusal + audit); export (schema-driven coverage, every
  category, no memberships, expired link refused, other user refused); erasure (PII scan, ledger unchanged, feedback
  n/a yet, codes voided, requests cancelled, sole owner blocked, twice → one request, C-57, C-104, C-115, C-122);
  purge (period − 1 day kept / + 1 day removed per category, interrupted run resumes, ledger untouched, C-90, C-103,
  C-116, C-134); audit partition conversion (rows kept, append-only, drop floor).
- Authz matrix: every new action and route × anonymous, customer, staff, owner, each admin role, view-as.
- E2E: admin search → detail → block → the customer's sign-in refused; recovery two admins; screenshots.

## 10. Steps
A plan + design check · B schema (users block/erase columns, `data_requests`, `account_recoveries`, fraud `closed_at`)
+ lookup + detail + block · C DSAR export · D recovery · E erasure · F retention + audit partitioning · G UI ·
gate:task, security review of the diff, land.
