-- P4-10 A1 (FOLLOWUPS L131): the shop Customers search is accent- and width-insensitive ("Zoe" finds "Zoë", NFC or
-- NFD) and a 2-character Chinese, Japanese or Korean name can be found. Security design check 13 Dec (plan
-- docs/plans/p4-10-steps.md, step A1, numbers in brackets):
-- 1. unaccent (trusted, like pg_trgm in 0040; in the staging image) [7] and public.moz_fold(text) =
--    lower(unaccent(NFKC(text))) [4]: an SQL-standard body (resolved when created, so no search_path), the
--    two-argument unaccent with its dictionary named, IMMUTABLE so an index can use it. EXECUTE stays with PUBLIC
--    [5]: it is pure, and every role that writes customer_profiles (moz_app, moz_worker, the erasure's moz_erasure,
--    the migrator) evaluates the index expression. After a Postgres major upgrade or an unaccent.rules change:
--    REINDEX the index below (RUNBOOK).
-- 2. shop_customer_directory now takes the RAW search term (≤ 80 characters) in p_name_pattern [1]: it folds the
--    term, THEN escapes `\ % _` and wraps it in `%` (folding turns ＿ ％ ＼ ﹪ ∖ into LIKE's characters, so folding an
--    escaped pattern would re-create wildcards). The folded term needs 3 characters, or 2 when one of them is
--    Chinese, Japanese or Korean (the class SEARCH_SHORT_SCRIPTS in src/server/services/customer-search.ts, pinned
--    equal by its unit test) [2]; anything shorter is 22023, and so is a term that gives pg_trgm no trigram (no
--    letter or digit, or one letter then only punctuation: security review 13 Dec, M1).
-- 3. A 2-character term has no trigram, so the index can't serve it [3]: shop_search_hits_short walks only this
--    shop's memberships and reads each profile by its primary key (a name with no character from U+1100 up can't
--    fold to a CJK one, so most names skip the fold). shop_customer_rows (reached with > 2,000 hits in the shop)
--    checks the name per member for every term (correlated EXISTS; OFFSET 0 keeps it from becoming a join that
--    reads the platform's matches). The shop stays app_read_shop_id()'s [6]; erased members never match.
-- 4. The folded-name trigram index is built CONCURRENTLY (drizzle/concurrent/0136_…) [8]; the plain full_name index
--    stays for the admin search (ILIKE, accent-sensitive: FOLLOWUPS).
-- During the release an app still on the previous build sends an escaped `%…%` pattern: it is searched as typed
-- (finds nothing; past 80 characters it is refused) until the new build serves. Never a wildcard.
CREATE EXTENSION IF NOT EXISTS unaccent SCHEMA public;--> statement-breakpoint

CREATE OR REPLACE FUNCTION public.moz_fold(text) RETURNS text
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
RETURN pg_catalog.lower(public.unaccent('public.unaccent'::regdictionary, pg_catalog.normalize($1, 'NFKC')));--> statement-breakpoint

-- Up to p_cap of the shop's members whose folded name contains a 2-character pattern (it always holds a CJK
-- character, so a name of characters below U+1100 only is skipped unfolded), or with the member ID; erased members
-- never. Driven by the shop's memberships: each profile by primary key, never a scan of the platform's profiles.
CREATE OR REPLACE FUNCTION public.shop_search_hits_short(p_shop uuid, p_pattern text, p_member_id text, p_cap integer)
RETURNS uuid[]
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, public, pg_temp
SET plan_cache_mode = force_custom_plan SET enable_hashjoin = off SET enable_mergejoin = off
SET enable_seqscan = off AS $$
BEGIN
  RETURN ARRAY(
    SELECT m.id FROM public.memberships m
    CROSS JOIN LATERAL (SELECT p.full_name, p.member_id FROM public.customer_profiles p
                        WHERE p.user_id = m.user_id AND p.erased_at IS NULL OFFSET 0) p
    WHERE m.shop_id = p_shop
      AND (p.member_id = p_member_id
           OR (p.full_name ~ '[^\u0001-\u10ff]' AND public.moz_fold(p.full_name) LIKE p_pattern ESCAPE '\'))
    LIMIT p_cap);
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.shop_search_hits_short(uuid, text, text, integer) FROM PUBLIC;--> statement-breakpoint

-- 0041's probe, on the folded name (the trigram index on moz_fold(full_name)); otherwise unchanged.
CREATE OR REPLACE FUNCTION public.shop_search_hits(p_shop uuid, p_pattern text, p_member_id text, p_cap integer)
RETURNS uuid[]
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, public, pg_temp
SET plan_cache_mode = force_custom_plan SET enable_hashjoin = off SET enable_mergejoin = off
SET enable_seqscan = off AS $$
BEGIN
  RETURN ARRAY(SELECT m.id FROM public.customer_profiles p
               JOIN public.memberships m ON m.user_id = p.user_id AND m.shop_id = p_shop
               WHERE p.erased_at IS NULL
                 AND (public.moz_fold(p.full_name) LIKE p_pattern ESCAPE '\' OR p.member_id = p_member_id)
               LIMIT p_cap);
END;
$$;--> statement-breakpoint

-- 0040's rows, the name checked per member on the folded name; otherwise unchanged.
CREATE OR REPLACE FUNCTION public.shop_customer_rows(
  p_shop uuid, p_now timestamptz, p_month_start timestamptz, p_segment text, p_only uuid[], p_top uuid[],
  p_breaks timestamptz[], p_sizes integer[], p_name_pattern text, p_member_id text)
RETURNS TABLE (id uuid, recent_at timestamptz, joined_at timestamptz, purchase_count integer)
LANGUAGE sql STABLE AS $$
  SELECT m.id, coalesce(m.last_visit_at, m.joined_at), m.joined_at, m.purchase_count
  FROM public.memberships m
  WHERE m.shop_id = p_shop
    AND (p_only IS NULL OR m.id = ANY (p_only))
    AND (p_name_pattern IS NULL OR EXISTS (
          SELECT 1 FROM public.customer_profiles p
          WHERE p.user_id = m.user_id AND p.erased_at IS NULL
            AND (public.moz_fold(p.full_name) LIKE p_name_pattern ESCAPE '\' OR p.member_id = p_member_id)
          OFFSET 0))
    AND (p_segment = 'all' OR (m.left_at IS NULL AND NOT EXISTS (
          SELECT 1 FROM public.customer_profiles e WHERE e.user_id = m.user_id AND e.erased_at IS NOT NULL)))
    AND CASE p_segment
          WHEN 'all' THEN true
          WHEN 'lapsed' THEN coalesce(m.last_visit_at, m.joined_at) <= p_now - interval '720 hours'
          WHEN 'close' THEN m.progress_gold * 4
            >= 3 * p_sizes[width_bucket(coalesce(m.ingot_started_at, m.joined_at), p_breaks) + 1]
          WHEN 'top' THEN m.id = ANY (p_top)
          ELSE m.joined_at >= p_month_start
        END
$$;--> statement-breakpoint

-- 0060's directory: p_name_pattern is the raw term, folded and then escaped here, and a 2-character term takes the
-- shop-driven probe. Otherwise unchanged.
CREATE OR REPLACE FUNCTION public.shop_customer_directory(p_now timestamp with time zone, p_month_start timestamp with time zone, p_segment text, p_sort text, p_name_pattern text, p_member_id text, p_only uuid[], p_after_num bigint, p_after_id uuid, p_limit integer)
 RETURNS TABLE(membership_id uuid, member_user_id uuid, full_name text, member_id text, erased boolean, joined_at timestamp with time zone, left_at timestamp with time zone, visits integer, last_visit_at timestamp with time zone, progress_gold integer, ingots_completed integer, tier text, ingot_size integer, marketing_opt_in boolean, total_spend_pence bigint, sort_num bigint)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
 SET plan_cache_mode TO 'force_custom_plan'
AS $function$
DECLARE
  v_shop uuid := public.app_read_shop_id();
  v_top uuid[];
  v_breaks timestamptz[];
  v_sizes integer[];
  v_after timestamptz;
  v_page uuid[];
  v_only uuid[] := p_only;
  v_term text;
  v_pattern text;
  v_member_id text := p_member_id;
BEGIN
  IF v_shop IS NULL THEN
    RAISE EXCEPTION 'shop_customer_directory: not on this shop''s team' USING ERRCODE = '42501';
  END IF;
  IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 50
     OR p_now IS NULL OR p_month_start IS NULL OR p_month_start > p_now
     OR p_segment IS NULL OR p_segment NOT IN ('all', 'lapsed', 'close', 'top', 'new')
     OR p_sort IS NULL OR p_sort NOT IN ('recent', 'joined', 'visits')
     OR char_length(p_name_pattern) > 80
     OR (p_member_id IS NOT NULL AND p_member_id !~ '^[2-9A-HJKMNP-TV-Z]{6}$')
     OR (p_member_id IS NOT NULL AND p_name_pattern IS NULL)
     OR cardinality(p_only) > 10
     OR (p_after_num IS NULL) <> (p_after_id IS NULL) THEN
    RAISE EXCEPTION 'shop_customer_directory: invalid arguments' USING ERRCODE = '22023';
  END IF;
  -- Fold first, then escape [1]; the length rule counts the folded term, never the escaped pattern [2]. The term
  -- also needs two letters or digits side by side, or one after another character (A1 review M1): pg_trgm pads a
  -- word only where it doesn't touch the `%`, so '---', '...' or 'a--' give no trigram and the probe would read
  -- every profile on the platform. The app's rule is the same (HAS_LOOKUP, src/server/services/customer-search.ts).
  IF p_name_pattern IS NOT NULL THEN
    v_term := public.moz_fold(p_name_pattern);
    IF char_length(v_term) < 2
       OR (char_length(v_term) < 3
           AND v_term !~ '[\u1100-\u11ff\u3005-\u3006\u3040-\u30ff\u3130-\u318f\u31f0-\u31ff\u3400-\u4dbf\u4e00-\u9fff\ua960-\ua97f\uac00-\ud7ff\uf900-\ufaff]')
       OR v_term !~ '[[:alnum:]]{2}|[^[:alnum:]][[:alnum:]]' THEN
      RAISE EXCEPTION 'shop_customer_directory: invalid arguments' USING ERRCODE = '22023';
    END IF;
    v_pattern := '%' || replace(replace(replace(v_term, '\', '\\'), '%', '\%'), '_', '\_') || '%';
  END IF;
  SELECT s.breaks, s.sizes INTO v_breaks, v_sizes FROM public.shop_ingot_steps(v_shop) s;
  -- A search with few hits in this shop (≤ 2,000) becomes their id list, so the page plan knows the real count; the
  -- trigram estimate alone (hundreds for a rare name) made it walk the shop's whole sort index (81 ms on the 50k
  -- seed). More hits: the index walk finds a page quickly. The probe is bounded (LIMIT) and the ids never leave.
  -- A 2-character term has no trigram: its probe walks this shop's members instead [3].
  IF v_pattern IS NOT NULL THEN
    IF char_length(v_term) < 3 THEN
      v_page := public.shop_search_hits_short(v_shop, v_pattern, p_member_id, 2001);
    ELSE
      v_page := public.shop_search_hits(v_shop, v_pattern, p_member_id, 2001);
    END IF;
    IF cardinality(v_page) <= 2000 THEN
      v_only := CASE WHEN p_only IS NULL THEN v_page
                     ELSE ARRAY(SELECT unnest(p_only) INTERSECT SELECT unnest(v_page)) END;
      v_pattern := NULL;
      v_member_id := NULL;
    END IF;
  END IF;
  IF p_segment = 'top' THEN
    v_top := ARRAY(SELECT t.membership_id FROM public.shop_top_spenders(v_shop, p_now) t);
  END IF;
  IF p_sort = 'recent' THEN
    IF p_after_num IS NOT NULL THEN
      v_after := timestamptz 'epoch' + p_after_num * interval '1 microsecond';
    END IF;
    v_page := ARRAY(
      SELECT r.id FROM public.shop_customer_rows(v_shop, p_now, p_month_start, p_segment, v_only, v_top, v_breaks,
                                                 v_sizes, v_pattern, v_member_id) r
      WHERE p_after_id IS NULL OR (r.recent_at, r.id) < (v_after, p_after_id)
      ORDER BY r.recent_at DESC, r.id DESC NULLS LAST
      LIMIT p_limit);
  ELSIF p_sort = 'joined' THEN
    IF p_after_num IS NOT NULL THEN
      v_after := timestamptz 'epoch' + p_after_num * interval '1 microsecond';
    END IF;
    v_page := ARRAY(
      SELECT r.id FROM public.shop_customer_rows(v_shop, p_now, p_month_start, p_segment, v_only, v_top, v_breaks,
                                                 v_sizes, v_pattern, v_member_id) r
      WHERE p_after_id IS NULL OR (r.joined_at, r.id) < (v_after, p_after_id)
      ORDER BY r.joined_at DESC NULLS LAST, r.id DESC NULLS LAST
      LIMIT p_limit);
  ELSE
    IF p_after_num IS NOT NULL AND p_after_num NOT BETWEEN 0 AND 2147483647 THEN
      RAISE EXCEPTION 'shop_customer_directory: invalid arguments' USING ERRCODE = '22023';
    END IF;
    v_page := ARRAY(
      SELECT r.id FROM public.shop_customer_rows(v_shop, p_now, p_month_start, p_segment, v_only, v_top, v_breaks,
                                                 v_sizes, v_pattern, v_member_id) r
      WHERE p_after_id IS NULL OR (r.purchase_count, r.id) < (p_after_num::integer, p_after_id)
      ORDER BY r.purchase_count DESC NULLS LAST, r.id DESC NULLS LAST
      LIMIT p_limit);
  END IF;
  RETURN QUERY
    SELECT m.id, m.user_id,
           CASE WHEN p.erased_at IS NULL THEN p.full_name END,
           CASE WHEN p.erased_at IS NULL THEN p.member_id END,
           p.erased_at IS NOT NULL, m.joined_at, m.left_at, m.purchase_count, m.last_visit_at, m.progress_gold,
           m.ingots_completed, m.tier::text,
           v_sizes[width_bucket(coalesce(m.ingot_started_at, m.joined_at), v_breaks) + 1],
           m.marketing_opt_in,
           (SELECT coalesce(sum(r.amount_pence), 0)::bigint FROM public.point_requests r
            WHERE r.membership_id = m.id AND r.status = 'approved' AND r.amount_pence IS NOT NULL
              AND NOT EXISTS (SELECT 1 FROM public.receipts rc
                              JOIN public.ledger_entries l ON l.receipt_id = rc.id AND l.type = 'reversal'
                              WHERE rc.request_id = r.id)),
           CASE p_sort
             WHEN 'recent' THEN (extract(epoch FROM coalesce(m.last_visit_at, m.joined_at)) * 1000000)::bigint
             WHEN 'joined' THEN (extract(epoch FROM m.joined_at) * 1000000)::bigint
             ELSE m.purchase_count::bigint
           END
    FROM unnest(v_page) WITH ORDINALITY AS pg(id, ord)
    JOIN public.memberships m ON m.id = pg.id
    JOIN public.customer_profiles p ON p.user_id = m.user_id
    ORDER BY pg.ord;
END;
$function$;--> statement-breakpoint

GRANT CREATE ON SCHEMA public TO moz_rls;--> statement-breakpoint
ALTER FUNCTION public.shop_search_hits_short(uuid, text, text, integer) OWNER TO moz_rls;--> statement-breakpoint
REVOKE CREATE ON SCHEMA public FROM moz_rls;
