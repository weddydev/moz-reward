-- P2-16 step K (P2-C close code review L1; F1 verdict in docs/plans/P2-16.md "Tag batch Regenerate"): a batch whose
-- producer lost owner/support before its job ran stays "generating". An admin owner/support may "Regenerate" it once
-- it has been generating for 10 minutes: in one transaction the batch's producer (`created_by`) becomes that admin,
-- a fresh `pdf:tag-batch` job is written under their scope and the audit row names the old and new producer
-- (src/server/services/tag-batches.ts `regenerateTagBatch`). moz_app gets UPDATE on `created_by` only, and the guard
-- allows that change only to the admin making it, only on a batch still generating and untouched for 10 minutes;
-- generating → ready is unchanged. No table read in the conditions (KI-205).
SET lock_timeout = '5s';--> statement-breakpoint
GRANT UPDATE (created_by) ON nfc_tag_batches TO moz_app;--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.nfc_tag_batches_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF OLD.status = 'generating' AND NEW.status = 'generating' THEN
    IF NEW.created_by IS NOT NULL AND NEW.created_by = public.app_user_id()
       AND NEW.shop_ids = OLD.shop_ids AND NEW.tags_per_shop = OLD.tags_per_shop
       AND NEW.sheet_key IS NULL AND NEW.ready_at IS NULL AND NEW.created_at = OLD.created_at
       AND OLD.updated_at <= now() - interval '10 minutes' THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'nfc_tag_batches: only an admin regenerating a batch stuck for 10 minutes may take it over'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT (OLD.status = 'generating' AND NEW.status = 'ready' AND NEW.ready_at = now()
          AND NEW.sheet_key = 'tag-sheets/' || NEW.id::text || '.pdf') THEN
    RAISE EXCEPTION 'nfc_tag_batches: a batch only moves from generating to ready, with its sheet'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.nfc_tag_batches_guard() FROM PUBLIC;
