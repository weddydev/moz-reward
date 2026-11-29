-- P2-03: "Top 10% by spend (rolling 90 days)" from a nightly snapshot (DECISIONS 29 Nov). Ranking a busy shop's 90
-- days of approved requests live costs 60–150 ms on the 50k seed (tests/scale/customers.scale.test.ts), over the
-- page budget of 100 ms, and grows with the shop's sales. The worker's `scheduled:top-spenders` (daily 03:30 UK)
-- writes each shop's ranked member ids; the directory and the tab counts read that snapshot while it is under 26
-- hours old and fall back to the live ranking otherwise (no snapshot yet, the worker down: correct, only slower;
-- the sweep's runtime alarm reports the late run). Members who left or were erased after the snapshot drop out on
-- read (segments hold active members only).
-- * top_spender_snapshots: membership ids only (no personal data); moz_app has no access at all; moz_rls reads it
--   inside the definers; moz_worker (BYPASSRLS) writes it. RLS forced, one SELECT policy for moz_rls.
-- * shop_top_spenders_live = 0040's ranking (unchanged); shop_top_spenders now reads the snapshot first (the
--   directory's top segment calls it). shop_customer_segment_counts gains `top_as_of` (the snapshot's time, or
--   p_now when live) and counts the snapshot's still-active members.
-- * shop_customer_directory: a name search first takes up to 2,001 of the shop's hits (shop_search_hits); ≤ 2,000
--   page through their ids (a rare name walked the whole sort index, 81 ms on the 50k seed). A name pattern needs 3
--   characters (DECISIONS 29 Nov: shorter ones can't use the trigram index and read every profile). Otherwise the
--   same checks and the same static statements.
-- contract: shop_customer_segment_counts is dropped and re-created only to add a column; 0040 has not been
-- released, and `SELECT *` callers read a superset.
SET lock_timeout = '5s';--> statement-breakpoint
CREATE TABLE "top_spender_snapshots" (
	"shop_id" uuid PRIMARY KEY NOT NULL,
	"as_of" timestamp with time zone NOT NULL,
	"membership_ids" uuid[] NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "top_spender_snapshots_ids_flat" CHECK (array_ndims("top_spender_snapshots"."membership_ids") IS NULL OR array_ndims("top_spender_snapshots"."membership_ids") = 1)
);
--> statement-breakpoint
ALTER TABLE "top_spender_snapshots" ADD CONSTRAINT "top_spender_snapshots_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE TRIGGER top_spender_snapshots_set_updated_at BEFORE UPDATE ON "top_spender_snapshots"
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
REVOKE ALL ON top_spender_snapshots FROM PUBLIC, moz_auth, moz_app;--> statement-breakpoint
REVOKE DELETE, TRUNCATE, REFERENCES, TRIGGER ON top_spender_snapshots FROM moz_worker;--> statement-breakpoint
GRANT SELECT (shop_id, as_of, membership_ids) ON top_spender_snapshots TO moz_rls;--> statement-breakpoint
ALTER TABLE top_spender_snapshots ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE top_spender_snapshots FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY top_spender_snapshots_rls_read ON top_spender_snapshots AS PERMISSIVE FOR SELECT TO moz_rls
  USING (true);--> statement-breakpoint

-- The live ranking (0040's shop_top_spenders, unchanged): the nightly job's source and the readers' fallback.
CREATE OR REPLACE FUNCTION public.shop_top_spenders_live(p_shop uuid, p_now timestamptz)
RETURNS TABLE (membership_id uuid)
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, public, pg_temp
SET plan_cache_mode = force_custom_plan AS $$
BEGIN
  RETURN QUERY
    WITH gross AS (
      SELECT r.membership_id AS id, sum(r.amount_pence) AS pence
      FROM public.point_requests r
      WHERE r.shop_id = p_shop AND r.status = 'approved' AND r.amount_pence IS NOT NULL
        AND r.decided_at > p_now - interval '2160 hours' AND r.decided_at <= p_now
      GROUP BY r.membership_id
    ), reversed AS (
      SELECT r.membership_id AS id, sum(r.amount_pence) AS pence
      FROM public.ledger_entries l
      JOIN public.receipts rc ON rc.id = l.receipt_id
      JOIN public.point_requests r ON r.id = rc.request_id
      WHERE l.shop_id = p_shop AND l.type = 'reversal'
        AND r.status = 'approved' AND r.amount_pence IS NOT NULL
        AND r.decided_at > p_now - interval '2160 hours' AND r.decided_at <= p_now
      GROUP BY r.membership_id
    ), gone AS (
      SELECT m.id FROM public.memberships m WHERE m.shop_id = p_shop AND m.left_at IS NOT NULL
      UNION
      SELECT m.id FROM public.customer_profiles e
      JOIN public.memberships m ON m.user_id = e.user_id AND m.shop_id = p_shop
      WHERE e.erased_at IS NOT NULL
    ), ranked AS (
      SELECT g.id, row_number() OVER (ORDER BY g.pence - coalesce(v.pence, 0) DESC, g.id) AS rn,
             count(*) OVER () AS n
      FROM gross g
      LEFT JOIN reversed v ON v.id = g.id
      WHERE g.pence - coalesce(v.pence, 0) > 0
        AND NOT EXISTS (SELECT 1 FROM gone WHERE gone.id = g.id)
    )
    SELECT ranked.id FROM ranked WHERE ranked.rn <= ceil(ranked.n / 10.0);
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.shop_top_spenders_live(uuid, timestamptz) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.shop_top_spenders_live(uuid, timestamptz) TO moz_worker;--> statement-breakpoint

-- The shop's top set: the snapshot taken in the 26 hours up to p_now, else the live ranking (as of p_now).
CREATE OR REPLACE FUNCTION public.shop_top_set(p_shop uuid, p_now timestamptz)
RETURNS TABLE (ids uuid[], as_of timestamptz)
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  RETURN QUERY
    SELECT s.membership_ids, s.as_of FROM public.top_spender_snapshots s
    WHERE s.shop_id = p_shop AND s.as_of <= p_now AND s.as_of > p_now - interval '26 hours';
  IF NOT FOUND THEN
    RETURN QUERY
      SELECT ARRAY(SELECT t.membership_id FROM public.shop_top_spenders_live(p_shop, p_now) t), p_now;
  END IF;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.shop_top_set(uuid, timestamptz) FROM PUBLIC;--> statement-breakpoint

-- shop_customer_directory's top segment (0040) calls this; its rows filter keeps active members only.
CREATE OR REPLACE FUNCTION public.shop_top_spenders(p_shop uuid, p_now timestamptz)
RETURNS TABLE (membership_id uuid)
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  RETURN QUERY SELECT unnest(s.ids) FROM public.shop_top_set(p_shop, p_now) s;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.shop_top_spenders(uuid, timestamptz) FROM PUBLIC;--> statement-breakpoint

-- Up to p_cap of the shop's members matching a name search (escaped ILIKE, or the member ID exactly), erased members
-- never. Index nested loops only, so the trigram scan stops once p_cap members of this shop are found (a hash join
-- read all 11k "khan" profiles of the platform first: 22 ms → 12 ms on the 50k seed).
CREATE OR REPLACE FUNCTION public.shop_search_hits(p_shop uuid, p_pattern text, p_member_id text, p_cap integer)
RETURNS uuid[]
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, public, pg_temp
SET plan_cache_mode = force_custom_plan SET enable_hashjoin = off SET enable_mergejoin = off
SET enable_seqscan = off AS $$
BEGIN
  -- PL/pgSQL with custom plans: the pattern is a constant when planned, so the trigram index applies (as a SQL
  -- function with SET clauses it was planned with a parameter and read every profile: 75 ms on the 50k seed).
  -- No sequential scan: every pattern has 3 characters, so the trigram index can serve it; on some statistics the
  -- planner still preferred reading all profiles of the platform (45 ms for one rare name).
  RETURN ARRAY(SELECT m.id FROM public.customer_profiles p
               JOIN public.memberships m ON m.user_id = p.user_id AND m.shop_id = p_shop
               WHERE p.erased_at IS NULL AND (p.full_name ILIKE p_pattern ESCAPE '\' OR p.member_id = p_member_id)
               LIMIT p_cap);
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.shop_search_hits(uuid, text, text, integer) FROM PUBLIC;--> statement-breakpoint

-- The directory (0040) with two changes: a name pattern under 5 characters (`%` + 3 + `%`, DECISIONS 29 Nov) is
-- refused, and a name search with ≤ 2,000 hits in the shop pages through their ids.
CREATE OR REPLACE FUNCTION public.shop_customer_directory(
  p_now timestamptz, p_month_start timestamptz, p_segment text, p_sort text,
  p_name_pattern text, p_member_id text, p_only uuid[], p_after_num bigint, p_after_id uuid, p_limit integer)
RETURNS TABLE (membership_id uuid, member_user_id uuid, full_name text, member_id text, erased boolean,
  joined_at timestamptz, left_at timestamptz, visits integer, last_visit_at timestamptz, progress_gold integer,
  ingots_completed integer, tier text, ingot_size integer, marketing_opt_in boolean, total_spend_pence bigint,
  sort_num bigint)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
SET plan_cache_mode = force_custom_plan AS $$
DECLARE
  v_shop uuid := public.app_shop_id();
  v_top uuid[];
  v_breaks timestamptz[];
  v_sizes integer[];
  v_after timestamptz;
  v_page uuid[];
  v_only uuid[] := p_only;
  v_pattern text := p_name_pattern;
  v_member_id text := p_member_id;
BEGIN
  IF public.app_scope() IS DISTINCT FROM 'shop' OR public.app_shop_role() IS NULL THEN
    RAISE EXCEPTION 'shop_customer_directory: not on this shop''s team' USING ERRCODE = '42501';
  END IF;
  IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 50
     OR p_now IS NULL OR p_month_start IS NULL OR p_month_start > p_now
     OR p_segment IS NULL OR p_segment NOT IN ('all', 'lapsed', 'close', 'top', 'new')
     OR p_sort IS NULL OR p_sort NOT IN ('recent', 'joined', 'visits')
     OR char_length(p_name_pattern) NOT BETWEEN 5 AND 170
     OR (p_member_id IS NOT NULL AND p_member_id !~ '^[2-9A-HJKMNP-TV-Z]{6}$')
     OR (p_member_id IS NOT NULL AND p_name_pattern IS NULL)
     OR cardinality(p_only) > 10
     OR (p_after_num IS NULL) <> (p_after_id IS NULL) THEN
    RAISE EXCEPTION 'shop_customer_directory: invalid arguments' USING ERRCODE = '22023';
  END IF;
  SELECT s.breaks, s.sizes INTO v_breaks, v_sizes FROM public.shop_ingot_steps(v_shop) s;
  -- A search with few hits in this shop (≤ 2,000) becomes their id list, so the page plan knows the real count; the
  -- trigram estimate alone (hundreds for a rare name) made it walk the shop's whole sort index (81 ms on the 50k
  -- seed). More hits: the index walk finds a page quickly. The probe is bounded (LIMIT) and the ids never leave.
  IF p_name_pattern IS NOT NULL THEN
    v_page := public.shop_search_hits(v_shop, p_name_pattern, p_member_id, 2001);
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
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.shop_customer_directory(timestamptz, timestamptz, text, text, text, text, uuid[], bigint, uuid, integer) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.shop_customer_directory(timestamptz, timestamptz, text, text, text, text, uuid[], bigint, uuid, integer) TO moz_app;--> statement-breakpoint

DROP FUNCTION public.shop_customer_segment_counts(timestamptz, timestamptz);--> statement-breakpoint
CREATE FUNCTION public.shop_customer_segment_counts(p_now timestamptz, p_month_start timestamptz)
RETURNS TABLE (all_members bigint, lapsed bigint, close_to_reward bigint, top_spenders bigint,
  new_this_month bigint, top_as_of timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
SET plan_cache_mode = force_custom_plan AS $$
DECLARE
  v_shop uuid := public.app_shop_id();
  v_breaks timestamptz[];
  v_sizes integer[];
  v_top uuid[];
  v_as_of timestamptz;
BEGIN
  IF public.app_scope() IS DISTINCT FROM 'shop' OR public.app_shop_role() IS NULL THEN
    RAISE EXCEPTION 'shop_customer_segment_counts: not on this shop''s team' USING ERRCODE = '42501';
  END IF;
  IF p_now IS NULL OR p_month_start IS NULL OR p_month_start > p_now THEN
    RAISE EXCEPTION 'shop_customer_segment_counts: invalid arguments' USING ERRCODE = '22023';
  END IF;
  SELECT s.breaks, s.sizes INTO v_breaks, v_sizes FROM public.shop_ingot_steps(v_shop) s;
  SELECT t.ids, t.as_of INTO v_top, v_as_of FROM public.shop_top_set(v_shop, p_now) t;
  RETURN QUERY
    WITH base AS (
      -- Erased members through a hash anti-join on the tiny partial index (one probe per row, not a subplan).
      SELECT m.left_at IS NULL AND e.user_id IS NULL AS active,
             coalesce(m.last_visit_at, m.joined_at) AS recent_at, m.joined_at, m.progress_gold,
             v_sizes[width_bucket(coalesce(m.ingot_started_at, m.joined_at), v_breaks) + 1] AS ingot_size
      FROM public.memberships m
      LEFT JOIN public.customer_profiles e ON e.user_id = m.user_id AND e.erased_at IS NOT NULL
      WHERE m.shop_id = v_shop
    )
    SELECT count(*),
           count(*) FILTER (WHERE b.active AND b.recent_at <= p_now - interval '720 hours'),
           count(*) FILTER (WHERE b.active AND b.progress_gold * 4 >= 3 * b.ingot_size),
           -- The snapshot's members still active now (the same rule as the directory's top segment).
           (SELECT count(*) FROM unnest(v_top) AS t(id)
            JOIN public.memberships m ON m.id = t.id AND m.shop_id = v_shop AND m.left_at IS NULL
            WHERE NOT EXISTS (SELECT 1 FROM public.customer_profiles e
                              WHERE e.user_id = m.user_id AND e.erased_at IS NOT NULL)),
           count(*) FILTER (WHERE b.active AND b.joined_at >= p_month_start),
           v_as_of
    FROM base b;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.shop_customer_segment_counts(timestamptz, timestamptz) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.shop_customer_segment_counts(timestamptz, timestamptz) TO moz_app;--> statement-breakpoint

GRANT CREATE ON SCHEMA public TO moz_rls;--> statement-breakpoint
ALTER FUNCTION public.shop_top_spenders_live(uuid, timestamptz) OWNER TO moz_rls;--> statement-breakpoint
ALTER FUNCTION public.shop_top_set(uuid, timestamptz) OWNER TO moz_rls;--> statement-breakpoint
ALTER FUNCTION public.shop_search_hits(uuid, text, text, integer) OWNER TO moz_rls;--> statement-breakpoint
ALTER FUNCTION public.shop_customer_segment_counts(timestamptz, timestamptz) OWNER TO moz_rls;--> statement-breakpoint
REVOKE CREATE ON SCHEMA public FROM moz_rls;
