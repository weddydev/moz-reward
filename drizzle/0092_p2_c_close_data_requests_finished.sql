-- P2-C close fix batch (P2-13 security review 1, data_requests half): data_requests_guard (0072's body plus one step)
-- sets finished_at to now() when a request leaves `pending`, whatever the writer sent. Every app write already sends
-- now(); a finished request's time was already fixed (0072).
-- contract: none needed (the replaced trigger function refuses nothing new; it overwrites one column on one change).
SET lock_timeout = '5s';--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.data_requests_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    -- The due date is the rule's, never the caller's: one calendar month later in UTC (31 Jan → 28/29 Feb).
    NEW.due_at := ((NEW.requested_at AT TIME ZONE 'UTC') + interval '1 month') AT TIME ZONE 'UTC';
    IF current_user = 'moz_app' AND (
         NEW.status <> 'pending' OR NEW.requested_at <> now() OR NEW.finished_at IS NOT NULL
         OR NEW.file_key IS NOT NULL OR NEW.link_token_hash IS NOT NULL OR NEW.link_expires_at IS NOT NULL
         OR NEW.download_count <> 0 OR NEW.swept_at IS NOT NULL OR NEW.failure IS NOT NULL
         OR NEW.created_at <> now() OR NEW.updated_at <> now()) THEN
      RAISE EXCEPTION 'data_requests: a request may not set server-owned columns'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
  END IF;
  -- Who asked, about whom, what and when never change; neither does a finished request's outcome.
  IF NEW.id <> OLD.id OR NEW.user_id <> OLD.user_id OR NEW.kind <> OLD.kind OR NEW.source <> OLD.source
     OR NEW.requested_by IS DISTINCT FROM OLD.requested_by OR NEW.requested_at <> OLD.requested_at
     OR NEW.due_at <> OLD.due_at OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'data_requests: a request''s identity is fixed' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- P2-C close (P2-13 security review 1): the finishing time is the database's, so a backdated one can't make a
  -- request purgeable (retention rule `dataRequests`) or its file and link end early.
  IF OLD.status = 'pending' AND NEW.status <> 'pending' THEN
    NEW.finished_at := now();
  END IF;
  IF OLD.status <> 'pending' AND (NEW.status <> OLD.status
       OR NEW.finished_at IS DISTINCT FROM OLD.finished_at
       OR (NEW.file_key IS NOT NULL AND NEW.file_key IS DISTINCT FROM OLD.file_key)) THEN
    RAISE EXCEPTION 'data_requests: a finished request only loses its file, gets a new link or counts a download'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- The emailed link (minted by the mail job, so a retried mail gets a fresh one) never outlives the file's week.
  IF NEW.link_expires_at IS NOT NULL AND NEW.link_expires_at > NEW.finished_at + interval '7 days' THEN
    RAISE EXCEPTION 'data_requests: the link ends with the file, 7 days after it was ready'
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.download_count < OLD.download_count THEN
    RAISE EXCEPTION 'data_requests: downloads only count up' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
