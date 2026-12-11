-- P4-04 Moderation (PRODUCT §13, §16; COMPLIANCE §4; plan docs/phases/P4-04-plan.md §2, §1.1 D1–D12; C-212, C-218):
-- * moderation_items (one open item per target), moderation_reports, moderation_actions (append-only),
--   moderation_appeals, seller_strikes, marketplace_suspensions, moderation_snapshots; listings.held_terms.
-- * Owner moz_moderation (new NOLOGIN role, KI-66 five places): the listings_enqueue and private_offer_flags_enqueue
--   triggers, moderation_report, moderation_decide, moderation_appeal, moderation_appeal_decide,
--   moderation_own_actions and moderation_open_on_sight (removal on sight, D11). The web role writes none of these tables directly; admin Owner and Moderator read them
--   through RLS, a customer reads their own reports, appeals, strikes and suspension.
-- * listings_guard: held_terms only grow (merged, sorted) under the web role and hold the listing in pending_review,
--   also on an edit of an active listing (C-212b); a suspended seller can't edit or renew (C-218).
-- * listing_admit refuses a suspended seller; listing_seller_open is false for one (every buyer surface hides their
--   listings in the same transaction); listing_reveal refuses a suspended buyer (C-218).
-- * Retention 2 years after the decision (D9, guards on the worker); erasure nulls the person's ids and deletes
--   their strikes and suspension (trigger on the erasing profile update).
-- Audit rows and outbox notices are written by the service in the definer's transaction (the existing pattern).
-- contract: new tables; listings gains a NULL-able column without a default (no rewrite); CREATE OR REPLACE keeps the
-- four replaced functions' signatures, owners and grants.
SET lock_timeout = '5s';--> statement-breakpoint
CREATE TYPE "public"."moderation_action" AS ENUM('approve', 'remove', 'warn', 'suspend', 'dismiss', 'appeal_grant', 'appeal_deny', 'lift');--> statement-breakpoint
CREATE TYPE "public"."moderation_appeal_status" AS ENUM('open', 'granted', 'denied');--> statement-breakpoint
CREATE TYPE "public"."moderation_item_kind" AS ENUM('listing', 'seller', 'feedback', 'offer', 'private_offer_flag');--> statement-breakpoint
CREATE TYPE "public"."moderation_item_status" AS ENUM('open', 'decided');--> statement-breakpoint
CREATE TYPE "public"."moderation_report_reason" AS ENUM('prohibited_item', 'scam', 'misleading', 'offensive', 'contact_details', 'harassment', 'impersonation', 'abusive', 'personal_info', 'spam', 'other');--> statement-breakpoint
CREATE TYPE "public"."moderation_report_status" AS ENUM('open', 'upheld', 'dismissed');--> statement-breakpoint
CREATE TYPE "public"."moderation_source" AS ENUM('keyword', 'new_seller', 'report', 'on_sight', 'flag');--> statement-breakpoint
CREATE TABLE "marketplace_suspensions" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"action_id" uuid NOT NULL,
	"automatic" boolean NOT NULL,
	"suspended_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "moderation_actions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"item_id" uuid NOT NULL,
	"actor_id" uuid,
	"action" "moderation_action" NOT NULL,
	"reason" text,
	"sole_moderator" boolean DEFAULT false NOT NULL,
	"listing_version" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "moderation_actions_reason" CHECK (("moderation_actions"."action" NOT IN ('remove', 'warn', 'suspend', 'appeal_deny') OR "moderation_actions"."reason" IS NOT NULL)
          AND ("moderation_actions"."reason" IS NULL OR char_length("moderation_actions"."reason") BETWEEN 3 AND 500))
);
--> statement-breakpoint
CREATE TABLE "moderation_appeals" (
	"id" uuid PRIMARY KEY NOT NULL,
	"action_id" uuid NOT NULL,
	"seller_id" uuid,
	"text" text NOT NULL,
	"status" "moderation_appeal_status" DEFAULT 'open' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"decided_at" timestamp with time zone,
	CONSTRAINT "moderation_appeals_text" CHECK (char_length("moderation_appeals"."text") BETWEEN 1 AND 1000),
	CONSTRAINT "moderation_appeals_decided" CHECK (("moderation_appeals"."status" = 'open') = ("moderation_appeals"."decided_at" IS NULL))
);
--> statement-breakpoint
CREATE TABLE "moderation_items" (
	"id" uuid PRIMARY KEY NOT NULL,
	"kind" "moderation_item_kind" NOT NULL,
	"target_id" uuid NOT NULL,
	"subject_user_id" uuid,
	"shop_id" uuid,
	"source" "moderation_source" NOT NULL,
	"matched_terms" text[] DEFAULT '{}'::text[] NOT NULL,
	"status" "moderation_item_status" DEFAULT 'open' NOT NULL,
	"opened_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sla_due_at" timestamp with time zone NOT NULL,
	"decided_at" timestamp with time zone,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "moderation_items_decided" CHECK (("moderation_items"."status" = 'decided') = ("moderation_items"."decided_at" IS NOT NULL)),
	CONSTRAINT "moderation_items_version" CHECK ("moderation_items"."version" >= 1)
);
--> statement-breakpoint
CREATE TABLE "moderation_reports" (
	"id" uuid PRIMARY KEY NOT NULL,
	"item_id" uuid NOT NULL,
	"reporter_id" uuid,
	"reporter_shop_id" uuid,
	"reason" "moderation_report_reason" NOT NULL,
	"details" text,
	"status" "moderation_report_status" DEFAULT 'open' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"decided_at" timestamp with time zone,
	CONSTRAINT "moderation_reports_details" CHECK ("moderation_reports"."details" IS NULL OR char_length("moderation_reports"."details") BETWEEN 1 AND 500)
);
--> statement-breakpoint
CREATE TABLE "moderation_snapshots" (
	"listing_id" uuid PRIMARY KEY NOT NULL,
	"seller_id" uuid,
	"title" text NOT NULL,
	"description" text NOT NULL,
	"photo_keys" text[] DEFAULT '{}'::text[] NOT NULL,
	"reason" text NOT NULL,
	"removed_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "seller_strikes" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"action_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"revoked_at" timestamp with time zone,
	"revoked_by" uuid
);
--> statement-breakpoint
ALTER TABLE "listings" ADD COLUMN "held_terms" text[];--> statement-breakpoint
ALTER TABLE "marketplace_suspensions" ADD CONSTRAINT "marketplace_suspensions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "marketplace_suspensions" ADD CONSTRAINT "marketplace_suspensions_action_id_moderation_actions_id_fk" FOREIGN KEY ("action_id") REFERENCES "public"."moderation_actions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "moderation_actions" ADD CONSTRAINT "moderation_actions_item_id_moderation_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."moderation_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "moderation_actions" ADD CONSTRAINT "moderation_actions_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "moderation_appeals" ADD CONSTRAINT "moderation_appeals_action_id_moderation_actions_id_fk" FOREIGN KEY ("action_id") REFERENCES "public"."moderation_actions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "moderation_appeals" ADD CONSTRAINT "moderation_appeals_seller_id_users_id_fk" FOREIGN KEY ("seller_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "moderation_items" ADD CONSTRAINT "moderation_items_subject_user_id_users_id_fk" FOREIGN KEY ("subject_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "moderation_items" ADD CONSTRAINT "moderation_items_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "moderation_reports" ADD CONSTRAINT "moderation_reports_item_id_moderation_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."moderation_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "moderation_reports" ADD CONSTRAINT "moderation_reports_reporter_id_users_id_fk" FOREIGN KEY ("reporter_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "moderation_reports" ADD CONSTRAINT "moderation_reports_reporter_shop_id_shops_id_fk" FOREIGN KEY ("reporter_shop_id") REFERENCES "public"."shops"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "moderation_snapshots" ADD CONSTRAINT "moderation_snapshots_seller_id_users_id_fk" FOREIGN KEY ("seller_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "seller_strikes" ADD CONSTRAINT "seller_strikes_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "seller_strikes" ADD CONSTRAINT "seller_strikes_action_id_moderation_actions_id_fk" FOREIGN KEY ("action_id") REFERENCES "public"."moderation_actions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "seller_strikes" ADD CONSTRAINT "seller_strikes_revoked_by_users_id_fk" FOREIGN KEY ("revoked_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "marketplace_suspensions_action_idx" ON "marketplace_suspensions" USING btree ("action_id");--> statement-breakpoint
CREATE INDEX "moderation_actions_item_idx" ON "moderation_actions" USING btree ("item_id","created_at");--> statement-breakpoint
CREATE INDEX "moderation_actions_actor_idx" ON "moderation_actions" USING btree ("actor_id");--> statement-breakpoint
CREATE UNIQUE INDEX "moderation_appeals_action_uq" ON "moderation_appeals" USING btree ("action_id");--> statement-breakpoint
CREATE INDEX "moderation_appeals_status_idx" ON "moderation_appeals" USING btree ("status","created_at");--> statement-breakpoint
CREATE INDEX "moderation_appeals_seller_idx" ON "moderation_appeals" USING btree ("seller_id");--> statement-breakpoint
CREATE UNIQUE INDEX "moderation_items_open_target_uq" ON "moderation_items" USING btree ("kind","target_id") WHERE "moderation_items"."status" = 'open';--> statement-breakpoint
CREATE INDEX "moderation_items_status_sla_idx" ON "moderation_items" USING btree ("status","sla_due_at");--> statement-breakpoint
CREATE INDEX "moderation_items_subject_idx" ON "moderation_items" USING btree ("subject_user_id");--> statement-breakpoint
CREATE INDEX "moderation_items_decided_idx" ON "moderation_items" USING btree ("decided_at");--> statement-breakpoint
CREATE UNIQUE INDEX "moderation_reports_reporter_item_uq" ON "moderation_reports" USING btree ("reporter_id","item_id");--> statement-breakpoint
CREATE INDEX "moderation_reports_item_idx" ON "moderation_reports" USING btree ("item_id");--> statement-breakpoint
CREATE INDEX "moderation_snapshots_removed_idx" ON "moderation_snapshots" USING btree ("removed_at");--> statement-breakpoint
CREATE UNIQUE INDEX "seller_strikes_action_uq" ON "seller_strikes" USING btree ("action_id");--> statement-breakpoint
CREATE INDEX "seller_strikes_user_active_idx" ON "seller_strikes" USING btree ("user_id") WHERE "seller_strikes"."revoked_at" IS NULL;--> statement-breakpoint

-- ── grants and RLS for the web role ─────────────────────────────────────────────────────────────────────────
REVOKE ALL ON moderation_items, moderation_reports, moderation_actions, moderation_appeals, seller_strikes,
  marketplace_suspensions, moderation_snapshots FROM PUBLIC, moz_auth, moz_app;--> statement-breakpoint
REVOKE TRUNCATE, REFERENCES, TRIGGER ON moderation_items, moderation_reports, moderation_actions, moderation_appeals,
  seller_strikes, marketplace_suspensions, moderation_snapshots FROM moz_worker;--> statement-breakpoint
-- The worker only purges (2 years, guards below); the definers write everything else.
REVOKE INSERT, UPDATE ON moderation_items, moderation_reports, moderation_actions, moderation_appeals, seller_strikes,
  marketplace_suspensions, moderation_snapshots FROM moz_worker;--> statement-breakpoint
GRANT SELECT ON moderation_items, moderation_reports, moderation_actions, moderation_appeals, seller_strikes,
  marketplace_suspensions, moderation_snapshots TO moz_app;--> statement-breakpoint
ALTER TABLE moderation_items ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE moderation_items FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE moderation_reports ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE moderation_reports FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE moderation_actions ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE moderation_actions FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE moderation_appeals ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE moderation_appeals FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE seller_strikes ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE seller_strikes FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE marketplace_suspensions ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE marketplace_suspensions FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE moderation_snapshots ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE moderation_snapshots FORCE ROW LEVEL SECURITY;--> statement-breakpoint
-- Admin Owner and Moderator read every moderation record (the queue, item context, history, appeals).
CREATE POLICY moderation_items_admin_read ON moderation_items AS PERMISSIVE FOR SELECT TO moz_app
  USING ((SELECT app_admin_role()) IN ('owner', 'moderator'));--> statement-breakpoint
CREATE POLICY moderation_reports_admin_read ON moderation_reports AS PERMISSIVE FOR SELECT TO moz_app
  USING ((SELECT app_admin_role()) IN ('owner', 'moderator'));--> statement-breakpoint
CREATE POLICY moderation_actions_admin_read ON moderation_actions AS PERMISSIVE FOR SELECT TO moz_app
  USING ((SELECT app_admin_role()) IN ('owner', 'moderator'));--> statement-breakpoint
CREATE POLICY moderation_appeals_admin_read ON moderation_appeals AS PERMISSIVE FOR SELECT TO moz_app
  USING ((SELECT app_admin_role()) IN ('owner', 'moderator'));--> statement-breakpoint
CREATE POLICY seller_strikes_admin_read ON seller_strikes AS PERMISSIVE FOR SELECT TO moz_app
  USING ((SELECT app_admin_role()) IN ('owner', 'moderator'));--> statement-breakpoint
CREATE POLICY marketplace_suspensions_admin_read ON marketplace_suspensions AS PERMISSIVE FOR SELECT TO moz_app
  USING ((SELECT app_admin_role()) IN ('owner', 'moderator'));--> statement-breakpoint
CREATE POLICY moderation_snapshots_admin_read ON moderation_snapshots AS PERMISSIVE FOR SELECT TO moz_app
  USING ((SELECT app_admin_role()) IN ('owner', 'moderator'));--> statement-breakpoint
-- A reporter reads their own reports (a customer, or a shop team member for a feedback report); never who else did.
CREATE POLICY moderation_reports_own_read ON moderation_reports AS PERMISSIVE FOR SELECT TO moz_app
  USING ((SELECT app_scope()) IN ('customer', 'shop') AND reporter_id = (SELECT app_user_id()));--> statement-breakpoint
-- A seller reads their own appeals, strikes and suspension (My listings, the Sell page); actions through
-- moderation_own_actions (never the moderator's id).
CREATE POLICY moderation_appeals_own_read ON moderation_appeals AS PERMISSIVE FOR SELECT TO moz_app
  USING ((SELECT app_scope()) = 'customer' AND seller_id = (SELECT app_user_id()));--> statement-breakpoint
CREATE POLICY seller_strikes_own_read ON seller_strikes AS PERMISSIVE FOR SELECT TO moz_app
  USING ((SELECT app_scope()) = 'customer' AND user_id = (SELECT app_user_id()));--> statement-breakpoint
CREATE POLICY marketplace_suspensions_own_read ON marketplace_suspensions AS PERMISSIVE FOR SELECT TO moz_app
  USING ((SELECT app_scope()) = 'customer' AND user_id = (SELECT app_user_id()));--> statement-breakpoint
-- held_terms: the service writes the matcher's hits; the web role never reads them back (the term is for moderators,
-- who read moderation_items.matched_terms). INSERT is table-wide already (0122).
GRANT UPDATE (held_terms) ON listings TO moz_app;--> statement-breakpoint
-- Moderators open any listing and its photos from the queue (pending and removed ones too); never the sealed phone
-- (the column grant of 0122 still leaves it out).
CREATE POLICY listings_moderation_read ON listings AS PERMISSIVE FOR SELECT TO moz_app
  USING ((SELECT app_admin_role()) IN ('owner', 'moderator'));--> statement-breakpoint
CREATE POLICY listing_photos_moderation_read ON listing_photos AS PERMISSIVE FOR SELECT TO moz_app
  USING ((SELECT app_admin_role()) IN ('owner', 'moderator'));--> statement-breakpoint
-- D7: the report's acknowledgement goes into the reporter's own inbox in the report's transaction (no push).
CREATE POLICY notifications_report_received ON notifications AS PERMISSIVE FOR INSERT TO moz_app
  WITH CHECK (type = 'report_received' AND category = 'transactional'
              AND user_id = (SELECT app_user_id())
              AND (((SELECT app_scope()) = 'customer' AND shop_id IS NULL)
                   OR ((SELECT app_scope()) = 'shop' AND (SELECT app_in_shop())
                       AND shop_id = (SELECT app_shop_id()))));--> statement-breakpoint

-- ── moz_moderation: the definers' owner ─────────────────────────────────────────────────────────────────────
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'moz_moderation') THEN
    CREATE ROLE moz_moderation NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  END IF;
END;
$$;--> statement-breakpoint
GRANT moz_moderation TO CURRENT_USER;--> statement-breakpoint
GRANT moz_listing TO CURRENT_USER;--> statement-breakpoint
GRANT moz_reveal TO CURRENT_USER;--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO moz_moderation;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.app_user_id(), public.app_scope(), public.app_shop_id(), public.app_in_shop(),
  public.app_admin_role() TO moz_moderation;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.app_blocked_between(uuid, uuid) TO moz_moderation;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.listing_seller_open(uuid) TO moz_moderation;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON moderation_items, moderation_reports, moderation_appeals TO moz_moderation;--> statement-breakpoint
GRANT SELECT, INSERT ON moderation_actions, moderation_snapshots TO moz_moderation;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON seller_strikes TO moz_moderation;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON marketplace_suspensions TO moz_moderation;--> statement-breakpoint
CREATE POLICY moderation_items_moderation ON moderation_items AS PERMISSIVE FOR ALL TO moz_moderation
  USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY moderation_reports_moderation ON moderation_reports AS PERMISSIVE FOR ALL TO moz_moderation
  USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY moderation_actions_moderation ON moderation_actions AS PERMISSIVE FOR ALL TO moz_moderation
  USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY moderation_appeals_moderation ON moderation_appeals AS PERMISSIVE FOR ALL TO moz_moderation
  USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY seller_strikes_moderation ON seller_strikes AS PERMISSIVE FOR ALL TO moz_moderation
  USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY marketplace_suspensions_moderation ON marketplace_suspensions AS PERMISSIVE FOR ALL TO moz_moderation
  USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY moderation_snapshots_moderation ON moderation_snapshots AS PERMISSIVE FOR ALL TO moz_moderation
  USING (true) WITH CHECK (true);--> statement-breakpoint
-- What the definers read and change elsewhere: a listing's state and text (approve, remove, restore), its photo ids
-- (the snapshot), the seller record, an offer's state, a feedback note (removed by a decision), the team (D5).
GRANT SELECT (id, seller_id, status, title, description, expires_at, ended_at, version, held_terms),
  UPDATE (status, ended_at, held_terms, updated_at) ON listings TO moz_moderation;--> statement-breakpoint
CREATE POLICY listings_moderation ON listings AS PERMISSIVE FOR ALL TO moz_moderation
  USING (true) WITH CHECK (true);--> statement-breakpoint
GRANT SELECT (listing_id, upload_id, position) ON listing_photos TO moz_moderation;--> statement-breakpoint
CREATE POLICY listing_photos_moderation ON listing_photos AS PERMISSIVE FOR SELECT TO moz_moderation
  USING (true);--> statement-breakpoint
GRANT SELECT (user_id, seller_code) ON marketplace_sellers TO moz_moderation;--> statement-breakpoint
CREATE POLICY marketplace_sellers_moderation ON marketplace_sellers AS PERMISSIVE FOR SELECT TO moz_moderation
  USING (true);--> statement-breakpoint
GRANT SELECT (id, shop_id, status) ON offers TO moz_moderation;--> statement-breakpoint
CREATE POLICY offers_moderation ON offers AS PERMISSIVE FOR SELECT TO moz_moderation USING (true);--> statement-breakpoint
GRANT SELECT (id, shop_id, membership_id, note), UPDATE (note) ON feedback TO moz_moderation;--> statement-breakpoint
CREATE POLICY feedback_moderation ON feedback AS PERMISSIVE FOR ALL TO moz_moderation
  USING (true) WITH CHECK (true);--> statement-breakpoint
GRANT SELECT (id, user_id) ON memberships TO moz_moderation;--> statement-breakpoint
CREATE POLICY memberships_moderation ON memberships AS PERMISSIVE FOR SELECT TO moz_moderation
  USING (true);--> statement-breakpoint
GRANT SELECT (user_id, role, active) ON admin_members TO moz_moderation;--> statement-breakpoint
CREATE POLICY admin_members_moderation ON admin_members AS PERMISSIVE FOR SELECT TO moz_moderation
  USING (true);--> statement-breakpoint
-- The replaced listing functions' owners read the suspension (C-218).
GRANT SELECT (user_id) ON marketplace_suspensions TO moz_listing;--> statement-breakpoint
CREATE POLICY marketplace_suspensions_listing ON marketplace_suspensions AS PERMISSIVE FOR SELECT TO moz_listing
  USING (true);--> statement-breakpoint
GRANT SELECT (user_id) ON marketplace_suspensions TO moz_reveal;--> statement-breakpoint
CREATE POLICY marketplace_suspensions_reveal ON marketplace_suspensions AS PERMISSIVE FOR SELECT TO moz_reveal
  USING (user_id = public.app_user_id());--> statement-breakpoint

-- ── listing_seller_open (CREATE OR REPLACE of 0124's): a suspended seller is closed too (C-218) ─────────────
CREATE OR REPLACE FUNCTION public.listing_seller_open(p_seller uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM public.users u
                  WHERE u.id = p_seller AND u.blocked_at IS NULL AND u.erased_at IS NULL)
     AND NOT EXISTS (SELECT 1 FROM public.marketplace_suspensions s WHERE s.user_id = p_seller)
$$;--> statement-breakpoint

-- ── listing_admit (CREATE OR REPLACE of 0122's): a suspended seller neither creates nor renews (C-218) ───────
CREATE OR REPLACE FUNCTION public.listing_admit(p_seller uuid, p_id uuid, p_insert boolean) RETURNS text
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
  IF EXISTS (SELECT 1 FROM public.marketplace_suspensions s WHERE s.user_id = p_seller) THEN
    RAISE EXCEPTION 'listings: the seller is suspended from the marketplace'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'listings_suspended';
  END IF;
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

-- ── listings_guard (CREATE OR REPLACE of 0126's): held terms (C-212) and the suspension wall (C-218) ─────────
-- held_terms under the web role: merged with what the row already holds (sorted, unique; never cleared, only
-- moderation_decide's approval clears them), kept as they are by every update that isn't a content edit; a listing
-- holding terms is pending_review on insert and after a content edit, also when it was active. A suspended seller
-- can't edit the content or renew; hiding the number, ending and marking sold stay open (C-218).
CREATE OR REPLACE FUNCTION public.listings_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  meta CONSTANT text[] := ARRAY['status', 'ended_at', 'expires_at', 'version', 'updated_at'];
  hide CONSTANT text[] := ARRAY['contact_phone_hidden', 'updated_at'];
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
    NEW.held_terms := (SELECT pg_catalog.array_agg(DISTINCT t ORDER BY t) FROM pg_catalog.unnest(NEW.held_terms) t
                        WHERE t IS NOT NULL);
    NEW.status := CASE WHEN NEW.held_terms IS NOT NULL THEN 'pending_review' ELSE v_status END::public.listing_status;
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
  -- P4-03: hiding or showing the number keeps the version (an open edit form isn't made stale) and changes nothing
  -- else in the same update.
  IF NEW.contact_phone_hidden IS DISTINCT FROM OLD.contact_phone_hidden THEN
    IF (to_jsonb(NEW) - hide) IS DISTINCT FROM (to_jsonb(OLD) - hide) THEN
      RAISE EXCEPTION 'listings: hiding or showing the number changes nothing else'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.version IS DISTINCT FROM OLD.version + 1 THEN
    RAISE EXCEPTION 'listings: every change raises the version by one'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    -- End (seller's choice) or sold; never back to active, never removed (moderation_decide's path).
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
  -- C-218: content edits and renewals need an unsuspended seller (the row is the caller's own: listings_own_update).
  IF EXISTS (SELECT 1 FROM public.marketplace_suspensions s WHERE s.user_id = NEW.seller_id) THEN
    RAISE EXCEPTION 'listings: the seller is suspended from the marketplace'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'listings_suspended';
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
  -- A content edit or renewal (C-212b): the hits only grow, and any hit holds the listing for review (an approved
  -- listing holds none: the approval cleared them).
  NEW.held_terms := (SELECT pg_catalog.array_agg(DISTINCT t ORDER BY t)
                       FROM pg_catalog.unnest(coalesce(OLD.held_terms, '{}'::text[]) || coalesce(NEW.held_terms, '{}'::text[])) t
                      WHERE t IS NOT NULL);
  IF NEW.held_terms IS NOT NULL THEN
    NEW.status := 'pending_review';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint

-- ── listing_reveal (CREATE OR REPLACE of 0126's): a suspended buyer gets `forbidden` (C-218) ────────────────
CREATE OR REPLACE FUNCTION public.listing_reveal(p_listing uuid, p_reveal_id uuid)
RETURNS TABLE (outcome text, phone_enc text, phone_key_id text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_viewer uuid := public.app_user_id();
  v_day date := (now() AT TIME ZONE 'Europe/London')::date;
  v_adult boolean;
  v_seller uuid;
  v_status text;
  v_expires timestamptz;
  v_enc text;
  v_key text;
  v_hidden boolean;
  v_today integer;
BEGIN
  IF public.app_scope() IS DISTINCT FROM 'customer' OR v_viewer IS NULL THEN
    RAISE EXCEPTION 'listing_reveal: a signed-in customer only' USING ERRCODE = '42501';
  END IF;
  IF p_listing IS NULL OR p_reveal_id IS NULL THEN
    RAISE EXCEPTION 'listing_reveal: invalid arguments' USING ERRCODE = '22023';
  END IF;
  -- The count below must see what a concurrent reveal committed while this one waited on the lock.
  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'listing_reveal: needs READ COMMITTED' USING ERRCODE = '25000';
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('reveals:' || v_viewer::text, 0));
  IF NOT EXISTS (SELECT 1 FROM public.users u
                  WHERE u.id = v_viewer AND u.blocked_at IS NULL AND u.erased_at IS NULL)
     OR EXISTS (SELECT 1 FROM public.marketplace_suspensions s WHERE s.user_id = v_viewer) THEN
    RETURN QUERY SELECT 'forbidden'::text, NULL::text, NULL::text;
    RETURN;
  END IF;
  SELECT c.is_adult_confirmed INTO v_adult FROM public.customer_profiles c
   WHERE c.user_id = v_viewer AND c.erased_at IS NULL;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'forbidden'::text, NULL::text, NULL::text;
    RETURN;
  END IF;
  IF NOT v_adult THEN
    RETURN QUERY SELECT 'adult_required'::text, NULL::text, NULL::text;
    RETURN;
  END IF;
  SELECT l.seller_id, l.status::text, l.expires_at, l.contact_phone_enc, l.contact_phone_key_id, l.contact_phone_hidden
    INTO v_seller, v_status, v_expires, v_enc, v_key, v_hidden
    FROM public.listings l WHERE l.id = p_listing;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::text, NULL::text;
    RETURN;
  END IF;
  IF v_seller = v_viewer THEN
    RETURN QUERY SELECT 'own'::text, NULL::text, NULL::text;
    RETURN;
  END IF;
  IF v_status IN ('pending_review', 'removed') OR NOT public.listing_seller_open(v_seller)
     OR public.app_blocked_between(v_viewer, v_seller) THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::text, NULL::text;
    RETURN;
  END IF;
  IF v_status <> 'active' OR v_expires <= now() THEN
    RETURN QUERY SELECT 'ended'::text, NULL::text, NULL::text;
    RETURN;
  END IF;
  IF v_hidden OR v_enc IS NULL THEN
    RETURN QUERY SELECT 'hidden'::text, NULL::text, NULL::text;
    RETURN;
  END IF;
  IF EXISTS (SELECT 1 FROM public.listing_reveals r
              WHERE r.viewer_id = v_viewer AND r.reveal_day = v_day AND r.listing_id = p_listing) THEN
    RETURN QUERY SELECT 'ok'::text, v_enc, v_key;
    RETURN;
  END IF;
  SELECT count(*) INTO v_today FROM public.listing_reveals r
   WHERE r.viewer_id = v_viewer AND r.reveal_day = v_day;
  IF v_today >= 20 THEN
    RETURN QUERY SELECT 'limit'::text, NULL::text, NULL::text;
    RETURN;
  END IF;
  INSERT INTO public.listing_reveals (id, listing_id, viewer_id, seller_id, reveal_day, created_at)
  VALUES (p_reveal_id, p_listing, v_viewer, v_seller, v_day, now());
  RETURN QUERY SELECT 'ok'::text, v_enc, v_key;
END;
$$;--> statement-breakpoint

-- ── the queue fills itself: held listings and P3-06's private offer flags (D12) ─────────────────────────────
-- A listing entering pending_review (insert, a held edit of an active one) opens or joins its item (source keyword
-- when it holds terms, else new_seller), merging the terms; any content edit of a listing with an open item raises
-- the item's version, so a decision made on the older text is refused (`changed`).
CREATE FUNCTION public.listings_enqueue() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_edit boolean := TG_OP = 'UPDATE' AND NEW.version IS DISTINCT FROM OLD.version;
  v_entering boolean := NEW.status = 'pending_review' AND (TG_OP = 'INSERT' OR OLD.status <> 'pending_review');
BEGIN
  IF NEW.status = 'pending_review' AND (v_entering OR v_edit) THEN
    INSERT INTO public.moderation_items AS i
      (id, kind, target_id, subject_user_id, source, matched_terms, opened_at, sla_due_at)
    VALUES (gen_random_uuid(), 'listing', NEW.id, NEW.seller_id,
            CASE WHEN NEW.held_terms IS NOT NULL THEN 'keyword' ELSE 'new_seller' END::public.moderation_source,
            coalesce(NEW.held_terms, '{}'::text[]), now(), now() + interval '48 hours')
    ON CONFLICT (kind, target_id) WHERE status = 'open' DO UPDATE
      SET matched_terms = (SELECT coalesce(pg_catalog.array_agg(DISTINCT t ORDER BY t), '{}'::text[])
                             FROM pg_catalog.unnest(i.matched_terms || excluded.matched_terms) t),
          version = i.version + CASE WHEN v_edit THEN 1 ELSE 0 END;
  ELSIF v_edit THEN
    UPDATE public.moderation_items i SET version = i.version + 1
     WHERE i.kind = 'listing' AND i.target_id = NEW.id AND i.status = 'open';
  END IF;
  RETURN NULL;
END;
$$;--> statement-breakpoint
CREATE TRIGGER listings_enqueue AFTER INSERT OR UPDATE ON listings
  FOR EACH ROW EXECUTE FUNCTION public.listings_enqueue();--> statement-breakpoint
-- D12: a customer's flag on a private offer opens (or joins) the offer's flag item; no strikes (a shop, not a seller).
CREATE FUNCTION public.private_offer_flags_enqueue() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  INSERT INTO public.moderation_items AS i (id, kind, target_id, shop_id, source, opened_at, sla_due_at)
  VALUES (gen_random_uuid(), 'private_offer_flag', NEW.offer_id, NEW.shop_id, 'flag', now(), now() + interval '48 hours')
  ON CONFLICT (kind, target_id) WHERE status = 'open' DO NOTHING;
  RETURN NULL;
END;
$$;--> statement-breakpoint
CREATE TRIGGER private_offer_flags_enqueue AFTER INSERT ON private_offer_flags
  FOR EACH ROW EXECUTE FUNCTION public.private_offer_flags_enqueue();--> statement-breakpoint

-- ── moderation_report: a report and its open item (D6, §5) ──────────────────────────────────────────────────
-- Customers report a live listing, a seller or a live offer; a shop's team reports feedback their shop received.
-- Outcomes: ok (new report), repeat (this reporter already reported the open item: same answer, nothing new),
-- own (their own listing or profile), not_found (missing, not visible to them, or across a block), gone (already
-- taken down: removed, suspended, a removed note), ended (a sold, ended or expired listing, an ended offer).
-- p_report_id / p_item_id are the caller's new ids (the item's is used only when no item is open).
CREATE FUNCTION public.moderation_report(p_kind text, p_target uuid, p_reason text, p_details text,
  p_report_id uuid, p_item_id uuid)
RETURNS TABLE (outcome text, report_id uuid, item_id uuid)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
#variable_conflict use_column
DECLARE
  v_user uuid := public.app_user_id();
  v_scope text := public.app_scope();
  v_shop uuid;
  v_subject uuid;
  v_status text;
  v_expires timestamptz;
  v_note text;
  v_item uuid;
  v_report uuid;
BEGIN
  IF p_kind IS NULL OR p_kind NOT IN ('listing', 'seller', 'offer', 'feedback') OR p_target IS NULL
     OR p_report_id IS NULL OR p_item_id IS NULL
     OR p_reason IS NULL OR NOT (p_reason = ANY (CASE p_kind
          WHEN 'seller' THEN ARRAY['scam', 'harassment', 'impersonation', 'other']
          WHEN 'feedback' THEN ARRAY['abusive', 'personal_info', 'spam', 'other']
          ELSE ARRAY['prohibited_item', 'scam', 'misleading', 'offensive', 'contact_details', 'other'] END))
     OR (p_details IS NOT NULL AND char_length(p_details) NOT BETWEEN 1 AND 500) THEN
    RAISE EXCEPTION 'moderation_report: invalid arguments' USING ERRCODE = '22023';
  END IF;
  IF v_user IS NULL OR (p_kind = 'feedback' AND (v_scope IS DISTINCT FROM 'shop' OR NOT public.app_in_shop()))
     OR (p_kind <> 'feedback' AND v_scope IS DISTINCT FROM 'customer') THEN
    RAISE EXCEPTION 'moderation_report: a customer reports listings, sellers and offers; a shop team its feedback'
      USING ERRCODE = '42501';
  END IF;
  IF p_kind = 'listing' THEN
    SELECT l.seller_id, l.status::text, l.expires_at INTO v_subject, v_status, v_expires
      FROM public.listings l WHERE l.id = p_target;
    IF NOT FOUND THEN
      RETURN QUERY SELECT 'not_found'::text, NULL::uuid, NULL::uuid;
      RETURN;
    END IF;
    IF v_subject = v_user THEN
      RETURN QUERY SELECT 'own'::text, NULL::uuid, NULL::uuid;
      RETURN;
    END IF;
    IF v_status = 'pending_review' OR public.app_blocked_between(v_user, v_subject) THEN
      RETURN QUERY SELECT 'not_found'::text, NULL::uuid, NULL::uuid;
      RETURN;
    END IF;
    IF v_status = 'removed' OR NOT public.listing_seller_open(v_subject) THEN
      RETURN QUERY SELECT 'gone'::text, NULL::uuid, NULL::uuid;
      RETURN;
    END IF;
    IF v_status <> 'active' OR v_expires <= now() THEN
      RETURN QUERY SELECT 'ended'::text, NULL::uuid, NULL::uuid;
      RETURN;
    END IF;
  ELSIF p_kind = 'seller' THEN
    IF NOT EXISTS (SELECT 1 FROM public.marketplace_sellers s WHERE s.user_id = p_target)
       OR public.app_blocked_between(v_user, p_target) THEN
      RETURN QUERY SELECT 'not_found'::text, NULL::uuid, NULL::uuid;
      RETURN;
    END IF;
    IF p_target = v_user THEN
      RETURN QUERY SELECT 'own'::text, NULL::uuid, NULL::uuid;
      RETURN;
    END IF;
    IF NOT public.listing_seller_open(p_target) THEN
      RETURN QUERY SELECT 'gone'::text, NULL::uuid, NULL::uuid;
      RETURN;
    END IF;
    v_subject := p_target;
  ELSIF p_kind = 'offer' THEN
    SELECT o.shop_id, o.status::text INTO v_shop, v_status FROM public.offers o WHERE o.id = p_target;
    IF NOT FOUND OR v_status = 'draft' THEN
      RETURN QUERY SELECT 'not_found'::text, NULL::uuid, NULL::uuid;
      RETURN;
    END IF;
    IF v_status = 'removed' THEN
      RETURN QUERY SELECT 'gone'::text, NULL::uuid, NULL::uuid;
      RETURN;
    END IF;
    IF v_status <> 'live' THEN
      RETURN QUERY SELECT 'ended'::text, NULL::uuid, NULL::uuid;
      RETURN;
    END IF;
  ELSE
    SELECT f.shop_id, m.user_id, f.note INTO v_shop, v_subject, v_note
      FROM public.feedback f JOIN public.memberships m ON m.id = f.membership_id
     WHERE f.id = p_target AND f.shop_id = public.app_shop_id();
    IF NOT FOUND THEN
      RETURN QUERY SELECT 'not_found'::text, NULL::uuid, NULL::uuid;
      RETURN;
    END IF;
    IF v_note IS NULL THEN
      RETURN QUERY SELECT 'gone'::text, NULL::uuid, NULL::uuid;
      RETURN;
    END IF;
  END IF;
  INSERT INTO public.moderation_items AS i (id, kind, target_id, subject_user_id, shop_id, source, opened_at, sla_due_at)
  VALUES (p_item_id, p_kind::public.moderation_item_kind, p_target, v_subject, v_shop, 'report', now(),
          now() + interval '48 hours')
  ON CONFLICT (kind, target_id) WHERE status = 'open'
    DO UPDATE SET sla_due_at = LEAST(i.sla_due_at, excluded.sla_due_at)
  RETURNING i.id INTO v_item;
  INSERT INTO public.moderation_reports AS r (id, item_id, reporter_id, reporter_shop_id, reason, details)
  VALUES (p_report_id, v_item, v_user, CASE WHEN p_kind = 'feedback' THEN v_shop END,
          p_reason::public.moderation_report_reason, p_details)
  ON CONFLICT (reporter_id, item_id) DO NOTHING
  RETURNING r.id INTO v_report;
  IF v_report IS NULL THEN
    SELECT r.id INTO v_report FROM public.moderation_reports r WHERE r.item_id = v_item AND r.reporter_id = v_user;
    RETURN QUERY SELECT 'repeat'::text, v_report, v_item;
    RETURN;
  END IF;
  RETURN QUERY SELECT 'ok'::text, v_report, v_item;
END;
$$;--> statement-breakpoint

-- ── moderation_decide: a moderator's decision on an open item (§4.2, D2, D3, C-212c/d) ──────────────────────
-- Admin Owner or Moderator only. Outcomes: ok, not_found, already_decided (another decision got there first),
-- changed (the listing was edited since the moderator read the item: p_expected_version is stale), conflict (the
-- moderator reported this item), invalid (an action that doesn't apply to the item's kind). Remove/warn/suspend on a
-- listing or seller add a strike; the 3rd active strike suspends once (advisory lock per seller, READ COMMITTED); a
-- suspend action suspends at once. Remove on a listing ends it as removed and keeps a snapshot; on feedback it
-- clears the note; on an offer or a private offer flag the service removes the offer in the same transaction
-- (P3-06's path). The service then writes the audit row and the outbox notices.
CREATE FUNCTION public.moderation_decide(p_item uuid, p_action text, p_reason text, p_expected_version integer,
  p_action_id uuid)
RETURNS TABLE (outcome text, subject_user_id uuid, suspended boolean)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
#variable_conflict use_column
DECLARE
  v_actor uuid := public.app_user_id();
  v_item public.moderation_items%ROWTYPE;
  v_listing_version integer;
  v_strike boolean;
  v_active integer;
  v_suspended boolean := false;
BEGIN
  IF public.app_admin_role() IS NULL OR public.app_admin_role() NOT IN ('owner', 'moderator') OR v_actor IS NULL THEN
    RAISE EXCEPTION 'moderation_decide: admin Owner or Moderator only' USING ERRCODE = '42501';
  END IF;
  IF p_item IS NULL OR p_action_id IS NULL OR p_expected_version IS NULL
     OR p_action IS NULL OR p_action NOT IN ('approve', 'remove', 'warn', 'suspend', 'dismiss')
     OR (p_action IN ('remove', 'warn', 'suspend') AND p_reason IS NULL)
     OR (p_reason IS NOT NULL AND char_length(p_reason) NOT BETWEEN 3 AND 500) THEN
    RAISE EXCEPTION 'moderation_decide: invalid arguments' USING ERRCODE = '22023';
  END IF;
  -- The strike count below must see what a concurrent decision committed while this one waited on the lock.
  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'moderation_decide: needs READ COMMITTED' USING ERRCODE = '25000';
  END IF;
  SELECT * INTO v_item FROM public.moderation_items i WHERE i.id = p_item FOR UPDATE;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::uuid, false;
    RETURN;
  END IF;
  IF v_item.status = 'decided' THEN
    RETURN QUERY SELECT 'already_decided'::text, NULL::uuid, false;
    RETURN;
  END IF;
  IF v_item.version <> p_expected_version THEN
    RETURN QUERY SELECT 'changed'::text, NULL::uuid, false;
    RETURN;
  END IF;
  IF NOT (p_action = ANY (CASE v_item.kind
        WHEN 'listing' THEN ARRAY['approve', 'remove', 'warn', 'suspend', 'dismiss']
        WHEN 'seller' THEN ARRAY['warn', 'suspend', 'dismiss']
        ELSE ARRAY['remove', 'dismiss'] END)) THEN
    RETURN QUERY SELECT 'invalid'::text, NULL::uuid, false;
    RETURN;
  END IF;
  IF EXISTS (SELECT 1 FROM public.moderation_reports r WHERE r.item_id = p_item AND r.reporter_id = v_actor) THEN
    RETURN QUERY SELECT 'conflict'::text, NULL::uuid, false;
    RETURN;
  END IF;

  IF v_item.kind = 'listing' THEN
    SELECT l.version INTO v_listing_version FROM public.listings l WHERE l.id = v_item.target_id FOR UPDATE;
    IF p_action = 'approve' THEN
      UPDATE public.listings l SET status = 'active', held_terms = NULL, updated_at = now()
       WHERE l.id = v_item.target_id AND l.status = 'pending_review';
    ELSIF p_action = 'remove' THEN
      -- C-212c: the text and photo ids as removed, kept after the listing's 30-day purge.
      INSERT INTO public.moderation_snapshots (listing_id, seller_id, title, description, photo_keys, reason, removed_at)
      SELECT l.id, l.seller_id, l.title, l.description,
             coalesce((SELECT pg_catalog.array_agg(p.upload_id::text ORDER BY p.position)
                         FROM public.listing_photos p WHERE p.listing_id = l.id), '{}'::text[]),
             p_reason, now()
        FROM public.listings l WHERE l.id = v_item.target_id AND l.status <> 'removed'
      ON CONFLICT (listing_id) DO NOTHING;
      UPDATE public.listings l SET status = 'removed', ended_at = coalesce(l.ended_at, now()), updated_at = now()
       WHERE l.id = v_item.target_id AND l.status <> 'removed';
    ELSIF p_action = 'dismiss' THEN
      -- A hold dismissed is an approval of the text: the listing goes live like an approval.
      UPDATE public.listings l SET status = 'active', held_terms = NULL, updated_at = now()
       WHERE l.id = v_item.target_id AND l.status = 'pending_review';
    END IF;
  ELSIF v_item.kind = 'feedback' AND p_action = 'remove' THEN
    UPDATE public.feedback f SET note = NULL WHERE f.id = v_item.target_id;
  END IF;

  INSERT INTO public.moderation_actions (id, item_id, actor_id, action, reason, sole_moderator, listing_version, created_at)
  VALUES (p_action_id, p_item, v_actor, p_action::public.moderation_action, p_reason, false, v_listing_version, now());

  v_strike := v_item.kind IN ('listing', 'seller') AND p_action IN ('remove', 'warn', 'suspend')
              AND v_item.subject_user_id IS NOT NULL;
  IF v_strike THEN
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('strikes:' || v_item.subject_user_id::text, 0));
    INSERT INTO public.seller_strikes (id, user_id, action_id, created_at)
    VALUES (gen_random_uuid(), v_item.subject_user_id, p_action_id, now());
    IF p_action = 'suspend' THEN
      -- A manual suspension replaces an automatic one (it then lifts only by its own appeal, D2).
      INSERT INTO public.marketplace_suspensions AS s (user_id, action_id, automatic, suspended_at)
      VALUES (v_item.subject_user_id, p_action_id, false, now())
      ON CONFLICT (user_id) DO UPDATE SET action_id = excluded.action_id, automatic = false, suspended_at = now()
        WHERE s.automatic;
      v_suspended := true;
    ELSE
      SELECT count(*) INTO v_active FROM public.seller_strikes k
       WHERE k.user_id = v_item.subject_user_id AND k.revoked_at IS NULL;
      IF v_active >= 3 AND NOT EXISTS (SELECT 1 FROM public.marketplace_suspensions s
                                        WHERE s.user_id = v_item.subject_user_id) THEN
        INSERT INTO public.marketplace_suspensions (user_id, action_id, automatic, suspended_at)
        VALUES (v_item.subject_user_id, p_action_id, true, now());
        v_suspended := true;
      END IF;
    END IF;
  END IF;

  UPDATE public.moderation_reports r
     SET status = CASE WHEN p_action IN ('remove', 'warn', 'suspend') THEN 'upheld' ELSE 'dismissed' END
                  ::public.moderation_report_status,
         decided_at = now()
   WHERE r.item_id = p_item AND r.status = 'open';
  UPDATE public.moderation_items i SET status = 'decided', decided_at = now() WHERE i.id = p_item;
  RETURN QUERY SELECT 'ok'::text, v_item.subject_user_id, v_suspended;
END;
$$;--> statement-breakpoint

-- ── moderation_appeal: the seller appeals an action against them (D4, D5) ───────────────────────────────────
-- Outcomes: ok, repeat (one appeal per action), not_found (not theirs, or an action that can't be appealed),
-- expired (more than 30 days after the action). Also after the listing expired: the appeal still revokes the strike.
CREATE FUNCTION public.moderation_appeal(p_action uuid, p_text text, p_appeal_id uuid) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_user uuid := public.app_user_id();
  v_created timestamptz;
BEGIN
  IF public.app_scope() IS DISTINCT FROM 'customer' OR v_user IS NULL THEN
    RAISE EXCEPTION 'moderation_appeal: a signed-in customer only' USING ERRCODE = '42501';
  END IF;
  IF p_action IS NULL OR p_appeal_id IS NULL OR p_text IS NULL OR char_length(p_text) NOT BETWEEN 1 AND 1000 THEN
    RAISE EXCEPTION 'moderation_appeal: invalid arguments' USING ERRCODE = '22023';
  END IF;
  SELECT a.created_at INTO v_created
    FROM public.moderation_actions a JOIN public.moderation_items i ON i.id = a.item_id
   WHERE a.id = p_action AND i.subject_user_id = v_user AND i.kind IN ('listing', 'seller')
     AND a.action IN ('remove', 'warn', 'suspend');
  IF NOT FOUND THEN
    RETURN 'not_found';
  END IF;
  IF v_created < now() - interval '30 days' THEN
    RETURN 'expired';
  END IF;
  INSERT INTO public.moderation_appeals (id, action_id, seller_id, text, status, created_at)
  VALUES (p_appeal_id, p_action, v_user, p_text, 'open', now())
  ON CONFLICT (action_id) DO NOTHING;
  IF NOT FOUND THEN
    RETURN 'repeat';
  END IF;
  RETURN 'ok';
END;
$$;--> statement-breakpoint

-- ── moderation_appeal_decide: a different moderator decides the appeal (D2, D4, D5) ─────────────────────────
-- Outcomes: ok, not_found, already_decided, conflict (the moderator who acted, while another active Owner or
-- Moderator exists; when none does, they decide and the action row records sole_moderator). A grant revokes the
-- action's strike, lifts a manual suspension made by that action, restores a removed listing that hasn't expired,
-- and lifts an automatic suspension once active strikes fall below 3. A denial needs a reason.
CREATE FUNCTION public.moderation_appeal_decide(p_appeal uuid, p_grant boolean, p_reason text, p_action_id uuid)
RETURNS TABLE (outcome text, seller_id uuid, lifted boolean, restored boolean)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
#variable_conflict use_column
DECLARE
  v_actor uuid := public.app_user_id();
  v_appeal public.moderation_appeals%ROWTYPE;
  v_orig public.moderation_actions%ROWTYPE;
  v_item public.moderation_items%ROWTYPE;
  v_sole boolean := false;
  v_lifted boolean := false;
  v_restored boolean := false;
  v_rows integer;
BEGIN
  IF public.app_admin_role() IS NULL OR public.app_admin_role() NOT IN ('owner', 'moderator') OR v_actor IS NULL THEN
    RAISE EXCEPTION 'moderation_appeal_decide: admin Owner or Moderator only' USING ERRCODE = '42501';
  END IF;
  IF p_appeal IS NULL OR p_grant IS NULL OR p_action_id IS NULL
     OR (NOT p_grant AND p_reason IS NULL)
     OR (p_reason IS NOT NULL AND char_length(p_reason) NOT BETWEEN 3 AND 500) THEN
    RAISE EXCEPTION 'moderation_appeal_decide: invalid arguments' USING ERRCODE = '22023';
  END IF;
  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'moderation_appeal_decide: needs READ COMMITTED' USING ERRCODE = '25000';
  END IF;
  SELECT * INTO v_appeal FROM public.moderation_appeals a WHERE a.id = p_appeal FOR UPDATE;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::uuid, false, false;
    RETURN;
  END IF;
  IF v_appeal.status <> 'open' THEN
    RETURN QUERY SELECT 'already_decided'::text, NULL::uuid, false, false;
    RETURN;
  END IF;
  SELECT * INTO v_orig FROM public.moderation_actions a WHERE a.id = v_appeal.action_id;
  SELECT * INTO v_item FROM public.moderation_items i WHERE i.id = v_orig.item_id;
  IF v_orig.actor_id = v_actor THEN
    IF EXISTS (SELECT 1 FROM public.admin_members m
                WHERE m.active AND m.role::text IN ('owner', 'moderator') AND m.user_id <> v_actor) THEN
      RETURN QUERY SELECT 'conflict'::text, NULL::uuid, false, false;
      RETURN;
    END IF;
    v_sole := true;
  END IF;
  IF p_grant AND v_item.subject_user_id IS NOT NULL THEN
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('strikes:' || v_item.subject_user_id::text, 0));
    UPDATE public.seller_strikes k SET revoked_at = now(), revoked_by = v_actor
     WHERE k.action_id = v_orig.id AND k.revoked_at IS NULL;
    IF v_orig.action = 'suspend' THEN
      DELETE FROM public.marketplace_suspensions s
       WHERE s.user_id = v_item.subject_user_id AND s.action_id = v_orig.id;
      GET DIAGNOSTICS v_rows = ROW_COUNT;
      v_lifted := v_rows > 0;
    END IF;
    DELETE FROM public.marketplace_suspensions s
     WHERE s.user_id = v_item.subject_user_id AND s.automatic
       AND (SELECT count(*) FROM public.seller_strikes k
             WHERE k.user_id = v_item.subject_user_id AND k.revoked_at IS NULL) < 3;
    GET DIAGNOSTICS v_rows = ROW_COUNT;
    v_lifted := v_lifted OR v_rows > 0;
  END IF;
  IF p_grant AND v_orig.action = 'remove' AND v_item.kind = 'listing' THEN
    UPDATE public.listings l SET status = 'active', ended_at = NULL, updated_at = now()
     WHERE l.id = v_item.target_id AND l.status = 'removed' AND l.expires_at > now();
    GET DIAGNOSTICS v_rows = ROW_COUNT;
    v_restored := v_rows > 0;
  END IF;
  INSERT INTO public.moderation_actions (id, item_id, actor_id, action, reason, sole_moderator, created_at)
  VALUES (p_action_id, v_orig.item_id, v_actor,
          (CASE WHEN p_grant THEN 'appeal_grant' ELSE 'appeal_deny' END)::public.moderation_action,
          p_reason, v_sole, now());
  UPDATE public.moderation_appeals a
     SET status = (CASE WHEN p_grant THEN 'granted' ELSE 'denied' END)::public.moderation_appeal_status,
         decided_at = now()
   WHERE a.id = p_appeal;
  RETURN QUERY SELECT 'ok'::text, v_appeal.seller_id, v_lifted, v_restored;
END;
$$;--> statement-breakpoint

-- ── moderation_own_actions: the seller's view of actions against them (§4.3), never the moderator ───────────
CREATE FUNCTION public.moderation_own_actions()
RETURNS TABLE (action_id uuid, item_kind text, target_id uuid, action text, reason text, created_at timestamptz,
  appeal_status text, appeal_until timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
#variable_conflict use_column
DECLARE
  v_user uuid := public.app_user_id();
BEGIN
  IF public.app_scope() IS DISTINCT FROM 'customer' OR v_user IS NULL THEN
    RAISE EXCEPTION 'moderation_own_actions: a signed-in customer only' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
    SELECT a.id, i.kind::text, i.target_id, a.action::text, a.reason, a.created_at, ap.status::text,
           a.created_at + interval '30 days'
      FROM public.moderation_actions a
      JOIN public.moderation_items i ON i.id = a.item_id
      LEFT JOIN public.moderation_appeals ap ON ap.action_id = a.id
     WHERE i.subject_user_id = v_user AND i.kind IN ('listing', 'seller')
       AND a.action IN ('remove', 'warn', 'suspend')
     ORDER BY a.created_at DESC, a.id DESC
     LIMIT 200;
END;
$$;--> statement-breakpoint

-- ── moderation_open_on_sight: a moderator opens a listing or seller without a report (D11, COMPLIANCE §4) ────
-- Admin Owner or Moderator. A listing by id (any state but removed: a held, live, sold or ended one may still be
-- illegal) or a seller by public code. Outcomes: ok (a new on_sight item), open (the target already has an open item:
-- its id, nothing changes), not_found, gone (a removed listing). The service writes the audit row.
CREATE FUNCTION public.moderation_open_on_sight(p_kind text, p_listing uuid, p_seller_code text, p_item_id uuid)
RETURNS TABLE (outcome text, item_id uuid)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
#variable_conflict use_column
DECLARE
  v_target uuid;
  v_subject uuid;
  v_status text;
  v_item uuid;
BEGIN
  IF public.app_admin_role() IS NULL OR public.app_admin_role() NOT IN ('owner', 'moderator')
     OR public.app_user_id() IS NULL THEN
    RAISE EXCEPTION 'moderation_open_on_sight: admin Owner or Moderator only' USING ERRCODE = '42501';
  END IF;
  IF p_item_id IS NULL OR p_kind IS NULL OR p_kind NOT IN ('listing', 'seller')
     OR (p_kind = 'listing' AND (p_listing IS NULL OR p_seller_code IS NOT NULL))
     OR (p_kind = 'seller' AND (p_seller_code IS NULL OR p_listing IS NOT NULL)) THEN
    RAISE EXCEPTION 'moderation_open_on_sight: invalid arguments' USING ERRCODE = '22023';
  END IF;
  IF p_kind = 'listing' THEN
    SELECT l.id, l.seller_id, l.status::text INTO v_target, v_subject, v_status
      FROM public.listings l WHERE l.id = p_listing;
    IF NOT FOUND THEN
      RETURN QUERY SELECT 'not_found'::text, NULL::uuid;
      RETURN;
    END IF;
    IF v_status = 'removed' THEN
      RETURN QUERY SELECT 'gone'::text, NULL::uuid;
      RETURN;
    END IF;
  ELSE
    SELECT s.user_id INTO v_target FROM public.marketplace_sellers s
     WHERE p_seller_code ~ '^[0-9a-hjkmnp-tv-z]{12}$' AND s.seller_code = p_seller_code;
    IF NOT FOUND THEN
      RETURN QUERY SELECT 'not_found'::text, NULL::uuid;
      RETURN;
    END IF;
    v_subject := v_target;
  END IF;
  INSERT INTO public.moderation_items AS i (id, kind, target_id, subject_user_id, source, opened_at, sla_due_at)
  VALUES (p_item_id, p_kind::public.moderation_item_kind, v_target, v_subject, 'on_sight', now(),
          now() + interval '48 hours')
  ON CONFLICT (kind, target_id) WHERE status = 'open' DO NOTHING
  RETURNING i.id INTO v_item;
  IF v_item IS NULL THEN
    SELECT i.id INTO v_item FROM public.moderation_items i
     WHERE i.kind = p_kind::public.moderation_item_kind AND i.target_id = v_target AND i.status = 'open';
    RETURN QUERY SELECT 'open'::text, v_item;
    RETURN;
  END IF;
  RETURN QUERY SELECT 'ok'::text, v_item;
END;
$$;--> statement-breakpoint

-- ── owners and EXECUTE ──────────────────────────────────────────────────────────────────────────────────────
GRANT CREATE ON SCHEMA public TO moz_moderation;--> statement-breakpoint
ALTER FUNCTION public.listings_enqueue() OWNER TO moz_moderation;--> statement-breakpoint
ALTER FUNCTION public.private_offer_flags_enqueue() OWNER TO moz_moderation;--> statement-breakpoint
ALTER FUNCTION public.moderation_report(text, uuid, text, text, uuid, uuid) OWNER TO moz_moderation;--> statement-breakpoint
ALTER FUNCTION public.moderation_decide(uuid, text, text, integer, uuid) OWNER TO moz_moderation;--> statement-breakpoint
ALTER FUNCTION public.moderation_appeal(uuid, text, uuid) OWNER TO moz_moderation;--> statement-breakpoint
ALTER FUNCTION public.moderation_appeal_decide(uuid, boolean, text, uuid) OWNER TO moz_moderation;--> statement-breakpoint
ALTER FUNCTION public.moderation_own_actions() OWNER TO moz_moderation;--> statement-breakpoint
ALTER FUNCTION public.moderation_open_on_sight(text, uuid, text, uuid) OWNER TO moz_moderation;--> statement-breakpoint
REVOKE CREATE ON SCHEMA public FROM moz_moderation;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.listings_enqueue() FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.private_offer_flags_enqueue() FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.moderation_report(text, uuid, text, text, uuid, uuid) FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.moderation_decide(uuid, text, text, integer, uuid) FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.moderation_appeal(uuid, text, uuid) FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.moderation_appeal_decide(uuid, boolean, text, uuid) FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.moderation_own_actions() FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.moderation_open_on_sight(text, uuid, text, uuid) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.moderation_report(text, uuid, text, text, uuid, uuid) TO moz_app;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.moderation_decide(uuid, text, text, integer, uuid) TO moz_app;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.moderation_appeal(uuid, text, uuid) TO moz_app;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.moderation_appeal_decide(uuid, boolean, text, uuid) TO moz_app;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.moderation_own_actions() TO moz_app;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.moderation_open_on_sight(text, uuid, text, uuid) TO moz_app;--> statement-breakpoint

-- ── moderation_actions is append-only; retention 2 years after the decision (D9) ────────────────────────────
-- An action row never changes (only a user's hard delete nulls actor_id by its foreign key) and is never deleted on
-- its own: it goes with its item, by cascade, when the worker purges the item 2 years after the decision.
CREATE FUNCTION public.moderation_actions_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.actor_id IS NULL AND (to_jsonb(NEW) - 'actor_id') = (to_jsonb(OLD) - 'actor_id') THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'moderation_actions: an action is never changed' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF EXISTS (SELECT 1 FROM public.moderation_items i WHERE i.id = OLD.item_id) THEN
    RAISE EXCEPTION 'moderation_actions: an action goes only with its item' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN OLD;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.moderation_actions_guard() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER moderation_actions_guard BEFORE UPDATE OR DELETE ON moderation_actions
  FOR EACH ROW EXECUTE FUNCTION public.moderation_actions_guard();--> statement-breakpoint
CREATE FUNCTION public.moderation_items_retention_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF current_user = 'moz_worker' AND (OLD.status = 'open' OR OLD.decided_at >= now() - interval '2 years') THEN
    RAISE EXCEPTION 'moderation_items: the worker deletes an item only 2 years after its decision'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN OLD;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.moderation_items_retention_guard() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER moderation_items_retention_guard BEFORE DELETE ON moderation_items
  FOR EACH ROW EXECUTE FUNCTION public.moderation_items_retention_guard();--> statement-breakpoint
CREATE FUNCTION public.moderation_snapshots_retention_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF current_user = 'moz_worker' AND OLD.removed_at >= now() - interval '2 years' THEN
    RAISE EXCEPTION 'moderation_snapshots: the worker deletes a snapshot only 2 years after the removal'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN OLD;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.moderation_snapshots_retention_guard() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER moderation_snapshots_retention_guard BEFORE DELETE ON moderation_snapshots
  FOR EACH ROW EXECUTE FUNCTION public.moderation_snapshots_retention_guard();--> statement-breakpoint

-- ── erasure (D9): the person's ids go, the records stay; their strikes and suspension go ────────────────────
GRANT SELECT (reporter_id), UPDATE (reporter_id) ON moderation_reports TO moz_erasure;--> statement-breakpoint
CREATE POLICY moderation_reports_erasure ON moderation_reports AS PERMISSIVE FOR ALL TO moz_erasure
  USING (true) WITH CHECK (true);--> statement-breakpoint
GRANT SELECT (subject_user_id), UPDATE (subject_user_id) ON moderation_items TO moz_erasure;--> statement-breakpoint
CREATE POLICY moderation_items_erasure ON moderation_items AS PERMISSIVE FOR ALL TO moz_erasure
  USING (true) WITH CHECK (true);--> statement-breakpoint
GRANT SELECT (seller_id, text), UPDATE (seller_id, text) ON moderation_appeals TO moz_erasure;--> statement-breakpoint
CREATE POLICY moderation_appeals_erasure ON moderation_appeals AS PERMISSIVE FOR ALL TO moz_erasure
  USING (true) WITH CHECK (true);--> statement-breakpoint
GRANT SELECT (seller_id), UPDATE (seller_id) ON moderation_snapshots TO moz_erasure;--> statement-breakpoint
CREATE POLICY moderation_snapshots_erasure ON moderation_snapshots AS PERMISSIVE FOR ALL TO moz_erasure
  USING (true) WITH CHECK (true);--> statement-breakpoint
GRANT SELECT (user_id), DELETE ON seller_strikes TO moz_erasure;--> statement-breakpoint
CREATE POLICY seller_strikes_erasure ON seller_strikes AS PERMISSIVE FOR ALL TO moz_erasure
  USING (true) WITH CHECK (true);--> statement-breakpoint
GRANT SELECT (user_id), DELETE ON marketplace_suspensions TO moz_erasure;--> statement-breakpoint
CREATE POLICY marketplace_suspensions_erasure ON marketplace_suspensions AS PERMISSIVE FOR ALL TO moz_erasure
  USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE FUNCTION public.moderation_erase_person() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  UPDATE public.moderation_reports r SET reporter_id = NULL WHERE r.reporter_id = NEW.user_id;
  UPDATE public.moderation_items i SET subject_user_id = NULL WHERE i.subject_user_id = NEW.user_id;
  UPDATE public.moderation_appeals a SET seller_id = NULL, text = '[erased]' WHERE a.seller_id = NEW.user_id;
  UPDATE public.moderation_snapshots s SET seller_id = NULL WHERE s.seller_id = NEW.user_id;
  DELETE FROM public.seller_strikes k WHERE k.user_id = NEW.user_id;
  DELETE FROM public.marketplace_suspensions s WHERE s.user_id = NEW.user_id;
  RETURN NULL;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.moderation_erase_person() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER customer_profiles_erase_moderation AFTER UPDATE OF erased_at ON customer_profiles
  FOR EACH ROW WHEN (OLD.erased_at IS NULL AND NEW.erased_at IS NOT NULL)
  EXECUTE FUNCTION public.moderation_erase_person();--> statement-breakpoint

-- ── step F: what the queue's item page reads beyond the moderation tables (RLS, owner + moderator) ──────────────
-- A seller's public code (the seller card and "Open by link"); a reported feedback row's note (only a row
-- that has a moderation item); a listing photo's private variants (the moderator's photo route, plan §4.2).
CREATE POLICY marketplace_sellers_moderation_read ON marketplace_sellers AS PERMISSIVE FOR SELECT TO moz_app
  USING ((SELECT app_admin_role()) IN ('owner', 'moderator'));--> statement-breakpoint
CREATE POLICY feedback_moderation_read ON feedback AS PERMISSIVE FOR SELECT TO moz_app
  USING ((SELECT app_admin_role()) IN ('owner', 'moderator')
         AND EXISTS (SELECT 1 FROM public.moderation_items i
                      WHERE i.kind = 'feedback' AND i.target_id = feedback.id));--> statement-breakpoint
CREATE POLICY uploads_moderation_read ON uploads AS PERMISSIVE FOR SELECT TO moz_app
  USING ((SELECT app_admin_role()) IN ('owner', 'moderator') AND purpose::text = 'listing');--> statement-breakpoint

-- ── step F: the admin Overview's moderation section (plan §8; owner + moderator) ───────────────────────────────
-- CREATE OR REPLACE of 0127's admin_overview() (P4-08, owner moz_admin_overview kept): written from 0127's body, so
-- P4-08's `fraudOpen` (owner, support, moderator; NULL for finance) stays word for word and the moderation section is
-- added (P4-04 landed second, SIGNALS 12 Dec 03:47).
GRANT SELECT (status, sla_due_at) ON moderation_items TO moz_admin_overview;--> statement-breakpoint
GRANT SELECT (status) ON moderation_appeals TO moz_admin_overview;--> statement-breakpoint
CREATE POLICY moderation_items_admin_overview ON moderation_items AS PERMISSIVE FOR SELECT TO moz_admin_overview
  USING ((SELECT public.app_admin_role()) IS NOT NULL);--> statement-breakpoint
CREATE POLICY moderation_appeals_admin_overview ON moderation_appeals AS PERMISSIVE FOR SELECT TO moz_admin_overview
  USING ((SELECT public.app_admin_role()) IS NOT NULL);--> statement-breakpoint
-- 0127's numbers (0089's plus fraudOpen), plus for the owner and moderator: moderationOpen (open queue items: reports, keyword and
-- new-seller holds, flags), moderationBreached (open items past their 48-hour review time), appealsWaiting.
CREATE OR REPLACE FUNCTION public.admin_overview()
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  r text := public.app_admin_role();
  today date := (now() AT TIME ZONE 'Europe/London')::date;
  week_from timestamptz := ((today - 6)::timestamp AT TIME ZONE 'Europe/London');
  month_from timestamptz := ((today - 29)::timestamp AT TIME ZONE 'Europe/London');
  kpis jsonb;
  activity jsonb;
  regions jsonb;
BEGIN
  IF r IS NULL THEN
    RAISE EXCEPTION 'admin_overview: admins only' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT jsonb_build_object(
           'shopsActive', count(*) FILTER (WHERE s.status IN ('active', 'expiring', 'grace')),
           'shopsRestricted', count(*) FILTER (WHERE s.status = 'restricted'),
           'shopsSuspended', count(*) FILTER (WHERE s.status = 'suspended'))
    INTO kpis FROM public.shops s;
  kpis := kpis || jsonb_build_object(
    'members', (SELECT count(*) FROM public.customer_profiles cp JOIN public.users u ON u.id = cp.user_id
                 WHERE u.erased_at IS NULL),
    'applicationsWaiting', (SELECT count(*) FROM public.applications a WHERE a.status = 'pending'));
  SELECT kpis || jsonb_build_object(
           'visits7d', count(*) FILTER (WHERE l.type = 'earn'),
           'gold7d', coalesce(sum(l.points) FILTER (
             WHERE l.type IN ('earn', 'bonus_streak', 'bonus_referral', 'bonus_game', 'reversal')), 0))
    INTO kpis FROM public.ledger_entries l WHERE l.created_at >= week_from;
  SELECT jsonb_agg(jsonb_build_object('date', to_char(d.day, 'YYYY-MM-DD'), 'visits', coalesce(v.n, 0))
                   ORDER BY d.day)
    INTO activity
    FROM generate_series(today - 29, today, interval '1 day') AS d(day)
    LEFT JOIN (
      SELECT (l.created_at AT TIME ZONE 'Europe/London')::date AS day, count(*) AS n
        FROM public.ledger_entries l
       WHERE l.created_at >= month_from AND l.type = 'earn'
       GROUP BY 1
    ) v ON v.day = d.day::date;
  WITH areas AS (
    SELECT upper(substring(btrim(s.postcode) FROM '^([A-Za-z]{1,2})[0-9]')) AS area, count(*) AS n
      FROM public.shops s
     WHERE s.status IN ('active', 'expiring', 'grace')
     GROUP BY 1
  ), ranked AS (
    SELECT a.area, a.n, row_number() OVER (ORDER BY a.n DESC, a.area) AS rk FROM areas a WHERE a.area IS NOT NULL
  )
  SELECT jsonb_build_object(
           'top', coalesce((SELECT jsonb_agg(jsonb_build_object('area', k.area, 'shops', k.n) ORDER BY k.rk)
                              FROM ranked k WHERE k.rk <= 10), '[]'::jsonb),
           'other', coalesce((SELECT sum(k.n) FROM ranked k WHERE k.rk > 10), 0)
                    + coalesce((SELECT sum(a.n) FROM areas a WHERE a.area IS NULL), 0))
    INTO regions;
  RETURN jsonb_build_object(
    'kpis', kpis,
    'activity', activity,
    'regions', regions,
    'plansExpiring', CASE WHEN r IN ('owner', 'finance') THEN (
      SELECT count(*) FROM public.plans p JOIN public.shops s ON s.id = p.shop_id
       WHERE p.expires_on BETWEEN today AND today + 14
         AND s.status IN ('active', 'expiring', 'grace', 'restricted')) END,
    'dataRequestsDue', CASE WHEN r IN ('owner', 'support') THEN (
      SELECT count(*) FROM public.data_requests d
       WHERE d.status = 'pending' AND d.due_at >= now() AND d.due_at <= now() + interval '7 days') END,
    'dataRequestsOverdue', CASE WHEN r IN ('owner', 'support') THEN (
      SELECT count(*) FROM public.data_requests d WHERE d.status = 'pending' AND d.due_at < now()) END,
    'recoveriesWaiting', CASE WHEN r IN ('owner', 'support') THEN (
      SELECT count(*) FROM public.account_recoveries ar
       WHERE ar.status = 'open' AND ar.new_email_confirmed_at IS NOT NULL) END,
    'failedJobs', CASE WHEN r = 'owner' THEN (
      SELECT count(*) FROM public.failed_jobs f WHERE f.status = 'failed') END,
    'integrityOpen', CASE WHEN r = 'owner' THEN (
      SELECT count(*) FROM public.integrity_issues i WHERE i.resolved_at IS NULL) END,
    'fraudOpen', CASE WHEN r IN ('owner', 'support', 'moderator') THEN (
      SELECT jsonb_build_object('high', count(*) FILTER (WHERE ff.severity = 'high'),
                                'medium', count(*) FILTER (WHERE ff.severity = 'medium'),
                                'low', count(*) FILTER (WHERE ff.severity = 'low'))
        FROM public.fraud_flags ff WHERE ff.status = 'open') END,
    'moderationOpen', CASE WHEN r IN ('owner', 'moderator') THEN (
      SELECT count(*) FROM public.moderation_items m WHERE m.status = 'open') END,
    'moderationBreached', CASE WHEN r IN ('owner', 'moderator') THEN (
      SELECT count(*) FROM public.moderation_items m WHERE m.status = 'open' AND m.sla_due_at < now()) END,
    'appealsWaiting', CASE WHEN r IN ('owner', 'moderator') THEN (
      SELECT count(*) FROM public.moderation_appeals a WHERE a.status = 'open') END);
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.admin_overview() FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.admin_overview() TO moz_app;
