-- P5-14 (P2-12 security review L7): the credit note guard also checks the VAT amount against the rate. Until now it
-- checked the rate and net + VAT = total, so an app bug could have written a wrong, append-only legal record. The body
-- is 0165's with that one check added; owner, grants and trigger stay.
-- contract: none needed (the release still running computes the same split, src/lib/billing.ts vatSplit; notes already
-- issued are not read again, and the PDF update is not checked).
SET lock_timeout = '5s';--> statement-breakpoint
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
    -- P5-14: the same split as vatSplit in src/lib/billing.ts (net rounded to the nearest minor unit, VAT the rest).
    IF NEW.vat_rate_bps IS NOT NULL AND NEW.vat_pence IS DISTINCT FROM
         NEW.total_pence - round(NEW.total_pence::numeric * 10000 / (10000 + NEW.vat_rate_bps))::integer THEN
      RAISE EXCEPTION 'credit_notes: the VAT of a credit note is its total''s share at the invoice''s rate'
        USING ERRCODE = 'check_violation';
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
$$;
