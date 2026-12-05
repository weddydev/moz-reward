-- P3-A close (security review M1): a feedback note or a shop's reply can't slip past an erasure.
-- Erasure locks the customer's users row FOR UPDATE, then empties their feedback notes and the replies to them. A
-- send or a reply only took KEY SHARE on other rows (memberships, feedback), so one committed during an erasure kept
-- its words and its notice. lock_feedback_account(user) takes KEY SHARE on the author's users row (it conflicts with
-- erasure's FOR UPDATE) and answers whether the account is still open: erasure first → the writer waits, then sees
-- erased_at and refuses; the writer first → erasure waits for its commit, then empties what it wrote.
-- * Callers: the customer for their own account (sending), or the shop's team for a member of its shop (replying).
-- * Locking needs UPDATE on a column and an UPDATE policy's USING: moz_rls gets UPDATE (id) with WITH CHECK (false),
--   so its definers can lock the row and no statement can change it.
-- contract: none needed (a new function, one column grant and one policy that refuses every update).
CREATE FUNCTION public.lock_feedback_account(p_user uuid) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_erased timestamptz;
BEGIN
  IF NOT ((public.app_scope() = 'customer' AND p_user = public.app_user_id())
          OR (public.app_scope() = 'shop' AND public.app_in_shop()
              AND EXISTS (SELECT 1 FROM public.memberships m
                           WHERE m.user_id = p_user AND m.shop_id = public.app_shop_id()))) THEN
    RAISE EXCEPTION 'lock_feedback_account: your own account, or a member of your shop'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT u.erased_at INTO v_erased FROM public.users u WHERE u.id = p_user FOR KEY SHARE;
  RETURN FOUND AND v_erased IS NULL;
END;
$$;--> statement-breakpoint
GRANT UPDATE (id) ON users TO moz_rls;--> statement-breakpoint
CREATE POLICY users_rls_lock ON users AS PERMISSIVE FOR UPDATE TO moz_rls USING (true) WITH CHECK (false);--> statement-breakpoint
GRANT CREATE ON SCHEMA public TO moz_rls;--> statement-breakpoint
ALTER FUNCTION public.lock_feedback_account(uuid) OWNER TO moz_rls;--> statement-breakpoint
REVOKE CREATE ON SCHEMA public FROM moz_rls;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.lock_feedback_account(uuid) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.lock_feedback_account(uuid) TO moz_app;
