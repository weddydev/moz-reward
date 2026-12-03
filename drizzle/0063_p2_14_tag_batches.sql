-- P2-14 (admin QR & NFC batches, docs/phases/P2-14-plan.md; DECISIONS 3 Dec "P2-14 design"):
-- * nfc_tags.public_id: each tag's own unguessable ID (80 random bits) in its URL `/t/<public_id>`. The column
--   default draws one per existing row (volatile default = per-row value). tag_uid (hardware) becomes optional.
-- * nfc_tag_status gains `generated` and `shipped` before `active`. All pending migrations run in ONE transaction
--   and PG refuses an enum value added in it until commit, so no DDL in this run uses them as literals (KI-201);
--   plpgsql bodies are fine (planned at first call).
-- * nfc_tag_batches: admin owner/support make a batch for 1–100 shops × 1–50 tags (≤ 500); the `pdf:tag-batch`
--   job writes its tags in one transaction, renders the sheet and marks it ready (generating → ready only).
-- * nfc_tags_fixed: a tag's id, shop, public ID and batch never change (a tag URL always lands on one shop).
-- * nfc_tags_batch_guard: a batch tag is inserted only while its batch is generating, for one of its shops.
-- * admin_tasks.replacement_tag_id: "mark sent" links a spare tag of the same shop to an open replacement task,
--   once; closing the task leaves it as it was.
-- * resolve_nfc_tag(text) (definer, moz_rls): a tag ID → its shop's code, for the public `/t/<id>` page.
-- * record_nfc_arrival stamps in-service tags only (not generated/shipped spares).
-- Locking rule: the new FKs and CHECK on existing tables are NOT VALID (every existing row passes: the new columns
-- are null or drawn by the default; validated by the next migration); their indexes are in drizzle/concurrent/0063_*.
-- The volatile default rewrites nfc_tags once (a few rows per shop) under the 5 s lock timeout.
SET lock_timeout = '5s';--> statement-breakpoint
CREATE TYPE "public"."nfc_tag_batch_status" AS ENUM('generating', 'ready');--> statement-breakpoint
ALTER TYPE "public"."nfc_tag_status" ADD VALUE 'generated' BEFORE 'active';--> statement-breakpoint
ALTER TYPE "public"."nfc_tag_status" ADD VALUE 'shipped' BEFORE 'active';--> statement-breakpoint
CREATE TABLE "nfc_tag_batches" (
	"id" uuid PRIMARY KEY NOT NULL,
	"status" "nfc_tag_batch_status" DEFAULT 'generating' NOT NULL,
	"shop_ids" uuid[] NOT NULL,
	"tags_per_shop" smallint NOT NULL,
	"sheet_key" text,
	"created_by" uuid,
	"ready_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "nfc_tag_batches_size" CHECK (cardinality("nfc_tag_batches"."shop_ids") BETWEEN 1 AND 100 AND "nfc_tag_batches"."tags_per_shop" BETWEEN 1 AND 50
          AND cardinality("nfc_tag_batches"."shop_ids") * "nfc_tag_batches"."tags_per_shop" <= 500),
	CONSTRAINT "nfc_tag_batches_ready_iff_sheet" CHECK (("nfc_tag_batches"."status" = 'ready') = ("nfc_tag_batches"."sheet_key" IS NOT NULL AND "nfc_tag_batches"."ready_at" IS NOT NULL))
);
--> statement-breakpoint
ALTER TABLE "nfc_tags" ALTER COLUMN "tag_uid" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "admin_tasks" ADD COLUMN "replacement_tag_id" uuid;--> statement-breakpoint
ALTER TABLE "nfc_tags" ADD COLUMN "public_id" text DEFAULT left(md5(gen_random_uuid()::text), 20) NOT NULL;--> statement-breakpoint
ALTER TABLE "nfc_tags" ADD COLUMN "batch_id" uuid;--> statement-breakpoint
ALTER TABLE "nfc_tag_batches" ADD CONSTRAINT "nfc_tag_batches_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "nfc_tag_batches_created_at_idx" ON "nfc_tag_batches" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "nfc_tag_batches_created_by_idx" ON "nfc_tag_batches" USING btree ("created_by");--> statement-breakpoint
ALTER TABLE "admin_tasks" ADD CONSTRAINT "admin_tasks_replacement_tag_id_nfc_tags_id_fk" FOREIGN KEY ("replacement_tag_id") REFERENCES "public"."nfc_tags"("id") ON DELETE restrict ON UPDATE no action NOT VALID;--> statement-breakpoint
ALTER TABLE "nfc_tags" ADD CONSTRAINT "nfc_tags_batch_id_nfc_tag_batches_id_fk" FOREIGN KEY ("batch_id") REFERENCES "public"."nfc_tag_batches"("id") ON DELETE restrict ON UPDATE no action NOT VALID;--> statement-breakpoint
ALTER TABLE "nfc_tags" ADD CONSTRAINT "nfc_tags_public_id_format" CHECK ("nfc_tags"."public_id" ~ '^[0-9a-f]{20}$') NOT VALID;--> statement-breakpoint

-- ── nfc_tag_batches ──────────────────────────────────────────────────────────────────────────────────────────
REVOKE ALL ON nfc_tag_batches FROM PUBLIC, moz_auth;--> statement-breakpoint
REVOKE UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON nfc_tag_batches FROM moz_app;--> statement-breakpoint
GRANT UPDATE (status, sheet_key, ready_at, updated_at) ON nfc_tag_batches TO moz_app;--> statement-breakpoint
REVOKE TRUNCATE, REFERENCES, TRIGGER ON nfc_tag_batches FROM moz_worker;--> statement-breakpoint
ALTER TABLE nfc_tag_batches ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE nfc_tag_batches FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY nfc_tag_batches_admin_read ON nfc_tag_batches AS PERMISSIVE FOR SELECT TO moz_app
  USING ((SELECT app_admin_role()) IN ('owner', 'support'));--> statement-breakpoint
CREATE POLICY nfc_tag_batches_admin_create ON nfc_tag_batches AS PERMISSIVE FOR INSERT TO moz_app
  WITH CHECK ((SELECT app_admin_role()) IN ('owner', 'support') AND status = 'generating'
              AND sheet_key IS NULL AND ready_at IS NULL AND created_by = (SELECT app_user_id()));--> statement-breakpoint
CREATE POLICY nfc_tag_batches_admin_ready ON nfc_tag_batches AS PERMISSIVE FOR UPDATE TO moz_app
  USING ((SELECT app_admin_role()) IN ('owner', 'support'))
  WITH CHECK ((SELECT app_admin_role()) IN ('owner', 'support'));--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.nfc_tag_batches_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF NOT (OLD.status = 'generating' AND NEW.status = 'ready' AND NEW.ready_at = now()
          AND NEW.sheet_key = 'tag-sheets/' || NEW.id::text || '.pdf') THEN
    RAISE EXCEPTION 'nfc_tag_batches: a batch only moves from generating to ready, with its sheet'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.nfc_tag_batches_guard() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER nfc_tag_batches_guard BEFORE UPDATE ON nfc_tag_batches
  FOR EACH ROW EXECUTE FUNCTION public.nfc_tag_batches_guard();--> statement-breakpoint
CREATE TRIGGER nfc_tag_batches_set_updated_at BEFORE UPDATE ON nfc_tag_batches
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint

-- ── nfc_tags: fixed identity, batch inserts ─────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.nfc_tags_fixed() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.shop_id IS DISTINCT FROM OLD.shop_id
     OR NEW.public_id IS DISTINCT FROM OLD.public_id OR NEW.batch_id IS DISTINCT FROM OLD.batch_id THEN
    RAISE EXCEPTION 'nfc_tags: a tag''s shop, ID and batch never change'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.nfc_tags_fixed() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER nfc_tags_fixed BEFORE UPDATE ON nfc_tags
  FOR EACH ROW EXECUTE FUNCTION public.nfc_tags_fixed();--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.nfc_tags_batch_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF NEW.batch_id IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM public.nfc_tag_batches b
       WHERE b.id = NEW.batch_id AND b.status = 'generating' AND NEW.shop_id = ANY (b.shop_ids)) THEN
    RAISE EXCEPTION 'nfc_tags: a batch tag belongs to one of a generating batch''s shops'
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.batch_id IS NOT NULL AND NEW.status::text <> 'generated' THEN
    RAISE EXCEPTION 'nfc_tags: a batch tag starts as generated' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.nfc_tags_batch_guard() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER nfc_tags_batch_guard BEFORE INSERT ON nfc_tags
  FOR EACH ROW EXECUTE FUNCTION public.nfc_tags_batch_guard();--> statement-breakpoint

-- ── admin_tasks: "mark sent" links the replacement tag once ─────────────────────────────────────────────────
GRANT UPDATE (replacement_tag_id) ON admin_tasks TO moz_app;--> statement-breakpoint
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
$$;--> statement-breakpoint

-- ── record_nfc_arrival: in-service tags only ────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.record_nfc_arrival(p_shop_id uuid)
RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  today CONSTANT date := (now() AT TIME ZONE 'Europe/London')::date;
  n integer;
BEGIN
  UPDATE public.nfc_tags SET last_arrival_on = today
  WHERE shop_id = p_shop_id AND status::text IN ('active', 'replacement_requested', 'replacement_sent')
    AND last_arrival_on IS DISTINCT FROM today;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END;
$$;--> statement-breakpoint

-- ── resolve_nfc_tag: the public tag URL ─────────────────────────────────────────────────────────────────────
GRANT SELECT (public_id) ON nfc_tags TO moz_rls;--> statement-breakpoint
GRANT SELECT (shop_code) ON shops TO moz_rls;--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.resolve_nfc_tag(p_public_id text)
RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT s.shop_code
  FROM public.nfc_tags t
  JOIN public.shops s ON s.id = t.shop_id
  WHERE p_public_id ~ '^[0-9a-f]{20}$' AND t.public_id = p_public_id AND s.status <> 'pending'
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.resolve_nfc_tag(text) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.resolve_nfc_tag(text) TO moz_app;--> statement-breakpoint
GRANT CREATE ON SCHEMA public TO moz_rls;--> statement-breakpoint
ALTER FUNCTION public.resolve_nfc_tag(text) OWNER TO moz_rls;--> statement-breakpoint
REVOKE CREATE ON SCHEMA public FROM moz_rls;
