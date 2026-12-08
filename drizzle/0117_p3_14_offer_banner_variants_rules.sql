-- P3-14 (P3-B close review, FOLLOWUPS L152; DECISIONS 7 Dec "P3-14 step C2"): offer_banner_variants() returned the
-- banner of any live offer that isn't private, whatever its audience or 18+ flag, so a visitor holding an id got the
-- banner of a members-only, segment or 18+ offer. It now answers for exactly the offers the caller may read under
-- offers_public_read / offers_customer_read (0067, 0068): an 18+ offer only to an adult-confirmed customer; a
-- members or segment offer only to a current member of its shop. Private offers stay out (they carry no banner in
-- the feed). The rule is the policies' twin, held to them by tests/integration/offers-feed-rls.test.ts "[P3-14]".
-- moz_rls already reads every column used (0030, 0032, 0067, 0068).
-- contract: none needed (replaces one function body; it only returns fewer rows).
SET lock_timeout = '5s';--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.offer_banner_variants(p_offer_ids uuid[])
RETURNS TABLE (offer_id uuid, variants jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_scope text := public.app_scope();
  v_user uuid := public.app_user_id();
BEGIN
  IF v_scope IS NULL OR v_scope NOT IN ('public', 'customer') THEN
    RAISE EXCEPTION 'offer_banner_variants: visitors and customers only' USING ERRCODE = '42501';
  END IF;
  IF cardinality(p_offer_ids) > 60 THEN
    RAISE EXCEPTION 'offer_banner_variants: at most 60 ids per call' USING ERRCODE = '22023';
  END IF;
  IF v_scope = 'public' THEN
    v_user := NULL;
  END IF;
  RETURN QUERY
    SELECT o.id, u.variants FROM public.offers o JOIN public.uploads u ON u.id = o.banner_upload_id
     WHERE o.id = ANY (p_offer_ids) AND o.status = 'live' AND o.audience::text <> 'private'
       AND (NOT o.age_restricted
            OR (v_user IS NOT NULL
                AND EXISTS (SELECT 1 FROM public.customer_profiles p
                             WHERE p.user_id = v_user AND p.is_adult_confirmed)))
       AND (o.audience::text = 'all'
            OR (v_user IS NOT NULL
                AND EXISTS (SELECT 1 FROM public.memberships m
                             WHERE m.user_id = v_user AND m.shop_id = o.shop_id AND m.left_at IS NULL)));
END;
$$;
