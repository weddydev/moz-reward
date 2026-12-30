-- IC-4 (docs/plans/countries.md "Release 2: legal time limits against the code", items 1 and 2).
-- * data_requests_guard: 0149's body but for the due date: one calendar month or 30 days, whichever comes first (Saudi
--   Arabia's limit is 30 days; one rule for everyone). Requests already open keep the date they have.
-- * shop_tax_numbers: the archive job deletes a closed shop's number with its receipts, so the worker may delete one,
--   only when the shop's 30 redeem days are over (a trigger, as for receipts: moz_worker bypasses RLS). It reads the
--   shop id alone, never the number. The owner's and the admin's own removal is unchanged (RLS, 0165).
-- * shop_tax_numbers_guard: 0165's body plus: an archived shop gets no number again.
-- contract: none needed (functions, one grant and one trigger; the release before this one doesn't know the table).
SET lock_timeout = '5s';--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.data_requests_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    -- The due date is the rule's, never the caller's: one calendar month later in UTC (31 Jan → 28/29 Feb), and never
    -- later than 30 days.
    NEW.due_at := least((NEW.requested_at AT TIME ZONE 'UTC') + interval '1 month',
                        (NEW.requested_at AT TIME ZONE 'UTC') + interval '30 days') AT TIME ZONE 'UTC';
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
CREATE OR REPLACE FUNCTION public.shop_tax_numbers_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.shops s
                  WHERE s.id = NEW.shop_id AND s.country <> 'GB' AND s.archived_at IS NULL) THEN
    RAISE EXCEPTION 'shop_tax_numbers: only a shop outside the UK that is not archived has one'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
GRANT SELECT (shop_id), DELETE ON shop_tax_numbers TO moz_worker;--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.shop_tax_numbers_delete_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF current_user = 'moz_worker' AND NOT EXISTS (
       SELECT 1 FROM public.shops s WHERE s.id = OLD.shop_id AND s.status = 'closed'
         AND s.closed_at <= now() - interval '30 days' AND s.archived_at IS NULL) THEN
    RAISE EXCEPTION 'shop_tax_numbers: the worker deletes one only when it archives the shop, 30 days after closing'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN OLD;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.shop_tax_numbers_delete_guard() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER shop_tax_numbers_delete_guard BEFORE DELETE ON shop_tax_numbers
  FOR EACH ROW EXECUTE FUNCTION public.shop_tax_numbers_delete_guard();
