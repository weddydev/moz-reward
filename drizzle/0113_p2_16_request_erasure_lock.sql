-- P2-16 step K (F1 verdict "Erasure race", docs/plans/P2-16.md; FOLLOWUPS P2-16 F1 / P3-01 data rights): a points
-- request sent in the same instant as its member's erasure could commit just after it, leaving an open request on an
-- erased account. Erasure locks the customer's users row FOR UPDATE before it cancels their open requests; the request
-- path only locked the membership (FOR UPDATE) and its insert's foreign key took KEY SHARE on users too late, after
-- the erasure had committed. lock_own_account() takes KEY SHARE on the calling customer's own users row (it conflicts
-- with erasure's FOR UPDATE) and answers whether the account is still open: erasure first → the request waits, then
-- sees erased_at and is refused; the request first → erasure waits for its commit, then cancels what it wrote.
-- * Lock order everywhere: users → memberships. `requestPoints` calls this before `lockOwnMembershipForRequest`;
--   customer_erase locks data_requests, then users, and never locks a membership row. Feedback sends and shop
--   replies already take the same lock through lock_feedback_account (0085).
-- * The caller's own row only (no argument: app_user_id() under the customer scope); any other scope is refused.
--   moz_rls already holds what a row lock needs (SELECT (id, erased_at) from 0071; UPDATE (id) with a policy that
--   refuses every update, from 0085; KI-208). VOLATILE, so it may lock.
-- contract: none needed (a new function; nothing existing changes or is refused).
SET lock_timeout = '5s';--> statement-breakpoint
CREATE FUNCTION public.lock_own_account() RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_user uuid := public.app_user_id();
  v_erased timestamptz;
BEGIN
  IF public.app_scope() IS DISTINCT FROM 'customer' OR v_user IS NULL THEN
    RAISE EXCEPTION 'lock_own_account: a signed-in customer''s own account only'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT u.erased_at INTO v_erased FROM public.users u WHERE u.id = v_user FOR KEY SHARE;
  RETURN FOUND AND v_erased IS NULL;
END;
$$;--> statement-breakpoint
GRANT CREATE ON SCHEMA public TO moz_rls;--> statement-breakpoint
ALTER FUNCTION public.lock_own_account() OWNER TO moz_rls;--> statement-breakpoint
REVOKE CREATE ON SCHEMA public FROM moz_rls;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.lock_own_account() FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.lock_own_account() TO moz_app;
