-- P5-14 (P5-A close QA, 17 Dec): device_signal_upsert never moves last_seen_at back. now() is the transaction's start, so
-- of two overlapping approvals by one person the one that began first can write last, with an earlier time than the row's
-- first_seen_at: the device_signals_shape check then refused it and that signal was lost (the approval itself went
-- through). Both writes now keep the later of the stored and the new time.
-- * 0127's body word for word but for the two greatest(); CREATE OR REPLACE keeps its owner (moz_rls) and that no
--   role may call it directly, and the signature is the same, so the release still running reaches it as before.
-- * No existing row is read or changed, and no table is locked.
-- contract: none needed (the replaced function refuses nothing new).
SET lock_timeout = '5s';--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.device_signal_upsert(p_user uuid, p_fp bytea, p_ip bytea, p_browser text,
  p_scope device_signal_scope, p_source device_signal_source) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  day_start timestamptz := ((now() AT TIME ZONE 'Europe/London')::date::timestamp AT TIME ZONE 'Europe/London');
  touched integer;
BEGIN
  IF p_user IS NULL OR p_browser IS NULL OR p_scope IS NULL OR p_source IS NULL
     OR (p_fp IS NOT NULL AND octet_length(p_fp) <> 32)
     OR (p_ip IS NOT NULL AND octet_length(p_ip) <> 32)
     OR char_length(p_browser) > 20
     OR p_browser NOT IN ('Chrome', 'Safari', 'Firefox', 'Edge', 'Opera', 'Samsung Internet', 'Other') THEN
    RAISE EXCEPTION 'device_signals: a signal is a user, 32-byte hashes or none, a known browser family, a scope and a source'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('device_signals:' || p_user::text, 0));
  UPDATE public.device_signals s SET last_seen_at = greatest(s.last_seen_at, now())
   WHERE s.user_id = p_user AND s.browser = p_browser AND s.fp_hash IS NOT DISTINCT FROM p_fp
     AND s.ip_hash IS NOT DISTINCT FROM p_ip AND s.scope_kind = p_scope AND s.source = p_source;
  GET DIAGNOSTICS touched = ROW_COUNT;
  IF touched > 0 THEN
    RETURN true;
  END IF;
  IF (SELECT count(*) FROM public.device_signals s WHERE s.user_id = p_user AND s.first_seen_at >= day_start) >= 50 THEN
    RETURN false;
  END IF;
  INSERT INTO public.device_signals (id, user_id, fp_hash, ip_hash, browser, scope_kind, source)
  VALUES (gen_random_uuid(), p_user, p_fp, p_ip, p_browser, p_scope, p_source)
  ON CONFLICT ON CONSTRAINT device_signals_key_uq DO UPDATE
    SET last_seen_at = greatest(device_signals.last_seen_at, now());
  RETURN true;
END;
$$;
