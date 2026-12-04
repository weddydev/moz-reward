-- P3-06 claims, private offers, admin removal (PRODUCT §8; plan docs/phases/P3-06-plan.md §2–3; DECISIONS 4 Dec):
-- * offer_claims: permanent (stock and the per-customer limit count them). The insert guard is a definer (moz_rls, no
--   role exemption): it locks the offer, then checks live, window, shop state, the caller's own current membership,
--   audience, 18+ and the limit. An AFTER trigger adds 1 to claimed_count; the offers_stock CHECK is the last wall.
-- * redemption_codes also holds claim codes (offer_claim_id, exactly one subject). Their expiry is the offer's, read
--   under a lock at confirm (lock_claim_offer). The reward branches of the guard are 0034's, word for word.
-- * ledger guard: a `redeem` row needs a reward code (a claim code's NULL reward_id would compare equal).
-- * private offers: audience `private` (compared as text: KI-201), read by their recipients only. Recipients
--   (private_offers) are never readable by the shop; only the worker inserts them.
-- * an admin owner or moderator removes an offer with a reason, and changes nothing else.
-- Indexes on redemption_codes are built CONCURRENTLY (drizzle/concurrent/0068_…); the new foreign key on it is
-- validated in 0069 (KI-117).
-- contract: redemption_codes_live_member_uq is dropped because claim codes need several live codes per member; its
-- reward-only replacement follows at once (the service's membership lock already serialises a member's codes). The two
-- CHECKs are re-created wider in this transaction; reward_id loses NOT NULL, and running code always sets it.
SET lock_timeout = '5s';--> statement-breakpoint
ALTER TYPE "public"."offer_audience" ADD VALUE 'private';--> statement-breakpoint
CREATE TABLE "offer_claims" (
	"id" uuid PRIMARY KEY NOT NULL,
	"offer_id" uuid NOT NULL,
	"shop_id" uuid NOT NULL,
	"membership_id" uuid NOT NULL,
	"seq" smallint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"confirmed_at" timestamp with time zone,
	"confirmed_by" uuid,
	CONSTRAINT "offer_claims_seq" CHECK ("offer_claims"."seq" BETWEEN 1 AND 10),
	CONSTRAINT "offer_claims_confirm_shape" CHECK (("offer_claims"."confirmed_at" IS NULL) = ("offer_claims"."confirmed_by" IS NULL))
);--> statement-breakpoint
CREATE TABLE "private_offer_targets" (
	"offer_id" uuid PRIMARY KEY NOT NULL,
	"shop_id" uuid NOT NULL,
	"membership_id" uuid,
	"segment" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "private_offer_targets_one" CHECK (("private_offer_targets"."membership_id" IS NULL) <> ("private_offer_targets"."segment" IS NULL)
          AND ("private_offer_targets"."segment" IS NULL OR "private_offer_targets"."segment" IN ('lapsed', 'close', 'top', 'new')))
);--> statement-breakpoint
CREATE TABLE "private_offers" (
	"offer_id" uuid NOT NULL,
	"membership_id" uuid NOT NULL,
	"shop_id" uuid NOT NULL,
	"status" text DEFAULT 'sent' NOT NULL,
	"decided_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "private_offers_offer_id_membership_id_pk" PRIMARY KEY("offer_id","membership_id"),
	CONSTRAINT "private_offers_status_shape" CHECK ("private_offers"."status" IN ('sent', 'accepted', 'skipped') AND ("private_offers"."status" = 'sent') = ("private_offers"."decided_at" IS NULL))
);--> statement-breakpoint
ALTER TABLE "redemption_codes" DROP CONSTRAINT "redemption_codes_window";--> statement-breakpoint
ALTER TABLE "offers" DROP CONSTRAINT "offers_published_complete";--> statement-breakpoint
DROP INDEX "redemption_codes_live_member_uq";--> statement-breakpoint
ALTER TABLE "redemption_codes" ALTER COLUMN "reward_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "redemption_codes" ADD COLUMN "offer_claim_id" uuid;--> statement-breakpoint
ALTER TABLE "saved_offers" ADD COLUMN "reminded_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "offer_claims" ADD CONSTRAINT "offer_claims_offer_id_offers_id_fk" FOREIGN KEY ("offer_id") REFERENCES "public"."offers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "offer_claims" ADD CONSTRAINT "offer_claims_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "private_offer_targets" ADD CONSTRAINT "private_offer_targets_offer_id_offers_id_fk" FOREIGN KEY ("offer_id") REFERENCES "public"."offers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "private_offer_targets" ADD CONSTRAINT "private_offer_targets_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "private_offer_targets" ADD CONSTRAINT "private_offer_targets_membership_id_memberships_id_fk" FOREIGN KEY ("membership_id") REFERENCES "public"."memberships"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "private_offers" ADD CONSTRAINT "private_offers_offer_id_offers_id_fk" FOREIGN KEY ("offer_id") REFERENCES "public"."offers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "private_offers" ADD CONSTRAINT "private_offers_membership_id_memberships_id_fk" FOREIGN KEY ("membership_id") REFERENCES "public"."memberships"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "private_offers" ADD CONSTRAINT "private_offers_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "offer_claims_member_seq_uq" ON "offer_claims" USING btree ("offer_id","membership_id","seq");--> statement-breakpoint
CREATE INDEX "offer_claims_membership_idx" ON "offer_claims" USING btree ("membership_id","created_at");--> statement-breakpoint
CREATE INDEX "offer_claims_shop_created_idx" ON "offer_claims" USING btree ("shop_id","created_at");--> statement-breakpoint
CREATE INDEX "private_offer_targets_shop_idx" ON "private_offer_targets" USING btree ("shop_id");--> statement-breakpoint
CREATE INDEX "private_offer_targets_membership_idx" ON "private_offer_targets" USING btree ("membership_id");--> statement-breakpoint
CREATE INDEX "private_offers_membership_idx" ON "private_offers" USING btree ("membership_id","created_at");--> statement-breakpoint
CREATE INDEX "private_offers_shop_idx" ON "private_offers" USING btree ("shop_id");--> statement-breakpoint
ALTER TABLE "redemption_codes" ADD CONSTRAINT "redemption_codes_offer_claim_id_offer_claims_id_fk" FOREIGN KEY ("offer_claim_id") REFERENCES "public"."offer_claims"("id") ON DELETE cascade ON UPDATE no action NOT VALID;--> statement-breakpoint
ALTER TABLE "redemption_codes" ADD CONSTRAINT "redemption_codes_one_subject" CHECK (("redemption_codes"."reward_id" IS NULL) <> ("redemption_codes"."offer_claim_id" IS NULL)) NOT VALID;--> statement-breakpoint
ALTER TABLE "redemption_codes" ADD CONSTRAINT "redemption_codes_window" CHECK (CASE WHEN "redemption_codes"."reward_id" IS NOT NULL THEN "redemption_codes"."expires_at" = "redemption_codes"."created_at" + interval '15 minutes'
               ELSE "redemption_codes"."expires_at" > "redemption_codes"."created_at" END) NOT VALID;--> statement-breakpoint
ALTER TABLE "offers" ADD CONSTRAINT "offers_private_not_drop" CHECK ("offers"."kind" <> 'daily_drop' OR "offers"."audience"::text <> 'private') NOT VALID;--> statement-breakpoint
ALTER TABLE "offers" ADD CONSTRAINT "offers_published_complete" CHECK ("offers"."status" = 'draft'
          OR ("offers"."starts_at" IS NOT NULL AND "offers"."ends_at" IS NOT NULL
              AND ("offers"."banner_upload_id" IS NOT NULL OR "offers"."audience"::text = 'private'))) NOT VALID;--> statement-breakpoint

-- ── grants and RLS ──────────────────────────────────────────────────────────────────────────────────────────
REVOKE ALL ON offer_claims, private_offers, private_offer_targets FROM PUBLIC, moz_auth, moz_app;--> statement-breakpoint
REVOKE TRUNCATE, REFERENCES, TRIGGER ON offer_claims, private_offers, private_offer_targets FROM moz_worker;--> statement-breakpoint
-- Table-level INSERT (Drizzle names every column): the guard sets seq and created_at.
GRANT SELECT, INSERT ON offer_claims TO moz_app;--> statement-breakpoint
GRANT UPDATE (confirmed_at, confirmed_by) ON offer_claims TO moz_app;--> statement-breakpoint
GRANT SELECT ON private_offers TO moz_app;--> statement-breakpoint
GRANT UPDATE (status, decided_at) ON private_offers TO moz_app;--> statement-breakpoint
GRANT INSERT ON private_offer_targets TO moz_app;--> statement-breakpoint
GRANT UPDATE (removed_at, removed_reason) ON offers TO moz_app;--> statement-breakpoint
GRANT SELECT (age_restricted, claims_per_customer, stock_limit, claimed_count), UPDATE (claimed_count) ON offers TO moz_rls;--> statement-breakpoint
GRANT SELECT (is_adult_confirmed) ON customer_profiles TO moz_rls;--> statement-breakpoint
GRANT SELECT (id, offer_id, shop_id, membership_id) ON offer_claims TO moz_rls;--> statement-breakpoint
GRANT SELECT (offer_id, membership_id, status) ON private_offers TO moz_rls;--> statement-breakpoint
-- The private offer job reads the Customers page's segment rules.
GRANT EXECUTE ON FUNCTION public.shop_ingot_steps(uuid), public.shop_top_set(uuid, timestamptz) TO moz_worker;--> statement-breakpoint
ALTER TABLE offer_claims ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE offer_claims FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE private_offers ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE private_offers FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE private_offer_targets ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE private_offer_targets FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY offer_claims_rls_read ON offer_claims AS PERMISSIVE FOR SELECT TO moz_rls USING (true);--> statement-breakpoint
CREATE POLICY private_offers_rls_read ON private_offers AS PERMISSIVE FOR SELECT TO moz_rls USING (true);--> statement-breakpoint
CREATE POLICY offers_rls_claims ON offers AS PERMISSIVE FOR UPDATE TO moz_rls USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY offer_claims_own_read ON offer_claims AS PERMISSIVE FOR SELECT TO moz_app
  USING ((SELECT app_scope()) = 'customer'
         AND EXISTS (SELECT 1 FROM memberships m WHERE m.id = offer_claims.membership_id
                       AND m.user_id = (SELECT app_user_id())));--> statement-breakpoint
CREATE POLICY offer_claims_own_insert ON offer_claims AS PERMISSIVE FOR INSERT TO moz_app
  WITH CHECK ((SELECT app_scope()) = 'customer'
         AND EXISTS (SELECT 1 FROM memberships m WHERE m.id = offer_claims.membership_id
                       AND m.user_id = (SELECT app_user_id())));--> statement-breakpoint
CREATE POLICY offer_claims_team_read ON offer_claims AS PERMISSIVE FOR SELECT TO moz_app
  USING (shop_id = (SELECT app_read_shop_id()));--> statement-breakpoint
CREATE POLICY offer_claims_team_confirm ON offer_claims AS PERMISSIVE FOR UPDATE TO moz_app
  USING (shop_id = (SELECT app_shop_id()) AND (SELECT app_in_shop()))
  WITH CHECK (shop_id = (SELECT app_shop_id()) AND (SELECT app_in_shop()));--> statement-breakpoint
CREATE POLICY private_offers_own_read ON private_offers AS PERMISSIVE FOR SELECT TO moz_app
  USING ((SELECT app_scope()) = 'customer'
         AND EXISTS (SELECT 1 FROM memberships m WHERE m.id = private_offers.membership_id
                       AND m.user_id = (SELECT app_user_id())));--> statement-breakpoint
CREATE POLICY private_offers_own_decide ON private_offers AS PERMISSIVE FOR UPDATE TO moz_app
  USING ((SELECT app_scope()) = 'customer'
         AND EXISTS (SELECT 1 FROM memberships m WHERE m.id = private_offers.membership_id
                       AND m.user_id = (SELECT app_user_id())))
  WITH CHECK ((SELECT app_scope()) = 'customer'
         AND EXISTS (SELECT 1 FROM memberships m WHERE m.id = private_offers.membership_id
                       AND m.user_id = (SELECT app_user_id())));--> statement-breakpoint
CREATE POLICY private_offer_targets_send ON private_offer_targets AS PERMISSIVE FOR INSERT TO moz_app
  WITH CHECK (shop_id = (SELECT app_shop_id()) AND (SELECT app_can_manage_offers()));--> statement-breakpoint

-- ── offers: private offers for their recipients, claimed offers for their claimant, removal for admins ──────────
ALTER POLICY offers_customer_read ON offers
  USING ((SELECT app_scope()) = 'customer' AND status = 'live'
         AND (NOT age_restricted
              OR (SELECT EXISTS (SELECT 1 FROM customer_profiles p
                                 WHERE p.user_id = app_user_id() AND p.is_adult_confirmed)))
         AND (audience = 'all'
              OR (audience::text <> 'private'
                  AND shop_id IN (SELECT m.shop_id FROM memberships m
                                  WHERE m.user_id = (SELECT app_user_id()) AND m.left_at IS NULL))
              OR (audience::text = 'private' AND id IN (SELECT po.offer_id FROM private_offers po))));--> statement-breakpoint
-- A claimed offer stays readable after it ends; a removed one doesn't ("no longer available").
CREATE POLICY offers_claimed_read ON offers AS PERMISSIVE FOR SELECT TO moz_app
  USING ((SELECT app_scope()) = 'customer' AND status IN ('live', 'ended')
         AND (NOT age_restricted
              OR (SELECT EXISTS (SELECT 1 FROM customer_profiles p
                                 WHERE p.user_id = app_user_id() AND p.is_adult_confirmed)))
         AND id IN (SELECT c.offer_id FROM offer_claims c));--> statement-breakpoint
CREATE POLICY offers_admin_read ON offers AS PERMISSIVE FOR SELECT TO moz_app
  USING ((SELECT app_admin_role()) IN ('owner', 'moderator'));--> statement-breakpoint
CREATE POLICY offers_admin_remove ON offers AS PERMISSIVE FOR UPDATE TO moz_app
  USING ((SELECT app_admin_role()) IN ('owner', 'moderator') AND status IN ('live', 'ended'))
  WITH CHECK ((SELECT app_admin_role()) IN ('owner', 'moderator') AND status = 'removed');--> statement-breakpoint
-- The removal's notice to the shop's active owners, beside the removal itself.
CREATE POLICY notifications_admin_offer_notice ON notifications AS PERMISSIVE FOR INSERT TO moz_app
  WITH CHECK ((SELECT app_admin_role()) IN ('owner', 'moderator') AND category = 'transactional' AND type = 'offer_removed'
         AND EXISTS (SELECT 1 FROM offers o WHERE o.id::text = notifications.payload->>'offerId'
                       AND o.shop_id = notifications.shop_id AND o.status = 'removed' AND o.removed_at = now())
         AND EXISTS (SELECT 1 FROM shop_staff s WHERE s.shop_id = notifications.shop_id
                       AND s.user_id = notifications.user_id AND s.active AND s.role = 'owner'));--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.offers_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  admin_writable CONSTANT text[] := ARRAY['status', 'removed_at', 'removed_reason', 'updated_at', 'local_date'];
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
             AND public.app_scope() IS DISTINCT FROM 'shop'
             AND (current_user <> 'moz_app' OR public.app_scope() = 'admin'))) THEN
      RAISE EXCEPTION 'offers: an offer goes draft → live → ended; only the platform removes one'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    -- P3-06: an admin only removes an offer, with a reason (column grants are shared by every scope). local_date is
    -- generated after this trigger, so it isn't compared.
    IF current_user = 'moz_app' AND public.app_scope() = 'admin'
       AND ((to_jsonb(NEW) - admin_writable) IS DISTINCT FROM (to_jsonb(OLD) - admin_writable)
            OR NEW.status <> 'removed' OR OLD.status NOT IN ('live', 'ended') OR NEW.removed_at IS DISTINCT FROM now()
            OR NEW.removed_reason IS NULL OR char_length(btrim(NEW.removed_reason)) NOT BETWEEN 10 AND 300) THEN
      RAISE EXCEPTION 'offers: an admin only removes an offer, with a reason'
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
     AND (TG_OP = 'INSERT' OR NEW.banner_upload_id IS DISTINCT FROM OLD.banner_upload_id OR (NEW.status <> OLD.status AND NEW.status <> 'removed'))
     AND NOT EXISTS (
       SELECT 1 FROM public.uploads u
       WHERE u.id = NEW.banner_upload_id AND u.shop_id = NEW.shop_id AND u.purpose::text = 'offer_banner'
         AND u.status = 'ready' AND u.released_at IS NULL) THEN
    RAISE EXCEPTION 'offers: the banner must be this shop''s ready offer banner' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint

-- ── claims ──────────────────────────────────────────────────────────────────────────────────────────────────
-- The named constraints let the service answer a lost race with the right words.
CREATE FUNCTION public.offer_claims_insert_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  o record;
  made integer;
BEGIN
  IF public.app_scope() IS DISTINCT FROM 'customer' OR NOT EXISTS (
       SELECT 1 FROM public.memberships m WHERE m.id = NEW.membership_id AND m.shop_id = NEW.shop_id
         AND m.user_id = public.app_user_id() AND m.left_at IS NULL) THEN
    RAISE EXCEPTION 'offer_claims: only for your own current membership' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT f.id, f.shop_id, f.status, f.starts_at, f.ends_at, f.audience::text AS audience, f.age_restricted,
         f.claims_per_customer, f.stock_limit, f.claimed_count
    INTO o FROM public.offers f WHERE f.id = NEW.offer_id AND f.shop_id = NEW.shop_id FOR NO KEY UPDATE;
  IF o.id IS NULL OR o.status <> 'live' OR o.starts_at > clock_timestamp() OR o.ends_at <= clock_timestamp()
     OR NOT EXISTS (SELECT 1 FROM public.shops s WHERE s.id = NEW.shop_id
                      AND s.status IN ('active', 'expiring', 'grace', 'restricted')) THEN
    RAISE EXCEPTION 'offer_claims: this offer can''t be claimed now'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'offer_claims_open';
  END IF;
  IF (o.age_restricted AND NOT EXISTS (SELECT 1 FROM public.customer_profiles p
                                        WHERE p.user_id = public.app_user_id() AND p.is_adult_confirmed))
     OR (o.audience = 'segment' AND NOT EXISTS (
           SELECT 1 FROM public.customer_segment_offers(clock_timestamp(),
             date_trunc('month', now() AT TIME ZONE 'Europe/London') AT TIME ZONE 'Europe/London') g
            WHERE g.offer_id = NEW.offer_id))
     OR (o.audience = 'private' AND NOT EXISTS (
           SELECT 1 FROM public.private_offers p WHERE p.offer_id = NEW.offer_id
             AND p.membership_id = NEW.membership_id AND p.status = 'accepted')) THEN
    RAISE EXCEPTION 'offer_claims: this offer isn''t for this customer' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT count(*) INTO made FROM public.offer_claims c
   WHERE c.offer_id = NEW.offer_id AND c.membership_id = NEW.membership_id;
  IF made >= o.claims_per_customer THEN
    RAISE EXCEPTION 'offer_claims: already claimed'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'offer_claims_limit';
  END IF;
  IF o.stock_limit IS NOT NULL AND o.claimed_count >= o.stock_limit THEN
    RAISE EXCEPTION 'offer_claims: all claimed'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'offer_claims_stock';
  END IF;
  NEW.seq := made + 1;
  NEW.created_at := now();
  NEW.confirmed_at := NULL;
  NEW.confirmed_by := NULL;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE FUNCTION public.offer_claims_count() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  UPDATE public.offers SET claimed_count = claimed_count + 1 WHERE id = NEW.offer_id;
  RETURN NULL;
END;
$$;--> statement-breakpoint
-- Confirmed once, by the team, beside its confirm of this claim's code in the same transaction.
CREATE FUNCTION public.offer_claims_confirm_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  confirm_cols CONSTANT text[] := ARRAY['confirmed_at', 'confirmed_by'];
BEGIN
  IF current_user <> 'moz_app' THEN
    RETURN NEW;
  END IF;
  IF (to_jsonb(NEW) - confirm_cols) IS DISTINCT FROM (to_jsonb(OLD) - confirm_cols)
     OR OLD.confirmed_at IS NOT NULL OR NEW.confirmed_at IS DISTINCT FROM now()
     OR NEW.confirmed_by IS DISTINCT FROM public.app_user_id()
     OR NOT EXISTS (SELECT 1 FROM public.redemption_codes c
                     WHERE c.offer_claim_id = OLD.id AND c.status = 'confirmed'
                       AND c.confirmed_by = public.app_user_id() AND c.confirm_tx_id = txid_current()) THEN
    RAISE EXCEPTION 'offer_claims: confirmed only by the team''s confirm of its code, once'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
-- Is this claim's offer live right now? Locks the offer for the confirm; only for the claim's own shop team (staff
-- can't row-lock offers under RLS).
CREATE FUNCTION public.lock_claim_offer(p_claim uuid) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  o record;
BEGIN
  IF public.app_scope() IS DISTINCT FROM 'shop' OR NOT public.app_in_shop() THEN
    RAISE EXCEPTION 'lock_claim_offer: the shop''s team only' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT f.status, f.ends_at INTO o FROM public.offers f
   WHERE f.shop_id = public.app_shop_id()
     AND f.id = (SELECT c.offer_id FROM public.offer_claims c
                  WHERE c.id = p_claim AND c.shop_id = public.app_shop_id())
   FOR SHARE;
  RETURN coalesce(o.status = 'live' AND clock_timestamp() < o.ends_at, false);
END;
$$;--> statement-breakpoint

-- ── private offers ──────────────────────────────────────────────────────────────────────────────────────────
-- Every role: offer, member and shop belong together, and the offer is a private one.
CREATE FUNCTION public.private_offer_shop_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.offers o WHERE o.id = NEW.offer_id AND o.shop_id = NEW.shop_id
                   AND o.audience::text = 'private')
     OR (NEW.membership_id IS NOT NULL AND NOT EXISTS (
           SELECT 1 FROM public.memberships m WHERE m.id = NEW.membership_id AND m.shop_id = NEW.shop_id
             AND m.left_at IS NULL)) THEN
    RAISE EXCEPTION 'private offers: a private offer of this shop, for its current members'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
-- Accept or Skip, once.
CREATE FUNCTION public.private_offers_decide_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  decide_cols CONSTANT text[] := ARRAY['status', 'decided_at'];
BEGIN
  IF current_user = 'moz_app'
     AND ((to_jsonb(NEW) - decide_cols) IS DISTINCT FROM (to_jsonb(OLD) - decide_cols)
          OR OLD.status <> 'sent' OR NEW.status NOT IN ('accepted', 'skipped')
          OR NEW.decided_at IS DISTINCT FROM now()) THEN
    RAISE EXCEPTION 'private_offers: accepted or skipped once' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.offer_claims_insert_guard() FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.offer_claims_count() FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.offer_claims_confirm_guard() FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.lock_claim_offer(uuid) FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.private_offer_shop_guard() FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.private_offers_decide_guard() FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.lock_claim_offer(uuid) TO moz_app;--> statement-breakpoint
CREATE TRIGGER offer_claims_insert_guard BEFORE INSERT ON offer_claims
  FOR EACH ROW EXECUTE FUNCTION public.offer_claims_insert_guard();--> statement-breakpoint
CREATE TRIGGER offer_claims_count AFTER INSERT ON offer_claims
  FOR EACH ROW EXECUTE FUNCTION public.offer_claims_count();--> statement-breakpoint
CREATE TRIGGER offer_claims_confirm_guard BEFORE UPDATE ON offer_claims
  FOR EACH ROW EXECUTE FUNCTION public.offer_claims_confirm_guard();--> statement-breakpoint
CREATE TRIGGER private_offers_shop_guard BEFORE INSERT ON private_offers
  FOR EACH ROW EXECUTE FUNCTION public.private_offer_shop_guard();--> statement-breakpoint
CREATE TRIGGER private_offer_targets_shop_guard BEFORE INSERT ON private_offer_targets
  FOR EACH ROW EXECUTE FUNCTION public.private_offer_shop_guard();--> statement-breakpoint
CREATE TRIGGER private_offers_decide_guard BEFORE UPDATE ON private_offers
  FOR EACH ROW EXECUTE FUNCTION public.private_offers_decide_guard();--> statement-breakpoint
GRANT CREATE ON SCHEMA public TO moz_rls;--> statement-breakpoint
ALTER FUNCTION public.offer_claims_insert_guard() OWNER TO moz_rls;--> statement-breakpoint
ALTER FUNCTION public.offer_claims_count() OWNER TO moz_rls;--> statement-breakpoint
ALTER FUNCTION public.lock_claim_offer(uuid) OWNER TO moz_rls;--> statement-breakpoint
REVOKE CREATE ON SCHEMA public FROM moz_rls;--> statement-breakpoint

-- ── codes and ledger: 0034's guards with the claim branches ─────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.redemption_codes_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
DECLARE
  void_cols CONSTANT text[] := ARRAY['status', 'voided_at', 'void_reason'];
  confirm_cols CONSTANT text[] := ARRAY['status', 'confirmed_by', 'confirmed_at', 'confirm_tx_id'];
  offer_ends timestamptz;
BEGIN
  IF current_user <> 'moz_app' THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' AND NEW.offer_claim_id IS NOT NULL THEN
    -- P3-06: a code for the caller's own unconfirmed claim; it lives until the offer ends.
    SELECT o.ends_at INTO offer_ends FROM public.offer_claims c JOIN public.offers o ON o.id = c.offer_id
     WHERE c.id = NEW.offer_claim_id AND c.membership_id = NEW.membership_id AND c.shop_id = NEW.shop_id
       AND c.confirmed_at IS NULL AND o.status = 'live' AND o.ends_at > clock_timestamp();
    NEW.expires_at := offer_ends;
    IF public.app_scope() IS DISTINCT FROM 'customer' OR offer_ends IS NULL OR NEW.reward_id IS NOT NULL
       OR NEW.status <> 'live' OR NEW.created_at <> now()
       OR NOT EXISTS (SELECT 1 FROM public.memberships m WHERE m.id = NEW.membership_id
                        AND m.user_id = public.app_user_id() AND m.shop_id = NEW.shop_id AND m.left_at IS NULL)
       OR NOT EXISTS (SELECT 1 FROM public.shops s WHERE s.id = NEW.shop_id
                        AND s.status IN ('active', 'expiring', 'grace', 'restricted')) THEN
      RAISE EXCEPTION 'redemption_codes: a claim code only for your own open claim of a live offer'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    -- The guessing guard's weight (plan §2): at most 10 live claim codes per member per shop.
    IF (SELECT count(*) FROM public.redemption_codes r
          JOIN public.offer_claims c ON c.id = r.offer_claim_id JOIN public.offers o ON o.id = c.offer_id
         WHERE r.membership_id = NEW.membership_id AND r.status = 'live'
           AND o.status = 'live' AND o.ends_at > clock_timestamp()) >= 10 THEN
      RAISE EXCEPTION 'redemption_codes: at most 10 live claim codes'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'redemption_codes_claim_cap';
    END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF public.app_scope() IS DISTINCT FROM 'customer'
       OR NEW.status <> 'live' OR NEW.created_at <> now() OR NEW.expires_at <> now() + interval '15 minutes'
       OR NOT EXISTS (SELECT 1 FROM public.memberships m WHERE m.id = NEW.membership_id
                        AND m.user_id = public.app_user_id() AND m.shop_id = NEW.shop_id AND m.left_at IS NULL)
       OR NOT EXISTS (SELECT 1 FROM public.rewards r WHERE r.id = NEW.reward_id
                        AND r.membership_id = NEW.membership_id AND r.shop_id = NEW.shop_id
                        AND r.redeemed_at IS NULL AND r.expires_at > now())
       OR NOT public.shop_redeemable(NEW.shop_id) THEN
      RAISE EXCEPTION 'redemption_codes: a code only for your own ready reward at a shop that redeems'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status = 'live' AND NEW.status = 'voided' AND public.app_scope() = 'customer'
     AND EXISTS (SELECT 1 FROM public.memberships m WHERE m.id = OLD.membership_id
                   AND m.user_id = public.app_user_id()) THEN
    IF (to_jsonb(NEW) - void_cols) IS DISTINCT FROM (to_jsonb(OLD) - void_cols)
       OR NEW.voided_at IS DISTINCT FROM now() OR NEW.void_reason NOT IN ('regenerated', 'left') THEN
      RAISE EXCEPTION 'redemption_codes: a member only voids their own live code'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status = 'live' AND NEW.status = 'confirmed' AND OLD.offer_claim_id IS NOT NULL
     AND public.app_scope() = 'shop' AND public.app_in_shop() AND OLD.shop_id = public.app_shop_id() THEN
    -- P3-06: the offer decides the expiry, not the code; it is locked, so a removal or End early can't slip between.
    NEW.confirm_tx_id := txid_current();
    IF (to_jsonb(NEW) - confirm_cols) IS DISTINCT FROM (to_jsonb(OLD) - confirm_cols)
       OR NEW.confirmed_by IS DISTINCT FROM public.app_user_id() OR NEW.confirmed_at IS DISTINCT FROM now()
       OR NOT EXISTS (SELECT 1 FROM public.memberships m WHERE m.id = OLD.membership_id
                        AND m.shop_id = OLD.shop_id AND m.left_at IS NULL AND m.user_id <> public.app_user_id())
       OR NOT EXISTS (SELECT 1 FROM public.offer_claims c WHERE c.id = OLD.offer_claim_id
                        AND c.shop_id = OLD.shop_id AND c.confirmed_at IS NULL)
       OR NOT EXISTS (SELECT 1 FROM public.shops s WHERE s.id = OLD.shop_id
                        AND s.status IN ('active', 'expiring', 'grace', 'restricted'))
       OR NOT public.lock_claim_offer(OLD.offer_claim_id) THEN
      RAISE EXCEPTION 'redemption_codes: the team confirms a live claim of its own shop''s live offer, not its own'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status = 'live' AND NEW.status = 'confirmed' AND public.app_scope() = 'shop' AND public.app_in_shop()
     AND OLD.shop_id = public.app_shop_id() THEN
    NEW.confirm_tx_id := txid_current();
    IF (to_jsonb(NEW) - confirm_cols) IS DISTINCT FROM (to_jsonb(OLD) - confirm_cols)
       OR NEW.confirmed_by IS DISTINCT FROM public.app_user_id() OR NEW.confirmed_at IS DISTINCT FROM now()
       OR clock_timestamp() >= OLD.expires_at
       OR NOT EXISTS (SELECT 1 FROM public.memberships m WHERE m.id = OLD.membership_id
                        AND m.shop_id = OLD.shop_id AND m.left_at IS NULL AND m.user_id <> public.app_user_id())
       OR NOT EXISTS (SELECT 1 FROM public.rewards r WHERE r.id = OLD.reward_id AND r.shop_id = OLD.shop_id
                        AND r.redeemed_at IS NULL AND r.expires_at > clock_timestamp())
       OR NOT public.shop_redeemable(OLD.shop_id) THEN
      RAISE EXCEPTION 'redemption_codes: the team confirms a live, unexpired code of its own shop, not its own'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'redemption_codes: this change is not allowed'
    USING ERRCODE = 'insufficient_privilege';
END;
$$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.ledger_entries_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
DECLARE
  req record;
  rcpt record;
  awarded integer;
  code record;
BEGIN
  IF current_user <> 'moz_app' THEN
    RETURN NEW;
  END IF;
  IF public.app_scope() IS DISTINCT FROM 'shop' OR NOT public.app_in_shop()
     OR NEW.shop_id IS DISTINCT FROM public.app_shop_id()
     OR NEW.created_by IS DISTINCT FROM public.app_user_id()
     OR NEW.created_at <> now() OR NEW.tx_id <> txid_current() THEN
    RAISE EXCEPTION 'ledger_entries: only the shop''s team writes its ledger, stamped by the database'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.memberships m WHERE m.id = NEW.membership_id
                   AND m.shop_id = NEW.shop_id AND m.user_id <> public.app_user_id()) THEN
    RAISE EXCEPTION 'ledger_entries: not a member of this shop (or the writer''s own membership)'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.type IN ('earn', 'bonus_streak') THEN
    SELECT r.id, r.award_gold INTO req FROM public.point_requests r
     WHERE r.id = NEW.request_id AND r.membership_id = NEW.membership_id AND r.status = 'approved'
       AND r.decided_by = public.app_user_id() AND r.decided_at = now();
    IF req.id IS NULL OR NEW.idempotency_key <> req.id::text || ':' || NEW.type::text THEN
      RAISE EXCEPTION 'ledger_entries: gold only for a request this user approved in this transaction'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    SELECT coalesce(sum(l.points), 0) INTO awarded FROM public.ledger_entries l
     WHERE l.request_id = req.id AND l.type IN ('earn', 'bonus_streak');
    IF awarded + NEW.points > req.award_gold THEN
      RAISE EXCEPTION 'ledger_entries: more gold than the approved award'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.type = 'reversal' THEN
    SELECT c.id, c.request_id, c.created_by, c.created_at INTO rcpt FROM public.receipts c
     WHERE c.id = NEW.receipt_id AND c.membership_id = NEW.membership_id AND c.shop_id = NEW.shop_id;
    IF rcpt.id IS NULL OR NEW.idempotency_key <> rcpt.id::text || ':reversal'
       OR NOT (public.app_shop_role() = 'owner'
               OR (rcpt.created_by = public.app_user_id() AND rcpt.created_at > now() - interval '15 minutes')) THEN
      RAISE EXCEPTION 'ledger_entries: a reversal needs the owner, or the award''s own approver within 15 minutes'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    SELECT coalesce(sum(l.points), 0) INTO awarded FROM public.ledger_entries l
     WHERE l.request_id = rcpt.request_id AND l.type IN ('earn', 'bonus_streak');
    IF NEW.points <> -awarded THEN
      RAISE EXCEPTION 'ledger_entries: a reversal takes back exactly the receipt''s gold'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.type = 'redeem' THEN
    -- P1-16: 0 gold, beside the code this user confirmed in this transaction, for exactly that reward.
    SELECT c.id, c.reward_id INTO code FROM public.redemption_codes c
     WHERE c.id::text = NEW.ref->>'redemptionId' AND c.shop_id = NEW.shop_id
       AND c.membership_id = NEW.membership_id AND c.status = 'confirmed'
       AND c.confirmed_by = public.app_user_id() AND c.confirm_tx_id = txid_current();
    IF code.id IS NULL OR code.reward_id IS NULL OR NEW.points <> 0 OR NEW.request_id IS NOT NULL OR NEW.receipt_id IS NOT NULL
       OR NEW.ref->>'rewardId' IS DISTINCT FROM code.reward_id::text
       OR NEW.idempotency_key <> code.id::text || ':redeem' THEN
      RAISE EXCEPTION 'ledger_entries: a redeem row only beside the code this user confirmed in this transaction'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'ledger_entries: % rows are not written by the web role', NEW.type
    USING ERRCODE = 'insufficient_privilege';
END;
$$;--> statement-breakpoint

-- ── feed definers (0067): private offers left out ───────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.offer_banner_variants(p_offer_ids uuid[])
RETURNS TABLE (offer_id uuid, variants jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF public.app_scope() IS NULL OR public.app_scope() NOT IN ('public', 'customer') THEN
    RAISE EXCEPTION 'offer_banner_variants: visitors and customers only' USING ERRCODE = '42501';
  END IF;
  IF cardinality(p_offer_ids) > 60 THEN
    RAISE EXCEPTION 'offer_banner_variants: at most 60 ids per call' USING ERRCODE = '22023';
  END IF;
  RETURN QUERY
    SELECT o.id, u.variants FROM public.offers o JOIN public.uploads u ON u.id = o.banner_upload_id
     WHERE o.id = ANY (p_offer_ids) AND o.status = 'live' AND o.audience::text <> 'private';
END;
$$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.offer_feed_search(p_pattern text)
RETURNS TABLE (offer_id uuid)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
SET plan_cache_mode = force_custom_plan AS $$
BEGIN
  IF public.app_scope() IS NULL OR public.app_scope() NOT IN ('public', 'customer') THEN
    RAISE EXCEPTION 'offer_feed_search: visitors and customers only' USING ERRCODE = '42501';
  END IF;
  IF p_pattern IS NULL OR char_length(p_pattern) NOT BETWEEN 1 AND 130 THEN
    RAISE EXCEPTION 'offer_feed_search: invalid arguments' USING ERRCODE = '22023';
  END IF;
  RETURN QUERY
    SELECT o.id FROM public.offers o WHERE o.status = 'live' AND o.audience::text <> 'private' AND o.title ILIKE p_pattern
    UNION
    SELECT o.id FROM public.offers o
     WHERE o.status = 'live' AND o.audience::text <> 'private'
       AND o.shop_id IN (SELECT s.id FROM public.shops s
                          WHERE s.name ILIKE p_pattern OR s.trading_name ILIKE p_pattern);
END;
$$;
