-- P3-04 offers and the Daily Drop (PRODUCT §2, §8, §15; plan docs/phases/P3-04-plan.md §1/§3; DECISIONS 4 Dec
-- "P3-04 design"):
-- * offers: shop offers (1–30 London days, the service's rule with its injected clock; the CHECK is a loose 31 days)
--   and Daily Drops (start at publish, end at the next London midnight: CHECK). `local_date` is generated from
--   starts_at through the IMMUTABLE London wrappers below (as 0034 reward_expires_at); one published Drop (live,
--   ended or removed) per shop per UK date, by a partial unique index (23505 → the friendly message).
-- * offers_guard holds the clock-free invariants: inserts are draft or live, by the caller; shop, kind and author
--   never change; draft → live → ended, removal (live/ended → removed) never from a shop scope (P3-06's admin path);
--   ended and removed rows are frozen for the web; once live, audience is fixed, 18+ only turns on, claims per
--   customer only rise, and a started (or Drop) start is fixed; the banner is this shop's ready `offer_banner`.
-- * RLS: the team and an admin viewing the shop read (app_read_shop_id); the owner, or active staff with
--   shop_staff.can_manage_offers, write (app_can_manage_offers, a moz_rls definer read live); only drafts are
--   deleted. Column grants keep shop_id, kind, created_by, claimed_count and the removal columns out of web UPDATEs.
-- * shop_staff.can_manage_offers (default off; owner toggles it, audited by the service). A role change or a
--   re-activation turns it off again (trigger), so a returning or demoted member starts without it.
-- * upload_purpose gains `offer_banner`. All pending migrations run in ONE transaction and PG refuses an enum value
--   added in it until commit, so no DDL here names it as a literal (KI-201): the policies compare `purpose::text`
--   and plpgsql bodies are planned at first call. Staff with the permission may issue, read and attach banners.
-- * shop_team() returns can_manage_offers too (dropped and re-created: a RETURNS TABLE can't gain a column in place).
-- contract: DROP FUNCTION shop_team() and its re-creation in the same transaction (callers read columns by name;
-- one more column changes nothing for running code); ALTER POLICY on uploads only widens it for offer banners;
-- CREATE OR REPLACE of uploads_guard (same signature; one more allowed attach); the new shop_staff column has a
-- constant default (metadata only); nothing dropped.
SET lock_timeout = '5s';--> statement-breakpoint
-- The UK date of an instant, and the next London midnight after it (src/lib/offers/rules.ts dropDay/dropEndsAt).
-- IMMUTABLE so a generated column and a CHECK may use them (Europe/London's rules are fixed for our purpose).
CREATE OR REPLACE FUNCTION public.offer_local_date(p_at timestamptz) RETURNS date
LANGUAGE sql IMMUTABLE PARALLEL SAFE
SET search_path = pg_catalog
AS $$
  SELECT (p_at AT TIME ZONE 'Europe/London')::date
$$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.offer_local_date_end(p_at timestamptz) RETURNS timestamptz
LANGUAGE sql IMMUTABLE PARALLEL SAFE
SET search_path = pg_catalog
AS $$
  SELECT (((p_at AT TIME ZONE 'Europe/London')::date + 1)::timestamp) AT TIME ZONE 'Europe/London'
$$;--> statement-breakpoint
CREATE TYPE "public"."offer_audience" AS ENUM('all', 'members', 'segment');--> statement-breakpoint
CREATE TYPE "public"."offer_kind" AS ENUM('shop', 'daily_drop');--> statement-breakpoint
CREATE TYPE "public"."offer_status" AS ENUM('draft', 'live', 'ended', 'removed');--> statement-breakpoint
ALTER TYPE "public"."upload_purpose" ADD VALUE 'offer_banner';--> statement-breakpoint
CREATE TABLE "offers" (
	"id" uuid PRIMARY KEY NOT NULL,
	"shop_id" uuid NOT NULL,
	"kind" "offer_kind" NOT NULL,
	"status" "offer_status" DEFAULT 'draft' NOT NULL,
	"title" text NOT NULL,
	"description" text NOT NULL,
	"terms" text,
	"banner_upload_id" uuid,
	"starts_at" timestamp with time zone,
	"ends_at" timestamp with time zone,
	"local_date" date GENERATED ALWAYS AS (offer_local_date(starts_at)) STORED,
	"audience" "offer_audience" DEFAULT 'all' NOT NULL,
	"audience_segment" text,
	"age_restricted" boolean DEFAULT false NOT NULL,
	"claims_per_customer" integer DEFAULT 1 NOT NULL,
	"stock_limit" integer,
	"claimed_count" integer DEFAULT 0 NOT NULL,
	"notify" boolean DEFAULT false NOT NULL,
	"ended_at" timestamp with time zone,
	"removed_at" timestamp with time zone,
	"removed_reason" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "offers_text_lengths" CHECK (char_length("offers"."title") BETWEEN 1 AND 60
          AND char_length("offers"."description") BETWEEN 1 AND 300
          AND ("offers"."terms" IS NULL OR char_length("offers"."terms") BETWEEN 1 AND 500)),
	CONSTRAINT "offers_claims_per_customer" CHECK ("offers"."claims_per_customer" BETWEEN 1 AND 10),
	CONSTRAINT "offers_stock" CHECK ("offers"."claimed_count" >= 0 AND ("offers"."stock_limit" IS NULL
          OR ("offers"."stock_limit" BETWEEN 1 AND 10000 AND "offers"."stock_limit" >= "offers"."claimed_count"))),
	CONSTRAINT "offers_published_complete" CHECK ("offers"."status" = 'draft'
          OR ("offers"."starts_at" IS NOT NULL AND "offers"."ends_at" IS NOT NULL AND "offers"."banner_upload_id" IS NOT NULL)),
	CONSTRAINT "offers_window" CHECK ("offers"."starts_at" IS NULL OR "offers"."ends_at" IS NULL
          OR ("offers"."ends_at" > "offers"."starts_at" AND "offers"."ends_at" <= "offers"."starts_at" + interval '31 days')),
	CONSTRAINT "offers_drop_day" CHECK ("offers"."kind" <> 'daily_drop' OR "offers"."starts_at" IS NULL
          OR "offers"."ends_at" = offer_local_date_end("offers"."starts_at")),
	CONSTRAINT "offers_audience_segment" CHECK (("offers"."audience" = 'segment') = ("offers"."audience_segment" IS NOT NULL)
          AND ("offers"."audience_segment" IS NULL OR "offers"."audience_segment" IN ('lapsed', 'close', 'top', 'new'))),
	CONSTRAINT "offers_end_shape" CHECK (CASE "offers"."status"
            WHEN 'ended' THEN "offers"."ended_at" IS NOT NULL AND "offers"."removed_at" IS NULL
            WHEN 'removed' THEN "offers"."removed_at" IS NOT NULL
            ELSE "offers"."ended_at" IS NULL AND "offers"."removed_at" IS NULL END
          AND ("offers"."removed_reason" IS NULL OR "offers"."removed_at" IS NOT NULL))
);
--> statement-breakpoint
ALTER TABLE "shop_staff" ADD COLUMN "can_manage_offers" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "offers" ADD CONSTRAINT "offers_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "offers" ADD CONSTRAINT "offers_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "offers" ADD CONSTRAINT "offers_banner_upload_fk" FOREIGN KEY ("banner_upload_id","shop_id") REFERENCES "public"."uploads"("id","shop_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "offers_daily_drop_day_uq" ON "offers" USING btree ("shop_id","local_date") WHERE "offers"."kind" = 'daily_drop' AND "offers"."status" <> 'draft';--> statement-breakpoint
CREATE INDEX "offers_shop_status_ends_idx" ON "offers" USING btree ("shop_id","status","ends_at");--> statement-breakpoint
CREATE INDEX "offers_banner_upload_idx" ON "offers" USING btree ("banner_upload_id");--> statement-breakpoint
CREATE INDEX "offers_created_by_idx" ON "offers" USING btree ("created_by");--> statement-breakpoint

-- ── offers: grants, RLS ─────────────────────────────────────────────────────────────────────────────────────
GRANT SELECT (can_manage_offers) ON shop_staff TO moz_rls;--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.app_can_manage_offers() RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  RETURN public.app_scope() = 'shop' AND EXISTS (
    SELECT 1 FROM public.shop_staff s
    WHERE s.user_id = public.app_user_id() AND s.shop_id = public.app_shop_id() AND s.active
      AND (s.role = 'owner' OR s.can_manage_offers));
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.app_can_manage_offers() FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.app_can_manage_offers() TO moz_app;--> statement-breakpoint
GRANT CREATE ON SCHEMA public TO moz_rls;--> statement-breakpoint
ALTER FUNCTION public.app_can_manage_offers() OWNER TO moz_rls;--> statement-breakpoint
REVOKE CREATE ON SCHEMA public FROM moz_rls;--> statement-breakpoint
REVOKE ALL ON offers FROM PUBLIC, moz_auth;--> statement-breakpoint
REVOKE UPDATE, TRUNCATE, REFERENCES, TRIGGER ON offers FROM moz_app;--> statement-breakpoint
GRANT UPDATE (status, title, description, terms, banner_upload_id, starts_at, ends_at, audience, audience_segment,
  age_restricted, claims_per_customer, stock_limit, notify, ended_at, updated_at) ON offers TO moz_app;--> statement-breakpoint
REVOKE TRUNCATE, REFERENCES, TRIGGER ON offers FROM moz_worker;--> statement-breakpoint
ALTER TABLE offers ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE offers FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY offers_team_read ON offers AS PERMISSIVE FOR SELECT TO moz_app
  USING (shop_id = (SELECT app_read_shop_id()));--> statement-breakpoint
CREATE POLICY offers_manage_insert ON offers AS PERMISSIVE FOR INSERT TO moz_app
  WITH CHECK (shop_id = (SELECT app_shop_id()) AND (SELECT app_can_manage_offers())
              AND created_by = (SELECT app_user_id()));--> statement-breakpoint
CREATE POLICY offers_manage_update ON offers AS PERMISSIVE FOR UPDATE TO moz_app
  USING (shop_id = (SELECT app_shop_id()) AND (SELECT app_can_manage_offers()))
  WITH CHECK (shop_id = (SELECT app_shop_id()) AND (SELECT app_can_manage_offers()));--> statement-breakpoint
CREATE POLICY offers_manage_delete ON offers AS PERMISSIVE FOR DELETE TO moz_app
  USING (status = 'draft' AND shop_id = (SELECT app_shop_id()) AND (SELECT app_can_manage_offers()));--> statement-breakpoint

-- ── offers: the guard ───────────────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.offers_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status NOT IN ('draft', 'live') OR NEW.claimed_count <> 0 OR NEW.ended_at IS NOT NULL
       OR NEW.removed_at IS NOT NULL OR NEW.removed_reason IS NOT NULL THEN
      RAISE EXCEPTION 'offers: a new offer is a draft or live, with nothing claimed'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
  ELSE
    IF NEW.id <> OLD.id OR NEW.shop_id <> OLD.shop_id OR NEW.kind <> OLD.kind
       OR (NEW.created_by IS DISTINCT FROM OLD.created_by AND NEW.created_by IS NOT NULL) THEN
      RAISE EXCEPTION 'offers: an offer''s shop, kind and author never change'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NEW.status <> OLD.status AND NOT (
         (OLD.status = 'draft' AND NEW.status = 'live')
         OR (OLD.status = 'live' AND NEW.status = 'ended')
         OR (OLD.status IN ('live', 'ended') AND NEW.status = 'removed'
             AND public.app_scope() IS DISTINCT FROM 'shop')) THEN
      RAISE EXCEPTION 'offers: an offer goes draft → live → ended; only the platform removes one'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF current_user = 'moz_app' AND OLD.status IN ('ended', 'removed') AND NEW.status = OLD.status
       AND (to_jsonb(NEW) - 'updated_at') IS DISTINCT FROM (to_jsonb(OLD) - 'updated_at') THEN
      RAISE EXCEPTION 'offers: an ended or removed offer can''t be changed'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF OLD.status = 'live' AND NEW.status IN ('live', 'ended') THEN
      IF NEW.audience <> OLD.audience OR NEW.audience_segment IS DISTINCT FROM OLD.audience_segment THEN
        RAISE EXCEPTION 'offers: a published offer''s audience is fixed' USING ERRCODE = 'check_violation';
      END IF;
      IF OLD.age_restricted AND NOT NEW.age_restricted THEN
        RAISE EXCEPTION 'offers: a published offer''s 18+ flag only turns on' USING ERRCODE = 'check_violation';
      END IF;
      IF NEW.claims_per_customer < OLD.claims_per_customer THEN
        RAISE EXCEPTION 'offers: a published offer''s claims per customer only rise' USING ERRCODE = 'check_violation';
      END IF;
      IF NEW.starts_at <> OLD.starts_at AND (OLD.kind = 'daily_drop' OR OLD.starts_at <= now()) THEN
        RAISE EXCEPTION 'offers: a started offer''s start is fixed' USING ERRCODE = 'check_violation';
      END IF;
    END IF;
  END IF;
  IF NEW.banner_upload_id IS NOT NULL
     AND (TG_OP = 'INSERT' OR NEW.banner_upload_id IS DISTINCT FROM OLD.banner_upload_id OR NEW.status <> OLD.status)
     AND NOT EXISTS (
       SELECT 1 FROM public.uploads u
       WHERE u.id = NEW.banner_upload_id AND u.shop_id = NEW.shop_id AND u.purpose::text = 'offer_banner'
         AND u.status = 'ready' AND u.released_at IS NULL) THEN
    RAISE EXCEPTION 'offers: the banner must be this shop''s ready offer banner' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.offers_guard() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER offers_guard BEFORE INSERT OR UPDATE ON offers
  FOR EACH ROW EXECUTE FUNCTION public.offers_guard();--> statement-breakpoint
CREATE TRIGGER offers_set_updated_at BEFORE UPDATE ON offers
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint

-- ── shop_staff: the offers permission ───────────────────────────────────────────────────────────────────────
GRANT UPDATE (can_manage_offers) ON shop_staff TO moz_app;--> statement-breakpoint
GRANT SELECT (can_manage_offers) ON shop_staff TO moz_invite;--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.shop_staff_offers_reset() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF NEW.role IS DISTINCT FROM OLD.role OR (NEW.active AND NOT OLD.active) THEN
    NEW.can_manage_offers := false;
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.shop_staff_offers_reset() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER shop_staff_offers_reset BEFORE UPDATE ON shop_staff
  FOR EACH ROW EXECUTE FUNCTION public.shop_staff_offers_reset();--> statement-breakpoint
DROP FUNCTION public.shop_team();--> statement-breakpoint
CREATE FUNCTION public.shop_team()
RETURNS TABLE (staff_id uuid, user_id uuid, name text, email text, role text, active boolean,
               per_award_limit integer, can_reveal_phone boolean, joined_at timestamptz, can_manage_offers boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF public.app_shop_role() IS DISTINCT FROM 'owner' AND public.app_viewas_shop_id() IS NULL THEN
    RAISE EXCEPTION 'shop_team: owners only' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN QUERY
    SELECT s.id, s.user_id, u.name, lower(u.email), s.role::text, s.active, s.per_award_limit, s.can_reveal_phone,
           s.created_at, s.can_manage_offers
      FROM public.shop_staff s JOIN public.users u ON u.id = s.user_id
     WHERE s.shop_id = public.app_read_shop_id()
     ORDER BY s.active DESC, (s.role = 'owner') DESC, lower(u.name), s.id
     LIMIT 500;
END;
$$;--> statement-breakpoint
GRANT CREATE ON SCHEMA public TO moz_invite;--> statement-breakpoint
ALTER FUNCTION public.shop_team() OWNER TO moz_invite;--> statement-breakpoint
REVOKE CREATE ON SCHEMA public FROM moz_invite;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.shop_team() FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.shop_team() TO moz_app;--> statement-breakpoint

-- ── uploads: offer banners for the owner and staff with the permission ──────────────────────────────────────
ALTER POLICY uploads_team_read ON uploads
  USING (shop_id = (SELECT app_shop_id()) AND (SELECT app_in_shop())
         AND ((SELECT app_shop_role()) = 'owner' OR purpose = 'receipt'
              OR (purpose::text = 'offer_banner' AND (SELECT app_can_manage_offers()))));--> statement-breakpoint
ALTER POLICY uploads_team_insert ON uploads
  WITH CHECK (shop_id = (SELECT app_shop_id()) AND (SELECT app_in_shop())
              AND ((SELECT app_shop_role()) = 'owner' OR purpose = 'receipt'
                   OR (purpose::text = 'offer_banner' AND (SELECT app_can_manage_offers())))
              AND requested_by = (SELECT app_user_id()));--> statement-breakpoint
ALTER POLICY uploads_team_update ON uploads
  USING (shop_id = (SELECT app_shop_id()) AND (SELECT app_in_shop())
         AND ((SELECT app_shop_role()) = 'owner' OR purpose = 'receipt'
              OR (purpose::text = 'offer_banner' AND (SELECT app_can_manage_offers()))))
  WITH CHECK (shop_id = (SELECT app_shop_id()) AND (SELECT app_in_shop())
              AND ((SELECT app_shop_role()) = 'owner' OR purpose = 'receipt'
                   OR (purpose::text = 'offer_banner' AND (SELECT app_can_manage_offers()))));--> statement-breakpoint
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
  -- A fresh reward image or offer banner is attached by the save that first uses it (the sweep removes images
  -- never attached within 24 h); a re-posted banner is attached already.
  IF NEW.attached_at IS DISTINCT FROM OLD.attached_at
     AND NOT (OLD.attached_at IS NULL AND NEW.attached_at = now()
              AND ((NEW.purpose = 'receipt' AND NEW.status IN ('submitted', 'ready'))
                   OR (NEW.purpose::text IN ('reward', 'offer_banner') AND NEW.status = 'ready'
                       AND NEW.released_at IS NULL AND NEW.processed_at > now() - interval '20 hours'))) THEN
    RAISE EXCEPTION 'uploads: a request may only attach a submitted receipt photo or a fresh reward image or banner, once'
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
$$;
