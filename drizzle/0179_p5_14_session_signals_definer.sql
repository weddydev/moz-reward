-- P5-14 (P2-13 review LOW 4): the worker needn't read sessions' IP addresses and user agents to clear them after 90 days
-- (COMPLIANCE §2.6). clear_session_signals does it: a limit in, a count out.
-- * Owner moz_data_request (NOLOGIN): it already reads these two columns for the DSAR export, never the token. New for
--   it: SELECT (id), UPDATE (ip_address, user_agent), and a policy that reaches only sessions begun over 90 days ago
--   and lets them only become empty (what sessions_signals_guard, 0076, asks of the worker).
-- * Revoking 0076's SELECT and UPDATE on the two columns from moz_worker comes one release later: the release still
--   running clears them with its own statement (FOLLOWUPS).
-- contract: none needed (one function, one policy and column grants are added; nothing is taken away).
SET lock_timeout = '5s';--> statement-breakpoint
GRANT SELECT (id), UPDATE (ip_address, user_agent) ON sessions TO moz_data_request;--> statement-breakpoint
CREATE POLICY sessions_signals_clear ON sessions AS PERMISSIVE FOR UPDATE TO moz_data_request
  USING (created_at < now() - interval '90 days')
  WITH CHECK (ip_address IS NULL AND user_agent IS NULL);--> statement-breakpoint
CREATE FUNCTION public.clear_session_signals(p_limit integer) RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_cleared integer;
BEGIN
  IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 10000 THEN
    RAISE EXCEPTION 'clear_session_signals: limit must be 1..10000' USING ERRCODE = '22023';
  END IF;
  UPDATE public.sessions t SET ip_address = NULL, user_agent = NULL
    FROM (SELECT s.id FROM public.sessions s
           WHERE (s.ip_address IS NOT NULL OR s.user_agent IS NOT NULL) AND s.created_at < now() - interval '90 days'
           ORDER BY s.created_at LIMIT p_limit) d
   WHERE t.id = d.id;
  GET DIAGNOSTICS v_cleared = ROW_COUNT;
  RETURN v_cleared;
END;
$$;--> statement-breakpoint
GRANT CREATE ON SCHEMA public TO moz_data_request;--> statement-breakpoint
ALTER FUNCTION public.clear_session_signals(integer) OWNER TO moz_data_request;--> statement-breakpoint
REVOKE CREATE ON SCHEMA public FROM moz_data_request;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.clear_session_signals(integer) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.clear_session_signals(integer) TO moz_worker;
