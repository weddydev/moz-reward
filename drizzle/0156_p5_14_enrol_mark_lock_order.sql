-- P5-14 fu-A-mfareset, security review of steps A and B (LOW): recording an enrolment locked the invite and then needed
-- the users row (its foreign key), while a two-step reset locks users and then the invites, so the two could deadlock.
-- 0153's body word for word, plus the account's invite lock first, as the reset (0153 §5) and accept (0086 L3) take it.
-- Expand only: same signature, owner and grants (CREATE OR REPLACE keeps them); the running release calls it unchanged.
CREATE OR REPLACE FUNCTION public.staff_invite_mark_enrolled(p_hash text, p_user uuid, p_session uuid)
RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_id uuid;
BEGIN
  IF p_session IS NULL THEN
    RETURN false;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('invite_accept:' || p_user::text, 0));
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
$$;
