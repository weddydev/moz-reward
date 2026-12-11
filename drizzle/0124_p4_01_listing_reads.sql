-- P4-01 step E: marketplace reads (plan docs/phases/P4-01-plan.md §4, §9 MUST 4/5/7, SHOULD "ids-only definers",
-- "blocked or erased sellers' listings excluded in the read definers"; DECISIONS 10 Dec "P4-01 step E").
-- One rule for a live listing, written out in every read below: status active, not expired, its seller's account open
-- (not admin-blocked, not erased) and no block either way between the seller and the caller.
-- * listings: visitors read live listings too (`listings_public_read`); both live-read policies now also need the
--   seller's account open (`listing_seller_open`), so an admin-blocked or erased seller's listings vanish for everyone
--   but the seller. listing_photos follow their listing for visitors too.
-- * Read definers, owned by moz_listing (the marketplace's own definer role, created in 0122): moz_rls never reads a
--   listing upload or a block. Each answers visitors and customers only and returns ids or public facts only:
--   listing_feed_search (trigram, ids newest first), listing_feed_near (district centres within a radius, ids and
--   metres nearest first, newest first on equal distances), listing_photo_variants (live listings' photo variants),
--   listing_sellers and listing_seller_by_code (seller code, first name, initial, member since: never the surname,
--   email or number),
--   listing_public_state ('live' / 'ended' for a non-owner; NULL for pending, removed, blocked or unknown),
--   marketplace_block_target (the user a customer's block names; customers only, never themself) and
--   own_blocked_sellers (the caller's blocks for Me).
-- contract: none needed (new functions and policies; the two changed policies only add a condition).
SET lock_timeout = '5s';--> statement-breakpoint

-- ── what moz_listing reads (column grants; its policies) ────────────────────────────────────────────────────
GRANT SELECT (title, description, category, area_point) ON listings TO moz_listing;--> statement-breakpoint
GRANT SELECT (listing_id, upload_id, position) ON listing_photos TO moz_listing;--> statement-breakpoint
CREATE POLICY listing_photos_listing_read ON listing_photos AS PERMISSIVE FOR SELECT TO moz_listing
  USING (true);--> statement-breakpoint
GRANT SELECT (id, purpose, status, released_at, owner_user_id, variants) ON uploads TO moz_listing;--> statement-breakpoint
CREATE POLICY uploads_listing_photos ON uploads AS PERMISSIVE FOR SELECT TO moz_listing
  USING (purpose::text = 'listing');--> statement-breakpoint
GRANT SELECT (id, blocked_at, erased_at) ON users TO moz_listing;--> statement-breakpoint
CREATE POLICY users_listing_read ON users AS PERMISSIVE FOR SELECT TO moz_listing USING (true);--> statement-breakpoint
GRANT SELECT (full_name, created_at) ON customer_profiles TO moz_listing;--> statement-breakpoint
GRANT SELECT (seller_code) ON marketplace_sellers TO moz_listing;--> statement-breakpoint
GRANT SELECT (blocker_id, blocked_id, created_at) ON user_blocks TO moz_listing;--> statement-breakpoint
-- Only the caller's own blocks (own_blocked_sellers), even inside the definer.
CREATE POLICY user_blocks_listing_own ON user_blocks AS PERMISSIVE FOR SELECT TO moz_listing
  USING (blocker_id = public.app_user_id());--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.app_blocked_between(uuid, uuid) TO moz_listing;--> statement-breakpoint

-- ── the seller's account is open: for the policies and every read below ─────────────────────────────────────
CREATE FUNCTION public.listing_seller_open(p_seller uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM public.users u
                  WHERE u.id = p_seller AND u.blocked_at IS NULL AND u.erased_at IS NULL)
$$;--> statement-breakpoint

-- ── visitors read live listings; nobody else's listing shows while its seller is blocked or erased ─────────
ALTER POLICY listings_live_read ON listings
  USING ((SELECT app_scope()) = 'customer' AND status = 'active' AND expires_at > now()
         AND NOT public.app_blocked_between((SELECT app_user_id()), seller_id)
         AND public.listing_seller_open(seller_id));--> statement-breakpoint
CREATE POLICY listings_public_read ON listings AS PERMISSIVE FOR SELECT TO moz_app
  USING ((SELECT app_scope()) = 'public' AND status = 'active' AND expires_at > now()
         AND public.listing_seller_open(seller_id));--> statement-breakpoint
ALTER POLICY listing_photos_read ON listing_photos
  USING ((SELECT app_scope()) IN ('public', 'customer')
         AND EXISTS (SELECT 1 FROM listings l WHERE l.id = listing_photos.listing_id));--> statement-breakpoint

-- ── search: ids, newest first (ILIKE isn't leakproof, so the trigram index needs the definer) ───────────────
CREATE FUNCTION public.listing_feed_search(p_pattern text, p_category text, p_after_at timestamptz,
  p_after_id uuid, p_limit integer)
RETURNS TABLE (listing_id uuid, created_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
SET plan_cache_mode = force_custom_plan AS $$
DECLARE
  v_user uuid := public.app_user_id();
BEGIN
  IF public.app_scope() IS NULL OR public.app_scope() NOT IN ('public', 'customer') THEN
    RAISE EXCEPTION 'listing_feed_search: visitors and customers only' USING ERRCODE = '42501';
  END IF;
  IF p_pattern IS NULL OR char_length(p_pattern) NOT BETWEEN 5 AND 170 OR p_limit IS NULL
     OR p_limit NOT BETWEEN 1 AND 50 OR (p_after_at IS NULL) <> (p_after_id IS NULL)
     OR (p_category IS NOT NULL AND p_category !~ '^[a-z][a-z0-9_]{0,39}$') THEN
    RAISE EXCEPTION 'listing_feed_search: invalid arguments' USING ERRCODE = '22023';
  END IF;
  RETURN QUERY
    SELECT l.id, l.created_at
      FROM public.listings l
     WHERE (l.title || ' ' || l.description) ILIKE p_pattern
       AND l.status = 'active' AND l.expires_at > now()
       AND (p_category IS NULL OR l.category = p_category)
       AND (p_after_at IS NULL OR (l.created_at, l.id) < (p_after_at, p_after_id))
       AND public.listing_seller_open(l.seller_id)
       AND NOT public.app_blocked_between(v_user, l.seller_id)
     ORDER BY l.created_at DESC, l.id DESC
     LIMIT p_limit;
END;
$$;--> statement-breakpoint

-- ── near a district centre: ids and whole metres, nearest first (ST_DWithin isn't leakproof either) ─────────
CREATE FUNCTION public.listing_feed_near(p_lng double precision, p_lat double precision, p_radius_m integer,
  p_category text, p_pattern text, p_after_m integer, p_after_id uuid, p_limit integer)
RETURNS TABLE (listing_id uuid, distance_m integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
SET plan_cache_mode = force_custom_plan AS $$
DECLARE
  v_user uuid := public.app_user_id();
  v_point public.geography;
BEGIN
  IF public.app_scope() IS NULL OR public.app_scope() NOT IN ('public', 'customer') THEN
    RAISE EXCEPTION 'listing_feed_near: visitors and customers only' USING ERRCODE = '42501';
  END IF;
  IF p_lng IS NULL OR p_lat IS NULL OR p_radius_m IS NULL OR p_limit IS NULL
     OR p_lng NOT BETWEEN -180 AND 180 OR p_lat NOT BETWEEN -90 AND 90 OR p_radius_m NOT BETWEEN 1 AND 50000
     OR p_limit NOT BETWEEN 1 AND 50 OR (p_after_m IS NULL) <> (p_after_id IS NULL)
     OR (p_pattern IS NOT NULL AND char_length(p_pattern) NOT BETWEEN 5 AND 170)
     OR (p_category IS NOT NULL AND p_category !~ '^[a-z][a-z0-9_]{0,39}$') THEN
    RAISE EXCEPTION 'listing_feed_near: invalid arguments' USING ERRCODE = '22023';
  END IF;
  v_point := public.ST_SetSRID(public.ST_MakePoint(p_lng, p_lat), 4326)::public.geography;
  RETURN QUERY
    SELECT d.id, d.m
      FROM (SELECT l.id, round(public.ST_Distance(l.area_point, v_point))::integer AS m
              FROM public.listings l
             WHERE l.status = 'active' AND l.area_point IS NOT NULL
               AND public.ST_DWithin(l.area_point, v_point, p_radius_m)
               AND l.expires_at > now()
               AND (p_category IS NULL OR l.category = p_category)
               AND (p_pattern IS NULL OR (l.title || ' ' || l.description) ILIKE p_pattern)
               AND public.listing_seller_open(l.seller_id)
               AND NOT public.app_blocked_between(v_user, l.seller_id)) d
     -- Every listing in a district shares its centre, so ties are common: the newest first (ids are UUIDv7).
     WHERE p_after_m IS NULL OR d.m > p_after_m OR (d.m = p_after_m AND d.id < p_after_id)
     ORDER BY d.m, d.id DESC
     LIMIT p_limit;
END;
$$;--> statement-breakpoint

-- ── live listings' photos: the variants the public copies carry (the owner's pending photos stay private) ──
CREATE FUNCTION public.listing_photo_variants(p_listing_ids uuid[])
RETURNS TABLE (listing_id uuid, upload_id uuid, "position" smallint, variants jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_user uuid := public.app_user_id();
BEGIN
  IF public.app_scope() IS NULL OR public.app_scope() NOT IN ('public', 'customer') THEN
    RAISE EXCEPTION 'listing_photo_variants: visitors and customers only' USING ERRCODE = '42501';
  END IF;
  IF p_listing_ids IS NULL OR cardinality(p_listing_ids) > 60 THEN
    RAISE EXCEPTION 'listing_photo_variants: at most 60 ids per call' USING ERRCODE = '22023';
  END IF;
  RETURN QUERY
    SELECT p.listing_id, p.upload_id, p.position, u.variants
      FROM public.listing_photos p
      JOIN public.listings l ON l.id = p.listing_id
      JOIN public.uploads u ON u.id = p.upload_id
     WHERE p.listing_id = ANY (p_listing_ids)
       AND l.status = 'active' AND l.expires_at > now()
       AND u.purpose::text = 'listing' AND u.status = 'ready' AND u.released_at IS NULL
       AND u.owner_user_id = l.seller_id
       AND public.listing_seller_open(l.seller_id)
       AND NOT public.app_blocked_between(v_user, l.seller_id)
     ORDER BY p.listing_id, p.position;
END;
$$;--> statement-breakpoint

-- ── sellers' public facts: code, first name and the next word's initial, member since ───────────────────────
-- Only of a seller whose account is open, who has a live listing and who isn't blocked either way with the caller.
CREATE FUNCTION public.listing_sellers(p_seller_ids uuid[])
RETURNS TABLE (seller_id uuid, seller_code text, first_name text, initial text, member_since timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_user uuid := public.app_user_id();
BEGIN
  IF public.app_scope() IS NULL OR public.app_scope() NOT IN ('public', 'customer') THEN
    RAISE EXCEPTION 'listing_sellers: visitors and customers only' USING ERRCODE = '42501';
  END IF;
  IF p_seller_ids IS NULL OR cardinality(p_seller_ids) > 60 THEN
    RAISE EXCEPTION 'listing_sellers: at most 60 ids per call' USING ERRCODE = '22023';
  END IF;
  RETURN QUERY
    SELECT s.user_id, s.seller_code, w.words[1], pg_catalog.left(w.words[2], 1), c.created_at
      FROM public.marketplace_sellers s
      JOIN public.customer_profiles c ON c.user_id = s.user_id
      CROSS JOIN LATERAL (SELECT pg_catalog.regexp_split_to_array(
                            pg_catalog.regexp_replace(c.full_name, '^\s+|\s+$', '', 'g'), '\s+') AS words) w
     WHERE s.user_id = ANY (p_seller_ids)
       AND c.erased_at IS NULL
       AND public.listing_seller_open(s.user_id)
       AND NOT public.app_blocked_between(v_user, s.user_id)
       AND EXISTS (SELECT 1 FROM public.listings l
                    WHERE l.seller_id = s.user_id AND l.status = 'active' AND l.expires_at > now());
END;
$$;--> statement-breakpoint
CREATE FUNCTION public.listing_seller_by_code(p_code text)
RETURNS TABLE (seller_id uuid, seller_code text, first_name text, initial text, member_since timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_id uuid;
BEGIN
  IF public.app_scope() IS NULL OR public.app_scope() NOT IN ('public', 'customer') THEN
    RAISE EXCEPTION 'listing_seller_by_code: visitors and customers only' USING ERRCODE = '42501';
  END IF;
  IF p_code IS NULL OR p_code !~ '^[0-9a-hjkmnp-tv-z]{12}$' THEN
    RETURN;
  END IF;
  SELECT s.user_id INTO v_id FROM public.marketplace_sellers s WHERE s.seller_code = p_code;
  IF v_id IS NULL THEN
    RETURN;
  END IF;
  RETURN QUERY SELECT * FROM public.listing_sellers(ARRAY[v_id]);
END;
$$;--> statement-breakpoint

-- ── a non-owner's view of one listing's state: 'live', 'ended' (sold, ended or expired), else NULL ─────────
CREATE FUNCTION public.listing_public_state(p_id uuid) RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_state text;
BEGIN
  IF public.app_scope() IS NULL OR public.app_scope() NOT IN ('public', 'customer') THEN
    RAISE EXCEPTION 'listing_public_state: visitors and customers only' USING ERRCODE = '42501';
  END IF;
  SELECT CASE WHEN l.status = 'active' AND l.expires_at > now() THEN 'live'
              WHEN l.status IN ('sold', 'ended') OR l.status = 'active' THEN 'ended' END
    INTO v_state
    FROM public.listings l
   WHERE l.id = p_id
     AND public.listing_seller_open(l.seller_id)
     AND NOT public.app_blocked_between(public.app_user_id(), l.seller_id);
  RETURN v_state;
END;
$$;--> statement-breakpoint

-- ── blocks: the user a customer's block or unblock names (a listing or a seller code); never the caller ────
CREATE FUNCTION public.marketplace_block_target(p_listing_id uuid, p_code text) RETURNS uuid
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_user uuid := public.app_user_id();
  v_target uuid;
BEGIN
  IF public.app_scope() IS DISTINCT FROM 'customer' OR v_user IS NULL THEN
    RAISE EXCEPTION 'marketplace_block_target: customers only' USING ERRCODE = '42501';
  END IF;
  IF (p_listing_id IS NULL) = (p_code IS NULL) THEN
    RAISE EXCEPTION 'marketplace_block_target: a listing or a seller code' USING ERRCODE = '22023';
  END IF;
  IF p_listing_id IS NOT NULL THEN
    SELECT l.seller_id INTO v_target FROM public.listings l WHERE l.id = p_listing_id;
  ELSIF p_code ~ '^[0-9a-hjkmnp-tv-z]{12}$' THEN
    SELECT s.user_id INTO v_target FROM public.marketplace_sellers s WHERE s.seller_code = p_code;
  END IF;
  RETURN NULLIF(v_target, v_user);
END;
$$;--> statement-breakpoint
CREATE FUNCTION public.own_blocked_sellers()
RETURNS TABLE (seller_code text, first_name text, initial text, blocked_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_user uuid := public.app_user_id();
BEGIN
  IF public.app_scope() IS DISTINCT FROM 'customer' OR v_user IS NULL THEN
    RAISE EXCEPTION 'own_blocked_sellers: customers only' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
    SELECT s.seller_code, w.words[1], pg_catalog.left(w.words[2], 1), b.created_at
      FROM public.user_blocks b
      JOIN public.marketplace_sellers s ON s.user_id = b.blocked_id
      LEFT JOIN public.customer_profiles c ON c.user_id = b.blocked_id AND c.erased_at IS NULL
      CROSS JOIN LATERAL (SELECT pg_catalog.regexp_split_to_array(
                            pg_catalog.regexp_replace(coalesce(c.full_name, ''), '^\s+|\s+$', '', 'g'), '\s+') AS words) w
     WHERE b.blocker_id = v_user
     ORDER BY b.created_at DESC, s.seller_code
     LIMIT 500;
END;
$$;--> statement-breakpoint

-- ── owners and EXECUTE ──────────────────────────────────────────────────────────────────────────────────────
GRANT CREATE ON SCHEMA public TO moz_listing;--> statement-breakpoint
ALTER FUNCTION public.listing_seller_open(uuid) OWNER TO moz_listing;--> statement-breakpoint
ALTER FUNCTION public.listing_feed_search(text, text, timestamptz, uuid, integer) OWNER TO moz_listing;--> statement-breakpoint
ALTER FUNCTION public.listing_feed_near(double precision, double precision, integer, text, text, integer, uuid, integer) OWNER TO moz_listing;--> statement-breakpoint
ALTER FUNCTION public.listing_photo_variants(uuid[]) OWNER TO moz_listing;--> statement-breakpoint
ALTER FUNCTION public.listing_sellers(uuid[]) OWNER TO moz_listing;--> statement-breakpoint
ALTER FUNCTION public.listing_seller_by_code(text) OWNER TO moz_listing;--> statement-breakpoint
ALTER FUNCTION public.listing_public_state(uuid) OWNER TO moz_listing;--> statement-breakpoint
ALTER FUNCTION public.marketplace_block_target(uuid, text) OWNER TO moz_listing;--> statement-breakpoint
ALTER FUNCTION public.own_blocked_sellers() OWNER TO moz_listing;--> statement-breakpoint
REVOKE CREATE ON SCHEMA public FROM moz_listing;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.listing_seller_open(uuid) FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.listing_feed_search(text, text, timestamptz, uuid, integer) FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.listing_feed_near(double precision, double precision, integer, text, text, integer, uuid, integer) FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.listing_photo_variants(uuid[]) FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.listing_sellers(uuid[]) FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.listing_seller_by_code(text) FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.listing_public_state(uuid) FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.marketplace_block_target(uuid, text) FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.own_blocked_sellers() FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.listing_seller_open(uuid) TO moz_app;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.listing_feed_search(text, text, timestamptz, uuid, integer) TO moz_app;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.listing_feed_near(double precision, double precision, integer, text, text, integer, uuid, integer) TO moz_app;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.listing_photo_variants(uuid[]) TO moz_app;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.listing_sellers(uuid[]) TO moz_app;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.listing_seller_by_code(text) TO moz_app;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.listing_public_state(uuid) TO moz_app;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.marketplace_block_target(uuid, text) TO moz_app;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.own_blocked_sellers() TO moz_app;
