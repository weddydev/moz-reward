-- P2-C close fix batch, code review M1 (P2-14): one spare tag could be linked to two open replacement requests (the
-- second then never completes). Two walls:
-- * the partial unique index admin_tasks_open_replacement_uq (replacement_tag_id WHERE status = 'open'), built
--   concurrently in drizzle/concurrent/0092_admin_tasks_open_replacement_uq.sql (an existing table), settles two
--   links at once;
-- * admin_tasks_guard (0063's body plus one check) refuses a link to a spare already on its way for another open
--   request, with the same SQLSTATE (23505) and constraint name, so the service maps both to one message.
-- contract: none needed (the replaced trigger function refuses one new case, a state the app never meant to write).
SET lock_timeout = '5s';--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.admin_tasks_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.kind = 'nfc_replacement' AND NOT EXISTS (
         SELECT 1 FROM public.nfc_tags t
         WHERE t.id = NEW.nfc_tag_id AND t.shop_id = NEW.shop_id AND t.status <> 'replaced') THEN
      RAISE EXCEPTION 'admin_tasks: a replacement names one of its shop''s current tags'
        USING ERRCODE = 'check_violation';
    END IF;
    IF current_user = 'moz_app' AND (NEW.status <> 'open' OR NEW.closed_at IS NOT NULL
         OR NEW.closed_by IS NOT NULL OR NEW.created_at <> now() OR NEW.replacement_tag_id IS NOT NULL) THEN
      RAISE EXCEPTION 'admin_tasks: a request may only open a task'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
  END IF;
  IF current_user <> 'moz_app' THEN
    RETURN NEW;
  END IF;
  -- An admin links the replacement tag to an open task, once: a spare (generated/shipped) tag of the same shop.
  IF OLD.status = 'open' AND NEW.status = 'open' THEN
    IF OLD.replacement_tag_id IS NULL AND NEW.replacement_tag_id IS NOT NULL
       AND NEW.closed_at IS NULL AND NEW.closed_by IS NULL
       AND NEW.replacement_tag_id <> NEW.nfc_tag_id
       AND EXISTS (SELECT 1 FROM public.nfc_tags t
                   WHERE t.id = NEW.replacement_tag_id AND t.shop_id = NEW.shop_id
                     AND t.status::text IN ('generated', 'shipped')) THEN
      -- P2-C close M1: not a spare already on its way for another open request (the partial unique index
      -- admin_tasks_open_replacement_uq settles two links at once; this names the same refusal).
      IF EXISTS (SELECT 1 FROM public.admin_tasks a
                  WHERE a.replacement_tag_id = NEW.replacement_tag_id AND a.status = 'open' AND a.id <> NEW.id) THEN
        RAISE EXCEPTION 'admin_tasks: that tag is already on its way for another request'
          USING ERRCODE = 'unique_violation', CONSTRAINT = 'admin_tasks_open_replacement_uq';
      END IF;
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'admin_tasks: a replacement tag is linked once, to a spare tag of the same shop'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT (OLD.status = 'open' AND NEW.status IN ('done', 'cancelled')
          AND NEW.closed_at = now() AND NEW.closed_by = (SELECT public.app_user_id())
          AND NEW.replacement_tag_id IS NOT DISTINCT FROM OLD.replacement_tag_id) THEN
    RAISE EXCEPTION 'admin_tasks: an admin may only close an open task, as themself'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint--> statement-breakpoint
