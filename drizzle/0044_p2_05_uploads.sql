-- P2-05: the hardened upload pipeline (SECURITY §8, ARCHITECTURE §8; security design check 30 Nov, DECISIONS
-- "P2-05 upload pipeline design" and "P2-05 upload rows"). Walls:
-- * uploads: the web (moz_app) may only issue a row for its own shop in its own name (`issued`, expiring within
--   10 minutes), mark it submitted (issued → submitted, once, with the object's ETag, within an hour of expiry),
--   attach a receipt photo to the approval in the same transaction, and release a logo/cover/gallery image no
--   longer in use. Everything else (processing, variants, discard, expiry) is the worker's (no RLS). Staff see and
--   make receipt photos only; the shop's photos and the reward image are the owner's (Settings). The incoming
--   object's key is derived from the row (`incoming/<shop_id>/<id>`), so no request can name a key.
-- * Composite (id, shop_id) keys from shops (logo, cover), shop_gallery and receipts: an image of one shop can never
--   be used by another. The shops and receipts keys are added NOT VALID (every existing row is NULL; validated by a
--   later migration, FOLLOWUPS); their indexes are built CONCURRENTLY (drizzle/concurrent/0044_…).
-- * shop_gallery: ≤ 6 rows per shop (positions 0–5, unique per shop, DEFERRABLE so a reorder can swap); the worker
--   adds rows, the owner reorders and removes them.
-- * shops guard (replaces 0023's function): logo_url/cover_url and the new upload ids are the worker's (the images
--   job sets them together); the owner may only clear a pair (remove the photo). quick_picks joins the owner's
--   Settings fields (P2-02 left it admin-only until this editor).
-- * receipts guard (replaces 0029's function): a photo must be this shop's `receipt` upload, attached in the same
--   transaction (C-96).
-- contract: CREATE OR REPLACE of two guard functions (same signatures, stricter or equal rules); new columns are
-- nullable with no default (metadata only); new FKs NOT VALID; nothing dropped.
SET lock_timeout = '5s';--> statement-breakpoint
CREATE TYPE "public"."upload_purpose" AS ENUM('logo', 'cover', 'gallery', 'reward', 'receipt');--> statement-breakpoint
CREATE TYPE "public"."upload_status" AS ENUM('issued', 'submitted', 'ready', 'rejected', 'failed', 'expired', 'discarded');--> statement-breakpoint
CREATE TABLE "uploads" (
	"id" uuid PRIMARY KEY NOT NULL,
	"shop_id" uuid NOT NULL,
	"requested_by" uuid,
	"purpose" "upload_purpose" NOT NULL,
	"content_type" text NOT NULL,
	"size" integer NOT NULL,
	"status" "upload_status" DEFAULT 'issued' NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"etag" text,
	"submitted_at" timestamp with time zone,
	"processed_at" timestamp with time zone,
	"variants" jsonb,
	"reason" text,
	"attached_at" timestamp with time zone,
	"released_at" timestamp with time zone,
	"discarded_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uploads_size" CHECK ("uploads"."size" BETWEEN 1 AND 8388608),
	CONSTRAINT "uploads_content_type" CHECK ("uploads"."content_type" IN ('image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif')),
	CONSTRAINT "uploads_reason_code" CHECK ("uploads"."reason" IS NULL OR "uploads"."reason" ~ '^[a-z_]{1,40}$'),
	CONSTRAINT "uploads_variants_array" CHECK ("uploads"."variants" IS NULL OR jsonb_typeof("uploads"."variants") = 'array'),
	CONSTRAINT "uploads_shape" CHECK (CASE "uploads"."status"
        WHEN 'issued' THEN "uploads"."etag" IS NULL AND "uploads"."submitted_at" IS NULL AND "uploads"."processed_at" IS NULL
          AND "uploads"."variants" IS NULL AND "uploads"."reason" IS NULL AND "uploads"."attached_at" IS NULL AND "uploads"."released_at" IS NULL
          AND "uploads"."discarded_at" IS NULL
        WHEN 'submitted' THEN "uploads"."etag" IS NOT NULL AND "uploads"."submitted_at" IS NOT NULL AND "uploads"."processed_at" IS NULL
          AND "uploads"."variants" IS NULL AND "uploads"."reason" IS NULL AND "uploads"."discarded_at" IS NULL
        WHEN 'ready' THEN "uploads"."etag" IS NOT NULL AND "uploads"."processed_at" IS NOT NULL AND "uploads"."variants" IS NOT NULL
          AND "uploads"."reason" IS NULL AND "uploads"."discarded_at" IS NULL
        WHEN 'expired' THEN "uploads"."submitted_at" IS NULL AND "uploads"."variants" IS NULL AND "uploads"."discarded_at" IS NOT NULL
        WHEN 'discarded' THEN "uploads"."reason" IS NOT NULL AND "uploads"."discarded_at" IS NOT NULL
        ELSE "uploads"."reason" IS NOT NULL AND "uploads"."processed_at" IS NOT NULL AND "uploads"."variants" IS NULL END)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "uploads_id_shop_uq" ON "uploads" USING btree ("id","shop_id");--> statement-breakpoint
CREATE TABLE "shop_gallery" (
	"id" uuid PRIMARY KEY NOT NULL,
	"shop_id" uuid NOT NULL,
	"upload_id" uuid NOT NULL,
	"position" smallint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "shop_gallery_position" CHECK ("shop_gallery"."position" BETWEEN 0 AND 5)
);
--> statement-breakpoint
ALTER TABLE "shops" ADD COLUMN "logo_upload_id" uuid;--> statement-breakpoint
ALTER TABLE "shops" ADD COLUMN "cover_upload_id" uuid;--> statement-breakpoint
ALTER TABLE "receipts" ADD COLUMN "photo_upload_id" uuid;--> statement-breakpoint
ALTER TABLE "uploads" ADD CONSTRAINT "uploads_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "uploads" ADD CONSTRAINT "uploads_requested_by_users_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shop_gallery" ADD CONSTRAINT "shop_gallery_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shop_gallery" ADD CONSTRAINT "shop_gallery_upload_fk" FOREIGN KEY ("upload_id","shop_id") REFERENCES "public"."uploads"("id","shop_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "uploads_shop_created_idx" ON "uploads" USING btree ("shop_id","created_at");--> statement-breakpoint
CREATE INDEX "uploads_requested_by_idx" ON "uploads" USING btree ("requested_by");--> statement-breakpoint
CREATE INDEX "uploads_open_idx" ON "uploads" USING btree ("created_at") WHERE "uploads"."status" IN ('issued', 'submitted');--> statement-breakpoint
CREATE INDEX "uploads_ready_idx" ON "uploads" USING btree ("processed_at") WHERE "uploads"."status" = 'ready';--> statement-breakpoint
CREATE UNIQUE INDEX "shop_gallery_upload_uq" ON "shop_gallery" USING btree ("upload_id");--> statement-breakpoint
ALTER TABLE "shops" ADD CONSTRAINT "shops_logo_upload_fk" FOREIGN KEY ("logo_upload_id","id") REFERENCES "public"."uploads"("id","shop_id") ON DELETE no action ON UPDATE no action NOT VALID;--> statement-breakpoint
ALTER TABLE "shops" ADD CONSTRAINT "shops_cover_upload_fk" FOREIGN KEY ("cover_upload_id","id") REFERENCES "public"."uploads"("id","shop_id") ON DELETE no action ON UPDATE no action NOT VALID;--> statement-breakpoint
ALTER TABLE "receipts" ADD CONSTRAINT "receipts_photo_upload_fk" FOREIGN KEY ("photo_upload_id","shop_id") REFERENCES "public"."uploads"("id","shop_id") ON DELETE no action ON UPDATE no action NOT VALID;--> statement-breakpoint
ALTER TABLE "shop_gallery" ADD CONSTRAINT "shop_gallery_shop_position_uq" UNIQUE ("shop_id", "position")
  DEFERRABLE INITIALLY IMMEDIATE;--> statement-breakpoint

-- ── uploads ───────────────────────────────────────────────────────────────────────────────────────────────────
REVOKE ALL ON uploads FROM PUBLIC, moz_auth;--> statement-breakpoint
REVOKE DELETE, TRUNCATE, REFERENCES, TRIGGER ON uploads FROM moz_app;--> statement-breakpoint
REVOKE TRUNCATE, REFERENCES, TRIGGER ON uploads FROM moz_worker;--> statement-breakpoint
ALTER TABLE uploads ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE uploads FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY uploads_team_read ON uploads AS PERMISSIVE FOR SELECT TO moz_app
  USING (shop_id = (SELECT app_shop_id()) AND (SELECT app_in_shop())
         AND ((SELECT app_shop_role()) = 'owner' OR purpose = 'receipt'));--> statement-breakpoint
CREATE POLICY uploads_team_insert ON uploads AS PERMISSIVE FOR INSERT TO moz_app
  WITH CHECK (shop_id = (SELECT app_shop_id()) AND (SELECT app_in_shop())
              AND ((SELECT app_shop_role()) = 'owner' OR purpose = 'receipt')
              AND requested_by = (SELECT app_user_id()));--> statement-breakpoint
CREATE POLICY uploads_team_update ON uploads AS PERMISSIVE FOR UPDATE TO moz_app
  USING (shop_id = (SELECT app_shop_id()) AND (SELECT app_in_shop())
         AND ((SELECT app_shop_role()) = 'owner' OR purpose = 'receipt'))
  WITH CHECK (shop_id = (SELECT app_shop_id()) AND (SELECT app_in_shop())
              AND ((SELECT app_shop_role()) = 'owner' OR purpose = 'receipt'));--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.uploads_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  web_columns CONSTANT text[] := ARRAY['status', 'etag', 'submitted_at', 'attached_at', 'released_at', 'updated_at'];
BEGIN
  IF current_user <> 'moz_app' THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'issued' OR NEW.created_at <> now()
       OR NEW.expires_at <= now() OR NEW.expires_at > now() + interval '10 minutes' THEN
      RAISE EXCEPTION 'uploads: a request may only issue a fresh upload'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
  END IF;
  IF (to_jsonb(NEW) - web_columns) IS DISTINCT FROM (to_jsonb(OLD) - web_columns) THEN
    RAISE EXCEPTION 'uploads: a request may not change these columns'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF (NEW.status, NEW.etag, NEW.submitted_at) IS DISTINCT FROM (OLD.status, OLD.etag, OLD.submitted_at)
     AND NOT (OLD.status = 'issued' AND NEW.status = 'submitted' AND NEW.etag IS NOT NULL
              AND NEW.submitted_at = now() AND now() < OLD.expires_at + interval '1 hour') THEN
    RAISE EXCEPTION 'uploads: only an issued upload can be submitted, once'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.attached_at IS DISTINCT FROM OLD.attached_at
     AND NOT (OLD.attached_at IS NULL AND NEW.attached_at = now() AND NEW.purpose = 'receipt'
              AND NEW.status IN ('submitted', 'ready')) THEN
    RAISE EXCEPTION 'uploads: a request may only attach a submitted receipt photo, once'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.released_at IS DISTINCT FROM OLD.released_at
     AND NOT (OLD.released_at IS NULL AND NEW.released_at = now() AND NEW.purpose IN ('logo', 'cover', 'gallery')
              AND NOT EXISTS (SELECT 1 FROM public.shop_gallery g WHERE g.upload_id = NEW.id)
              AND NOT EXISTS (SELECT 1 FROM public.shops s
                              WHERE s.id = NEW.shop_id
                                AND (s.logo_upload_id = NEW.id OR s.cover_upload_id = NEW.id))) THEN
    RAISE EXCEPTION 'uploads: a request may only release a shop photo no longer in use'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.uploads_guard() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER uploads_guard BEFORE INSERT OR UPDATE ON uploads
  FOR EACH ROW EXECUTE FUNCTION public.uploads_guard();--> statement-breakpoint
CREATE TRIGGER uploads_set_updated_at BEFORE UPDATE ON uploads
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint

-- ── shop_gallery ──────────────────────────────────────────────────────────────────────────────────────────────
REVOKE ALL ON shop_gallery FROM PUBLIC, moz_auth;--> statement-breakpoint
REVOKE INSERT, UPDATE, TRUNCATE, REFERENCES, TRIGGER ON shop_gallery FROM moz_app;--> statement-breakpoint
GRANT UPDATE (position, updated_at) ON shop_gallery TO moz_app;--> statement-breakpoint
REVOKE TRUNCATE, REFERENCES, TRIGGER ON shop_gallery FROM moz_worker;--> statement-breakpoint
ALTER TABLE shop_gallery ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE shop_gallery FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY shop_gallery_team_read ON shop_gallery AS PERMISSIVE FOR SELECT TO moz_app
  USING (shop_id = (SELECT app_shop_id()) AND (SELECT app_in_shop()));--> statement-breakpoint
CREATE POLICY shop_gallery_owner_update ON shop_gallery AS PERMISSIVE FOR UPDATE TO moz_app
  USING ((SELECT app_shop_role()) = 'owner' AND shop_id = (SELECT app_shop_id()))
  WITH CHECK ((SELECT app_shop_role()) = 'owner' AND shop_id = (SELECT app_shop_id()));--> statement-breakpoint
CREATE POLICY shop_gallery_owner_delete ON shop_gallery AS PERMISSIVE FOR DELETE TO moz_app
  USING ((SELECT app_shop_role()) = 'owner' AND shop_id = (SELECT app_shop_id()));--> statement-breakpoint
CREATE TRIGGER shop_gallery_set_updated_at BEFORE UPDATE ON shop_gallery
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint

-- ── shops: photos are the worker's; the owner may clear a pair ──────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.shops_team_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
DECLARE
  -- What the shop owner may change on their shop, plus the column the DB maintains itself.
  owner_writable CONSTANT text[] := ARRAY['name', 'trading_name', 'category', 'description', 'address_line1',
    'address_line2', 'town', 'postcode', 'location', 'google_place_id', 'phone', 'vat_number', 'quick_picks',
    'updated_at'];
  is_owner boolean;
  writable text[];
BEGIN
  -- Its own IF: SQL doesn't promise to short-circuit OR, and the worker may not execute app_in_shop().
  IF current_user <> 'moz_app' THEN
    RETURN NEW;
  END IF;
  IF NOT public.app_in_shop() OR OLD.id IS DISTINCT FROM public.app_shop_id() THEN
    RETURN NEW;
  END IF;
  is_owner := public.app_shop_role() = 'owner';
  writable := CASE WHEN is_owner THEN owner_writable ELSE ARRAY['updated_at'] END;
  -- Removing a photo: the owner may clear the URL and its upload together, never set either.
  IF is_owner AND NEW.logo_url IS NULL AND NEW.logo_upload_id IS NULL THEN
    writable := writable || ARRAY['logo_url', 'logo_upload_id'];
  END IF;
  IF is_owner AND NEW.cover_url IS NULL AND NEW.cover_upload_id IS NULL THEN
    writable := writable || ARRAY['cover_url', 'cover_upload_id'];
  END IF;
  IF (to_jsonb(NEW) - writable) IS DISTINCT FROM (to_jsonb(OLD) - writable) THEN
    RAISE EXCEPTION 'shops: % may not change these columns',
      CASE WHEN is_owner THEN 'the shop owner' ELSE 'shop staff' END
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint

-- ── receipts: a photo is this shop's receipt upload, attached by this approval (C-96) ───────────────────────
CREATE OR REPLACE FUNCTION public.receipts_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF current_user <> 'moz_app' THEN
    RETURN NEW;
  END IF;
  IF public.app_scope() IS DISTINCT FROM 'shop' OR NOT public.app_in_shop()
     OR NEW.shop_id IS DISTINCT FROM public.app_shop_id()
     OR NEW.created_by IS DISTINCT FROM public.app_user_id() OR NEW.created_at <> now() OR NEW.pdf_key IS NOT NULL
     OR NEW.number IS DISTINCT FROM (SELECT c.last_number FROM public.shop_receipt_counters c
                                     WHERE c.shop_id = NEW.shop_id)
     OR NOT EXISTS (SELECT 1 FROM public.point_requests r
                    WHERE r.id = NEW.request_id AND r.membership_id = NEW.membership_id
                      AND r.shop_id = NEW.shop_id AND r.status = 'approved'
                      AND r.decided_by = public.app_user_id() AND r.decided_at = now()
                      AND r.user_id <> public.app_user_id()) THEN
    RAISE EXCEPTION 'receipts: written only by the approval, numbered by the shop''s counter'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.photo_upload_id IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM public.uploads u
       WHERE u.id = NEW.photo_upload_id AND u.shop_id = NEW.shop_id AND u.purpose = 'receipt'
         AND u.status IN ('submitted', 'ready') AND u.attached_at = now()) THEN
    RAISE EXCEPTION 'receipts: a receipt photo must be this shop''s upload, attached by this approval'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;
