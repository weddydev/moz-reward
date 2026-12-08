-- P3-14 step H (human, 8 Dec: staff with offer rights keep spending the shop's 2 weekly notices; the owner's quota line
-- says who used each slot). `shop_notices.used_by` is the team member whose request took the slot. The database sets it
-- from the session's own user (`shop_notices_used_by`): the web role (moz_app) gets `app_user_id()`, which the insert
-- policy already ties to the owner (announcement) or a manager with offer rights (offer); every other role (the worker's
-- happy-hour notices) gets NULL; the app never sends it, so no caller names someone else. ON DELETE SET NULL clears it
-- when a user row is deleted (demo reset): `shop_notices_cap` now lets exactly that UPDATE through (used_by → NULL,
-- nothing else changed; no lock, no recount) and still refuses every other change. Security design check 8 Dec
-- (APPROVE WITH CHANGES: index, the SET NULL path, owner-only names in the service).
-- The FK is NOT VALID here and validated in 0119; its index is built CONCURRENTLY (drizzle/concurrent/0118_…).
-- contract: none needed (a new nullable column, its index and FK, two trigger functions; the reading code ships with it).
SET lock_timeout = '5s';--> statement-breakpoint
ALTER TABLE "shop_notices" ADD COLUMN "used_by" uuid;--> statement-breakpoint
ALTER TABLE "shop_notices" ADD CONSTRAINT "shop_notices_used_by_users_id_fk" FOREIGN KEY ("used_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action NOT VALID;--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.shop_notices_cap() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    -- P3-14 (0118): the one change a notice takes is `used_by` cleared (the FK's ON DELETE SET NULL when the user is
    -- deleted); nothing else moves, and it neither locks nor counts again.
    -- `pg_trigger_depth() > 1`: only an update fired by another trigger (the FK action) gets through, never a direct
    -- UPDATE from a role that holds the grant (moz_worker).
    IF pg_trigger_depth() > 1 AND NEW.used_by IS NULL AND OLD.used_by IS NOT NULL
       AND (NEW.id, NEW.shop_id, NEW.kind, NEW.ref_id, NEW.counts_at, NEW.created_at)
           IS NOT DISTINCT FROM (OLD.id, OLD.shop_id, OLD.kind, OLD.ref_id, OLD.counts_at, OLD.created_at) THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'shop_notices: a notice never changes' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.kind = 'announcement' AND NOT EXISTS (
       SELECT 1 FROM public.announcements a
        WHERE a.id = NEW.ref_id AND a.shop_id = NEW.shop_id AND a.send_at = NEW.counts_at
          AND a.status = 'scheduled') THEN
    RAISE EXCEPTION 'shop_notices: an announcement''s notice counts at its send time'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.kind = 'offer' AND NOT EXISTS (
       SELECT 1 FROM public.offer_notices o
        WHERE o.offer_id = NEW.ref_id AND o.shop_id = NEW.shop_id AND o.send_at = NEW.counts_at
          AND o.status = 'scheduled') THEN
    RAISE EXCEPTION 'shop_notices: an offer''s notice counts at its send time'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.kind = 'happy_hour' AND NOT EXISTS (
       SELECT 1 FROM public.happy_hour_notices h
        WHERE h.id = NEW.ref_id AND h.shop_id = NEW.shop_id AND h.send_at = NEW.counts_at
          AND h.status = 'sending' AND h.recipient_count = 0) THEN
    RAISE EXCEPTION 'shop_notices: a happy-hour notice counts at its send time'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- The same lock the service takes first (src/server/repos/announcements.ts lockShopNotices).
  PERFORM pg_advisory_xact_lock(hashtextextended('shop_notices:' || NEW.shop_id::text, 0));
  IF EXISTS (
       SELECT 1
         FROM (SELECT NEW.counts_at AS e
               UNION ALL
               SELECT n.counts_at FROM public.shop_notices n
                WHERE n.shop_id = NEW.shop_id AND n.counts_at > NEW.counts_at
                  AND n.counts_at < NEW.counts_at + interval '168 hours') ends
        WHERE (SELECT count(*) FROM public.shop_notices w
                WHERE w.shop_id = NEW.shop_id AND w.counts_at > ends.e - interval '168 hours'
                  AND w.counts_at <= ends.e) >= 2) THEN
    RAISE EXCEPTION 'shop_notices: at most 2 notices per shop in any 7 days'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint

CREATE OR REPLACE FUNCTION public.shop_notices_used_by() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.used_by := CASE WHEN current_user = 'moz_app' THEN public.app_user_id() ELSE NULL END;
  ELSIF NEW.used_by IS NOT NULL THEN
    -- Only clearing it (the FK's SET NULL, which shop_notices_cap lets through) changes it; never a new name.
    NEW.used_by := OLD.used_by;
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.shop_notices_used_by() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER shop_notices_used_by BEFORE INSERT OR UPDATE ON shop_notices
  FOR EACH ROW EXECUTE FUNCTION shop_notices_used_by();
