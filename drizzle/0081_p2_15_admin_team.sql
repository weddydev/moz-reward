-- P2-15 step B: the admin team (PRODUCT §2, §16; SECURITY §2; plan docs/phases/P2-15-plan.md §1–2; security design
-- check 4 Dec 2026, binding, in the P2-15 brief). The walls, in the database:
-- * admin_invites: only the SHA-256 of the token is stored; an active admin owner reads, creates (a `join` invite,
--   exactly 72 h), re-sends and revokes them (RLS forced, guard). A re-enrolment invite comes only from
--   admin_reset_second_factor; a `join` invite for an active admin's address is refused (MEDIUM 4, 8).
-- * admin_members: the web role loses INSERT and DELETE (rows come only from admin_invite_accept) and keeps column
--   UPDATE of role and active, never re-activating a removed admin (they come back through a new invite).
-- * Last owner (HIGH 1): a trigger refuses any change that leaves no active admin owner. It takes its own
--   transaction lock, then locks and counts the other owners FOR UPDATE: under READ COMMITTED the second of two
--   concurrent demotions sees the first one's commit; under REPEATABLE READ it fails with 40001.
-- * moz_admin_team (NOLOGIN) owns the team list and the invitee-side definers (moz_auth executes those);
--   moz_admin_2fa_reset (NOLOGIN) owns only admin_reset_second_factor (moz_app executes it; HIGH 2).
-- * L3: staff_invite_accept and admin_invite_accept take a per-user lock first, so a staff and an admin accept for
--   one account can't both pass the "never both" check.
-- contract: admin_members loses web-role INSERT/DELETE (no app code used them; the seed writes as moz_worker and the
-- test factories as the owner) and keeps column UPDATE of role/active; staff_invite_accept keeps its signature and
-- 0074's body plus a lock; the rest is new (a table, roles, functions, policies, triggers).
SET lock_timeout = '5s';--> statement-breakpoint
CREATE TYPE "public"."admin_invite_kind" AS ENUM('join', 'reenrol');--> statement-breakpoint
CREATE TABLE "admin_invites" (
	"id" uuid PRIMARY KEY NOT NULL,
	"email" text NOT NULL,
	"role" "admin_role" NOT NULL,
	"kind" "admin_invite_kind" DEFAULT 'join' NOT NULL,
	"target_user_id" uuid,
	"token_hash" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"invited_by" uuid,
	"send_count" integer DEFAULT 1 NOT NULL,
	"enrolled_user_id" uuid,
	"enrolled_session_id" uuid,
	"enrolled_at" timestamp with time zone,
	"credential_user_id" uuid,
	"swept_at" timestamp with time zone,
	"accepted_at" timestamp with time zone,
	"accepted_by" uuid,
	"revoked_at" timestamp with time zone,
	"revoked_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "admin_invites_email_lower" CHECK ("admin_invites"."email" = lower("admin_invites"."email") AND char_length("admin_invites"."email") BETWEEN 3 AND 254),
	CONSTRAINT "admin_invites_token_hash_shape" CHECK ("admin_invites"."token_hash" ~ '^[A-Za-z0-9_-]{43}$'),
	CONSTRAINT "admin_invites_target_by_kind" CHECK (("admin_invites"."kind" = 'join') = ("admin_invites"."target_user_id" IS NULL)),
	CONSTRAINT "admin_invites_send_count" CHECK ("admin_invites"."send_count" BETWEEN 1 AND 50),
	CONSTRAINT "admin_invites_enrolled_shape" CHECK (("admin_invites"."enrolled_session_id" IS NULL) = ("admin_invites"."enrolled_at" IS NULL)),
	CONSTRAINT "admin_invites_one_end" CHECK (NOT ("admin_invites"."accepted_at" IS NOT NULL AND "admin_invites"."revoked_at" IS NOT NULL)),
	CONSTRAINT "admin_invites_accepted_shape" CHECK ("admin_invites"."accepted_by" IS NULL OR "admin_invites"."accepted_at" IS NOT NULL)
);
--> statement-breakpoint
ALTER TABLE "admin_invites" ADD CONSTRAINT "admin_invites_target_user_id_users_id_fk" FOREIGN KEY ("target_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "admin_invites" ADD CONSTRAINT "admin_invites_invited_by_users_id_fk" FOREIGN KEY ("invited_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "admin_invites" ADD CONSTRAINT "admin_invites_enrolled_user_id_users_id_fk" FOREIGN KEY ("enrolled_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "admin_invites" ADD CONSTRAINT "admin_invites_credential_user_id_users_id_fk" FOREIGN KEY ("credential_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "admin_invites" ADD CONSTRAINT "admin_invites_accepted_by_users_id_fk" FOREIGN KEY ("accepted_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "admin_invites" ADD CONSTRAINT "admin_invites_revoked_by_users_id_fk" FOREIGN KEY ("revoked_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "admin_invites_token_hash_uq" ON "admin_invites" USING btree ("token_hash");--> statement-breakpoint
CREATE UNIQUE INDEX "admin_invites_open_uq" ON "admin_invites" USING btree ("email") WHERE "admin_invites"."accepted_at" IS NULL AND "admin_invites"."revoked_at" IS NULL;--> statement-breakpoint
CREATE INDEX "admin_invites_created_idx" ON "admin_invites" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "admin_invites_invited_by_idx" ON "admin_invites" USING btree ("invited_by");--> statement-breakpoint
CREATE INDEX "admin_invites_target_user_idx" ON "admin_invites" USING btree ("target_user_id");--> statement-breakpoint
CREATE INDEX "admin_invites_enrolled_user_idx" ON "admin_invites" USING btree ("enrolled_user_id");--> statement-breakpoint
CREATE INDEX "admin_invites_credential_user_idx" ON "admin_invites" USING btree ("credential_user_id");--> statement-breakpoint
CREATE INDEX "admin_invites_sweep_idx" ON "admin_invites" USING btree ("expires_at") WHERE "admin_invites"."credential_user_id" IS NOT NULL AND "admin_invites"."accepted_at" IS NULL AND "admin_invites"."swept_at" IS NULL;--> statement-breakpoint
CREATE INDEX "admin_invites_accepted_by_idx" ON "admin_invites" USING btree ("accepted_by");--> statement-breakpoint
CREATE INDEX "admin_invites_revoked_by_idx" ON "admin_invites" USING btree ("revoked_by");--> statement-breakpoint

-- ── 1. The definer roles. NOLOGIN; only the migrator is a member; the boot check refuses to start while either
--    can log in (src/server/boot.ts). Explicit FORCE-RLS policies below, no BYPASSRLS.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'moz_admin_team') THEN
    CREATE ROLE moz_admin_team NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'moz_admin_2fa_reset') THEN
    CREATE ROLE moz_admin_2fa_reset NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  END IF;
END;
$$;--> statement-breakpoint
GRANT moz_admin_team TO CURRENT_USER;--> statement-breakpoint
GRANT moz_admin_2fa_reset TO CURRENT_USER;--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO moz_admin_team;--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO moz_admin_2fa_reset;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.app_admin_role() TO moz_admin_team, moz_admin_2fa_reset;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.app_user_id() TO moz_admin_team, moz_admin_2fa_reset;--> statement-breakpoint

-- moz_admin_team: reads what the team list and the accept need; writes only the invitee-side invite columns and
-- the team row the accept adds or re-activates.
GRANT SELECT (id, email, role, kind, target_user_id, token_hash, expires_at, invited_by, enrolled_user_id,
  enrolled_session_id, enrolled_at, credential_user_id, accepted_at, revoked_at)
  ON admin_invites TO moz_admin_team;--> statement-breakpoint
GRANT UPDATE (enrolled_user_id, enrolled_session_id, enrolled_at, credential_user_id, accepted_at, accepted_by,
  updated_at) ON admin_invites TO moz_admin_team;--> statement-breakpoint
GRANT SELECT (user_id, role, active, invited_by, created_at) ON admin_members TO moz_admin_team;--> statement-breakpoint
GRANT INSERT (user_id, role, active, invited_by) ON admin_members TO moz_admin_team;--> statement-breakpoint
GRANT UPDATE (role, active, invited_by, updated_at) ON admin_members TO moz_admin_team;--> statement-breakpoint
GRANT SELECT (id, email, name, two_factor_enabled, blocked_at, erased_at) ON users TO moz_admin_team;--> statement-breakpoint
GRANT SELECT (user_id, verified) ON two_factors TO moz_admin_team;--> statement-breakpoint
GRANT SELECT (user_id) ON passkeys TO moz_admin_team;--> statement-breakpoint
GRANT SELECT (user_id, active) ON shop_staff TO moz_admin_team;--> statement-breakpoint
GRANT SELECT (user_id, kind, status) ON data_requests TO moz_admin_team;--> statement-breakpoint
CREATE POLICY admin_invites_admin_team ON admin_invites AS PERMISSIVE FOR ALL TO moz_admin_team
  USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY admin_members_admin_team ON admin_members AS PERMISSIVE FOR ALL TO moz_admin_team
  USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY users_admin_team ON users AS PERMISSIVE FOR SELECT TO moz_admin_team USING (true);--> statement-breakpoint
CREATE POLICY two_factors_admin_team ON two_factors AS PERMISSIVE FOR SELECT TO moz_admin_team USING (true);--> statement-breakpoint
CREATE POLICY passkeys_admin_team ON passkeys AS PERMISSIVE FOR SELECT TO moz_admin_team USING (true);--> statement-breakpoint
CREATE POLICY shop_staff_admin_team ON shop_staff AS PERMISSIVE FOR SELECT TO moz_admin_team USING (true);--> statement-breakpoint
CREATE POLICY data_requests_admin_team ON data_requests AS PERMISSIVE FOR SELECT TO moz_admin_team
  USING (true);--> statement-breakpoint

-- moz_admin_2fa_reset: the one reset (HIGH 2, MEDIUM 9). Locks the target's team row (UPDATE of updated_at only, so
-- FOR UPDATE is allowed), revokes and adds re-enrolment invites, deletes the second factors, trust-device records
-- and sessions, and turns the user's two_factor_enabled off.
GRANT SELECT (user_id, role, active) ON admin_members TO moz_admin_2fa_reset;--> statement-breakpoint
GRANT UPDATE (updated_at) ON admin_members TO moz_admin_2fa_reset;--> statement-breakpoint
GRANT SELECT (id, email, kind, target_user_id, accepted_at, revoked_at) ON admin_invites TO moz_admin_2fa_reset;--> statement-breakpoint
GRANT INSERT (id, email, role, kind, target_user_id, token_hash, expires_at, invited_by)
  ON admin_invites TO moz_admin_2fa_reset;--> statement-breakpoint
GRANT UPDATE (revoked_at, revoked_by, updated_at) ON admin_invites TO moz_admin_2fa_reset;--> statement-breakpoint
GRANT SELECT (user_id), DELETE ON two_factors TO moz_admin_2fa_reset;--> statement-breakpoint
GRANT SELECT (user_id), DELETE ON passkeys TO moz_admin_2fa_reset;--> statement-breakpoint
GRANT SELECT (identifier, value), DELETE ON verifications TO moz_admin_2fa_reset;--> statement-breakpoint
GRANT SELECT (user_id), DELETE ON sessions TO moz_admin_2fa_reset;--> statement-breakpoint
GRANT SELECT (id, email) ON users TO moz_admin_2fa_reset;--> statement-breakpoint
GRANT UPDATE (two_factor_enabled) ON users TO moz_admin_2fa_reset;--> statement-breakpoint
CREATE POLICY admin_members_2fa_reset ON admin_members AS PERMISSIVE FOR ALL TO moz_admin_2fa_reset
  USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY admin_invites_2fa_reset ON admin_invites AS PERMISSIVE FOR ALL TO moz_admin_2fa_reset
  USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY two_factors_2fa_reset ON two_factors AS PERMISSIVE FOR ALL TO moz_admin_2fa_reset
  USING (true);--> statement-breakpoint
CREATE POLICY passkeys_2fa_reset ON passkeys AS PERMISSIVE FOR ALL TO moz_admin_2fa_reset USING (true);--> statement-breakpoint
CREATE POLICY verifications_2fa_reset ON verifications AS PERMISSIVE FOR ALL TO moz_admin_2fa_reset
  USING (identifier LIKE 'trust-device-%');--> statement-breakpoint
CREATE POLICY sessions_2fa_reset ON sessions AS PERMISSIVE FOR ALL TO moz_admin_2fa_reset USING (true);--> statement-breakpoint
CREATE POLICY users_2fa_reset ON users AS PERMISSIVE FOR ALL TO moz_admin_2fa_reset
  USING (true) WITH CHECK (true);--> statement-breakpoint

-- ── 2. admin_invites from the web: an active admin owner reads, creates, re-sends and revokes; nobody deletes one.
--    The worker reads them and stamps the credential sweep.
REVOKE ALL ON admin_invites FROM PUBLIC, moz_auth;--> statement-breakpoint
REVOKE DELETE, TRUNCATE, REFERENCES, TRIGGER ON admin_invites FROM moz_app;--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON admin_invites FROM moz_worker;--> statement-breakpoint
GRANT UPDATE (swept_at, updated_at) ON admin_invites TO moz_worker;--> statement-breakpoint
ALTER TABLE admin_invites ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE admin_invites FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY admin_invites_owner ON admin_invites AS PERMISSIVE FOR ALL TO moz_app
  USING ((SELECT app_admin_role()) = 'owner') WITH CHECK ((SELECT app_admin_role()) = 'owner');--> statement-breakpoint
CREATE TRIGGER admin_invites_set_updated_at BEFORE UPDATE ON admin_invites
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint

-- True when the address belongs to an account with an active admin row (the guard's MEDIUM 4 check; moz_app can't
-- read other users' rows).
CREATE OR REPLACE FUNCTION public.admin_email_is_active_admin(p_email text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM public.users u JOIN public.admin_members a ON a.user_id = u.id
                  WHERE lower(u.email) = lower(p_email) AND a.active);
$$;--> statement-breakpoint

CREATE OR REPLACE FUNCTION public.admin_invites_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_life interval;
BEGIN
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
REVOKE ALL ON FUNCTION public.admin_invites_guard() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER admin_invites_guard BEFORE INSERT OR UPDATE ON admin_invites
  FOR EACH ROW EXECUTE FUNCTION public.admin_invites_guard();--> statement-breakpoint

-- ── 3. admin_members from the web: role and active of an existing, active row; nothing else (HIGH 2 of P2-04's
--    check carried to the admin team). A removed admin comes back through a new invite.
REVOKE INSERT, UPDATE, DELETE ON admin_members FROM moz_app;--> statement-breakpoint
GRANT UPDATE (role, active, updated_at) ON admin_members TO moz_app;--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.admin_members_web_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF current_user = 'moz_app' AND NOT OLD.active THEN
    RAISE EXCEPTION 'admin_members: a removed admin comes back through a new invite'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.admin_members_web_guard() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER admin_members_web_guard BEFORE UPDATE ON admin_members
  FOR EACH ROW EXECUTE FUNCTION public.admin_members_web_guard();--> statement-breakpoint

-- ── 4. Last owner (PRODUCT §2: the platform always keeps an active admin owner; design check HIGH 1). The trigger
--    takes its own lock; no service-side lock is relied on.
CREATE OR REPLACE FUNCTION public.admin_lock_other_owners(p_except uuid) RETURNS integer
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT count(*)::integer FROM (
    SELECT 1 FROM public.admin_members a
     WHERE a.role = 'owner' AND a.active AND a.user_id <> p_except
       FOR UPDATE
  ) owners;
$$;--> statement-breakpoint
-- True while a cascade is removing the row: its user no longer exists in this transaction.
CREATE OR REPLACE FUNCTION public.admin_members_cascading(p_user uuid) RETURNS boolean
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT NOT EXISTS (SELECT 1 FROM public.users u WHERE u.id = p_user);
$$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.admin_members_keep_an_owner() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF NOT (OLD.role = 'owner' AND OLD.active) THEN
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
REVOKE ALL ON FUNCTION public.admin_members_keep_an_owner() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER admin_members_keep_an_owner AFTER UPDATE OF role, active, user_id OR DELETE ON admin_members
  FOR EACH ROW EXECUTE FUNCTION public.admin_members_keep_an_owner();--> statement-breakpoint
-- The same lock once per statement, before the statement locks any row: two owners demoting each other then queue on
-- it instead of each holding their own row and waiting for the other's (a deadlock, 40P01).
CREATE OR REPLACE FUNCTION public.admin_members_owner_lock() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('admin_owners', 0));
  RETURN NULL;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.admin_members_owner_lock() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER admin_members_owner_lock BEFORE UPDATE OF role, active, user_id OR DELETE ON admin_members
  FOR EACH STATEMENT EXECUTE FUNCTION public.admin_members_owner_lock();--> statement-breakpoint

-- ── 5. Invitee-side definers (EXECUTE: moz_auth), the exact checks of 0042/0074's staff definers. Unknown and
--    malformed hashes answer the same.
CREATE OR REPLACE FUNCTION public.admin_invite_preview(p_hash text)
RETURNS TABLE (status text, invite_id uuid, role text, kind text, email text, target_user_id uuid,
               expires_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  r record;
BEGIN
  IF p_hash IS NULL OR p_hash !~ '^[A-Za-z0-9_-]{43}$' THEN
    RETURN QUERY SELECT 'unknown'::text, NULL::uuid, NULL::text, NULL::text, NULL::text, NULL::uuid,
      NULL::timestamptz;
    RETURN;
  END IF;
  SELECT i.id, i.email, i.role::text AS role, i.kind::text AS kind, i.target_user_id, i.expires_at, i.accepted_at,
         i.revoked_at
    INTO r FROM public.admin_invites i WHERE i.token_hash = p_hash;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'unknown'::text, NULL::uuid, NULL::text, NULL::text, NULL::text, NULL::uuid,
      NULL::timestamptz;
    RETURN;
  END IF;
  RETURN QUERY SELECT
    CASE WHEN r.accepted_at IS NOT NULL THEN 'accepted'
         WHEN r.revoked_at IS NOT NULL THEN 'revoked'
         WHEN now() >= r.expires_at THEN 'expired'
         ELSE 'open' END,
    r.id, r.role, r.kind, r.email, r.target_user_id, r.expires_at;
END;
$$;--> statement-breakpoint

-- The invite gave p_user its password: remembered so the sweep can take it back if the invite ends unaccepted.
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
  UPDATE public.admin_invites SET credential_user_id = p_user, updated_at = now() WHERE id = v_id;
  RETURN true;
END;
$$;--> statement-breakpoint

-- p_user finished TOTP enrolment under this invite, in session p_session (C-07 / C-123; the hook calls this only
-- after a successful verify). A re-enrolment invite only for its target.
CREATE OR REPLACE FUNCTION public.admin_invite_mark_enrolled(p_hash text, p_user uuid, p_session uuid)
RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_id uuid;
BEGIN
  IF p_session IS NULL THEN
    RETURN false;
  END IF;
  SELECT i.id INTO v_id
    FROM public.admin_invites i JOIN public.users u ON u.id = p_user
   WHERE i.token_hash = p_hash AND i.accepted_at IS NULL AND i.revoked_at IS NULL AND now() < i.expires_at
     AND lower(u.email) = i.email AND u.two_factor_enabled
     AND (i.kind = 'join' OR i.target_user_id = p_user)
     AND EXISTS (SELECT 1 FROM public.two_factors t WHERE t.user_id = p_user AND t.verified)
   FOR UPDATE OF i;
  IF v_id IS NULL THEN
    RETURN false;
  END IF;
  UPDATE public.admin_invites
     SET enrolled_user_id = p_user, enrolled_session_id = p_session, enrolled_at = now(), updated_at = now()
   WHERE id = v_id;
  RETURN true;
END;
$$;--> statement-breakpoint

-- Accepts an admin invite for p_user in session p_session. Needs an MFA-verified session (p_mfa), or the very session
-- the enrolment under this invite created, within an hour of it. Under the per-user lock (L3) and the invite's row
-- lock: open, unexpired, the account's address is the invite's, the account usable (not blocked, erased or
-- erasure-pending) and not active shop staff, a verified TOTP. `join` adds the team row or re-activates a removed
-- one with the invite's role; an active admin stays as they are ('already_member'). `reenrol` only for its target,
-- whose row must be active; nothing else changes. The caller checks the admin IP allowlist before (L4).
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

-- ── 6. Owner-side definers (EXECUTE: moz_app; an active admin owner only).
-- The Team page's member list: users rows are not readable across accounts by the web role.
CREATE OR REPLACE FUNCTION public.admin_team()
RETURNS TABLE (user_id uuid, name text, email text, role text, active boolean, totp boolean, passkeys integer,
               added_at timestamptz, invited_by_name text)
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
           a.created_at, inv.name
      FROM public.admin_members a
      JOIN public.users u ON u.id = a.user_id
      LEFT JOIN public.users inv ON inv.id = a.invited_by
     ORDER BY a.active DESC, (a.role = 'owner') DESC, lower(u.name), a.user_id
     LIMIT 500;
END;
$$;--> statement-breakpoint
-- Whether an address is already on the team ('admin', an active admin) or has an open invite ('invited'); null
-- otherwise. For the Invite form's friendly message; the guard and the unique index are the walls.
CREATE OR REPLACE FUNCTION public.admin_team_has_email(p_email text) RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF public.app_admin_role() IS DISTINCT FROM 'owner' THEN
    RAISE EXCEPTION 'admin_team_has_email: admin owners only' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF public.admin_email_is_active_admin(p_email) THEN
    RETURN 'admin';
  END IF;
  IF EXISTS (SELECT 1 FROM public.admin_invites i
              WHERE i.email = lower(p_email) AND i.accepted_at IS NULL AND i.revoked_at IS NULL
                AND now() < i.expires_at) THEN
    RETURN 'invited';
  END IF;
  RETURN NULL;
END;
$$;--> statement-breakpoint

-- ── 7. The second-factor reset (HIGH 2, MEDIUM 9; own NOLOGIN owner, EXECUTE moz_app only). An active admin owner
--    resets another active admin: earlier re-enrolment invites revoked; TOTP + backup codes, passkeys, trust-device
--    records and sessions deleted; two_factor_enabled off; a new 24 h re-enrolment invite with the caller's token
--    hash. Returns the address to mail and how many earlier invites it revoked.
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
  SELECT a.user_id, a.role, a.active INTO v_member FROM public.admin_members a WHERE a.user_id = p_user FOR UPDATE;
  IF NOT FOUND OR NOT v_member.active THEN
    RETURN QUERY SELECT 'not_admin'::text, NULL::text, 0;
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
$$;--> statement-breakpoint

-- ── 8. L3: staff_invite_accept (0074's body) takes the same per-user lock first.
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
  SELECT x.id, x.shop_id, x.email, x.role, x.per_award_limit, x.can_reveal_phone, x.expires_at, x.invited_by,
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
  ELSIF EXISTS (SELECT 1 FROM public.shops s WHERE s.id = i.shop_id AND s.status = 'closed') THEN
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
$function$;
--> statement-breakpoint

-- ── 9. Owners, revokes and grants. A non-superuser migrator (moz_owner on staging/production) may hand a function
--    to a role only while that role can CREATE in its schema (KI-120): granted for the owner change, revoked after.
GRANT CREATE ON SCHEMA public TO moz_admin_team;--> statement-breakpoint
ALTER FUNCTION public.admin_email_is_active_admin(text) OWNER TO moz_admin_team;--> statement-breakpoint
ALTER FUNCTION public.admin_lock_other_owners(uuid) OWNER TO moz_admin_team;--> statement-breakpoint
ALTER FUNCTION public.admin_members_cascading(uuid) OWNER TO moz_admin_team;--> statement-breakpoint
ALTER FUNCTION public.admin_invite_preview(text) OWNER TO moz_admin_team;--> statement-breakpoint
ALTER FUNCTION public.admin_invite_mark_credential(text, uuid) OWNER TO moz_admin_team;--> statement-breakpoint
ALTER FUNCTION public.admin_invite_mark_enrolled(text, uuid, uuid) OWNER TO moz_admin_team;--> statement-breakpoint
ALTER FUNCTION public.admin_invite_accept(text, uuid, uuid, boolean) OWNER TO moz_admin_team;--> statement-breakpoint
ALTER FUNCTION public.admin_team() OWNER TO moz_admin_team;--> statement-breakpoint
ALTER FUNCTION public.admin_team_has_email(text) OWNER TO moz_admin_team;--> statement-breakpoint
REVOKE CREATE ON SCHEMA public FROM moz_admin_team;--> statement-breakpoint
GRANT CREATE ON SCHEMA public TO moz_admin_2fa_reset;--> statement-breakpoint
ALTER FUNCTION public.admin_reset_second_factor(uuid, uuid, text) OWNER TO moz_admin_2fa_reset;--> statement-breakpoint
REVOKE CREATE ON SCHEMA public FROM moz_admin_2fa_reset;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.admin_email_is_active_admin(text) FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.admin_lock_other_owners(uuid) FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.admin_members_cascading(uuid) FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.admin_invite_preview(text) FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.admin_invite_mark_credential(text, uuid) FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.admin_invite_mark_enrolled(text, uuid, uuid) FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.admin_invite_accept(text, uuid, uuid, boolean) FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.admin_team() FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.admin_team_has_email(text) FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.admin_reset_second_factor(uuid, uuid, text) FROM PUBLIC;--> statement-breakpoint
-- The guard runs as moz_app; the last-owner trigger as whoever changes admin_members (web, accept, seed, auth).
GRANT EXECUTE ON FUNCTION public.admin_email_is_active_admin(text) TO moz_app;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.admin_lock_other_owners(uuid) TO moz_app, moz_worker, moz_auth, moz_admin_team;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.admin_members_cascading(uuid) TO moz_app, moz_worker, moz_auth, moz_admin_team;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.admin_invite_preview(text) TO moz_auth;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.admin_invite_mark_credential(text, uuid) TO moz_auth;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.admin_invite_mark_enrolled(text, uuid, uuid) TO moz_auth;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.admin_invite_accept(text, uuid, uuid, boolean) TO moz_auth;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.admin_team() TO moz_app;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.admin_team_has_email(text) TO moz_app;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.admin_reset_second_factor(uuid, uuid, text) TO moz_app;
