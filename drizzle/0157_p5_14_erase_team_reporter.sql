-- P5-14 fu-A-privacy item 5 (docs/plans/fu-A-privacy.md; P4-A close security review S2): 0129 cuts a reporter's id when
-- customer_profiles is erased, but a shop team member reports feedback too, and one who never joined a shop as a
-- customer has no profile, so their id stayed on the report (COMPLIANCE §2.6 "Moderation records"). As
-- users_erase_complaints (0140): the account's own erasing update cuts it. 0129's trigger stays (it also handles the
-- seller's side); an account with a profile runs both, with the same result. customer_erase (moz_erasure) is the only
-- role whose erasing update succeeds here; its grants and policy on moderation_reports are 0129's.
-- Expand only: the running release works unchanged. The trigger comes first and the backfill second (users, then
-- reports: the order an erasure takes), so no erasure falls between the two.
SET lock_timeout = '5s';--> statement-breakpoint
CREATE FUNCTION public.moderation_erase_reporter() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  UPDATE public.moderation_reports r SET reporter_id = NULL WHERE r.reporter_id = NEW.id;
  RETURN NULL;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.moderation_erase_reporter() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER users_erase_moderation_reports AFTER UPDATE OF erased_at ON users
  FOR EACH ROW WHEN (OLD.erased_at IS NULL AND NEW.erased_at IS NOT NULL)
  EXECUTE FUNCTION public.moderation_erase_reporter();--> statement-breakpoint

-- Reports whose reporter is already erased (idempotent: a second run finds none; no row is deleted). Run as moz_erasure:
-- under FORCE RLS the migrating role would match no row. The test runs the block between the markers as written.
-- backfill:begin
SET LOCAL ROLE moz_erasure;--> statement-breakpoint
UPDATE public.moderation_reports r SET reporter_id = NULL
  FROM public.users u
 WHERE u.id = r.reporter_id AND u.erased_at IS NOT NULL;--> statement-breakpoint
RESET ROLE;
-- backfill:end
