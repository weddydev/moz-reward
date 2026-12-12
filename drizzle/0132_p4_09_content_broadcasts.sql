-- P4-09 step D: platform broadcasts and the category-in-use count (PRODUCT §16; plan docs/plans/p4-09.md §3, §10
-- MUST 5, MUST 7, SHOULD 9, SHOULD 12, NOTE 18; COMPLIANCE §2.6 "Platform broadcasts"):
-- * broadcasts: an admin owner schedules one (title ≤ 60, body ≤ 300, plain text: no control or bidi-override
--   characters, no `http(s)://` or `www.`, the second wall behind the service's linkLike; the banner shows 1–14 days
--   after the send). Only an admin owner inserts (status scheduled, nothing sent, created_by = caller, by column
--   grant) and cancels (column grant on status, cancelled_by, cancelled_at). broadcasts_status_guard decides each
--   step by the database clock (clock_timestamp(), so a transaction begun before send_at can't cancel after it):
--   moz_app scheduled → cancelled only while send_at is ahead, cancelled_by = the caller; moz_worker scheduled →
--   sending → (sending, cursor and counts only) → sent, only once due (no scheduled → sent: a one-page broadcast
--   goes through sending in its transaction); sent and cancelled are final for every role; text and times never
--   change; counts never go down.
-- * Reads: the admin owner reads every broadcast; a shop's team, or an admin viewing as the shop
--   (app_read_shop_id()), reads a broadcast only once it is sent, delivered to that shop and its banner still shows
--   (the service selects title, body and show_until only; plan §3).
-- * broadcast_shops: which shops each broadcast reached; the send job inserts (ON CONFLICT DO NOTHING RETURNING),
--   nobody updates; the team reads its own shop's rows, the admin owner all.
-- * listing_category_in_use(slugs) (definer, owner moz_listing, which already reads listings' status and category;
--   moz_rls never reads listings, 0124): counts of pending_review/active listings per requested slug, for the
--   category editor; admin owner or moderator only, ≤ 30 slugs, each a valid slug.
-- * Retention: both tables 24 months after show_until (broadcasts_retention_guard repeats the retention job's rule).
--   No customer data (created_by/cancelled_by are admins, set null with the user), so nothing joins the DSAR export
--   or the erasure cascade; the team's inbox rows are notifications (12 months, already covered).
-- contract: none needed (two new tables, new functions and triggers on them; moz_listing gains EXECUTE on app_admin_role).
SET lock_timeout = '5s';--> statement-breakpoint
CREATE TABLE "broadcast_shops" (
	"broadcast_id" uuid NOT NULL,
	"shop_id" uuid NOT NULL,
	"delivered_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "broadcast_shops_broadcast_id_shop_id_pk" PRIMARY KEY("broadcast_id","shop_id")
);
--> statement-breakpoint
CREATE TABLE "broadcasts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"title" text NOT NULL,
	"body" text NOT NULL,
	"send_at" timestamp with time zone NOT NULL,
	"show_until" timestamp with time zone NOT NULL,
	"status" text DEFAULT 'scheduled' NOT NULL,
	"send_cursor" uuid,
	"shops_reached" integer DEFAULT 0 NOT NULL,
	"recipients" integer DEFAULT 0 NOT NULL,
	"created_by" uuid,
	"cancelled_by" uuid,
	"cancelled_at" timestamp with time zone,
	"sent_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "broadcasts_text" CHECK (char_length("broadcasts"."title") BETWEEN 1 AND 60
          AND char_length("broadcasts"."body") BETWEEN 1 AND 300
          AND char_length(btrim("broadcasts"."title")) > 0 AND char_length(btrim("broadcasts"."body")) > 0),
	CONSTRAINT "broadcasts_plain_text" CHECK ("broadcasts"."title" !~ '[\x01-\x1F\x7F\u200E\u200F\u202A-\u202E\u2066-\u2069]' AND "broadcasts"."body" !~ '[\x01-\x09\x0B-\x1F\x7F\u200E\u200F\u202A-\u202E\u2066-\u2069]'
          AND "broadcasts"."title" !~* '(https?://|www\.)' AND "broadcasts"."body" !~* '(https?://|www\.)'),
	CONSTRAINT "broadcasts_window" CHECK ("broadcasts"."send_at" < "broadcasts"."show_until"
          AND "broadcasts"."show_until" <= "broadcasts"."send_at" + interval '14 days'),
	CONSTRAINT "broadcasts_status_shape" CHECK ("broadcasts"."status" IN ('scheduled', 'sending', 'sent', 'cancelled')
          AND ("broadcasts"."status" = 'sent') = ("broadcasts"."sent_at" IS NOT NULL)
          AND ("broadcasts"."status" = 'cancelled') = ("broadcasts"."cancelled_at" IS NOT NULL)
          AND "broadcasts"."shops_reached" >= 0 AND "broadcasts"."recipients" >= 0)
);
--> statement-breakpoint
ALTER TABLE "broadcast_shops" ADD CONSTRAINT "broadcast_shops_broadcast_id_broadcasts_id_fk" FOREIGN KEY ("broadcast_id") REFERENCES "public"."broadcasts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "broadcast_shops" ADD CONSTRAINT "broadcast_shops_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "broadcasts" ADD CONSTRAINT "broadcasts_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "broadcasts" ADD CONSTRAINT "broadcasts_cancelled_by_users_id_fk" FOREIGN KEY ("cancelled_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "broadcast_shops_shop_idx" ON "broadcast_shops" USING btree ("shop_id","delivered_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "broadcasts_due_idx" ON "broadcasts" USING btree ("send_at") WHERE "broadcasts"."status" IN ('scheduled', 'sending');--> statement-breakpoint
CREATE INDEX "broadcasts_show_until_idx" ON "broadcasts" USING btree ("show_until");--> statement-breakpoint
CREATE INDEX "broadcasts_created_by_idx" ON "broadcasts" USING btree ("created_by");--> statement-breakpoint
CREATE INDEX "broadcasts_cancelled_by_idx" ON "broadcasts" USING btree ("cancelled_by");--> statement-breakpoint

-- ── grants and RLS ──────────────────────────────────────────────────────────────────────────────────────────
REVOKE ALL ON broadcasts, broadcast_shops FROM PUBLIC, moz_auth, moz_app;--> statement-breakpoint
REVOKE ALL ON broadcasts, broadcast_shops FROM moz_worker;--> statement-breakpoint
GRANT SELECT ON broadcasts TO moz_app;--> statement-breakpoint
GRANT INSERT (id, title, body, send_at, show_until, status, created_by) ON broadcasts TO moz_app;--> statement-breakpoint
GRANT UPDATE (status, cancelled_by, cancelled_at) ON broadcasts TO moz_app;--> statement-breakpoint
GRANT SELECT ON broadcast_shops TO moz_app;--> statement-breakpoint
GRANT SELECT, DELETE ON broadcasts TO moz_worker;--> statement-breakpoint
GRANT UPDATE (status, send_cursor, shops_reached, recipients, sent_at) ON broadcasts TO moz_worker;--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON broadcast_shops TO moz_worker;--> statement-breakpoint
ALTER TABLE broadcasts ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE broadcasts FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE broadcast_shops ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE broadcast_shops FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY broadcasts_admin_read ON broadcasts AS PERMISSIVE FOR SELECT TO moz_app
  USING ((SELECT app_admin_role()) = 'owner');--> statement-breakpoint
CREATE POLICY broadcasts_shop_read ON broadcasts AS PERMISSIVE FOR SELECT TO moz_app
  USING (status = 'sent' AND now() < show_until
         AND EXISTS (SELECT 1 FROM broadcast_shops s
                      WHERE s.broadcast_id = broadcasts.id AND s.shop_id = (SELECT app_read_shop_id())));--> statement-breakpoint
CREATE POLICY broadcasts_admin_insert ON broadcasts AS PERMISSIVE FOR INSERT TO moz_app
  WITH CHECK ((SELECT app_admin_role()) = 'owner' AND status = 'scheduled'
              AND created_by = (SELECT app_user_id()));--> statement-breakpoint
CREATE POLICY broadcasts_admin_cancel ON broadcasts AS PERMISSIVE FOR UPDATE TO moz_app
  USING ((SELECT app_admin_role()) = 'owner')
  WITH CHECK ((SELECT app_admin_role()) = 'owner');--> statement-breakpoint
CREATE POLICY broadcasts_worker ON broadcasts AS PERMISSIVE FOR ALL TO moz_worker
  USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY broadcast_shops_admin_read ON broadcast_shops AS PERMISSIVE FOR SELECT TO moz_app
  USING ((SELECT app_admin_role()) = 'owner');--> statement-breakpoint
CREATE POLICY broadcast_shops_shop_read ON broadcast_shops AS PERMISSIVE FOR SELECT TO moz_app
  USING (shop_id = (SELECT app_read_shop_id()));--> statement-breakpoint
CREATE POLICY broadcast_shops_worker ON broadcast_shops AS PERMISSIVE FOR ALL TO moz_worker
  USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE TRIGGER broadcasts_set_updated_at BEFORE UPDATE ON broadcasts
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint

-- ── broadcasts: the status guard (by the database clock) ───────────────────────────────────────────────────
CREATE FUNCTION public.broadcasts_status_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  t timestamptz := clock_timestamp();
BEGIN
  IF current_user NOT IN ('moz_app', 'moz_worker') THEN
    RETURN NEW; -- the migrator; a foreign key's SET NULL (runs as the table owner)
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF current_user <> 'moz_app' OR NEW.status <> 'scheduled' OR NEW.shops_reached <> 0 OR NEW.recipients <> 0
       OR NEW.send_cursor IS NOT NULL OR NEW.sent_at IS NOT NULL OR NEW.cancelled_at IS NOT NULL
       OR NEW.cancelled_by IS NOT NULL OR NEW.created_by IS DISTINCT FROM public.app_user_id() THEN
      RAISE EXCEPTION 'broadcasts: a new broadcast is scheduled by its admin owner, with nothing sent'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status IN ('sent', 'cancelled') THEN
    RAISE EXCEPTION 'broadcasts: a % broadcast does not change', OLD.status
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF (NEW.id, NEW.title, NEW.body, NEW.send_at, NEW.show_until, NEW.created_by, NEW.created_at)
     IS DISTINCT FROM (OLD.id, OLD.title, OLD.body, OLD.send_at, OLD.show_until, OLD.created_by, OLD.created_at) THEN
    RAISE EXCEPTION 'broadcasts: a broadcast''s text, times and author never change'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF current_user = 'moz_app' THEN
    IF NOT (OLD.status = 'scheduled' AND NEW.status = 'cancelled') THEN
      RAISE EXCEPTION 'broadcasts: an admin owner only cancels a scheduled broadcast'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF public.app_admin_role() IS DISTINCT FROM 'owner' OR NEW.cancelled_by IS NULL
       OR NEW.cancelled_by IS DISTINCT FROM public.app_user_id() THEN
      RAISE EXCEPTION 'broadcasts: the cancelling admin owner is the caller'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF OLD.send_at <= t THEN
      RAISE EXCEPTION 'broadcasts: a broadcast is cancelled only before its send time'
        USING ERRCODE = 'object_not_in_prerequisite_state';
    END IF;
    NEW.cancelled_at := t;
    RETURN NEW;
  END IF;

  -- moz_worker: the send, once due by the database clock.
  IF (NEW.cancelled_by, NEW.cancelled_at) IS DISTINCT FROM (OLD.cancelled_by, OLD.cancelled_at) THEN
    RAISE EXCEPTION 'broadcasts: only an admin owner cancels' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT ((OLD.status = 'scheduled' AND NEW.status = 'sending')
          OR (OLD.status = 'sending' AND NEW.status IN ('sending', 'sent'))) THEN
    RAISE EXCEPTION 'broadcasts: % → % is not a step a broadcast takes', OLD.status, NEW.status
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF OLD.send_at > t THEN
    RAISE EXCEPTION 'broadcasts: a broadcast sends only once its send time has come'
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  IF NEW.shops_reached < OLD.shops_reached OR NEW.recipients < OLD.recipients THEN
    RAISE EXCEPTION 'broadcasts: the counts never go down' USING ERRCODE = 'insufficient_privilege';
  END IF;
  NEW.sent_at := CASE WHEN NEW.status = 'sent' THEN t END;
  RETURN NEW;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.broadcasts_status_guard() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER broadcasts_status_guard BEFORE INSERT OR UPDATE ON broadcasts
  FOR EACH ROW EXECUTE FUNCTION public.broadcasts_status_guard();--> statement-breakpoint

-- ── retention (COMPLIANCE §2.6 "Platform broadcasts"): 24 months after the banner's last day ──────────────
-- src/server/repos/retention.ts repeats each condition. A cascade from a broadcast's delete runs as the owner.
CREATE FUNCTION public.broadcasts_retention_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  until timestamptz;
BEGIN
  IF current_user <> 'moz_worker' THEN
    RETURN OLD;
  END IF;
  IF TG_TABLE_NAME = 'broadcasts' THEN
    until := OLD.show_until;
  ELSE
    SELECT b.show_until INTO until FROM public.broadcasts b WHERE b.id = OLD.broadcast_id;
  END IF;
  IF until IS NULL OR until >= now() - interval '24 months' THEN
    RAISE EXCEPTION 'retention: % row is not past its retention period', TG_TABLE_NAME
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN OLD;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.broadcasts_retention_guard() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER broadcasts_retention_guard BEFORE DELETE ON broadcasts
  FOR EACH ROW EXECUTE FUNCTION public.broadcasts_retention_guard();--> statement-breakpoint
CREATE TRIGGER broadcast_shops_retention_guard BEFORE DELETE ON broadcast_shops
  FOR EACH ROW EXECUTE FUNCTION public.broadcasts_retention_guard();--> statement-breakpoint

-- ── listing_category_in_use: the category editor's "in use" counts (SHOULD 12) ─────────────────────────────
GRANT EXECUTE ON FUNCTION public.app_admin_role() TO moz_listing;--> statement-breakpoint
CREATE FUNCTION public.listing_category_in_use(slugs text[]) RETURNS TABLE (slug text, n integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF public.app_admin_role() IS NULL OR public.app_admin_role() NOT IN ('owner', 'moderator') THEN
    RAISE EXCEPTION 'listing_category_in_use: an admin owner or moderator only' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF slugs IS NULL OR coalesce(array_length(slugs, 1), 0) > 30 THEN
    RAISE EXCEPTION 'listing_category_in_use: up to 30 slugs' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF EXISTS (SELECT 1 FROM unnest(slugs) s(v) WHERE v IS NULL OR v !~ '^[a-z][a-z0-9_]{0,39}$') THEN
    RAISE EXCEPTION 'listing_category_in_use: a slug is lowercase letters, digits and _' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  RETURN QUERY
    SELECT q.v, (SELECT count(*)::integer FROM public.listings l
                  WHERE l.category = q.v AND l.status IN ('pending_review', 'active'))
      FROM (SELECT DISTINCT v FROM unnest(slugs) s(v)) q
     ORDER BY q.v;
END;
$$;--> statement-breakpoint
GRANT CREATE ON SCHEMA public TO moz_listing;--> statement-breakpoint
ALTER FUNCTION public.listing_category_in_use(text[]) OWNER TO moz_listing;--> statement-breakpoint
REVOKE CREATE ON SCHEMA public FROM moz_listing;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.listing_category_in_use(text[]) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.listing_category_in_use(text[]) TO moz_app;
