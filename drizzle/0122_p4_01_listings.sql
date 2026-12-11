-- P4-01 Marketplace listings (PRODUCT §13; plan docs/phases/P4-01-plan.md §1, §9 overrides; DECISIONS 10 Dec "P4-01"):
-- * listings: a customer's listing. listings_guard (moz_app) forces the insert defaults (created now, 30 days, version 1)
--   and lets listing_admit decide the status (pending_review for a seller's first 3 listings ever, else active); an
--   update may change only the content (version + 1), end (active|pending_review → ended), sell (active → sold) or
--   renew an active listing (expires 30 days from now); nothing changes on a sold, ended or removed one.
-- * listing_admit (SECURITY DEFINER, owner moz_listing): under an advisory lock per seller (READ COMMITTED), refuses a
--   4th active listing (`listings_active_limit`), an 11th of the London day (`listings_daily_limit`, the DB's second
--   count behind the Redis one) and a seller without the 18+ confirmation (`listings_adult_required`).
-- * listing_photos: ≤ 5 per listing; the photo guard pins each to the seller's own ready, unreleased listing upload.
--   uploads_guard keeps owner_user_id immutable (DECISIONS 10 Dec: in place of a composite FK).
-- * marketplace_sellers: the public seller code and the count of listings ever posted.
-- * user_blocks: a customer's own blocks (≤ 500); app_blocked_between (definer, owner moz_blocks) reads them both ways.
-- * listing_reveals: table only (P4-03 writes it through a definer); RLS on, own-read.
-- * uploads: shop_id becomes NULL-able for purpose 'listing', whose owner_user_id names the customer (CHECK NOT VALID,
--   validated in 0123); customer policies for those rows; moz_rls never sees them. The phone columns are never read
--   by moz_app (no column grant): owner reads go through a definer (P4-01 step D).
-- contract: none needed (new tables; uploads gains a NULL-able column, loses NOT NULL on shop_id for one new purpose
-- only, and its guard gains a listing case; existing rows keep a shop by the CHECK).
SET lock_timeout = '5s';--> statement-breakpoint
CREATE TYPE "public"."listing_seller_type" AS ENUM('private', 'business');--> statement-breakpoint
CREATE TYPE "public"."listing_status" AS ENUM('pending_review', 'active', 'sold', 'ended', 'removed');--> statement-breakpoint
ALTER TYPE "public"."upload_purpose" ADD VALUE 'listing';--> statement-breakpoint
CREATE TABLE "listing_photos" (
	"listing_id" uuid NOT NULL,
	"upload_id" uuid NOT NULL,
	"position" smallint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "listing_photos_listing_id_position_pk" PRIMARY KEY("listing_id","position"),
	CONSTRAINT "listing_photos_uploadId_unique" UNIQUE("upload_id"),
	CONSTRAINT "listing_photos_position" CHECK ("listing_photos"."position" BETWEEN 0 AND 4)
);
--> statement-breakpoint
CREATE TABLE "listing_reveals" (
	"id" uuid PRIMARY KEY NOT NULL,
	"listing_id" uuid NOT NULL,
	"viewer_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "listings" (
	"id" uuid PRIMARY KEY NOT NULL,
	"seller_id" uuid NOT NULL,
	"status" "listing_status" NOT NULL,
	"title" text NOT NULL,
	"description" text NOT NULL,
	"price_pence" integer NOT NULL,
	"category" text NOT NULL,
	"area_label" text NOT NULL,
	"area_district" text,
	"area_point" geography(Point,4326),
	"seller_type" "listing_seller_type" NOT NULL,
	"business_name" text,
	"business_address" text,
	"contact_phone_enc" text,
	"contact_phone_key_id" text,
	"expires_at" timestamp with time zone NOT NULL,
	"ended_at" timestamp with time zone,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "listings_text_lengths" CHECK (char_length("listings"."title") BETWEEN 1 AND 70
          AND char_length("listings"."description") BETWEEN 1 AND 1000),
	CONSTRAINT "listings_price" CHECK ("listings"."price_pence" BETWEEN 0 AND 10000000),
	CONSTRAINT "listings_category_slug" CHECK ("listings"."category" ~ '^[a-z][a-z0-9_]{0,39}$'),
	CONSTRAINT "listings_area" CHECK (char_length("listings"."area_label") BETWEEN 2 AND 40
          AND ("listings"."area_district" IS NULL OR "listings"."area_district" ~ '^[A-Z]{1,2}[0-9][A-Z0-9]?$')
          AND ("listings"."area_point" IS NULL OR "listings"."area_district" IS NOT NULL)),
	CONSTRAINT "listings_business" CHECK (CASE "listings"."seller_type"::text
            WHEN 'business' THEN char_length("listings"."business_name") BETWEEN 1 AND 80
              AND char_length("listings"."business_address") BETWEEN 1 AND 200
            ELSE "listings"."business_name" IS NULL AND "listings"."business_address" IS NULL END),
	CONSTRAINT "listings_phone_sealed" CHECK (("listings"."contact_phone_enc" IS NULL) = ("listings"."contact_phone_key_id" IS NULL)),
	CONSTRAINT "listings_end_shape" CHECK (("listings"."status"::text IN ('pending_review', 'active')) = ("listings"."ended_at" IS NULL)),
	CONSTRAINT "listings_version" CHECK ("listings"."version" >= 1)
);
--> statement-breakpoint
CREATE TABLE "marketplace_sellers" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"seller_code" text NOT NULL,
	"listings_posted" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "marketplace_sellers_code_shape" CHECK ("marketplace_sellers"."seller_code" ~ '^[0-9a-hjkmnp-tv-z]{12}$'),
	CONSTRAINT "marketplace_sellers_posted" CHECK ("marketplace_sellers"."listings_posted" >= 0)
);
--> statement-breakpoint
CREATE TABLE "user_blocks" (
	"blocker_id" uuid NOT NULL,
	"blocked_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_blocks_blocker_id_blocked_id_pk" PRIMARY KEY("blocker_id","blocked_id"),
	CONSTRAINT "user_blocks_not_self" CHECK ("user_blocks"."blocker_id" <> "user_blocks"."blocked_id")
);
--> statement-breakpoint
ALTER TABLE "uploads" ALTER COLUMN "shop_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "uploads" ADD COLUMN "owner_user_id" uuid;--> statement-breakpoint
ALTER TABLE "listing_photos" ADD CONSTRAINT "listing_photos_listing_id_listings_id_fk" FOREIGN KEY ("listing_id") REFERENCES "public"."listings"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "listing_photos" ADD CONSTRAINT "listing_photos_upload_id_uploads_id_fk" FOREIGN KEY ("upload_id") REFERENCES "public"."uploads"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "listing_reveals" ADD CONSTRAINT "listing_reveals_listing_id_listings_id_fk" FOREIGN KEY ("listing_id") REFERENCES "public"."listings"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "listing_reveals" ADD CONSTRAINT "listing_reveals_viewer_id_users_id_fk" FOREIGN KEY ("viewer_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "listings" ADD CONSTRAINT "listings_seller_id_users_id_fk" FOREIGN KEY ("seller_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "marketplace_sellers" ADD CONSTRAINT "marketplace_sellers_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_blocks" ADD CONSTRAINT "user_blocks_blocker_id_users_id_fk" FOREIGN KEY ("blocker_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_blocks" ADD CONSTRAINT "user_blocks_blocked_id_users_id_fk" FOREIGN KEY ("blocked_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "listing_reveals_listing_idx" ON "listing_reveals" USING btree ("listing_id","created_at");--> statement-breakpoint
CREATE INDEX "listing_reveals_viewer_idx" ON "listing_reveals" USING btree ("viewer_id","created_at");--> statement-breakpoint
CREATE INDEX "listings_seller_idx" ON "listings" USING btree ("seller_id","created_at");--> statement-breakpoint
CREATE INDEX "listings_active_feed_idx" ON "listings" USING btree ("created_at" DESC NULLS LAST,"id" DESC NULLS LAST) WHERE "listings"."status" = 'active';--> statement-breakpoint
CREATE INDEX "listings_category_feed_idx" ON "listings" USING btree ("category","created_at" DESC NULLS LAST,"id" DESC NULLS LAST) WHERE "listings"."status" = 'active';--> statement-breakpoint
CREATE INDEX "listings_area_point_idx" ON "listings" USING gist ("area_point") WHERE "listings"."status" = 'active' AND "listings"."area_point" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "listings_text_trgm_idx" ON "listings" USING gin (("title" || ' ' || "description") gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "listings_retention_idx" ON "listings" USING btree (coalesce("ended_at", "expires_at"));--> statement-breakpoint
CREATE UNIQUE INDEX "marketplace_sellers_code_uq" ON "marketplace_sellers" USING btree ("seller_code");--> statement-breakpoint
CREATE INDEX "user_blocks_blocked_idx" ON "user_blocks" USING btree ("blocked_id","blocker_id");--> statement-breakpoint
ALTER TABLE "uploads" ADD CONSTRAINT "uploads_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action NOT VALID;--> statement-breakpoint
ALTER TABLE "uploads" ADD CONSTRAINT "uploads_owner_shape" CHECK (CASE WHEN "uploads"."purpose"::text = 'listing' THEN "uploads"."shop_id" IS NULL AND "uploads"."owner_user_id" IS NOT NULL
          ELSE "uploads"."shop_id" IS NOT NULL AND "uploads"."owner_user_id" IS NULL END) NOT VALID;--> statement-breakpoint
-- ── grants and RLS ──────────────────────────────────────────────────────────────────────────────────────────
REVOKE ALL ON listings, listing_photos, listing_reveals, user_blocks, marketplace_sellers
  FROM PUBLIC, moz_auth, moz_app;--> statement-breakpoint
REVOKE TRUNCATE, REFERENCES, TRIGGER ON listings, listing_photos, listing_reveals, user_blocks, marketplace_sellers
  FROM moz_worker;--> statement-breakpoint
-- The sealed phone is never selected by moz_app (§9 MUST 8): every other column, by column grant.
GRANT SELECT (id, seller_id, status, title, description, price_pence, category, area_label, area_district, area_point,
  seller_type, business_name, business_address, expires_at, ended_at, version, created_at, updated_at)
  ON listings TO moz_app;--> statement-breakpoint
-- No DELETE: a seller's delete ends the listing (ended_at) and the retention purge removes the row (review M4).
GRANT INSERT ON listings TO moz_app;--> statement-breakpoint
GRANT UPDATE (status, title, description, price_pence, category, area_label, area_district, area_point, seller_type,
  business_name, business_address, contact_phone_enc, contact_phone_key_id, expires_at, ended_at, version, updated_at)
  ON listings TO moz_app;--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON listing_photos TO moz_app;--> statement-breakpoint
GRANT UPDATE (position, updated_at) ON listing_photos TO moz_app;--> statement-breakpoint
GRANT SELECT ON listing_reveals TO moz_app;--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON user_blocks TO moz_app;--> statement-breakpoint
GRANT SELECT, INSERT ON marketplace_sellers TO moz_app;--> statement-breakpoint
ALTER TABLE listings ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE listings FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE listing_photos ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE listing_photos FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE listing_reveals ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE listing_reveals FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE user_blocks ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE user_blocks FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE marketplace_sellers ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE marketplace_sellers FORCE ROW LEVEL SECURITY;--> statement-breakpoint

-- ── blocks, both ways: the definer's owner ──────────────────────────────────────────────────────────────────
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'moz_blocks') THEN
    CREATE ROLE moz_blocks NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  END IF;
END;
$$;--> statement-breakpoint
GRANT moz_blocks TO CURRENT_USER;--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO moz_blocks;--> statement-breakpoint
GRANT SELECT (blocker_id, blocked_id) ON user_blocks TO moz_blocks;--> statement-breakpoint
CREATE POLICY user_blocks_blocks_read ON user_blocks AS PERMISSIVE FOR SELECT TO moz_blocks USING (true);--> statement-breakpoint
-- True when either user has blocked the other (§9 MUST 4). Used by the listings policies and the read definers.
CREATE FUNCTION public.app_blocked_between(p_a uuid, p_b uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT p_a IS NOT NULL AND p_b IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.user_blocks b
     WHERE (b.blocker_id = p_a AND b.blocked_id = p_b) OR (b.blocker_id = p_b AND b.blocked_id = p_a))
$$;--> statement-breakpoint
GRANT CREATE ON SCHEMA public TO moz_blocks;--> statement-breakpoint
ALTER FUNCTION public.app_blocked_between(uuid, uuid) OWNER TO moz_blocks;--> statement-breakpoint
REVOKE CREATE ON SCHEMA public FROM moz_blocks;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.app_blocked_between(uuid, uuid) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.app_blocked_between(uuid, uuid) TO moz_app, moz_rls;--> statement-breakpoint

-- ── listings: own rows, and other sellers' live ones (never across a block) ──────────────────────────────────
CREATE POLICY listings_own_read ON listings AS PERMISSIVE FOR SELECT TO moz_app
  USING ((SELECT app_scope()) = 'customer' AND seller_id = (SELECT app_user_id()));--> statement-breakpoint
CREATE POLICY listings_live_read ON listings AS PERMISSIVE FOR SELECT TO moz_app
  USING ((SELECT app_scope()) = 'customer' AND status = 'active' AND expires_at > now()
         AND NOT public.app_blocked_between((SELECT app_user_id()), seller_id));--> statement-breakpoint
CREATE POLICY listings_own_insert ON listings AS PERMISSIVE FOR INSERT TO moz_app
  WITH CHECK ((SELECT app_scope()) = 'customer' AND seller_id = (SELECT app_user_id()));--> statement-breakpoint
CREATE POLICY listings_own_update ON listings AS PERMISSIVE FOR UPDATE TO moz_app
  USING ((SELECT app_scope()) = 'customer' AND seller_id = (SELECT app_user_id()))
  WITH CHECK ((SELECT app_scope()) = 'customer' AND seller_id = (SELECT app_user_id()));--> statement-breakpoint
-- ── listing_photos follow their listing ─────────────────────────────────────────────────────────────────────
CREATE POLICY listing_photos_read ON listing_photos AS PERMISSIVE FOR SELECT TO moz_app
  USING ((SELECT app_scope()) = 'customer'
         AND EXISTS (SELECT 1 FROM listings l WHERE l.id = listing_photos.listing_id));--> statement-breakpoint
CREATE POLICY listing_photos_own_insert ON listing_photos AS PERMISSIVE FOR INSERT TO moz_app
  WITH CHECK ((SELECT app_scope()) = 'customer' AND EXISTS (
    SELECT 1 FROM listings l WHERE l.id = listing_photos.listing_id AND l.seller_id = (SELECT app_user_id())));--> statement-breakpoint
CREATE POLICY listing_photos_own_update ON listing_photos AS PERMISSIVE FOR UPDATE TO moz_app
  USING ((SELECT app_scope()) = 'customer' AND EXISTS (
    SELECT 1 FROM listings l WHERE l.id = listing_photos.listing_id AND l.seller_id = (SELECT app_user_id())))
  WITH CHECK ((SELECT app_scope()) = 'customer' AND EXISTS (
    SELECT 1 FROM listings l WHERE l.id = listing_photos.listing_id AND l.seller_id = (SELECT app_user_id())));--> statement-breakpoint
CREATE POLICY listing_photos_own_delete ON listing_photos AS PERMISSIVE FOR DELETE TO moz_app
  USING ((SELECT app_scope()) = 'customer' AND EXISTS (
    SELECT 1 FROM listings l WHERE l.id = listing_photos.listing_id AND l.seller_id = (SELECT app_user_id())));--> statement-breakpoint
-- ── user_blocks, marketplace_sellers, listing_reveals: own rows ─────────────────────────────────────────────
CREATE POLICY user_blocks_own_read ON user_blocks AS PERMISSIVE FOR SELECT TO moz_app
  USING ((SELECT app_scope()) = 'customer' AND blocker_id = (SELECT app_user_id()));--> statement-breakpoint
CREATE POLICY user_blocks_own_insert ON user_blocks AS PERMISSIVE FOR INSERT TO moz_app
  WITH CHECK ((SELECT app_scope()) = 'customer' AND blocker_id = (SELECT app_user_id()));--> statement-breakpoint
CREATE POLICY user_blocks_own_delete ON user_blocks AS PERMISSIVE FOR DELETE TO moz_app
  USING ((SELECT app_scope()) = 'customer' AND blocker_id = (SELECT app_user_id()));--> statement-breakpoint
CREATE POLICY marketplace_sellers_own_read ON marketplace_sellers AS PERMISSIVE FOR SELECT TO moz_app
  USING ((SELECT app_scope()) = 'customer' AND user_id = (SELECT app_user_id()));--> statement-breakpoint
CREATE POLICY marketplace_sellers_own_insert ON marketplace_sellers AS PERMISSIVE FOR INSERT TO moz_app
  WITH CHECK ((SELECT app_scope()) = 'customer' AND user_id = (SELECT app_user_id())
              AND listings_posted = 0);--> statement-breakpoint
CREATE POLICY listing_reveals_own_read ON listing_reveals AS PERMISSIVE FOR SELECT TO moz_app
  USING ((SELECT app_scope()) = 'customer' AND viewer_id = (SELECT app_user_id()));--> statement-breakpoint
CREATE TRIGGER listings_set_updated_at BEFORE UPDATE ON listings
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
CREATE TRIGGER listing_photos_set_updated_at BEFORE UPDATE ON listing_photos
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
CREATE TRIGGER marketplace_sellers_no_update BEFORE UPDATE OF user_id, seller_code, created_at ON marketplace_sellers
  FOR EACH ROW EXECUTE FUNCTION public.reject_mutation();--> statement-breakpoint
CREATE TRIGGER marketplace_sellers_no_truncate BEFORE TRUNCATE ON marketplace_sellers
  FOR EACH STATEMENT EXECUTE FUNCTION public.reject_mutation();--> statement-breakpoint

-- ── listing_admit: the 3-active, daily and 18+ walls (definer, owner moz_listing) ───────────────────────────
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'moz_listing') THEN
    CREATE ROLE moz_listing NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  END IF;
END;
$$;--> statement-breakpoint
GRANT moz_listing TO CURRENT_USER;--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO moz_listing;--> statement-breakpoint
GRANT SELECT (id, seller_id, status, expires_at, created_at) ON listings TO moz_listing;--> statement-breakpoint
CREATE POLICY listings_admit_read ON listings AS PERMISSIVE FOR SELECT TO moz_listing USING (true);--> statement-breakpoint
GRANT SELECT (user_id, listings_posted), UPDATE (listings_posted) ON marketplace_sellers TO moz_listing;--> statement-breakpoint
CREATE POLICY marketplace_sellers_admit ON marketplace_sellers AS PERMISSIVE FOR ALL TO moz_listing
  USING (true) WITH CHECK (true);--> statement-breakpoint
GRANT SELECT (user_id, is_adult_confirmed, erased_at) ON customer_profiles TO moz_listing;--> statement-breakpoint
CREATE POLICY customer_profiles_listing_read ON customer_profiles AS PERMISSIVE FOR SELECT TO moz_listing
  USING (true);--> statement-breakpoint
-- p_insert: a new listing (18+, daily count, counts as posted, returns its first status); else a renew bringing an
-- expired active listing back into the counted set (the 3-active wall only). The count excludes p_id itself.
CREATE FUNCTION public.listing_admit(p_seller uuid, p_id uuid, p_insert boolean) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_active integer;
  v_today integer;
  v_posted integer;
BEGIN
  IF p_seller IS NULL OR p_id IS NULL OR p_insert IS NULL THEN
    RAISE EXCEPTION 'listing_admit: invalid arguments' USING ERRCODE = '22023';
  END IF;
  -- moz_app may call this directly: it admits only the calling customer's own listing (security review M3).
  IF public.app_scope() IS DISTINCT FROM 'customer' OR p_seller IS DISTINCT FROM public.app_user_id() THEN
    RAISE EXCEPTION 'listing_admit: a customer admits only their own listings' USING ERRCODE = '42501';
  END IF;
  -- Each count below must see what a concurrent create committed while this one waited on the lock.
  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'listing_admit: needs READ COMMITTED' USING ERRCODE = '25000';
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('listings:' || p_seller::text, 0));
  IF p_insert THEN
    IF NOT EXISTS (SELECT 1 FROM public.customer_profiles c
                    WHERE c.user_id = p_seller AND c.is_adult_confirmed AND c.erased_at IS NULL) THEN
      RAISE EXCEPTION 'listings: the seller has not confirmed they are 18+'
        USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'listings_adult_required';
    END IF;
  END IF;
  SELECT count(*) INTO v_active FROM public.listings l
   WHERE l.seller_id = p_seller AND l.id <> p_id
     AND l.status IN ('pending_review', 'active') AND l.expires_at > now();
  IF v_active >= 3 THEN
    RAISE EXCEPTION 'listings: the seller already has 3 active listings'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'listings_active_limit';
  END IF;
  IF NOT p_insert THEN
    RETURN NULL;
  END IF;
  SELECT count(*) INTO v_today FROM public.listings l
   WHERE l.seller_id = p_seller AND l.id <> p_id
     AND l.created_at >= ((pg_catalog.date_trunc('day', now() AT TIME ZONE 'Europe/London')) AT TIME ZONE 'Europe/London');
  IF v_today >= 10 THEN
    RAISE EXCEPTION 'listings: the seller already created 10 listings today'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'listings_daily_limit';
  END IF;
  UPDATE public.marketplace_sellers s SET listings_posted = s.listings_posted + 1
   WHERE s.user_id = p_seller RETURNING s.listings_posted INTO v_posted;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'listings: no marketplace seller row for this user'
      USING ERRCODE = 'foreign_key_violation', CONSTRAINT = 'listings_seller_required';
  END IF;
  RETURN CASE WHEN v_posted <= 3 THEN 'pending_review' ELSE 'active' END;
END;
$$;--> statement-breakpoint
GRANT CREATE ON SCHEMA public TO moz_listing;--> statement-breakpoint
ALTER FUNCTION public.listing_admit(uuid, uuid, boolean) OWNER TO moz_listing;--> statement-breakpoint
REVOKE CREATE ON SCHEMA public FROM moz_listing;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.listing_admit(uuid, uuid, boolean) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.listing_admit(uuid, uuid, boolean) TO moz_app;--> statement-breakpoint

-- ── listings_guard (§9 MUST 3) ──────────────────────────────────────────────────────────────────────────────
CREATE FUNCTION public.listings_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  meta CONSTANT text[] := ARRAY['status', 'ended_at', 'expires_at', 'version', 'updated_at'];
  v_status text;
BEGIN
  IF TG_OP = 'UPDATE' AND (NEW.id, NEW.seller_id, NEW.created_at) IS DISTINCT FROM (OLD.id, OLD.seller_id, OLD.created_at) THEN
    RAISE EXCEPTION 'listings: a listing''s id, seller and creation time never change'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF current_user <> 'moz_app' THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' THEN
    v_status := public.listing_admit(NEW.seller_id, NEW.id, true);
    NEW.status := v_status::public.listing_status;
    NEW.created_at := now();
    NEW.updated_at := now();
    NEW.expires_at := now() + interval '30 days';
    NEW.ended_at := NULL;
    NEW.version := 1;
    RETURN NEW;
  END IF;
  IF OLD.status NOT IN ('pending_review', 'active') THEN
    RAISE EXCEPTION 'listings: a sold, ended or removed listing does not change'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.version IS DISTINCT FROM OLD.version + 1 THEN
    RAISE EXCEPTION 'listings: every change raises the version by one'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    -- End (seller's choice) or sold; never back to active, never removed (P4-04's moderator path).
    IF NOT ((NEW.status = 'ended') OR (NEW.status = 'sold' AND OLD.status = 'active'))
       OR NEW.ended_at IS DISTINCT FROM now() OR NEW.expires_at IS DISTINCT FROM OLD.expires_at
       OR (to_jsonb(NEW) - meta) IS DISTINCT FROM (to_jsonb(OLD) - meta) THEN
      RAISE EXCEPTION 'listings: a seller may only end a listing, or mark an active one sold'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.ended_at IS DISTINCT FROM OLD.ended_at THEN
    RAISE EXCEPTION 'listings: ended_at moves only with the status'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.expires_at IS DISTINCT FROM OLD.expires_at THEN
    -- Renew: an active listing runs 30 days from now; an expired one comes back only under the 3-active wall.
    IF OLD.status <> 'active' OR NEW.expires_at IS DISTINCT FROM now() + interval '30 days' THEN
      RAISE EXCEPTION 'listings: only an active listing renews, to 30 days from now'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF OLD.expires_at <= now() THEN
      PERFORM public.listing_admit(NEW.seller_id, NEW.id, false);
    END IF;
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.listings_guard() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER listings_guard BEFORE INSERT OR UPDATE ON listings
  FOR EACH ROW EXECUTE FUNCTION public.listings_guard();--> statement-breakpoint

-- ── photo guard: the seller's own ready, unreleased listing upload; a row never moves ──────────────────────
CREATE FUNCTION public.listing_photos_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF (NEW.listing_id, NEW.upload_id, NEW.created_at) IS DISTINCT FROM (OLD.listing_id, OLD.upload_id, OLD.created_at) THEN
      RAISE EXCEPTION 'listing_photos: a photo row only changes position'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.listings l JOIN public.uploads u ON u.id = NEW.upload_id
                  WHERE l.id = NEW.listing_id AND l.status IN ('pending_review', 'active')
                    AND u.purpose::text = 'listing' AND u.status = 'ready' AND u.released_at IS NULL
                    AND u.owner_user_id = l.seller_id) THEN
    RAISE EXCEPTION 'listing_photos: only the seller''s own ready listing photo, on an open listing'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'listing_photos_upload_owner';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.listing_photos_guard() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER listing_photos_guard BEFORE INSERT OR UPDATE ON listing_photos
  FOR EACH ROW EXECUTE FUNCTION public.listing_photos_guard();--> statement-breakpoint

-- ── user_blocks: ≤ 500 per user (§9 LOW) ────────────────────────────────────────────────────────────────────
CREATE FUNCTION public.user_blocks_limit() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('user_blocks:' || NEW.blocker_id::text, 0));
  IF (SELECT count(*) FROM public.user_blocks b WHERE b.blocker_id = NEW.blocker_id) >= 500 THEN
    RAISE EXCEPTION 'user_blocks: at most 500 blocks per user'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'user_blocks_limit';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.user_blocks_limit() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER user_blocks_limit BEFORE INSERT ON user_blocks
  FOR EACH ROW EXECUTE FUNCTION public.user_blocks_limit();--> statement-breakpoint

-- ── uploads: a customer's own listing photos (§9 SHOULD); moz_rls never reads them ─────────────────────────
CREATE POLICY uploads_owner_read ON uploads AS PERMISSIVE FOR SELECT TO moz_app
  USING ((SELECT app_scope()) = 'customer' AND purpose::text = 'listing' AND shop_id IS NULL
         AND owner_user_id = (SELECT app_user_id()));--> statement-breakpoint
CREATE POLICY uploads_owner_insert ON uploads AS PERMISSIVE FOR INSERT TO moz_app
  WITH CHECK ((SELECT app_scope()) = 'customer' AND purpose::text = 'listing' AND shop_id IS NULL
              AND owner_user_id = (SELECT app_user_id()) AND requested_by = (SELECT app_user_id()));--> statement-breakpoint
CREATE POLICY uploads_owner_update ON uploads AS PERMISSIVE FOR UPDATE TO moz_app
  USING ((SELECT app_scope()) = 'customer' AND purpose::text = 'listing' AND shop_id IS NULL
         AND owner_user_id = (SELECT app_user_id()))
  WITH CHECK ((SELECT app_scope()) = 'customer' AND purpose::text = 'listing' AND shop_id IS NULL
              AND owner_user_id = (SELECT app_user_id()));--> statement-breakpoint
ALTER POLICY uploads_rls_banners ON uploads USING (purpose::text <> 'listing');--> statement-breakpoint
-- CREATE OR REPLACE of 0065's (same signature): owner_user_id never changes (every role); a listing photo is attached
-- only beside its listing_photos row of this transaction and released only by its owner once no listing uses it
-- (§9 MUST 1). Every other case is unchanged.
CREATE OR REPLACE FUNCTION public.uploads_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  web_columns CONSTANT text[] := ARRAY['status', 'etag', 'submitted_at', 'attached_at', 'released_at', 'updated_at'];
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.owner_user_id IS DISTINCT FROM OLD.owner_user_id THEN
    RAISE EXCEPTION 'uploads: an upload''s owner never changes'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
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
  -- A fresh reward image or offer banner is attached by the save that first uses it (the sweep removes images
  -- never attached within 24 h); a re-posted banner is attached already. A listing photo, by the listing_photos row
  -- written in this transaction.
  IF NEW.attached_at IS DISTINCT FROM OLD.attached_at
     AND NOT (OLD.attached_at IS NULL AND NEW.attached_at = now()
              AND ((NEW.purpose = 'receipt' AND NEW.status IN ('submitted', 'ready'))
                   OR (NEW.purpose::text IN ('reward', 'offer_banner', 'listing') AND NEW.status = 'ready'
                       AND NEW.released_at IS NULL AND NEW.processed_at > now() - interval '20 hours'
                       AND (NEW.purpose::text <> 'listing'
                            OR EXISTS (SELECT 1 FROM public.listing_photos p
                                        WHERE p.upload_id = NEW.id AND p.created_at = now()))))) THEN
    RAISE EXCEPTION 'uploads: a request may only attach a submitted receipt photo or a fresh reward image, banner or listing photo, once'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.released_at IS DISTINCT FROM OLD.released_at
     AND NOT (OLD.released_at IS NULL AND NEW.released_at = now()
              AND ((NEW.purpose IN ('logo', 'cover', 'gallery')
                    AND NOT EXISTS (SELECT 1 FROM public.shop_gallery g WHERE g.upload_id = NEW.id)
                    AND NOT EXISTS (SELECT 1 FROM public.shops s
                                    WHERE s.id = NEW.shop_id
                                      AND (s.logo_upload_id = NEW.id OR s.cover_upload_id = NEW.id)))
                   OR (NEW.purpose::text = 'listing' AND NEW.owner_user_id = public.app_user_id()
                       AND NOT EXISTS (SELECT 1 FROM public.listing_photos p WHERE p.upload_id = NEW.id)))) THEN
    RAISE EXCEPTION 'uploads: a request may only release a shop photo or listing photo no longer in use'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;
