-- P2-07 Analytics (PRODUCT §14; DECISIONS 1 Dec "P2-07 analytics"): repeat visitors for the shop team. Read under
-- moz_app's RLS, 90 days of a busy shop's visits cost ~150 ms on the 50k seed (tests/scale/analytics.scale.test.ts):
-- each of ~22k ledger rows pays the three read policies, then one probe per member. The same statement as the
-- policy-free `moz_rls` owner takes ~60 ms. Same wall as the Customers definers (0040, 0041):
-- * the caller must be in a shop scope on that shop's live team (`app_shop_role()`, owner or staff); the shop is
--   the session's (`app_shop_id()`), never a parameter;
-- * the period is checked: both ends set, `p_to` after `p_from`, at most 92 days (90 UK days across a clock change);
-- * it returns counts only, per UK day and for the period (`day IS NULL`), never a membership id or anything
--   personal.
-- A member is "returning" on a day when they had visited before that day's last visit (an earn before the period,
-- on an earlier day of it, or twice that day); for the period, when they visited before it or more than once in it.
-- * moz_rls (the definer's owner) reads ledger_entries through column grants only (0040: receipt_id, type,
--   shop_id); this adds membership_id and created_at, which the counts need. No points, refs or amounts.
SET lock_timeout = '5s';--> statement-breakpoint
GRANT SELECT (membership_id, created_at) ON ledger_entries TO moz_rls;--> statement-breakpoint
CREATE FUNCTION public.shop_repeat_visitors(p_from timestamptz, p_to timestamptz)
RETURNS TABLE (day text, visitors integer, returning_visitors integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
SET plan_cache_mode = force_custom_plan AS $$
#variable_conflict use_column
DECLARE
  v_shop uuid := public.app_shop_id();
BEGIN
  IF public.app_scope() IS DISTINCT FROM 'shop' OR public.app_shop_role() IS NULL THEN
    RAISE EXCEPTION 'shop_repeat_visitors: not on this shop''s team' USING ERRCODE = '42501';
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_to <= p_from OR p_to - p_from > interval '92 days' THEN
    RAISE EXCEPTION 'shop_repeat_visitors: invalid arguments' USING ERRCODE = '22023';
  END IF;
  RETURN QUERY
  WITH d AS (
    SELECT e.membership_id, to_char(e.created_at AT TIME ZONE 'Europe/London', 'YYYY-MM-DD') AS d_day,
           count(*) AS n, min(e.created_at) AS first_at
      FROM public.ledger_entries e
     WHERE e.shop_id = v_shop AND e.type = 'earn' AND e.created_at >= p_from AND e.created_at < p_to
     GROUP BY 1, 2
  ), m AS (
    SELECT d.membership_id, min(d.first_at) AS first_in_range, sum(d.n) AS n_range,
           EXISTS (SELECT 1 FROM public.ledger_entries p
                    WHERE p.membership_id = d.membership_id AND p.shop_id = v_shop
                      AND p.type = 'earn' AND p.created_at < p_from) AS prior
      FROM d GROUP BY d.membership_id
  )
  SELECT d.d_day, count(*)::integer,
         (count(*) FILTER (WHERE m.prior OR d.n > 1 OR d.first_at > m.first_in_range))::integer
    FROM d JOIN m ON m.membership_id = d.membership_id
   GROUP BY d.d_day
  UNION ALL
  SELECT NULL::text, count(*)::integer, (count(*) FILTER (WHERE m.prior OR m.n_range > 1))::integer FROM m;
END;
$$;--> statement-breakpoint
GRANT CREATE ON SCHEMA public TO moz_rls;--> statement-breakpoint
ALTER FUNCTION public.shop_repeat_visitors(timestamptz, timestamptz) OWNER TO moz_rls;--> statement-breakpoint
REVOKE CREATE ON SCHEMA public FROM moz_rls;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.shop_repeat_visitors(timestamptz, timestamptz) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.shop_repeat_visitors(timestamptz, timestamptz) TO moz_app;
