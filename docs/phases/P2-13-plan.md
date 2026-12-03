# P2-13 plan: admin customers (lookup, block, recovery, DSAR export, erasure, retention purge)

_Written 3 Dec 2026 (step A, lane B); revised the same day after the `security-reviewer` design check (0 BLOCK,
5 HIGH, 10 MEDIUM, 9 LOW, all folded in below; numbers in brackets). Brief: `docs/phases/P2.md` P2-13. Carried in:
C-57, C-90, C-103, C-104, C-115, C-116, C-122, C-134, C-135; FOLLOWUPS `[P2-13]` lines (§10)._

## 1. Who may do what (deny by default; authz matrix rows for every action and route)
| Action | Who |
|---|---|
| Lookup, customer detail (audited `adminRead`) | admin owner, support |
| Block, unblock (reason 10–500 chars) | admin owner, support |
| Recovery: open, cancel | admin owner, support |
| Recovery: approve (different admin; step-up `customer-recovery` bound to the recovery id [7]) | admin owner, support |
| Data export request, deletion request (open) | admin owner, support |
| Erase now (an open deletion request [21] + step-up `customer-erase` bound to the user + type the member ID) | admin owner |
| Data requests list (due dates), recoveries list | admin owner, support |
| DSAR download | the customer only: own session, or the emailed token [10]; never an admin |
| Recovery cancel | the old-email link token (public page, POST); the signed-in customer (own) [8] |
| Recovery confirm of the new email | the new-email link token (public page, POST) [3] |
Moderator, finance, other customers, shop staff, anonymous, view-as sessions: FORBIDDEN. The guards set every
`*_by` column from `app.user_id`, never from the client [7, 23].

## 2. Lookup and detail (step B)
- One search box, kind by shape (`customerSearchKind`, done): member ID (also searched as a name when it spells
  one), email (exact, lower-cased), UK mobile (`parseUkMobile` → blind index), else name (escaped ILIKE on the trigram
  index, ≥ 2 chars). 20 results, keyset by (full_name, user_id).
- Audit `customer.search`: kind, result count and the returned user ids (pseudonymous), never the query [14].
  Per-admin limit 60 / 10 min; the limiter fails closed (Redis down → refused) and refusals are audited [14].
- Filters: blocked, erased, inactive (flagged at 24 months), open data request, open recovery.
- Detail (audited `customer.view`): name, email, masked phone, member ID, birthday month, created, last active,
  memberships (shop, tier, balance), state (active / blocked / erasure pending / erased), data requests, recoveries,
  the last 20 audit rows about them. Erased rows show "Former member" and no PII.

## 3. Block / unblock (step B)
- Table `account_blocks` (id, user_id, blocked_at, blocked_by, reason, unblocked_at, unblocked_by, unblock_reason) +
  `users.blocked_at` (the fast check). The reason lives only here, never in audit meta (audit: block id, reason
  length) [9]; erasure nulls the reasons. One open block per user (partial unique index).
- `admin_block_user(p_user, p_reason)` / `admin_unblock_user(p_user, p_reason)`: SECURITY DEFINER owned by a NOLOGIN
  role with only the grants they need (the web role has no access to `sessions`), checks `app_admin_role() IN
  ('owner','support')`, refuses an admin account, compare-and-set (0 rows → CONFLICT), deletes the user's sessions.
- `session.create.before` (auth.ts) refuses a blocked or erased user: "This account is blocked. Contact support at
  <address>." No session row. SSE streams die with the session (stream-session check).
- **Loyalty while blocked [22] (DECISIONS):** the member lookups (`shop_member_cards`, member-ID / QR lookup
  definers) don't return a blocked member, so no award, redeem or approval can start; live codes stay valid until
  their 5-minute expiry (or are voided on erasure). Tested.
- C-135: `staff_invite_accept` refuses a blocked, erased or erasure-pending account.

## 4. Account recovery (step D)
- Table `account_recoveries` (id, user_id, new_email, new_email_key (HMAC email key), confirm_token_hash,
  new_email_confirmed_at, opened_by, opened_at, approved_by, approved_at, hold_until, cancel_token_hash,
  cancelled_at, cancelled_by, cancel_source `admin | old_email | customer | erasure | system`, completed_at, failure,
  status `open | approved | cancelled | completed | failed`). CHECK `approved_by <> opened_by`; partial unique indexes
  on `user_id` and on `new_email_key` WHERE status IN (open, approved) [7]. Tokens: 32 random bytes, stored as
  SHA-256, compared in constant time.
- **Guard trigger:** only open→approved (sets `approved_by` from `app.user_id`, `hold_until = now() + 72 h`; refused
  unless the new email is confirmed), open|approved→cancelled, approved→completed|failed by the worker only when
  `now() >= hold_until`. A terminal row keeps `new_email_key` and a masked form only: the worker nulls `new_email`
  when the row ends, and erasure nulls it too [2]. DELETE only by the worker, only past 24 months [20].
- **Who can be recovered [8]:** customers only. Refused at open, approve and completion: any admin or `shop_staff`
  row (privileged accounts use password reset / Team), blocked, erased or erasure-pending, a new email that belongs
  to any account or another open recovery, or equals the current one.
- **Open:** the admin types member ID, last shop visited (shop search), phone, new email. All three proofs are
  checked together (member ID → user; phone blind index = profile's; shop = shop of the member's latest ledger
  entry). Any mismatch → one generic "Those details don't match a member", audit `customer.recovery_refused` (no
  PII), per-admin limit 10 / hour (fails closed). On success a confirmation link goes to the **new** address [3]
  (single use, 72 h); approval waits for it.
- **Approve [7]:** a second admin, step-up bound to the recovery id; both admins' `admin_members` rows older than
  7 days, and neither invited the other in the last 30 days. Same transaction: the old address gets
  `account-recovery-notice` (cancel link, `changesAt`), the customer an in-app notice with a Cancel button in Me
  (push from P3) [8], every admin owner an in-app alert [7]. Audit `customer.recovery_approve`.
- **Cancel:** an admin; the old-email link (public page `/account/recovery/cancel`: GET shows a neutral page that
  reveals neither validity nor account; POST with `Origin` check and per-IP limit; the token is redacted from
  request logs and Sentry [16]); the signed-in customer. Audit `customer.recovery_cancel` with the source.
- **Complete:** `scheduled:account-recovery` (every 15 min, worker) takes approved rows past `hold_until`, re-checks
  everything in "who can be recovered", then in one transaction: `users.email` = new, `email_verified = false`
  (first sign-in by magic link verifies it; Google with the new address works after that — shown on the
  completion notice [24]), Google `accounts` links deleted, sessions deleted, magic-link `verifications` whose
  `value` JSON names the old address deleted (Better Auth keeps the email in `value`) [4], email
  `account-email-changed` to the old address (new address masked [17]) and the new one, admin owners alerted,
  audit `customer.recovery_complete`. Failure → `failed`, audited, admin alert.

## 5. Data requests: DSAR export (step C)
- Table `data_requests` (id, user_id, kind `export | deletion`, source `admin | self | retention`, requested_by (set
  from `app.user_id` [23]), requested_at, due_at = +1 calendar month (`dataRequestDueAt`, done), status, finished_at,
  file_key, link_token_hash, link_expires_at, download_count, swept_at, failure). Partial unique index: one open
  request per (user, kind) → a second request returns the first (same due date). Status columns: worker only (guard).
- Job `dsar:export` (queue `exports`, worker): a registry `DSAR_SOURCES` (category, table, query, columns). **The
  coverage test lists every base table** in `information_schema` (partitions folded into their parent) and fails
  unless it is in `DSAR_SOURCES` or `DSAR_EXCLUDED` with a reason [5]. A column ban (`token`, `secret`, `password`,
  `*_hash`, `*_enc`, `*_key_id`, `file_key`, `access_token`, `refresh_token`, `id_token`, `backup_codes`) is checked
  against every source's columns; the phone is exported decrypted [5].
- Categories now: profile, memberships (+ consents and opt-in history), ledger, requests (incl. reject preset + shop
  note), receipts (+ PDFs), receipt photos (files), rewards, redemptions, notifications (C-90), devices (sessions:
  created, expires, user agent, IP), fraud flags (closed only; open ones withheld under DPA 2018 Sch 2 para 2,
  DECISIONS), shop notes about them and the reveal log of their number (C-115), data requests, recoveries.
  **Other people's data is redacted [6]:** notes and reveals show the shop's name and the author's role, not who;
  fraud-flag `details` keep only the rule's own numbers, other user/membership ids stripped (test). Claims, feedback,
  listings, push subscriptions join the registry in their tasks.
- Output: one zip (`fflate`, new small dependency, DECISIONS) with `data.json` + one CSV per category (the P2-03
  writer, formula-escaped) + `files/`. Private bucket `dsar/<userId>/<requestId>.zip`; cap 200 MB (→ failed + alert).
- Delivery [10]: email `data-export-ready` with a link carrying a token (hashed, 7 days, at most 5 downloads, used by
  POST with `Origin` check, so a blocked customer can still exercise the right of access) + an in-app notice; the
  signed-in customer can also download from Me. Each download audited. Files deleted 7 days after ready (sweep).
- **Race with erasure [11]:** erasure cancels open export requests and deletes their files; the job re-checks
  `erased_at` after upload and deletes its own file if set.
- A user with no memberships gets a valid, mostly empty export.

## 6. Erasure (step E) — one routine for admin, self-service and `/delete-account` (P5-01)
- `eraseCustomer(userId, { requestId, actor })`, worker job `customer:erase` (the admin's "Erase now" queues it
  after the step-up). Refused: an admin account; the sole active owner of a shop that isn't closed → "Transfer
  ownership or close the shop first" (C-122), checked with the shop's owner rows locked `FOR UPDATE` so it can't race
  a transfer [12]. Already erased → no-op.
- One transaction: write the `deletion-confirmed` email (outbox, marked redact-on-send); `users`: name "Former
  member", email `erased+<id>@erased.invalid`, image null, unverified, `erased_at`; `customer_profiles`: name "Former
  member", phone ciphertext / key id / blind index null, birthday null, age and adult flags cleared (C-57), `erased_at`;
  delete `accounts`, `two_factors`, `passkeys`, `sessions`, `verifications` whose `value` names the address [4];
  delete `member_notes` (C-115); null the block reasons [9]; void live `redemption_codes` (void reason `erased`);
  cancel open `point_requests`, open exports [11] and recoveries [2] (`new_email` nulled); remove every `shop_staff`
  row of theirs except a closed shop's sole owner [12]; delete their own `notifications`; mark the deletion
  request `completed`; audit `customer.erase` (counts only).
- **Rows that hold the address elsewhere [4]:** outbox rows of any status and `failed_jobs` payloads naming it are
  redacted (the confirmation's payload is redacted by the relay right after it is sent); `staff_invites` addresses
  scrubbed; staff notifications whose payload names the customer redacted (or shown to hold ids only). **Kept, with
  a reason in the PII scan's allowlist (DECISIONS):** an approved shop `application` and invoices (B2B contract and
  6-year accounting record), `marketing_consents` (evidence, COMPLIANCE §3, pseudonymous by user id).
- After commit: the user's DSAR files and receipt photos deleted from storage (idempotent, retried).
- `shop_member_cards` (0030) returns no card for an erased user (C-104).
- **Proof:** an integration test seeds a customer in every category, erases, runs the relay, then scans every
  text / jsonb / array column of every table and partition for the email, phone (E.164 and national), name and
  birthday, and every blind-index / key column for the user's phone blind index and email key → zero hits outside the
  allowlist; ledger rows and per-shop totals identical before and after.

## 7. Retention purge (step F)
- `scheduled:retention` daily 04:15 Europe/London, worker, registry `RETENTION_RULES` (category, period, run). Keyset
  batches of 1 000, each its own transaction, a 10-minute run budget (the next run resumes). One audit row per category
  with the count. Heartbeat + ops alert when a run fails or hits the budget twice running. Never touches ledger,
  rewards or receipts (test). Guards on purged tables allow DELETE to the worker only past the cutoff [20].
- Rules now: magic-link `verifications` 24 h after expiry; `sessions` 30 days after expiry; device signals: session
  `ip_address` / `user_agent` nulled after 90 days [18]; `notifications` whole partitions (C-90); rejected / expired /
  cancelled `point_requests` 24 months after deciding; `points_expiry_warnings` 24 months; `phone_reveals` 12 months
  (C-116); `fraud_flags` 24 months after `closed_at` (new column, set by trigger when the status leaves `open`;
  C-103); rejected `applications` + notes 12 months after rejection (C-134); recoveries and finished data requests 24
  months; receipt photos: the existing uploads sweep (+ terminal `uploads` rows after 30 days); `audit_logs` whole
  partitions past 2 years; inactive accounts flagged (`customer_profiles.inactive_flagged_at`) after 24 months with no
  sign-in or ledger entry, listed for admin review (the admin may open a deletion request, source `retention`); a
  sign-in clears the flag. COMPLIANCE §2.6 gains rows for rejected applications, recoveries / data requests and
  cancelled requests / expiry warnings; the "notice, then erasure" step for inactive accounts is admin-led (DECISIONS).
- Partition drops [19]: whole months only, found through `pg_inherits` and their bounds (never by name), floor
  "upper bound ≤ date_trunc('month', now() − N months)", never a DEFAULT partition; definers owned by
  `moz_partitions`, no table-name input, worker EXECUTE only. ±1-day boundary tests apply to row rules.
- A coverage test maps every COMPLIANCE §2.6 row to a rule, an existing job, or "later task <id>" / "infrastructure".
- **`audit_logs` becomes partitioned by month [1]** (ARCHITECTURE §4): one transaction with `lock_timeout`: rename,
  create the partitioned table owned by `moz_partitions` (PK `(id, at)`), partitions from the oldest row's month to
  +2, copy, indexes, drop the old table. Exactly as 0027: `ensure_audit_partitions` revokes ALL on each partition from
  PUBLIC, moz_app, moz_auth, moz_worker and turns on ENABLE + FORCE RLS; the parent's grants (INSERT for moz_app,
  moz_auth, moz_worker; no UPDATE/DELETE/TRUNCATE) and policies are recreated; the append-only row trigger is on the
  parent (cloned to partitions) and a TRUNCATE trigger is added to each partition. `scheduled:partitions-ensure` keeps
  ≥ 2 future months and alerts below that (no DEFAULT partition, so a missing month would fail every audited
  action). The release check proves the guards fire on a child partition.
- **Drop vs the SECURITY §12 hash chain and hourly export [13]:** neither exists yet (P5-07). No audit partition
  reaches 24 months before Nov 2028; the drop rule ships, and a CARRIED row to P5-07 makes it wait for the export
  watermark to pass the partition and keep an anchor hash.

## 8. UI (step G)
`/admin/customers` (search, filters, results, empty states), `/admin/customers/[id]` (detail, block, recovery, data
requests, erase), `/admin/customers/requests` (data requests by due date, overdue first), public
`/account/recovery/cancel` and `/account/recovery/confirm`, the DSAR download page, Me's recovery notice with Cancel.
Screenshots 320/1440 (customer pages also 390).

## 9. Tests
- Unit: search kind, due date, recovery transitions (done); retention cutoffs; DSAR redaction.
- Integration: block (sign-in refused, sessions gone, lookups refuse, C-135); recovery (one admin, same admin, admin
  accounts younger than 7 days, unconfirmed new email, before 72 h, each cancel path, new email taken at open /
  approve / completion, staff account refused, generic refusal + audit, terminal row keeps no address); export (all-
  table coverage, column ban, redaction, every category, no memberships, expired / overused token, other user,
  erasure race); erasure (PII scan after relay, ledger unchanged, codes voided, requests cancelled, sole owner refused,
  co-owner rows removed, twice → one request, C-57, C-104, C-115, C-122); purge (±1 day per row rule, partition floor,
  interrupted run resumes, ledger untouched, C-90, C-103, C-116, C-134); audit partitions (rows kept, append-only on a
  child, no moz_app access to a child, future-month alert).
- Authz matrix: every new action and route × anonymous, customer, staff, owner, each admin role, view-as.
- E2E: admin search → detail → block → that customer's sign-in refused; recovery with two admins; screenshots.

## 10. FOLLOWUPS folded in [15]
`exports/<shopId>/` added to the shop archive prefixes; a shop CSV naming an erased customer lives at most 24 h (the
sweep; DECISIONS) · the demo seed's identity inserts move into a definer that accepts only the demo users, and 0050's
worker INSERT on `accounts` / `two_factors` is revoked · `/join` answers `received` for a repeat application too ·
`redemption_codes.membership_id` FK decided with erasure (codes are voided, never deleted: add the FK) · cancelled
requests / expiry warnings retention (§7) · receipt photos in DSAR and erasure (§5, §6) · consents kept (§6).

## 11. Steps
A plan + design check · B schema (blocks, `data_requests`, `account_recoveries`, fraud `closed_at`, `erased_at`) +
lookup + detail + block · C DSAR export · D recovery · E erasure · F retention + audit partitioning · G UI ·
H FOLLOWUPS (§10) · gate:task, security review of the diff, land.
