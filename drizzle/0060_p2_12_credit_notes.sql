-- P2-12 step E, C-133 (plan docs/phases/P2-12-plan.md §5 "Build notes"): credit notes. An issued invoice never
-- changes (0053); an admin owner/finance corrects it with a credit note: its own gap-free number per UK year, the
-- invoice it credits, the legal fields at issue, a PDF the worker renders. Walls:
-- * credit_note_counter: one row per UK year, moved by exactly +1 inside the issuing transaction (insert 1 the
--   first time that year, and only for the current UK year); a deferred trigger proves the year's last number has
--   a credit note by commit; owner/finance only; no delete or truncate (as invoice_counter, 0053/0054).
-- * credit_notes insert guard (invoker rights): takes a per-invoice transaction advisory lock (moz_app can't lock
--   the invoice row FOR UPDATE: it has no UPDATE on invoices), then re-sums the invoice's credit notes under it
--   (READ COMMITTED, which the guard requires: each statement after the lock sees every earlier issuer's commit), so
--   concurrent issuers queue and the sum never exceeds the invoice's total. It also requires: issued today (UK) by the caller, the counter's
--   number for that year, the invoice's shop, VAT rate and customer snapshot, the supplier block from
--   invoice_settings now (its VAT number from the invoice's snapshot, so only a VAT invoice's credit carries one),
--   and no PDF yet.
-- * append-only for every role (no role early-return); only the worker fills the PDF columns, and only once; shop
--   and invoice FKs ON DELETE RESTRICT (6-year retention, COMPLIANCE §2.6). Admin owner/finance read; nobody else
--   (shop owners get no credit note view in P2-12: delivery is the admin download, no mail).
-- contract: none needed (new tables, grants, policies and triggers; nothing reads them before this release).
SET lock_timeout = '5s';--> statement-breakpoint
CREATE TABLE "credit_note_counter" (
	"year" smallint PRIMARY KEY NOT NULL,
	"last" integer NOT NULL,
	CONSTRAINT "credit_note_counter_year" CHECK ("credit_note_counter"."year" BETWEEN 2026 AND 9999),
	CONSTRAINT "credit_note_counter_last" CHECK ("credit_note_counter"."last" >= 1)
);
--> statement-breakpoint
CREATE TABLE "credit_notes" (
	"id" uuid PRIMARY KEY NOT NULL,
	"number" text NOT NULL,
	"year" smallint NOT NULL,
	"seq" integer NOT NULL,
	"invoice_id" uuid NOT NULL,
	"shop_id" uuid NOT NULL,
	"issued_on" date NOT NULL,
	"total_pence" integer NOT NULL,
	"net_pence" integer NOT NULL,
	"vat_pence" integer,
	"vat_rate_bps" integer,
	"reason" text NOT NULL,
	"supplier" jsonb NOT NULL,
	"customer" jsonb NOT NULL,
	"issued_by" uuid NOT NULL,
	"pdf_key" text,
	"pdf_ready_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "credit_notes_number_unique" UNIQUE("number"),
	CONSTRAINT "credit_notes_year_seq" UNIQUE("year","seq"),
	CONSTRAINT "credit_notes_seq_positive" CHECK ("credit_notes"."seq" >= 1),
	CONSTRAINT "credit_notes_year" CHECK ("credit_notes"."year" BETWEEN 2026 AND 9999),
	CONSTRAINT "credit_notes_number_shape" CHECK ("credit_notes"."number" = 'CN-' || "credit_notes"."year"::text || '-' || lpad("credit_notes"."seq"::text, greatest(5, length("credit_notes"."seq"::text)), '0')),
	CONSTRAINT "credit_notes_year_of_issue" CHECK ("credit_notes"."year" = extract(year FROM "credit_notes"."issued_on")),
	CONSTRAINT "credit_notes_total" CHECK ("credit_notes"."total_pence" BETWEEN 1 AND 10000000),
	CONSTRAINT "credit_notes_vat_shape" CHECK (("credit_notes"."vat_pence" IS NULL) = ("credit_notes"."vat_rate_bps" IS NULL) AND ("credit_notes"."vat_rate_bps" IS NULL OR "credit_notes"."vat_rate_bps" BETWEEN 1 AND 10000)),
	CONSTRAINT "credit_notes_sum" CHECK ("credit_notes"."net_pence" + coalesce("credit_notes"."vat_pence", 0) = "credit_notes"."total_pence"),
	CONSTRAINT "credit_notes_reason_length" CHECK (char_length("credit_notes"."reason") BETWEEN 10 AND 500),
	CONSTRAINT "credit_notes_supplier_shape" CHECK (jsonb_typeof("credit_notes"."supplier") = 'object'),
	CONSTRAINT "credit_notes_customer_shape" CHECK (jsonb_typeof("credit_notes"."customer") = 'object'),
	CONSTRAINT "credit_notes_pdf_shape" CHECK (("credit_notes"."pdf_key" IS NULL) = ("credit_notes"."pdf_ready_at" IS NULL))
);
--> statement-breakpoint
ALTER TABLE "credit_notes" ADD CONSTRAINT "credit_notes_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "credit_notes" ADD CONSTRAINT "credit_notes_invoice_fk" FOREIGN KEY ("invoice_id") REFERENCES "public"."invoices"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "credit_notes_invoice_idx" ON "credit_notes" USING btree ("invoice_id");--> statement-breakpoint
CREATE INDEX "credit_notes_shop_issued_idx" ON "credit_notes" USING btree ("shop_id","issued_on");
--> statement-breakpoint

-- ── 1. credit_note_counter: +1 per issue inside its transaction, one row per UK year, owner/finance only.
REVOKE ALL ON credit_note_counter FROM PUBLIC, moz_auth;--> statement-breakpoint
REVOKE ALL ON credit_note_counter FROM moz_app;--> statement-breakpoint
GRANT SELECT, INSERT (year, last), UPDATE (last) ON credit_note_counter TO moz_app;--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON credit_note_counter FROM moz_worker;--> statement-breakpoint
ALTER TABLE credit_note_counter ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE credit_note_counter FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY credit_note_counter_admin ON credit_note_counter AS PERMISSIVE FOR ALL TO moz_app
  USING ((SELECT app_admin_role()) IN ('owner', 'finance'))
  WITH CHECK ((SELECT app_admin_role()) IN ('owner', 'finance'));--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.credit_note_counter_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE'
     OR (TG_OP = 'INSERT' AND (NEW.last <> 1
         OR NEW.year <> extract(year FROM (now() AT TIME ZONE 'Europe/London'))::smallint))
     OR (TG_OP = 'UPDATE' AND (NEW.year <> OLD.year OR NEW.last <> OLD.last + 1)) THEN
    RAISE EXCEPTION 'credit_note_counter: the counter only moves on by one' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.credit_note_counter_guard() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER credit_note_counter_guard BEFORE INSERT OR UPDATE OR DELETE ON credit_note_counter
  FOR EACH ROW EXECUTE FUNCTION public.credit_note_counter_guard();--> statement-breakpoint
CREATE TRIGGER credit_note_counter_no_delete BEFORE DELETE ON credit_note_counter
  FOR EACH ROW EXECUTE FUNCTION reject_mutation();--> statement-breakpoint
CREATE TRIGGER credit_note_counter_no_truncate BEFORE TRUNCATE ON credit_note_counter
  FOR EACH STATEMENT EXECUTE FUNCTION reject_mutation();--> statement-breakpoint
-- Invoker rights, as invoice_counter_has_invoice (0053): the issuer (owner/finance) reads credit_notes.
CREATE OR REPLACE FUNCTION public.credit_note_counter_has_note() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.credit_notes c WHERE c.year = NEW.year AND c.seq = NEW.last) THEN
    RAISE EXCEPTION 'credit_note_counter: credit note %/% was never written', NEW.year, NEW.last
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NULL;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.credit_note_counter_has_note() FROM PUBLIC;--> statement-breakpoint
CREATE CONSTRAINT TRIGGER credit_note_counter_has_note AFTER INSERT OR UPDATE ON credit_note_counter
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.credit_note_counter_has_note();--> statement-breakpoint

-- ── 2. credit_notes: owner/finance issue and read; append-only; the worker fills the PDF columns once.
REVOKE ALL ON credit_notes FROM PUBLIC, moz_auth;--> statement-breakpoint
REVOKE ALL ON credit_notes FROM moz_app;--> statement-breakpoint
GRANT SELECT ON credit_notes TO moz_app;--> statement-breakpoint
GRANT INSERT (id, number, year, seq, invoice_id, shop_id, issued_on, total_pence, net_pence, vat_pence, vat_rate_bps,
  reason, supplier, customer, issued_by) ON credit_notes TO moz_app;--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON credit_notes FROM moz_worker;--> statement-breakpoint
GRANT UPDATE (pdf_key, pdf_ready_at) ON credit_notes TO moz_worker;--> statement-breakpoint
ALTER TABLE credit_notes ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE credit_notes FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY credit_notes_admin_read ON credit_notes AS PERMISSIVE FOR SELECT TO moz_app
  USING ((SELECT app_admin_role()) IN ('owner', 'finance'));--> statement-breakpoint
CREATE POLICY credit_notes_admin_issue ON credit_notes AS PERMISSIVE FOR INSERT TO moz_app
  WITH CHECK ((SELECT app_admin_role()) IN ('owner', 'finance') AND issued_by = (SELECT app_user_id()));--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.credit_notes_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  inv record;
  cfg record;
  credited bigint;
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
  RETURN NEW;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.credit_notes_guard() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER credit_notes_guard BEFORE INSERT OR UPDATE ON credit_notes
  FOR EACH ROW EXECUTE FUNCTION public.credit_notes_guard();--> statement-breakpoint
CREATE TRIGGER credit_notes_no_delete BEFORE DELETE ON credit_notes
  FOR EACH ROW EXECUTE FUNCTION reject_mutation();--> statement-breakpoint
CREATE TRIGGER credit_notes_no_truncate BEFORE TRUNCATE ON credit_notes
  FOR EACH STATEMENT EXECUTE FUNCTION reject_mutation();
