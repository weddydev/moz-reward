-- P3-05 offers feed, near me, featured, offer detail (PRODUCT §3, §8, §10; plan docs/phases/P3-05-plan.md §1–2):
-- * offers gets two customer-facing read policies, the clock-free second wall (the repo adds time, shop status and
--   the exact segment). `offers_public_read` (public and customer scope): live, for everyone, not 18+.
--   `offers_customer_read` (customer scope): live; 18+ only for an adult-confirmed caller; `members` and `segment`
--   offers only of shops the caller is an active member of. Shop and admin scopes gain nothing.
-- * customer_segment_offers(): which live segment offers the calling customer is in right now, by the Customers
--   page's own segment rules (0040/0041). Definer: a customer can't read the programme versions or the top-spender
--   snapshot. It returns offer ids only, and only for the caller's own memberships.
-- * offer_banner_variants(): the public image variants of live offers. `uploads` stays team-only, so no uploader id
--   or render spec reaches a customer.
-- * featured_slots: public read of slots not cancelled; no web writes until P3-13. saved_offers: own rows; a save
--   needs an offer the caller can read.
-- * Indexes on existing tables (feed order, trigram search) are built CONCURRENTLY (drizzle/concurrent/0067_…).
-- contract: none needed (new tables, policies and functions; nothing removed).
SET lock_timeout = '5s';--> statement-breakpoint
CREATE TABLE "featured_slots" (
	"id" uuid PRIMARY KEY NOT NULL,
	"shop_id" uuid NOT NULL,
	"starts_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone NOT NULL,
	"cancelled_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "featured_slots_window" CHECK ("featured_slots"."ends_at" > "featured_slots"."starts_at")
);
--> statement-breakpoint
CREATE TABLE "saved_offers" (
	"user_id" uuid NOT NULL,
	"offer_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "saved_offers_user_id_offer_id_pk" PRIMARY KEY("user_id","offer_id")
);
--> statement-breakpoint
ALTER TABLE "featured_slots" ADD CONSTRAINT "featured_slots_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "saved_offers" ADD CONSTRAINT "saved_offers_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "saved_offers" ADD CONSTRAINT "saved_offers_offer_id_offers_id_fk" FOREIGN KEY ("offer_id") REFERENCES "public"."offers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "featured_slots_shop_id_idx" ON "featured_slots" USING btree ("shop_id");--> statement-breakpoint
CREATE INDEX "featured_slots_ends_at_idx" ON "featured_slots" USING btree ("ends_at") WHERE "featured_slots"."cancelled_at" IS NULL;--> statement-breakpoint
CREATE INDEX "saved_offers_offer_id_idx" ON "saved_offers" USING btree ("offer_id");--> statement-breakpoint
CREATE TRIGGER featured_slots_set_updated_at BEFORE UPDATE ON featured_slots
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint

-- ── offers: what visitors and customers may read ────────────────────────────────────────────────────────────
CREATE POLICY offers_public_read ON offers AS PERMISSIVE FOR SELECT TO moz_app
  USING ((SELECT app_scope()) IN ('public', 'customer')
         AND status = 'live' AND audience = 'all' AND NOT age_restricted);--> statement-breakpoint
CREATE POLICY offers_customer_read ON offers AS PERMISSIVE FOR SELECT TO moz_app
  USING ((SELECT app_scope()) = 'customer' AND status = 'live'
         AND (NOT age_restricted
              OR (SELECT EXISTS (SELECT 1 FROM customer_profiles p
                                 WHERE p.user_id = app_user_id() AND p.is_adult_confirmed)))
         AND (audience = 'all'
              OR shop_id IN (SELECT m.shop_id FROM memberships m
                             WHERE m.user_id = (SELECT app_user_id()) AND m.left_at IS NULL)));--> statement-breakpoint

-- ── featured_slots, saved_offers: grants, RLS ───────────────────────────────────────────────────────────────
REVOKE ALL ON featured_slots, saved_offers FROM PUBLIC, moz_auth;--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON featured_slots FROM moz_app;--> statement-breakpoint
REVOKE UPDATE, TRUNCATE, REFERENCES, TRIGGER ON saved_offers FROM moz_app;--> statement-breakpoint
REVOKE TRUNCATE, REFERENCES, TRIGGER ON featured_slots, saved_offers FROM moz_worker;--> statement-breakpoint
ALTER TABLE featured_slots ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE featured_slots FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE saved_offers ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE saved_offers FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY featured_slots_public_read ON featured_slots AS PERMISSIVE FOR SELECT TO moz_app
  USING ((SELECT app_scope()) IN ('public', 'customer') AND cancelled_at IS NULL);--> statement-breakpoint
CREATE POLICY saved_offers_own_read ON saved_offers AS PERMISSIVE FOR SELECT TO moz_app
  USING ((SELECT app_scope()) = 'customer' AND user_id = (SELECT app_user_id()));--> statement-breakpoint
CREATE POLICY saved_offers_own_delete ON saved_offers AS PERMISSIVE FOR DELETE TO moz_app
  USING ((SELECT app_scope()) = 'customer' AND user_id = (SELECT app_user_id()));--> statement-breakpoint
-- The subquery runs under the caller's own offers policies: an offer they can't read can't be saved.
CREATE POLICY saved_offers_own_insert ON saved_offers AS PERMISSIVE FOR INSERT TO moz_app
  WITH CHECK ((SELECT app_scope()) = 'customer' AND user_id = (SELECT app_user_id())
              AND EXISTS (SELECT 1 FROM offers o WHERE o.id = offer_id));--> statement-breakpoint

-- ── the read definers (moz_rls, column grants only) ─────────────────────────────────────────────────────────
GRANT SELECT (id, shop_id, status, audience, audience_segment, starts_at, ends_at, banner_upload_id)
  ON offers TO moz_rls;--> statement-breakpoint
GRANT SELECT (id, variants) ON uploads TO moz_rls;--> statement-breakpoint
CREATE POLICY offers_rls_feed ON offers AS PERMISSIVE FOR SELECT TO moz_rls USING (true);--> statement-breakpoint
CREATE POLICY uploads_rls_banners ON uploads AS PERMISSIVE FOR SELECT TO moz_rls USING (true);--> statement-breakpoint
CREATE FUNCTION public.customer_segment_offers(p_now timestamptz, p_month_start timestamptz)
RETURNS TABLE (offer_id uuid)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_user uuid := public.app_user_id();
BEGIN
  IF public.app_scope() IS DISTINCT FROM 'customer' OR v_user IS NULL THEN
    RAISE EXCEPTION 'customer_segment_offers: customers only' USING ERRCODE = '42501';
  END IF;
  IF p_now IS NULL OR p_month_start IS NULL OR p_month_start > p_now THEN
    RAISE EXCEPTION 'customer_segment_offers: invalid arguments' USING ERRCODE = '22023';
  END IF;
  -- The Customers page's rules (shop_customer_segment_counts, 0060); CASE keeps the dearer reads to their segment.
  RETURN QUERY
    SELECT o.id
      FROM public.memberships m
      JOIN public.offers o ON o.shop_id = m.shop_id
     WHERE m.user_id = v_user AND m.left_at IS NULL
       AND o.status = 'live' AND o.audience = 'segment' AND o.starts_at <= p_now AND o.ends_at > p_now
       AND CASE o.audience_segment
             WHEN 'lapsed' THEN coalesce(m.last_visit_at, m.joined_at) <= p_now - interval '720 hours'
             WHEN 'new' THEN m.joined_at >= p_month_start
             WHEN 'close' THEN m.progress_gold * 4 >= 3 * (
               SELECT s.sizes[width_bucket(coalesce(m.ingot_started_at, m.joined_at), s.breaks) + 1]
                 FROM public.shop_ingot_steps(m.shop_id) s)
             WHEN 'top' THEN EXISTS (SELECT 1 FROM public.shop_top_set(m.shop_id, p_now) t WHERE m.id = ANY (t.ids))
             ELSE false END;
END;
$$;--> statement-breakpoint
CREATE FUNCTION public.offer_banner_variants(p_offer_ids uuid[])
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
     WHERE o.id = ANY (p_offer_ids) AND o.status = 'live';
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.customer_segment_offers(timestamptz, timestamptz) FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.offer_banner_variants(uuid[]) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.customer_segment_offers(timestamptz, timestamptz) TO moz_app;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.offer_banner_variants(uuid[]) TO moz_app;--> statement-breakpoint
GRANT CREATE ON SCHEMA public TO moz_rls;--> statement-breakpoint
ALTER FUNCTION public.customer_segment_offers(timestamptz, timestamptz) OWNER TO moz_rls;--> statement-breakpoint
ALTER FUNCTION public.offer_banner_variants(uuid[]) OWNER TO moz_rls;--> statement-breakpoint
REVOKE CREATE ON SCHEMA public FROM moz_rls;
