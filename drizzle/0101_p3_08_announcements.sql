-- P3-08 Announcements and the shop's notice cap (PRODUCT §9, §14 "Announcements", §15; COMPLIANCE §3; rules
-- src/lib/announcements.ts; DECISIONS 6 Dec "P3-08"):
-- * announcements: the owner composes one (title ≤ 60, body ≤ 300, optionally one of this shop's offers) to go now or
--   at a UK time (stored UTC). The team, or an admin's read-only view of the shop, reads them; only the owner inserts
--   (status scheduled, nothing counted yet) and cancels (scheduled → cancelled, stamped now(), before the send starts).
--   The send job (moz_worker) moves scheduled → sending → sent (or scheduled → not_sent when the shop's plan no longer
--   allows it), counting recipients page by page behind a cursor, so two workers can't send twice.
-- * announcements_guard holds the clock-free invariants: shop, author, text, link and send time never change (the
--   link and the author may only be cleared by their foreign keys); a finished row (sent, cancelled, not_sent) is
--   frozen; a linked offer is this shop's own; the count never goes down.
-- * shop_notices: the one ledger the cap counts, 2 per shop per rolling 7 days ((t − 168 h, t]): announcements, offer
--   notifications and happy-hour start notices, each at the moment it goes out (a scheduled announcement holds its
--   slot from scheduling, at its send time). shop_notices_cap takes the shop's notice lock (the same advisory lock the
--   service takes first) and refuses a row that would put any window holding it over 2, so parallel sends can't pass
--   the cap together whatever the caller. An announcement is inserted with its notice (deferred check at commit); the
--   owner deletes an announcement's notice only once it is cancelled, the worker when it is not sent.
-- * No customer data in either table (created_by is set null with the user), so nothing joins the DSAR export or
--   the erasure cascade; the recipients' inbox rows are notifications (already covered).
-- contract: none needed (two new tables; nothing existing changes).
SET lock_timeout = '5s';--> statement-breakpoint
CREATE TABLE "announcements" (
	"id" uuid PRIMARY KEY NOT NULL,
	"shop_id" uuid NOT NULL,
	"created_by" uuid,
	"title" text NOT NULL,
	"body" text NOT NULL,
	"offer_id" uuid,
	"send_at" timestamp with time zone NOT NULL,
	"status" text DEFAULT 'scheduled' NOT NULL,
	"recipient_count" integer DEFAULT 0 NOT NULL,
	"send_cursor" uuid,
	"sent_at" timestamp with time zone,
	"cancelled_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "announcements_text" CHECK (char_length("announcements"."title") BETWEEN 1 AND 60
          AND char_length("announcements"."body") BETWEEN 1 AND 300),
	CONSTRAINT "announcements_status_shape" CHECK ("announcements"."status" IN ('scheduled', 'sending', 'sent', 'cancelled', 'not_sent')
          AND ("announcements"."status" = 'sent') = ("announcements"."sent_at" IS NOT NULL)
          AND ("announcements"."status" = 'cancelled') = ("announcements"."cancelled_at" IS NOT NULL)
          AND "announcements"."recipient_count" >= 0)
);
--> statement-breakpoint
CREATE TABLE "shop_notices" (
	"id" uuid PRIMARY KEY NOT NULL,
	"shop_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"ref_id" uuid NOT NULL,
	"counts_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "shop_notices_kind" CHECK ("shop_notices"."kind" IN ('announcement', 'offer', 'happy_hour'))
);
--> statement-breakpoint
ALTER TABLE "announcements" ADD CONSTRAINT "announcements_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "announcements" ADD CONSTRAINT "announcements_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "announcements" ADD CONSTRAINT "announcements_offer_id_offers_id_fk" FOREIGN KEY ("offer_id") REFERENCES "public"."offers"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shop_notices" ADD CONSTRAINT "shop_notices_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "announcements_shop_send_idx" ON "announcements" USING btree ("shop_id","send_at");--> statement-breakpoint
CREATE INDEX "announcements_due_idx" ON "announcements" USING btree ("send_at") WHERE "announcements"."status" IN ('scheduled', 'sending');--> statement-breakpoint
CREATE INDEX "announcements_offer_idx" ON "announcements" USING btree ("offer_id");--> statement-breakpoint
CREATE INDEX "announcements_created_by_idx" ON "announcements" USING btree ("created_by");--> statement-breakpoint
CREATE UNIQUE INDEX "shop_notices_ref_uq" ON "shop_notices" USING btree ("kind","ref_id");--> statement-breakpoint
CREATE INDEX "shop_notices_shop_idx" ON "shop_notices" USING btree ("shop_id","counts_at");--> statement-breakpoint

-- ── grants and RLS ──────────────────────────────────────────────────────────────────────────────────────────
REVOKE ALL ON announcements, shop_notices FROM PUBLIC, moz_auth, moz_app;--> statement-breakpoint
REVOKE TRUNCATE, REFERENCES, TRIGGER ON announcements, shop_notices FROM moz_worker;--> statement-breakpoint
GRANT SELECT, INSERT ON announcements TO moz_app;--> statement-breakpoint
GRANT UPDATE (status, cancelled_at, updated_at) ON announcements TO moz_app;--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON shop_notices TO moz_app;--> statement-breakpoint
ALTER TABLE announcements ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE announcements FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE shop_notices ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE shop_notices FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY announcements_team_read ON announcements AS PERMISSIVE FOR SELECT TO moz_app
  USING (shop_id = (SELECT app_read_shop_id()));--> statement-breakpoint
CREATE POLICY announcements_owner_insert ON announcements AS PERMISSIVE FOR INSERT TO moz_app
  WITH CHECK (shop_id = (SELECT app_shop_id()) AND (SELECT app_shop_role()) = 'owner'
              AND created_by = (SELECT app_user_id()));--> statement-breakpoint
CREATE POLICY announcements_owner_cancel ON announcements AS PERMISSIVE FOR UPDATE TO moz_app
  USING (shop_id = (SELECT app_shop_id()) AND (SELECT app_shop_role()) = 'owner')
  WITH CHECK (shop_id = (SELECT app_shop_id()) AND (SELECT app_shop_role()) = 'owner');--> statement-breakpoint
CREATE POLICY shop_notices_team_read ON shop_notices AS PERMISSIVE FOR SELECT TO moz_app
  USING (shop_id = (SELECT app_read_shop_id()));--> statement-breakpoint
CREATE POLICY shop_notices_insert ON shop_notices AS PERMISSIVE FOR INSERT TO moz_app
  WITH CHECK (shop_id = (SELECT app_shop_id())
              AND ((kind = 'announcement' AND (SELECT app_shop_role()) = 'owner')
                   OR (kind = 'offer' AND (SELECT app_can_manage_offers()))));--> statement-breakpoint
CREATE POLICY shop_notices_cancelled_delete ON shop_notices AS PERMISSIVE FOR DELETE TO moz_app
  USING (shop_id = (SELECT app_shop_id()) AND kind = 'announcement' AND (SELECT app_shop_role()) = 'owner'
         AND EXISTS (SELECT 1 FROM announcements a
                      WHERE a.id = shop_notices.ref_id AND a.shop_id = shop_notices.shop_id
                        AND a.status = 'cancelled'));--> statement-breakpoint
CREATE TRIGGER announcements_set_updated_at BEFORE UPDATE ON announcements
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
CREATE TRIGGER shop_notices_set_updated_at BEFORE UPDATE ON shop_notices
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint

-- ── announcements: the guard ────────────────────────────────────────────────────────────────────────────────
CREATE FUNCTION public.announcements_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF current_user = 'moz_app' AND (NEW.status <> 'scheduled' OR NEW.recipient_count <> 0
         OR NEW.send_cursor IS NOT NULL OR NEW.sent_at IS NOT NULL OR NEW.cancelled_at IS NOT NULL) THEN
      RAISE EXCEPTION 'announcements: a new announcement is scheduled, with nothing sent'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NEW.offer_id IS NOT NULL AND NOT EXISTS (
         SELECT 1 FROM public.offers o WHERE o.id = NEW.offer_id AND o.shop_id = NEW.shop_id) THEN
      RAISE EXCEPTION 'announcements: a linked offer is the shop''s own'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
  END IF;
  IF (NEW.id, NEW.shop_id, NEW.title, NEW.body, NEW.send_at, NEW.created_at)
     IS DISTINCT FROM (OLD.id, OLD.shop_id, OLD.title, OLD.body, OLD.send_at, OLD.created_at)
     OR (NEW.offer_id IS DISTINCT FROM OLD.offer_id AND NEW.offer_id IS NOT NULL)
     OR (NEW.created_by IS DISTINCT FROM OLD.created_by AND NEW.created_by IS NOT NULL) THEN
    RAISE EXCEPTION 'announcements: an announcement''s shop, author, text, link and send time never change'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.recipient_count < OLD.recipient_count THEN
    RAISE EXCEPTION 'announcements: the recipient count never goes down'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF OLD.status IN ('sent', 'cancelled', 'not_sent') THEN
    IF (to_jsonb(NEW) - 'updated_at' - 'offer_id' - 'created_by')
       IS DISTINCT FROM (to_jsonb(OLD) - 'updated_at' - 'offer_id' - 'created_by') THEN
      RAISE EXCEPTION 'announcements: a finished announcement does not change'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
  END IF;
  IF current_user = 'moz_app' THEN
    IF NEW.status IS DISTINCT FROM OLD.status
       AND NOT (OLD.status = 'scheduled' AND NEW.status = 'cancelled' AND NEW.cancelled_at = now()) THEN
      RAISE EXCEPTION 'announcements: the owner only cancels a scheduled announcement, now'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
       (OLD.status = 'scheduled' AND NEW.status IN ('sending', 'sent', 'not_sent', 'cancelled'))
       OR (OLD.status = 'sending' AND NEW.status = 'sent')) THEN
    RAISE EXCEPTION 'announcements: % → % is not a step an announcement takes', OLD.status, NEW.status
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.announcements_guard() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER announcements_guard BEFORE INSERT OR UPDATE ON announcements
  FOR EACH ROW EXECUTE FUNCTION public.announcements_guard();--> statement-breakpoint

-- Every announcement goes in with its notice (the slot it holds), checked at commit.
CREATE FUNCTION public.announcements_hold_slot() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.shop_notices n
                  WHERE n.kind = 'announcement' AND n.ref_id = NEW.id AND n.shop_id = NEW.shop_id) THEN
    RAISE EXCEPTION 'announcements: an announcement holds a slot of the shop''s notice cap'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.announcements_hold_slot() FROM PUBLIC;--> statement-breakpoint
CREATE CONSTRAINT TRIGGER announcements_hold_slot AFTER INSERT ON announcements
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.announcements_hold_slot();--> statement-breakpoint

-- ── shop_notices: the cap, under the shop's notice lock ─────────────────────────────────────────────────────
CREATE FUNCTION public.shop_notices_cap() RETURNS trigger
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
       SELECT 1 FROM public.offers o WHERE o.id = NEW.ref_id AND o.shop_id = NEW.shop_id) THEN
    RAISE EXCEPTION 'shop_notices: an offer notice is for the shop''s own offer'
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
REVOKE ALL ON FUNCTION public.shop_notices_cap() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER shop_notices_cap BEFORE INSERT OR UPDATE ON shop_notices
  FOR EACH ROW EXECUTE FUNCTION public.shop_notices_cap();
