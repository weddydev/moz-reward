-- P5-07 step E (plan docs/plans/p5-07.md row 7; design check MED-9, LOW-14; Q7, Q8): the sealed break-glass owner.
-- * admin_members.break_glass: at most one per environment (partial unique index). Made and removed only by the
--   `break-glass` CLI, which connects as moz_worker; the seal trigger refuses every other role (moz_app, moz_auth and
--   every definer owner, e.g. moz_admin_team), so neither the team UI nor a bug in it can edit, demote, deactivate,
--   delete or create one. Migrations (moz_owner, or a superuser locally) and FK cascades (run as the table owner)
--   pass.
-- * Last owner (PRODUCT §2): the break-glass row never counts as "another active owner", so the team can't demote
--   its last real owner on the strength of it.
-- * Second-factor reset (0086 §7): refused for the break-glass account ('sealed'); its credentials are rotated with
--   the CLI (remove + create), never from the web.
-- contract: none needed (a new column with a default, a new partial index, a new trigger; two definers keep their
-- signatures and gain a check; old web code reads 'sealed' as its existing "not an admin" answer).
SET lock_timeout = '5s';--> statement-breakpoint
ALTER TABLE "admin_members" ADD COLUMN "break_glass" boolean DEFAULT false NOT NULL;--> statement-breakpoint
-- The "at most one break-glass account" unique index is built CONCURRENTLY: drizzle/concurrent/0142_*.sql.

-- ── 1. The seal (LOW-14) ──────────────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.admin_members_break_glass_seal() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF (TG_OP <> 'INSERT' AND OLD.break_glass) OR (TG_OP <> 'DELETE' AND NEW.break_glass) THEN
    IF current_user NOT IN ('moz_worker', 'moz_owner')
       AND NOT COALESCE((SELECT r.rolsuper FROM pg_catalog.pg_roles r WHERE r.rolname = current_user), false) THEN
      RAISE EXCEPTION 'admin_members: the break-glass account is sealed (break-glass CLI only)'
        USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'admin_members_break_glass_sealed';
    END IF;
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.admin_members_break_glass_seal() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER admin_members_break_glass_seal BEFORE INSERT OR UPDATE OR DELETE ON admin_members
  FOR EACH ROW EXECUTE FUNCTION public.admin_members_break_glass_seal();--> statement-breakpoint

-- The definers that read admin_members see the flag (column grants don't cover a new column).
GRANT SELECT (break_glass) ON admin_members TO moz_admin_team, moz_admin_2fa_reset;--> statement-breakpoint

-- ── 2. Last owner: the break-glass row is not an owner the team can lean on ─────────────────────────────────────
CREATE OR REPLACE FUNCTION public.admin_lock_other_owners(p_except uuid) RETURNS integer
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT count(*)::integer FROM (
    SELECT 1 FROM public.admin_members a
     WHERE a.role = 'owner' AND a.active AND NOT a.break_glass AND a.user_id <> p_except
       FOR UPDATE
  ) owners;
$$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.admin_members_keep_an_owner() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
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

-- ── 3. Second-factor reset refuses the break-glass account (0086 §7's body, plus the 'sealed' answer) ──────────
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
  SELECT lower(u.email) INTO v_email FROM public.users u WHERE u.id = p_user;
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
$$;
--> statement-breakpoint

-- ── 4. The team list names the break-glass row (the page shows it sealed, with no Manage). A new output column
--    means drop + create (0086 §6's body plus `break_glass`); `SELECT *` callers of the old shape ignore it.
DROP FUNCTION public.admin_team();--> statement-breakpoint
CREATE FUNCTION public.admin_team()
RETURNS TABLE (user_id uuid, name text, email text, role text, active boolean, totp boolean, passkeys integer,
               added_at timestamptz, invited_by_name text, break_glass boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF public.app_admin_role() IS DISTINCT FROM 'owner' THEN
    RAISE EXCEPTION 'admin_team: admin owners only' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN QUERY
    SELECT a.user_id, u.name, lower(u.email), a.role::text, a.active,
           (u.two_factor_enabled AND EXISTS (SELECT 1 FROM public.two_factors t
                                              WHERE t.user_id = a.user_id AND t.verified)),
           (SELECT count(*)::integer FROM public.passkeys p WHERE p.user_id = a.user_id),
           a.created_at, inv.name, a.break_glass
      FROM public.admin_members a
      JOIN public.users u ON u.id = a.user_id
      LEFT JOIN public.users inv ON inv.id = a.invited_by
     ORDER BY a.active DESC, (a.role = 'owner') DESC, lower(u.name), a.user_id
     LIMIT 500;
END;
$$;--> statement-breakpoint
-- KI-120: a non-superuser migrator may hand a function to a role only while that role may create in the schema.
GRANT CREATE ON SCHEMA public TO moz_admin_team;--> statement-breakpoint
ALTER FUNCTION public.admin_team() OWNER TO moz_admin_team;--> statement-breakpoint
REVOKE CREATE ON SCHEMA public FROM moz_admin_team;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.admin_team() FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.admin_team() TO moz_app;
