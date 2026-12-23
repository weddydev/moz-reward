-- P5-14 fu-A-mfareset step A (docs/plans/fu-A-mfareset.md; security design check 23 Dec 2026): a shop owner's or staff
-- member's two-step reset, the database half.
-- * staff_invites gains a kind: `join` (every row so far) or `reenrol`, the 24 h link an active member enrols a new
--   second factor with. It carries no team change. Only admin_reset_staff_second_factor inserts one (guard, any role).
-- * NOT LIVE YET: nobody is granted EXECUTE on that function here. Step C's migration grants it to moz_app once the
--   sign-in walls are in (a password alone must open nothing after a reset), so no `reenrol` can exist before them.
-- * No new role: moz_admin_2fa_reset owns the new definer, moz_invite the invitee's side.
-- * Security review of step A (23 Dec 2026): the guard holds for every role, both resets lock the users row before they
--   delete, the caps are counted here too, and an erasure finds a person's `reenrol` rows by target (§7, §8).
-- contract: expand only. New columns with defaults; the preview keeps its columns and gains two at the end (the release
-- still running reads by name), dropped and created in this one transaction with its owner and grants put back. The
-- DELETEs are inside functions (the reset person's own factors and sessions), none runs with the migration.
SET lock_timeout = '5s';--> statement-breakpoint
CREATE TYPE "public"."staff_invite_kind" AS ENUM('join', 'reenrol');--> statement-breakpoint
ALTER TABLE "staff_invites" ADD COLUMN "kind" "staff_invite_kind" DEFAULT 'join' NOT NULL;--> statement-breakpoint
ALTER TABLE "staff_invites" ADD COLUMN "target_user_id" uuid;--> statement-breakpoint
-- NOT VALID (enforced on every new row; all existing rows are `join` with no target): 0154 validates both.
ALTER TABLE "staff_invites" ADD CONSTRAINT "staff_invites_target_user_id_users_id_fk" FOREIGN KEY ("target_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action NOT VALID;--> statement-breakpoint
ALTER TABLE "staff_invites" ADD CONSTRAINT "staff_invites_target_by_kind" CHECK (("staff_invites"."kind" = 'join') = ("staff_invites"."target_user_id" IS NULL)) NOT VALID;--> statement-breakpoint
-- staff_invites_target_user_idx is built CONCURRENTLY: drizzle/concurrent/0153_*.sql.

-- ── 1. Grants and policies ─────────────────────────────────────────────────────────────────────────────────────
-- moz_admin_2fa_reset: the person's team rows (UPDATE of updated_at only, so FOR UPDATE is allowed), the shop's state,
-- whether the account is usable, and invites it may add as `reenrol` or revoke.
GRANT SELECT (id, shop_id, user_id, role, active, per_award_limit, can_reveal_phone) ON shop_staff TO moz_admin_2fa_reset;--> statement-breakpoint
GRANT UPDATE (updated_at) ON shop_staff TO moz_admin_2fa_reset;--> statement-breakpoint
GRANT SELECT (id, status, closed_at) ON shops TO moz_admin_2fa_reset;--> statement-breakpoint
GRANT SELECT (blocked_at, erased_at) ON users TO moz_admin_2fa_reset;--> statement-breakpoint
GRANT SELECT (user_id, kind, status) ON data_requests TO moz_admin_2fa_reset;--> statement-breakpoint
GRANT SELECT (id, shop_id, email, kind, target_user_id, invited_by, accepted_at, revoked_at, created_at) ON staff_invites TO moz_admin_2fa_reset;--> statement-breakpoint
GRANT INSERT (id, shop_id, email, role, per_award_limit, can_reveal_phone, kind, target_user_id, token_hash, expires_at,
  invited_by) ON staff_invites TO moz_admin_2fa_reset;--> statement-breakpoint
GRANT UPDATE (revoked_at, revoked_by, updated_at) ON staff_invites TO moz_admin_2fa_reset;--> statement-breakpoint
CREATE POLICY shop_staff_2fa_reset_read ON shop_staff AS PERMISSIVE FOR SELECT TO moz_admin_2fa_reset USING (true);--> statement-breakpoint
CREATE POLICY shop_staff_2fa_reset_lock ON shop_staff AS PERMISSIVE FOR UPDATE TO moz_admin_2fa_reset USING (true);--> statement-breakpoint
CREATE POLICY shops_2fa_reset ON shops AS PERMISSIVE FOR SELECT TO moz_admin_2fa_reset USING (true);--> statement-breakpoint
CREATE POLICY data_requests_2fa_reset ON data_requests AS PERMISSIVE FOR SELECT TO moz_admin_2fa_reset USING (true);--> statement-breakpoint
CREATE POLICY staff_invites_2fa_reset_read ON staff_invites AS PERMISSIVE FOR SELECT TO moz_admin_2fa_reset
  USING (true);--> statement-breakpoint
CREATE POLICY staff_invites_2fa_reset_add ON staff_invites AS PERMISSIVE FOR INSERT TO moz_admin_2fa_reset
  WITH CHECK (kind = 'reenrol');--> statement-breakpoint
CREATE POLICY staff_invites_2fa_reset_revoke ON staff_invites AS PERMISSIVE FOR UPDATE TO moz_admin_2fa_reset
  USING (accepted_at IS NULL AND revoked_at IS NULL) WITH CHECK (revoked_at IS NOT NULL);--> statement-breakpoint
-- moz_invite (the invitee's definers): the kind and target, the shop's closing date, and ending the person's sessions
-- when a `reenrol` is accepted.
GRANT SELECT (kind, target_user_id) ON staff_invites TO moz_invite;--> statement-breakpoint
GRANT SELECT (closed_at) ON shops TO moz_invite;--> statement-breakpoint
GRANT SELECT (user_id), DELETE ON sessions TO moz_invite;--> statement-breakpoint
CREATE POLICY sessions_invite_read ON sessions AS PERMISSIVE FOR SELECT TO moz_invite USING (true);--> statement-breakpoint
CREATE POLICY sessions_invite_end ON sessions AS PERMISSIVE FOR DELETE TO moz_invite USING (true);--> statement-breakpoint

-- ── 2. The other write paths are for `join` invites only (0053, 0055 and 0057's rules, plus the kind) ───────────
ALTER POLICY staff_invites_admin_activate ON staff_invites
  WITH CHECK ((SELECT app_admin_role()) IN ('owner', 'finance') AND role = 'owner' AND kind = 'join'
              AND app_activating(shop_id));--> statement-breakpoint
ALTER POLICY staff_invites_admin_reissue ON staff_invites
  USING (role = 'owner' AND kind = 'join'
         AND ((SELECT app_admin_role()) IN ('owner', 'support')
              OR ((SELECT app_admin_role()) = 'finance' AND invited_by = (SELECT app_user_id())))
         AND NOT EXISTS (SELECT 1 FROM shop_staff s WHERE s.shop_id = staff_invites.shop_id AND s.role = 'owner' AND s.active))
  WITH CHECK (role = 'owner' AND kind = 'join' AND revoked_at IS NULL
              AND (SELECT app_admin_role()) IN ('owner', 'support', 'finance'));--> statement-breakpoint
-- The mail job runs as the admin owner who made the link and puts the token it mails on it (the guard says how).
CREATE POLICY staff_invites_admin_reenrol_mail ON staff_invites AS PERMISSIVE FOR UPDATE TO moz_app
  USING (kind = 'reenrol' AND (SELECT app_admin_role()) = 'owner' AND invited_by = (SELECT app_user_id())
         AND accepted_at IS NULL AND revoked_at IS NULL AND enrolled_at IS NULL)
  WITH CHECK (kind = 'reenrol' AND (SELECT app_admin_role()) = 'owner' AND invited_by = (SELECT app_user_id())
              AND accepted_at IS NULL AND revoked_at IS NULL AND enrolled_at IS NULL);--> statement-breakpoint
GRANT SELECT (kind) ON staff_invites TO moz_rls;--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.owner_invite_plan(p_invite_id uuid)
RETURNS TABLE (plan_type text, expires_on date)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
#variable_conflict use_column
BEGIN
  IF public.app_scope() IS DISTINCT FROM 'admin'
     OR public.app_admin_role() IS NULL
     OR public.app_admin_role() NOT IN ('owner', 'finance', 'support') THEN
    RAISE EXCEPTION 'owner_invite_plan: not an admin re-sender' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
  SELECT p.type, p.expires_on
    FROM public.staff_invites i
    JOIN public.plans p ON p.shop_id = i.shop_id
   WHERE i.id = p_invite_id
     AND i.role = 'owner'
     AND i.kind = 'join'
     AND i.accepted_at IS NULL
     AND i.revoked_at IS NULL;
END;
$$;--> statement-breakpoint

-- ── 3. The guard (0042 §3's body, plus the kind) ──────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.staff_invites_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_life interval;
BEGIN
  -- P5-14: a `reenrol` comes only from admin_reset_staff_second_factor (whose owner writes nothing else here), and
  -- what an invite is for never changes, whoever asks.
  IF TG_OP = 'INSERT' AND (NEW.kind = 'reenrol') <> (current_user = 'moz_admin_2fa_reset') THEN
    RAISE EXCEPTION 'staff_invites: a re-enrolment comes only from a two-step reset'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF TG_OP = 'UPDATE' AND (NEW.kind IS DISTINCT FROM OLD.kind
                           OR NEW.target_user_id IS DISTINCT FROM OLD.target_user_id) THEN
    RAISE EXCEPTION 'staff_invites: an invite''s kind and target never change'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- A `reenrol` is as good as its token, address and dates, so these hold for every role, BYPASSRLS ones and the
  -- table's owner included: the token and expiry move only as moz_app (the rotation below), the address only in an
  -- erasure, the sender only to NULL (their account deleted), and a closed link never opens again. Enrolling and
  -- accepting (moz_invite), revoking (the reset, an erasure) and the foreign keys' own writes pass.
  IF TG_OP = 'UPDATE' AND OLD.kind = 'reenrol'
     AND ((current_user <> 'moz_app' AND (NEW.token_hash IS DISTINCT FROM OLD.token_hash
                                          OR NEW.expires_at IS DISTINCT FROM OLD.expires_at))
          OR (current_user <> 'moz_erasure' AND NEW.email IS DISTINCT FROM OLD.email)
          OR (NEW.invited_by IS NOT NULL AND NEW.invited_by IS DISTINCT FROM OLD.invited_by)
          OR (OLD.revoked_at IS NOT NULL AND NEW.revoked_at IS DISTINCT FROM OLD.revoked_at)
          OR (OLD.accepted_at IS NOT NULL AND NEW.accepted_at IS DISTINCT FROM OLD.accepted_at)
          OR NEW.shop_id IS DISTINCT FROM OLD.shop_id
          OR NEW.created_at IS DISTINCT FROM OLD.created_at) THEN
    RAISE EXCEPTION 'staff_invites: a re-enrolment link does not change this way'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF current_user <> 'moz_app' THEN
    RETURN NEW;
  END IF;
  -- The owner sets what the invite offers and who sent it; the enrolment, credential and acceptance columns belong
  -- to the definers, the sweep column to the worker.
  IF TG_OP = 'INSERT' THEN
    IF NEW.invited_by IS DISTINCT FROM public.app_user_id() OR NEW.accepted_at IS NOT NULL
       OR NEW.accepted_by IS NOT NULL OR NEW.enrolled_user_id IS NOT NULL OR NEW.enrolled_session_id IS NOT NULL
       OR NEW.enrolled_at IS NOT NULL OR NEW.credential_user_id IS NOT NULL OR NEW.swept_at IS NOT NULL
       OR NEW.revoked_at IS NOT NULL OR NEW.revoked_by IS NOT NULL OR NEW.send_count <> 1
       OR NEW.expires_at <> now() + interval '7 days' THEN
      RAISE EXCEPTION 'staff_invites: an invite may not set server-owned columns'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.accepted_at IS NOT NULL OR OLD.revoked_at IS NOT NULL THEN
    RAISE EXCEPTION 'staff_invites: a closed invite does not change' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- Re-send: a new token, the full life again, one more send, a finished enrolment forgotten; nothing else. A
  -- `reenrol` is only ever mailed: by the admin owner who made it, for 24 h, while it is live, unused and at most 24 h
  -- old (so rotating can't keep one alive).
  v_life := interval '7 days';
  IF OLD.kind = 'reenrol' THEN
    v_life := interval '24 hours';
    IF NEW.token_hash <> OLD.token_hash
       AND (public.app_admin_role() IS DISTINCT FROM 'owner' OR OLD.invited_by IS DISTINCT FROM public.app_user_id()
            OR OLD.enrolled_at IS NOT NULL OR now() >= OLD.expires_at
            OR now() > OLD.created_at + interval '24 hours') THEN
      RAISE EXCEPTION 'staff_invites: a re-enrolment link is not re-sent' USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;
  IF NEW.token_hash <> OLD.token_hash AND NEW.expires_at = now() + v_life
     AND NEW.send_count = OLD.send_count + 1 AND NEW.enrolled_user_id IS NULL
     AND NEW.enrolled_session_id IS NULL AND NEW.enrolled_at IS NULL
     AND (to_jsonb(NEW) - ARRAY['token_hash', 'expires_at', 'send_count', 'enrolled_user_id', 'enrolled_session_id',
                                'enrolled_at', 'updated_at'])
         IS NOT DISTINCT FROM (to_jsonb(OLD) - ARRAY['token_hash', 'expires_at', 'send_count', 'enrolled_user_id',
                                                     'enrolled_session_id', 'enrolled_at', 'updated_at']) THEN
    RETURN NEW;
  END IF;
  -- Revoke: stamped now, by the caller, nothing else.
  IF NEW.revoked_at = now() AND NEW.revoked_by = public.app_user_id()
     AND (to_jsonb(NEW) - ARRAY['revoked_at', 'revoked_by', 'updated_at'])
         IS NOT DISTINCT FROM (to_jsonb(OLD) - ARRAY['revoked_at', 'revoked_by', 'updated_at']) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'staff_invites: the owner may only re-send or revoke an open invite'
    USING ERRCODE = 'insufficient_privilege';
END;
$$;--> statement-breakpoint

-- ── 4. The invitee's definers re-check a `reenrol` each time (rule 5) ──────────────────────────────────────────
-- Whether a `reenrol` for p_target at p_shop, sent to p_email, may still be used: the same address, active on that
-- team, no admin row, not blocked, erased or leaving, and the shop open or in its 30 redeem-only days (the team still
-- signs in then). Runs with its caller's rights: only moz_invite's definers call it.
CREATE FUNCTION public.staff_reenrol_usable(p_shop uuid, p_target uuid, p_email text) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM public.users u
                  WHERE u.id = p_target AND lower(u.email) = p_email AND u.blocked_at IS NULL AND u.erased_at IS NULL)
     AND EXISTS (SELECT 1 FROM public.shop_staff s
                  WHERE s.shop_id = p_shop AND s.user_id = p_target AND s.active)
     AND EXISTS (SELECT 1 FROM public.shops s
                  WHERE s.id = p_shop
                    AND (s.status <> 'closed' OR coalesce(s.closed_at > now() - interval '30 days', false)))
     AND NOT EXISTS (SELECT 1 FROM public.admin_members a WHERE a.user_id = p_target)
     AND NOT EXISTS (SELECT 1 FROM public.data_requests d
                      WHERE d.user_id = p_target AND d.kind = 'deletion' AND d.status = 'pending');
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.staff_reenrol_usable(uuid, uuid, text) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.staff_reenrol_usable(uuid, uuid, text) TO moz_invite;--> statement-breakpoint

-- 0042's preview plus the kind and target. A `reenrol` that can't be used any more answers as a revoked link.
DROP FUNCTION public.staff_invite_preview(text);--> statement-breakpoint
CREATE FUNCTION public.staff_invite_preview(p_hash text)
RETURNS TABLE (status text, invite_id uuid, shop_name text, role text, email text, expires_at timestamptz,
               kind text, target_user_id uuid)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  r record;
BEGIN
  IF p_hash IS NOT NULL AND p_hash ~ '^[A-Za-z0-9_-]{43}$' THEN
    SELECT i.id, i.shop_id, i.email, i.role::text AS role, i.kind::text AS kind, i.target_user_id, i.expires_at,
           i.accepted_at, i.revoked_at, s.name, s.status
      INTO r
      FROM public.staff_invites i JOIN public.shops s ON s.id = i.shop_id
     WHERE i.token_hash = p_hash;
  END IF;
  IF p_hash IS NULL OR p_hash !~ '^[A-Za-z0-9_-]{43}$' OR NOT FOUND THEN
    RETURN QUERY SELECT 'unknown'::text, NULL::uuid, NULL::text, NULL::text, NULL::text, NULL::timestamptz,
      NULL::text, NULL::uuid;
    RETURN;
  END IF;
  RETURN QUERY SELECT
    CASE WHEN r.accepted_at IS NOT NULL THEN 'accepted'
         WHEN r.revoked_at IS NOT NULL THEN 'revoked'
         WHEN r.kind = 'join' AND r.status = 'closed' THEN 'shop_closed'
         WHEN now() >= r.expires_at THEN 'expired'
         WHEN r.kind = 'reenrol' AND NOT public.staff_reenrol_usable(r.shop_id, r.target_user_id, r.email)
           THEN 'revoked'
         ELSE 'open' END,
    r.id, r.name, r.role, r.email, r.expires_at, r.kind, r.target_user_id;
END;
$$;--> statement-breakpoint

-- 0042's bodies: a password is only ever given under a `join`.
CREATE OR REPLACE FUNCTION public.staff_invite_mark_credential(p_hash text, p_user uuid) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_id uuid;
BEGIN
  SELECT i.id INTO v_id
    FROM public.staff_invites i JOIN public.users u ON u.id = p_user
   WHERE i.token_hash = p_hash AND i.kind = 'join' AND i.accepted_at IS NULL AND i.revoked_at IS NULL
     AND now() < i.expires_at AND lower(u.email) = i.email
   FOR UPDATE OF i;
  IF v_id IS NULL THEN
    RETURN false;
  END IF;
  UPDATE public.staff_invites SET credential_user_id = p_user, updated_at = now() WHERE id = v_id;
  RETURN true;
END;
$$;--> statement-breakpoint

-- An active team member enrols only under a `reenrol` made for them, never under another shop's `join` (rule 5).
CREATE OR REPLACE FUNCTION public.staff_invite_mark_enrolled(p_hash text, p_user uuid, p_session uuid)
RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_id uuid;
BEGIN
  IF p_session IS NULL THEN
    RETURN false;
  END IF;
  SELECT i.id INTO v_id
    FROM public.staff_invites i JOIN public.users u ON u.id = p_user
   WHERE i.token_hash = p_hash AND i.accepted_at IS NULL AND i.revoked_at IS NULL AND now() < i.expires_at
     AND lower(u.email) = i.email AND u.two_factor_enabled
     AND EXISTS (SELECT 1 FROM public.two_factors t WHERE t.user_id = p_user AND t.verified)
     AND CASE i.kind
           WHEN 'reenrol' THEN i.target_user_id = p_user
                               AND public.staff_reenrol_usable(i.shop_id, i.target_user_id, i.email)
           ELSE NOT EXISTS (SELECT 1 FROM public.shop_staff s WHERE s.user_id = p_user AND s.active)
         END
   FOR UPDATE OF i;
  IF v_id IS NULL THEN
    RETURN false;
  END IF;
  UPDATE public.staff_invites
     SET enrolled_user_id = p_user, enrolled_session_id = p_session, enrolled_at = now(), updated_at = now()
   WHERE id = v_id;
  RETURN true;
END;
$$;--> statement-breakpoint

-- 0086 §8's body. A `reenrol` is accepted only by its target, changes nothing on the team and ends their sessions.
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

-- ── 5. The reset (moz_admin_2fa_reset; EXECUTE for nobody until step C) ────────────────────────────────────────
-- An active admin owner resets one active member of p_shop. Locks: the account's invite lock (0086 L3), then all the
-- person's team rows, then invites. Refusals change nothing: 'self'; 'admin' (any admin row, the break-glass one
-- included); 'not_member' (not active at p_shop); 'owner_elsewhere' (staff here, an active owner of another shop: reset
-- from that shop); 'unavailable' (blocked, erased or leaving); 'shop_closed' (past the 30 redeem-only days); 'limited'
-- (rule 7's 24 h caps, whatever the web's limiter says: 3 per person, 10 per admin owner, 20 in all, counted under one
-- lock). The users row is locked before anything is deleted: a session being inserted holds or waits for that row
-- (its foreign key), so it is either committed and deleted here, or inserted after this commits, where
-- session.create.after sees the factor gone and ends it.
-- 'reset': every open invite for this shop and address (expired ones hold the unique index too) and every open
-- `reenrol` of the person revoked; TOTP and backup codes, passkeys, trusted devices and sessions deleted;
-- two_factor_enabled off; a 24 h `reenrol` added with the caller's token hash.
CREATE FUNCTION public.admin_reset_staff_second_factor(p_shop uuid, p_user uuid, p_invite_id uuid, p_token_hash text)
RETURNS TABLE (status text, revoked_invites integer, other_shops integer)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  me uuid := public.app_user_id();
  v_member record;
  v_email text;
  v_closed boolean;
  v_recent record;
  v_revoked integer;
  v_others integer;
BEGIN
  IF public.app_admin_role() IS DISTINCT FROM 'owner' OR me IS NULL THEN
    RAISE EXCEPTION 'admin_reset_staff_second_factor: admin owners only' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_token_hash IS NULL OR p_token_hash !~ '^[A-Za-z0-9_-]{43}$' OR p_invite_id IS NULL
     OR p_shop IS NULL OR p_user IS NULL THEN
    RAISE EXCEPTION 'admin_reset_staff_second_factor: bad input' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF p_user = me THEN
    RETURN QUERY SELECT 'self'::text, 0, 0;
    RETURN;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('invite_accept:' || p_user::text, 0));
  PERFORM 1 FROM public.shop_staff s WHERE s.user_id = p_user ORDER BY s.id FOR UPDATE;
  IF EXISTS (SELECT 1 FROM public.admin_members a WHERE a.user_id = p_user) THEN
    RETURN QUERY SELECT 'admin'::text, 0, 0;
    RETURN;
  END IF;
  SELECT s.role, s.per_award_limit, s.can_reveal_phone INTO v_member
    FROM public.shop_staff s WHERE s.shop_id = p_shop AND s.user_id = p_user AND s.active;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'not_member'::text, 0, 0;
    RETURN;
  END IF;
  IF v_member.role <> 'owner' AND EXISTS (
       SELECT 1 FROM public.shop_staff s
        WHERE s.user_id = p_user AND s.shop_id <> p_shop AND s.role = 'owner' AND s.active) THEN
    RETURN QUERY SELECT 'owner_elsewhere'::text, 0, 0;
    RETURN;
  END IF;
  SELECT lower(u.email) INTO v_email FROM public.users u
   WHERE u.id = p_user AND u.blocked_at IS NULL AND u.erased_at IS NULL FOR UPDATE;
  IF v_email IS NULL OR EXISTS (SELECT 1 FROM public.data_requests d
                                 WHERE d.user_id = p_user AND d.kind = 'deletion' AND d.status = 'pending') THEN
    RETURN QUERY SELECT 'unavailable'::text, 0, 0;
    RETURN;
  END IF;
  SELECT s.status = 'closed' AND NOT coalesce(s.closed_at > now() - interval '30 days', false) INTO v_closed
    FROM public.shops s WHERE s.id = p_shop;
  IF v_closed IS DISTINCT FROM false THEN
    RETURN QUERY SELECT 'shop_closed'::text, 0, 0;
    RETURN;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('staff_second_factor_resets', 0));
  SELECT count(*) FILTER (WHERE x.target_user_id = p_user) AS person, count(*) FILTER (WHERE x.invited_by = me) AS admin,
         count(*) AS total
    INTO v_recent FROM public.staff_invites x
   WHERE x.kind = 'reenrol' AND x.created_at > now() - interval '24 hours';
  IF v_recent.person >= 3 OR v_recent.admin >= 10 OR v_recent.total >= 20 THEN
    RETURN QUERY SELECT 'limited'::text, 0, 0;
    RETURN;
  END IF;
  SELECT count(*)::integer INTO v_others FROM public.shop_staff s
   WHERE s.user_id = p_user AND s.shop_id <> p_shop AND s.active;
  UPDATE public.staff_invites x SET revoked_at = now(), revoked_by = me, updated_at = now()
   WHERE x.accepted_at IS NULL AND x.revoked_at IS NULL
     AND ((x.shop_id = p_shop AND x.email = v_email) OR (x.kind = 'reenrol' AND x.target_user_id = p_user));
  GET DIAGNOSTICS v_revoked = ROW_COUNT;
  DELETE FROM public.two_factors t WHERE t.user_id = p_user;
  DELETE FROM public.passkeys p WHERE p.user_id = p_user;
  DELETE FROM public.verifications v WHERE v.identifier LIKE 'trust-device-%' AND v.value = p_user::text;
  DELETE FROM public.sessions s WHERE s.user_id = p_user;
  UPDATE public.users u SET two_factor_enabled = false WHERE u.id = p_user;
  INSERT INTO public.staff_invites (id, shop_id, email, role, per_award_limit, can_reveal_phone, kind, target_user_id,
                                    token_hash, expires_at, invited_by)
  VALUES (p_invite_id, p_shop, v_email, v_member.role, v_member.per_award_limit, v_member.can_reveal_phone, 'reenrol',
          p_user, p_token_hash, now() + interval '24 hours', me);
  RETURN QUERY SELECT 'reset'::text, v_revoked, v_others;
END;
$$;--> statement-breakpoint

-- ── 6. Owners and grants (KI-120: CREATE on the schema only for the owner change) ──────────────────────────────
GRANT CREATE ON SCHEMA public TO moz_invite;--> statement-breakpoint
ALTER FUNCTION public.staff_invite_preview(text) OWNER TO moz_invite;--> statement-breakpoint
REVOKE CREATE ON SCHEMA public FROM moz_invite;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.staff_invite_preview(text) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.staff_invite_preview(text) TO moz_auth;--> statement-breakpoint
GRANT CREATE ON SCHEMA public TO moz_admin_2fa_reset;--> statement-breakpoint
ALTER FUNCTION public.admin_reset_staff_second_factor(uuid, uuid, uuid, text) OWNER TO moz_admin_2fa_reset;--> statement-breakpoint
REVOKE CREATE ON SCHEMA public FROM moz_admin_2fa_reset;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.admin_reset_staff_second_factor(uuid, uuid, uuid, text) FROM PUBLIC;--> statement-breakpoint

-- ── 7. The admin team's reset (0142 §3's body word for word) locks the users row too, for the same reason as §5 ───
CREATE OR REPLACE FUNCTION public.admin_reset_second_factor(p_user uuid, p_invite_id uuid, p_token_hash text)
RETURNS TABLE (status text, email text, revoked_invites integer)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  me uuid := public.app_user_id();
  v_member record;
  v_email text;
  v_revoked integer;
BEGIN
  IF public.app_admin_role() IS DISTINCT FROM 'owner' OR me IS NULL THEN
    RAISE EXCEPTION 'admin_reset_second_factor: admin owners only' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_user IS NULL OR p_user = me THEN
    RETURN QUERY SELECT 'self'::text, NULL::text, 0;
    RETURN;
  END IF;
  IF p_token_hash IS NULL OR p_token_hash !~ '^[A-Za-z0-9_-]{43}$' OR p_invite_id IS NULL THEN
    RAISE EXCEPTION 'admin_reset_second_factor: bad token hash' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  SELECT a.user_id, a.role, a.active, a.break_glass INTO v_member
    FROM public.admin_members a WHERE a.user_id = p_user FOR UPDATE;
  IF NOT FOUND OR NOT v_member.active THEN
    RETURN QUERY SELECT 'not_admin'::text, NULL::text, 0;
    RETURN;
  END IF;
  IF v_member.break_glass THEN
    RETURN QUERY SELECT 'sealed'::text, NULL::text, 0;
    RETURN;
  END IF;
  SELECT lower(u.email) INTO v_email FROM public.users u WHERE u.id = p_user FOR UPDATE;
  UPDATE public.admin_invites x SET revoked_at = now(), revoked_by = me, updated_at = now()
   WHERE x.email = v_email AND x.accepted_at IS NULL AND x.revoked_at IS NULL;
  GET DIAGNOSTICS v_revoked = ROW_COUNT;
  DELETE FROM public.two_factors t WHERE t.user_id = p_user;
  DELETE FROM public.passkeys p WHERE p.user_id = p_user;
  DELETE FROM public.verifications v WHERE v.identifier LIKE 'trust-device-%' AND v.value = p_user::text;
  DELETE FROM public.sessions s WHERE s.user_id = p_user;
  UPDATE public.users u SET two_factor_enabled = false WHERE u.id = p_user;
  INSERT INTO public.admin_invites (id, email, role, kind, target_user_id, token_hash, expires_at, invited_by)
  VALUES (p_invite_id, v_email, v_member.role, 'reenrol', p_user, p_token_hash, now() + interval '24 hours', me);
  RETURN QUERY SELECT 'reset'::text, v_email, v_revoked;
END;
$$;--> statement-breakpoint

-- ── 8. An erasure (0120's body word for word) also takes the `reenrol` rows made for the person, whatever address they
--    carry (theirs may have changed since) ────────────────────────────────────────────────────────────────────────
GRANT SELECT (target_user_id) ON staff_invites TO moz_erasure;--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.customer_erase(p_request uuid)
RETURNS TABLE (outcome text, user_id uuid, counts jsonb)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  r record;
  u record;
  o record;
  v_email text;
  v_user uuid;
  n_sessions integer;
  n_codes integer;
  n_requests integer;
  n_exports integer;
  n_recoveries integer;
  n_staff integer;
  n_notes integer;
  n_notices integer;
  n_invites integer;
  n_admin_invites integer;
  n_photos integer;
  n_redacted integer;
  n_dead integer;
  n_saved integer;
  n_private integer;
  n_feedback integer;
  n_replies integer;
BEGIN
  SELECT d.id, d.user_id, d.kind, d.status INTO r FROM public.data_requests d WHERE d.id = p_request FOR UPDATE;
  IF NOT FOUND OR r.kind <> 'deletion' THEN
    RETURN QUERY SELECT 'invalid'::text, NULL::uuid, NULL::jsonb;
    RETURN;
  END IF;
  v_user := r.user_id;
  SELECT x.id, x.email, x.erased_at INTO u FROM public.users x WHERE x.id = v_user FOR UPDATE;
  IF FOUND AND u.erased_at IS NOT NULL THEN
    IF r.status = 'pending' THEN
      UPDATE public.data_requests d SET status = 'completed', finished_at = now() WHERE d.id = p_request;
    END IF;
    RETURN QUERY SELECT 'already'::text, v_user, NULL::jsonb;
    RETURN;
  END IF;
  IF NOT FOUND OR r.status <> 'pending' THEN
    RETURN QUERY SELECT 'not_pending'::text, v_user, NULL::jsonb;
    RETURN;
  END IF;
  IF EXISTS (SELECT 1 FROM public.admin_members a WHERE a.user_id = v_user) THEN
    RETURN QUERY SELECT 'admin'::text, v_user, NULL::jsonb;
    RETURN;
  END IF;
  -- [12] C-122: the only active owner of a shop that isn't closed can't be erased. Each shop's owners are locked the
  -- way the last-owner trigger locks them (advisory lock, then the other owners FOR UPDATE), so a concurrent
  -- transfer or demotion can't slip between this check and the delete below.
  FOR o IN SELECT s.id, s.shop_id FROM public.shop_staff s JOIN public.shops sh ON sh.id = s.shop_id
            WHERE s.user_id = v_user AND s.role = 'owner' AND s.active AND sh.status <> 'closed'
            ORDER BY s.shop_id LOOP
    PERFORM pg_advisory_xact_lock(hashtextextended('shop_owners:' || o.shop_id::text, 0));
    IF public.shop_lock_other_owners(o.shop_id, o.id) < 1 THEN
      RETURN QUERY SELECT 'sole_owner'::text, v_user, NULL::jsonb;
      RETURN;
    END IF;
  END LOOP;

  v_email := lower(u.email);
  -- The confirmation goes to the old address once (the job deletes this row when it has sent it).
  INSERT INTO public.erasure_notices (request_id, email) VALUES (p_request, v_email);

  -- Sign-in: every way in goes. [4] Better Auth keeps a link's address (or the user id) in `value`.
  DELETE FROM public.accounts a WHERE a.user_id = v_user;
  DELETE FROM public.two_factors t WHERE t.user_id = v_user;
  DELETE FROM public.passkeys p WHERE p.user_id = v_user;
  DELETE FROM public.sessions s WHERE s.user_id = v_user;
  GET DIAGNOSTICS n_sessions = ROW_COUNT;
  DELETE FROM public.verifications v
   WHERE public.erasure_names_email(v.identifier, v_email) OR public.erasure_names_email(v.value, v_email)
      OR strpos(coalesce(v.value, ''), v_user::text) > 0;

  -- The person: anonymised in place (the ids stay, so ledger and audit rows keep pointing at a pseudonym).
  UPDATE public.users x
     SET name = 'Former member', email = 'erased+' || v_user::text || '@erased.invalid', email_verified = false,
         image = NULL, two_factor_enabled = false, erased_at = now()
   WHERE x.id = v_user;
  UPDATE public.customer_profiles p
     SET full_name = 'Former member', phone_enc = NULL, phone_key_id = NULL, phone_hash = NULL,
         birthday_day = NULL, birthday_month = NULL, sound_on = NULL, reduce_motion = NULL,
         is_adult_confirmed = false, adult_confirmed_at = NULL, age_declared_at = NULL, erased_at = now()
   WHERE p.user_id = v_user;
  -- [9] the admins' block reasons are free text about the person.
  UPDATE public.account_blocks b SET reason = NULL, unblock_reason = NULL
   WHERE b.user_id = v_user AND (b.reason IS NOT NULL OR b.unblock_reason IS NOT NULL);
  -- C-115: the shops' notes about them (free text).
  DELETE FROM public.member_notes n WHERE n.member_user_id = v_user;
  GET DIAGNOSTICS n_notes = ROW_COUNT;

  -- Nothing new happens for them: live codes voided, open requests cancelled (and a shop's note on any request
  -- of theirs dropped: free text), open exports cancelled and ready ones' links ended [11], live recoveries cancelled.
  UPDATE public.redemption_codes c SET status = 'voided', voided_at = now(), void_reason = 'erased'
   WHERE c.status = 'live' AND c.membership_id IN (SELECT m.id FROM public.memberships m WHERE m.user_id = v_user);
  GET DIAGNOSTICS n_codes = ROW_COUNT;
  UPDATE public.point_requests q SET status = 'cancelled', decided_at = now()
   WHERE q.user_id = v_user AND q.status IN ('pending', 'awaiting_owner');
  GET DIAGNOSTICS n_requests = ROW_COUNT;
  UPDATE public.point_requests q SET reject_note = NULL WHERE q.user_id = v_user AND q.reject_note IS NOT NULL;
  UPDATE public.data_requests d SET status = 'cancelled', finished_at = now()
   WHERE d.user_id = v_user AND d.kind = 'export' AND d.status = 'pending';
  GET DIAGNOSTICS n_exports = ROW_COUNT;
  UPDATE public.data_requests d SET link_token_hash = NULL, link_expires_at = NULL
   WHERE d.user_id = v_user AND d.kind = 'export' AND d.link_token_hash IS NOT NULL;
  UPDATE public.account_recoveries a
     SET status = 'cancelled', cancelled_at = now(), cancel_source = 'erasure', new_email = NULL,
         confirm_token_hash = NULL, cancel_token_hash = NULL
   WHERE a.user_id = v_user AND a.status IN ('open', 'approved');
  GET DIAGNOSTICS n_recoveries = ROW_COUNT;
  -- Every request of theirs (all ended now) loses the addresses: the old one, the new one's key and masked form.
  UPDATE public.account_recoveries a
     SET old_email = NULL, new_email_masked = 'erased',
         new_email_key = substr(md5(a.id::text || clock_timestamp()::text || random()::text), 1, 22)
   WHERE a.user_id = v_user;

  -- Teams: every row goes, except a closed shop's last active owner (the last-owner trigger keeps that one) [12].
  DELETE FROM public.shop_staff s
   WHERE s.user_id = v_user
     AND NOT (s.role = 'owner' AND s.active
              AND EXISTS (SELECT 1 FROM public.shops sh WHERE sh.id = s.shop_id AND sh.status = 'closed')
              AND NOT EXISTS (SELECT 1 FROM public.shop_staff x
                               WHERE x.shop_id = s.shop_id AND x.role = 'owner' AND x.active AND x.id <> s.id));
  GET DIAGNOSTICS n_staff = ROW_COUNT;
  -- [4] Invites to the old address, and re-enrolment links made for them (P5-14): open ones revoked; every one's address replaced.
  UPDATE public.staff_invites i SET revoked_at = now(), updated_at = now()
   WHERE (i.email = v_email OR i.target_user_id = v_user) AND i.accepted_at IS NULL AND i.revoked_at IS NULL;
  UPDATE public.staff_invites i SET email = 'erased+' || i.id::text || '@erased.invalid', updated_at = now()
   WHERE i.email = v_email OR i.target_user_id = v_user;
  GET DIAGNOSTICS n_invites = ROW_COUNT;
  -- P2-C close (P2-15 security review M-1): admin team invites to the old address, the same way. An accepted one
  -- belongs to an admin, who is refused above, or to a former admin, whose address goes all the same.
  UPDATE public.admin_invites i SET revoked_at = now(), updated_at = now()
   WHERE i.email = v_email AND i.accepted_at IS NULL AND i.revoked_at IS NULL;
  UPDATE public.admin_invites i SET email = 'erased+' || i.id::text || '@erased.invalid', updated_at = now()
   WHERE i.email = v_email;
  GET DIAGNOSTICS n_admin_invites = ROW_COUNT;

  -- Their own notices go; queued and dead-lettered jobs carry ids only, but any that name the address are redacted.
  DELETE FROM public.notifications n WHERE n.user_id = v_user;
  GET DIAGNOSTICS n_notices = ROW_COUNT;
  -- C-200: their saved offers (bookmarks: their own preference, nothing a shop or the ledger needs).
  DELETE FROM public.saved_offers so WHERE so.user_id = v_user;
  GET DIAGNOSTICS n_saved = ROW_COUNT;
  -- C-204: the private offers they were sent (their own Accept / Skip; the shop never reads them). Their claims stay,
  -- pseudonymous like the ledger (the offer's stock and per-customer limit count them); their live claim codes were
  -- voided with the redeem codes above (C-71's rule, as on leaving).
  DELETE FROM public.private_offers po
   WHERE po.membership_id IN (SELECT m.id FROM public.memberships m WHERE m.user_id = v_user);
  GET DIAGNOSTICS n_private = ROW_COUNT;
  -- P3-01: the words of their private feedback go; its rating, chips and date stay with the shop.
  UPDATE public.feedback f SET note = NULL
   WHERE f.note IS NOT NULL
     AND f.membership_id IN (SELECT m.id FROM public.memberships m WHERE m.user_id = v_user);
  GET DIAGNOSTICS n_feedback = ROW_COUNT;
  -- P3-03: so do the words of the shops' replies to it (they may name the customer).
  UPDATE public.feedback_replies fr SET body = NULL
   WHERE fr.body IS NOT NULL
     AND fr.feedback_id IN (SELECT f.id FROM public.feedback f JOIN public.memberships m ON m.id = f.membership_id
                             WHERE m.user_id = v_user);
  GET DIAGNOSTICS n_replies = ROW_COUNT;
  UPDATE public.outbox x SET payload = '{"redacted":"erasure"}'::jsonb, last_error = NULL
   WHERE public.erasure_names_email(x.payload::text, v_email) OR public.erasure_names_email(x.last_error, v_email);
  GET DIAGNOSTICS n_redacted = ROW_COUNT;
  UPDATE public.failed_jobs f SET payload = '{"redacted":"erasure"}'::jsonb, error = '[redacted]'
   WHERE public.erasure_names_email(f.payload::text, v_email) OR public.erasure_names_email(f.error, v_email);
  GET DIAGNOSTICS n_dead = ROW_COUNT;

  -- Receipt photos: released now; the job deletes their files after the commit (the hourly sweep if it can't).
  UPDATE public.uploads up SET released_at = now()
   WHERE up.status = 'ready' AND up.released_at IS NULL
     AND up.id IN (SELECT rc.photo_upload_id FROM public.receipts rc
                    WHERE rc.photo_upload_id IS NOT NULL
                      AND rc.membership_id IN (SELECT m.id FROM public.memberships m WHERE m.user_id = v_user));
  GET DIAGNOSTICS n_photos = ROW_COUNT;

  UPDATE public.data_requests d SET status = 'completed', finished_at = now() WHERE d.id = p_request;
  RETURN QUERY SELECT 'erased'::text, v_user, jsonb_build_object(
    'sessions', n_sessions, 'codes', n_codes, 'requests', n_requests, 'exports', n_exports,
    'recoveries', n_recoveries, 'teams', n_staff, 'notes', n_notes, 'notices', n_notices, 'invites', n_invites,
    'photos', n_photos, 'redactedJobs', n_redacted + n_dead, 'savedOffers', n_saved,
    'privateOffers', n_private, 'feedbackNotes', n_feedback,
    'feedbackReplies', n_replies, 'adminInvites', n_admin_invites);
END;
$$;
