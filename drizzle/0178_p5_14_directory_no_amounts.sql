-- P5-14 (follow-up 506b): the Customers list can tell "no amount was ever recorded" from "nothing spent".
-- shop_customer_directory answers NULL as total_spend_pence when none of the member's approved visits has an amount
-- (the list shows "—", like the profile); 0 stays for a member whose every amount was reversed. The rest of the body is
-- 0138's. Same signature, owner, settings and grants (CREATE OR REPLACE keeps them); no table is locked.
-- contract: none needed (the release still running reads Number(null) = 0 and shows £0.00 as before).
SET lock_timeout = '5s';--> statement-breakpoint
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
           (SELECT CASE WHEN count(*) > 0 THEN coalesce(sum(a.amount_pence) FILTER (WHERE NOT a.reversed), 0) END::bigint
            FROM (SELECT r.amount_pence,
                         EXISTS (SELECT 1 FROM public.receipts rc
                                 JOIN public.ledger_entries l ON l.receipt_id = rc.id AND l.type = 'reversal'
                                 WHERE rc.request_id = r.id) AS reversed
                  FROM public.point_requests r
                  WHERE r.membership_id = m.id AND r.status = 'approved' AND r.amount_pence IS NOT NULL) a),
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
$function$;
