-- Staging Sentry MOZREWARDS-E (27 Nov): the `fraud:award-check` job (P1-12) threw "the worker process has no
-- "auth" database pool": the same-device comparison read `sessions` through an auth scope, and the worker holds
-- only its app and system pools (P0-20). The worker needs a count only (COMPLIANCE §2.8: fraud and security only,
-- no IP or user agent leaves the database), so it gets this function rather than an auth pool or raw session
-- rows. moz_worker's table-wide grants still reach `sessions` today (0009): narrowing them is CARRIED C-125.
-- Same walls as the other helpers: owned by moz_rls (NOLOGIN owner of every SECURITY DEFINER helper, which
-- reads sessions through 0011's `sessions_rls_read`), EXECUTE for moz_worker only, the lookback fixed here (30 days, the TS constant
-- DEVICE_LOOKBACK_DAYS; fraud-award-check.test.ts pins both), so a caller can't widen it. NULL IP or user agent
-- never matches (NULL = NULL is not true); the same user twice counts 0.
-- contract: none needed (new function only; no table, column or grant on a table changes).
SET lock_timeout = '5s';--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.shared_device_sessions(p_user_a uuid, p_user_b uuid)
RETURNS integer
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT count(*)::integer
  FROM public.sessions a
  JOIN public.sessions b ON b.ip_address = a.ip_address AND b.user_agent = a.user_agent
  WHERE p_user_a <> p_user_b
    AND a.user_id = p_user_a
    AND b.user_id = p_user_b
    AND a.updated_at >= now() - make_interval(days => 30)
    AND b.updated_at >= now() - make_interval(days => 30);
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.shared_device_sessions(uuid, uuid) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.shared_device_sessions(uuid, uuid) TO moz_worker;--> statement-breakpoint
GRANT CREATE ON SCHEMA public TO moz_rls;--> statement-breakpoint
ALTER FUNCTION public.shared_device_sessions(uuid, uuid) OWNER TO moz_rls;--> statement-breakpoint
REVOKE CREATE ON SCHEMA public FROM moz_rls;
