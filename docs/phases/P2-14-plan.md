# P2-14 plan: admin QR & NFC batches

_Written 3 Dec 2026 (step A). Decision record: DECISIONS 3 Dec "P2-14 design". Brief: `docs/phases/P2.md` P2-14 (+ C-129)._

## 1. Tag IDs and the tag URL (step A)
- Every `nfc_tags` row gets a **public ID**: 20 lower-case hex characters (80 random bits; `crypto.randomBytes(10)`
  in the app, `left(md5(gen_random_uuid()::text), 20)` as the column default and the backfill). Unique index,
  format CHECK. The hardware UID (`tag_uid`) becomes optional: a batch tag has none until someone records it;
  activation still records one when given.
- **Tag URL** `/t/<publicId>`: the page resolves the tag with `resolve_nfc_tag(text)` (SECURITY DEFINER, owner
  moz_rls, EXECUTE for moz_app) → the shop's code, then 307 to `/s/<code>?src=nfc`. A replaced tag resolves too
  (a tag never changes shop; replaced tags point one hop at the current one, 0015 trigger), so any old sticker
  lands on the shop, and `src=nfc` stamps the shop's arrival date as before (P2-06). Unknown or malformed ID →
  the normal 404 page (no shop hint). Suspended/closed shops: `/s/<code>` shows its state page.
- The proxy counts `/t/<id>` against the same per-IP shop-lookup limit as `/s/<code>` (lock `src/proxy.ts`).
- The tag URL is what a batch sheet's QR encodes and what the NFC sticker is programmed with. Existing tags keep
  working with the shop URL they carry; they get a public ID too.

## 2. Lifecycle (step A)
- `nfc_tag_status` gains `generated` and `shipped` (before `active`): `generated → shipped → active`, then the
  P2-06 replacement path `active → replacement_requested → replacement_sent → replaced`. New enum values are
  committed by the migration but **never used as literals in DDL** in the same migrate run (all pending
  migrations share one transaction; PG refuses an uncommitted enum value: KNOWN_ISSUES).
- The shop's kit page lists only in-service tags (`active`, `replacement_requested`, `replacement_sent`);
  `record_nfc_arrival` stamps the same set.

## 3. Batches (step B)
- `nfc_tag_batches`: id, `shop_ids uuid[]` (1–100, distinct), `tags_per_shop` (1–50), total ≤ 500, status
  `generating | ready`, `sheet_key`, created_by/at, ready_at. Tags carry `batch_id`.
- Action `createTagBatch` (admin owner/support): validates shop codes (unknown, duplicate, closed or pending →
  VALIDATION naming them), inserts the batch row + outbox `pdf:tag-batch` + audit in one transaction.
- Job `pdf:tag-batch` (tenant, the admin): one transaction locks the batch and inserts all its tags (skipped when
  they already exist: a retry), so a batch is never half-written; then renders the sheet (A4, 3 × 4 cells: QR of
  the tag URL, ID grouped in fours, shop name + code) to `tag-sheets/<batchId>.pdf` and marks it `ready`. A
  failure before the commit leaves no tags; after it, a retry renders from the stored rows (same key).
- Download `/api/admin/tag-batches/[id]/sheet`: admin owner/support, 303 to a 60 s presigned GET.
- Mark shipped / active per batch (optionally one shop of it): `generated → shipped`, `generated|shipped → active`,
  only rows in the expected state move; audited with counts.

## 4. Replacement requests (step C, C-129)
- `admin_tasks.replacement_tag_id` (same shop, a `generated`/`shipped` tag; guard trigger allows an admin to set it
  once on an open task).
- **Mark sent** (task, spare tag of that shop): new tag → `shipped`, old tag → `replacement_sent`, task keeps open
  with `replacement_tag_id`. **Mark replaced**: new tag → `active`, old tag → `replaced` (+ re-point, one hop),
  task `done` (closed_by = admin). **Cancel**: old tag → `active`, task `cancelled`; a linked spare stays the
  shop's spare. All audited, one transaction each, compare-and-set on the states.

## 5. Page (step C)
`/admin/qr-nfc` (owner/support; nav already): Replacement requests (shop, tag, requested by/at, actions) · New
batch (shop codes, tags per shop) · Batches (date, by, shops, tags, status, sheet, mark shipped/active).
Screenshots 320/1440.

## 6. Tests
Unit: public ID format, sheet layout maths, code-list parsing. Integration: resolve/redirect incl. replaced chain
and unknown; uniqueness; batch atomicity (failure mid-insert → no rows; retry); 500-tag batch in one run;
C-129 transitions + concurrency; audits. Sheet render + decode (`tests/support/pdf-render.ts`). Authz matrix for
every action and the download route. E2E: batch → sheet link, replacement flow, `/t/<id>` → shop.
