ALTER TABLE "users" ADD COLUMN "last_sign_in_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "inactive_flagged_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "fraud_flags" ADD COLUMN "closed_at" timestamp with time zone;--> statement-breakpoint
-- P2-13 step F: the retention purge (COMPLIANCE §2.6; plan docs/phases/P2-13-plan.md §7). The daily job
-- `scheduled:retention` runs as moz_worker (BYPASSRLS) in keyset batches; this migration gives it exactly the
-- rights each rule needs and a guard on every table whose DELETE (or UPDATE) right it gains here or uses for the
-- purge: the worker removes a row only once it is past its period [20]. Cascades (a shop or user deleted by their
-- owner's routine) run as the table owner and are not affected. The ledger, receipts and rewards are never touched.
SET lock_timeout = '5s';--> statement-breakpoint

-- ── C-103: a fraud flag's closing time, kept by the trigger (never by the caller). Flags closed before today get
-- today: they are kept 24 months from now (the conservative choice; no earlier closing time was recorded).
UPDATE fraud_flags SET closed_at = now() WHERE status <> 'open' AND closed_at IS NULL;--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.fraud_flags_closed_at() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF NEW.status = 'open' THEN
    NEW.closed_at := NULL;
  ELSIF TG_OP = 'INSERT' OR OLD.status = 'open' THEN
    NEW.closed_at := now();
  ELSE
    NEW.closed_at := OLD.closed_at;
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER fraud_flags_closed_at BEFORE INSERT OR UPDATE ON fraud_flags
  FOR EACH ROW EXECUTE FUNCTION public.fraud_flags_closed_at();--> statement-breakpoint

-- ── Inactive accounts: the latest session start, kept by a trigger on `sessions` (every sign-in path: email link,
-- Google, passkey, password + 2FA), which also clears the inactivity flag. It runs as the role that inserts the
-- session (moz_auth: table UPDATE on users, policy users_auth). Backfilled from the sessions kept so far (none were
-- purged before this migration).
UPDATE users u SET last_sign_in_at = s.latest
  FROM (SELECT user_id, max(created_at) AS latest FROM sessions GROUP BY user_id) s
 WHERE s.user_id = u.id;--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.sessions_mark_sign_in() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  UPDATE public.users u SET last_sign_in_at = NEW.created_at, inactive_flagged_at = NULL
   WHERE u.id = NEW.user_id AND (u.last_sign_in_at IS NULL OR u.last_sign_in_at < NEW.created_at
                                 OR u.inactive_flagged_at IS NOT NULL);
  RETURN NULL;
END;
$$;--> statement-breakpoint
CREATE TRIGGER sessions_mark_sign_in AFTER INSERT ON sessions
  FOR EACH ROW EXECUTE FUNCTION public.sessions_mark_sign_in();--> statement-breakpoint

-- ── What the worker may now read, null or delete.
GRANT SELECT (id, expires_at), DELETE ON verifications TO moz_worker;--> statement-breakpoint
GRANT SELECT (expires_at, created_at, ip_address, user_agent), UPDATE (ip_address, user_agent) ON sessions TO moz_worker;--> statement-breakpoint
GRANT DELETE ON phone_reveals TO moz_worker;--> statement-breakpoint
GRANT DELETE ON fraud_flags TO moz_worker;--> statement-breakpoint
GRANT DELETE ON data_requests TO moz_worker;--> statement-breakpoint

-- ── The purge guard [20]: the worker deletes a row only past its period (the job's own condition, repeated here so
-- a bug or a stolen worker credential can't remove what the schedule keeps). Other roles are unaffected (their own
-- grants and guards apply; the worker held DELETE on point_requests, points_expiry_warnings, applications and
-- application_notes before this, used by nothing but this purge).
CREATE OR REPLACE FUNCTION public.retention_delete_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  due boolean;
BEGIN
  IF current_user <> 'moz_worker' THEN
    RETURN OLD;
  END IF;
  IF TG_TABLE_NAME = 'verifications' THEN
    due := OLD.expires_at < now() - interval '24 hours';
  ELSIF TG_TABLE_NAME = 'phone_reveals' THEN
    due := OLD.revealed_at < now() - interval '12 months';
  ELSIF TG_TABLE_NAME = 'fraud_flags' THEN
    due := OLD.status <> 'open' AND OLD.closed_at < now() - interval '24 months';
  ELSIF TG_TABLE_NAME = 'point_requests' THEN
    due := OLD.status IN ('rejected', 'expired', 'cancelled') AND OLD.decided_at < now() - interval '24 months';
  ELSIF TG_TABLE_NAME = 'points_expiry_warnings' THEN
    due := OLD.sent_at < now() - interval '24 months';
  ELSIF TG_TABLE_NAME = 'applications' THEN
    due := OLD.status = 'rejected' AND OLD.reviewed_at < now() - interval '12 months';
  ELSIF TG_TABLE_NAME = 'application_notes' THEN
    due := EXISTS (SELECT 1 FROM public.applications a WHERE a.id = OLD.application_id
                    AND a.status = 'rejected' AND a.reviewed_at < now() - interval '12 months');
  ELSIF TG_TABLE_NAME = 'data_requests' THEN
    due := OLD.status <> 'pending' AND coalesce(OLD.finished_at, OLD.updated_at) < now() - interval '24 months'
           AND (OLD.file_key IS NULL OR OLD.swept_at IS NOT NULL);
  ELSE
    due := false;
  END IF;
  IF due IS NOT TRUE THEN
    RAISE EXCEPTION 'retention: % row is not past its retention period', TG_TABLE_NAME
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN OLD;
END;
$$;--> statement-breakpoint
CREATE TRIGGER verifications_retention_guard BEFORE DELETE ON verifications
  FOR EACH ROW EXECUTE FUNCTION public.retention_delete_guard();--> statement-breakpoint
CREATE TRIGGER phone_reveals_retention_guard BEFORE DELETE ON phone_reveals
  FOR EACH ROW EXECUTE FUNCTION public.retention_delete_guard();--> statement-breakpoint
CREATE TRIGGER fraud_flags_retention_guard BEFORE DELETE ON fraud_flags
  FOR EACH ROW EXECUTE FUNCTION public.retention_delete_guard();--> statement-breakpoint
CREATE TRIGGER point_requests_retention_guard BEFORE DELETE ON point_requests
  FOR EACH ROW EXECUTE FUNCTION public.retention_delete_guard();--> statement-breakpoint
CREATE TRIGGER points_expiry_warnings_retention_guard BEFORE DELETE ON points_expiry_warnings
  FOR EACH ROW EXECUTE FUNCTION public.retention_delete_guard();--> statement-breakpoint
CREATE TRIGGER applications_retention_guard BEFORE DELETE ON applications
  FOR EACH ROW EXECUTE FUNCTION public.retention_delete_guard();--> statement-breakpoint
CREATE TRIGGER application_notes_retention_guard BEFORE DELETE ON application_notes
  FOR EACH ROW EXECUTE FUNCTION public.retention_delete_guard();--> statement-breakpoint
CREATE TRIGGER data_requests_retention_guard BEFORE DELETE ON data_requests
  FOR EACH ROW EXECUTE FUNCTION public.retention_delete_guard();--> statement-breakpoint

-- Device signals [18]: the worker only clears a session's IP address and user agent, only 90 days after it began.
CREATE OR REPLACE FUNCTION public.sessions_signals_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF current_user = 'moz_worker' AND (NEW.ip_address IS NOT NULL OR NEW.user_agent IS NOT NULL
                                      OR OLD.created_at >= now() - interval '90 days') THEN
    RAISE EXCEPTION 'retention: a session''s device signals are cleared only after 90 days'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER sessions_signals_guard BEFORE UPDATE ON sessions
  FOR EACH ROW EXECUTE FUNCTION public.sessions_signals_guard();--> statement-breakpoint

-- contract: the only DROP TABLE is inside the retention definer below: it drops notifications months past their 12-month retention (data removal by design), never a table the code still reads.
-- ── C-90: notifications older than 12 months go by whole monthly partitions [19]. Found through pg_inherits and
-- their bounds, never by name; only a whole calendar month whose upper bound is on or before the first of the
-- month 12 months ago; never a DEFAULT partition; at most p_max per call. SECURITY DEFINER because only the owner
-- (moz_partitions) may drop a partition; no table-name input; pinned search_path and time zone; worker only.
CREATE OR REPLACE FUNCTION public.drop_expired_notifications_partitions(p_max integer) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
SET lock_timeout = '5s'
SET "TimeZone" = 'UTC'
AS $$
DECLARE
  floor_at timestamptz := date_trunc('month', now() - interval '12 months');
  r record;
  dropped integer := 0;
BEGIN
  IF p_max IS NULL OR p_max < 1 OR p_max > 24 THEN
    RAISE EXCEPTION 'drop_expired_notifications_partitions: max must be 1..24, got %', p_max;
  END IF;
  FOR r IN
    SELECT b.part, b.lower_at, b.upper_at FROM (
      SELECT c.oid::regclass AS part,
             (regexp_match(pg_get_expr(c.relpartbound, c.oid), '^FOR VALUES FROM \(''([^'']+)''\) TO \(''([^'']+)''\)$'))[1]::timestamptz AS lower_at,
             (regexp_match(pg_get_expr(c.relpartbound, c.oid), '^FOR VALUES FROM \(''([^'']+)''\) TO \(''([^'']+)''\)$'))[2]::timestamptz AS upper_at
        FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid
       WHERE i.inhparent = 'public.notifications'::regclass
    ) b
    WHERE b.upper_at IS NOT NULL AND b.upper_at <= floor_at
      AND b.lower_at = date_trunc('month', b.lower_at) AND b.upper_at = b.lower_at + interval '1 month'
    ORDER BY b.upper_at
    LIMIT p_max
  LOOP
    EXECUTE format('DROP TABLE %s', r.part);
    dropped := dropped + 1;
  END LOOP;
  RETURN dropped;
END;
$$;--> statement-breakpoint
-- moz_partitions keeps CREATE on public (0027: it creates the partitions); granted again for the owner change (KI-120).
GRANT CREATE ON SCHEMA public TO moz_partitions;--> statement-breakpoint
ALTER FUNCTION public.drop_expired_notifications_partitions(integer) OWNER TO moz_partitions;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.drop_expired_notifications_partitions(integer) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.drop_expired_notifications_partitions(integer) TO moz_worker;
