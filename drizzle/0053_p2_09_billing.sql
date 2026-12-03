-- P2-09: applications decided, shop activation, plans, manual payments, invoices (PRODUCT §15–16). Design:
-- docs/phases/P2-09-design.md as amended by DECISIONS 2 Dec "P2-09 design" (security design check, 2 HIGH, 7
-- MEDIUM). The walls this migration holds:
-- * H1: activation writes to shops, nfc_tags, loyalty_programs, plans and the owner invite are INSERT-only policies
--   for admin owner/finance, bound to the application this admin approved in this very transaction
--   (app_activating(shop)): finance can't create or edit any other shop, and the owner/support write policies on
--   shops/nfc_tags are not widened.
-- * H2: the supplier's legal invoice details live in invoice_settings (admin owner writes, finance reads), not in
--   content_settings (moderators write those).
-- * M1: an application is decided once (UPDATE only while pending); rejected only by owner/support, approved only by
--   owner/finance, stamped with the deciding admin and now(); approved ⇔ shop_id (FK deferred: step 1 names the
--   shop before its row exists).
-- * M2: payments and invoices are append-only for every role (no current_user early-return, unlike 0042); only the
--   worker fills an invoice's PDF columns; shop FKs ON DELETE RESTRICT (6-year retention, COMPLIANCE §2.6).
-- * Gap-free invoice numbers: invoice_counter moves by exactly +1 inside the issuing transaction (insert 1 or
--   +1, as shop_receipt_counters, P1-12); a deferred trigger proves the counter's number has an invoice by commit.
-- New CHECKs/FK on applications are NOT VALID (locking rule); every existing row already passes them (all are
-- pending with no review columns). The FOLLOWUPS item: outbox_scope_kind is validated here.
SET lock_timeout = '5s';--> statement-breakpoint
CREATE TABLE "application_notes" (
	"id" uuid PRIMARY KEY NOT NULL,
	"application_id" uuid NOT NULL,
	"author_id" uuid NOT NULL,
	"body" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "application_notes_body_length" CHECK (char_length("application_notes"."body") BETWEEN 1 AND 2000)
);
--> statement-breakpoint
CREATE TABLE "invoice_counter" (
	"id" smallint PRIMARY KEY NOT NULL,
	"last" bigint NOT NULL,
	CONSTRAINT "invoice_counter_single" CHECK ("invoice_counter"."id" = 1),
	CONSTRAINT "invoice_counter_last" CHECK ("invoice_counter"."last" >= 0)
);
--> statement-breakpoint
CREATE TABLE "invoice_settings" (
	"id" smallint PRIMARY KEY NOT NULL,
	"supplier_name" text NOT NULL,
	"supplier_address" text NOT NULL,
	"company_number" text NOT NULL,
	"vat_registered" boolean DEFAULT false NOT NULL,
	"vat_number" text,
	"vat_rate_bps" integer,
	"updated_by" uuid NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "invoice_settings_single" CHECK ("invoice_settings"."id" = 1),
	CONSTRAINT "invoice_settings_name" CHECK (char_length("invoice_settings"."supplier_name") BETWEEN 1 AND 120),
	CONSTRAINT "invoice_settings_address" CHECK (char_length("invoice_settings"."supplier_address") BETWEEN 1 AND 400),
	CONSTRAINT "invoice_settings_company" CHECK ("invoice_settings"."company_number" ~ '^[A-Z0-9]{8}$'),
	CONSTRAINT "invoice_settings_vat" CHECK (("invoice_settings"."vat_registered" AND "invoice_settings"."vat_number" IS NOT NULL AND "invoice_settings"."vat_rate_bps" BETWEEN 1 AND 10000) OR (NOT "invoice_settings"."vat_registered" AND "invoice_settings"."vat_number" IS NULL AND "invoice_settings"."vat_rate_bps" IS NULL)),
	CONSTRAINT "invoice_settings_vat_number" CHECK ("invoice_settings"."vat_number" IS NULL OR "invoice_settings"."vat_number" ~ '^GB[0-9]{9}([0-9]{3})?$')
);
--> statement-breakpoint
CREATE TABLE "invoices" (
	"id" uuid PRIMARY KEY NOT NULL,
	"number" text NOT NULL,
	"seq" bigint NOT NULL,
	"shop_id" uuid NOT NULL,
	"payment_id" uuid NOT NULL,
	"issued_on" date NOT NULL,
	"supply_date" date NOT NULL,
	"description" text NOT NULL,
	"total_pence" integer NOT NULL,
	"net_pence" integer NOT NULL,
	"vat_pence" integer,
	"vat_rate_bps" integer,
	"supplier" jsonb NOT NULL,
	"customer" jsonb NOT NULL,
	"billing_email" text NOT NULL,
	"pdf_key" text,
	"pdf_ready_at" timestamp with time zone,
	"emailed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "invoices_number_unique" UNIQUE("number"),
	CONSTRAINT "invoices_seq_unique" UNIQUE("seq"),
	CONSTRAINT "invoices_paymentId_unique" UNIQUE("payment_id"),
	CONSTRAINT "invoices_seq_positive" CHECK ("invoices"."seq" >= 1),
	CONSTRAINT "invoices_number_shape" CHECK ("invoices"."number" = 'MOZ-' || lpad("invoices"."seq"::text, greatest(6, length("invoices"."seq"::text)), '0')),
	CONSTRAINT "invoices_total_positive" CHECK ("invoices"."total_pence" >= 1),
	CONSTRAINT "invoices_vat_shape" CHECK (("invoices"."vat_pence" IS NULL) = ("invoices"."vat_rate_bps" IS NULL) AND ("invoices"."vat_rate_bps" IS NULL OR "invoices"."vat_rate_bps" BETWEEN 1 AND 10000)),
	CONSTRAINT "invoices_sum" CHECK ("invoices"."net_pence" + coalesce("invoices"."vat_pence", 0) = "invoices"."total_pence"),
	CONSTRAINT "invoices_description_length" CHECK (char_length("invoices"."description") BETWEEN 1 AND 200),
	CONSTRAINT "invoices_billing_email" CHECK ("invoices"."billing_email" = lower("invoices"."billing_email") AND char_length("invoices"."billing_email") BETWEEN 3 AND 254),
	CONSTRAINT "invoices_supplier_shape" CHECK (jsonb_typeof("invoices"."supplier") = 'object'),
	CONSTRAINT "invoices_customer_shape" CHECK (jsonb_typeof("invoices"."customer") = 'object'),
	CONSTRAINT "invoices_pdf_shape" CHECK (("invoices"."pdf_key" IS NULL) = ("invoices"."pdf_ready_at" IS NULL) AND ("invoices"."emailed_at" IS NULL OR "invoices"."pdf_key" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "payments" (
	"id" uuid PRIMARY KEY NOT NULL,
	"shop_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"amount_pence" integer NOT NULL,
	"method" text NOT NULL,
	"reference" text,
	"paid_on" date NOT NULL,
	"period_start" date NOT NULL,
	"period_end" date,
	"recorded_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payments_kind" CHECK ("payments"."kind" IN ('activation', 'renewal')),
	CONSTRAINT "payments_amount" CHECK ("payments"."amount_pence" BETWEEN 1 AND 10000000),
	CONSTRAINT "payments_method" CHECK ("payments"."method" IN ('bank_transfer', 'card', 'cash', 'other')),
	CONSTRAINT "payments_reference_length" CHECK ("payments"."reference" IS NULL OR char_length("payments"."reference") BETWEEN 1 AND 80),
	CONSTRAINT "payments_period" CHECK ("payments"."period_end" IS NULL OR "payments"."period_end" > "payments"."period_start")
);
--> statement-breakpoint
CREATE TABLE "plans" (
	"shop_id" uuid PRIMARY KEY NOT NULL,
	"type" text NOT NULL,
	"starts_on" date NOT NULL,
	"expires_on" date,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "plans_type" CHECK ("plans"."type" IN ('monthly', 'lifetime')),
	CONSTRAINT "plans_lifetime_no_expiry" CHECK (("plans"."type" = 'lifetime') = ("plans"."expires_on" IS NULL)),
	CONSTRAINT "plans_expiry_after_start" CHECK ("plans"."expires_on" IS NULL OR "plans"."expires_on" > "plans"."starts_on")
);
--> statement-breakpoint
ALTER TABLE "applications" ADD COLUMN "reviewed_by" uuid;--> statement-breakpoint
ALTER TABLE "applications" ADD COLUMN "reviewed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "applications" ADD COLUMN "rejection_reason" text;--> statement-breakpoint
ALTER TABLE "applications" ADD COLUMN "shop_id" uuid;--> statement-breakpoint
ALTER TABLE "application_notes" ADD CONSTRAINT "application_notes_application_id_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_payment_fk" FOREIGN KEY ("payment_id") REFERENCES "public"."payments"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plans" ADD CONSTRAINT "plans_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "application_notes_application_idx" ON "application_notes" USING btree ("application_id","created_at");--> statement-breakpoint
CREATE INDEX "invoices_shop_issued_idx" ON "invoices" USING btree ("shop_id","issued_on");--> statement-breakpoint
CREATE INDEX "payments_shop_paid_idx" ON "payments" USING btree ("shop_id","paid_on");--> statement-breakpoint
CREATE INDEX "payments_created_idx" ON "payments" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "plans_expires_idx" ON "plans" USING btree ("expires_on");--> statement-breakpoint
ALTER TABLE "applications" ADD CONSTRAINT "applications_rejected_reason" CHECK (("applications"."status" = 'rejected') = ("applications"."rejection_reason" IS NOT NULL) AND ("applications"."rejection_reason" IS NULL OR char_length("applications"."rejection_reason") BETWEEN 10 AND 500)) NOT VALID;--> statement-breakpoint
ALTER TABLE "applications" ADD CONSTRAINT "applications_approved_shop" CHECK (("applications"."status" = 'approved') = ("applications"."shop_id" IS NOT NULL)) NOT VALID;--> statement-breakpoint
ALTER TABLE "applications" ADD CONSTRAINT "applications_reviewed" CHECK (("applications"."status" = 'pending') = ("applications"."reviewed_at" IS NULL)) NOT VALID;--> statement-breakpoint
ALTER TABLE "applications" ADD CONSTRAINT "applications_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE restrict ON UPDATE no action DEFERRABLE INITIALLY DEFERRED NOT VALID;--> statement-breakpoint
ALTER TABLE "outbox" VALIDATE CONSTRAINT "outbox_scope_kind";--> statement-breakpoint

-- ── 1. H1 binding: true only for the shop of an application that this admin approved in this transaction.
--    Invoker rights (not a definer): the caller's own RLS on applications applies.
CREATE OR REPLACE FUNCTION public.app_activating(p_shop uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.applications a
     WHERE a.shop_id = p_shop AND a.status = 'approved'
       AND a.reviewed_by = public.app_user_id() AND a.reviewed_at = now());
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.app_activating(uuid) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.app_activating(uuid) TO moz_app;--> statement-breakpoint

-- ── 2. applications: admins (owner/support/finance; not moderators: PII) read; a pending row is decided once.
GRANT SELECT ON applications TO moz_app;--> statement-breakpoint
GRANT UPDATE (status, reviewed_by, reviewed_at, rejection_reason, shop_id, updated_at) ON applications TO moz_app;--> statement-breakpoint
CREATE POLICY applications_admin_read ON applications AS PERMISSIVE FOR SELECT TO moz_app
  USING ((SELECT app_admin_role()) IN ('owner', 'support', 'finance'));--> statement-breakpoint
CREATE POLICY applications_admin_decide ON applications AS PERMISSIVE FOR UPDATE TO moz_app
  USING (status = 'pending' AND (SELECT app_admin_role()) IN ('owner', 'support', 'finance'))
  WITH CHECK (reviewed_by = (SELECT app_user_id()) AND reviewed_at = now() AND (
    (status = 'rejected' AND (SELECT app_admin_role()) IN ('owner', 'support'))
    OR (status = 'approved' AND (SELECT app_admin_role()) IN ('owner', 'finance'))));--> statement-breakpoint
-- The web role may not rewrite what the applicant sent (column grant) nor re-open a decision (policy USING).

-- ── 3. application_notes: append-only, by the admin as themself.
REVOKE ALL ON application_notes FROM PUBLIC, moz_auth;--> statement-breakpoint
REVOKE ALL ON application_notes FROM moz_app;--> statement-breakpoint
GRANT SELECT ON application_notes TO moz_app;--> statement-breakpoint
GRANT INSERT (id, application_id, author_id, body) ON application_notes TO moz_app;--> statement-breakpoint
REVOKE UPDATE, TRUNCATE, REFERENCES, TRIGGER ON application_notes FROM moz_worker;--> statement-breakpoint
ALTER TABLE application_notes ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE application_notes FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY application_notes_admin_read ON application_notes AS PERMISSIVE FOR SELECT TO moz_app
  USING ((SELECT app_admin_role()) IN ('owner', 'support', 'finance'));--> statement-breakpoint
CREATE POLICY application_notes_admin_insert ON application_notes AS PERMISSIVE FOR INSERT TO moz_app
  WITH CHECK ((SELECT app_admin_role()) IN ('owner', 'support', 'finance')
              AND author_id = (SELECT app_user_id()));--> statement-breakpoint
CREATE TRIGGER application_notes_append_only BEFORE UPDATE ON application_notes
  FOR EACH ROW EXECUTE FUNCTION reject_mutation();--> statement-breakpoint

-- ── 4. plans: admin owner/finance read; created only at activation (H1); renewal moves expires_on later.
REVOKE ALL ON plans FROM PUBLIC, moz_auth;--> statement-breakpoint
REVOKE ALL ON plans FROM moz_app;--> statement-breakpoint
GRANT SELECT ON plans TO moz_app;--> statement-breakpoint
GRANT INSERT (shop_id, type, starts_on, expires_on) ON plans TO moz_app;--> statement-breakpoint
GRANT UPDATE (expires_on, updated_at) ON plans TO moz_app;--> statement-breakpoint
REVOKE TRUNCATE, REFERENCES, TRIGGER ON plans FROM moz_worker;--> statement-breakpoint
ALTER TABLE plans ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE plans FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY plans_admin_read ON plans AS PERMISSIVE FOR SELECT TO moz_app
  USING ((SELECT app_admin_role()) IN ('owner', 'finance'));--> statement-breakpoint
CREATE POLICY plans_team_read ON plans AS PERMISSIVE FOR SELECT TO moz_app
  USING (shop_id = (SELECT app_shop_id()) AND (SELECT app_in_shop()));--> statement-breakpoint
CREATE POLICY plans_admin_activate ON plans AS PERMISSIVE FOR INSERT TO moz_app
  WITH CHECK ((SELECT app_admin_role()) IN ('owner', 'finance') AND app_activating(shop_id));--> statement-breakpoint
CREATE POLICY plans_admin_renew ON plans AS PERMISSIVE FOR UPDATE TO moz_app
  USING ((SELECT app_admin_role()) IN ('owner', 'finance'))
  WITH CHECK ((SELECT app_admin_role()) IN ('owner', 'finance'));--> statement-breakpoint
CREATE TRIGGER plans_set_updated_at BEFORE UPDATE ON plans
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.plans_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF NEW.shop_id <> OLD.shop_id OR NEW.type <> OLD.type OR NEW.starts_on <> OLD.starts_on
     OR OLD.expires_on IS NULL OR NEW.expires_on IS NULL OR NEW.expires_on <= OLD.expires_on THEN
    RAISE EXCEPTION 'plans: only a monthly plan''s expiry moves, and only later' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.plans_guard() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER plans_guard BEFORE UPDATE ON plans
  FOR EACH ROW EXECUTE FUNCTION public.plans_guard();--> statement-breakpoint
CREATE TRIGGER plans_no_delete BEFORE DELETE ON plans
  FOR EACH ROW EXECUTE FUNCTION reject_mutation();--> statement-breakpoint
CREATE TRIGGER plans_no_truncate BEFORE TRUNCATE ON plans
  FOR EACH STATEMENT EXECUTE FUNCTION reject_mutation();--> statement-breakpoint

-- ── 5. payments: admin owner/finance record (as themself) and read; append-only for every role (M2).
REVOKE ALL ON payments FROM PUBLIC, moz_auth;--> statement-breakpoint
REVOKE ALL ON payments FROM moz_app;--> statement-breakpoint
GRANT SELECT ON payments TO moz_app;--> statement-breakpoint
GRANT INSERT (id, shop_id, kind, amount_pence, method, reference, paid_on, period_start, period_end, recorded_by)
  ON payments TO moz_app;--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON payments FROM moz_worker;--> statement-breakpoint
ALTER TABLE payments ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE payments FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY payments_admin_read ON payments AS PERMISSIVE FOR SELECT TO moz_app
  USING ((SELECT app_admin_role()) IN ('owner', 'finance'));--> statement-breakpoint
CREATE POLICY payments_admin_record ON payments AS PERMISSIVE FOR INSERT TO moz_app
  WITH CHECK ((SELECT app_admin_role()) IN ('owner', 'finance') AND recorded_by = (SELECT app_user_id()));--> statement-breakpoint
-- A paid date is a UK calendar day within the last year and never in the future (LOW: lower bound).
CREATE OR REPLACE FUNCTION public.payments_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  today date := (now() AT TIME ZONE 'Europe/London')::date;
BEGIN
  IF NEW.paid_on > today OR NEW.paid_on < today - interval '1 year' OR NEW.created_at <> now() THEN
    RAISE EXCEPTION 'payments: the paid date must be today or within the last year' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.payments_guard() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER payments_guard BEFORE INSERT ON payments
  FOR EACH ROW EXECUTE FUNCTION public.payments_guard();--> statement-breakpoint
CREATE TRIGGER payments_append_only BEFORE UPDATE OR DELETE ON payments
  FOR EACH ROW EXECUTE FUNCTION reject_mutation();--> statement-breakpoint
CREATE TRIGGER payments_no_truncate BEFORE TRUNCATE ON payments
  FOR EACH STATEMENT EXECUTE FUNCTION reject_mutation();--> statement-breakpoint

-- ── 6. invoice_counter: +1 inside the issuing transaction (insert 1 the first time), owner/finance only.
REVOKE ALL ON invoice_counter FROM PUBLIC, moz_auth;--> statement-breakpoint
REVOKE ALL ON invoice_counter FROM moz_app;--> statement-breakpoint
GRANT SELECT, INSERT (id, last), UPDATE (last) ON invoice_counter TO moz_app;--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON invoice_counter FROM moz_worker;--> statement-breakpoint
ALTER TABLE invoice_counter ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE invoice_counter FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY invoice_counter_admin ON invoice_counter AS PERMISSIVE FOR ALL TO moz_app
  USING ((SELECT app_admin_role()) IN ('owner', 'finance'))
  WITH CHECK ((SELECT app_admin_role()) IN ('owner', 'finance'));--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.invoice_counter_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' OR (TG_OP = 'INSERT' AND NEW.last <> 1)
     OR (TG_OP = 'UPDATE' AND (NEW.id <> OLD.id OR NEW.last <> OLD.last + 1)) THEN
    RAISE EXCEPTION 'invoice_counter: the counter only moves on by one' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.invoice_counter_guard() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER invoice_counter_guard BEFORE INSERT OR UPDATE OR DELETE ON invoice_counter
  FOR EACH ROW EXECUTE FUNCTION public.invoice_counter_guard();--> statement-breakpoint
CREATE TRIGGER invoice_counter_no_truncate BEFORE TRUNCATE ON invoice_counter
  FOR EACH STATEMENT EXECUTE FUNCTION reject_mutation();--> statement-breakpoint
-- Invoker rights, as shop_receipt_counters_has_receipt (0029): the issuer (owner/finance) reads invoices.
CREATE OR REPLACE FUNCTION public.invoice_counter_has_invoice() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.invoices i WHERE i.seq = NEW.last) THEN
    RAISE EXCEPTION 'invoice_counter: invoice % was never written', NEW.last
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NULL;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.invoice_counter_has_invoice() FROM PUBLIC;--> statement-breakpoint
CREATE CONSTRAINT TRIGGER invoice_counter_has_invoice AFTER INSERT OR UPDATE ON invoice_counter
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.invoice_counter_has_invoice();--> statement-breakpoint

-- ── 7. invoices: owner/finance issue and read; the shop's own owner reads its invoices; legal columns immutable
--    for every role; the worker fills the PDF columns only; emailed_at is set once.
REVOKE ALL ON invoices FROM PUBLIC, moz_auth;--> statement-breakpoint
REVOKE ALL ON invoices FROM moz_app;--> statement-breakpoint
GRANT SELECT ON invoices TO moz_app;--> statement-breakpoint
GRANT INSERT (id, number, seq, shop_id, payment_id, issued_on, supply_date, description, total_pence, net_pence,
  vat_pence, vat_rate_bps, supplier, customer, billing_email) ON invoices TO moz_app;--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON invoices FROM moz_worker;--> statement-breakpoint
GRANT UPDATE (pdf_key, pdf_ready_at, emailed_at) ON invoices TO moz_worker;--> statement-breakpoint
ALTER TABLE invoices ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE invoices FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY invoices_admin_read ON invoices AS PERMISSIVE FOR SELECT TO moz_app
  USING ((SELECT app_admin_role()) IN ('owner', 'finance'));--> statement-breakpoint
CREATE POLICY invoices_shop_owner_read ON invoices AS PERMISSIVE FOR SELECT TO moz_app
  USING (shop_id = (SELECT app_shop_id()) AND (SELECT app_shop_role()) = 'owner');--> statement-breakpoint
CREATE POLICY invoices_admin_issue ON invoices AS PERMISSIVE FOR INSERT TO moz_app
  WITH CHECK ((SELECT app_admin_role()) IN ('owner', 'finance'));--> statement-breakpoint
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
    RETURN NEW;
  END IF;
  IF (to_jsonb(NEW) - ARRAY['pdf_key', 'pdf_ready_at', 'emailed_at'])
       IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['pdf_key', 'pdf_ready_at', 'emailed_at'])
     OR (OLD.emailed_at IS NOT NULL AND NEW.emailed_at IS DISTINCT FROM OLD.emailed_at) THEN
    RAISE EXCEPTION 'invoices: an issued invoice does not change (a credit note corrects it)'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.invoices_guard() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER invoices_guard BEFORE INSERT OR UPDATE ON invoices
  FOR EACH ROW EXECUTE FUNCTION public.invoices_guard();--> statement-breakpoint
CREATE TRIGGER invoices_no_delete BEFORE DELETE ON invoices
  FOR EACH ROW EXECUTE FUNCTION reject_mutation();--> statement-breakpoint
CREATE TRIGGER invoices_no_truncate BEFORE TRUNCATE ON invoices
  FOR EACH STATEMENT EXECUTE FUNCTION reject_mutation();--> statement-breakpoint

-- ── 8. invoice_settings (H2): admin owner writes, owner/finance read; the service audits every change.
REVOKE ALL ON invoice_settings FROM PUBLIC, moz_auth;--> statement-breakpoint
REVOKE ALL ON invoice_settings FROM moz_app;--> statement-breakpoint
GRANT SELECT ON invoice_settings TO moz_app;--> statement-breakpoint
GRANT INSERT (id, supplier_name, supplier_address, company_number, vat_registered, vat_number, vat_rate_bps,
  updated_by) ON invoice_settings TO moz_app;--> statement-breakpoint
GRANT UPDATE (supplier_name, supplier_address, company_number, vat_registered, vat_number, vat_rate_bps,
  updated_by, updated_at) ON invoice_settings TO moz_app;--> statement-breakpoint
REVOKE UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON invoice_settings FROM moz_worker;--> statement-breakpoint
ALTER TABLE invoice_settings ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE invoice_settings FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY invoice_settings_admin_read ON invoice_settings AS PERMISSIVE FOR SELECT TO moz_app
  USING ((SELECT app_admin_role()) IN ('owner', 'finance'));--> statement-breakpoint
CREATE POLICY invoice_settings_owner_insert ON invoice_settings AS PERMISSIVE FOR INSERT TO moz_app
  WITH CHECK ((SELECT app_admin_role()) = 'owner' AND updated_by = (SELECT app_user_id()));--> statement-breakpoint
CREATE POLICY invoice_settings_owner_update ON invoice_settings AS PERMISSIVE FOR UPDATE TO moz_app
  USING ((SELECT app_admin_role()) = 'owner')
  WITH CHECK ((SELECT app_admin_role()) = 'owner' AND updated_by = (SELECT app_user_id()) AND updated_at = now());--> statement-breakpoint

-- ── 9. H1: activation inserts into existing tables, bound to the application approved in this transaction.
--    shops/nfc_tags keep their owner/support write policies unchanged; these add INSERT for owner/finance only.
CREATE POLICY shops_admin_activate ON shops AS PERMISSIVE FOR INSERT TO moz_app
  WITH CHECK ((SELECT app_admin_role()) IN ('owner', 'finance') AND app_activating(id));--> statement-breakpoint
CREATE POLICY nfc_tags_admin_activate ON nfc_tags AS PERMISSIVE FOR INSERT TO moz_app
  WITH CHECK ((SELECT app_admin_role()) IN ('owner', 'finance') AND app_activating(shop_id));--> statement-breakpoint
CREATE POLICY loyalty_programs_admin_activate ON loyalty_programs AS PERMISSIVE FOR INSERT TO moz_app
  WITH CHECK ((SELECT app_admin_role()) IN ('owner', 'finance') AND app_activating(shop_id)
              AND version = 1 AND created_by = (SELECT app_user_id()));--> statement-breakpoint
CREATE POLICY staff_invites_admin_activate ON staff_invites AS PERMISSIVE FOR INSERT TO moz_app
  WITH CHECK ((SELECT app_admin_role()) IN ('owner', 'finance') AND role = 'owner' AND app_activating(shop_id));--> statement-breakpoint
-- M5: admin owner/support re-issue the owner invite while the shop has no active owner (the guard allows only a
-- re-send: new token, 7 days, one more send). Finance may re-send only an owner invite it issued itself: the
-- `email:shop-activated` job runs as the activating admin and mints the token it mails (no raw token is stored).
CREATE POLICY staff_invites_admin_reissue ON staff_invites AS PERMISSIVE FOR UPDATE TO moz_app
  USING (role = 'owner'
         AND ((SELECT app_admin_role()) IN ('owner', 'support')
              OR ((SELECT app_admin_role()) = 'finance' AND invited_by = (SELECT app_user_id())))
         AND NOT EXISTS (SELECT 1 FROM shop_staff s WHERE s.shop_id = staff_invites.shop_id AND s.role = 'owner' AND s.active))
  WITH CHECK (role = 'owner' AND (SELECT app_admin_role()) IN ('owner', 'support', 'finance'));
