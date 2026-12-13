-- fix-seed-reset (13 Dec 2026, staging): nfc_tag_batches.created_by is ON DELETE SET NULL, but nfc_tag_batches_guard
-- (0063, 0112, 0133) refused that UPDATE, so deleting any user who had made a tag batch failed: the staging demo reset
-- (`moz-seed-reset`, C-38) stopped at "delete from users" once a demo admin had made a batch.
-- The guard now lets exactly the FK's own action through: created_by goes from a user to NULL, every other column is
-- unchanged, and the UPDATE runs inside a trigger (pg_trigger_depth() > 1: the referential action), never as a direct
-- UPDATE (still refused, as before). The rest of the body is 0133's, unchanged.
-- contract: none needed (CREATE OR REPLACE keeps the function's signature, owner and grants; it only allows the
-- referential action the schema already declares).
SET lock_timeout = '5s';--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.nfc_tag_batches_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF OLD.created_by IS NOT NULL AND NEW.created_by IS NULL AND pg_trigger_depth() > 1
     AND NEW.id = OLD.id AND NEW.status = OLD.status AND NEW.shop_ids = OLD.shop_ids
     AND NEW.tags_per_shop = OLD.tags_per_shop AND NEW.sheet_key IS NOT DISTINCT FROM OLD.sheet_key
     AND NEW.ready_at IS NOT DISTINCT FROM OLD.ready_at AND NEW.created_at = OLD.created_at
     AND NEW.updated_at = OLD.updated_at THEN
    RETURN NEW;
  END IF;
  IF OLD.status = 'generating' AND NEW.status = 'generating' THEN
    IF NEW.created_by IS NOT NULL AND NEW.created_by = public.app_user_id()
       AND NEW.shop_ids = OLD.shop_ids AND NEW.tags_per_shop = OLD.tags_per_shop
       AND NEW.sheet_key IS NULL AND NEW.ready_at IS NULL AND NEW.created_at = OLD.created_at
       AND (OLD.updated_at <= now() - interval '10 minutes'
            OR EXISTS (SELECT 1 FROM public.file_jobs_failed('pdf/tag-batch', ARRAY[OLD.id::text]))) THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'nfc_tag_batches: only an admin regenerating a batch stuck for 10 minutes (or failed) may take it over'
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
