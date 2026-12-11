-- P4-08 Fraud monitor, step C (PRODUCT §16, §19; SECURITY §1, §3, §6; COMPLIANCE §2.6–2.8; plan docs/plans/p4-08.md
-- §3 with the security design check of 11 Dec, M8, S2, S3, S7, S8; human decisions H1–H3):
-- * fraud_flags gains severity (the job passes src/lib/fraud/severity.ts `flagSeverity`; left out, the insert
--   trigger fills it from the SQL twin `fraud_flag_severity`), the parties (shop, the customer the flag is about,
--   the team member; filled from the entity and details when left out), the resolution (incl. the worker's pending
--   and `action_failed` states), who resolved it, the "Contact shop" message and the alert stamp. Existing rows are
--   backfilled by `fraud_flags_backfill()` (idempotent). Reads narrow to the monitor's admins (owner, support,
--   moderator); writes go through column grants and `fraud_flags_resolve_guard`, per role (M8). Its new indexes
--   are built concurrently (drizzle/concurrent/0127_fraud_flags_*.sql, FOLLOWUPS 290 included); its new foreign keys
--   and CHECK are NOT VALID here and validated in 0128.
-- * fraud_award_events, fraud_shop_award_days, fraud_customer_days, fraud_staff_customer_weeks: the award rules'
--   replay marker and incremental aggregates; fraud_cursors: the device sweep's bookmark (S8). Worker only.
-- * device_signals (C-102): written only through `device_signal_record` (moz_app, the caller's own signal) and
--   `device_signal_record_sign_in` (moz_auth), both via `device_signal_upsert` (input checks, ≤ 50 new rows per user
--   per UK day, S3); read as counts by `shared_device_signals` / `device_accounts_seen` (moz_worker); 90 days.
-- * game_sessions `voided` (C-307): `game_session_void` (owner moz_game, EXECUTE moz_worker) takes a scored game off
--   the board and recomputes the player's best; the bonus is untouched (H3).
-- * Retention guard for the new tables, the erasure trigger (signals and counters go at once; flags stay with the id),
--   and the fraud section of admin_overview() (open flags by severity, owner/support/moderator).
-- contract: none needed (new tables, columns, types, functions, grants and policies; two CHECKs on game_sessions are
-- replaced by wider ones added NOT VALID; the old fraud_flags read policy is replaced by a narrower one in the same
-- transaction; the only DELETEs are inside the erasure trigger).
SET lock_timeout = '5s';--> statement-breakpoint
CREATE TYPE "public"."fraud_flag_resolution" AS ENUM('dismissed', 'no_action', 'customer_suspended', 'shop_contacted', 'reversal_requested', 'staff_suspension_requested', 'void_requested', 'reversed', 'staff_suspended', 'session_voided', 'action_failed');--> statement-breakpoint
CREATE TYPE "public"."fraud_flag_severity" AS ENUM('low', 'medium', 'high');--> statement-breakpoint
CREATE TYPE "public"."device_signal_scope" AS ENUM('customer', 'team', 'admin');--> statement-breakpoint
CREATE TYPE "public"."device_signal_source" AS ENUM('sign_in', 'approval', 'request');--> statement-breakpoint
CREATE TABLE "device_signals" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"fp_hash" "bytea",
	"ip_hash" "bytea",
	"browser" text NOT NULL,
	"scope_kind" "device_signal_scope" NOT NULL,
	"source" "device_signal_source" NOT NULL,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "device_signals_key_uq" UNIQUE NULLS NOT DISTINCT("user_id","browser","fp_hash","ip_hash","scope_kind","source"),
	CONSTRAINT "device_signals_shape" CHECK (("device_signals"."fp_hash" IS NULL OR octet_length("device_signals"."fp_hash") = 32)
          AND ("device_signals"."ip_hash" IS NULL OR octet_length("device_signals"."ip_hash") = 32)
          AND char_length("device_signals"."browser") BETWEEN 1 AND 20
          AND "device_signals"."last_seen_at" >= "device_signals"."first_seen_at")
);--> statement-breakpoint
CREATE TABLE "fraud_award_events" (
	"receipt_id" uuid PRIMARY KEY NOT NULL,
	"processed_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE TABLE "fraud_cursors" (
	"name" text PRIMARY KEY NOT NULL,
	"cursor_created_at" timestamp with time zone,
	"cursor_id" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE TABLE "fraud_customer_days" (
	"user_id" uuid NOT NULL,
	"uk_day" date NOT NULL,
	"n" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "fraud_customer_days_user_id_uk_day_pk" PRIMARY KEY("user_id","uk_day"),
	CONSTRAINT "fraud_customer_days_counts" CHECK ("fraud_customer_days"."n" >= 0)
);--> statement-breakpoint
CREATE TABLE "fraud_shop_award_days" (
	"shop_id" uuid NOT NULL,
	"uk_day" date NOT NULL,
	"n" integer DEFAULT 0 NOT NULL,
	"sum_gold" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "fraud_shop_award_days_shop_id_uk_day_pk" PRIMARY KEY("shop_id","uk_day"),
	CONSTRAINT "fraud_shop_award_days_counts" CHECK ("fraud_shop_award_days"."n" >= 0 AND "fraud_shop_award_days"."sum_gold" >= 0)
);--> statement-breakpoint
CREATE TABLE "fraud_staff_customer_weeks" (
	"staff_user_id" uuid NOT NULL,
	"customer_user_id" uuid NOT NULL,
	"shop_id" uuid NOT NULL,
	"week_start" date NOT NULL,
	"n" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "fraud_staff_customer_weeks_staff_user_id_customer_user_id_shop_id_week_start_pk" PRIMARY KEY("staff_user_id","customer_user_id","shop_id","week_start"),
	CONSTRAINT "fraud_staff_customer_weeks_counts" CHECK ("fraud_staff_customer_weeks"."n" >= 0)
);--> statement-breakpoint
ALTER TABLE "game_sessions" DROP CONSTRAINT "game_sessions_shape";--> statement-breakpoint
ALTER TABLE "game_sessions" DROP CONSTRAINT "game_sessions_reward";--> statement-breakpoint
ALTER TABLE "fraud_flags" ADD COLUMN "severity" "fraud_flag_severity" DEFAULT 'medium' NOT NULL;--> statement-breakpoint
ALTER TABLE "fraud_flags" ADD COLUMN "shop_id" uuid;--> statement-breakpoint
ALTER TABLE "fraud_flags" ADD COLUMN "subject_user_id" uuid;--> statement-breakpoint
ALTER TABLE "fraud_flags" ADD COLUMN "staff_user_id" uuid;--> statement-breakpoint
ALTER TABLE "fraud_flags" ADD COLUMN "resolution" "fraud_flag_resolution";--> statement-breakpoint
ALTER TABLE "fraud_flags" ADD COLUMN "failed_resolution" "fraud_flag_resolution";--> statement-breakpoint
ALTER TABLE "fraud_flags" ADD COLUMN "resolved_by" uuid;--> statement-breakpoint
ALTER TABLE "fraud_flags" ADD COLUMN "contact_message" text;--> statement-breakpoint
ALTER TABLE "fraud_flags" ADD COLUMN "alerted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "device_signals" ADD CONSTRAINT "device_signals_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fraud_award_events" ADD CONSTRAINT "fraud_award_events_receipt_id_receipts_id_fk" FOREIGN KEY ("receipt_id") REFERENCES "public"."receipts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fraud_customer_days" ADD CONSTRAINT "fraud_customer_days_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fraud_shop_award_days" ADD CONSTRAINT "fraud_shop_award_days_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fraud_staff_customer_weeks" ADD CONSTRAINT "fraud_staff_customer_weeks_staff_user_id_users_id_fk" FOREIGN KEY ("staff_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fraud_staff_customer_weeks" ADD CONSTRAINT "fraud_staff_customer_weeks_customer_user_id_users_id_fk" FOREIGN KEY ("customer_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fraud_staff_customer_weeks" ADD CONSTRAINT "fraud_staff_customer_weeks_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "device_signals_browser_ip_idx" ON "device_signals" USING btree ("browser","ip_hash","last_seen_at");--> statement-breakpoint
CREATE INDEX "device_signals_fp_ip_idx" ON "device_signals" USING btree ("fp_hash","ip_hash","last_seen_at") WHERE "device_signals"."fp_hash" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "device_signals_user_first_idx" ON "device_signals" USING btree ("user_id","first_seen_at");--> statement-breakpoint
CREATE INDEX "device_signals_first_idx" ON "device_signals" USING btree ("first_seen_at","id");--> statement-breakpoint
CREATE INDEX "device_signals_last_idx" ON "device_signals" USING btree ("last_seen_at");--> statement-breakpoint
CREATE INDEX "fraud_customer_days_day_idx" ON "fraud_customer_days" USING btree ("uk_day");--> statement-breakpoint
CREATE INDEX "fraud_shop_award_days_day_idx" ON "fraud_shop_award_days" USING btree ("uk_day");--> statement-breakpoint
CREATE INDEX "fraud_staff_customer_weeks_customer_idx" ON "fraud_staff_customer_weeks" USING btree ("customer_user_id");--> statement-breakpoint
CREATE INDEX "fraud_staff_customer_weeks_shop_idx" ON "fraud_staff_customer_weeks" USING btree ("shop_id");--> statement-breakpoint
CREATE INDEX "fraud_staff_customer_weeks_week_idx" ON "fraud_staff_customer_weeks" USING btree ("week_start");--> statement-breakpoint
ALTER TABLE "fraud_flags" ADD CONSTRAINT "fraud_flags_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE set null ON UPDATE no action NOT VALID;--> statement-breakpoint
ALTER TABLE "fraud_flags" ADD CONSTRAINT "fraud_flags_subject_user_id_users_id_fk" FOREIGN KEY ("subject_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action NOT VALID;--> statement-breakpoint
ALTER TABLE "fraud_flags" ADD CONSTRAINT "fraud_flags_staff_user_id_users_id_fk" FOREIGN KEY ("staff_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action NOT VALID;--> statement-breakpoint
ALTER TABLE "fraud_flags" ADD CONSTRAINT "fraud_flags_resolved_by_users_id_fk" FOREIGN KEY ("resolved_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action NOT VALID;--> statement-breakpoint
ALTER TABLE "fraud_flags" ADD CONSTRAINT "fraud_flags_resolution_shape" CHECK (("fraud_flags"."resolution" IS NULL OR "fraud_flags"."status" <> 'open')
          AND ("fraud_flags"."resolution" IS DISTINCT FROM 'dismissed' OR "fraud_flags"."status" = 'dismissed')
          AND ("fraud_flags"."contact_message" IS NULL OR ("fraud_flags"."resolution" = 'shop_contacted'
               AND char_length("fraud_flags"."contact_message") BETWEEN 1 AND 500
               AND btrim("fraud_flags"."contact_message") <> ''
               AND "fraud_flags"."contact_message" !~ '[\x01-\x09\x0B-\x1F\x7F]'))) NOT VALID;--> statement-breakpoint
ALTER TABLE "game_sessions" ADD CONSTRAINT "game_sessions_shape" CHECK ("game_sessions"."status" IN ('open', 'scored', 'rejected', 'superseded', 'voided')
          AND ("game_sessions"."shop_id" IS NULL) = ("game_sessions"."membership_id" IS NULL)
          AND (NOT "game_sessions"."eligible" OR "game_sessions"."shop_id" IS NOT NULL)
          AND "game_sessions"."eligible" = ("game_sessions"."eligible_slot" IS NOT NULL)
          AND "game_sessions"."eligible" = ("game_sessions"."threshold" IS NOT NULL)
          AND "game_sessions"."eligible" = ("game_sessions"."bonus_gold" IS NOT NULL)
          AND ("game_sessions"."eligible_slot" IS NULL OR "game_sessions"."eligible_slot" BETWEEN 1 AND 10)
          AND ("game_sessions"."threshold" IS NULL OR "game_sessions"."threshold" BETWEEN 1 AND 1000)
          AND ("game_sessions"."bonus_gold" IS NULL OR "game_sessions"."bonus_gold" BETWEEN 1 AND 100)
          AND ("game_sessions"."status" IN ('scored', 'rejected', 'voided')) = ("game_sessions"."submitted_at" IS NOT NULL)
          AND ("game_sessions"."status" = 'rejected') = ("game_sessions"."reject_reason" IS NOT NULL)
          AND ("game_sessions"."reject_reason" IS NULL OR "game_sessions"."reject_reason" IN ('malformed', 'expired', 'clock', 'spawn_guard', 'too_fast', 'burst', 'replay', 'seed_mismatch'))
          AND ("game_sessions"."status" NOT IN ('scored', 'voided') OR ("game_sessions"."score" IS NOT NULL AND "game_sessions"."game_ms" IS NOT NULL
               AND "game_sessions"."drops" IS NOT NULL AND "game_sessions"."perfects" IS NOT NULL AND "game_sessions"."payload_hash" IS NOT NULL))
          AND ("game_sessions"."status" IN ('scored', 'rejected', 'voided') OR ("game_sessions"."score" IS NULL AND "game_sessions"."game_ms" IS NULL
               AND "game_sessions"."drops" IS NULL AND "game_sessions"."perfects" IS NULL AND "game_sessions"."payload_hash" IS NULL))) NOT VALID;--> statement-breakpoint
ALTER TABLE "game_sessions" ADD CONSTRAINT "game_sessions_reward" CHECK (("game_sessions"."reward_status" IS NULL OR ("game_sessions"."reward_status" IN ('pending', 'paid', 'refused')
               AND "game_sessions"."status" IN ('scored', 'voided') AND "game_sessions"."eligible" AND "game_sessions"."score" >= "game_sessions"."threshold"))
          AND (coalesce("game_sessions"."reward_status", '') = 'paid') = ("game_sessions"."reward_ledger_id" IS NOT NULL)
          AND (coalesce("game_sessions"."reward_status", '') = 'refused') = ("game_sessions"."reward_refused_reason" IS NOT NULL)
          AND ("game_sessions"."reward_refused_reason" IS NULL OR "game_sessions"."reward_refused_reason" ~ '^[a-z_]{1,40}$')) NOT VALID;--> statement-breakpoint

-- ── fraud_flags: severity, the SQL twin of src/lib/fraud/severity.ts `flagSeverity` (tests/integration/fraud-db.test.ts
-- runs both over every rule at its bounds). A rule it doesn't know is medium. ─────────────────────────────────────
CREATE FUNCTION public.fraud_detail_num(p_details jsonb, p_key text) RETURNS numeric
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT CASE WHEN jsonb_typeof(p_details -> p_key) = 'number' THEN (p_details ->> p_key)::numeric END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.fraud_detail_num(jsonb, text) FROM PUBLIC;--> statement-breakpoint
CREATE FUNCTION public.fraud_flag_severity(p_rule text, p_details jsonb) RETURNS fraud_flag_severity
LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  d jsonb := coalesce(p_details, '{}'::jsonb);
BEGIN
  CASE p_rule
    WHEN 'award_over_shop_average' THEN
      -- farOverShopAverage: gold × n > 10 × sum, silent below 20 awards (FRAUD_LIMITS).
      IF public.fraud_detail_num(d, 'windowAwards') >= 20
         AND public.fraud_detail_num(d, 'gold') * public.fraud_detail_num(d, 'windowAwards')
             > 10 * public.fraud_detail_num(d, 'windowGold') THEN
        RETURN 'high';
      END IF;
      RETURN 'medium';
    WHEN 'staff_customer_weekly' THEN
      RETURN CASE WHEN public.fraud_detail_num(d, 'awards') > 10 THEN 'high' ELSE 'medium' END;
    WHEN 'award_same_device' THEN
      -- Every shared key seen only in-shop (S2) → medium; P1-12's session matches (no outsideShop) stay high.
      RETURN CASE WHEN public.fraud_detail_num(d, 'outsideShop') = 0 THEN 'medium' ELSE 'high' END;
    WHEN 'device_many_accounts' THEN
      RETURN CASE WHEN public.fraud_detail_num(d, 'accounts') >= 8 THEN 'medium' ELSE 'low' END;
    WHEN 'game_score_implausible' THEN
      IF d ->> 'reason' IN ('unknown_session', 'seed_mismatch', 'replay') THEN
        RETURN 'high';
      END IF;
      IF d ->> 'reason' IN ('too_fast', 'burst') AND public.fraud_detail_num(d, 'score') < 20 THEN
        RETURN 'low';
      END IF;
      RETURN 'medium';
    WHEN 'request_far_from_shop' THEN
      RETURN CASE WHEN public.fraud_detail_num(d, 'distanceKm') > 50 THEN 'medium' ELSE 'low' END;
    WHEN 'award_to_team_member', 'referral_self' THEN
      RETURN 'high';
    WHEN 'device_signal_cap' THEN
      RETURN 'low';
    ELSE
      RETURN 'medium';
  END CASE;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.fraud_flag_severity(text, jsonb) FROM PUBLIC;--> statement-breakpoint

-- ── fraud_flags: the parties, from the flagged record (receipt, membership, referral, request) and then the details
-- (window entities name them there). Only ids that exist (the foreign keys). The team member of a receipt flag is
-- the approver, or the staff member who routed it when the details name the router. ────────────────────────────
CREATE FUNCTION public.fraud_detail_uuid(p_details jsonb, p_key text) RETURNS uuid
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT CASE WHEN jsonb_typeof(p_details -> p_key) = 'string'
               AND (p_details ->> p_key) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
              THEN lower(p_details ->> p_key)::uuid END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.fraud_detail_uuid(jsonb, text) FROM PUBLIC;--> statement-breakpoint
CREATE FUNCTION public.fraud_flag_parties(p_entity text, p_entity_id uuid, p_details jsonb,
  OUT o_shop uuid, OUT o_subject uuid, OUT o_staff uuid)
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  d jsonb := coalesce(p_details, '{}'::jsonb);
BEGIN
  IF p_entity = 'receipt' THEN
    SELECT r.shop_id, m.user_id,
           CASE WHEN d ->> 'party' IN ('router', 'approver+router') THEN pr.routed_by ELSE pr.decided_by END
      INTO o_shop, o_subject, o_staff
      FROM public.receipts r
      LEFT JOIN public.memberships m ON m.id = r.membership_id
      LEFT JOIN public.point_requests pr ON pr.id = r.request_id
     WHERE r.id = p_entity_id;
  ELSIF p_entity = 'membership' THEN
    SELECT m.shop_id, m.user_id INTO o_shop, o_subject FROM public.memberships m WHERE m.id = p_entity_id;
  ELSIF p_entity = 'referral' THEN
    SELECT x.shop_id, m.user_id INTO o_shop, o_subject
      FROM public.referrals x LEFT JOIN public.memberships m ON m.id = x.referee_membership_id
     WHERE x.id = p_entity_id;
  ELSIF p_entity = 'request' THEN
    SELECT pr.shop_id, pr.user_id INTO o_shop, o_subject FROM public.point_requests pr WHERE pr.id = p_entity_id;
  END IF;
  o_shop := coalesce(o_shop, public.fraud_detail_uuid(d, 'shopId'));
  o_subject := coalesce(o_subject, public.fraud_detail_uuid(d, 'userId'));
  o_staff := coalesce(public.fraud_detail_uuid(d, 'staffUserId'), o_staff);
  IF o_shop IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.shops s WHERE s.id = o_shop) THEN
    o_shop := NULL;
  END IF;
  IF o_subject IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.users u WHERE u.id = o_subject) THEN
    o_subject := NULL;
  END IF;
  IF o_staff IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.users u WHERE u.id = o_staff) THEN
    o_staff := NULL;
  END IF;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.fraud_flag_parties(text, uuid, jsonb) FROM PUBLIC;--> statement-breakpoint

-- A new flag: the caller's severity and parties win; blanks are filled here. A flag inserted closed (the demo seed,
-- tests) gets the plain outcome of its status.
CREATE FUNCTION public.fraud_flags_fill() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  p record;
BEGIN
  NEW.severity := coalesce(NEW.severity, public.fraud_flag_severity(NEW.rule, NEW.details));
  IF NEW.shop_id IS NULL OR NEW.subject_user_id IS NULL OR NEW.staff_user_id IS NULL THEN
    SELECT * INTO p FROM public.fraud_flag_parties(NEW.entity, NEW.entity_id, NEW.details);
    NEW.shop_id := coalesce(NEW.shop_id, p.o_shop);
    NEW.subject_user_id := coalesce(NEW.subject_user_id, p.o_subject);
    NEW.staff_user_id := coalesce(NEW.staff_user_id, p.o_staff);
  END IF;
  IF NEW.resolution IS NULL AND NEW.status <> 'open' THEN
    NEW.resolution := CASE NEW.status WHEN 'dismissed' THEN 'dismissed' ELSE 'no_action' END;
  END IF;
  NEW.failed_resolution := NULL;
  RETURN NEW;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.fraud_flags_fill() FROM PUBLIC;--> statement-breakpoint
-- The fill runs as the inserting role (the worker): it calls the helpers above.
GRANT EXECUTE ON FUNCTION public.fraud_detail_num(jsonb, text), public.fraud_detail_uuid(jsonb, text),
  public.fraud_flag_severity(text, jsonb), public.fraud_flag_parties(text, uuid, jsonb) TO moz_worker;--> statement-breakpoint
CREATE TRIGGER fraud_flags_fill BEFORE INSERT ON fraud_flags
  FOR EACH ROW EXECUTE FUNCTION public.fraud_flags_fill();--> statement-breakpoint

-- The backfill (this migration, and the idempotency test): severity from the twin, blank parties filled, a closed
-- flag's plain outcome. A second run changes nothing (returns 0). The migrator only.
CREATE FUNCTION public.fraud_flags_backfill() RETURNS integer
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  n integer;
BEGIN
  WITH derived AS (
    SELECT f.id,
           public.fraud_flag_severity(f.rule, f.details) AS sev,
           coalesce(f.shop_id, p.o_shop) AS shop,
           coalesce(f.subject_user_id, p.o_subject) AS subject,
           coalesce(f.staff_user_id, p.o_staff) AS staff,
           coalesce(f.resolution, CASE f.status WHEN 'open' THEN NULL WHEN 'dismissed' THEN 'dismissed'
                                                ELSE 'no_action' END::fraud_flag_resolution) AS res
      FROM public.fraud_flags f
      CROSS JOIN LATERAL public.fraud_flag_parties(f.entity, f.entity_id, f.details) p
  )
  UPDATE public.fraud_flags f
     SET severity = d.sev, shop_id = d.shop, subject_user_id = d.subject, staff_user_id = d.staff, resolution = d.res
    FROM derived d
   WHERE d.id = f.id
     AND (f.severity, f.shop_id, f.subject_user_id, f.staff_user_id, f.resolution)
         IS DISTINCT FROM (d.sev, d.shop, d.subject, d.staff, d.res);
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.fraud_flags_backfill() FROM PUBLIC;--> statement-breakpoint
SELECT public.fraud_flags_backfill();--> statement-breakpoint
ALTER TABLE "fraud_flags" ALTER COLUMN "severity" SET DEFAULT NULL;--> statement-breakpoint

-- ── fraud_flags: who reads and resolves (M8). The monitor's admins only (finance and every shop or customer scope see
-- none); moz_app updates four columns, the guard decides which transitions; the worker stamps the alert and finishes
-- or fails a pending action. ─────────────────────────────────────────────────────────────────────────────────────
DROP POLICY fraud_flags_admin_read ON fraud_flags;--> statement-breakpoint
CREATE POLICY fraud_flags_monitor_read ON fraud_flags AS PERMISSIVE FOR SELECT TO moz_app
  USING ((SELECT public.app_admin_role()) IN ('owner', 'support', 'moderator'));--> statement-breakpoint
CREATE POLICY fraud_flags_monitor_resolve ON fraud_flags AS PERMISSIVE FOR UPDATE TO moz_app
  USING ((SELECT public.app_admin_role()) IN ('owner', 'support', 'moderator'))
  WITH CHECK ((SELECT public.app_admin_role()) IN ('owner', 'support', 'moderator'));--> statement-breakpoint
GRANT UPDATE (status, resolution, resolved_by, contact_message) ON fraud_flags TO moz_app;--> statement-breakpoint
REVOKE UPDATE ON fraud_flags FROM moz_worker;--> statement-breakpoint
GRANT UPDATE (alerted_at, resolution) ON fraud_flags TO moz_worker;--> statement-breakpoint
CREATE FUNCTION public.fraud_flags_resolve_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  r text;
BEGIN
  IF current_user NOT IN ('moz_app', 'moz_worker') THEN
    RETURN NEW; -- the migrator; a foreign key's SET NULL (runs as the table owner)
  END IF;
  IF (NEW.id, NEW.rule, NEW.entity, NEW.entity_id, NEW.details, NEW.severity, NEW.shop_id, NEW.subject_user_id,
      NEW.staff_user_id, NEW.created_at)
     IS DISTINCT FROM (OLD.id, OLD.rule, OLD.entity, OLD.entity_id, OLD.details, OLD.severity, OLD.shop_id,
      OLD.subject_user_id, OLD.staff_user_id, OLD.created_at) THEN
    RAISE EXCEPTION 'fraud_flags: a flag''s evidence never changes' USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF current_user = 'moz_worker' THEN
    IF (NEW.status, NEW.resolved_by, NEW.contact_message) IS DISTINCT FROM (OLD.status, OLD.resolved_by, OLD.contact_message)
       OR (NEW.alerted_at IS DISTINCT FROM OLD.alerted_at AND (OLD.alerted_at IS NOT NULL OR NEW.alerted_at IS NULL)) THEN
      RAISE EXCEPTION 'fraud_flags: the worker stamps the alert once and finishes a pending action only'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NEW.resolution IS DISTINCT FROM OLD.resolution THEN
      IF NOT coalesce((OLD.resolution = 'reversal_requested' AND NEW.resolution IN ('reversed', 'action_failed'))
              OR (OLD.resolution = 'staff_suspension_requested' AND NEW.resolution IN ('staff_suspended', 'action_failed'))
              OR (OLD.resolution = 'void_requested' AND NEW.resolution IN ('session_voided', 'action_failed')), false) THEN
        RAISE EXCEPTION 'fraud_flags: the worker moves a pending action to its own outcome or action_failed'
          USING ERRCODE = 'insufficient_privilege';
      END IF;
      -- Which action failed is the database's record, so a retry can only ask for the same one again.
      NEW.failed_resolution := CASE WHEN NEW.resolution = 'action_failed' THEN OLD.resolution END;
    ELSE
      NEW.failed_resolution := OLD.failed_resolution;
    END IF;
    RETURN NEW;
  END IF;

  -- moz_app: an admin of the fraud monitor (the policy already filters; this is the second wall).
  r := public.app_admin_role();
  IF r IS NULL OR r NOT IN ('owner', 'support', 'moderator') THEN
    RAISE EXCEPTION 'fraud_flags: only the fraud monitor''s admins resolve a flag' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.resolved_by IS DISTINCT FROM public.app_user_id() OR NEW.alerted_at IS DISTINCT FROM OLD.alerted_at THEN
    RAISE EXCEPTION 'fraud_flags: the resolving admin is the caller' USING ERRCODE = 'insufficient_privilege';
  END IF;
  NEW.failed_resolution := OLD.failed_resolution;
  IF OLD.status = 'open' THEN
    IF NEW.status = 'dismissed' AND NEW.resolution = 'dismissed' THEN
      NULL;
    ELSIF NEW.status = 'confirmed' AND NEW.resolution = 'no_action' THEN
      NULL;
    ELSIF NEW.status = 'confirmed' AND NEW.resolution IN ('customer_suspended', 'shop_contacted', 'reversal_requested',
                                                          'staff_suspension_requested', 'void_requested') THEN
      IF r NOT IN ('owner', 'support') THEN
        RAISE EXCEPTION 'fraud_flags: only the admin owner or support act on a flag' USING ERRCODE = 'insufficient_privilege';
      END IF;
    ELSE
      RAISE EXCEPTION 'fraud_flags: an open flag is dismissed, or confirmed with an outcome an admin may set'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF (NEW.resolution = 'shop_contacted') <> (NEW.contact_message IS NOT NULL) THEN
      RAISE EXCEPTION 'fraud_flags: a message goes with "contact shop" only, and is required there'
        USING ERRCODE = 'check_violation';
    END IF;
  ELSIF OLD.resolution = 'action_failed' THEN
    IF r NOT IN ('owner', 'support') OR NEW.status IS DISTINCT FROM OLD.status
       OR NEW.resolution IS DISTINCT FROM OLD.failed_resolution
       OR NEW.contact_message IS DISTINCT FROM OLD.contact_message THEN
      RAISE EXCEPTION 'fraud_flags: a failed action is only retried as it was, by the admin owner or support'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    NEW.failed_resolution := NULL;
  ELSE
    RAISE EXCEPTION 'fraud_flags: this flag was already handled' USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.fraud_flags_resolve_guard() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER fraud_flags_resolve_guard BEFORE UPDATE ON fraud_flags
  FOR EACH ROW EXECUTE FUNCTION public.fraud_flags_resolve_guard();--> statement-breakpoint

-- ── the award rules' marker and aggregates, the sweep's cursor: the worker's own bookkeeping (S8). Nobody else reads
-- or writes them; RLS forced with the worker's policy. DELETE only for the retention purge (guarded below). ───────
REVOKE ALL ON fraud_award_events, fraud_shop_award_days, fraud_customer_days, fraud_staff_customer_weeks, fraud_cursors
  FROM PUBLIC, moz_auth, moz_app;--> statement-breakpoint
REVOKE TRUNCATE, REFERENCES, TRIGGER ON fraud_award_events, fraud_shop_award_days, fraud_customer_days,
  fraud_staff_customer_weeks, fraud_cursors FROM moz_worker;--> statement-breakpoint
REVOKE DELETE ON fraud_cursors FROM moz_worker;--> statement-breakpoint
ALTER TABLE fraud_award_events ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE fraud_award_events FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE fraud_shop_award_days ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE fraud_shop_award_days FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE fraud_customer_days ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE fraud_customer_days FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE fraud_staff_customer_weeks ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE fraud_staff_customer_weeks FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE fraud_cursors ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE fraud_cursors FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY fraud_award_events_worker ON fraud_award_events AS PERMISSIVE FOR ALL TO moz_worker
  USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY fraud_shop_award_days_worker ON fraud_shop_award_days AS PERMISSIVE FOR ALL TO moz_worker
  USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY fraud_customer_days_worker ON fraud_customer_days AS PERMISSIVE FOR ALL TO moz_worker
  USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY fraud_staff_customer_weeks_worker ON fraud_staff_customer_weeks AS PERMISSIVE FOR ALL TO moz_worker
  USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY fraud_cursors_worker ON fraud_cursors AS PERMISSIVE FOR ALL TO moz_worker
  USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE TRIGGER fraud_cursors_set_updated_at BEFORE UPDATE ON fraud_cursors
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint

-- ── device_signals (C-102; COMPLIANCE §2.8: fraud and security only). No role writes the table directly: the web
-- role records its caller's own signal and the identity layer a sign-in, both through the upsert definer below
-- (owner moz_rls). The worker reads it (the device sweep, the DSAR export) and deletes it past 90 days (guarded). ──
REVOKE ALL ON device_signals FROM PUBLIC, moz_auth, moz_app;--> statement-breakpoint
REVOKE INSERT, UPDATE, TRUNCATE, REFERENCES, TRIGGER ON device_signals FROM moz_worker;--> statement-breakpoint
ALTER TABLE device_signals ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE device_signals FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY device_signals_worker ON device_signals AS PERMISSIVE FOR ALL TO moz_worker
  USING (true) WITH CHECK (true);--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE (last_seen_at) ON device_signals TO moz_rls;--> statement-breakpoint
CREATE POLICY device_signals_rls ON device_signals AS PERMISSIVE FOR ALL TO moz_rls
  USING (true) WITH CHECK (true);--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.app_user_id(), public.app_scope() TO moz_rls;--> statement-breakpoint
-- The one writer: input checks (S3: each hash NULL or 32 bytes, a browser family from the list, ≤ 20 characters),
-- then a repeat moves last_seen_at; a new row only while the user has fewer than 50 rows first seen today (UK), else
-- a no-op that returns false (the device sweep raises device_signal_cap, rule 6b). One writer per user at a time.
-- The family list is src/lib/fraud/device.ts DEVICE_BROWSER_FAMILIES (the test reads both).
CREATE FUNCTION public.device_signal_upsert(p_user uuid, p_fp bytea, p_ip bytea, p_browser text,
  p_scope device_signal_scope, p_source device_signal_source) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  day_start timestamptz := ((now() AT TIME ZONE 'Europe/London')::date::timestamp AT TIME ZONE 'Europe/London');
  touched integer;
BEGIN
  IF p_user IS NULL OR p_browser IS NULL OR p_scope IS NULL OR p_source IS NULL
     OR (p_fp IS NOT NULL AND octet_length(p_fp) <> 32)
     OR (p_ip IS NOT NULL AND octet_length(p_ip) <> 32)
     OR char_length(p_browser) > 20
     OR p_browser NOT IN ('Chrome', 'Safari', 'Firefox', 'Edge', 'Opera', 'Samsung Internet', 'Other') THEN
    RAISE EXCEPTION 'device_signals: a signal is a user, 32-byte hashes or none, a known browser family, a scope and a source'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('device_signals:' || p_user::text, 0));
  UPDATE public.device_signals s SET last_seen_at = now()
   WHERE s.user_id = p_user AND s.browser = p_browser AND s.fp_hash IS NOT DISTINCT FROM p_fp
     AND s.ip_hash IS NOT DISTINCT FROM p_ip AND s.scope_kind = p_scope AND s.source = p_source;
  GET DIAGNOSTICS touched = ROW_COUNT;
  IF touched > 0 THEN
    RETURN true;
  END IF;
  IF (SELECT count(*) FROM public.device_signals s WHERE s.user_id = p_user AND s.first_seen_at >= day_start) >= 50 THEN
    RETURN false;
  END IF;
  INSERT INTO public.device_signals (id, user_id, fp_hash, ip_hash, browser, scope_kind, source)
  VALUES (gen_random_uuid(), p_user, p_fp, p_ip, p_browser, p_scope, p_source)
  ON CONFLICT ON CONSTRAINT device_signals_key_uq DO UPDATE SET last_seen_at = now();
  RETURN true;
END;
$$;--> statement-breakpoint
-- The web role (approval: the approver; points request: the customer) records only its signed-in caller's signal,
-- under the caller's own kind of scope (a team scope records `team`), never a sign-in (the identity layer's).
CREATE FUNCTION public.device_signal_record(p_user uuid, p_fp bytea, p_ip bytea, p_browser text,
  p_scope device_signal_scope, p_source device_signal_source) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF p_user IS NULL OR p_user IS DISTINCT FROM public.app_user_id()
     OR p_scope::text IS DISTINCT FROM (CASE public.app_scope() WHEN 'shop' THEN 'team' ELSE public.app_scope() END)
     OR p_source = 'sign_in' THEN
    RAISE EXCEPTION 'device_signals: the web role records only its signed-in caller''s own in-shop signal'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN public.device_signal_upsert(p_user, p_fp, p_ip, p_browser, p_scope, p_source);
END;
$$;--> statement-breakpoint
-- The identity layer (moz_auth, the session.create hook): a sign-in signal for the user it just signed in.
CREATE FUNCTION public.device_signal_record_sign_in(p_user uuid, p_fp bytea, p_ip bytea, p_browser text,
  p_scope device_signal_scope) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  RETURN public.device_signal_upsert(p_user, p_fp, p_ip, p_browser, p_scope, 'sign_in');
END;
$$;--> statement-breakpoint
-- Rule 4 (C-102, S2): how many device keys (browser family + IP hash; a fingerprint hash must agree when both sides
-- have one) two accounts shared in the last 90 days, and how many of those were seen outside the shop (a sign-in on
-- either side). Counts only; a NULL IP hash never matches; the same user twice counts 0.
CREATE FUNCTION public.shared_device_signals(p_user_a uuid, p_user_b uuid, OUT shared integer, OUT outside_shop integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT count(DISTINCT (a.browser, a.ip_hash))::integer,
         (count(DISTINCT (a.browser, a.ip_hash)) FILTER (WHERE a.source = 'sign_in' OR b.source = 'sign_in'))::integer
    FROM public.device_signals a
    JOIN public.device_signals b
      ON b.ip_hash = a.ip_hash AND b.browser = a.browser
     AND (a.fp_hash IS NULL OR b.fp_hash IS NULL OR a.fp_hash = b.fp_hash)
   WHERE p_user_a <> p_user_b AND a.user_id = p_user_a AND b.user_id = p_user_b
     AND a.ip_hash IS NOT NULL
     AND a.last_seen_at >= now() - interval '90 days' AND b.last_seen_at >= now() - interval '90 days';
$$;--> statement-breakpoint
-- Rule 6 (S2): distinct customer accounts that signed in on one device key since `p_since` (never further back than
-- the 90 days kept). In-shop captures (approval, request) don't count; a NULL IP hash matches nothing.
CREATE FUNCTION public.device_accounts_seen(p_key_kind text, p_browser text, p_fp bytea, p_ip bytea,
  p_since timestamptz) RETURNS integer
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT count(DISTINCT s.user_id)::integer
    FROM public.device_signals s
   WHERE p_ip IS NOT NULL AND s.ip_hash = p_ip
     AND s.scope_kind = 'customer' AND s.source = 'sign_in'
     AND s.last_seen_at >= greatest(coalesce(p_since, now()), now() - interval '90 days')
     AND CASE p_key_kind WHEN 'browser' THEN s.browser = p_browser
                         WHEN 'fp' THEN p_fp IS NOT NULL AND s.fp_hash = p_fp
                         ELSE false END;
$$;--> statement-breakpoint
GRANT CREATE ON SCHEMA public TO moz_rls;--> statement-breakpoint
ALTER FUNCTION public.device_signal_upsert(uuid, bytea, bytea, text, device_signal_scope, device_signal_source) OWNER TO moz_rls;--> statement-breakpoint
ALTER FUNCTION public.device_signal_record(uuid, bytea, bytea, text, device_signal_scope, device_signal_source) OWNER TO moz_rls;--> statement-breakpoint
ALTER FUNCTION public.device_signal_record_sign_in(uuid, bytea, bytea, text, device_signal_scope) OWNER TO moz_rls;--> statement-breakpoint
ALTER FUNCTION public.shared_device_signals(uuid, uuid) OWNER TO moz_rls;--> statement-breakpoint
ALTER FUNCTION public.device_accounts_seen(text, text, bytea, bytea, timestamptz) OWNER TO moz_rls;--> statement-breakpoint
REVOKE CREATE ON SCHEMA public FROM moz_rls;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.device_signal_upsert(uuid, bytea, bytea, text, device_signal_scope, device_signal_source) FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.device_signal_record(uuid, bytea, bytea, text, device_signal_scope, device_signal_source) FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.device_signal_record_sign_in(uuid, bytea, bytea, text, device_signal_scope) FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.shared_device_signals(uuid, uuid) FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.device_accounts_seen(text, text, bytea, bytea, timestamptz) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.device_signal_record(uuid, bytea, bytea, text, device_signal_scope, device_signal_source) TO moz_app;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.device_signal_record_sign_in(uuid, bytea, bytea, text, device_signal_scope) TO moz_auth;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.shared_device_signals(uuid, uuid) TO moz_worker;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.device_accounts_seen(text, text, bytea, bytea, timestamptz) TO moz_worker;--> statement-breakpoint

-- ── game_sessions `voided` (C-307): moz_game may also move a scored game to voided (and nothing else), and may lower
-- a best score only to the best of the player's remaining scored games. 0121's guards, word for word, plus those. ─
CREATE OR REPLACE FUNCTION public.game_sessions_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v record;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF current_user = 'moz_app' THEN
      IF public.app_scope() IS DISTINCT FROM 'customer' OR NEW.user_id IS DISTINCT FROM public.app_user_id() THEN
        RAISE EXCEPTION 'game_sessions: a customer starts their own game' USING ERRCODE = 'insufficient_privilege';
      END IF;
      -- Everything but the shop and the wish to play for the reward is the database's.
      SELECT * INTO v FROM public.game_session_begin(NEW.shop_id, NEW.eligible);
      NEW.id := gen_random_uuid();
      NEW.seed := ('x' || left(gen_random_uuid()::text, 8))::bit(32)::int;
      NEW.started_at := now();
      NEW.status := 'open';
      NEW.membership_id := v.o_membership;
      NEW.eligible := v.o_eligible;
      NEW.eligible_slot := v.o_slot;
      NEW.threshold := v.o_threshold;
      NEW.bonus_gold := v.o_bonus;
      NEW.submitted_at := NULL; NEW.score := NULL; NEW.game_ms := NULL; NEW.drops := NULL; NEW.perfects := NULL;
      NEW.payload_hash := NULL; NEW.reject_reason := NULL; NEW.reward_status := NULL; NEW.reward_ledger_id := NULL;
      NEW.reward_refused_reason := NULL;
    END IF;
    NEW.uk_day := (NEW.started_at AT TIME ZONE 'Europe/London')::date;
    NEW.week_start := date_trunc('week', NEW.started_at AT TIME ZONE 'Europe/London')::date;
    RETURN NEW;
  END IF;
  IF (NEW.id, NEW.user_id, NEW.membership_id, NEW.shop_id, NEW.seed, NEW.started_at, NEW.uk_day, NEW.week_start,
      NEW.eligible, NEW.eligible_slot, NEW.threshold, NEW.bonus_gold)
     IS DISTINCT FROM (OLD.id, OLD.user_id, OLD.membership_id, OLD.shop_id, OLD.seed, OLD.started_at, OLD.uk_day,
      OLD.week_start, OLD.eligible, OLD.eligible_slot, OLD.threshold, OLD.bonus_gold) THEN
    RAISE EXCEPTION 'game_sessions: a session''s start never changes' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF current_user = 'moz_game' THEN
    -- A newer start supersedes an open game; a fraud review voids a scored one (P4-08, C-307). Only the status moves.
    IF NOT ((OLD.status = 'open' AND NEW.status = 'superseded') OR (OLD.status = 'scored' AND NEW.status = 'voided'))
       OR (to_jsonb(NEW) - 'status') IS DISTINCT FROM (to_jsonb(OLD) - 'status') THEN
      RAISE EXCEPTION 'game_sessions: a newer start only supersedes an open game; a review only voids a scored one'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
  END IF;
  IF current_user <> 'moz_app' THEN
    RETURN NEW;
  END IF;
  IF public.app_scope() IS DISTINCT FROM 'customer' OR OLD.user_id IS DISTINCT FROM public.app_user_id()
     OR (NEW.reward_ledger_id, NEW.reward_refused_reason) IS DISTINCT FROM (OLD.reward_ledger_id, OLD.reward_refused_reason) THEN
    RAISE EXCEPTION 'game_sessions: a customer submits their own game' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF OLD.status = 'open' THEN
    -- The one transition: scored or rejected, once, stamped now; scored only within 30 minutes of the start
    -- (src/lib/game/sessions.ts GAME_SESSION_MAX_AGE_MINUTES).
    IF NEW.status NOT IN ('scored', 'rejected')
       OR (NEW.status = 'scored' AND now() - OLD.started_at > interval '30 minutes') THEN
      RAISE EXCEPTION 'game_sessions: an open game is scored (within 30 minutes) or rejected, once'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    NEW.submitted_at := now();
  ELSIF NOT (OLD.status = 'scored' AND OLD.reward_status IS NULL AND NEW.reward_status IS NOT NULL
             AND (to_jsonb(NEW) - 'reward_status') = (to_jsonb(OLD) - 'reward_status')) THEN
    RAISE EXCEPTION 'game_sessions: a played game does not change' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.reward_status IS NOT NULL AND (NEW.reward_status <> 'pending' OR NEW.status <> 'scored'
     OR NOT NEW.eligible OR NEW.score < NEW.threshold) THEN
    RAISE EXCEPTION 'game_sessions: a bonus waits only for a rewarded game at its threshold'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.game_profiles_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF (NEW.user_id, NEW.handle) IS DISTINCT FROM (OLD.user_id, OLD.handle) THEN
      RAISE EXCEPTION 'game_profiles: a player''s handle never changes' USING ERRCODE = 'insufficient_privilege';
    END IF;
    -- P4-08 (C-307): a voided game's best falls back to the best of the player's remaining scored games, never lower.
    IF NEW.best_score < OLD.best_score
       AND NOT (current_user = 'moz_game'
                AND NEW.best_score = coalesce((SELECT max(s.score) FROM public.game_sessions s
                                                WHERE s.user_id = NEW.user_id AND s.status = 'scored'), 0)) THEN
      RAISE EXCEPTION 'game_profiles: a best score never falls' USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;
  IF current_user = 'moz_app' THEN
    IF public.app_scope() IS DISTINCT FROM 'customer' OR NEW.user_id IS DISTINCT FROM public.app_user_id()
       OR (TG_OP = 'INSERT' AND NEW.best_score <> 0)
       OR (TG_OP = 'UPDATE' AND NEW.best_score <> OLD.best_score) THEN
      RAISE EXCEPTION 'game_profiles: a customer changes only their own board opt-in' USING ERRCODE = 'insufficient_privilege';
    END IF;
  ELSIF current_user = 'moz_game' THEN
    IF NEW.board_opt_in IS DISTINCT FROM (CASE WHEN TG_OP = 'INSERT' THEN false ELSE OLD.board_opt_in END) THEN
      RAISE EXCEPTION 'game_profiles: only the player opts in' USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;
  -- The consent record: when the board was last switched on (with the audit row); null while it is off.
  IF TG_OP = 'INSERT' OR NEW.board_opt_in IS DISTINCT FROM OLD.board_opt_in THEN
    NEW.opted_in_at := CASE WHEN NEW.board_opt_in THEN now() END;
  ELSE
    NEW.opted_in_at := OLD.opted_in_at;
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
GRANT SELECT (score) ON game_sessions TO moz_game;--> statement-breakpoint
CREATE POLICY game_sessions_game_void ON game_sessions AS PERMISSIVE FOR UPDATE TO moz_game
  USING (status = 'scored') WITH CHECK (status = 'voided');--> statement-breakpoint
-- The worker's void (C-307 action, by flag id in step F): off the board (it reads `scored` only), the best
-- recomputed. Returns false when the session isn't scored (already voided, or never scored). The bonus stays (H3:
-- no claw-back; `voidSessionBonus` in the service is the one place a claw-back would go).
CREATE FUNCTION public.game_session_void(p_session uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_user uuid;
BEGIN
  UPDATE public.game_sessions s SET status = 'voided'
   WHERE s.id = p_session AND s.status = 'scored'
  RETURNING s.user_id INTO v_user;
  IF v_user IS NULL THEN
    RETURN false;
  END IF;
  UPDATE public.game_profiles p
     SET best_score = coalesce((SELECT max(s.score) FROM public.game_sessions s
                                 WHERE s.user_id = v_user AND s.status = 'scored'), 0)
   WHERE p.user_id = v_user;
  RETURN true;
END;
$$;--> statement-breakpoint
GRANT CREATE ON SCHEMA public TO moz_game;--> statement-breakpoint
ALTER FUNCTION public.game_session_void(uuid) OWNER TO moz_game;--> statement-breakpoint
REVOKE CREATE ON SCHEMA public FROM moz_game;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.game_session_void(uuid) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.game_session_void(uuid) TO moz_worker;--> statement-breakpoint

-- ── retention (COMPLIANCE §2.6 "Device signals" 90 days; "Fraud rule counters"): the worker never deletes a row the
-- schedule keeps (src/server/repos/retention.ts repeats each condition). Other roles: their own grants apply. ─────
CREATE FUNCTION public.fraud_retention_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  today date := (now() AT TIME ZONE 'Europe/London')::date;
  due boolean;
BEGIN
  IF current_user <> 'moz_worker' THEN
    RETURN OLD;
  END IF;
  IF TG_TABLE_NAME = 'device_signals' THEN
    due := OLD.last_seen_at < now() - interval '90 days';
  ELSIF TG_TABLE_NAME = 'fraud_award_events' THEN
    due := OLD.processed_at < now() - interval '90 days';
  ELSIF TG_TABLE_NAME = 'fraud_shop_award_days' THEN
    due := OLD.uk_day < today - 35;
  ELSIF TG_TABLE_NAME = 'fraud_customer_days' THEN
    due := OLD.uk_day < today - 7;
  ELSIF TG_TABLE_NAME = 'fraud_staff_customer_weeks' THEN
    due := OLD.week_start < today - 42;
  ELSE
    due := false;
  END IF;
  IF due IS NOT TRUE THEN
    RAISE EXCEPTION 'retention: % row is not past its retention period', TG_TABLE_NAME
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN OLD;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.fraud_retention_guard() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER device_signals_retention_guard BEFORE DELETE ON device_signals
  FOR EACH ROW EXECUTE FUNCTION public.fraud_retention_guard();--> statement-breakpoint
CREATE TRIGGER fraud_award_events_retention_guard BEFORE DELETE ON fraud_award_events
  FOR EACH ROW EXECUTE FUNCTION public.fraud_retention_guard();--> statement-breakpoint
CREATE TRIGGER fraud_shop_award_days_retention_guard BEFORE DELETE ON fraud_shop_award_days
  FOR EACH ROW EXECUTE FUNCTION public.fraud_retention_guard();--> statement-breakpoint
CREATE TRIGGER fraud_customer_days_retention_guard BEFORE DELETE ON fraud_customer_days
  FOR EACH ROW EXECUTE FUNCTION public.fraud_retention_guard();--> statement-breakpoint
CREATE TRIGGER fraud_staff_customer_weeks_retention_guard BEFORE DELETE ON fraud_staff_customer_weeks
  FOR EACH ROW EXECUTE FUNCTION public.fraud_retention_guard();--> statement-breakpoint

-- ── erasure (COMPLIANCE §2.7): the profile's erasing update deletes the customer's device signals and counters at
-- once; their fraud flags stay with the id (pseudonymous), like the ledger. ──────────────────────────────────────
GRANT SELECT (user_id), DELETE ON device_signals TO moz_erasure;--> statement-breakpoint
GRANT SELECT (user_id), DELETE ON fraud_customer_days TO moz_erasure;--> statement-breakpoint
GRANT SELECT (staff_user_id, customer_user_id), DELETE ON fraud_staff_customer_weeks TO moz_erasure;--> statement-breakpoint
CREATE POLICY device_signals_erasure ON device_signals AS PERMISSIVE FOR ALL TO moz_erasure
  USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY fraud_customer_days_erasure ON fraud_customer_days AS PERMISSIVE FOR ALL TO moz_erasure
  USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY fraud_staff_customer_weeks_erasure ON fraud_staff_customer_weeks AS PERMISSIVE FOR ALL TO moz_erasure
  USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE FUNCTION public.fraud_erase_customer() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  DELETE FROM public.device_signals s WHERE s.user_id = NEW.user_id;
  DELETE FROM public.fraud_customer_days c WHERE c.user_id = NEW.user_id;
  DELETE FROM public.fraud_staff_customer_weeks w
   WHERE w.customer_user_id = NEW.user_id OR w.staff_user_id = NEW.user_id;
  RETURN NULL;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.fraud_erase_customer() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER customer_profiles_erase_fraud AFTER UPDATE OF erased_at ON customer_profiles
  FOR EACH ROW WHEN (OLD.erased_at IS NULL AND NEW.erased_at IS NOT NULL)
  EXECUTE FUNCTION public.fraud_erase_customer();--> statement-breakpoint

-- ── admin_overview(): 0089's body word for word plus `fraudOpen` (open flags by severity) for the fraud monitor's
-- admins (owner, support, moderator); NULL for finance. Lane A's P4-04 adds the moderation section to the same
-- definer: whichever lands second merges both into one CREATE OR REPLACE. ───────────────────────────────────────
GRANT SELECT (status, severity) ON fraud_flags TO moz_admin_overview;--> statement-breakpoint
CREATE POLICY fraud_flags_admin_overview ON fraud_flags AS PERMISSIVE FOR SELECT TO moz_admin_overview
  USING ((SELECT public.app_admin_role()) IS NOT NULL);--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.admin_overview()
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  r text := public.app_admin_role();
  today date := (now() AT TIME ZONE 'Europe/London')::date;
  week_from timestamptz := ((today - 6)::timestamp AT TIME ZONE 'Europe/London');
  month_from timestamptz := ((today - 29)::timestamp AT TIME ZONE 'Europe/London');
  kpis jsonb;
  activity jsonb;
  regions jsonb;
BEGIN
  IF r IS NULL THEN
    RAISE EXCEPTION 'admin_overview: admins only' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT jsonb_build_object(
           'shopsActive', count(*) FILTER (WHERE s.status IN ('active', 'expiring', 'grace')),
           'shopsRestricted', count(*) FILTER (WHERE s.status = 'restricted'),
           'shopsSuspended', count(*) FILTER (WHERE s.status = 'suspended'))
    INTO kpis FROM public.shops s;
  kpis := kpis || jsonb_build_object(
    'members', (SELECT count(*) FROM public.customer_profiles cp JOIN public.users u ON u.id = cp.user_id
                 WHERE u.erased_at IS NULL),
    'applicationsWaiting', (SELECT count(*) FROM public.applications a WHERE a.status = 'pending'));
  SELECT kpis || jsonb_build_object(
           'visits7d', count(*) FILTER (WHERE l.type = 'earn'),
           'gold7d', coalesce(sum(l.points) FILTER (
             WHERE l.type IN ('earn', 'bonus_streak', 'bonus_referral', 'bonus_game', 'reversal')), 0))
    INTO kpis FROM public.ledger_entries l WHERE l.created_at >= week_from;
  SELECT jsonb_agg(jsonb_build_object('date', to_char(d.day, 'YYYY-MM-DD'), 'visits', coalesce(v.n, 0))
                   ORDER BY d.day)
    INTO activity
    FROM generate_series(today - 29, today, interval '1 day') AS d(day)
    LEFT JOIN (
      SELECT (l.created_at AT TIME ZONE 'Europe/London')::date AS day, count(*) AS n
        FROM public.ledger_entries l
       WHERE l.created_at >= month_from AND l.type = 'earn'
       GROUP BY 1
    ) v ON v.day = d.day::date;
  WITH areas AS (
    SELECT upper(substring(btrim(s.postcode) FROM '^([A-Za-z]{1,2})[0-9]')) AS area, count(*) AS n
      FROM public.shops s
     WHERE s.status IN ('active', 'expiring', 'grace')
     GROUP BY 1
  ), ranked AS (
    SELECT a.area, a.n, row_number() OVER (ORDER BY a.n DESC, a.area) AS rk FROM areas a WHERE a.area IS NOT NULL
  )
  SELECT jsonb_build_object(
           'top', coalesce((SELECT jsonb_agg(jsonb_build_object('area', k.area, 'shops', k.n) ORDER BY k.rk)
                              FROM ranked k WHERE k.rk <= 10), '[]'::jsonb),
           'other', coalesce((SELECT sum(k.n) FROM ranked k WHERE k.rk > 10), 0)
                    + coalesce((SELECT sum(a.n) FROM areas a WHERE a.area IS NULL), 0))
    INTO regions;
  RETURN jsonb_build_object(
    'kpis', kpis,
    'activity', activity,
    'regions', regions,
    'plansExpiring', CASE WHEN r IN ('owner', 'finance') THEN (
      SELECT count(*) FROM public.plans p JOIN public.shops s ON s.id = p.shop_id
       WHERE p.expires_on BETWEEN today AND today + 14
         AND s.status IN ('active', 'expiring', 'grace', 'restricted')) END,
    'dataRequestsDue', CASE WHEN r IN ('owner', 'support') THEN (
      SELECT count(*) FROM public.data_requests d
       WHERE d.status = 'pending' AND d.due_at >= now() AND d.due_at <= now() + interval '7 days') END,
    'dataRequestsOverdue', CASE WHEN r IN ('owner', 'support') THEN (
      SELECT count(*) FROM public.data_requests d WHERE d.status = 'pending' AND d.due_at < now()) END,
    'recoveriesWaiting', CASE WHEN r IN ('owner', 'support') THEN (
      SELECT count(*) FROM public.account_recoveries ar
       WHERE ar.status = 'open' AND ar.new_email_confirmed_at IS NOT NULL) END,
    'failedJobs', CASE WHEN r = 'owner' THEN (
      SELECT count(*) FROM public.failed_jobs f WHERE f.status = 'failed') END,
    'integrityOpen', CASE WHEN r = 'owner' THEN (
      SELECT count(*) FROM public.integrity_issues i WHERE i.resolved_at IS NULL) END,
    'fraudOpen', CASE WHEN r IN ('owner', 'support', 'moderator') THEN (
      SELECT jsonb_build_object('high', count(*) FILTER (WHERE ff.severity = 'high'),
                                'medium', count(*) FILTER (WHERE ff.severity = 'medium'),
                                'low', count(*) FILTER (WHERE ff.severity = 'low'))
        FROM public.fraud_flags ff WHERE ff.status = 'open') END);
END;
$$;
