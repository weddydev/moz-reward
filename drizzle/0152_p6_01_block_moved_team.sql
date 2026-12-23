-- TEMPORARY (T-34; dropped after P6-01). C-323, H-138 (8) (docs/plans/fu-B-c323.md; security design check 23 Dec 2026):
-- once a UK demo shop has moved to production, its owner's and staff's sign-in on staging is closed.
-- * admin_block_user (0131) keeps refusing every team account. This separate definer takes one only when every shop the
--   account is or was on is suspended AND was exported by the move tool since that suspension; else 'other_shop'.
-- * Same owner role, caller check and lock order as admin_block_user: the invite acceptances' advisory lock, then the user
--   row. No lock on shops: suspend, restore and close lock the shop first, then need the user row for their notices.
-- * On production it stays inert: only an export writes shop.export, and an export runs on staging only.
-- * SQL running as moz_app with no user set could forge that audit row; the admin check, the open suspension and the
--   caller's own audit row are the other controls.
-- * New function, policies and column grants only: the release still running doesn't use them. No row is read or changed.
-- contract: the only DELETE is inside the function: the closed account's own sessions, as in admin_block_user (0131).
SET lock_timeout = '5s';--> statement-breakpoint
GRANT SELECT (shop_id) ON shop_staff TO moz_account_block;--> statement-breakpoint
GRANT SELECT (id, status) ON shops TO moz_account_block;--> statement-breakpoint
GRANT SELECT (shop_id, suspended_at, restored_at) ON shop_suspensions TO moz_account_block;--> statement-breakpoint
GRANT SELECT (action, entity, entity_id, actor_role, actor_id, at) ON audit_logs TO moz_account_block;--> statement-breakpoint
CREATE POLICY shops_account_block_read ON shops AS PERMISSIVE FOR SELECT TO moz_account_block
  USING (true);--> statement-breakpoint
CREATE POLICY shop_suspensions_account_block_read ON shop_suspensions AS PERMISSIVE FOR SELECT TO moz_account_block
  USING (restored_at IS NULL);--> statement-breakpoint
CREATE POLICY audit_logs_account_block_exports ON audit_logs AS PERMISSIVE FOR SELECT TO moz_account_block
  USING (action = 'shop.export' AND entity = 'shop' AND actor_role = 'system' AND actor_id IS NULL);--> statement-breakpoint

-- Returns 'blocked', or why not: 'missing', 'erased', 'admin', 'not_team', 'other_shop', 'already'.
CREATE FUNCTION public.admin_block_moved_team(p_id uuid, p_user uuid)
RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  me uuid := public.app_user_id();
  u_blocked timestamptz;
  u_erased timestamptz;
BEGIN
  IF me IS NULL OR public.app_admin_role() IS NULL OR public.app_admin_role() NOT IN ('owner', 'support') THEN
    RAISE EXCEPTION 'admin_block_moved_team: an admin owner or support only' USING ERRCODE = 'insufficient_privilege';
  END IF;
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
  IF NOT EXISTS (SELECT 1 FROM public.shop_staff t WHERE t.user_id = p_user) THEN
    RETURN 'not_team';
  END IF;
  -- One team row, active or not, whose shop isn't frozen and exported since is enough to refuse.
  IF EXISTS (
    SELECT 1 FROM public.shop_staff t WHERE t.user_id = p_user AND NOT EXISTS (
      SELECT 1 FROM public.shops s
        JOIN public.shop_suspensions x ON x.shop_id = s.id AND x.restored_at IS NULL
        JOIN public.audit_logs l ON l.entity_id = s.id::text AND l.at >= x.suspended_at
      WHERE s.id = t.shop_id AND s.status = 'suspended'
        AND l.action = 'shop.export' AND l.entity = 'shop' AND l.actor_role = 'system' AND l.actor_id IS NULL)
  ) THEN
    RETURN 'other_shop';
  END IF;
  IF u_blocked IS NOT NULL THEN
    RETURN 'already';
  END IF;
  -- The reason is MOVED_BLOCK_REASON (src/server/repos/shop-move.ts) word for word: reconcile knows these blocks by it.
  INSERT INTO public.account_blocks (id, user_id, blocked_at, blocked_by, reason)
    VALUES (p_id, p_user, now(), me, 'Moved to production: this account is used there now.');
  UPDATE public.users SET blocked_at = now() WHERE id = p_user;
  DELETE FROM public.sessions WHERE user_id = p_user;
  RETURN 'blocked';
END;
$$;--> statement-breakpoint
GRANT CREATE ON SCHEMA public TO moz_account_block;--> statement-breakpoint
ALTER FUNCTION public.admin_block_moved_team(uuid, uuid) OWNER TO moz_account_block;--> statement-breakpoint
REVOKE CREATE ON SCHEMA public FROM moz_account_block;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.admin_block_moved_team(uuid, uuid) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.admin_block_moved_team(uuid, uuid) TO moz_app;
