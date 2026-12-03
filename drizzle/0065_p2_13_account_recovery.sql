-- P2-13 step D: account recovery (PRODUCT §16, §19 "lost access"; plan docs/phases/P2-13-plan.md §4, security design
-- check 3 Dec).
-- 1. account_recoveries: one live request (open or approved) per user and per new address (by its HMAC key). A row
--    that ends keeps the address's key and masked form only; `old_email` lives on a completed row until the "email
--    changed" notice has gone to the old address (the worker nulls it, 7 days at most).
-- 2. moz_app reads only (no token hash, no address, no key): an admin owner/support every row, a customer their own.
--    Every write goes through the moz_account_recovery definers below or the worker; the guard keeps the
--    transitions (open → approved by a second admin once the new address is confirmed, with the 72 h hold; open or
--    approved → cancelled; approved → completed or failed past the hold, by the completion definer only).
-- 3. Definers (SECURITY DEFINER, owner NOLOGIN moz_account_recovery, KI-66): open (the three proofs checked
--    together), confirm (new-address link), approve, cancel (admin, signed-in customer, old-address link) and
--    complete (worker only: the login email changes, Google links, sessions and the old address's sign-in links go).
-- contract: none needed (new types, table, role and functions).
SET lock_timeout = '5s';--> statement-breakpoint
CREATE TYPE "public"."account_recovery_cancel_source" AS ENUM('admin', 'old_email', 'customer', 'erasure', 'system');--> statement-breakpoint
CREATE TYPE "public"."account_recovery_status" AS ENUM('open', 'approved', 'cancelled', 'completed', 'failed');--> statement-breakpoint
CREATE TABLE "account_recoveries" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"new_email" text,
	"new_email_key" text NOT NULL,
	"new_email_masked" text NOT NULL,
	"confirm_token_hash" text,
	"new_email_confirmed_at" timestamp with time zone,
	"opened_by" uuid NOT NULL,
	"opened_at" timestamp with time zone DEFAULT now() NOT NULL,
	"approved_by" uuid,
	"approved_at" timestamp with time zone,
	"hold_until" timestamp with time zone,
	"cancel_token_hash" text,
	"cancelled_at" timestamp with time zone,
	"cancelled_by" uuid,
	"cancel_source" "account_recovery_cancel_source",
	"completed_at" timestamp with time zone,
	"old_email" text,
	"failure" text,
	"status" "account_recovery_status" DEFAULT 'open' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "account_recoveries_two_admins" CHECK ("account_recoveries"."approved_by" IS NULL OR "account_recoveries"."approved_by" <> "account_recoveries"."opened_by"),
	CONSTRAINT "account_recoveries_hashes" CHECK (("account_recoveries"."confirm_token_hash" IS NULL OR "account_recoveries"."confirm_token_hash" ~ '^[0-9a-f]{64}$')
        AND ("account_recoveries"."cancel_token_hash" IS NULL OR "account_recoveries"."cancel_token_hash" ~ '^[0-9a-f]{64}$')
        AND "account_recoveries"."new_email_key" ~ '^[A-Za-z0-9_-]{22}$'),
	CONSTRAINT "account_recoveries_failure_code" CHECK ("account_recoveries"."failure" IS NULL OR "account_recoveries"."failure" ~ '^[a-z_]{1,40}$'),
	CONSTRAINT "account_recoveries_email_lower" CHECK (("account_recoveries"."new_email" IS NULL OR "account_recoveries"."new_email" = lower("account_recoveries"."new_email"))
        AND ("account_recoveries"."old_email" IS NULL OR "account_recoveries"."status" = 'completed')),
	CONSTRAINT "account_recoveries_canceller" CHECK ("account_recoveries"."cancel_source" IS NULL OR ("account_recoveries"."cancel_source" IN ('admin', 'customer')) = ("account_recoveries"."cancelled_by" IS NOT NULL)),
	CONSTRAINT "account_recoveries_shape" CHECK (CASE "account_recoveries"."status"
        WHEN 'open' THEN "account_recoveries"."new_email" IS NOT NULL AND "account_recoveries"."approved_by" IS NULL AND "account_recoveries"."approved_at" IS NULL
          AND "account_recoveries"."hold_until" IS NULL AND "account_recoveries"."cancel_token_hash" IS NULL AND "account_recoveries"."cancelled_at" IS NULL
          AND "account_recoveries"."cancel_source" IS NULL AND "account_recoveries"."completed_at" IS NULL AND "account_recoveries"."failure" IS NULL
        WHEN 'approved' THEN "account_recoveries"."new_email" IS NOT NULL AND "account_recoveries"."approved_by" IS NOT NULL AND "account_recoveries"."approved_at" IS NOT NULL
          AND "account_recoveries"."hold_until" IS NOT NULL AND "account_recoveries"."new_email_confirmed_at" IS NOT NULL AND "account_recoveries"."confirm_token_hash" IS NULL
          AND "account_recoveries"."cancelled_at" IS NULL AND "account_recoveries"."cancel_source" IS NULL AND "account_recoveries"."completed_at" IS NULL AND "account_recoveries"."failure" IS NULL
        WHEN 'cancelled' THEN "account_recoveries"."new_email" IS NULL AND "account_recoveries"."confirm_token_hash" IS NULL AND "account_recoveries"."cancel_token_hash" IS NULL
          AND "account_recoveries"."cancelled_at" IS NOT NULL AND "account_recoveries"."cancel_source" IS NOT NULL AND "account_recoveries"."completed_at" IS NULL
          AND "account_recoveries"."failure" IS NULL
        WHEN 'completed' THEN "account_recoveries"."new_email" IS NULL AND "account_recoveries"."confirm_token_hash" IS NULL AND "account_recoveries"."cancel_token_hash" IS NULL
          AND "account_recoveries"."approved_by" IS NOT NULL AND "account_recoveries"."completed_at" IS NOT NULL AND "account_recoveries"."cancelled_at" IS NULL
          AND "account_recoveries"."failure" IS NULL
        ELSE "account_recoveries"."new_email" IS NULL AND "account_recoveries"."confirm_token_hash" IS NULL AND "account_recoveries"."cancel_token_hash" IS NULL
          AND "account_recoveries"."approved_by" IS NOT NULL AND "account_recoveries"."completed_at" IS NOT NULL AND "account_recoveries"."cancelled_at" IS NULL
          AND "account_recoveries"."failure" IS NOT NULL END)
);
--> statement-breakpoint
ALTER TABLE "account_recoveries" ADD CONSTRAINT "account_recoveries_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "account_recoveries_one_live_uq" ON "account_recoveries" USING btree ("user_id") WHERE "account_recoveries"."status" IN ('open', 'approved');--> statement-breakpoint
CREATE UNIQUE INDEX "account_recoveries_email_live_uq" ON "account_recoveries" USING btree ("new_email_key") WHERE "account_recoveries"."status" IN ('open', 'approved');--> statement-breakpoint
CREATE INDEX "account_recoveries_due_idx" ON "account_recoveries" USING btree ("hold_until") WHERE "account_recoveries"."status" = 'approved';--> statement-breakpoint
CREATE INDEX "account_recoveries_open_idx" ON "account_recoveries" USING btree ("opened_at") WHERE "account_recoveries"."status" = 'open';--> statement-breakpoint
CREATE INDEX "account_recoveries_user_idx" ON "account_recoveries" USING btree ("user_id","opened_at");--> statement-breakpoint

-- ── 2. privileges, RLS, guard ───────────────────────────────────────────────────────────
REVOKE ALL ON account_recoveries FROM PUBLIC, moz_auth, moz_app;--> statement-breakpoint
REVOKE INSERT, TRUNCATE, REFERENCES, TRIGGER ON account_recoveries FROM moz_worker;--> statement-breakpoint
-- The admin page and Me read the state, never the address, its key, a token hash or the old address.
GRANT SELECT (id, user_id, new_email_masked, new_email_confirmed_at, opened_by, opened_at, approved_by, approved_at,
              hold_until, cancelled_at, cancelled_by, cancel_source, completed_at, failure, status, created_at,
              updated_at)
  ON account_recoveries TO moz_app;--> statement-breakpoint
-- The worker mints the link tokens (their hashes), expires unconfirmed requests, clears the old address once its
-- notice went out, and deletes finished rows past 24 months (P2-13 step F). Completion is the definer's.
GRANT SELECT, DELETE ON account_recoveries TO moz_worker;--> statement-breakpoint
GRANT UPDATE (confirm_token_hash, cancel_token_hash, old_email, status, cancelled_at, cancel_source, new_email,
               updated_at)
  ON account_recoveries TO moz_worker;--> statement-breakpoint
ALTER TABLE account_recoveries ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE account_recoveries FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY account_recoveries_admin_read ON account_recoveries AS PERMISSIVE FOR SELECT TO moz_app
  USING ((SELECT app_admin_role()) IN ('owner', 'support'));--> statement-breakpoint
CREATE POLICY account_recoveries_own_read ON account_recoveries AS PERMISSIVE FOR SELECT TO moz_app
  USING ((SELECT app_scope()) = 'customer' AND user_id = (SELECT app_user_id()));--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.account_recoveries_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status IN ('open', 'approved') OR OLD.updated_at > now() - interval '24 months' THEN
      RAISE EXCEPTION 'account_recoveries: only a finished request older than 24 months is deleted'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'open' OR NEW.opened_at <> now() OR NEW.opened_by IS DISTINCT FROM public.app_user_id()
       OR NEW.user_id = NEW.opened_by OR NEW.confirm_token_hash IS NOT NULL OR NEW.new_email_confirmed_at IS NOT NULL
       OR NEW.old_email IS NOT NULL THEN
      RAISE EXCEPTION 'account_recoveries: a request opens in the opening admin''s name with no server-owned columns'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
  END IF;
  -- Who, about whom, to which address and when never change; the address itself may only go.
  IF NEW.id <> OLD.id OR NEW.user_id <> OLD.user_id OR NEW.new_email_key <> OLD.new_email_key
     OR NEW.new_email_masked <> OLD.new_email_masked OR NEW.opened_by <> OLD.opened_by
     OR NEW.opened_at <> OLD.opened_at OR NEW.created_at <> OLD.created_at
     OR (NEW.new_email IS NOT NULL AND NEW.new_email IS DISTINCT FROM OLD.new_email)
     OR (OLD.new_email_confirmed_at IS NOT NULL AND NEW.new_email_confirmed_at IS DISTINCT FROM OLD.new_email_confirmed_at) THEN
    RAISE EXCEPTION 'account_recoveries: a request''s identity is fixed' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.status = OLD.status THEN
    -- Within a state: open mints/uses its confirm link; approved mints its cancel link; completed loses old_email.
    IF NEW.approved_by IS DISTINCT FROM OLD.approved_by OR NEW.approved_at IS DISTINCT FROM OLD.approved_at
       OR NEW.hold_until IS DISTINCT FROM OLD.hold_until OR NEW.cancelled_at IS DISTINCT FROM OLD.cancelled_at
       OR NEW.cancelled_by IS DISTINCT FROM OLD.cancelled_by OR NEW.cancel_source IS DISTINCT FROM OLD.cancel_source
       OR NEW.completed_at IS DISTINCT FROM OLD.completed_at OR NEW.failure IS DISTINCT FROM OLD.failure
       OR (OLD.status <> 'open' AND (NEW.confirm_token_hash IS DISTINCT FROM OLD.confirm_token_hash
                                     OR NEW.new_email_confirmed_at IS DISTINCT FROM OLD.new_email_confirmed_at))
       OR (OLD.status <> 'approved' AND NEW.cancel_token_hash IS DISTINCT FROM OLD.cancel_token_hash)
       OR (NEW.old_email IS NOT NULL AND NEW.old_email IS DISTINCT FROM OLD.old_email) THEN
      RAISE EXCEPTION 'account_recoveries: that change needs a state transition' USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status = 'open' AND NEW.status = 'approved' THEN
    IF NEW.approved_by IS DISTINCT FROM public.app_user_id() OR NEW.approved_by = OLD.opened_by
       OR NEW.approved_at <> now() OR NEW.hold_until <> now() + interval '72 hours'
       OR OLD.new_email_confirmed_at IS NULL THEN
      RAISE EXCEPTION 'account_recoveries: a second admin approves a confirmed request, with the 72-hour hold'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
  ELSIF OLD.status IN ('open', 'approved') AND NEW.status = 'cancelled' THEN
    IF NEW.cancelled_at <> now() OR NEW.approved_by IS DISTINCT FROM OLD.approved_by
       OR NEW.hold_until IS DISTINCT FROM OLD.hold_until
       OR (NEW.cancel_source IN ('admin', 'customer') AND NEW.cancelled_by IS DISTINCT FROM public.app_user_id())
       OR (NEW.cancel_source = 'system' AND current_user <> 'moz_worker') THEN
      RAISE EXCEPTION 'account_recoveries: a cancellation names its own canceller'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
  ELSIF OLD.status = 'approved' AND NEW.status IN ('completed', 'failed') THEN
    IF current_user <> 'moz_account_recovery' OR now() < OLD.hold_until OR NEW.completed_at <> now()
       OR NEW.approved_by <> OLD.approved_by OR NEW.hold_until <> OLD.hold_until THEN
      RAISE EXCEPTION 'account_recoveries: only the completion runs a request, after its 72-hour hold'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
  ELSE
    RAISE EXCEPTION 'account_recoveries: % → % is not a transition', OLD.status, NEW.status
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.account_recoveries_guard() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER account_recoveries_guard BEFORE INSERT OR UPDATE OR DELETE ON account_recoveries
  FOR EACH ROW EXECUTE FUNCTION public.account_recoveries_guard();--> statement-breakpoint
CREATE TRIGGER account_recoveries_set_updated_at BEFORE UPDATE ON account_recoveries
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
--> statement-breakpoint

-- ── 3. the recovery definers ────────────────────────────────────────────────────────────
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'moz_account_recovery') THEN
    CREATE ROLE moz_account_recovery NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  END IF;
END;
$$;--> statement-breakpoint
GRANT moz_account_recovery TO CURRENT_USER;--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO moz_account_recovery;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.app_admin_role() TO moz_account_recovery;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.app_user_id() TO moz_account_recovery;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.app_scope() TO moz_account_recovery;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON account_recoveries TO moz_account_recovery;--> statement-breakpoint
GRANT SELECT (id, email, blocked_at, erased_at) ON users TO moz_account_recovery;--> statement-breakpoint
GRANT UPDATE (email, email_verified) ON users TO moz_account_recovery;--> statement-breakpoint
GRANT SELECT (user_id, member_id, phone_hash, erased_at) ON customer_profiles TO moz_account_recovery;--> statement-breakpoint
GRANT SELECT (id, user_id) ON memberships TO moz_account_recovery;--> statement-breakpoint
GRANT SELECT (membership_id, shop_id, type, created_at) ON ledger_entries TO moz_account_recovery;--> statement-breakpoint
GRANT SELECT (user_id, role, active, invited_by, created_at) ON admin_members TO moz_account_recovery;--> statement-breakpoint
GRANT SELECT (user_id) ON shop_staff TO moz_account_recovery;--> statement-breakpoint
GRANT SELECT (user_id, kind, status) ON data_requests TO moz_account_recovery;--> statement-breakpoint
GRANT SELECT (user_id, provider_id), DELETE ON accounts TO moz_account_recovery;--> statement-breakpoint
GRANT SELECT (user_id), DELETE ON sessions TO moz_account_recovery;--> statement-breakpoint
GRANT SELECT (value), DELETE ON verifications TO moz_account_recovery;--> statement-breakpoint
-- USING (true) throughout: each definer names its one request or account and decides itself; the column grants
-- limit what it reads and changes, and the guard keeps the transitions.
CREATE POLICY account_recoveries_definer ON account_recoveries AS PERMISSIVE FOR ALL TO moz_account_recovery
  USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY users_account_recovery ON users AS PERMISSIVE FOR ALL TO moz_account_recovery
  USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY customer_profiles_account_recovery ON customer_profiles AS PERMISSIVE FOR SELECT
  TO moz_account_recovery USING (true);--> statement-breakpoint
CREATE POLICY memberships_account_recovery ON memberships AS PERMISSIVE FOR SELECT TO moz_account_recovery
  USING (true);--> statement-breakpoint
CREATE POLICY ledger_entries_account_recovery ON ledger_entries AS PERMISSIVE FOR SELECT TO moz_account_recovery
  USING (true);--> statement-breakpoint
CREATE POLICY admin_members_account_recovery ON admin_members AS PERMISSIVE FOR SELECT TO moz_account_recovery
  USING (true);--> statement-breakpoint
CREATE POLICY shop_staff_account_recovery ON shop_staff AS PERMISSIVE FOR SELECT TO moz_account_recovery
  USING (true);--> statement-breakpoint
CREATE POLICY data_requests_account_recovery ON data_requests AS PERMISSIVE FOR SELECT TO moz_account_recovery
  USING (true);--> statement-breakpoint
CREATE POLICY accounts_account_recovery ON accounts AS PERMISSIVE FOR ALL TO moz_account_recovery
  USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY sessions_account_recovery ON sessions AS PERMISSIVE FOR ALL TO moz_account_recovery
  USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY verifications_account_recovery ON verifications AS PERMISSIVE FOR ALL TO moz_account_recovery
  USING (true) WITH CHECK (true);--> statement-breakpoint

-- Who can be recovered (plan §4 [8]): a customer only. Null when the account may be recovered, or why not:
-- 'privileged' (an admin or shop team row: password reset / Team), 'blocked', 'erased', 'erasure_pending'.
CREATE OR REPLACE FUNCTION public.account_recovery_ineligible(p_user uuid)
RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT CASE
    WHEN u.id IS NULL OR u.erased_at IS NOT NULL THEN 'erased'
    WHEN EXISTS (SELECT 1 FROM public.admin_members a WHERE a.user_id = p_user)
      OR EXISTS (SELECT 1 FROM public.shop_staff s WHERE s.user_id = p_user) THEN 'privileged'
    WHEN u.blocked_at IS NOT NULL THEN 'blocked'
    WHEN EXISTS (SELECT 1 FROM public.data_requests d
                 WHERE d.user_id = p_user AND d.kind = 'deletion' AND d.status = 'pending') THEN 'erasure_pending'
  END
  FROM (SELECT 1) one LEFT JOIN public.users u ON u.id = p_user;
$$;--> statement-breakpoint

-- Opens a request after the three proofs (plan §4 "Open"): the member ID names the account; its phone's blind index
-- and the shop of its latest visit (earn or redeem) must both match. Any mismatch → 'mismatch' and nothing else (the
-- caller answers one generic message). Then: 'erased' | 'privileged' | 'blocked' | 'erasure_pending' (who),
-- 'same_email' (the account's own address), 'email_taken' (another account's address, or another live request's),
-- 'already_open' (this account has a live request), or 'opened'.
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

-- The new address's link (public page, POST): marks it confirmed and uses up the token. 'confirmed' or 'invalid'
-- (unknown, used, expired after 72 h, or no longer open: one answer that reveals nothing).
CREATE OR REPLACE FUNCTION public.account_recovery_confirm(p_id uuid, p_token_hash text)
RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF p_token_hash IS NULL OR p_token_hash !~ '^[0-9a-f]{64}$' THEN
    RETURN 'invalid';
  END IF;
  UPDATE public.account_recoveries r SET new_email_confirmed_at = now(), confirm_token_hash = NULL
   WHERE r.id = p_id AND r.status = 'open' AND r.new_email_confirmed_at IS NULL
     AND r.confirm_token_hash = p_token_hash AND r.opened_at > now() - interval '72 hours';
  RETURN CASE WHEN FOUND THEN 'confirmed' ELSE 'invalid' END;
END;
$$;--> statement-breakpoint

-- The second admin's approval (plan §4 "Approve" [7]). 'approved', or why not: 'missing', 'not_open', 'same_admin',
-- 'unconfirmed', 'admin_too_new' (either admin's membership under 7 days old), 'invited' (one invited the other in
-- the last 30 days), 'opener_gone' (the opener is no longer an active owner/support), who-can-be-recovered, or
-- 'email_taken'.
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
$$;--> statement-breakpoint

-- Cancels a live request (plan §4 "Cancel"). With a token: the old address's link (source 'old_email'; the token
-- must match an approved request's). Without: an admin owner/support (source 'admin') or the signed-in customer it
-- is about (source 'customer'). 'cancelled', or 'invalid' (unknown, not theirs, wrong token) or 'finished'.
CREATE OR REPLACE FUNCTION public.account_recovery_cancel(p_id uuid, p_token_hash text)
RETURNS TABLE (outcome text, user_id uuid, source text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  me uuid := public.app_user_id();
  r public.account_recoveries%ROWTYPE;
  src public.account_recovery_cancel_source;
BEGIN
  SELECT * INTO r FROM public.account_recoveries x WHERE x.id = p_id FOR UPDATE;
  IF p_token_hash IS NOT NULL THEN
    IF NOT FOUND OR p_token_hash !~ '^[0-9a-f]{64}$' OR r.cancel_token_hash IS NULL
       OR r.cancel_token_hash <> p_token_hash OR r.status <> 'approved' THEN
      RETURN QUERY SELECT 'invalid'::text, NULL::uuid, NULL::text;
      RETURN;
    END IF;
    src := 'old_email';
    me := NULL;
  ELSIF me IS NOT NULL AND public.app_admin_role() IN ('owner', 'support') THEN
    IF NOT FOUND THEN
      RETURN QUERY SELECT 'invalid'::text, NULL::uuid, NULL::text;
      RETURN;
    END IF;
    src := 'admin';
  ELSIF me IS NOT NULL AND public.app_scope() = 'customer' AND FOUND AND r.user_id = me THEN
    src := 'customer';
  ELSE
    RETURN QUERY SELECT 'invalid'::text, NULL::uuid, NULL::text;
    RETURN;
  END IF;
  IF r.status NOT IN ('open', 'approved') THEN
    RETURN QUERY SELECT 'finished'::text, r.user_id, src::text;
    RETURN;
  END IF;
  UPDATE public.account_recoveries x
     SET status = 'cancelled', cancelled_at = now(), cancelled_by = me, cancel_source = src, new_email = NULL,
         confirm_token_hash = NULL, cancel_token_hash = NULL
   WHERE x.id = p_id;
  RETURN QUERY SELECT 'cancelled'::text, r.user_id, src::text;
END;
$$;--> statement-breakpoint

-- The worker's completion past the hold (plan §4 "Complete"), all in the caller's transaction: who-can-be-recovered
-- and the address are checked again; then the login email changes (unverified until the first magic-link sign-in),
-- Google links, sessions and the old address's pending sign-in links are deleted, and the row keeps the old address
-- for its notice. 'completed', 'failed' (with the reason), or 'skipped' (not approved, or still held).
CREATE OR REPLACE FUNCTION public.account_recovery_complete(p_id uuid)
RETURNS TABLE (outcome text, failure text, user_id uuid, old_email text, new_email text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  r public.account_recoveries%ROWTYPE;
  previous text;
  why text;
BEGIN
  SELECT * INTO r FROM public.account_recoveries x WHERE x.id = p_id FOR UPDATE;
  IF NOT FOUND OR r.status <> 'approved' OR r.hold_until > now() THEN
    RETURN QUERY SELECT 'skipped'::text, NULL::text, r.user_id, NULL::text, NULL::text;
    RETURN;
  END IF;
  SELECT u.email INTO previous FROM public.users u WHERE u.id = r.user_id FOR UPDATE;
  why := public.account_recovery_ineligible(r.user_id);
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
  UPDATE public.users u SET email = r.new_email, email_verified = false WHERE u.id = r.user_id;
  DELETE FROM public.accounts a WHERE a.user_id = r.user_id AND a.provider_id = 'google';
  DELETE FROM public.sessions s WHERE s.user_id = r.user_id;
  -- Better Auth keeps a magic link's address in `value` (JSON): the old address's pending links stop working.
  DELETE FROM public.verifications v
   WHERE pg_input_is_valid(v.value, 'jsonb') AND v.value::jsonb ->> 'email' = previous;
  UPDATE public.account_recoveries x
     SET status = 'completed', completed_at = now(), new_email = NULL, cancel_token_hash = NULL, old_email = previous
   WHERE x.id = p_id;
  RETURN QUERY SELECT 'completed'::text, NULL::text, r.user_id, previous, r.new_email;
END;
$$;--> statement-breakpoint
GRANT CREATE ON SCHEMA public TO moz_account_recovery;--> statement-breakpoint
ALTER FUNCTION public.account_recovery_ineligible(uuid) OWNER TO moz_account_recovery;--> statement-breakpoint
ALTER FUNCTION public.account_recovery_open(uuid, text, text, uuid, text, text, text) OWNER TO moz_account_recovery;--> statement-breakpoint
ALTER FUNCTION public.account_recovery_confirm(uuid, text) OWNER TO moz_account_recovery;--> statement-breakpoint
ALTER FUNCTION public.account_recovery_approve(uuid) OWNER TO moz_account_recovery;--> statement-breakpoint
ALTER FUNCTION public.account_recovery_cancel(uuid, text) OWNER TO moz_account_recovery;--> statement-breakpoint
ALTER FUNCTION public.account_recovery_complete(uuid) OWNER TO moz_account_recovery;--> statement-breakpoint
REVOKE CREATE ON SCHEMA public FROM moz_account_recovery;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.account_recovery_ineligible(uuid) FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.account_recovery_open(uuid, text, text, uuid, text, text, text) FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.account_recovery_confirm(uuid, text) FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.account_recovery_approve(uuid) FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.account_recovery_cancel(uuid, text) FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.account_recovery_complete(uuid) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.account_recovery_open(uuid, text, text, uuid, text, text, text) TO moz_app;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.account_recovery_confirm(uuid, text) TO moz_app;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.account_recovery_approve(uuid) TO moz_app;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.account_recovery_cancel(uuid, text) TO moz_app;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.account_recovery_complete(uuid) TO moz_worker;
