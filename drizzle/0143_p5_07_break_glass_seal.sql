-- P5-07 step E2 (plan docs/plans/p5-07.md §"E review" MED-1): the seal covers the break-glass account's credentials,
-- not only its admin_members row. 0142's seal stopped every web and definer role from changing the row, but moz_auth
-- could still delete the user (the cascade, run as the table owner, then removed the sealed row) or change its email,
-- password, second factor or passkeys. The same allowlist (moz_worker = the break-glass CLI, moz_owner = migrations
-- and FK cascades, a superuser locally) now guards:
-- * users: DELETE, and UPDATE OF id, email, two_factor_enabled (a display-name change stays allowed);
-- * accounts: every INSERT, UPDATE and DELETE (the password lives here);
-- * two_factors: INSERT, DELETE, and UPDATE OF id, user_id, secret, backup_codes, verified (the sign-in's own
--   failure counter, failed_verification_count / locked_until, keeps working);
-- * passkeys: INSERT and UPDATE (it never holds one; the CLI's remove deletes any as moz_worker).
-- Only rows of a user that holds the break-glass admin row are affected; every other account is untouched.
-- contract: none needed (new triggers and a helper; no column or signature changes).
SET lock_timeout = '5s';--> statement-breakpoint

-- Whether a user is the break-glass owner. A definer (moz_admin_team may read admin_members.break_glass, 0142), so
-- the invoker trigger below can ask it from any role without that role reading admin_members.
CREATE OR REPLACE FUNCTION public.is_break_glass_user(p_user uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM public.admin_members a WHERE a.user_id = p_user AND a.break_glass);
$$;--> statement-breakpoint
GRANT CREATE ON SCHEMA public TO moz_admin_team;--> statement-breakpoint
ALTER FUNCTION public.is_break_glass_user(uuid) OWNER TO moz_admin_team;--> statement-breakpoint
REVOKE CREATE ON SCHEMA public FROM moz_admin_team;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.is_break_glass_user(uuid) FROM PUBLIC;--> statement-breakpoint
-- Every role that may write users / accounts / two_factors / passkeys (the trigger runs as it): the web and auth
-- roles, the worker, and the definer owners that write them (erasure, deletion start, block, recovery, 2FA reset,
-- moz_rls). tests/integration/break-glass.test.ts fails if a role gains such a write without this grant.
GRANT EXECUTE ON FUNCTION public.is_break_glass_user(uuid)
  TO moz_app, moz_auth, moz_worker, moz_rls, moz_erasure, moz_deletion_start, moz_account_block, moz_account_recovery,
     moz_admin_2fa_reset;--> statement-breakpoint

-- The seal itself: an invoker trigger (it must see the caller's role). TG_ARGV[0] names the user-id column.
CREATE OR REPLACE FUNCTION public.break_glass_credentials_seal() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_old uuid;
  v_new uuid;
BEGIN
  IF current_user IN ('moz_worker', 'moz_owner')
     OR COALESCE((SELECT r.rolsuper FROM pg_catalog.pg_roles r WHERE r.rolname = current_user), false) THEN
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  END IF;
  IF TG_OP <> 'INSERT' THEN
    v_old := (to_jsonb(OLD) ->> TG_ARGV[0])::uuid;
  END IF;
  IF TG_OP <> 'DELETE' THEN
    v_new := (to_jsonb(NEW) ->> TG_ARGV[0])::uuid;
  END IF;
  IF (v_old IS NOT NULL AND public.is_break_glass_user(v_old))
     OR (v_new IS NOT NULL AND v_new IS DISTINCT FROM v_old AND public.is_break_glass_user(v_new)) THEN
    RAISE EXCEPTION '%: the break-glass account is sealed (break-glass CLI only)', TG_TABLE_NAME
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'break_glass_credentials_sealed';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.break_glass_credentials_seal() FROM PUBLIC;--> statement-breakpoint

CREATE TRIGGER users_break_glass_seal BEFORE DELETE OR UPDATE OF id, email, two_factor_enabled ON users
  FOR EACH ROW EXECUTE FUNCTION public.break_glass_credentials_seal('id');--> statement-breakpoint
CREATE TRIGGER accounts_break_glass_seal BEFORE INSERT OR UPDATE OR DELETE ON accounts
  FOR EACH ROW EXECUTE FUNCTION public.break_glass_credentials_seal('user_id');--> statement-breakpoint
CREATE TRIGGER two_factors_break_glass_seal
  BEFORE INSERT OR DELETE OR UPDATE OF id, user_id, secret, backup_codes, verified ON two_factors
  FOR EACH ROW EXECUTE FUNCTION public.break_glass_credentials_seal('user_id');--> statement-breakpoint
CREATE TRIGGER passkeys_break_glass_seal BEFORE INSERT OR UPDATE ON passkeys
  FOR EACH ROW EXECUTE FUNCTION public.break_glass_credentials_seal('user_id');
--> statement-breakpoint

-- LOW-6: the CLI's `remove` forgets the break-glass account's trusted devices too. moz_worker may delete
-- verifications but not read who they belong to (0050/0076 keep magic-link tokens out of its reach), so a narrow
-- definer does it: owned by moz_admin_2fa_reset (which already deletes trust-device rows in a 2FA reset), break-glass
-- users only, callable by the worker only.
CREATE OR REPLACE FUNCTION public.break_glass_forget_devices(p_user uuid) RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_count integer;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.admin_members a WHERE a.user_id = p_user AND a.break_glass) THEN
    RETURN 0;
  END IF;
  DELETE FROM public.verifications v WHERE v.identifier LIKE 'trust-device-%' AND v.value = p_user::text;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;--> statement-breakpoint
GRANT CREATE ON SCHEMA public TO moz_admin_2fa_reset;--> statement-breakpoint
ALTER FUNCTION public.break_glass_forget_devices(uuid) OWNER TO moz_admin_2fa_reset;--> statement-breakpoint
REVOKE CREATE ON SCHEMA public FROM moz_admin_2fa_reset;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.break_glass_forget_devices(uuid) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.break_glass_forget_devices(uuid) TO moz_worker;
