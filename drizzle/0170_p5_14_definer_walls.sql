-- P5-14 definer walls: four second walls inside the database, from the follow-ups of P2-04, P2-15 and P5-07.
-- 1. The last-owner helpers of shops and admins (shop_lock_other_owners, shop_staff_cascading, admin_lock_other_owners,
--    admin_members_cascading) could be called by every login role for any shop or account. Their trigger functions now
--    run as the helpers' owner, and the login roles lose EXECUTE.
-- 2. admin_email_is_active_admin answers an admin owner only, like admin_team_has_email. moz_app keeps EXECUTE: the
--    invite guard runs as the caller.
-- 3. An accept that answers `already_member` closes the invite: the link is used up, like any accepted one.
-- 4. The break-glass account can't open or approve an account recovery (the services refuse first; decision 9: two
--    people).
-- contract: no table, column or signature changes. The release still running calls none of the revoked helpers itself
-- (only the triggers do), asks admin_email_is_active_admin only through an admin owner's invite, and reads the same
-- `already_member` answer as before. No row changes here.
SET lock_timeout = '5s';--> statement-breakpoint

-- ── 1. Last owner: the triggers run as the helpers' owner (bodies of 0042 §4 and 0142 §2) ───────────────────────
CREATE OR REPLACE FUNCTION public.shop_staff_keep_an_owner() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF NOT (OLD.role = 'owner' AND OLD.active) THEN
    RETURN NULL;
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.role = 'owner' AND NEW.active AND NEW.shop_id = OLD.shop_id
     AND NEW.user_id = OLD.user_id THEN
    RETURN NULL;
  END IF;
  IF TG_OP = 'DELETE' AND public.shop_staff_cascading(OLD.shop_id, OLD.user_id) THEN
    RETURN NULL;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('shop_owners:' || OLD.shop_id::text, 0));
  IF public.shop_lock_other_owners(OLD.shop_id, OLD.id) < 1 THEN
    RAISE EXCEPTION 'shop_staff: a shop must keep an active owner' USING ERRCODE = 'check_violation',
      CONSTRAINT = 'shop_staff_last_owner';
  END IF;
  RETURN NULL;
END;
$$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.admin_members_keep_an_owner() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF NOT (OLD.role = 'owner' AND OLD.active AND NOT OLD.break_glass) THEN
    RETURN NULL;
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.role = 'owner' AND NEW.active AND NEW.user_id = OLD.user_id THEN
    RETURN NULL;
  END IF;
  IF TG_OP = 'DELETE' AND public.admin_members_cascading(OLD.user_id) THEN
    RETURN NULL;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('admin_owners', 0));
  IF public.admin_lock_other_owners(OLD.user_id) < 1 THEN
    RAISE EXCEPTION 'admin_members: the platform must keep an active admin owner' USING ERRCODE = 'check_violation',
      CONSTRAINT = 'admin_members_last_owner';
  END IF;
  RETURN NULL;
END;
$$;--> statement-breakpoint
-- KI-120: the new owner needs CREATE on the schema for the hand-over only.
GRANT CREATE ON SCHEMA public TO moz_invite;--> statement-breakpoint
ALTER FUNCTION public.shop_staff_keep_an_owner() OWNER TO moz_invite;--> statement-breakpoint
REVOKE CREATE ON SCHEMA public FROM moz_invite;--> statement-breakpoint
GRANT CREATE ON SCHEMA public TO moz_admin_team;--> statement-breakpoint
ALTER FUNCTION public.admin_members_keep_an_owner() OWNER TO moz_admin_team;--> statement-breakpoint
REVOKE CREATE ON SCHEMA public FROM moz_admin_team;--> statement-breakpoint
-- The erasure and a customer's own deletion start (NOLOGIN definer owners) keep theirs: they ask before they write.
REVOKE EXECUTE ON FUNCTION public.shop_lock_other_owners(uuid, uuid) FROM moz_app, moz_worker, moz_auth;--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION public.shop_staff_cascading(uuid, uuid) FROM moz_app, moz_worker, moz_auth;--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION public.admin_lock_other_owners(uuid) FROM moz_app, moz_worker, moz_auth;--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION public.admin_members_cascading(uuid) FROM moz_app, moz_worker, moz_auth;--> statement-breakpoint

-- ── 2. "Is this address an active admin?" is an admin owner's question (0086 §2's answer) ───────────────────────
CREATE OR REPLACE FUNCTION public.admin_email_is_active_admin(p_email text) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF public.app_admin_role() IS DISTINCT FROM 'owner' THEN
    RAISE EXCEPTION 'admin_email_is_active_admin: admin owners only' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN EXISTS (SELECT 1 FROM public.users u JOIN public.admin_members a ON a.user_id = u.id
                  WHERE lower(u.email) = lower(p_email) AND a.active);
END;
$$;--> statement-breakpoint

-- ── 3. An accept by someone already on the team uses up the link (0159's bodies) ────────────────────────────────
CREATE OR REPLACE FUNCTION public.staff_invite_accept(p_hash text, p_user uuid, p_session uuid, p_mfa boolean, p_staff_id uuid)
 RETURNS TABLE(status text, shop_id uuid, invite_id uuid, role text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  i record;
  v_email text;
  v_staff record;
BEGIN
  IF p_hash IS NULL OR p_hash !~ '^[A-Za-z0-9_-]{43}$' OR p_user IS NULL OR p_staff_id IS NULL THEN
    RETURN QUERY SELECT 'unknown'::text, NULL::uuid, NULL::uuid, NULL::text;
    RETURN;
  END IF;
  -- P2-15 L3: one accept at a time per account, so a staff and an admin accept can't both pass "never both".
  PERFORM pg_advisory_xact_lock(hashtextextended('invite_accept:' || p_user::text, 0));
  SELECT x.id, x.shop_id, x.email, x.role, x.kind, x.target_user_id, x.per_award_limit, x.can_reveal_phone, x.expires_at, x.invited_by,
         x.enrolled_user_id, x.enrolled_session_id, x.enrolled_at, x.accepted_at, x.revoked_at
    INTO i FROM public.staff_invites x WHERE x.token_hash = p_hash FOR UPDATE;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'unknown'::text, NULL::uuid, NULL::uuid, NULL::text;
    RETURN;
  END IF;
  IF i.accepted_at IS NOT NULL THEN
    RETURN QUERY SELECT 'accepted_before'::text, NULL::uuid, i.id, NULL::text;
    RETURN;
  ELSIF i.revoked_at IS NOT NULL THEN
    RETURN QUERY SELECT 'revoked'::text, NULL::uuid, i.id, NULL::text;
    RETURN;
  ELSIF now() >= i.expires_at THEN
    RETURN QUERY SELECT 'expired'::text, NULL::uuid, i.id, NULL::text;
    RETURN;
  ELSIF i.kind = 'join' AND EXISTS (SELECT 1 FROM public.shops s WHERE s.id = i.shop_id AND s.status = 'closed') THEN
    RETURN QUERY SELECT 'shop_closed'::text, NULL::uuid, i.id, NULL::text;
    RETURN;
  END IF;
  SELECT u.email INTO v_email FROM public.users u WHERE u.id = p_user;
  IF v_email IS NULL OR lower(v_email) <> i.email
     OR EXISTS (SELECT 1 FROM public.admin_members a WHERE a.user_id = p_user) THEN
    RETURN QUERY SELECT 'wrong_account'::text, NULL::uuid, i.id, NULL::text;
    RETURN;
  END IF;
  -- C-135 (P2-13): a blocked or erased account, or one whose deletion is pending, joins no team.
  IF EXISTS (SELECT 1 FROM public.users u WHERE u.id = p_user AND (u.blocked_at IS NOT NULL OR u.erased_at IS NOT NULL))
     OR EXISTS (SELECT 1 FROM public.data_requests d
                 WHERE d.user_id = p_user AND d.kind = 'deletion' AND d.status = 'pending') THEN
    RETURN QUERY SELECT 'wrong_account'::text, NULL::uuid, i.id, NULL::text;
    RETURN;
  END IF;
  IF i.kind = 'reenrol' THEN
    -- The team row first: a removal under way is waited for, then seen.
    PERFORM 1 FROM public.shop_staff s WHERE s.shop_id = i.shop_id AND s.user_id = p_user FOR UPDATE;
    IF i.target_user_id <> p_user OR NOT public.staff_reenrol_usable(i.shop_id, i.target_user_id, i.email) THEN
      RETURN QUERY SELECT 'wrong_account'::text, NULL::uuid, i.id, NULL::text;
      RETURN;
    END IF;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.users u JOIN public.two_factors t ON t.user_id = u.id
                  WHERE u.id = p_user AND u.two_factor_enabled AND t.verified) THEN
    RETURN QUERY SELECT 'no_totp'::text, NULL::uuid, i.id, NULL::text;
    RETURN;
  END IF;
  -- P5-14 fu-A-pwreset (plan rule 4): within 72 h of a password reset by emailed link, only with a second factor that
  -- was confirmed before it.
  IF public.password_reset_hold(p_user) = 'no_factor' THEN
    RETURN QUERY SELECT 'password_reset'::text, NULL::uuid, i.id, NULL::text;
    RETURN;
  END IF;
  -- coalesce: with no enrolment recorded the comparison is NULL, which must count as "no" (never as a pass).
  IF NOT coalesce(p_mfa, false) AND NOT coalesce(
       i.enrolled_user_id = p_user AND i.enrolled_session_id = p_session
       AND i.enrolled_at > now() - interval '1 hour', false) THEN
    RETURN QUERY SELECT 'needs_sign_in'::text, NULL::uuid, i.id, NULL::text;
    RETURN;
  END IF;
  IF i.kind = 'reenrol' THEN
    -- Only a factor enrolled under this very link closes it, whatever the session says.
    IF i.enrolled_user_id IS DISTINCT FROM p_user THEN
      RETURN QUERY SELECT 'needs_sign_in'::text, NULL::uuid, i.id, NULL::text;
      RETURN;
    END IF;
    -- Nothing on the team changes. Every session ends: the person signs in again, with password and code.
    UPDATE public.staff_invites SET accepted_at = now(), accepted_by = p_user, updated_at = now() WHERE id = i.id;
    DELETE FROM public.sessions s WHERE s.user_id = p_user;
    RETURN QUERY SELECT 'accepted'::text, i.shop_id, i.id, i.role::text;
    RETURN;
  END IF;
  SELECT s.id, s.active INTO v_staff FROM public.shop_staff s
   WHERE s.shop_id = i.shop_id AND s.user_id = p_user FOR UPDATE;
  IF FOUND AND v_staff.active THEN
    -- Already on the team: nothing there changes, and the link is used up.
    UPDATE public.staff_invites SET accepted_at = now(), accepted_by = p_user, updated_at = now() WHERE id = i.id;
    RETURN QUERY SELECT 'already_member'::text, i.shop_id, i.id, NULL::text;
    RETURN;
  ELSIF FOUND THEN
    UPDATE public.shop_staff
       SET role = i.role, per_award_limit = i.per_award_limit, can_reveal_phone = i.can_reveal_phone,
           active = true, invited_by = i.invited_by, updated_at = now()
     WHERE id = v_staff.id;
  ELSE
    INSERT INTO public.shop_staff (id, shop_id, user_id, role, per_award_limit, can_reveal_phone, active, invited_by)
    VALUES (p_staff_id, i.shop_id, p_user, i.role, i.per_award_limit, i.can_reveal_phone, true, i.invited_by);
  END IF;
  UPDATE public.staff_invites SET accepted_at = now(), accepted_by = p_user, updated_at = now() WHERE id = i.id;
  RETURN QUERY SELECT 'accepted'::text, i.shop_id, i.id, i.role::text;
END;
$function$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.admin_invite_accept(p_hash text, p_user uuid, p_session uuid, p_mfa boolean)
RETURNS TABLE (status text, invite_id uuid, role text, kind text, reactivated boolean)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  i record;
  v_email text;
  v_member record;
  v_reactivated boolean := false;
BEGIN
  IF p_hash IS NULL OR p_hash !~ '^[A-Za-z0-9_-]{43}$' OR p_user IS NULL THEN
    RETURN QUERY SELECT 'unknown'::text, NULL::uuid, NULL::text, NULL::text, false;
    RETURN;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('invite_accept:' || p_user::text, 0));
  SELECT x.id, x.email, x.role, x.kind, x.target_user_id, x.expires_at, x.invited_by, x.enrolled_user_id,
         x.enrolled_session_id, x.enrolled_at, x.accepted_at, x.revoked_at
    INTO i FROM public.admin_invites x WHERE x.token_hash = p_hash FOR UPDATE;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'unknown'::text, NULL::uuid, NULL::text, NULL::text, false;
    RETURN;
  END IF;
  IF i.accepted_at IS NOT NULL THEN
    RETURN QUERY SELECT 'accepted_before'::text, i.id, NULL::text, i.kind::text, false;
    RETURN;
  ELSIF i.revoked_at IS NOT NULL THEN
    RETURN QUERY SELECT 'revoked'::text, i.id, NULL::text, i.kind::text, false;
    RETURN;
  ELSIF now() >= i.expires_at THEN
    RETURN QUERY SELECT 'expired'::text, i.id, NULL::text, i.kind::text, false;
    RETURN;
  END IF;
  SELECT u.email INTO v_email FROM public.users u WHERE u.id = p_user;
  IF v_email IS NULL OR lower(v_email) <> i.email OR (i.kind = 'reenrol' AND i.target_user_id <> p_user) THEN
    RETURN QUERY SELECT 'wrong_account'::text, i.id, NULL::text, i.kind::text, false;
    RETURN;
  END IF;
  IF EXISTS (SELECT 1 FROM public.users u WHERE u.id = p_user AND (u.blocked_at IS NOT NULL OR u.erased_at IS NOT NULL))
     OR EXISTS (SELECT 1 FROM public.data_requests d
                 WHERE d.user_id = p_user AND d.kind = 'deletion' AND d.status = 'pending')
     OR EXISTS (SELECT 1 FROM public.shop_staff s WHERE s.user_id = p_user AND s.active) THEN
    RETURN QUERY SELECT 'wrong_account'::text, i.id, NULL::text, i.kind::text, false;
    RETURN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.users u JOIN public.two_factors t ON t.user_id = u.id
                  WHERE u.id = p_user AND u.two_factor_enabled AND t.verified) THEN
    RETURN QUERY SELECT 'no_totp'::text, i.id, NULL::text, i.kind::text, false;
    RETURN;
  END IF;
  -- P5-14 fu-A-pwreset (plan rule 4): within 72 h of a password reset by emailed link, only with a second factor that
  -- was confirmed before it.
  IF public.password_reset_hold(p_user) = 'no_factor' THEN
    RETURN QUERY SELECT 'password_reset'::text, i.id, NULL::text, i.kind::text, false;
    RETURN;
  END IF;
  -- coalesce: with no enrolment recorded the comparison is NULL, which must count as "no" (never as a pass).
  IF NOT coalesce(p_mfa, false) AND NOT coalesce(
       i.enrolled_user_id = p_user AND i.enrolled_session_id = p_session
       AND i.enrolled_at > now() - interval '1 hour', false) THEN
    RETURN QUERY SELECT 'needs_sign_in'::text, i.id, NULL::text, i.kind::text, false;
    RETURN;
  END IF;
  SELECT a.user_id, a.active INTO v_member FROM public.admin_members a WHERE a.user_id = p_user FOR UPDATE;
  IF i.kind = 'reenrol' THEN
    IF NOT FOUND OR NOT v_member.active THEN
      RETURN QUERY SELECT 'wrong_account'::text, i.id, NULL::text, i.kind::text, false;
      RETURN;
    END IF;
    UPDATE public.admin_invites SET accepted_at = now(), accepted_by = p_user, updated_at = now() WHERE id = i.id;
    RETURN QUERY SELECT 'accepted'::text, i.id, i.role::text, i.kind::text, false;
    RETURN;
  END IF;
  IF FOUND AND v_member.active THEN
    -- Already on the team: nothing there changes, and the link is used up.
    UPDATE public.admin_invites SET accepted_at = now(), accepted_by = p_user, updated_at = now() WHERE id = i.id;
    RETURN QUERY SELECT 'already_member'::text, i.id, NULL::text, i.kind::text, false;
    RETURN;
  ELSIF FOUND THEN
    v_reactivated := true;
    UPDATE public.admin_members
       SET role = i.role, active = true, invited_by = i.invited_by, updated_at = now()
     WHERE user_id = p_user;
  ELSE
    INSERT INTO public.admin_members (user_id, role, active, invited_by)
    VALUES (p_user, i.role, true, i.invited_by);
  END IF;
  UPDATE public.admin_invites SET accepted_at = now(), accepted_by = p_user, updated_at = now() WHERE id = i.id;
  RETURN QUERY SELECT 'accepted'::text, i.id, i.role::text, i.kind::text, v_reactivated;
END;
$$;--> statement-breakpoint

-- ── 4. Two people for an account recovery: never the shared break-glass login (0073's bodies) ───────────────────
CREATE OR REPLACE FUNCTION public.account_recovery_open(p_id uuid, p_member_id text, p_phone_hash text,
  p_shop uuid, p_new_email text, p_new_email_key text, p_new_email_masked text)
RETURNS TABLE (outcome text, user_id uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  me uuid := public.app_user_id();
  target uuid;
  phone text;
  last_shop uuid;
  current_email text;
  why text;
BEGIN
  IF me IS NULL OR public.app_admin_role() IS NULL OR public.app_admin_role() NOT IN ('owner', 'support') THEN
    RAISE EXCEPTION 'account_recovery_open: an admin owner or support only' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF public.is_break_glass_user(me) THEN
    RAISE EXCEPTION 'account_recovery_open: not from the break-glass account' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_new_email IS NULL OR p_new_email <> lower(btrim(p_new_email)) OR p_new_email !~ '^[^\s@]+@[^\s@]+\.[^\s@]+$'
     OR char_length(p_new_email) > 254 THEN
    RAISE EXCEPTION 'account_recovery_open: a lower-case email address' USING ERRCODE = 'check_violation';
  END IF;
  SELECT p.user_id, p.phone_hash INTO target, phone
    FROM public.customer_profiles p WHERE p.member_id = p_member_id AND p.erased_at IS NULL;
  IF target IS NULL OR phone IS NULL OR p_phone_hash IS NULL OR phone <> p_phone_hash THEN
    RETURN QUERY SELECT 'mismatch'::text, NULL::uuid;
    RETURN;
  END IF;
  SELECT l.shop_id INTO last_shop
    FROM public.ledger_entries l JOIN public.memberships m ON m.id = l.membership_id
   WHERE m.user_id = target AND l.type IN ('earn', 'redeem')
   ORDER BY l.created_at DESC LIMIT 1;
  IF last_shop IS NULL OR p_shop IS NULL OR last_shop <> p_shop THEN
    RETURN QUERY SELECT 'mismatch'::text, NULL::uuid;
    RETURN;
  END IF;
  -- The proofs hold: from here the admin may learn why the account can't be moved.
  SELECT u.email INTO current_email FROM public.users u WHERE u.id = target FOR UPDATE;
  why := public.account_recovery_ineligible(target);
  IF why IS NOT NULL THEN
    RETURN QUERY SELECT why, target;
    RETURN;
  END IF;
  IF current_email = p_new_email THEN
    RETURN QUERY SELECT 'same_email'::text, target;
    RETURN;
  END IF;
  IF EXISTS (SELECT 1 FROM public.users u WHERE u.email = p_new_email) THEN
    RETURN QUERY SELECT 'email_taken'::text, target;
    RETURN;
  END IF;
  IF EXISTS (SELECT 1 FROM public.account_recoveries r
             WHERE r.user_id = target AND r.status IN ('open', 'approved')) THEN
    RETURN QUERY SELECT 'already_open'::text, target;
    RETURN;
  END IF;
  IF EXISTS (SELECT 1 FROM public.account_recoveries r
             WHERE r.new_email_key = p_new_email_key AND r.status IN ('open', 'approved')) THEN
    RETURN QUERY SELECT 'email_taken'::text, target;
    RETURN;
  END IF;
  BEGIN
    INSERT INTO public.account_recoveries (id, user_id, new_email, new_email_key, new_email_masked, opened_by,
                                           opened_at)
      VALUES (p_id, target, p_new_email, p_new_email_key, p_new_email_masked, me, now());
  EXCEPTION WHEN unique_violation THEN
    -- A request for the same account or address committed in between.
    RETURN QUERY SELECT 'already_open'::text, target;
    RETURN;
  END;
  RETURN QUERY SELECT 'opened'::text, target;
END;
$$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.account_recovery_approve(p_id uuid)
RETURNS TABLE (outcome text, user_id uuid, hold_until timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  me uuid := public.app_user_id();
  r public.account_recoveries%ROWTYPE;
  mine_created timestamptz;
  mine_invited uuid;
  theirs_role public.admin_role;
  theirs_active boolean;
  theirs_created timestamptz;
  theirs_invited uuid;
  why text;
BEGIN
  IF me IS NULL OR public.app_admin_role() IS NULL OR public.app_admin_role() NOT IN ('owner', 'support') THEN
    RAISE EXCEPTION 'account_recovery_approve: an admin owner or support only'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF public.is_break_glass_user(me) THEN
    RAISE EXCEPTION 'account_recovery_approve: not from the break-glass account'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT * INTO r FROM public.account_recoveries x WHERE x.id = p_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'missing'::text, NULL::uuid, NULL::timestamptz;
    RETURN;
  END IF;
  IF r.status <> 'open' THEN
    RETURN QUERY SELECT 'not_open'::text, r.user_id, NULL::timestamptz;
    RETURN;
  END IF;
  IF r.opened_by = me THEN
    RETURN QUERY SELECT 'same_admin'::text, r.user_id, NULL::timestamptz;
    RETURN;
  END IF;
  IF r.new_email_confirmed_at IS NULL THEN
    RETURN QUERY SELECT 'unconfirmed'::text, r.user_id, NULL::timestamptz;
    RETURN;
  END IF;
  SELECT a.created_at, a.invited_by INTO mine_created, mine_invited
    FROM public.admin_members a WHERE a.user_id = me;
  SELECT a.role, a.active, a.created_at, a.invited_by INTO theirs_role, theirs_active, theirs_created, theirs_invited
    FROM public.admin_members a WHERE a.user_id = r.opened_by;
  IF theirs_role IS NULL OR NOT theirs_active OR theirs_role NOT IN ('owner', 'support') THEN
    RETURN QUERY SELECT 'opener_gone'::text, r.user_id, NULL::timestamptz;
    RETURN;
  END IF;
  IF mine_created IS NULL OR mine_created > now() - interval '7 days'
     OR theirs_created > now() - interval '7 days' THEN
    RETURN QUERY SELECT 'admin_too_new'::text, r.user_id, NULL::timestamptz;
    RETURN;
  END IF;
  IF (mine_invited = r.opened_by AND mine_created > now() - interval '30 days')
     OR (theirs_invited = me AND theirs_created > now() - interval '30 days') THEN
    RETURN QUERY SELECT 'invited'::text, r.user_id, NULL::timestamptz;
    RETURN;
  END IF;
  PERFORM 1 FROM public.users u WHERE u.id = r.user_id FOR UPDATE;
  why := public.account_recovery_ineligible(r.user_id);
  IF why IS NOT NULL THEN
    RETURN QUERY SELECT why, r.user_id, NULL::timestamptz;
    RETURN;
  END IF;
  IF EXISTS (SELECT 1 FROM public.users u WHERE u.email = r.new_email) THEN
    RETURN QUERY SELECT 'email_taken'::text, r.user_id, NULL::timestamptz;
    RETURN;
  END IF;
  UPDATE public.account_recoveries x
     SET status = 'approved', approved_by = me, approved_at = now(), hold_until = now() + interval '72 hours'
   WHERE x.id = p_id;
  RETURN QUERY SELECT 'approved'::text, r.user_id, now() + interval '72 hours';
END;
$$;
