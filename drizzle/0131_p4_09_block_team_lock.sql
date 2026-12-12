-- P4-09 step B (plan docs/plans/p4-09.md §3, §10 MUST 1–2; FOLLOWUPS fu-B-p408 security review L1): the block's team
-- check moves into admin_block_user, under the same lock order as the invite acceptances.
-- 1. admin_block_user takes the per-account `invite_accept:<user>` advisory lock first (the lock staff_invite_accept
--    and admin_invite_accept take first, 0086 L3), then `users … FOR UPDATE`, then refuses an account with any team
--    row (active or not) with 'team'. A block and an acceptance for one account so run one at a time: an accept that
--    went first leaves a team row (or an admin row) the block sees; a block that went first leaves blocked_at, which
--    both acceptances refuse. One lock order (advisory, then the users row), so no deadlock; the acceptances keep
--    reading users without a row lock (moz_invite / moz_admin_team have no UPDATE on users, which FOR SHARE needs).
-- 2. moz_account_block reads shop_staff.user_id: column grant + a SELECT policy (shop_staff has FORCE RLS, 0009).
-- contract: none needed (CREATE OR REPLACE keeps admin_block_user's signature, owner moz_account_block and grants;
-- one column grant and one policy added; the function only refuses more: team accounts, which the fraud monitor
-- already refused in the app).
SET lock_timeout = '5s';--> statement-breakpoint
GRANT SELECT (user_id) ON shop_staff TO moz_account_block;--> statement-breakpoint
CREATE POLICY shop_staff_account_block_read ON shop_staff AS PERMISSIVE FOR SELECT TO moz_account_block
  USING (true);--> statement-breakpoint

-- Returns 'blocked', or why not: 'missing', 'erased', 'admin', 'team', 'already'. 0071's body otherwise.
CREATE OR REPLACE FUNCTION public.admin_block_user(p_id uuid, p_user uuid, p_reason text)
RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  me uuid := public.app_user_id();
  u_blocked timestamptz;
  u_erased timestamptz;
BEGIN
  IF me IS NULL OR public.app_admin_role() IS NULL OR public.app_admin_role() NOT IN ('owner', 'support') THEN
    RAISE EXCEPTION 'admin_block_user: an admin owner or support only' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_reason IS NULL OR char_length(btrim(p_reason)) NOT BETWEEN 10 AND 500 THEN
    RAISE EXCEPTION 'admin_block_user: a reason of 10 to 500 characters' USING ERRCODE = 'check_violation';
  END IF;
  -- P4-09 MUST 1: the invite acceptances' per-account lock first, then the row (their order), so an acceptance
  -- either finished before this check or waits for this block's commit and then sees blocked_at.
  PERFORM pg_advisory_xact_lock(hashtextextended('invite_accept:' || p_user::text, 0));
  SELECT u.blocked_at, u.erased_at INTO u_blocked, u_erased FROM public.users u WHERE u.id = p_user FOR UPDATE;
  IF NOT FOUND THEN
    RETURN 'missing';
  END IF;
  IF u_erased IS NOT NULL THEN
    RETURN 'erased';
  END IF;
  IF EXISTS (SELECT 1 FROM public.admin_members a WHERE a.user_id = p_user) THEN
    RETURN 'admin';
  END IF;
  -- A team account (any shop, active or not) is not a customer to block (P4-08 review L3; P4-09 MUST 1–3).
  IF EXISTS (SELECT 1 FROM public.shop_staff s WHERE s.user_id = p_user) THEN
    RETURN 'team';
  END IF;
  IF u_blocked IS NOT NULL THEN
    RETURN 'already';
  END IF;
  INSERT INTO public.account_blocks (id, user_id, blocked_at, blocked_by, reason)
    VALUES (p_id, p_user, now(), me, btrim(p_reason));
  UPDATE public.users SET blocked_at = now() WHERE id = p_user;
  DELETE FROM public.sessions WHERE user_id = p_user;
  RETURN 'blocked';
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.admin_block_user(uuid, uuid, text) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.admin_block_user(uuid, uuid, text) TO moz_app;
