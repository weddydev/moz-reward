# P2-09 design (for the security-reviewer design check)

_Security design check 2 Dec 2026: amended by DECISIONS 2 Dec "P2-09 design" (2 HIGH, 7 MEDIUM, 4 LOW). Where the two differ, the DECISIONS entry wins._

Task brief: docs/phases/P2.md "P2-09 · Applications, activation, payments, invoices". Builds on P2-08 (applications table, migration 0052), P2-04 (staff_invites, C-07 invite-bound enrolment), P2-06 (registerNfcTag admin write), P1-05 (loyalty TEMPLATES), P1-12 (gapless receipt counter, pdfkit receipt job, private bucket), P2-11 (email templates application-rejected / shop-activated / invoice-issued).

## Roles (admin_role: owner, support, moderator, finance)
- Read Applications list/detail + notes: owner, support, finance. Moderator: no (applications hold PII: owner name, email, phone, address).
- Add a note: owner, support, finance.
- Reject (with reason, email): owner, support.
- Activate (records a payment) and record renewal payment: owner, finance only (brief: "only Admin Owner/Finance can record payments").
- Plans & payments page, invoice download: owner, finance.
- Shop owner (shop scope, role owner) downloads its own shop's invoices (the invoice-issued email links there).
- Every new action/route gets authz matrix entries (tests/authz).
- Open question for review: TOTP step-up (src/server/auth/step-up.ts, as owner invites use) on activate + renewal? Admins already sign in with TOTP and pass the admin IP allowlist (C-24).

## Data (migration 0053, all RLS, moz_app via admin scope)
- `applications`: add columns `reviewed_by`, `reviewed_at`, `rejection_reason`, `shop_id`. Admin SELECT policy (owner/support/finance); column-level UPDATE grant only on (status, reviewed_by, reviewed_at, rejection_reason, shop_id, updated_at); UPDATE policy USING status='pending' (a decided row can't be changed again). CHECK: rejected ⇔ reason set; approved ⇔ shop_id set.
- `application_notes` (id, application_id, author_id, body ≤ 2000, created_at): admin INSERT/SELECT (owner/support/finance), append-only (no UPDATE/DELETE grants).
- `plans` (shop_id PK, type monthly|lifetime, starts_on date, expires_on date NULL; CHECK lifetime ⇔ expires_on NULL, expires_on > starts_on). Admin INSERT/SELECT/UPDATE(expires_on) owner/finance; own-shop SELECT for the shop (P2-10 needs it).
- `payments` (id, shop_id, amount_pence 1..10_000_000, method bank_transfer|card|cash|other, reference ≤ 80, paid_on date, period_start, period_end NULL, recorded_by, created_at): INSERT/SELECT owner/finance; append-only (no UPDATE/DELETE grants + trigger).
- `invoices` (id, number text unique, seq bigint unique, shop_id, payment_id unique, issued_on, supply_date, description, total_pence, net_pence, vat_pence NULL, vat_rate_bps NULL, supplier jsonb snapshot {name, address, companyNumber, vatNumber?}, customer jsonb snapshot {legalName, address}, pdf_key NULL, pdf_ready_at NULL, emailed_at NULL). Legal columns immutable (trigger); only pdf_key/pdf_ready_at/emailed_at updatable (column grant), by the producing scope in the worker. SELECT owner/finance + own shop's owner.
- `invoice_counter` single row (id = 1, last bigint): `UPDATE … SET last = last + 1 RETURNING last` inside the activation/renewal transaction. The row lock serialises concurrent issuers; a rollback rolls the counter back → gap-free (same pattern as shop_receipt_counters, P1-12). Number = `MOZ-` + 6-digit zero-padded seq.
- Supplier legal fields: content_settings key `invoice_supplier` {name, address, companyNumber, vatRegistered, vatNumber, vatRateBps}, Zod-validated on read; seeded; missing/invalid → activation refused ("Set the invoice details first"). Snapshotted onto the invoice row at issue (legal document never changes later).
- VAT: the recorded amount is the total paid. Registered: net = round(total × 10000 / (10000 + rate)), vat = total − net, lines shown; not registered: no VAT lines at all.
- FOLLOWUPS: `ALTER TABLE outbox VALIDATE CONSTRAINT outbox_scope_kind` in this migration.

## Activation: one transaction under the admin scope (`activateApplication`)
Input (Zod, strict): applicationId, plan type, starts_on (≤ today + 30 d, ≥ today − 30 d), expires_on (monthly: > starts_on, ≤ starts_on + 13 months; lifetime: none), payment {amountPence, method, reference, paidOn ≤ today Europe/London}, loyalty template key (TEMPLATES), NFC tag UID (typed from the physical tag; normaliseTagUid).
1. `UPDATE applications SET status='approved', reviewed_by, reviewed_at WHERE id=$1 AND status='pending' RETURNING payload, email` — row lock; a second or concurrent activation (or activation after reject) gets 0 rows → "This application has already been handled", nothing else written.
2. Insert shop (status active) with generateShopCode(): `ON CONFLICT (shop_code) DO NOTHING RETURNING id`, retry ≤ 5 (no aborted tx); slug from the name + collision suffix the same way.
3. registerNfcTag (unique UID; collision → validation error, tx rolls back).
4. Loyalty programme version 1 from the chosen template (existing insert, admin-scope policy for this insert only).
5. plans row; 6. payments row (period_start = starts_on, period_end = expires_on); 7. invoice (counter, snapshots); 8. staff_invites owner row for the application email (token hash only; expires as P2-04).
9. Outbox: `pdf:invoice {invoiceId}`; `email:shop-activated {inviteId}` — the job mints a fresh invite token when it sends (as the P2-11 queued staff-invite sender), so no raw token is ever stored in the outbox. 10. Audit rows (application.activate, payment.record, invoice.issue) with ids/amounts, no PII.
Commit. Any failure → nothing written, no outbox rows → no emails. Tested by forcing a failure mid-way (duplicate NFC UID after shop/plan/payment inserts) and asserting zero rows in every table + zero outbox rows + counter unchanged.
- Existing account with the applicant's email: the invite flow is the P2-04 one (email-bound, C-07 enrolment, staff gate: password + TOTP). Open question: an existing *customer* account with that email accepting an owner invite.

## Reject (`rejectApplication`): reason 10–500 chars; `UPDATE … WHERE status='pending'` (activated → refused); outbox `email:application-rejected {applicationId}`; audit.

## Renewal (`recordRenewal`): owner/finance; monthly plans only (lifetime refused); shop not closed; months 1–12; new expires_on = max(today London, old expires_on) + months (calendar, day clamped) — DECISIONS; payment + invoice + plan update + outbox `pdf:invoice` + audit in one tx; paid_on in the future refused.

## Invoice PDF job (`pdf:invoice`, tenant job, admin producer)
Worker rebuilds the admin scope (re-checked active admin, owner/finance), reads the invoice, renders with pdfkit (receipt-pdf pattern), puts it at private bucket key `invoices/<shopId>/<invoiceId>.pdf` (overwrite on retry), sets pdf_key/pdf_ready_at; then, once (`emailed_at IS NULL` guard in the same UPDATE), queues `email:invoice-issued {invoiceId}` to the shop owner email. Failure → BullMQ retries / DLQ; the row and number are never changed.

## Downloads
- Admin: route `/api/admin/invoices/[id]` (owner/finance) → presigned GET (60 s, Content-Disposition attachment), audited.
- Shop owner: route `/api/shops/[shopId]/invoices/[id]` (shop scope, owner role, invoice.shop_id = scope shop) → presigned GET; the invoice-issued email links here (sign-in first).

## Limits
Rate limits (fail closed): activate 10/min/admin, reject 20/min, renewal 10/min, note 30/min, downloads 30/min.

## UI
/admin/applications (list: filter pending/approved/rejected, keyset paging), /admin/applications/[id] (screen 20: details card, notes, activation panel, checklist, sticky actions), /admin/plans (list, filter by plan/state, renewal panel, invoice download). Screenshots 320/1440.
