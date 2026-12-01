-- P2-04: staff management (PRODUCT §2, §14 Staff; SECURITY §2). The security design check of 30 Nov (binding, in the
-- P2-04 brief) sets the walls:
-- * shop_staff rows are created only by staff_invite_accept (a moz_invite definer): the web role loses INSERT and
--   DELETE on shop_staff and keeps column UPDATE of role, active, per_award_limit, can_reveal_phone only, and may
--   not re-activate a row (HIGH 2). user_id and shop_id never change from the web.
-- * staff_invites: only the SHA-256 of the token is stored; the shop's owner reads, creates, re-sends and revokes
--   its own invites (RLS forced, guard trigger); nobody deletes one. The invitee side goes through moz_invite
--   definers (preview, credential mark, enrolment mark, accept), each re-checking the invite under its row lock.
-- * Last owner: a trigger refuses any change that leaves a shop with no active owner. It takes a per-shop
--   transaction lock, then locks and counts the remaining owners with FOR UPDATE: under READ COMMITTED the second of
--   two concurrent demotions sees the first one's commit; under REPEATABLE READ it fails with 40001 (HIGH 1).
--   Cascades (the shop or the user deleted) are not refused; erasing a last owner is P2-13's question (CARRIED).
-- * C-25: adding a password credential to an existing user ends every session of that user (0006's function).
-- contract: shop_staff loses web-role INSERT/DELETE (no app code used them; admin team writes are P2-12's, through
-- a definer); the rest is new (a table, functions, policies, triggers).
SET lock_timeout = '5s';--> statement-breakpoint
CREATE TABLE "staff_invites" (
	"id" uuid PRIMARY KEY NOT NULL,
	"shop_id" uuid NOT NULL,
	"email" text NOT NULL,
	"role" "shop_staff_role" NOT NULL,
	"per_award_limit" integer,
	"can_reveal_phone" boolean DEFAULT false NOT NULL,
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
	CONSTRAINT "staff_invites_email_lower" CHECK ("staff_invites"."email" = lower("staff_invites"."email") AND char_length("staff_invites"."email") BETWEEN 3 AND 254),
	CONSTRAINT "staff_invites_token_hash_shape" CHECK ("staff_invites"."token_hash" ~ '^[A-Za-z0-9_-]{43}$'),
	CONSTRAINT "staff_invites_limit_by_role" CHECK (("staff_invites"."role" = 'owner' AND "staff_invites"."per_award_limit" IS NULL) OR ("staff_invites"."role" = 'staff' AND "staff_invites"."per_award_limit" > 0)),
	CONSTRAINT "staff_invites_send_count" CHECK ("staff_invites"."send_count" BETWEEN 1 AND 50),
	CONSTRAINT "staff_invites_enrolled_shape" CHECK (("staff_invites"."enrolled_session_id" IS NULL) = ("staff_invites"."enrolled_at" IS NULL)),
	CONSTRAINT "staff_invites_one_end" CHECK (NOT ("staff_invites"."accepted_at" IS NOT NULL AND "staff_invites"."revoked_at" IS NOT NULL)),
	CONSTRAINT "staff_invites_accepted_shape" CHECK ("staff_invites"."accepted_by" IS NULL OR "staff_invites"."accepted_at" IS NOT NULL)
);
--> statement-breakpoint
ALTER TABLE "staff_invites" ADD CONSTRAINT "staff_invites_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_invites" ADD CONSTRAINT "staff_invites_invited_by_users_id_fk" FOREIGN KEY ("invited_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_invites" ADD CONSTRAINT "staff_invites_enrolled_user_id_users_id_fk" FOREIGN KEY ("enrolled_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_invites" ADD CONSTRAINT "staff_invites_credential_user_id_users_id_fk" FOREIGN KEY ("credential_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_invites" ADD CONSTRAINT "staff_invites_accepted_by_users_id_fk" FOREIGN KEY ("accepted_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_invites" ADD CONSTRAINT "staff_invites_revoked_by_users_id_fk" FOREIGN KEY ("revoked_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "staff_invites_token_hash_uq" ON "staff_invites" USING btree ("token_hash");--> statement-breakpoint
CREATE UNIQUE INDEX "staff_invites_open_uq" ON "staff_invites" USING btree ("shop_id","email") WHERE "staff_invites"."accepted_at" IS NULL AND "staff_invites"."revoked_at" IS NULL;--> statement-breakpoint
CREATE INDEX "staff_invites_shop_created_idx" ON "staff_invites" USING btree ("shop_id","created_at");--> statement-breakpoint
CREATE INDEX "staff_invites_email_open_idx" ON "staff_invites" USING btree ("email") WHERE "staff_invites"."accepted_at" IS NULL AND "staff_invites"."revoked_at" IS NULL;--> statement-breakpoint
CREATE INDEX "staff_invites_invited_by_idx" ON "staff_invites" USING btree ("invited_by");--> statement-breakpoint
CREATE INDEX "staff_invites_enrolled_user_idx" ON "staff_invites" USING btree ("enrolled_user_id");--> statement-breakpoint
CREATE INDEX "staff_invites_credential_user_idx" ON "staff_invites" USING btree ("credential_user_id");--> statement-breakpoint
CREATE INDEX "staff_invites_sweep_idx" ON "staff_invites" USING btree ("expires_at") WHERE "staff_invites"."credential_user_id" IS NOT NULL AND "staff_invites"."accepted_at" IS NULL AND "staff_invites"."swept_at" IS NULL;--> statement-breakpoint
CREATE INDEX "staff_invites_accepted_by_idx" ON "staff_invites" USING btree ("accepted_by");--> statement-breakpoint
CREATE INDEX "staff_invites_revoked_by_idx" ON "staff_invites" USING btree ("revoked_by");--> statement-breakpoint

-- ── 1. moz_invite: NOLOGIN owner of the team definers (like moz_rls_phone, 0040). Only the migrator is a member; the
--    boot check refuses to start while it can log in (src/server/boot.ts). Explicit FORCE-RLS policies below, no
--    BYPASSRLS. The invitee-side definers are executable by moz_auth only (the invitee has no shop scope yet).
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'moz_invite') THEN
    CREATE ROLE moz_invite NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  END IF;
END;
$$;--> statement-breakpoint
GRANT moz_invite TO CURRENT_USER;--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO moz_invite;--> statement-breakpoint
GRANT SELECT (id, shop_id, email, role, per_award_limit, can_reveal_phone, token_hash, expires_at, invited_by,
  enrolled_user_id, enrolled_session_id, enrolled_at, credential_user_id, accepted_at, revoked_at)
  ON staff_invites TO moz_invite;--> statement-breakpoint
GRANT UPDATE (enrolled_user_id, enrolled_session_id, enrolled_at, credential_user_id, accepted_at, accepted_by,
  updated_at) ON staff_invites TO moz_invite;--> statement-breakpoint
GRANT SELECT (id, shop_id, user_id, role, active) ON shop_staff TO moz_invite;--> statement-breakpoint
GRANT INSERT (id, shop_id, user_id, role, per_award_limit, can_reveal_phone, active, invited_by) ON shop_staff
  TO moz_invite;--> statement-breakpoint
GRANT UPDATE (role, per_award_limit, can_reveal_phone, active, invited_by, updated_at) ON shop_staff
  TO moz_invite;--> statement-breakpoint
GRANT SELECT (id, name, status) ON shops TO moz_invite;--> statement-breakpoint
GRANT SELECT (id, email, two_factor_enabled) ON users TO moz_invite;--> statement-breakpoint
GRANT SELECT (user_id, verified) ON two_factors TO moz_invite;--> statement-breakpoint
GRANT SELECT (user_id, provider_id) ON accounts TO moz_invite;--> statement-breakpoint
GRANT SELECT (user_id) ON admin_members TO moz_invite;--> statement-breakpoint
CREATE POLICY staff_invites_invite ON staff_invites AS PERMISSIVE FOR ALL TO moz_invite
  USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY shop_staff_invite ON shop_staff AS PERMISSIVE FOR ALL TO moz_invite
  USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY shops_invite ON shops AS PERMISSIVE FOR SELECT TO moz_invite USING (true);--> statement-breakpoint
CREATE POLICY users_invite ON users AS PERMISSIVE FOR SELECT TO moz_invite USING (true);--> statement-breakpoint
CREATE POLICY two_factors_invite ON two_factors AS PERMISSIVE FOR SELECT TO moz_invite USING (true);--> statement-breakpoint
CREATE POLICY accounts_invite ON accounts AS PERMISSIVE FOR SELECT TO moz_invite USING (true);--> statement-breakpoint
CREATE POLICY admin_members_invite ON admin_members AS PERMISSIVE FOR SELECT TO moz_invite USING (true);--> statement-breakpoint

-- ── 2. shop_staff from the web: the owner (or an admin owner/support, P2-12) changes role, active, limit and the
--    phone permission of an existing row, nothing else (HIGH 2). Re-activating a row is the accept's job.
REVOKE INSERT, UPDATE, DELETE ON shop_staff FROM moz_app;--> statement-breakpoint
GRANT UPDATE (role, active, per_award_limit, can_reveal_phone, updated_at) ON shop_staff TO moz_app;--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.shop_staff_web_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF current_user = 'moz_app' AND NOT OLD.active AND NEW.active THEN
    RAISE EXCEPTION 'shop_staff: a deactivated member comes back through a new invite'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.shop_staff_web_guard() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER shop_staff_web_guard BEFORE UPDATE ON shop_staff
  FOR EACH ROW EXECUTE FUNCTION public.shop_staff_web_guard();--> statement-breakpoint

-- ── 3. staff_invites: the shop's owner reads, creates, re-sends and revokes its own invites; admins read.
REVOKE ALL ON staff_invites FROM PUBLIC, moz_auth;--> statement-breakpoint
REVOKE DELETE, TRUNCATE, REFERENCES, TRIGGER ON staff_invites FROM moz_app;--> statement-breakpoint
REVOKE TRUNCATE, REFERENCES, TRIGGER ON staff_invites FROM moz_worker;--> statement-breakpoint
ALTER TABLE staff_invites ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE staff_invites FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY staff_invites_owner ON staff_invites AS PERMISSIVE FOR ALL TO moz_app
  USING ((SELECT app_shop_role()) = 'owner' AND shop_id = (SELECT app_shop_id()))
  WITH CHECK ((SELECT app_shop_role()) = 'owner' AND shop_id = (SELECT app_shop_id()));--> statement-breakpoint
CREATE POLICY staff_invites_admin_read ON staff_invites AS PERMISSIVE FOR SELECT TO moz_app
  USING ((SELECT app_is_admin()));--> statement-breakpoint
CREATE TRIGGER staff_invites_set_updated_at BEFORE UPDATE ON staff_invites
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.staff_invites_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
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
  -- Re-send: a new token, the 7 days again, one more send, a finished enrolment forgotten; nothing else.
  IF NEW.token_hash <> OLD.token_hash AND NEW.expires_at = now() + interval '7 days'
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
REVOKE ALL ON FUNCTION public.staff_invites_guard() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER staff_invites_guard BEFORE INSERT OR UPDATE ON staff_invites
  FOR EACH ROW EXECUTE FUNCTION public.staff_invites_guard();--> statement-breakpoint

-- ── 4. Last owner (PRODUCT §2: a shop always keeps an active owner; design check HIGH 1).
CREATE OR REPLACE FUNCTION public.shop_lock_other_owners(p_shop uuid, p_except uuid) RETURNS integer
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT count(*)::integer FROM (
    SELECT 1 FROM public.shop_staff s
     WHERE s.shop_id = p_shop AND s.role = 'owner' AND s.active AND s.id <> p_except
       FOR UPDATE
  ) owners;
$$;--> statement-breakpoint
-- True while a cascade is removing the row: its shop or its user no longer exists in this transaction.
CREATE OR REPLACE FUNCTION public.shop_staff_cascading(p_shop uuid, p_user uuid) RETURNS boolean
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT NOT EXISTS (SELECT 1 FROM public.shops s WHERE s.id = p_shop)
      OR NOT EXISTS (SELECT 1 FROM public.users u WHERE u.id = p_user);
$$;--> statement-breakpoint
-- A non-superuser migrator (moz_owner on staging/production) may hand a function to a role only while that role can
-- CREATE in its schema (KI-120): granted for the owner change, revoked straight after, as 0031/0040/0043 do.
GRANT CREATE ON SCHEMA public TO moz_invite;--> statement-breakpoint
ALTER FUNCTION public.shop_lock_other_owners(uuid, uuid) OWNER TO moz_invite;--> statement-breakpoint
ALTER FUNCTION public.shop_staff_cascading(uuid, uuid) OWNER TO moz_invite;--> statement-breakpoint
REVOKE CREATE ON SCHEMA public FROM moz_invite;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.shop_lock_other_owners(uuid, uuid) FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.shop_staff_cascading(uuid, uuid) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.shop_lock_other_owners(uuid, uuid) TO moz_app, moz_worker, moz_auth;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.shop_staff_cascading(uuid, uuid) TO moz_app, moz_worker, moz_auth;--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.shop_staff_keep_an_owner() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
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
REVOKE ALL ON FUNCTION public.shop_staff_keep_an_owner() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER shop_staff_keep_an_owner AFTER UPDATE OF role, active, shop_id, user_id OR DELETE ON shop_staff
  FOR EACH ROW EXECUTE FUNCTION public.shop_staff_keep_an_owner();--> statement-breakpoint

-- ── 5. C-25 (P0-19 B-SEC-9): a password credential added to an existing user (a customer accepting a staff invite)
--    ends every session that user has, like a role change (0006's function, a moz_rls definer).
CREATE TRIGGER accounts_credential_revoke_sessions AFTER INSERT ON accounts
  FOR EACH ROW WHEN (NEW.provider_id = 'credential')
  EXECUTE FUNCTION public.revoke_sessions_on_privilege_change();--> statement-breakpoint

-- ── 6. Invitee-side definers (EXECUTE: moz_auth). Unknown and malformed hashes answer the same.
CREATE OR REPLACE FUNCTION public.staff_invite_preview(p_hash text)
RETURNS TABLE (status text, invite_id uuid, shop_name text, role text, email text, expires_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  r record;
BEGIN
  IF p_hash IS NULL OR p_hash !~ '^[A-Za-z0-9_-]{43}$' THEN
    RETURN QUERY SELECT 'unknown'::text, NULL::uuid, NULL::text, NULL::text, NULL::text, NULL::timestamptz;
    RETURN;
  END IF;
  SELECT i.id, i.email, i.role::text AS role, i.expires_at, i.accepted_at, i.revoked_at, s.name, s.status
    INTO r
    FROM public.staff_invites i JOIN public.shops s ON s.id = i.shop_id
   WHERE i.token_hash = p_hash;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'unknown'::text, NULL::uuid, NULL::text, NULL::text, NULL::text, NULL::timestamptz;
    RETURN;
  END IF;
  RETURN QUERY SELECT
    CASE WHEN r.accepted_at IS NOT NULL THEN 'accepted'
         WHEN r.revoked_at IS NOT NULL THEN 'revoked'
         WHEN r.status = 'closed' THEN 'shop_closed'
         WHEN now() >= r.expires_at THEN 'expired'
         ELSE 'open' END,
    r.id, r.name, r.role, r.email, r.expires_at;
END;
$$;--> statement-breakpoint

-- The invite gave p_user its password (the service just added the credential): remembered so the sweep can take it
-- back if the invite ends unaccepted. Only on an open invite for that user's own address.
CREATE OR REPLACE FUNCTION public.staff_invite_mark_credential(p_hash text, p_user uuid) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_id uuid;
BEGIN
  SELECT i.id INTO v_id
    FROM public.staff_invites i JOIN public.users u ON u.id = p_user
   WHERE i.token_hash = p_hash AND i.accepted_at IS NULL AND i.revoked_at IS NULL AND now() < i.expires_at
     AND lower(u.email) = i.email
   FOR UPDATE OF i;
  IF v_id IS NULL THEN
    RETURN false;
  END IF;
  UPDATE public.staff_invites SET credential_user_id = p_user, updated_at = now() WHERE id = v_id;
  RETURN true;
END;
$$;--> statement-breakpoint

-- p_user finished TOTP enrolment under this invite, in session p_session (the enrolment endpoints required the
-- invite, C-07; the hook calls this only after a successful verify).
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

-- Accepts an invite for p_user in session p_session. Needs an MFA-verified session (p_mfa), or the very session the
-- enrolment under this invite created, within an hour of it. Under the invite's row lock: open, unexpired, the shop
-- not closed, the account's address is the invite's, not an admin, a verified TOTP. Adds the team row, or
-- re-activates the user's old one with what the invite offers; an active row stays as it is ('already_member').
CREATE OR REPLACE FUNCTION public.staff_invite_accept(
  p_hash text, p_user uuid, p_session uuid, p_mfa boolean, p_staff_id uuid
) RETURNS TABLE (status text, shop_id uuid, invite_id uuid, role text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  i record;
  v_email text;
  v_staff record;
BEGIN
  IF p_hash IS NULL OR p_hash !~ '^[A-Za-z0-9_-]{43}$' OR p_user IS NULL OR p_staff_id IS NULL THEN
    RETURN QUERY SELECT 'unknown'::text, NULL::uuid, NULL::uuid, NULL::text;
    RETURN;
  END IF;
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
$$;--> statement-breakpoint
GRANT CREATE ON SCHEMA public TO moz_invite;--> statement-breakpoint
ALTER FUNCTION public.staff_invite_preview(text) OWNER TO moz_invite;--> statement-breakpoint
ALTER FUNCTION public.staff_invite_mark_credential(text, uuid) OWNER TO moz_invite;--> statement-breakpoint
ALTER FUNCTION public.staff_invite_mark_enrolled(text, uuid, uuid) OWNER TO moz_invite;--> statement-breakpoint
ALTER FUNCTION public.staff_invite_accept(text, uuid, uuid, boolean, uuid) OWNER TO moz_invite;--> statement-breakpoint
REVOKE CREATE ON SCHEMA public FROM moz_invite;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.staff_invite_preview(text) FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.staff_invite_mark_credential(text, uuid) FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.staff_invite_mark_enrolled(text, uuid, uuid) FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.staff_invite_accept(text, uuid, uuid, boolean, uuid) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.staff_invite_preview(text) TO moz_auth;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.staff_invite_mark_credential(text, uuid) TO moz_auth;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.staff_invite_mark_enrolled(text, uuid, uuid) TO moz_auth;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.staff_invite_accept(text, uuid, uuid, boolean, uuid) TO moz_auth;
--> statement-breakpoint

-- ── 7. The Staff page's team list (owner only): users rows are not readable across accounts by the web role, so the
--    names and addresses of the shop's own team come through this definer. The shop comes from the session scope.
GRANT SELECT (name) ON users TO moz_invite;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.app_shop_role() TO moz_invite;--> statement-breakpoint
GRANT SELECT (per_award_limit, can_reveal_phone, created_at) ON shop_staff TO moz_invite;--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.shop_team()
RETURNS TABLE (staff_id uuid, user_id uuid, name text, email text, role text, active boolean,
               per_award_limit integer, can_reveal_phone boolean, joined_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF public.app_shop_role() IS DISTINCT FROM 'owner' THEN
    RAISE EXCEPTION 'shop_team: owners only' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN QUERY
    SELECT s.id, s.user_id, u.name, lower(u.email), s.role::text, s.active, s.per_award_limit, s.can_reveal_phone,
           s.created_at
      FROM public.shop_staff s JOIN public.users u ON u.id = s.user_id
     WHERE s.shop_id = public.app_shop_id()
     ORDER BY s.active DESC, (s.role = 'owner') DESC, lower(u.name), s.id
     LIMIT 500;
END;
$$;--> statement-breakpoint
GRANT CREATE ON SCHEMA public TO moz_invite;--> statement-breakpoint
ALTER FUNCTION public.shop_team() OWNER TO moz_invite;--> statement-breakpoint
REVOKE CREATE ON SCHEMA public FROM moz_invite;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.shop_team() FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.shop_team() TO moz_app;
