-- P2-06 QR & NFC kit (PRODUCT §14; DECISIONS 1 Dec "P2-06 step B"):
-- * admin_tasks: work for the platform team. An owner's "request replacement" opens an `nfc_replacement` task for
--   one of the shop's current tags; `admin_tasks_open_tag_uq` keeps it to one open task per tag (a second request
--   finds it). RLS: the shop's team reads its own shop's tasks, its owner opens them (as themself); admins read all,
--   admin owner/support close them (P2-14's QR & NFC page). admin_tasks_guard: a task's tag is one of its shop's
--   current tags; a request only opens a task; a close is open → done/cancelled, stamped now by the caller.
-- * nfc_tags: the owner may move one of the shop's tags from active to replacement_requested, nothing else
--   (policy nfc_tags_owner_request + nfc_tags_shop_guard; admins keep nfc_tags_admin_write).
-- * nfc_tags.last_arrival_on + record_nfc_arrival(shop): the landing page stamps today's UK date on the shop's
--   current tags when a visit arrives with `src=nfc` (PRODUCT §14 "date of the last visit that arrived with
--   src=nfc"). The page runs as an anonymous visitor (public scope), so it calls this function: owned by moz_rls
--   (NOLOGIN owner of the SECURITY DEFINER helpers), EXECUTE for moz_app, and it can only set that one column to
--   today, on that shop's tags that aren't replaced. The web calls it at most once per shop per day (Redis).
-- contract: none needed (new table, enums, policies, triggers and function; one new nullable column; nothing dropped).
SET lock_timeout = '5s';--> statement-breakpoint
CREATE TYPE "public"."admin_task_kind" AS ENUM('nfc_replacement');--> statement-breakpoint
CREATE TYPE "public"."admin_task_status" AS ENUM('open', 'done', 'cancelled');--> statement-breakpoint
CREATE TABLE "admin_tasks" (
	"id" uuid PRIMARY KEY NOT NULL,
	"kind" "admin_task_kind" NOT NULL,
	"status" "admin_task_status" DEFAULT 'open' NOT NULL,
	"shop_id" uuid NOT NULL,
	"nfc_tag_id" uuid,
	"requested_by" uuid,
	"closed_at" timestamp with time zone,
	"closed_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "admin_tasks_nfc_has_tag" CHECK ("admin_tasks"."kind" <> 'nfc_replacement' OR "admin_tasks"."nfc_tag_id" IS NOT NULL),
	CONSTRAINT "admin_tasks_closed_iff_not_open" CHECK (("admin_tasks"."status" = 'open') = ("admin_tasks"."closed_at" IS NULL))
);
--> statement-breakpoint
ALTER TABLE "nfc_tags" ADD COLUMN "last_arrival_on" date;--> statement-breakpoint
ALTER TABLE "admin_tasks" ADD CONSTRAINT "admin_tasks_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "admin_tasks" ADD CONSTRAINT "admin_tasks_nfc_tag_id_nfc_tags_id_fk" FOREIGN KEY ("nfc_tag_id") REFERENCES "public"."nfc_tags"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "admin_tasks" ADD CONSTRAINT "admin_tasks_requested_by_users_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "admin_tasks" ADD CONSTRAINT "admin_tasks_closed_by_users_id_fk" FOREIGN KEY ("closed_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "admin_tasks_open_tag_uq" ON "admin_tasks" USING btree ("nfc_tag_id") WHERE "admin_tasks"."status" = 'open' AND "admin_tasks"."kind" = 'nfc_replacement';--> statement-breakpoint
CREATE INDEX "admin_tasks_open_idx" ON "admin_tasks" USING btree ("created_at") WHERE "admin_tasks"."status" = 'open';--> statement-breakpoint
CREATE INDEX "admin_tasks_shop_id_idx" ON "admin_tasks" USING btree ("shop_id");--> statement-breakpoint
CREATE INDEX "admin_tasks_nfc_tag_id_idx" ON "admin_tasks" USING btree ("nfc_tag_id");--> statement-breakpoint
CREATE INDEX "admin_tasks_requested_by_idx" ON "admin_tasks" USING btree ("requested_by");--> statement-breakpoint
CREATE INDEX "admin_tasks_closed_by_idx" ON "admin_tasks" USING btree ("closed_by");--> statement-breakpoint

-- ── admin_tasks ───────────────────────────────────────────────────────────────────────────────────────────────
REVOKE ALL ON admin_tasks FROM PUBLIC, moz_auth;--> statement-breakpoint
REVOKE UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON admin_tasks FROM moz_app;--> statement-breakpoint
GRANT UPDATE (status, closed_at, closed_by, updated_at) ON admin_tasks TO moz_app;--> statement-breakpoint
REVOKE TRUNCATE, REFERENCES, TRIGGER ON admin_tasks FROM moz_worker;--> statement-breakpoint
ALTER TABLE admin_tasks ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE admin_tasks FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY admin_tasks_shop_read ON admin_tasks AS PERMISSIVE FOR SELECT TO moz_app
  USING (shop_id = (SELECT app_shop_id()) AND (SELECT app_in_shop()));--> statement-breakpoint
CREATE POLICY admin_tasks_owner_request ON admin_tasks AS PERMISSIVE FOR INSERT TO moz_app
  WITH CHECK (kind = 'nfc_replacement' AND status = 'open'
              AND shop_id = (SELECT app_shop_id()) AND (SELECT app_shop_role()) = 'owner'
              AND requested_by = (SELECT app_user_id()));--> statement-breakpoint
CREATE POLICY admin_tasks_admin_read ON admin_tasks AS PERMISSIVE FOR SELECT TO moz_app
  USING ((SELECT app_is_admin()));--> statement-breakpoint
CREATE POLICY admin_tasks_admin_close ON admin_tasks AS PERMISSIVE FOR UPDATE TO moz_app
  USING ((SELECT app_admin_role()) IN ('owner', 'support'))
  WITH CHECK ((SELECT app_admin_role()) IN ('owner', 'support'));--> statement-breakpoint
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
         OR NEW.closed_by IS NOT NULL OR NEW.created_at <> now()) THEN
      RAISE EXCEPTION 'admin_tasks: a request may only open a task'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
  END IF;
  IF current_user = 'moz_app' AND NOT (
       OLD.status = 'open' AND NEW.status IN ('done', 'cancelled')
       AND NEW.closed_at = now() AND NEW.closed_by = (SELECT public.app_user_id())) THEN
    RAISE EXCEPTION 'admin_tasks: an admin may only close an open task, as themself'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.admin_tasks_guard() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER admin_tasks_guard BEFORE INSERT OR UPDATE ON admin_tasks
  FOR EACH ROW EXECUTE FUNCTION public.admin_tasks_guard();--> statement-breakpoint
CREATE TRIGGER admin_tasks_set_updated_at BEFORE UPDATE ON admin_tasks
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint

-- ── nfc_tags: the owner asks for a replacement ────────────────────────────────────────────────────────────────
CREATE POLICY nfc_tags_owner_request ON nfc_tags AS PERMISSIVE FOR UPDATE TO moz_app
  USING (shop_id = (SELECT app_shop_id()) AND (SELECT app_shop_role()) = 'owner' AND status = 'active')
  WITH CHECK (shop_id = (SELECT app_shop_id()) AND (SELECT app_shop_role()) = 'owner'
              AND status = 'replacement_requested');--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.nfc_tags_shop_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF current_user <> 'moz_app' OR (SELECT public.app_scope()) IS DISTINCT FROM 'shop' THEN
    RETURN NEW;
  END IF;
  IF (to_jsonb(NEW) - ARRAY['status', 'updated_at']) IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status', 'updated_at'])
     OR NOT (OLD.status = 'active' AND NEW.status = 'replacement_requested') THEN
    RAISE EXCEPTION 'nfc_tags: a shop may only ask for its tag''s replacement'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.nfc_tags_shop_guard() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER nfc_tags_shop_guard BEFORE UPDATE ON nfc_tags
  FOR EACH ROW EXECUTE FUNCTION public.nfc_tags_shop_guard();--> statement-breakpoint

-- ── nfc_tags.last_arrival_on: written by the landing page's definer only ─────────────────────────────────────
GRANT SELECT (id, shop_id, status, last_arrival_on), UPDATE (last_arrival_on) ON nfc_tags TO moz_rls;--> statement-breakpoint
CREATE POLICY nfc_tags_rls_arrival_read ON nfc_tags AS PERMISSIVE FOR SELECT TO moz_rls USING (true);--> statement-breakpoint
CREATE POLICY nfc_tags_rls_arrival ON nfc_tags AS PERMISSIVE FOR UPDATE TO moz_rls
  USING (status <> 'replaced') WITH CHECK (status <> 'replaced');--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.record_nfc_arrival(p_shop_id uuid)
RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  today CONSTANT date := (now() AT TIME ZONE 'Europe/London')::date;
  n integer;
BEGIN
  UPDATE public.nfc_tags SET last_arrival_on = today
  WHERE shop_id = p_shop_id AND status <> 'replaced' AND last_arrival_on IS DISTINCT FROM today;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.record_nfc_arrival(uuid) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.record_nfc_arrival(uuid) TO moz_app;--> statement-breakpoint
GRANT CREATE ON SCHEMA public TO moz_rls;--> statement-breakpoint
ALTER FUNCTION public.record_nfc_arrival(uuid) OWNER TO moz_rls;--> statement-breakpoint
REVOKE CREATE ON SCHEMA public FROM moz_rls;
