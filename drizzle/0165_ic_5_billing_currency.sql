-- IC-5 (docs/plans/countries.md, release 2 step E and its corrections H1, H3, M2, M3): billing in the shop's currency.
-- * payments.currency and invoices.currency (default GBP: every row so far is in pounds and stays as it is) and
--   featured_slots.payment_currency (NULL = pounds). The guards take a payment only in the currency of its shop's
--   country, an invoice only in its payment's, and no UK VAT on an invoice abroad. Credit notes get no column: their
--   currency is their invoice's, which never changes.
-- * H1: a PDF not in pounds carries its currency in its key, so a release rolled back to can't store one that says "£".
-- * M3: the amount limits per currency are LISTING_PRICE_MAX (src/lib/money.ts); every CHECK replaced only gets wider.
-- * H3: shop_tax_numbers, readable by the shop's owner and admin owner/finance alone (never on a receipt, never public).
-- Guards from their latest version: payments and invoices 0053, credit notes 0062, featured slots 0162; still invoker
-- rights and the same search_path; CREATE OR REPLACE keeps the owner and the grants.
-- Expand only: the running release writes no currency, which is right in the UK and refused abroad.
-- New CHECKs on existing tables are NOT VALID (locking rule; validated in a later migration). 0164's is validated here.
SET lock_timeout = '5s';--> statement-breakpoint
CREATE TABLE "shop_tax_numbers" (
	"shop_id" uuid PRIMARY KEY NOT NULL,
	"tax_number" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "shop_tax_numbers_shape" CHECK ("shop_tax_numbers"."tax_number" ~ '^[A-Z0-9-]{5,20}$')
);--> statement-breakpoint
ALTER TABLE "payments" DROP CONSTRAINT "payments_amount";--> statement-breakpoint
ALTER TABLE "credit_notes" DROP CONSTRAINT "credit_notes_total";--> statement-breakpoint
ALTER TABLE "featured_slots" DROP CONSTRAINT "featured_slots_amount";--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN "currency" text DEFAULT 'GBP' NOT NULL;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "currency" text DEFAULT 'GBP' NOT NULL;--> statement-breakpoint
ALTER TABLE "featured_slots" ADD COLUMN "payment_currency" text;--> statement-breakpoint
ALTER TABLE "shop_tax_numbers" ADD CONSTRAINT "shop_tax_numbers_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_currency" CHECK ("invoices"."currency" IN ('GBP', 'SAR', 'INR', 'PKR')) NOT VALID;--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_vat_gbp_only" CHECK ("invoices"."currency" = 'GBP' OR "invoices"."vat_pence" IS NULL) NOT VALID;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_currency" CHECK ("payments"."currency" IN ('GBP', 'SAR', 'INR', 'PKR')) NOT VALID;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_amount" CHECK ("payments"."amount_pence" BETWEEN 1 AND CASE "payments"."currency" WHEN 'SAR' THEN 50000000 WHEN 'INR' THEN 1000000000 WHEN 'PKR' THEN 2000000000 ELSE 10000000 END) NOT VALID;--> statement-breakpoint
ALTER TABLE "credit_notes" ADD CONSTRAINT "credit_notes_total" CHECK ("credit_notes"."total_pence" BETWEEN 1 AND 2000000000) NOT VALID;--> statement-breakpoint
ALTER TABLE "featured_slots" ADD CONSTRAINT "featured_slots_currency" CHECK ("featured_slots"."payment_currency" IS NULL OR ("featured_slots"."payment_currency" IN ('GBP', 'SAR', 'INR', 'PKR') AND "featured_slots"."amount_pence" IS NOT NULL)) NOT VALID;--> statement-breakpoint
ALTER TABLE "featured_slots" ADD CONSTRAINT "featured_slots_amount" CHECK ("featured_slots"."amount_pence" BETWEEN 1 AND CASE coalesce("featured_slots"."payment_currency", 'GBP') WHEN 'SAR' THEN 50000000 WHEN 'INR' THEN 1000000000 WHEN 'PKR' THEN 2000000000 ELSE 10000000 END) NOT VALID;--> statement-breakpoint

GRANT INSERT (currency) ON payments TO moz_app;--> statement-breakpoint
GRANT INSERT (currency) ON invoices TO moz_app;--> statement-breakpoint
GRANT UPDATE (payment_currency) ON featured_slots TO moz_app;--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.payments_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  today date := (now() AT TIME ZONE 'Europe/London')::date;
BEGIN
  IF NEW.paid_on > today OR NEW.paid_on < today - interval '1 year' OR NEW.created_at <> now() THEN
    RAISE EXCEPTION 'payments: the paid date must be today or within the last year' USING ERRCODE = 'check_violation';
  END IF;
  -- 0165: the currency of the shop's country and no other; an old release (no currency, so pounds) can't bill abroad.
  IF NEW.currency IS DISTINCT FROM (SELECT CASE s.country WHEN 'SA' THEN 'SAR' WHEN 'IN' THEN 'INR' WHEN 'PK' THEN 'PKR' ELSE 'GBP' END
                                      FROM public.shops s WHERE s.id = NEW.shop_id) THEN
    RAISE EXCEPTION 'payments: a payment is in the currency of its shop''s country' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.invoices_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    -- Issued today (UK), from a fresh number of the counter, with the payment of the same shop, no PDF yet.
    IF NEW.issued_on <> (now() AT TIME ZONE 'Europe/London')::date OR NEW.created_at <> now()
       OR NEW.pdf_key IS NOT NULL OR NEW.pdf_ready_at IS NOT NULL OR NEW.emailed_at IS NOT NULL
       OR NEW.seq IS DISTINCT FROM (SELECT c.last FROM public.invoice_counter c WHERE c.id = 1)
       OR NOT EXISTS (SELECT 1 FROM public.payments p WHERE p.id = NEW.payment_id AND p.shop_id = NEW.shop_id) THEN
      RAISE EXCEPTION 'invoices: an invoice is issued today from the counter''s next number for a payment of its shop'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NEW.currency IS DISTINCT FROM (SELECT p.currency FROM public.payments p WHERE p.id = NEW.payment_id) THEN
      RAISE EXCEPTION 'invoices: an invoice is in the currency of its payment' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF (to_jsonb(NEW) - ARRAY['pdf_key', 'pdf_ready_at', 'emailed_at'])
       IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['pdf_key', 'pdf_ready_at', 'emailed_at'])
     OR (OLD.emailed_at IS NOT NULL AND NEW.emailed_at IS DISTINCT FROM OLD.emailed_at) THEN
    RAISE EXCEPTION 'invoices: an issued invoice does not change (a credit note corrects it)'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- 0165 (H1): a release from before IC-5 draws "£" and stores the PDF under the key without a currency: refused.
  IF NEW.currency <> 'GBP' AND NEW.pdf_key IS NOT NULL
     AND NEW.pdf_key <> 'invoices/' || NEW.shop_id || '/' || NEW.id || '-' || NEW.currency || '.pdf' THEN
    RAISE EXCEPTION 'invoices: the PDF of an invoice not in pounds has its currency in its key'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.credit_notes_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  inv record;
  cfg record;
  credited bigint;
  inv_currency text;
BEGIN
  IF TG_OP = 'INSERT' THEN
    -- Issuers of one invoice queue here; the sum below then sees every earlier issuer's committed credit note.
    -- Only under READ COMMITTED: a REPEATABLE READ snapshot taken before the lock would miss that commit.
    IF current_setting('transaction_isolation') <> 'read committed' THEN
      RAISE EXCEPTION 'credit_notes: issue a credit note in a READ COMMITTED transaction'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('credit_notes:' || NEW.invoice_id::text, 0));
    SELECT i.shop_id, i.total_pence, i.vat_rate_bps, i.customer, i.supplier INTO inv
      FROM public.invoices i WHERE i.id = NEW.invoice_id;
    SELECT s.supplier_name, s.supplier_address, s.company_number INTO cfg
      FROM public.invoice_settings s WHERE s.id = 1;
    IF inv.shop_id IS NULL OR cfg.supplier_name IS NULL
       OR NEW.issued_on <> (now() AT TIME ZONE 'Europe/London')::date OR NEW.created_at <> now()
       OR NEW.issued_by IS DISTINCT FROM public.app_user_id()
       OR NEW.pdf_key IS NOT NULL OR NEW.pdf_ready_at IS NOT NULL
       OR NEW.seq IS DISTINCT FROM (SELECT c.last FROM public.credit_note_counter c WHERE c.year = NEW.year)
       OR NEW.shop_id <> inv.shop_id
       OR NEW.vat_rate_bps IS DISTINCT FROM inv.vat_rate_bps
       OR NEW.customer <> inv.customer
       OR (NEW.supplier - 'vatNumber') <> jsonb_build_object('name', cfg.supplier_name,
            'address', cfg.supplier_address, 'companyNumber', cfg.company_number)
       OR (NEW.supplier -> 'vatNumber') IS DISTINCT FROM (inv.supplier -> 'vatNumber') THEN
      RAISE EXCEPTION 'credit_notes: a credit note is issued today by its issuer, from the counter''s next number, with its invoice''s shop, VAT rate and customer and the current supplier details'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    SELECT coalesce(sum(c.total_pence), 0) INTO credited
      FROM public.credit_notes c WHERE c.invoice_id = NEW.invoice_id;
    IF credited + NEW.total_pence > inv.total_pence THEN
      RAISE EXCEPTION 'credit_notes: the credit notes of an invoice never add up to more than its total'
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF (to_jsonb(NEW) - ARRAY['pdf_key', 'pdf_ready_at']) IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['pdf_key', 'pdf_ready_at'])
     OR (OLD.pdf_key IS NOT NULL
         AND (NEW.pdf_key IS DISTINCT FROM OLD.pdf_key OR NEW.pdf_ready_at IS DISTINCT FROM OLD.pdf_ready_at)) THEN
    RAISE EXCEPTION 'credit_notes: an issued credit note does not change'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- 0165 (H1): as invoices_guard. The currency is the invoice's; not readable = refused (the worker reads invoices).
  IF NEW.pdf_key IS NOT NULL AND OLD.pdf_key IS NULL THEN
    SELECT i.currency INTO inv_currency FROM public.invoices i WHERE i.id = NEW.invoice_id;
    IF inv_currency IS NULL OR (inv_currency <> 'GBP'
         AND NEW.pdf_key <> 'credit-notes/' || NEW.shop_id || '/' || NEW.id || '-' || inv_currency || '.pdf') THEN
      RAISE EXCEPTION 'credit_notes: the PDF of a credit note not in pounds has its currency in its key'
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.featured_slots_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  peak integer;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.cancelled_at IS NOT NULL OR NEW.amount_pence IS NOT NULL OR NEW.payment_recorded_at IS NOT NULL THEN
      RAISE EXCEPTION 'featured_slots: a new slot is booked, not cancelled, with no payment yet'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
  ELSE
    IF NEW.shop_id <> OLD.shop_id OR NEW.request_id IS DISTINCT FROM OLD.request_id
       OR NEW.created_at <> OLD.created_at THEN
      RAISE EXCEPTION 'featured_slots: a slot''s shop, request and creation time never change'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF OLD.cancelled_at IS NOT NULL
       AND (to_jsonb(NEW) - 'updated_at') IS DISTINCT FROM (to_jsonb(OLD) - 'updated_at') THEN
      RAISE EXCEPTION 'featured_slots: a cancelled slot does not change'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF OLD.amount_pence IS NOT NULL
       AND (NEW.amount_pence, NEW.payment_currency, NEW.payment_method, NEW.payment_reference, NEW.paid_on,
            NEW.payment_recorded_at)
           IS DISTINCT FROM
           (OLD.amount_pence, OLD.payment_currency, OLD.payment_method, OLD.payment_reference, OLD.paid_on,
            OLD.payment_recorded_at) THEN
      RAISE EXCEPTION 'featured_slots: a recorded payment does not change'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    -- 0165: a payment is recorded in the currency of the shop's country (none given = pounds, as an old release writes).
    IF OLD.amount_pence IS NULL AND NEW.amount_pence IS NOT NULL
       AND coalesce(NEW.payment_currency, 'GBP') IS DISTINCT FROM
           (SELECT CASE s.country WHEN 'SA' THEN 'SAR' WHEN 'IN' THEN 'INR' WHEN 'PK' THEN 'PKR' ELSE 'GBP' END
              FROM public.shops s WHERE s.id = NEW.shop_id) THEN
      RAISE EXCEPTION 'featured_slots: a payment is in the currency of its shop''s country'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'featured_slots_payment_currency';
    END IF;
    IF (NEW.starts_at, NEW.ends_at) IS NOT DISTINCT FROM (OLD.starts_at, OLD.ends_at) THEN
      RETURN NEW; -- cancelling, a payment or nothing: never adds an overlap
    END IF;
    IF OLD.ends_at <= now() OR (OLD.starts_at <= now() AND NEW.starts_at <> OLD.starts_at) THEN
      RAISE EXCEPTION 'featured_slots: an ended slot does not move, a running one keeps its start'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NEW.cancelled_at IS NOT NULL THEN
      RETURN NEW;
    END IF;
  END IF;

  -- Bookers queue here; each statement below then sees every earlier booker's committed slot. Only under READ
  -- COMMITTED: a REPEATABLE READ snapshot taken before the lock would miss that commit.
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'featured_slots: book or move a slot in a READ COMMITTED transaction'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('featured_slots', 0));

  IF NOT EXISTS (SELECT 1 FROM public.shops s WHERE s.id = NEW.shop_id
                 AND s.status IN ('active', 'expiring', 'grace')) THEN
    RAISE EXCEPTION 'featured_slots: only an active shop can be featured'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'featured_slots_shop_state';
  END IF;
  IF EXISTS (SELECT 1 FROM public.featured_slots f
             WHERE f.shop_id = NEW.shop_id AND f.id <> NEW.id AND f.cancelled_at IS NULL
               AND f.starts_at < NEW.ends_at AND f.ends_at > NEW.starts_at) THEN
    RAISE EXCEPTION 'featured_slots: a shop holds one slot at a time'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'featured_slots_shop_overlap';
  END IF;
  -- The count of other slots only rises at a start: count at NEW's start and at every other start inside NEW.
  -- Only slots of shops in the booked shop's country count (0162).
  SELECT coalesce(max(c.n), 0) INTO peak
    FROM (SELECT NEW.starts_at AS t
          UNION
          SELECT f.starts_at FROM public.featured_slots f JOIN public.shops s ON s.id = f.shop_id
           WHERE f.id <> NEW.id AND f.cancelled_at IS NULL
             AND s.country = (SELECT b.country FROM public.shops b WHERE b.id = NEW.shop_id)
             AND f.starts_at > NEW.starts_at AND f.starts_at < NEW.ends_at) ts
    CROSS JOIN LATERAL (SELECT count(*) AS n
                          FROM public.featured_slots f JOIN public.shops s ON s.id = f.shop_id
                         WHERE f.id <> NEW.id AND f.cancelled_at IS NULL
                           AND s.country = (SELECT b.country FROM public.shops b WHERE b.id = NEW.shop_id)
                           AND f.starts_at <= ts.t AND f.ends_at > ts.t) c;
  IF peak >= 3 THEN
    RAISE EXCEPTION 'featured_slots: at most 3 slots at any instant'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'featured_slots_max';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint

-- ── shop_tax_numbers: the shop's own owner and admin owner/finance, nobody else (no worker, no public, no staff).
REVOKE ALL ON shop_tax_numbers FROM PUBLIC, moz_auth, moz_worker;--> statement-breakpoint
REVOKE ALL ON shop_tax_numbers FROM moz_app;--> statement-breakpoint
GRANT SELECT, DELETE, INSERT (shop_id, tax_number), UPDATE (tax_number) ON shop_tax_numbers TO moz_app;--> statement-breakpoint
ALTER TABLE shop_tax_numbers ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE shop_tax_numbers FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY shop_tax_numbers_shop_owner ON shop_tax_numbers AS PERMISSIVE FOR ALL TO moz_app
  USING (shop_id = (SELECT app_shop_id()) AND (SELECT app_shop_role()) = 'owner')
  WITH CHECK (shop_id = (SELECT app_shop_id()) AND (SELECT app_shop_role()) = 'owner');--> statement-breakpoint
CREATE POLICY shop_tax_numbers_admin ON shop_tax_numbers AS PERMISSIVE FOR ALL TO moz_app
  USING ((SELECT app_admin_role()) IN ('owner', 'finance'))
  WITH CHECK ((SELECT app_admin_role()) IN ('owner', 'finance'));--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.shop_tax_numbers_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.shops s WHERE s.id = NEW.shop_id AND s.country <> 'GB') THEN
    RAISE EXCEPTION 'shop_tax_numbers: only a shop outside the UK has one' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.shop_tax_numbers_guard() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER shop_tax_numbers_guard BEFORE INSERT OR UPDATE ON shop_tax_numbers
  FOR EACH ROW EXECUTE FUNCTION public.shop_tax_numbers_guard();--> statement-breakpoint
CREATE TRIGGER shop_tax_numbers_set_updated_at BEFORE UPDATE ON shop_tax_numbers
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint

-- ── The new PDF job names (documents not in pounds) for 0133's failed-file lookup and bulk discard, word for word but
--    for the names. outbox_file_ref also feeds outbox_file_ref_idx: no row has a new name yet, so the index stays right.
CREATE OR REPLACE FUNCTION public.outbox_file_ref(p_queue text, p_job text, p_payload jsonb, p_shop uuid)
RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT CASE
    WHEN p_queue = 'pdf' AND p_job = 'kit' AND p_shop IS NOT NULL
      THEN p_shop::text || ':' || (p_payload -> 'data' ->> 'kind')
    WHEN p_queue = 'pdf' AND p_job = 'tag-batch' THEN p_payload -> 'data' ->> 'batchId'
    WHEN p_queue = 'pdf' AND p_job IN ('invoice', 'invoice-intl') THEN p_payload -> 'data' ->> 'invoiceId'
    WHEN p_queue = 'pdf' AND p_job IN ('credit-note', 'credit-note-intl') THEN p_payload -> 'data' ->> 'creditNoteId'
    WHEN p_queue = 'pdf' AND p_job = 'receipt' THEN p_payload -> 'data' ->> 'receiptId'
    WHEN p_queue = 'images' AND p_job = 'offer-banner' THEN p_payload -> 'data' ->> 'uploadId'
  END
$$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.file_jobs_failed(p_job text, p_refs text[])
RETURNS SETOF text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_queue text;
  v_name text;
  v_scope text := public.app_scope();
  v_shop_role text := public.app_shop_role();
  v_admin_role text := public.app_admin_role();
BEGIN
  CASE p_job
    WHEN 'pdf/kit' THEN
      v_queue := 'pdf'; v_name := 'kit';
      IF public.app_shop_id() IS NULL OR v_shop_role IS DISTINCT FROM 'owner' AND v_shop_role IS DISTINCT FROM 'staff' THEN
        RETURN;
      END IF;
    WHEN 'pdf/tag-batch' THEN
      v_queue := 'pdf'; v_name := 'tag-batch';
      IF v_admin_role IS NULL OR v_admin_role NOT IN ('owner', 'support') THEN RETURN; END IF;
    WHEN 'pdf/invoice', 'pdf/credit-note', 'pdf/invoice-intl', 'pdf/credit-note-intl' THEN
      v_queue := 'pdf'; v_name := split_part(p_job, '/', 2);
      IF NOT (coalesce(v_admin_role IN ('owner', 'finance'), false) OR v_shop_role IS NOT DISTINCT FROM 'owner') THEN
        RETURN;
      END IF;
    WHEN 'pdf/receipt' THEN
      v_queue := 'pdf'; v_name := 'receipt';
      IF NOT (v_scope = 'customer' OR v_shop_role IN ('owner', 'staff')) THEN RETURN; END IF;
    WHEN 'images/offer-banner' THEN
      v_queue := 'images'; v_name := 'offer-banner';
      IF v_shop_role IS NULL OR v_shop_role NOT IN ('owner', 'staff') THEN RETURN; END IF;
    ELSE
      RAISE EXCEPTION 'file_jobs_failed: unknown job' USING ERRCODE = '22023';
  END CASE;
  IF public.app_user_id() IS NULL OR v_scope IS NULL OR v_scope NOT IN ('customer', 'shop', 'admin') THEN
    RETURN;
  END IF;
  IF p_refs IS NULL OR cardinality(p_refs) = 0 THEN RETURN; END IF;
  IF cardinality(p_refs) > 20 THEN
    RAISE EXCEPTION 'file_jobs_failed: at most 20 refs' USING ERRCODE = '22023';
  END IF;
  RETURN QUERY
    SELECT r.ref
    FROM (SELECT DISTINCT x AS ref FROM unnest(p_refs) AS x WHERE x IS NOT NULL) AS r
    CROSS JOIN LATERAL (
      SELECT o.id, o.failed_at
      FROM outbox o
      WHERE o.queue = v_queue
        AND o.job_name = v_name
        AND public.outbox_file_ref(o.queue, o.job_name, o.payload, o.scope_shop_id)
            = CASE WHEN p_job = 'pdf/kit' THEN public.app_shop_id()::text || ':' || r.ref ELSE r.ref END
      ORDER BY o.created_at DESC NULLS LAST, o.id DESC NULLS LAST
      LIMIT 1
    ) AS newest
    WHERE newest.failed_at IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM failed_jobs fj
                      WHERE fj.queue = v_queue AND fj.job_id = newest.id::text AND fj.status = 'retrying');
END;
$$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.failed_job_is_file_job(p_queue text, p_job text)
RETURNS boolean LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT (p_queue, p_job) IN (('pdf', 'kit'), ('pdf', 'tag-batch'), ('pdf', 'invoice'), ('pdf', 'credit-note'),
                              ('pdf', 'invoice-intl'), ('pdf', 'credit-note-intl'),
                              ('pdf', 'receipt'), ('images', 'offer-banner'), ('exports', 'customer-list'))
$$;--> statement-breakpoint

-- ── Step B's check on customer_profiles (0164, NOT VALID): no row can fail, both columns are new and empty.
ALTER TABLE "customer_profiles" VALIDATE CONSTRAINT "customer_profiles_terms_pair";
