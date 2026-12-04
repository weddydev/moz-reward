-- P2-13 step E: erasure (PRODUCT §17, COMPLIANCE §2, SECURITY §7; plan docs/phases/P2-13-plan.md §6, security design
-- check 3 Dec [4] [9] [11] [12]; CARRIED C-57, C-104, C-115, C-122, C-135).
-- 1. erasure_notices: the erased account's old address, only until the deletion-confirmed mail has gone (worker
--    reads and deletes; the erasure definer writes; no web role).
-- 2. customer_erase(request): SECURITY DEFINER owned by the NOLOGIN moz_erasure (KI-66), EXECUTE for moz_worker only.
--    One transaction (the caller's): the account and profile anonymised, identity rows deleted, member notes deleted,
--    block reasons nulled, live redeem codes voided, open requests / exports / recoveries cancelled, team rows removed
--    (never a shop's last active owner: refused unless the shop is closed, when that one row stays [12]), staff
--    invites to the address revoked and scrubbed, the user's own notices deleted, outbox / dead-letter rows naming
--    the address redacted, receipt photos released, the deletion request completed. The ledger, rewards, receipts,
--    memberships, consents and audit rows are not touched: they hold ids only.
-- 3. customer_erasure_blocker(user): the same refusals, for the admin's "Erase now" before it queues the job.
-- 4. customer_profiles_guard: erasure may clear the 13+ declaration (C-57); `erased_at` never goes back.
-- 5. staff_invite_accept: refuses a blocked, erased or erasure-pending account (C-135).
-- 6. account_recoveries_guard: the erasure may replace an ended request's address key and masked address.
-- contract: none needed (a new table, role and functions; the replaced guards and accept refuse more, the recovery
-- guard allows one more change to the erasure role only).
SET lock_timeout = '5s';--> statement-breakpoint
CREATE TABLE "erasure_notices" (
	"request_id" uuid PRIMARY KEY NOT NULL,
	"email" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "erasure_notices_email_shape" CHECK ("erasure_notices"."email" = lower("erasure_notices"."email") AND char_length("erasure_notices"."email") BETWEEN 3 AND 254)
);
--> statement-breakpoint
ALTER TABLE "erasure_notices" ADD CONSTRAINT "erasure_notices_request_id_data_requests_id_fk" FOREIGN KEY ("request_id") REFERENCES "public"."data_requests"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "erasure_notices_created_idx" ON "erasure_notices" USING btree ("created_at");
--> statement-breakpoint

-- ── 1. erasure_notices privileges and RLS ───────────────────────────────────────────────
REVOKE ALL ON erasure_notices FROM PUBLIC, moz_app, moz_auth;--> statement-breakpoint
REVOKE INSERT, UPDATE, TRUNCATE, REFERENCES, TRIGGER ON erasure_notices FROM moz_worker;--> statement-breakpoint
GRANT SELECT, DELETE ON erasure_notices TO moz_worker;--> statement-breakpoint
ALTER TABLE erasure_notices ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE erasure_notices FORCE ROW LEVEL SECURITY;--> statement-breakpoint

-- ── 2. the erasure role ─────────────────────────────────────────────────────────────────
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'moz_erasure') THEN
    CREATE ROLE moz_erasure NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  END IF;
END;
$$;--> statement-breakpoint
GRANT moz_erasure TO CURRENT_USER;--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO moz_erasure;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.app_admin_role() TO moz_erasure;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.app_user_id() TO moz_erasure;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.app_scope() TO moz_erasure;--> statement-breakpoint
-- The last-owner trigger (0042) runs as the deleting role and calls these two.
GRANT EXECUTE ON FUNCTION public.shop_lock_other_owners(uuid, uuid) TO moz_erasure;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.shop_staff_cascading(uuid, uuid) TO moz_erasure;--> statement-breakpoint
GRANT INSERT ON erasure_notices TO moz_erasure;--> statement-breakpoint
GRANT SELECT (id, email, erased_at) ON users TO moz_erasure;--> statement-breakpoint
GRANT UPDATE (name, email, email_verified, image, two_factor_enabled, erased_at) ON users TO moz_erasure;--> statement-breakpoint
GRANT SELECT (user_id, erased_at) ON customer_profiles TO moz_erasure;--> statement-breakpoint
GRANT UPDATE (full_name, phone_enc, phone_key_id, phone_hash, birthday_day, birthday_month, sound_on, reduce_motion,
              is_adult_confirmed, adult_confirmed_at, age_declared_at, erased_at)
  ON customer_profiles TO moz_erasure;--> statement-breakpoint
GRANT SELECT (user_id) ON admin_members TO moz_erasure;--> statement-breakpoint
GRANT SELECT (id, status) ON shops TO moz_erasure;--> statement-breakpoint
GRANT SELECT (id, shop_id, user_id, role, active), DELETE ON shop_staff TO moz_erasure;--> statement-breakpoint
GRANT SELECT (user_id), DELETE ON accounts TO moz_erasure;--> statement-breakpoint
GRANT SELECT (user_id), DELETE ON two_factors TO moz_erasure;--> statement-breakpoint
GRANT SELECT (user_id), DELETE ON passkeys TO moz_erasure;--> statement-breakpoint
GRANT SELECT (user_id), DELETE ON sessions TO moz_erasure;--> statement-breakpoint
GRANT SELECT (identifier, value), DELETE ON verifications TO moz_erasure;--> statement-breakpoint
GRANT SELECT (member_user_id), DELETE ON member_notes TO moz_erasure;--> statement-breakpoint
GRANT SELECT (user_id, reason, unblock_reason), UPDATE (reason, unblock_reason) ON account_blocks TO moz_erasure;--> statement-breakpoint
GRANT SELECT (id, user_id) ON memberships TO moz_erasure;--> statement-breakpoint
GRANT SELECT (id, membership_id, status), UPDATE (status, voided_at, void_reason) ON redemption_codes TO moz_erasure;--> statement-breakpoint
GRANT SELECT (user_id, status, reject_note), UPDATE (status, decided_at, reject_note, updated_at)
  ON point_requests TO moz_erasure;--> statement-breakpoint
GRANT SELECT (id, user_id, kind, status, link_token_hash), UPDATE (status, finished_at, link_token_hash, link_expires_at)
  ON data_requests TO moz_erasure;--> statement-breakpoint
GRANT SELECT (id, user_id, status, old_email),
      UPDATE (status, cancelled_at, cancel_source, new_email, confirm_token_hash, cancel_token_hash, old_email,
              new_email_key, new_email_masked)
  ON account_recoveries TO moz_erasure;--> statement-breakpoint
GRANT SELECT (id, email, accepted_at, revoked_at), UPDATE (email, revoked_at, updated_at)
  ON staff_invites TO moz_erasure;--> statement-breakpoint
GRANT SELECT (user_id), DELETE ON notifications TO moz_erasure;--> statement-breakpoint
GRANT SELECT (payload, last_error), UPDATE (payload, last_error) ON outbox TO moz_erasure;--> statement-breakpoint
GRANT SELECT (payload, error), UPDATE (payload, error) ON failed_jobs TO moz_erasure;--> statement-breakpoint
GRANT SELECT (membership_id, photo_upload_id) ON receipts TO moz_erasure;--> statement-breakpoint
GRANT SELECT (id, status, released_at), UPDATE (released_at) ON uploads TO moz_erasure;--> statement-breakpoint
-- USING (true) throughout: the one definer names the one request and its account and decides itself; the column
-- grants limit what it reads and changes; the tables' guards and the last-owner trigger still run.
CREATE POLICY erasure_notices_erasure ON erasure_notices AS PERMISSIVE FOR INSERT TO moz_erasure
  WITH CHECK (true);--> statement-breakpoint
CREATE POLICY users_erasure ON users AS PERMISSIVE FOR ALL TO moz_erasure USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY customer_profiles_erasure ON customer_profiles AS PERMISSIVE FOR ALL TO moz_erasure
  USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY admin_members_erasure ON admin_members AS PERMISSIVE FOR SELECT TO moz_erasure USING (true);--> statement-breakpoint
CREATE POLICY shops_erasure ON shops AS PERMISSIVE FOR SELECT TO moz_erasure USING (true);--> statement-breakpoint
CREATE POLICY shop_staff_erasure ON shop_staff AS PERMISSIVE FOR ALL TO moz_erasure USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY accounts_erasure ON accounts AS PERMISSIVE FOR ALL TO moz_erasure USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY two_factors_erasure ON two_factors AS PERMISSIVE FOR ALL TO moz_erasure
  USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY passkeys_erasure ON passkeys AS PERMISSIVE FOR ALL TO moz_erasure USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY sessions_erasure ON sessions AS PERMISSIVE FOR ALL TO moz_erasure USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY verifications_erasure ON verifications AS PERMISSIVE FOR ALL TO moz_erasure
  USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY member_notes_erasure ON member_notes AS PERMISSIVE FOR ALL TO moz_erasure
  USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY account_blocks_erasure ON account_blocks AS PERMISSIVE FOR ALL TO moz_erasure
  USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY memberships_erasure ON memberships AS PERMISSIVE FOR SELECT TO moz_erasure USING (true);--> statement-breakpoint
CREATE POLICY redemption_codes_erasure ON redemption_codes AS PERMISSIVE FOR ALL TO moz_erasure
  USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY point_requests_erasure ON point_requests AS PERMISSIVE FOR ALL TO moz_erasure
  USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY data_requests_erasure ON data_requests AS PERMISSIVE FOR ALL TO moz_erasure
  USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY account_recoveries_erasure ON account_recoveries AS PERMISSIVE FOR ALL TO moz_erasure
  USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY staff_invites_erasure ON staff_invites AS PERMISSIVE FOR ALL TO moz_erasure
  USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY notifications_erasure ON notifications AS PERMISSIVE FOR ALL TO moz_erasure
  USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY outbox_erasure ON outbox AS PERMISSIVE FOR ALL TO moz_erasure USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY receipts_erasure ON receipts AS PERMISSIVE FOR SELECT TO moz_erasure USING (true);--> statement-breakpoint
CREATE POLICY uploads_erasure ON uploads AS PERMISSIVE FOR ALL TO moz_erasure USING (true) WITH CHECK (true);--> statement-breakpoint

-- ── 3. who can be erased ───────────────────────────────────────────────────────────────
-- Null when the account can be erased, or why not: 'missing', 'erased', 'admin' (Team page), 'sole_owner' (the only
-- active owner of a shop that isn't closed: "transfer ownership or close the shop first", C-122). A snapshot for the
-- admin's "Erase now"; customer_erase decides again under the owners' locks. An admin owner or support only.
CREATE OR REPLACE FUNCTION public.customer_erasure_blocker(p_user uuid)
RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  u record;
BEGIN
  IF public.app_user_id() IS NULL OR public.app_admin_role() IS NULL
     OR public.app_admin_role() NOT IN ('owner', 'support') THEN
    RAISE EXCEPTION 'customer_erasure_blocker: an admin owner or support only' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT x.id, x.erased_at INTO u FROM public.users x WHERE x.id = p_user;
  IF NOT FOUND THEN
    RETURN 'missing';
  ELSIF u.erased_at IS NOT NULL THEN
    RETURN 'erased';
  ELSIF EXISTS (SELECT 1 FROM public.admin_members a WHERE a.user_id = p_user) THEN
    RETURN 'admin';
  ELSIF EXISTS (SELECT 1 FROM public.shop_staff s JOIN public.shops sh ON sh.id = s.shop_id
                 WHERE s.user_id = p_user AND s.role = 'owner' AND s.active AND sh.status <> 'closed'
                   AND NOT EXISTS (SELECT 1 FROM public.shop_staff o
                                    WHERE o.shop_id = s.shop_id AND o.role = 'owner' AND o.active
                                      AND o.id <> s.id)) THEN
    RETURN 'sole_owner';
  END IF;
  RETURN NULL;
END;
$$;--> statement-breakpoint

-- ── 4. the erasure ────────────────────────────────────────────────────────────────────
-- Erases the account a pending deletion request names, in the caller's (the worker's) transaction. Returns
-- 'erased' with counts; 'already' (the account was erased before: the request is closed, nothing else changes);
-- or a refusal that changes nothing: 'invalid' (no such deletion request), 'not_pending', 'admin', 'sole_owner'.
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
  n_photos integer;
  n_redacted integer;
  n_dead integer;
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
   WHERE strpos(lower(v.identifier), v_email) > 0 OR strpos(lower(coalesce(v.value, '')), v_email) > 0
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
  -- [4] Invites to the old address: open ones revoked; every one's address replaced.
  UPDATE public.staff_invites i SET revoked_at = now(), updated_at = now()
   WHERE i.email = v_email AND i.accepted_at IS NULL AND i.revoked_at IS NULL;
  UPDATE public.staff_invites i SET email = 'erased+' || i.id::text || '@erased.invalid', updated_at = now()
   WHERE i.email = v_email;
  GET DIAGNOSTICS n_invites = ROW_COUNT;

  -- Their own notices go; queued and dead-lettered jobs carry ids only, but any that name the address are redacted.
  DELETE FROM public.notifications n WHERE n.user_id = v_user;
  GET DIAGNOSTICS n_notices = ROW_COUNT;
  UPDATE public.outbox x SET payload = '{"redacted":"erasure"}'::jsonb, last_error = NULL
   WHERE strpos(lower(x.payload::text), v_email) > 0 OR strpos(lower(coalesce(x.last_error, '')), v_email) > 0;
  GET DIAGNOSTICS n_redacted = ROW_COUNT;
  UPDATE public.failed_jobs f SET payload = '{"redacted":"erasure"}'::jsonb, error = '[redacted]'
   WHERE strpos(lower(f.payload::text), v_email) > 0 OR strpos(lower(f.error), v_email) > 0;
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
    'photos', n_photos, 'redactedJobs', n_redacted + n_dead);
END;
$$;--> statement-breakpoint
GRANT CREATE ON SCHEMA public TO moz_erasure;--> statement-breakpoint
ALTER FUNCTION public.customer_erasure_blocker(uuid) OWNER TO moz_erasure;--> statement-breakpoint
ALTER FUNCTION public.customer_erase(uuid) OWNER TO moz_erasure;--> statement-breakpoint
REVOKE CREATE ON SCHEMA public FROM moz_erasure;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.customer_erasure_blocker(uuid) FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.customer_erase(uuid) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.customer_erasure_blocker(uuid) TO moz_app;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.customer_erase(uuid) TO moz_worker;
--> statement-breakpoint

-- ── 5. C-57: erasure clears the 13+ declaration; an erased profile stays erased ──────────────
-- 0019/0063's guard plus two rules: age_declared_at may go back to NULL only in the update that erases the profile
-- (never from the web role), and erased_at, once set, never changes.
CREATE OR REPLACE FUNCTION public.customer_profiles_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  -- What a customer may change on their own profile, plus the column the DB maintains itself. Everything else
  -- is protected by default, so a new column is too (tests/integration/profile-guard.test.ts classifies them).
  customer_writable CONSTANT text[] := ARRAY['full_name', 'phone_enc', 'phone_key_id', 'phone_hash',
    'birthday_day', 'birthday_month', 'sound_on', 'reduce_motion', 'updated_at'];
BEGIN
  IF TG_OP = 'UPDATE' AND (NEW.user_id IS DISTINCT FROM OLD.user_id
      OR NEW.member_id IS DISTINCT FROM OLD.member_id
      OR NEW.created_at IS DISTINCT FROM OLD.created_at
      OR (OLD.age_declared_at IS NOT NULL AND NEW.age_declared_at IS DISTINCT FROM OLD.age_declared_at
          AND NOT (NEW.age_declared_at IS NULL AND OLD.erased_at IS NULL AND NEW.erased_at IS NOT NULL
                   AND current_user <> 'moz_app'))) THEN
    RAISE EXCEPTION 'customer_profiles: user_id, member_id, created_at and age_declared_at never change'
      USING ERRCODE = 'restrict_violation';
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.erased_at IS NOT NULL AND NEW.erased_at IS DISTINCT FROM OLD.erased_at THEN
    RAISE EXCEPTION 'customer_profiles: an erased profile stays erased' USING ERRCODE = 'restrict_violation';
  END IF;
  -- Only the web role is limited further; the worker (erasure) and migrations are not.
  IF current_user <> 'moz_app' THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.is_adult_confirmed OR NEW.adult_confirmed_at IS NOT NULL OR NEW.erased_at IS NOT NULL
       OR NEW.age_declared_at IS DISTINCT FROM now()
       OR NEW.created_at <> now() OR NEW.updated_at <> now() THEN
      RAISE EXCEPTION 'customer_profiles: a customer may not set server-owned columns'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
  END IF;
  IF (to_jsonb(NEW) - customer_writable) IS DISTINCT FROM (to_jsonb(OLD) - customer_writable) THEN
    RAISE EXCEPTION 'customer_profiles: a customer may change only their name, phone, birthday and preferences'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint

-- ── 6. C-135: staff_invite_accept (0042) refuses a blocked, erased or erasure-pending account ─────────────
-- 0042's body plus the account-state check after the address check; the caller answers it as `wrong_account`.
GRANT SELECT (blocked_at, erased_at) ON users TO moz_invite;--> statement-breakpoint
GRANT SELECT (user_id, kind, status) ON data_requests TO moz_invite;--> statement-breakpoint
CREATE POLICY data_requests_invite ON data_requests AS PERMISSIVE FOR SELECT TO moz_invite USING (true);--> statement-breakpoint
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

-- ── 7. account_recoveries_guard (0065) + the erasure's scrub of an ended request's address key and mask ──────────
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
  -- P2-13 step E: the erasure (moz_erasure) replaces an ended request's address key and masked address too.
  IF NEW.id <> OLD.id OR NEW.user_id <> OLD.user_id
     OR ((NEW.new_email_key <> OLD.new_email_key OR NEW.new_email_masked <> OLD.new_email_masked)
         AND NOT (current_user = 'moz_erasure' AND OLD.status NOT IN ('open', 'approved')
                  AND NEW.new_email_masked = 'erased'))
     OR NEW.opened_by <> OLD.opened_by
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
$$;
