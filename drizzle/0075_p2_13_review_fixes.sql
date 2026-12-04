-- P2-13 security review of steps B–D (3 Dec; plan docs/phases/P2-13-plan.md §3, §4).
-- 1. M1: account_recoveries.notice_sent_at — the worker stamps it (now(), approved requests only, its own guard) when
--    the old-address notice with the cancel link really went. Completion refuses without it ('notice_unsent': the
--    request fails, audited and alerted, and nothing moves) and waits 72 h after it as well as after the approval.
-- 2. M2: completion also deletes the account's passkeys and second factors (a synced passkey on the lost device could
--    still sign in) and turns two-factor off; L7: a ready export's emailed link (to the old address) stops working.
-- 3. M3: shop_member_account_open(user): SECURITY DEFINER owned by moz_rls, true only for a member of the caller's
--    shop whose account is neither blocked nor erased; every approval path (staff, owner, owner approval, scan
--    award) asks it before awarding, so a request made before a block can't be approved after it.
-- contract: none needed (a nullable column, a new trigger and function; the replaced completion refuses more).
SET lock_timeout = '5s';--> statement-breakpoint
ALTER TABLE "account_recoveries" ADD COLUMN "notice_sent_at" timestamp with time zone;--> statement-breakpoint

-- ── 1. the notice stamp ─────────────────────────────────────────────────────────────────
GRANT UPDATE (notice_sent_at) ON account_recoveries TO moz_worker;--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.account_recoveries_notice_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.notice_sent_at IS NOT NULL THEN
      RAISE EXCEPTION 'account_recoveries: a request opens with no notice sent' USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
  END IF;
  -- Only the worker's notice job stamps it, at the database's now(), while the request is approved; never cleared.
  IF NEW.notice_sent_at IS DISTINCT FROM OLD.notice_sent_at
     AND NOT (current_user = 'moz_worker' AND OLD.status = 'approved' AND NEW.status = 'approved'
              AND NEW.notice_sent_at IS NOT NULL AND NEW.notice_sent_at = now()) THEN
    RAISE EXCEPTION 'account_recoveries: only the notice job marks the old address told, when it was'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.account_recoveries_notice_guard() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER account_recoveries_notice_guard BEFORE INSERT OR UPDATE ON account_recoveries
  FOR EACH ROW EXECUTE FUNCTION public.account_recoveries_notice_guard();--> statement-breakpoint

-- ── 2. the completion: notice first; passkeys, second factors and the export link go too ─────
GRANT UPDATE (two_factor_enabled) ON users TO moz_account_recovery;--> statement-breakpoint
GRANT SELECT (user_id), DELETE ON passkeys TO moz_account_recovery;--> statement-breakpoint
GRANT SELECT (user_id), DELETE ON two_factors TO moz_account_recovery;--> statement-breakpoint
GRANT SELECT (link_expires_at), UPDATE (link_token_hash, link_expires_at) ON data_requests TO moz_account_recovery;--> statement-breakpoint
CREATE POLICY passkeys_account_recovery ON passkeys AS PERMISSIVE FOR ALL TO moz_account_recovery
  USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY two_factors_account_recovery ON two_factors AS PERMISSIVE FOR ALL TO moz_account_recovery
  USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY data_requests_account_recovery_unlink ON data_requests AS PERMISSIVE FOR UPDATE
  TO moz_account_recovery USING (true) WITH CHECK (true);--> statement-breakpoint
-- 0073's body plus: skipped until 72 h after the notice too; 'notice_unsent' when it never went; passkeys, second
-- factors and ready exports' emailed links removed with the rest.
CREATE OR REPLACE FUNCTION public.account_recovery_complete(p_id uuid)
RETURNS TABLE (outcome text, failure text, user_id uuid, old_email text, new_email text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  r public.account_recoveries%ROWTYPE;
  previous text;
  why text;
BEGIN
  SELECT * INTO r FROM public.account_recoveries x WHERE x.id = p_id FOR UPDATE;
  IF NOT FOUND OR r.status <> 'approved' OR r.hold_until > now()
     OR (r.notice_sent_at IS NOT NULL AND r.notice_sent_at > now() - interval '72 hours') THEN
    RETURN QUERY SELECT 'skipped'::text, NULL::text, r.user_id, NULL::text, NULL::text;
    RETURN;
  END IF;
  SELECT u.email INTO previous FROM public.users u WHERE u.id = r.user_id FOR UPDATE;
  why := public.account_recovery_ineligible(r.user_id);
  -- The old address was never told (the notice failed or was dead-lettered): nothing moves without that.
  IF why IS NULL AND r.notice_sent_at IS NULL THEN
    why := 'notice_unsent';
  END IF;
  IF why IS NULL AND EXISTS (SELECT 1 FROM public.users u WHERE u.email = r.new_email) THEN
    why := 'email_taken';
  END IF;
  IF why IS NOT NULL THEN
    UPDATE public.account_recoveries x
       SET status = 'failed', failure = why, completed_at = now(), new_email = NULL, cancel_token_hash = NULL
     WHERE x.id = p_id;
    RETURN QUERY SELECT 'failed'::text, why, r.user_id, NULL::text, NULL::text;
    RETURN;
  END IF;
  UPDATE public.users u SET email = r.new_email, email_verified = false, two_factor_enabled = false
   WHERE u.id = r.user_id;
  DELETE FROM public.accounts a WHERE a.user_id = r.user_id AND a.provider_id = 'google';
  DELETE FROM public.sessions s WHERE s.user_id = r.user_id;
  -- A passkey synced to the lost device, or a second factor on it, would still sign in.
  DELETE FROM public.passkeys p WHERE p.user_id = r.user_id;
  DELETE FROM public.two_factors t WHERE t.user_id = r.user_id;
  -- Better Auth keeps a magic link's address in `value` (JSON): the old address's pending links stop working.
  DELETE FROM public.verifications v
   WHERE pg_input_is_valid(v.value, 'jsonb') AND v.value::jsonb ->> 'email' = previous;
  -- A ready export's link went to the old address; the signed-in download stays.
  UPDATE public.data_requests d SET link_token_hash = NULL, link_expires_at = NULL
   WHERE d.user_id = r.user_id AND d.kind = 'export' AND d.link_expires_at IS NOT NULL;
  UPDATE public.account_recoveries x
     SET status = 'completed', completed_at = now(), new_email = NULL, cancel_token_hash = NULL, old_email = previous
   WHERE x.id = p_id;
  RETURN QUERY SELECT 'completed'::text, NULL::text, r.user_id, previous, r.new_email;
END;
$$;--> statement-breakpoint

-- ── 3. approvals refuse a blocked or erased member (moz_rls already reads users' id, blocked_at, erased_at) ─────
CREATE OR REPLACE FUNCTION public.shop_member_account_open(p_user uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT COALESCE(public.app_scope() = 'shop'
     AND (SELECT public.app_shop_role()) IS NOT NULL
     AND EXISTS (SELECT 1 FROM public.memberships m
                 WHERE m.user_id = p_user AND m.shop_id = (SELECT public.app_shop_id()))
     AND EXISTS (SELECT 1 FROM public.users u
                 WHERE u.id = p_user AND u.blocked_at IS NULL AND u.erased_at IS NULL), false);
$$;--> statement-breakpoint
GRANT CREATE ON SCHEMA public TO moz_rls;--> statement-breakpoint
ALTER FUNCTION public.shop_member_account_open(uuid) OWNER TO moz_rls;--> statement-breakpoint
REVOKE CREATE ON SCHEMA public FROM moz_rls;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.shop_member_account_open(uuid) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.shop_member_account_open(uuid) TO moz_app;
