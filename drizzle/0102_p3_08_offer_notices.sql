-- P3-08 step B: an offer's notification through the shop's notice cap (P3-04 `notify`; PRODUCT §9, §14; COMPLIANCE §3;
-- DECISIONS 6 Dec "P3-08 step B"):
-- * offer_notices: one per offer, created when an offer with `notify` is published (by whoever may manage offers),
--   together with its shop_notices slot counting at the offer's start. The send job (moz_worker) moves it scheduled →
--   sending → sent page by page behind a cursor (two workers can't send twice), or scheduled → not_sent when the offer
--   isn't running at its start or the plan no longer allows it (the worker then frees the slot).
-- * A manager may delete a scheduled one with its slot: the start moved (it is taken again at the new start) or the
--   offer ended before it went. offer_notices_guard holds the clock-free invariants; offer_notices_hold_slot (deferred)
--   and shop_notices_offer_release (deferred) keep every notice that still counts tied to its slot at its send time, so
--   no writer can drop a slot and still send. shop_notices_cap now also checks an offer's slot against its notice.
-- * No customer data (recipients' inbox rows are notifications, already covered by the DSAR export and erasure).
-- contract: none needed (a new table; one function replaced, one policy added).
SET lock_timeout = '5s';--> statement-breakpoint
CREATE TABLE "offer_notices" (
	"offer_id" uuid PRIMARY KEY NOT NULL,
	"shop_id" uuid NOT NULL,
	"send_at" timestamp with time zone NOT NULL,
	"status" text DEFAULT 'scheduled' NOT NULL,
	"recipient_count" integer DEFAULT 0 NOT NULL,
	"send_cursor" uuid,
	"sent_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "offer_notices_status_shape" CHECK ("offer_notices"."status" IN ('scheduled', 'sending', 'sent', 'not_sent')
          AND ("offer_notices"."status" = 'sent') = ("offer_notices"."sent_at" IS NOT NULL)
          AND "offer_notices"."recipient_count" >= 0)
);
--> statement-breakpoint
ALTER TABLE "offer_notices" ADD CONSTRAINT "offer_notices_offer_id_offers_id_fk" FOREIGN KEY ("offer_id") REFERENCES "public"."offers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "offer_notices" ADD CONSTRAINT "offer_notices_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "offer_notices_shop_idx" ON "offer_notices" USING btree ("shop_id");--> statement-breakpoint
CREATE INDEX "offer_notices_due_idx" ON "offer_notices" USING btree ("send_at") WHERE "offer_notices"."status" IN ('scheduled', 'sending');--> statement-breakpoint

-- ── grants and RLS ──────────────────────────────────────────────────────────────────────────────────────────
REVOKE ALL ON offer_notices FROM PUBLIC, moz_auth, moz_app;--> statement-breakpoint
REVOKE TRUNCATE, REFERENCES, TRIGGER ON offer_notices FROM moz_worker;--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON offer_notices TO moz_app;--> statement-breakpoint
ALTER TABLE offer_notices ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE offer_notices FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY offer_notices_team_read ON offer_notices AS PERMISSIVE FOR SELECT TO moz_app
  USING (shop_id = (SELECT app_read_shop_id()));--> statement-breakpoint
CREATE POLICY offer_notices_manager_insert ON offer_notices AS PERMISSIVE FOR INSERT TO moz_app
  WITH CHECK (shop_id = (SELECT app_shop_id()) AND (SELECT app_can_manage_offers()));--> statement-breakpoint
CREATE POLICY offer_notices_manager_delete ON offer_notices AS PERMISSIVE FOR DELETE TO moz_app
  USING (shop_id = (SELECT app_shop_id()) AND (SELECT app_can_manage_offers()) AND status = 'scheduled');--> statement-breakpoint
CREATE POLICY shop_notices_offer_delete ON shop_notices AS PERMISSIVE FOR DELETE TO moz_app
  USING (shop_id = (SELECT app_shop_id()) AND kind = 'offer' AND (SELECT app_can_manage_offers())
         AND EXISTS (SELECT 1 FROM offer_notices o
                      WHERE o.offer_id = shop_notices.ref_id AND o.shop_id = shop_notices.shop_id
                        AND o.status = 'scheduled'));--> statement-breakpoint
CREATE TRIGGER offer_notices_set_updated_at BEFORE UPDATE ON offer_notices
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint

-- ── offer_notices: the guard ────────────────────────────────────────────────────────────────────────────────
CREATE FUNCTION public.offer_notices_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF current_user = 'moz_app' AND (NEW.status <> 'scheduled' OR NEW.recipient_count <> 0
         OR NEW.send_cursor IS NOT NULL OR NEW.sent_at IS NOT NULL) THEN
      RAISE EXCEPTION 'offer_notices: a new offer notice is scheduled, with nothing sent'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NOT EXISTS (
         SELECT 1 FROM public.offers o
          WHERE o.id = NEW.offer_id AND o.shop_id = NEW.shop_id AND o.notify AND o.status = 'live'
            AND o.audience <> 'private' AND o.removed_at IS NULL AND o.ended_at IS NULL) THEN
      RAISE EXCEPTION 'offer_notices: a notice is for the shop''s own live offer that asked for one'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
  END IF;
  IF (NEW.offer_id, NEW.shop_id, NEW.send_at, NEW.created_at)
     IS DISTINCT FROM (OLD.offer_id, OLD.shop_id, OLD.send_at, OLD.created_at) THEN
    RAISE EXCEPTION 'offer_notices: a notice''s offer, shop and send time never change'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.recipient_count < OLD.recipient_count THEN
    RAISE EXCEPTION 'offer_notices: the recipient count never goes down'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF OLD.status IN ('sent', 'not_sent') THEN
    IF (to_jsonb(NEW) - 'updated_at') IS DISTINCT FROM (to_jsonb(OLD) - 'updated_at') THEN
      RAISE EXCEPTION 'offer_notices: a finished notice does not change'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
       (OLD.status = 'scheduled' AND NEW.status IN ('sending', 'sent', 'not_sent'))
       OR (OLD.status = 'sending' AND NEW.status = 'sent')) THEN
    RAISE EXCEPTION 'offer_notices: % → % is not a step a notice takes', OLD.status, NEW.status
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.offer_notices_guard() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER offer_notices_guard BEFORE INSERT OR UPDATE ON offer_notices
  FOR EACH ROW EXECUTE FUNCTION public.offer_notices_guard();--> statement-breakpoint

-- Every offer notice goes in with its slot at its send time, checked at commit.
CREATE FUNCTION public.offer_notices_hold_slot() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.offer_notices o WHERE o.offer_id = NEW.offer_id AND o.status <> 'not_sent')
     AND NOT EXISTS (
       SELECT 1 FROM public.shop_notices n, public.offer_notices o
        WHERE o.offer_id = NEW.offer_id AND n.kind = 'offer' AND n.ref_id = o.offer_id
          AND n.shop_id = o.shop_id AND n.counts_at = o.send_at) THEN
    RAISE EXCEPTION 'offer_notices: an offer notice holds a slot of the shop''s notice cap'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.offer_notices_hold_slot() FROM PUBLIC;--> statement-breakpoint
CREATE CONSTRAINT TRIGGER offer_notices_hold_slot AFTER INSERT ON offer_notices
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.offer_notices_hold_slot();--> statement-breakpoint

-- An offer's slot leaves only with its notice, or once the notice wasn't sent (checked at commit, so a moved start can
-- delete and take the slot again in one transaction).
CREATE FUNCTION public.shop_notices_offer_release() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF OLD.kind = 'offer' AND EXISTS (
       SELECT 1 FROM public.offer_notices o
        WHERE o.offer_id = OLD.ref_id AND o.status <> 'not_sent'
          AND NOT EXISTS (SELECT 1 FROM public.shop_notices n
                           WHERE n.kind = 'offer' AND n.ref_id = o.offer_id AND n.shop_id = o.shop_id
                             AND n.counts_at = o.send_at)) THEN
    RAISE EXCEPTION 'shop_notices: an offer notice that still counts keeps its slot'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.shop_notices_offer_release() FROM PUBLIC;--> statement-breakpoint
CREATE CONSTRAINT TRIGGER shop_notices_offer_release AFTER DELETE ON shop_notices
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.shop_notices_offer_release();--> statement-breakpoint

-- ── shop_notices_cap: an offer's slot counts at its notice's send time ──────────────────────────────────────
CREATE OR REPLACE FUNCTION public.shop_notices_cap() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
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
$$;
