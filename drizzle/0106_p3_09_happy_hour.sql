-- P3-09 Happy hour gold (PRODUCT §6, §9, §10; DECISIONS 6 Dec "P3-09 Happy hour gold"):
-- * loyalty_programs.happy_hours: the windows belong to the versioned programme (rows are never updated, 0024), so a
--   request's multiplier is the one in force at its requested_at. The default is "none", so every existing version
--   reads as no happy hour. The shape CHECK is NOT VALID here (lint rule for an existing table); 0107 validates it
--   (every existing row has the default, which passes). Overlaps and the 3-a-day limit are the service's rule.
-- * happy_hour_notices: the optional start notice, written by the worker only. One row per shop and window run
--   (unique), `sending` with its shop_notices slot (kind happy_hour, counting at send_at) or `skipped` (cap / plan,
--   no slot). shop_notices_cap now checks a happy-hour slot against its notice, and a slot that still counts can't
--   be deleted (shop_notices_happy_hour_release), so no writer can drop a slot and still send.
-- * shop_happy_hours(): visitors and customers read only the happy hours in force at a time for the shops on a feed
--   page (badges), through moz_rls (no other programme column).
-- * No customer data (recipients' inbox rows are notifications, already covered by the DSAR export and erasure).
-- contract: none needed (a new column with a default, a new table, one function replaced, a new definer).
SET lock_timeout = '5s';--> statement-breakpoint
CREATE TABLE "happy_hour_notices" (
	"id" uuid PRIMARY KEY NOT NULL,
	"shop_id" uuid NOT NULL,
	"starts_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone NOT NULL,
	"percent" smallint NOT NULL,
	"send_at" timestamp with time zone NOT NULL,
	"status" text NOT NULL,
	"skip_reason" text,
	"recipient_count" integer DEFAULT 0 NOT NULL,
	"send_cursor" uuid,
	"sent_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "happy_hour_notices_shape" CHECK ("happy_hour_notices"."status" IN ('sending', 'sent', 'skipped')
          AND ("happy_hour_notices"."status" = 'skipped') = ("happy_hour_notices"."skip_reason" IS NOT NULL)
          AND ("happy_hour_notices"."skip_reason" IS NULL OR "happy_hour_notices"."skip_reason" IN ('cap', 'plan'))
          AND ("happy_hour_notices"."status" = 'sent') = ("happy_hour_notices"."sent_at" IS NOT NULL)
          AND "happy_hour_notices"."percent" IN (150, 200, 300)
          AND "happy_hour_notices"."ends_at" > "happy_hour_notices"."starts_at"
          AND "happy_hour_notices"."send_at" >= "happy_hour_notices"."starts_at" AND "happy_hour_notices"."send_at" < "happy_hour_notices"."ends_at"
          AND "happy_hour_notices"."recipient_count" >= 0)
);
--> statement-breakpoint
ALTER TABLE "loyalty_programs" ADD COLUMN "happy_hours" jsonb DEFAULT '{"paused": false, "notify": false, "windows": []}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "happy_hour_notices" ADD CONSTRAINT "happy_hour_notices_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "happy_hour_notices_window_uq" ON "happy_hour_notices" USING btree ("shop_id","starts_at");--> statement-breakpoint
CREATE INDEX "happy_hour_notices_due_idx" ON "happy_hour_notices" USING btree ("send_at") WHERE "happy_hour_notices"."status" = 'sending';--> statement-breakpoint
ALTER TABLE "loyalty_programs" ADD CONSTRAINT "loyalty_programs_happy_hours_shape" CHECK (jsonb_typeof("loyalty_programs"."happy_hours") = 'object' AND COALESCE(jsonb_typeof("loyalty_programs"."happy_hours"->'paused'), '') = 'boolean' AND COALESCE(jsonb_typeof("loyalty_programs"."happy_hours"->'notify'), '') = 'boolean' AND COALESCE(jsonb_typeof("loyalty_programs"."happy_hours"->'windows'), '') = 'array' AND COALESCE(jsonb_array_length(CASE WHEN jsonb_typeof("loyalty_programs"."happy_hours"->'windows') = 'array' THEN "loyalty_programs"."happy_hours"->'windows' END), 99) <= 21 AND NOT jsonb_path_exists("loyalty_programs"."happy_hours", '$.windows[*] ? (!exists(@.day) || !exists(@.start) || !exists(@.end) || !exists(@.percent) || @.day.type() != "number" || @.start.type() != "string" || @.end.type() != "string" || @.percent.type() != "number" || !(@.day == 1 || @.day == 2 || @.day == 3 || @.day == 4 || @.day == 5 || @.day == 6 || @.day == 7) || !(@.percent == 150 || @.percent == 200 || @.percent == 300) || !(@.start like_regex "^([01][0-9]|2[0-3]):[0-5][0-9]$") || !(@.end like_regex "^([01][0-9]|2[0-3]):[0-5][0-9]$") || @.end <= @.start)')) NOT VALID;--> statement-breakpoint

-- ── happy_hour_notices: grants and RLS (the worker writes; the shop's team may read its own) ─────────────────
REVOKE ALL ON happy_hour_notices FROM PUBLIC, moz_auth, moz_app;--> statement-breakpoint
REVOKE TRUNCATE, REFERENCES, TRIGGER ON happy_hour_notices FROM moz_worker;--> statement-breakpoint
GRANT SELECT ON happy_hour_notices TO moz_app;--> statement-breakpoint
ALTER TABLE happy_hour_notices ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE happy_hour_notices FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY happy_hour_notices_team_read ON happy_hour_notices AS PERMISSIVE FOR SELECT TO moz_app
  USING (shop_id = (SELECT app_read_shop_id()));--> statement-breakpoint
CREATE TRIGGER happy_hour_notices_set_updated_at BEFORE UPDATE ON happy_hour_notices
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint

-- ── happy_hour_notices: the guard ───────────────────────────────────────────────────────────────────────────
CREATE FUNCTION public.happy_hour_notices_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status NOT IN ('sending', 'skipped') OR NEW.recipient_count <> 0 OR NEW.send_cursor IS NOT NULL
       OR NEW.sent_at IS NOT NULL THEN
      RAISE EXCEPTION 'happy_hour_notices: a new notice is sending or skipped, with nothing sent'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
  END IF;
  IF (NEW.id, NEW.shop_id, NEW.starts_at, NEW.ends_at, NEW.percent, NEW.send_at, NEW.skip_reason, NEW.created_at)
     IS DISTINCT FROM
     (OLD.id, OLD.shop_id, OLD.starts_at, OLD.ends_at, OLD.percent, OLD.send_at, OLD.skip_reason, OLD.created_at) THEN
    RAISE EXCEPTION 'happy_hour_notices: a notice''s shop, window, send time and reason never change'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.recipient_count < OLD.recipient_count THEN
    RAISE EXCEPTION 'happy_hour_notices: the recipient count never goes down'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF OLD.status IN ('sent', 'skipped') THEN
    IF (to_jsonb(NEW) - 'updated_at') IS DISTINCT FROM (to_jsonb(OLD) - 'updated_at') THEN
      RAISE EXCEPTION 'happy_hour_notices: a finished notice does not change'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT (OLD.status = 'sending' AND NEW.status = 'sent') THEN
    RAISE EXCEPTION 'happy_hour_notices: % → % is not a step a notice takes', OLD.status, NEW.status
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.happy_hour_notices_guard() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER happy_hour_notices_guard BEFORE INSERT OR UPDATE ON happy_hour_notices
  FOR EACH ROW EXECUTE FUNCTION public.happy_hour_notices_guard();--> statement-breakpoint

-- A notice that goes out holds its slot at its send time, checked at commit.
CREATE FUNCTION public.happy_hour_notices_hold_slot() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.happy_hour_notices h WHERE h.id = NEW.id AND h.status <> 'skipped')
     AND NOT EXISTS (
       SELECT 1 FROM public.shop_notices n, public.happy_hour_notices h
        WHERE h.id = NEW.id AND n.kind = 'happy_hour' AND n.ref_id = h.id
          AND n.shop_id = h.shop_id AND n.counts_at = h.send_at) THEN
    RAISE EXCEPTION 'happy_hour_notices: a start notice that goes out holds a slot of the shop''s notice cap'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.happy_hour_notices_hold_slot() FROM PUBLIC;--> statement-breakpoint
CREATE CONSTRAINT TRIGGER happy_hour_notices_hold_slot AFTER INSERT ON happy_hour_notices
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.happy_hour_notices_hold_slot();--> statement-breakpoint

-- A happy-hour slot leaves only with its notice (checked at commit).
CREATE FUNCTION public.shop_notices_happy_hour_release() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF OLD.kind = 'happy_hour' AND EXISTS (
       SELECT 1 FROM public.happy_hour_notices h
        WHERE h.id = OLD.ref_id AND h.status <> 'skipped'
          AND NOT EXISTS (SELECT 1 FROM public.shop_notices n
                           WHERE n.kind = 'happy_hour' AND n.ref_id = h.id AND n.shop_id = h.shop_id
                             AND n.counts_at = h.send_at)) THEN
    RAISE EXCEPTION 'shop_notices: a happy-hour notice that went out keeps its slot'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.shop_notices_happy_hour_release() FROM PUBLIC;--> statement-breakpoint
CREATE CONSTRAINT TRIGGER shop_notices_happy_hour_release AFTER DELETE ON shop_notices
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.shop_notices_happy_hour_release();--> statement-breakpoint

-- ── shop_notices_cap: a happy-hour slot counts at its notice's send time ────────────────────────────────────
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

-- ── shop_happy_hours(): the happy hours in force at p_at, for the badges on a feed page ─────────────────────
-- The version active at p_at is the highest whose active_from <= p_at, else the first (programme.ts versionAt).
-- Only shops whose offers are listed (PRODUCT §15 "offer-listing": active, expiring, grace, restricted; a restricted
-- shop still awards gold, multiplier included), at most 100 ids per call.
CREATE FUNCTION public.shop_happy_hours(p_shop_ids uuid[], p_at timestamptz)
RETURNS TABLE (shop_id uuid, happy_hours jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF public.app_scope() IS NULL OR public.app_scope() NOT IN ('public', 'customer') THEN
    RAISE EXCEPTION 'shop_happy_hours: visitors and customers only' USING ERRCODE = '42501';
  END IF;
  IF p_at IS NULL OR p_shop_ids IS NULL OR cardinality(p_shop_ids) > 100 THEN
    RAISE EXCEPTION 'shop_happy_hours: invalid arguments' USING ERRCODE = '22023';
  END IF;
  RETURN QUERY
    SELECT s.id,
           COALESCE(
             (SELECT lp.happy_hours FROM public.loyalty_programs lp
               WHERE lp.shop_id = s.id AND lp.active_from <= p_at
               ORDER BY lp.version DESC LIMIT 1),
             (SELECT lp.happy_hours FROM public.loyalty_programs lp
               WHERE lp.shop_id = s.id ORDER BY lp.version LIMIT 1))
      FROM public.shops s
     WHERE s.id = ANY (p_shop_ids) AND s.status IN ('active', 'expiring', 'grace', 'restricted')
       AND EXISTS (SELECT 1 FROM public.loyalty_programs lp WHERE lp.shop_id = s.id);
END;
$$;--> statement-breakpoint
GRANT SELECT (happy_hours, active_from) ON loyalty_programs TO moz_rls;--> statement-breakpoint
GRANT CREATE ON SCHEMA public TO moz_rls;--> statement-breakpoint
ALTER FUNCTION public.shop_happy_hours(uuid[], timestamptz) OWNER TO moz_rls;--> statement-breakpoint
REVOKE CREATE ON SCHEMA public FROM moz_rls;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.shop_happy_hours(uuid[], timestamptz) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.shop_happy_hours(uuid[], timestamptz) TO moz_app;
