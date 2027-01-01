-- P5-14 W6 (follow-up 104): the address of an ended invite goes after 30 days for every kind (COMPLIANCE §2.6). Team
-- invites (`join`) already do; two-step set-up links (`reenrol`) and admin invites need the worker let in, and only for
-- the placeholder an erasure writes. The clean-up itself is `scheduled:staff-invites-sweep`; no row changes here.
-- Also: an invite that was swept, re-sent and gave a password again is looked at again by the credential sweep.
-- Expand only: same signatures, owners and grants (CREATE OR REPLACE keeps them); the running release never does what
-- is newly allowed.
SET lock_timeout = '5s';--> statement-breakpoint

-- ── 1. staff_invites: 0153 §3's body, plus the worker's placeholder on a `reenrol` ────────────────────────────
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
  -- accepting (moz_invite), revoking (the reset, an erasure) and the foreign keys' own writes pass. The worker may put
  -- the placeholder in place of the address 30 days after the link ended (COMPLIANCE §2.6), no other address.
  IF TG_OP = 'UPDATE' AND OLD.kind = 'reenrol'
     AND ((current_user <> 'moz_app' AND (NEW.token_hash IS DISTINCT FROM OLD.token_hash
                                          OR NEW.expires_at IS DISTINCT FROM OLD.expires_at))
          OR (current_user <> 'moz_erasure' AND NEW.email IS DISTINCT FROM OLD.email
              AND NOT (current_user = 'moz_worker'
                       AND NEW.email = 'erased+' || OLD.id::text || '@erased.invalid'
                       AND coalesce(OLD.accepted_at, OLD.revoked_at, OLD.expires_at) < now() - interval '30 days'))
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

-- ── 2. admin_invites: 0086 §2's body, plus what the worker may write ──────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.admin_invites_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_life interval;
BEGIN
  -- The hourly clean-up may only put the placeholder in place of an address 30 days after the invite ended, and close
  -- one that expired unused in the same write: never another address, never an open invite, never a closed one opened.
  IF current_user = 'moz_worker' AND TG_OP = 'UPDATE'
     AND (NEW.email IS DISTINCT FROM OLD.email OR NEW.revoked_at IS DISTINCT FROM OLD.revoked_at)
     AND (NEW.email <> 'erased+' || OLD.id::text || '@erased.invalid'
          OR coalesce(OLD.accepted_at, OLD.revoked_at, OLD.expires_at) >= now() - interval '30 days'
          OR (NEW.revoked_at IS DISTINCT FROM OLD.revoked_at
              AND (OLD.revoked_at IS NOT NULL OR OLD.accepted_at IS NOT NULL))) THEN
    RAISE EXCEPTION 'admin_invites: the worker only clears the address of an invite that ended 30 days ago'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF current_user <> 'moz_app' THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' THEN
    -- A web insert is a `join` invite in the caller's name with no server-owned column; re-enrolment invites come
    -- only from admin_reset_second_factor (design check MEDIUM 4).
    IF NEW.kind <> 'join' OR NEW.target_user_id IS NOT NULL OR NEW.invited_by IS DISTINCT FROM public.app_user_id()
       OR NEW.accepted_at IS NOT NULL OR NEW.accepted_by IS NOT NULL OR NEW.enrolled_user_id IS NOT NULL
       OR NEW.enrolled_session_id IS NOT NULL OR NEW.enrolled_at IS NOT NULL OR NEW.credential_user_id IS NOT NULL
       OR NEW.swept_at IS NOT NULL OR NEW.revoked_at IS NOT NULL OR NEW.revoked_by IS NOT NULL
       OR NEW.send_count <> 1 OR NEW.expires_at <> now() + interval '72 hours' THEN
      RAISE EXCEPTION 'admin_invites: an invite may not set server-owned columns'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF public.admin_email_is_active_admin(NEW.email) THEN
      RAISE EXCEPTION 'admin_invites: that address is already an active admin' USING ERRCODE = 'check_violation',
        CONSTRAINT = 'admin_invites_already_admin';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.accepted_at IS NOT NULL OR OLD.revoked_at IS NOT NULL THEN
    RAISE EXCEPTION 'admin_invites: a closed invite does not change' USING ERRCODE = 'insufficient_privilege';
  END IF;
  v_life := CASE OLD.kind WHEN 'reenrol' THEN interval '24 hours' ELSE interval '72 hours' END;
  -- Re-send: a new token, the full life again, one more send, a finished enrolment forgotten; nothing else.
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
  RAISE EXCEPTION 'admin_invites: the owner may only re-send or revoke an open invite'
    USING ERRCODE = 'insufficient_privilege';
END;
$$;--> statement-breakpoint
GRANT UPDATE (email, revoked_at) ON admin_invites TO moz_worker;--> statement-breakpoint

-- ── 3. A password given again puts the invite back in front of the sweep (0153's and 0086's bodies) ───────────
GRANT UPDATE (swept_at) ON staff_invites TO moz_invite;--> statement-breakpoint
GRANT UPDATE (swept_at) ON admin_invites TO moz_admin_team;--> statement-breakpoint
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
  UPDATE public.staff_invites SET credential_user_id = p_user, swept_at = NULL, updated_at = now()
   WHERE id = v_id;
  RETURN true;
END;
$$;--> statement-breakpoint

CREATE OR REPLACE FUNCTION public.admin_invite_mark_credential(p_hash text, p_user uuid) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_id uuid;
BEGIN
  SELECT i.id INTO v_id
    FROM public.admin_invites i JOIN public.users u ON u.id = p_user
   WHERE i.token_hash = p_hash AND i.kind = 'join' AND i.accepted_at IS NULL AND i.revoked_at IS NULL
     AND now() < i.expires_at AND lower(u.email) = i.email
   FOR UPDATE OF i;
  IF v_id IS NULL THEN
    RETURN false;
  END IF;
  UPDATE public.admin_invites SET credential_user_id = p_user, swept_at = NULL, updated_at = now()
   WHERE id = v_id;
  RETURN true;
END;
$$;
