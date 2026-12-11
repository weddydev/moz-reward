-- P4-03 Reveal number, hide number, 18+ confirmation (PRODUCT §3, §13; COMPLIANCE §2.6, §7; plan
-- docs/phases/P4-03-plan.md §2, §6, §9 MUST 1/3/4/6/8, SHOULD 2/5; DECISIONS 11 Dec "P4-03 step B"):
-- * listing_reveals: one row per buyer, listing and London day (`reveal_day`), with the seller's id as a snapshot.
--   C-215: the listing foreign key goes, so a reveal log outlives the listing's 30-day purge and the seller's erasure
--   for its own 12 months, holding ids, the day and the time only (§9 MUST 4). moz_app loses its read (§9 MUST 3):
--   only the definer, the export and the retention purge touch the table. The unique (viewer, day, listing) index and
--   the seller index are built CONCURRENTLY: drizzle/concurrent/0126_*.
-- * listings.contact_phone_hidden: the seller hides or shows their number on an open listing; listings_guard lets that
--   toggle through without the version rule, alone in its update (plan D8).
-- * listing_reveal (SECURITY DEFINER, owner moz_reveal): the reveal's walls, under a per-buyer advisory lock (READ
--   COMMITTED): an open, 18+ buyer; a live listing of an open seller with no block either way; not their own; the
--   number not hidden; a same-day repeat free; at most 20 listings a London day (the DB's second count behind Redis).
--   It logs the reveal and returns the sealed number (only for `ok`); the caller opens it in the same transaction.
-- * age_refusals + customer_confirm_adult (SECURITY DEFINER, owner moz_age): the birth month and year are checked
--   once and never stored; 18+ sets the profile's flag and date, under 18 keeps only the answer's date (12 months).
--   Erasure deletes the refusal (own trigger, §9 LOW 1); the worker deletes it after 12 months (guard).
-- contract: listing_reveals has had no writer since 0122 (asserted empty below: the definer is new here), so its two
-- new columns are added NOT NULL without a default, its CHECK and seller FK validate at once on no rows, and dropping
-- the listing FK only stops a cascade (C-215). listings gains a column with a constant default (no rewrite).
SET lock_timeout = '5s';--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.listing_reveals) THEN
    RAISE EXCEPTION '0126: listing_reveals must be empty (no writer before P4-03)';
  END IF;
END;
$$;--> statement-breakpoint
CREATE TABLE "age_refusals" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"refused_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "listing_reveals" DROP CONSTRAINT "listing_reveals_listing_id_listings_id_fk";--> statement-breakpoint
ALTER TABLE "listing_reveals" ADD COLUMN "seller_id" uuid NOT NULL;--> statement-breakpoint
ALTER TABLE "listing_reveals" ADD COLUMN "reveal_day" date NOT NULL;--> statement-breakpoint
ALTER TABLE "listings" ADD COLUMN "contact_phone_hidden" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "age_refusals" ADD CONSTRAINT "age_refusals_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "age_refusals_refused_idx" ON "age_refusals" USING btree ("refused_at");--> statement-breakpoint
ALTER TABLE "listing_reveals" ADD CONSTRAINT "listing_reveals_seller_id_users_id_fk" FOREIGN KEY ("seller_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action NOT VALID;--> statement-breakpoint
ALTER TABLE "listing_reveals" VALIDATE CONSTRAINT "listing_reveals_seller_id_users_id_fk";--> statement-breakpoint
ALTER TABLE "listing_reveals" ADD CONSTRAINT "listing_reveals_not_own" CHECK ("listing_reveals"."viewer_id" <> "listing_reveals"."seller_id") NOT VALID;--> statement-breakpoint
ALTER TABLE "listing_reveals" VALIDATE CONSTRAINT "listing_reveals_not_own";--> statement-breakpoint

-- ── grants and RLS ──────────────────────────────────────────────────────────────────────────────────────────
-- §9 MUST 3: no web read of the reveal log (the table grant would cover seller_id); nothing in the app reads it.
REVOKE ALL ON listing_reveals FROM moz_app;--> statement-breakpoint
DROP POLICY listing_reveals_own_read ON listing_reveals;--> statement-breakpoint
GRANT SELECT (contact_phone_hidden), UPDATE (contact_phone_hidden) ON listings TO moz_app;--> statement-breakpoint
REVOKE ALL ON age_refusals FROM PUBLIC, moz_auth, moz_app;--> statement-breakpoint
REVOKE TRUNCATE, REFERENCES, TRIGGER ON age_refusals FROM moz_worker;--> statement-breakpoint
-- The customer reads their own (the Me row's lock); an admin Owner or Support reads and clears one (audited by the
-- service, plan §4, §9 SHOULD 3). Only customer_confirm_adult writes one.
GRANT SELECT, DELETE ON age_refusals TO moz_app;--> statement-breakpoint
ALTER TABLE age_refusals ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE age_refusals FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY age_refusals_own_read ON age_refusals AS PERMISSIVE FOR SELECT TO moz_app
  USING ((SELECT app_scope()) = 'customer' AND user_id = (SELECT app_user_id()));--> statement-breakpoint
CREATE POLICY age_refusals_admin_read ON age_refusals AS PERMISSIVE FOR SELECT TO moz_app
  USING ((SELECT app_admin_role()) IN ('owner', 'support'));--> statement-breakpoint
CREATE POLICY age_refusals_admin_clear ON age_refusals AS PERMISSIVE FOR DELETE TO moz_app
  USING ((SELECT app_admin_role()) IN ('owner', 'support'));--> statement-breakpoint

-- ── listings_guard (CREATE OR REPLACE of 0122's): the hide toggle (plan D8) ─────────────────────────────────
CREATE OR REPLACE FUNCTION public.listings_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  meta CONSTANT text[] := ARRAY['status', 'ended_at', 'expires_at', 'version', 'updated_at'];
  hide CONSTANT text[] := ARRAY['contact_phone_hidden', 'updated_at'];
  v_status text;
BEGIN
  IF TG_OP = 'UPDATE' AND (NEW.id, NEW.seller_id, NEW.created_at) IS DISTINCT FROM (OLD.id, OLD.seller_id, OLD.created_at) THEN
    RAISE EXCEPTION 'listings: a listing''s id, seller and creation time never change'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF current_user <> 'moz_app' THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' THEN
    v_status := public.listing_admit(NEW.seller_id, NEW.id, true);
    NEW.status := v_status::public.listing_status;
    NEW.created_at := now();
    NEW.updated_at := now();
    NEW.expires_at := now() + interval '30 days';
    NEW.ended_at := NULL;
    NEW.version := 1;
    RETURN NEW;
  END IF;
  IF OLD.status NOT IN ('pending_review', 'active') THEN
    RAISE EXCEPTION 'listings: a sold, ended or removed listing does not change'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- P4-03: hiding or showing the number keeps the version (an open edit form isn't made stale) and changes nothing
  -- else in the same update.
  IF NEW.contact_phone_hidden IS DISTINCT FROM OLD.contact_phone_hidden THEN
    IF (to_jsonb(NEW) - hide) IS DISTINCT FROM (to_jsonb(OLD) - hide) THEN
      RAISE EXCEPTION 'listings: hiding or showing the number changes nothing else'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.version IS DISTINCT FROM OLD.version + 1 THEN
    RAISE EXCEPTION 'listings: every change raises the version by one'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    -- End (seller's choice) or sold; never back to active, never removed (P4-04's moderator path).
    IF NOT ((NEW.status = 'ended') OR (NEW.status = 'sold' AND OLD.status = 'active'))
       OR NEW.ended_at IS DISTINCT FROM now() OR NEW.expires_at IS DISTINCT FROM OLD.expires_at
       OR (to_jsonb(NEW) - meta) IS DISTINCT FROM (to_jsonb(OLD) - meta) THEN
      RAISE EXCEPTION 'listings: a seller may only end a listing, or mark an active one sold'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.ended_at IS DISTINCT FROM OLD.ended_at THEN
    RAISE EXCEPTION 'listings: ended_at moves only with the status'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.expires_at IS DISTINCT FROM OLD.expires_at THEN
    -- Renew: an active listing runs 30 days from now; an expired one comes back only under the 3-active wall.
    IF OLD.status <> 'active' OR NEW.expires_at IS DISTINCT FROM now() + interval '30 days' THEN
      RAISE EXCEPTION 'listings: only an active listing renews, to 30 days from now'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF OLD.expires_at <= now() THEN
      PERFORM public.listing_admit(NEW.seller_id, NEW.id, false);
    END IF;
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint

-- ── listing_reveal: the reveal's walls and its log (definer, owner moz_reveal) ──────────────────────────────
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'moz_reveal') THEN
    CREATE ROLE moz_reveal NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  END IF;
END;
$$;--> statement-breakpoint
GRANT moz_reveal TO CURRENT_USER;--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO moz_reveal;--> statement-breakpoint
GRANT SELECT (id, seller_id, status, expires_at, contact_phone_enc, contact_phone_key_id, contact_phone_hidden)
  ON listings TO moz_reveal;--> statement-breakpoint
CREATE POLICY listings_reveal_read ON listings AS PERMISSIVE FOR SELECT TO moz_reveal USING (true);--> statement-breakpoint
-- §9 SHOULD 2: inside the definer too, only the caller's own profile, account and log rows.
GRANT SELECT (user_id, is_adult_confirmed, erased_at) ON customer_profiles TO moz_reveal;--> statement-breakpoint
CREATE POLICY customer_profiles_reveal_read ON customer_profiles AS PERMISSIVE FOR SELECT TO moz_reveal
  USING (user_id = public.app_user_id());--> statement-breakpoint
GRANT SELECT (id, blocked_at, erased_at) ON users TO moz_reveal;--> statement-breakpoint
CREATE POLICY users_reveal_read ON users AS PERMISSIVE FOR SELECT TO moz_reveal
  USING (id = public.app_user_id());--> statement-breakpoint
GRANT SELECT (viewer_id, listing_id, reveal_day), INSERT ON listing_reveals TO moz_reveal;--> statement-breakpoint
CREATE POLICY listing_reveals_reveal_read ON listing_reveals AS PERMISSIVE FOR SELECT TO moz_reveal
  USING (viewer_id = public.app_user_id());--> statement-breakpoint
CREATE POLICY listing_reveals_reveal_insert ON listing_reveals AS PERMISSIVE FOR INSERT TO moz_reveal
  WITH CHECK (viewer_id = public.app_user_id());--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.app_blocked_between(uuid, uuid) TO moz_reveal;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.listing_seller_open(uuid) TO moz_reveal;--> statement-breakpoint
-- Outcomes: ok (logged now, or already today: free, plan D1), forbidden (the buyer's account is blocked or erased, or
-- has no profile), adult_required, not_found (missing, pending, removed, a blocked or erased seller, a block either
-- way), own (plan D3), ended (sold, ended or expired: already public), hidden (or no number), limit (20 listings this
-- London day). Only `ok` carries the sealed number; nothing else is written. p_reveal_id is the caller's new id.
CREATE FUNCTION public.listing_reveal(p_listing uuid, p_reveal_id uuid)
RETURNS TABLE (outcome text, phone_enc text, phone_key_id text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_viewer uuid := public.app_user_id();
  v_day date := (now() AT TIME ZONE 'Europe/London')::date;
  v_adult boolean;
  v_seller uuid;
  v_status text;
  v_expires timestamptz;
  v_enc text;
  v_key text;
  v_hidden boolean;
  v_today integer;
BEGIN
  IF public.app_scope() IS DISTINCT FROM 'customer' OR v_viewer IS NULL THEN
    RAISE EXCEPTION 'listing_reveal: a signed-in customer only' USING ERRCODE = '42501';
  END IF;
  IF p_listing IS NULL OR p_reveal_id IS NULL THEN
    RAISE EXCEPTION 'listing_reveal: invalid arguments' USING ERRCODE = '22023';
  END IF;
  -- The count below must see what a concurrent reveal committed while this one waited on the lock.
  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'listing_reveal: needs READ COMMITTED' USING ERRCODE = '25000';
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('reveals:' || v_viewer::text, 0));
  IF NOT EXISTS (SELECT 1 FROM public.users u
                  WHERE u.id = v_viewer AND u.blocked_at IS NULL AND u.erased_at IS NULL) THEN
    RETURN QUERY SELECT 'forbidden'::text, NULL::text, NULL::text;
    RETURN;
  END IF;
  SELECT c.is_adult_confirmed INTO v_adult FROM public.customer_profiles c
   WHERE c.user_id = v_viewer AND c.erased_at IS NULL;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'forbidden'::text, NULL::text, NULL::text;
    RETURN;
  END IF;
  IF NOT v_adult THEN
    RETURN QUERY SELECT 'adult_required'::text, NULL::text, NULL::text;
    RETURN;
  END IF;
  SELECT l.seller_id, l.status::text, l.expires_at, l.contact_phone_enc, l.contact_phone_key_id, l.contact_phone_hidden
    INTO v_seller, v_status, v_expires, v_enc, v_key, v_hidden
    FROM public.listings l WHERE l.id = p_listing;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::text, NULL::text;
    RETURN;
  END IF;
  IF v_seller = v_viewer THEN
    RETURN QUERY SELECT 'own'::text, NULL::text, NULL::text;
    RETURN;
  END IF;
  IF v_status IN ('pending_review', 'removed') OR NOT public.listing_seller_open(v_seller)
     OR public.app_blocked_between(v_viewer, v_seller) THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::text, NULL::text;
    RETURN;
  END IF;
  IF v_status <> 'active' OR v_expires <= now() THEN
    RETURN QUERY SELECT 'ended'::text, NULL::text, NULL::text;
    RETURN;
  END IF;
  IF v_hidden OR v_enc IS NULL THEN
    RETURN QUERY SELECT 'hidden'::text, NULL::text, NULL::text;
    RETURN;
  END IF;
  IF EXISTS (SELECT 1 FROM public.listing_reveals r
              WHERE r.viewer_id = v_viewer AND r.reveal_day = v_day AND r.listing_id = p_listing) THEN
    RETURN QUERY SELECT 'ok'::text, v_enc, v_key;
    RETURN;
  END IF;
  SELECT count(*) INTO v_today FROM public.listing_reveals r
   WHERE r.viewer_id = v_viewer AND r.reveal_day = v_day;
  IF v_today >= 20 THEN
    RETURN QUERY SELECT 'limit'::text, NULL::text, NULL::text;
    RETURN;
  END IF;
  INSERT INTO public.listing_reveals (id, listing_id, viewer_id, seller_id, reveal_day, created_at)
  VALUES (p_reveal_id, p_listing, v_viewer, v_seller, v_day, now());
  RETURN QUERY SELECT 'ok'::text, v_enc, v_key;
END;
$$;--> statement-breakpoint
GRANT CREATE ON SCHEMA public TO moz_reveal;--> statement-breakpoint
ALTER FUNCTION public.listing_reveal(uuid, uuid) OWNER TO moz_reveal;--> statement-breakpoint
REVOKE CREATE ON SCHEMA public FROM moz_reveal;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.listing_reveal(uuid, uuid) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.listing_reveal(uuid, uuid) TO moz_app;--> statement-breakpoint

-- ── customer_confirm_adult: the 18+ check (definer, owner moz_age) ──────────────────────────────────────────
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'moz_age') THEN
    CREATE ROLE moz_age NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  END IF;
END;
$$;--> statement-breakpoint
GRANT moz_age TO CURRENT_USER;--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO moz_age;--> statement-breakpoint
GRANT SELECT (user_id, is_adult_confirmed, erased_at), UPDATE (is_adult_confirmed, adult_confirmed_at, updated_at)
  ON customer_profiles TO moz_age;--> statement-breakpoint
CREATE POLICY customer_profiles_age_read ON customer_profiles AS PERMISSIVE FOR SELECT TO moz_age
  USING (user_id = public.app_user_id());--> statement-breakpoint
CREATE POLICY customer_profiles_age_confirm ON customer_profiles AS PERMISSIVE FOR UPDATE TO moz_age
  USING (user_id = public.app_user_id()) WITH CHECK (user_id = public.app_user_id());--> statement-breakpoint
GRANT SELECT (id, blocked_at, erased_at) ON users TO moz_age;--> statement-breakpoint
CREATE POLICY users_age_read ON users AS PERMISSIVE FOR SELECT TO moz_age
  USING (id = public.app_user_id());--> statement-breakpoint
GRANT SELECT, INSERT, DELETE, UPDATE (refused_at) ON age_refusals TO moz_age;--> statement-breakpoint
CREATE POLICY age_refusals_age ON age_refusals AS PERMISSIVE FOR ALL TO moz_age
  USING (user_id = public.app_user_id()) WITH CHECK (user_id = public.app_user_id());--> statement-breakpoint
-- Outcomes: confirmed (18 or over by month: born in or before this London month 18 years ago; the flag and date are
-- set, any old refusal goes), under_18 / under_13 (only the answer's date is kept, §9 MUST 8), locked (an under-18
-- answer in the last 12 months, plan D2), already, invalid (month outside 1–12, after this month, or over 120 years
-- ago: nothing stored), forbidden (blocked or erased account, or no profile; §9 MUST 6). The year and month are
-- never stored or raised in an error.
CREATE FUNCTION public.customer_confirm_adult(p_year integer, p_month integer) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_user uuid := public.app_user_id();
  v_now timestamp := now() AT TIME ZONE 'Europe/London';
  v_this integer;
  v_born integer;
  v_adult boolean;
BEGIN
  IF public.app_scope() IS DISTINCT FROM 'customer' OR v_user IS NULL THEN
    RAISE EXCEPTION 'customer_confirm_adult: a signed-in customer only' USING ERRCODE = '42501';
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('age:' || v_user::text, 0));
  IF NOT EXISTS (SELECT 1 FROM public.users u
                  WHERE u.id = v_user AND u.blocked_at IS NULL AND u.erased_at IS NULL) THEN
    RETURN 'forbidden';
  END IF;
  SELECT c.is_adult_confirmed INTO v_adult FROM public.customer_profiles c
   WHERE c.user_id = v_user AND c.erased_at IS NULL;
  IF NOT FOUND THEN
    RETURN 'forbidden';
  END IF;
  IF v_adult THEN
    RETURN 'already';
  END IF;
  IF EXISTS (SELECT 1 FROM public.age_refusals r
              WHERE r.user_id = v_user AND r.refused_at > now() - interval '12 months') THEN
    RETURN 'locked';
  END IF;
  IF p_year IS NULL OR p_month IS NULL OR p_month NOT BETWEEN 1 AND 12 OR p_year NOT BETWEEN 1 AND 9999 THEN
    RETURN 'invalid';
  END IF;
  v_this := pg_catalog.date_part('year', v_now)::integer * 12 + pg_catalog.date_part('month', v_now)::integer;
  v_born := p_year * 12 + p_month;
  IF v_born > v_this OR v_born < v_this - 120 * 12 THEN
    RETURN 'invalid';
  END IF;
  IF v_born <= v_this - 18 * 12 THEN
    UPDATE public.customer_profiles c SET is_adult_confirmed = true, adult_confirmed_at = now(), updated_at = now()
     WHERE c.user_id = v_user;
    DELETE FROM public.age_refusals r WHERE r.user_id = v_user;
    RETURN 'confirmed';
  END IF;
  INSERT INTO public.age_refusals AS r (user_id, refused_at) VALUES (v_user, now())
  ON CONFLICT (user_id) DO UPDATE SET refused_at = excluded.refused_at;
  RETURN CASE WHEN v_born > v_this - 13 * 12 THEN 'under_13' ELSE 'under_18' END;
END;
$$;--> statement-breakpoint
GRANT CREATE ON SCHEMA public TO moz_age;--> statement-breakpoint
ALTER FUNCTION public.customer_confirm_adult(integer, integer) OWNER TO moz_age;--> statement-breakpoint
REVOKE CREATE ON SCHEMA public FROM moz_age;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.customer_confirm_adult(integer, integer) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.customer_confirm_adult(integer, integer) TO moz_app;--> statement-breakpoint

-- ── age_refusals: erasure deletes it at once; the worker after 12 months ────────────────────────────────────
GRANT SELECT (user_id), DELETE ON age_refusals TO moz_erasure;--> statement-breakpoint
CREATE POLICY age_refusals_erasure ON age_refusals AS PERMISSIVE FOR ALL TO moz_erasure
  USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE FUNCTION public.age_refusals_erase() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  DELETE FROM public.age_refusals r WHERE r.user_id = NEW.user_id;
  RETURN NULL;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.age_refusals_erase() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER customer_profiles_erase_age_refusal AFTER UPDATE OF erased_at ON customer_profiles
  FOR EACH ROW WHEN (OLD.erased_at IS NULL AND NEW.erased_at IS NOT NULL)
  EXECUTE FUNCTION public.age_refusals_erase();--> statement-breakpoint
CREATE FUNCTION public.age_refusals_retention_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF current_user = 'moz_worker' AND OLD.refused_at >= now() - interval '12 months' THEN
    RAISE EXCEPTION 'age_refusals: the worker deletes an under-18 answer only 12 months after it was given'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN OLD;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.age_refusals_retention_guard() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER age_refusals_retention_guard BEFORE DELETE ON age_refusals
  FOR EACH ROW EXECUTE FUNCTION public.age_refusals_retention_guard();
