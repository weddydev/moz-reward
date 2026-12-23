-- P5-14 (P5-01 task security review LOW 1): a customer who confirms their own deletion while an admin's (or the retention
-- job's) deletion request is open joins that request (one open request per person and kind). The confirm is now recorded
-- on it, so what follows a customer's own request follows this one too: no sign-in while it is pending, and the hourly
-- backstop erases it if the queued job is lost.
-- * data_requests.self_confirmed_at: when the customer confirmed a request somebody else opened. NULL on every other
--   request, the customer's own (source 'self') included. The request stays the admin's: source, requester, dates and
--   the due-date alert don't change, and "Erase now" works as before.
-- * customer_deletion_start: 0139's body plus two steps: it locks such a request before the account (customer_erase's
--   order, so the two can't wait for each other), and records the confirm. Owner and grants are kept.
-- * data_requests_guard: 0094's body plus the column: refused on every insert, whatever the role; on an update written only by
--   customer_deletion_start's owner, once, while the deletion is pending, at now().
-- * moz_deletion_start may write that column on the caller's own pending deletion request only. moz_auth reads the
--   requests a customer confirmed as well as the ones they opened.
-- * Existing rows: a nullable column without a default (no rewrite; every row reads NULL, its state unchanged). A confirm
--   given before this migration isn't guessed: its job was queued then, and the due-date alert still covers it.
-- * The release still running names its columns and filters on source 'self' itself, so it reads and writes as before.
-- * Locks: ACCESS EXCLUSIVE on data_requests for the catalogue change only, under the lock timeout.
-- contract: none needed (a new column, wider reads for two roles; nothing accepted before is refused).
SET lock_timeout = '5s';--> statement-breakpoint
ALTER TABLE "data_requests" ADD COLUMN "self_confirmed_at" timestamp with time zone;--> statement-breakpoint
GRANT SELECT (self_confirmed_at), UPDATE (self_confirmed_at) ON data_requests TO moz_deletion_start;--> statement-breakpoint
CREATE POLICY data_requests_deletion_start_confirm ON data_requests AS PERMISSIVE FOR UPDATE TO moz_deletion_start
  USING (user_id = public.app_user_id() AND kind = 'deletion' AND source <> 'self' AND status = 'pending')
  WITH CHECK (user_id = public.app_user_id() AND kind = 'deletion' AND source <> 'self' AND status = 'pending'
              AND self_confirmed_at IS NOT NULL);--> statement-breakpoint
GRANT SELECT (self_confirmed_at) ON data_requests TO moz_auth;--> statement-breakpoint
ALTER POLICY data_requests_auth_deleting ON data_requests
  USING (kind = 'deletion' AND status = 'pending' AND (source = 'self' OR self_confirmed_at IS NOT NULL));--> statement-breakpoint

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
    -- P5-14: no role opens a request that is confirmed already (the customer's confirm is a later write, below).
    IF NEW.self_confirmed_at IS NOT NULL THEN
      RAISE EXCEPTION 'data_requests: a new request is not confirmed yet' USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
  END IF;
  -- Who asked, about whom, what and when never change; neither does a finished request's outcome.
  IF NEW.id <> OLD.id OR NEW.user_id <> OLD.user_id OR NEW.kind <> OLD.kind OR NEW.source <> OLD.source
     OR NEW.requested_by IS DISTINCT FROM OLD.requested_by OR NEW.requested_at <> OLD.requested_at
     OR NEW.due_at <> OLD.due_at OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'data_requests: a request''s identity is fixed' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- P5-14: the customer's confirm of a deletion someone else asked for: written once, by customer_deletion_start only,
  -- while the request is open, at the database's time.
  IF NEW.self_confirmed_at IS DISTINCT FROM OLD.self_confirmed_at THEN
    IF current_user <> 'moz_deletion_start' OR OLD.self_confirmed_at IS NOT NULL OR OLD.status <> 'pending'
       OR OLD.kind <> 'deletion' OR OLD.source = 'self' THEN
      RAISE EXCEPTION 'data_requests: only the customer confirms their own deletion, once'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    NEW.self_confirmed_at := now();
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

CREATE OR REPLACE FUNCTION public.customer_deletion_start(p_request uuid)
RETURNS TABLE (outcome text, request_id uuid)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_user uuid := public.app_user_id();
  v_req uuid;
  v_outcome text := 'started';
  u record;
  o record;
BEGIN
  IF public.app_scope() IS DISTINCT FROM 'customer' OR v_user IS NULL THEN
    RAISE EXCEPTION 'customer_deletion_start: a signed-in customer only' USING ERRCODE = '42501';
  END IF;
  IF p_request IS NULL THEN
    RAISE EXCEPTION 'customer_deletion_start: a new request id is required' USING ERRCODE = '22004';
  END IF;
  -- A request an admin (or the retention job) opened: locked before the account, the order customer_erase takes them.
  PERFORM 1 FROM public.data_requests d
    WHERE d.user_id = v_user AND d.kind = 'deletion' AND d.source <> 'self' AND d.status = 'pending' FOR UPDATE;
  SELECT x.id, x.blocked_at, x.erased_at INTO u FROM public.users x WHERE x.id = v_user FOR UPDATE;
  IF NOT FOUND OR u.blocked_at IS NOT NULL OR u.erased_at IS NOT NULL THEN
    RETURN QUERY SELECT 'forbidden'::text, NULL::uuid;
    RETURN;
  END IF;
  IF EXISTS (SELECT 1 FROM public.admin_members a WHERE a.user_id = v_user) THEN
    RETURN QUERY SELECT 'admin'::text, NULL::uuid;
    RETURN;
  END IF;
  FOR o IN SELECT s.id, s.shop_id FROM public.shop_staff s JOIN public.shops sh ON sh.id = s.shop_id
            WHERE s.user_id = v_user AND s.role = 'owner' AND s.active AND sh.status <> 'closed'
            ORDER BY s.shop_id LOOP
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('shop_owners:' || o.shop_id::text, 0));
    IF public.shop_lock_other_owners(o.shop_id, o.id) < 1 THEN
      RETURN QUERY SELECT 'sole_owner'::text, NULL::uuid;
      RETURN;
    END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM public.shop_staff s JOIN public.shops sh ON sh.id = s.shop_id
              WHERE s.user_id = v_user AND s.active AND sh.status <> 'closed')
     OR EXISTS (SELECT 1 FROM public.accounts a WHERE a.user_id = v_user AND a.provider_id = 'credential') THEN
    RETURN QUERY SELECT 'team'::text, NULL::uuid;
    RETURN;
  END IF;

  INSERT INTO public.data_requests (id, user_id, kind, source, requested_by, requested_at, due_at)
  VALUES (p_request, v_user, 'deletion', 'self', v_user, now(), now())
  ON CONFLICT (user_id, kind) WHERE status = 'pending' DO NOTHING
  RETURNING id INTO v_req;
  IF v_req IS NULL THEN
    SELECT d.id INTO v_req FROM public.data_requests d
     WHERE d.user_id = v_user AND d.kind = 'deletion' AND d.status = 'pending';
    v_outcome := 'pending';
    -- The first confirm counts; the customer's own request (a second tab) needs none.
    UPDATE public.data_requests d SET self_confirmed_at = now()
     WHERE d.id = v_req AND d.source <> 'self' AND d.self_confirmed_at IS NULL;
  END IF;

  DELETE FROM public.sessions s WHERE s.user_id = v_user;
  UPDATE public.redemption_codes c SET status = 'voided', voided_at = now(), void_reason = 'erased'
   WHERE c.status = 'live' AND c.membership_id IN (SELECT m.id FROM public.memberships m WHERE m.user_id = v_user);
  UPDATE public.point_requests q SET status = 'cancelled', decided_at = now(), updated_at = now()
   WHERE q.user_id = v_user AND q.status IN ('pending', 'awaiting_owner');
  UPDATE public.data_requests d SET status = 'cancelled', finished_at = now()
   WHERE d.user_id = v_user AND d.kind = 'export' AND d.status = 'pending';
  UPDATE public.data_requests d SET link_token_hash = NULL, link_expires_at = NULL
   WHERE d.user_id = v_user AND d.kind = 'export' AND d.link_token_hash IS NOT NULL;
  RETURN QUERY SELECT v_outcome, v_req;
END;
$$;
