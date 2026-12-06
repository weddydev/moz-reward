-- P3-07 Notifications, step A: Web Push foundations and notification preferences (PRODUCT §9; COMPLIANCE §2.6, §2.7,
-- §3; security design docs/plans/P3-07-security-design.md MUSTs 5–10, 15, 16; DECISIONS 5 Dec "P3-07"):
-- * push_subscriptions: one browser's subscription, endpoint unique, tied to the session that made it (ON DELETE
--   CASCADE: sign-out, revocation, the privilege trigger and blocks remove it; MUST 7). The customer reads, adds,
--   re-binds and removes only their own, for their own live session (RLS). The guard keeps id, user, endpoint and
--   created_at fixed. Moving an endpoint to another user goes only through push_subscription_move (moz_push, MUST 6):
--   the browser must send the stored keys (the same browser), else 23505 (409).
-- * push_deliveries (one push of one notification to one subscription, unique; MUST 10) and marketing_push_ledger
--   (the cross-shop cap, unique per user and notification): worker only.
-- * notification_preferences: the customer's global marketing categories (created_at is insertable only because
--   Drizzle names every column; consents' created_at is stamped by the fill trigger whatever is sent), all on until turned off; every change needs a
--   notification_category_consents record in the same transaction (deferred trigger, as 0020 does for opt-in; MUST 15).
-- * Erasure (COMPLIANCE §2.7): the update that erases a customer profile deletes their subscriptions, deliveries, cap
--   rows and preferences (trigger, as 0098 does; customer_erase's session delete already cascades the subscriptions).
--   Category consent records stay, pseudonymous, like marketing_consents.
-- * Retention (COMPLIANCE §2.6 "Push subscriptions and push records"): deliveries and cap rows 30 days; the worker may
--   not delete them sooner (push_retention_guard). Subscriptions go with their session or after 90 days unused.
-- contract: none needed (new tables, a new role and function; the only DELETEs are inside the new trigger functions).
SET lock_timeout = '5s';--> statement-breakpoint
CREATE TABLE "marketing_push_ledger" (
	"user_id" uuid NOT NULL,
	"notification_id" uuid NOT NULL,
	"shop_id" uuid,
	"sent_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "marketing_push_ledger_user_id_notification_id_pk" PRIMARY KEY("user_id","notification_id")
);
--> statement-breakpoint
CREATE TABLE "notification_category_consents" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"category" text NOT NULL,
	"enabled" boolean NOT NULL,
	"wording_version" text NOT NULL,
	"wording_hash" text NOT NULL,
	"actor_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "notification_category_consents_category" CHECK ("notification_category_consents"."category" IN ('offers', 'rewards', 'reminders')),
	CONSTRAINT "notification_category_consents_wording" CHECK ("notification_category_consents"."wording_hash" ~ '^[0-9a-f]{64}$' AND char_length("notification_category_consents"."wording_version") BETWEEN 1 AND 32)
);
--> statement-breakpoint
CREATE TABLE "notification_preferences" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"offers" boolean DEFAULT true NOT NULL,
	"rewards" boolean DEFAULT true NOT NULL,
	"reminders" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "push_deliveries" (
	"id" uuid PRIMARY KEY NOT NULL,
	"notification_id" uuid NOT NULL,
	"subscription_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"attempts" smallint DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sent_at" timestamp with time zone,
	CONSTRAINT "push_deliveries_status" CHECK ("push_deliveries"."status" IN ('pending', 'sent', 'failed', 'gone', 'dropped') AND "push_deliveries"."attempts" BETWEEN 0 AND 5
          AND ("push_deliveries"."sent_at" IS NULL OR "push_deliveries"."status" = 'sent'))
);
--> statement-breakpoint
CREATE TABLE "push_subscriptions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"session_id" uuid NOT NULL,
	"endpoint" text NOT NULL,
	"p256dh" text NOT NULL,
	"auth" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_used_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "push_subscriptions_shape" CHECK (char_length("push_subscriptions"."endpoint") BETWEEN 1 AND 1024 AND "push_subscriptions"."endpoint" LIKE 'https://%'
          AND "push_subscriptions"."p256dh" ~ '^[A-Za-z0-9_-]{87}$' AND "push_subscriptions"."auth" ~ '^[A-Za-z0-9_-]{22}$')
);
--> statement-breakpoint
ALTER TABLE "marketing_push_ledger" ADD CONSTRAINT "marketing_push_ledger_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "marketing_push_ledger" ADD CONSTRAINT "marketing_push_ledger_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_preferences" ADD CONSTRAINT "notification_preferences_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "push_deliveries" ADD CONSTRAINT "push_deliveries_subscription_id_push_subscriptions_id_fk" FOREIGN KEY ("subscription_id") REFERENCES "public"."push_subscriptions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "push_deliveries" ADD CONSTRAINT "push_deliveries_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "push_subscriptions" ADD CONSTRAINT "push_subscriptions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "push_subscriptions" ADD CONSTRAINT "push_subscriptions_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "marketing_push_ledger_user_sent_idx" ON "marketing_push_ledger" USING btree ("user_id","sent_at");--> statement-breakpoint
CREATE INDEX "marketing_push_ledger_sent_idx" ON "marketing_push_ledger" USING btree ("sent_at");--> statement-breakpoint
CREATE INDEX "notification_category_consents_user_idx" ON "notification_category_consents" USING btree ("user_id","category","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "push_deliveries_notification_subscription_uq" ON "push_deliveries" USING btree ("notification_id","subscription_id");--> statement-breakpoint
CREATE INDEX "push_deliveries_subscription_idx" ON "push_deliveries" USING btree ("subscription_id");--> statement-breakpoint
CREATE INDEX "push_deliveries_user_idx" ON "push_deliveries" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "push_deliveries_created_idx" ON "push_deliveries" USING btree ("created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "push_subscriptions_endpoint_uq" ON "push_subscriptions" USING btree ("endpoint");--> statement-breakpoint
CREATE INDEX "push_subscriptions_user_created_idx" ON "push_subscriptions" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "push_subscriptions_session_idx" ON "push_subscriptions" USING btree ("session_id");--> statement-breakpoint
CREATE INDEX "push_subscriptions_last_used_idx" ON "push_subscriptions" USING btree ("last_used_at");
--> statement-breakpoint

-- ── the move definer's owner ────────────────────────────────────────────────────────────────────────────────
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'moz_push') THEN
    CREATE ROLE moz_push NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  END IF;
END;
$$;--> statement-breakpoint
GRANT moz_push TO CURRENT_USER;--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO moz_push;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.app_user_id() TO moz_push;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.app_scope() TO moz_push;--> statement-breakpoint

-- ── grants and RLS ──────────────────────────────────────────────────────────────────────────────────────────
REVOKE ALL ON push_subscriptions, push_deliveries, marketing_push_ledger, notification_preferences,
  notification_category_consents FROM PUBLIC, moz_auth, moz_app;--> statement-breakpoint
REVOKE TRUNCATE, REFERENCES, TRIGGER ON push_subscriptions, push_deliveries, marketing_push_ledger,
  notification_preferences, notification_category_consents FROM moz_worker;--> statement-breakpoint
GRANT SELECT, DELETE ON push_subscriptions TO moz_app;--> statement-breakpoint
GRANT INSERT (id, user_id, session_id, endpoint, p256dh, auth) ON push_subscriptions TO moz_app;--> statement-breakpoint
GRANT UPDATE (session_id, p256dh, auth, last_used_at) ON push_subscriptions TO moz_app;--> statement-breakpoint
GRANT SELECT ON notification_preferences TO moz_app;--> statement-breakpoint
GRANT INSERT (user_id, offers, rewards, reminders, created_at, updated_at) ON notification_preferences TO moz_app;--> statement-breakpoint
GRANT UPDATE (offers, rewards, reminders, updated_at) ON notification_preferences TO moz_app;--> statement-breakpoint
GRANT SELECT ON notification_category_consents TO moz_app;--> statement-breakpoint
GRANT INSERT (id, user_id, category, enabled, wording_version, wording_hash, actor_id, created_at)
  ON notification_category_consents TO moz_app;--> statement-breakpoint
ALTER TABLE push_subscriptions ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE push_subscriptions FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE push_deliveries ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE push_deliveries FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE marketing_push_ledger ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE marketing_push_ledger FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE notification_preferences ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE notification_preferences FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE notification_category_consents ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE notification_category_consents FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY push_subscriptions_own_read ON push_subscriptions AS PERMISSIVE FOR SELECT TO moz_app
  USING ((SELECT app_scope()) = 'customer' AND user_id = (SELECT app_user_id()));--> statement-breakpoint
CREATE POLICY push_subscriptions_own_insert ON push_subscriptions AS PERMISSIVE FOR INSERT TO moz_app
  WITH CHECK ((SELECT app_scope()) = 'customer' AND user_id = (SELECT app_user_id())
    AND EXISTS (SELECT 1 FROM sessions s WHERE s.id = session_id AND s.user_id = (SELECT app_user_id())
                  AND s.expires_at > now()));--> statement-breakpoint
CREATE POLICY push_subscriptions_own_update ON push_subscriptions AS PERMISSIVE FOR UPDATE TO moz_app
  USING ((SELECT app_scope()) = 'customer' AND user_id = (SELECT app_user_id()))
  WITH CHECK ((SELECT app_scope()) = 'customer' AND user_id = (SELECT app_user_id())
    AND EXISTS (SELECT 1 FROM sessions s WHERE s.id = session_id AND s.user_id = (SELECT app_user_id())
                  AND s.expires_at > now()));--> statement-breakpoint
CREATE POLICY push_subscriptions_own_delete ON push_subscriptions AS PERMISSIVE FOR DELETE TO moz_app
  USING ((SELECT app_scope()) = 'customer' AND user_id = (SELECT app_user_id()));--> statement-breakpoint
CREATE POLICY notification_preferences_own_read ON notification_preferences AS PERMISSIVE FOR SELECT TO moz_app
  USING ((SELECT app_scope()) = 'customer' AND user_id = (SELECT app_user_id()));--> statement-breakpoint
CREATE POLICY notification_preferences_own_insert ON notification_preferences AS PERMISSIVE FOR INSERT TO moz_app
  WITH CHECK ((SELECT app_scope()) = 'customer' AND user_id = (SELECT app_user_id()));--> statement-breakpoint
CREATE POLICY notification_preferences_own_update ON notification_preferences AS PERMISSIVE FOR UPDATE TO moz_app
  USING ((SELECT app_scope()) = 'customer' AND user_id = (SELECT app_user_id()))
  WITH CHECK ((SELECT app_scope()) = 'customer' AND user_id = (SELECT app_user_id()));--> statement-breakpoint
CREATE POLICY notification_category_consents_own_read ON notification_category_consents AS PERMISSIVE FOR SELECT
  TO moz_app USING ((SELECT app_scope()) = 'customer' AND user_id = (SELECT app_user_id()));--> statement-breakpoint
CREATE POLICY notification_category_consents_own_insert ON notification_category_consents AS PERMISSIVE FOR INSERT
  TO moz_app WITH CHECK ((SELECT app_scope()) = 'customer' AND user_id = (SELECT app_user_id())
    AND actor_id = (SELECT app_user_id()));--> statement-breakpoint
CREATE POLICY notification_category_consents_admin ON notification_category_consents AS PERMISSIVE FOR SELECT
  TO moz_app USING ((SELECT app_is_admin()));--> statement-breakpoint
CREATE TRIGGER notification_preferences_set_updated_at BEFORE UPDATE ON notification_preferences
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint

-- ── push_subscriptions: id, user, endpoint and created_at never change (a move is a delete and a new row) ──────
CREATE FUNCTION public.push_subscriptions_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF (NEW.id, NEW.user_id, NEW.endpoint, NEW.created_at) IS DISTINCT FROM (OLD.id, OLD.user_id, OLD.endpoint, OLD.created_at) THEN
    RAISE EXCEPTION 'push_subscriptions: a subscription''s id, user, endpoint and created_at never change'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.push_subscriptions_guard() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER push_subscriptions_guard BEFORE UPDATE ON push_subscriptions
  FOR EACH ROW EXECUTE FUNCTION public.push_subscriptions_guard();--> statement-breakpoint

-- ── the move (MUST 6): the same browser (equal keys) re-subscribing under the signed-in user ─────────────────
GRANT SELECT, INSERT, DELETE ON push_subscriptions TO moz_push;--> statement-breakpoint
GRANT UPDATE (last_used_at) ON push_subscriptions TO moz_push;--> statement-breakpoint
CREATE POLICY push_subscriptions_push_move ON push_subscriptions AS PERMISSIVE FOR ALL TO moz_push
  USING (true) WITH CHECK (true);--> statement-breakpoint
GRANT SELECT (id, user_id, expires_at) ON sessions TO moz_push;--> statement-breakpoint
CREATE POLICY sessions_push_read ON sessions AS PERMISSIVE FOR SELECT TO moz_push USING (true);--> statement-breakpoint
CREATE FUNCTION public.push_subscription_move(p_id uuid, p_endpoint text, p_p256dh text, p_auth text, p_session uuid)
RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_user uuid := public.app_user_id();
  v_row record;
BEGIN
  IF public.app_scope() IS DISTINCT FROM 'customer' OR v_user IS NULL THEN
    RAISE EXCEPTION 'push_subscription_move: a signed-in user only' USING ERRCODE = '42501';
  END IF;
  IF p_id IS NULL OR p_endpoint IS NULL OR p_p256dh IS NULL OR p_auth IS NULL OR p_session IS NULL THEN
    RAISE EXCEPTION 'push_subscription_move: invalid arguments' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.sessions s
                  WHERE s.id = p_session AND s.user_id = v_user AND s.expires_at > now()) THEN
    RAISE EXCEPTION 'push_subscription_move: not the caller''s live session' USING ERRCODE = '42501';
  END IF;
  SELECT ps.id, ps.user_id, ps.p256dh, ps.auth INTO v_row
    FROM public.push_subscriptions ps WHERE ps.endpoint = p_endpoint FOR UPDATE;
  IF NOT FOUND THEN
    RETURN NULL; -- a new endpoint: the caller inserts it under RLS
  END IF;
  IF v_row.user_id = v_user THEN
    RETURN v_row.id; -- already the caller's: the caller re-binds it under RLS
  END IF;
  IF v_row.p256dh <> p_p256dh OR v_row.auth <> p_auth THEN
    RAISE EXCEPTION 'push_subscription_move: the endpoint belongs to another browser' USING ERRCODE = '23505';
  END IF;
  DELETE FROM public.push_subscriptions ps WHERE ps.id = v_row.id;
  INSERT INTO public.push_subscriptions (id, user_id, session_id, endpoint, p256dh, auth)
    VALUES (p_id, v_user, p_session, p_endpoint, p_p256dh, p_auth);
  RETURN p_id;
END;
$$;--> statement-breakpoint
GRANT CREATE ON SCHEMA public TO moz_push;--> statement-breakpoint
ALTER FUNCTION public.push_subscription_move(uuid, text, text, text, uuid) OWNER TO moz_push;--> statement-breakpoint
REVOKE CREATE ON SCHEMA public FROM moz_push;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.push_subscription_move(uuid, text, text, text, uuid) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.push_subscription_move(uuid, text, text, text, uuid) TO moz_app;--> statement-breakpoint

-- ── category consents (MUST 15): append-only, stamped by the database, required for every preference change ──
CREATE FUNCTION public.notification_category_consents_fill() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  NEW.created_at := now();
  RETURN NEW;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.notification_category_consents_fill() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER notification_category_consents_fill BEFORE INSERT ON notification_category_consents
  FOR EACH ROW EXECUTE FUNCTION public.notification_category_consents_fill();--> statement-breakpoint
CREATE TRIGGER notification_category_consents_append_only BEFORE UPDATE OR DELETE ON notification_category_consents
  FOR EACH ROW EXECUTE FUNCTION public.reject_mutation();--> statement-breakpoint
CREATE TRIGGER notification_category_consents_no_truncate BEFORE TRUNCATE ON notification_category_consents
  FOR EACH STATEMENT EXECUTE FUNCTION public.reject_mutation();--> statement-breakpoint
CREATE FUNCTION public.notification_preferences_consent_recorded() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  cur record;
  c text;
  val boolean;
  latest boolean;
BEGIN
  -- Deferred to commit: every category as stored now must equal its latest consent record (none = the default, on).
  SELECT p.offers, p.rewards, p.reminders INTO cur FROM public.notification_preferences p WHERE p.user_id = NEW.user_id;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  FOREACH c IN ARRAY ARRAY['offers', 'rewards', 'reminders'] LOOP
    val := CASE c WHEN 'offers' THEN cur.offers WHEN 'rewards' THEN cur.rewards ELSE cur.reminders END;
    latest := NULL;
    SELECT k.enabled INTO latest FROM public.notification_category_consents k
     WHERE k.user_id = NEW.user_id AND k.category = c ORDER BY k.created_at DESC, k.id DESC LIMIT 1;
    IF coalesce(latest, true) IS DISTINCT FROM val THEN
      RAISE EXCEPTION 'notification_preferences: % changed without a consent record in the same transaction', c
        USING ERRCODE = 'integrity_constraint_violation';
    END IF;
  END LOOP;
  RETURN NULL;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.notification_preferences_consent_recorded() FROM PUBLIC;--> statement-breakpoint
CREATE CONSTRAINT TRIGGER notification_preferences_consent_recorded AFTER INSERT OR UPDATE ON notification_preferences
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION public.notification_preferences_consent_recorded();--> statement-breakpoint

-- ── erasure: the profile's erasing update deletes the customer's push and preference rows ──────────────────────
GRANT SELECT (user_id), DELETE ON push_subscriptions, push_deliveries, marketing_push_ledger, notification_preferences
  TO moz_erasure;--> statement-breakpoint
CREATE POLICY push_subscriptions_erasure ON push_subscriptions AS PERMISSIVE FOR ALL TO moz_erasure
  USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY push_deliveries_erasure ON push_deliveries AS PERMISSIVE FOR ALL TO moz_erasure
  USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY marketing_push_ledger_erasure ON marketing_push_ledger AS PERMISSIVE FOR ALL TO moz_erasure
  USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY notification_preferences_erasure ON notification_preferences AS PERMISSIVE FOR ALL TO moz_erasure
  USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE FUNCTION public.push_erase_member() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  DELETE FROM public.push_deliveries d WHERE d.user_id = NEW.user_id;
  DELETE FROM public.push_subscriptions s WHERE s.user_id = NEW.user_id;
  DELETE FROM public.marketing_push_ledger l WHERE l.user_id = NEW.user_id;
  DELETE FROM public.notification_preferences p WHERE p.user_id = NEW.user_id;
  RETURN NULL;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.push_erase_member() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER customer_profiles_erase_push AFTER UPDATE OF erased_at ON customer_profiles
  FOR EACH ROW WHEN (OLD.erased_at IS NULL AND NEW.erased_at IS NOT NULL)
  EXECUTE FUNCTION public.push_erase_member();--> statement-breakpoint

-- ── retention: the worker deletes deliveries and cap rows only 30 days after they were made ───────────────────
CREATE FUNCTION public.push_retention_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF current_user = 'moz_worker' AND (to_jsonb(OLD) ->> TG_ARGV[0])::timestamptz >= now() - interval '30 days' THEN
    RAISE EXCEPTION '%: the worker deletes a row only 30 days after it was made', TG_TABLE_NAME
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN OLD;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.push_retention_guard() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER push_deliveries_retention_guard BEFORE DELETE ON push_deliveries
  FOR EACH ROW EXECUTE FUNCTION public.push_retention_guard('created_at');--> statement-breakpoint
CREATE TRIGGER marketing_push_ledger_retention_guard BEFORE DELETE ON marketing_push_ledger
  FOR EACH ROW EXECUTE FUNCTION public.push_retention_guard('sent_at');
