# P3-04 plan: offers model, creation, banner builder, Daily Drop rules

_Written 4 Dec 2026 (step A). Decision record: DECISIONS 4 Dec "P3-04 design". Brief: `docs/phases/P3.md` P3-04 (+ C-137)._

## 1. Schema (step B, one migration, next free number; `pnpm parallel:migrations` after a rebase)
- **`offers`**: id, shop_id (FK cascade), `kind offer_kind` (`shop | daily_drop`), `status offer_status`
  (`draft | live | ended | removed`; new types, so literals are safe in this migration's DDL), title, description,
  terms (nullable), banner_upload_id (FK uploads, nullable for drafts), starts_at / ends_at (timestamptz,
  nullable for drafts; `ends_at` is exclusive), `local_date date GENERATED ALWAYS AS (offer_local_date(starts_at))`,
  `audience offer_audience` (`all | members | segment`), audience_segment text, age_restricted bool, claims_per_customer
  int default 1, stock_limit int null, claimed_count int default 0 (P3-06 maintains it), notify bool default false,
  ended_at, removed_at/removed_reason (P3-06), created_by (FK users, set null), timestamps.
- **CHECKs (second wall to zod):** `char_length` title 1–60, description 1–300, terms ≤ 500 (code points: zod
  counts `[...s].length`, same as PG); claims_per_customer 1–10; stock_limit null or 1–10 000 and
  `stock_limit >= claimed_count`; non-draft ⇒ starts/ends/banner not null; `ends_at > starts_at` and
  `ends_at <= starts_at + 31 days` (loose; the exact 1–30 London-day rule is the service's, injected clock);
  daily_drop ⇒ `ends_at = offer_local_date_end(starts_at)` (next London midnight); `audience = 'segment'` ⇔
  `audience_segment IN ('lapsed','close','top','new')` (P2-03's `CUSTOMER_SEGMENTS` minus `all`; no rating segment).
- `offer_local_date(timestamptz)` / `offer_local_date_end(timestamptz)`: `LANGUAGE sql IMMUTABLE`, Europe/London,
  same pattern as 0034 `reward_expires_at` (a generated column needs an immutable expression).
- **Unique Drop per UK day:** `CREATE UNIQUE INDEX offers_daily_drop_day_uq ON offers (shop_id, local_date) WHERE
  kind = 'daily_drop' AND status <> 'draft'` (ended and removed still count). 23505 on it → `CONFLICT` "You've already
  posted today's Daily Drop. The next one can go up after midnight." Indexes: (shop_id, status, ends_at), banner_upload_id.
- **Guard trigger `offers_guard`** (BEFORE INSERT/UPDATE, plpgsql): insert only as `draft | live`; shop_id, kind,
  created_by fixed; transitions draft→live, live→ended, removed terminal and only from P3-06's admin path (shop
  roles can't set or clear it); ended terminal; once live: starts_at fixed after it passes, audience/segment fixed,
  age_restricted may only go false→true; banner must be the same shop's `purpose::text = 'offer_banner'` upload in
  `ready` (text compare: KI-201). Time-of-day rules (start not past, end not past) stay in the service, which owns
  the injected clock; the trigger holds only clock-free invariants.
- **`shop_staff.can_manage_offers bool NOT NULL DEFAULT false`** (`SET lock_timeout`; GRANT UPDATE to moz_app and
  the 0042 owner path like `can_reveal_phone`). Invites don't carry it (off until the owner turns it on).
- **Uploads:** `ALTER TYPE upload_purpose ADD VALUE 'offer_banner'`, never a literal in DDL in the same run
  (KI-201): policies and the 0047 attach guard compare `purpose::text`. Upload INSERT policy: owner any purpose;
  staff `receipt`, or `offer_banner` when `app_can_manage_offers()`. A banner may be shared by offers of its shop
  (Re-post); the existing abandoned/discardable sweeps clear unattached renders.
- **RLS:** ENABLE + FORCE. `offers_team_read` (SELECT, `shop_id = app_read_shop_id()`: team + admin view-as);
  `offers_manage` (INSERT/UPDATE, `shop_id = app_shop_id() AND app_can_manage_offers()`); DELETE drafts only, same
  condition. `app_can_manage_offers()`: SECURITY DEFINER (moz_rls), STABLE: active owner, or active staff with the
  flag. Column GRANT UPDATE excludes shop_id, kind, created_by, claimed_count, local_date. Public/feed reads and admin
  removal policies come with P3-05/P3-06. No customer data in `offers` (no DSAR entry; created_by is set null on erasure).

## 2. State machine and rules (step B, pure `src/lib/offers/`)
- `draft → live` (Publish) `→ ended` (End early: `status = ended`, `ended_at = ends_at = now`), `live|ended → removed`
  (P3-06 admin). Natural expiry is derived, not stored: `offerPhase(row, now)` = draft | scheduled (live, now <
  starts) | running | ended (stored ended or now ≥ ends_at) | removed. No sweep job.
- **Shop offer validity** (`validity.ts`): start = "now" (server clock) or an instant ≥ now; end ∈
  [`addLondonDays(start, 1)`, `addLondonDays(start, 30)`] (same London wall-clock time; 30 days across a DST change
  allowed, +1 min refused, < 1 day refused). Edits: end may move within that window but never ≤ now (use End early).
- **Daily Drop** (`daily-drop.ts`): starts at publish (`now`), `local_date = londonDate(now)`, ends at the next London
  midnight (shown "until 23:59"); a draft Drop takes its day when published. Ends_at can't be edited. **Re-post:**
  `repostSource(drops, now)` = the shop's Drop whose `local_date = yesterday` when today has none, else null (button
  hidden); it opens the form prefilled (`?from=<id>`, same banner upload), and publishing runs every rule again.
- **Edit of a live offer:** title, description, terms, banner, end (rules above), stock (≥ claimed_count),
  claims per customer (may only rise), age flag (only on). Kind, audience and a started start are locked. Changes to
  title/terms (and every field) are audited `offer.update` with before/after; the row id never changes, so P3-06's
  claim codes stay valid (asserted again by P3-06's "edited after claims" case).
- `notify` is stored but the switch is hidden and nothing sends until P3-08 (its capped announcement path).

## 3. Authz and plan wall (step B)
| Action | Who | Plan action (C-137) |
|---|---|---|
| `createOfferAction` (draft or publish), `updateOfferAction`, `publishOfferAction`, `deleteDraftAction` | owner; staff with `can_manage_offers` (read fresh from DB each call); others FORBIDDEN | `offer-create` (shop) / `daily-drop` (Drop) |
| `renderBannerAction`, `/api/uploads` issue for `offer_banner` | same | `offer-create` |
| `endOfferEarlyAction` | same | none: stopping an offer is allowed in every state (it never adds exposure) |
| Staff toggle "Can manage offers" (`updateStaffMemberAction`) | owner | `dashboard-edit` (existing); audited `staff.update` with from/to |
| Offers pages (read) | owner, staff (read-only without the flag), admin view-as (read-only) | none |
`assertPlanAllows` runs inside the action's transaction before any write; restricted/suspended/closed refused.
Another shop's offer id → NOT_FOUND (RLS + scoped repo). Customers and admin roles: no write. Every action and route
gets authz matrix rows incl. cross-shop; `check-authz-coverage` stays green.

## 4. Banner builder (step C)
- **Canvas:** 1600 × 900 (16:9). Every surface shows banners uncropped at 16:9 (P3-05 must keep it; noted there).
  **Safe area:** inset 96 px left/right, 90 px top/bottom (6 % / 10 %), plus each template's own text zone inside it.
- **6 templates** (`src/lib/offers/banner-templates.ts`): gold-styled vector backgrounds from DESIGN/Molten tokens
  (molten pour, vault dark, ingot stripes, crown, sparkle, ribbon) as SVG strings; each declares its text zone,
  vertical anchor, and 2–3 text colours that pass 4.5:1 on that zone (unit test computes contrast).
- **Overlay:** headline (1–60, prefilled from the title) + optional subtext (≤ 300), style (Fraunces display or
  Manrope ExtraBold headline; subtext Manrope Medium), align left/centre/right, colour from the template's list.
  Only characters the bundled fonts cover (zod; "The banner can't show ☕: use letters, numbers and punctuation").
- **Layout (pure, client-safe `banner-layout.ts`):** advance-width tables generated from `assets/fonts` by
  `scripts/banner-metrics.ts` (committed JSON; a test fails when it is stale), no kerning in layout or render.
  Auto-fit: headline 112 → 56 px in 4 px steps, ≤ 2 lines; subtext 44 → 28 px, ≤ 3 lines; still too long at the
  minimum → the last line ends in "…". Result: lines with x/y/size and the text box, always inside the zone.
- **Render (server):** worker job `image:offer-banner` (tenant) in the existing image thread (timeout, heap caps):
  template SVG + glyph outlines from fontkit (direct dependency, the version pdfkit already uses; no system fonts) →
  sharp PNG 1600 × 900 → written to the upload's incoming key → the normal processing (`offer_banner`: widths 640 and
  1280, AVIF + WebP, content-hashed public keys). `renderBannerAction` inserts the upload row (`submitted`) + outbox
  job in one transaction and returns its id; the builder polls like `upload-client.ts`. Own uploads: the same pipeline
  with the cropper at 16:9 (`CROP_ASPECT.offer_banner`, output 1600). Open-upload limits apply to renders too.
- **Live preview:** the phone frame renders the template SVG inline with the same layout result as positioned HTML
  text (same fonts, `font-kerning: none`), so preview and final image match; card + detail views. Publish waits
  for the banner to be `ready` (button says "Preparing banner…"); a draft may save without it.

## 5. UI (step D)
- **`/dashboard/offers`** (nav exists): tabs Live · Scheduled · Drafts · Ended (URL param), rows with phase badge,
  dates "7 Nov 2026, 5pm", claims count; "New offer"; Re-post card when `repostSource` gives one; empty state.
- **`/dashboard/offers/new`, `/[id]`** (screen 17, d17 composition, Molten controls): type cards (Shop offer
  "1–30 days" / Daily Drop "1 per day", disabled with a reason when today's Drop exists), details (title/description/
  terms with counters, valid from/until date + time in UK time for shop offers, "Ends 23:59 today" for Drops),
  audience (`LiquidChoice`: all / members / segment + P2-03 segment select), age-restricted, claims per customer,
  stock, banner builder (6 template tiles, overlay fields, style/align/colour, upload tile), phone preview (sticky
  right column ≥ 1024 px; a "Preview" sheet on mobile). Save draft / Publish; End early (confirm) on a live offer;
  locked fields shown read-only with why. Restricted plan: controls disabled with the plan reason (server wall stays).
  A rejected upload keeps every field (error on the tile). Staff without the flag: list read-only, no "New offer".
- **Staff page:** "Can manage offers" switch per staff member (owner only), off by default.
- Screenshots: create + preview at 320 / 390 / 1440 (offer and Drop), the 6 template renders with the longest text.

## 6. Steps
A plan (this file) · B schema + RLS + guard + rules + repo + service + actions + authz rows · C banner metrics,
templates, layout, render job, pipeline purpose (adding `fontkit` to package.json needs `pnpm parallel lock`) · D pages, builder, preview, staff toggle · E E2E + `gate:task`.

## 7. Tests (criterion / edge case → test)
- 2nd Drop same UK day refused at the DB with the message, also after the first ended early or removed →
  integration `offers.test.ts` (service and a raw INSERT hitting `offers_daily_drop_day_uq`).
- Validity 1–30 London days, DST (29 Mar, 25 Oct 2026; 28 Mar, 31 Oct 2027), 30 d + 1 min, < 1 day, past start, "now"
  → unit `validity.test.ts` + integration refusal per rule (injected clock).
- Field limits: 61-char title refused by zod and by the DB CHECK (raw insert); 301/501 likewise → unit + integration.
- Segment audience only P2-03 ids; no rating/star segment → static unit test over the zod enum and the CHECK list.
- Banner never overflows: 6 templates × (60 × "W" headline, 300-char subtext, each style/align) → unit (layout box
  ⊂ zone ⊂ safe area) + render test (pixels outside the safe area identical to the bare template render).
- C-137: create offer / Drop refused when restricted, suspended, closed; passes in grace → integration per action.
- Staff without the flag → FORBIDDEN on every offer action; toggle audited; cross-shop edit refused → `tests/authz/
  offers.authz.test.ts` (+ RLS: staff session without the flag can't INSERT/UPDATE directly).
- Live edit: audit before/after for title/terms; id unchanged; kind change refused (zod + trigger); stock < claimed
  refused (CHECK, claimed_count set by a test helper); end into the past refused → integration.
- Edges: Drop at 23:59:59 and 00:00:00 UK (incl. both DST days) belongs to the creation date → unit + integration;
  Re-post hidden when yesterday had none, shown when it had one → unit `repostSource` + integration; upload rejected
  keeps fields → E2E; two owners publishing a Drop at once → integration `Promise.all`, exactly one wins; an
  age-restricted Drop publishes with the flag → integration.
- E2E `tests/e2e/offers.spec.ts` (Chromium + WebKit): create a Daily Drop with a template banner (preview visible,
  banner ready, published), second Drop refused with the message; staff toggle on → staff can create.
