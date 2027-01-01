-- P5-14 (P4-A close security S5): the worker's own guard on deleting a decided moderation item now repeats the purge's
-- whole rule (src/server/repos/retention.ts moderationItems): no open appeal, no seller's suspension that names one of
-- its actions, and two years from the latest of its decision, its actions and its appeals' decisions. 0129's guard knew
-- only the first decision. Owner, grants and trigger stay.
-- contract: none needed (stricter for moz_worker only; the release still running already skips the same items).
SET lock_timeout = '5s';--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.moderation_items_retention_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF current_user = 'moz_worker'
     AND (OLD.status = 'open' OR OLD.decided_at >= now() - interval '2 years'
          OR EXISTS (SELECT 1 FROM public.moderation_actions a
                      WHERE a.item_id = OLD.id
                        AND (a.created_at >= now() - interval '2 years'
                             OR EXISTS (SELECT 1 FROM public.marketplace_suspensions s WHERE s.action_id = a.id)
                             OR EXISTS (SELECT 1 FROM public.moderation_appeals p
                                         WHERE p.action_id = a.id
                                           AND (p.status = 'open' OR p.decided_at >= now() - interval '2 years'))))) THEN
    RAISE EXCEPTION 'moderation_items: the worker deletes an item only 2 years after its last decision, with no appeal or suspension open'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN OLD;
END;
$$;
