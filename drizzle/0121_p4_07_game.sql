-- P4-07 Leaderboards, game rewards, anti-cheat (PRODUCT §12, §15 "Game rewards"; SECURITY §6; COMPLIANCE §2.6, §2.7,
-- §5, §7; plan docs/plans/p4-07.md §2 with the security design check of 10 Dec; rules src/lib/game/):
-- * game_platform_settings: the platform's single row (10 rewarded plays a day, bonus ≤ 50, threshold 5–200),
--   inserted here so every environment has it; read by every signed-in scope, changed by an admin owner (P4-09).
-- * game_reward_settings: a shop's switch (off by default), threshold and bonus; the owner writes their own shop.
-- * game_profiles: board opt-in (the player's only column, MUST 2), the anonymous handle and the best score (both
--   the database's: a default, and a definer trigger beside a scored session).
-- * game_sessions: the guard derives everything but the shop and the wish to play for the reward (MUST 1): id, seed,
--   start time, UK day and week, the caller's membership, eligibility (kill switch, shop switch, never at one's own
--   shop's team (MUST 3), not when today's bonus there is earned, the platform's daily number) and the
--   threshold/bonus snapshot clamped to the platform row. A start supersedes the caller's open game through the
--   game_session_begin definer (no client-settable GUC, SHOULD 7). Then one transition, open → scored | rejected,
--   by column grant (MUST 2) and guard; reward_status may only become `pending`, for a rewarded game at its threshold;
--   one pending/paid bonus per membership per UK day (unique index). The worker settles rewards.
-- * game_board (definer, owner moz_game_board): the shop's weekly board for its members, names by game_board_name
--   (the SQL twin of board.ts `boardName`).
-- * Erasure deletes a player's game rows (trigger on customer_profiles); retention keeps a session 12 months, longer
--   while an open fraud flag points to it.
-- contract: none needed (four new tables, two new definer owners; the only DELETEs are inside the erasure trigger).
SET lock_timeout = '5s';--> statement-breakpoint
CREATE TABLE "game_platform_settings" (
	"id" boolean PRIMARY KEY DEFAULT true NOT NULL,
	"eligible_plays_per_day" smallint DEFAULT 10 NOT NULL,
	"bonus_max_gold" smallint DEFAULT 50 NOT NULL,
	"threshold_min" smallint DEFAULT 5 NOT NULL,
	"threshold_max" smallint DEFAULT 200 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid,
	CONSTRAINT "game_platform_settings_single" CHECK ("game_platform_settings"."id"),
	CONSTRAINT "game_platform_settings_bounds" CHECK ("game_platform_settings"."eligible_plays_per_day" BETWEEN 1 AND 10
          AND "game_platform_settings"."bonus_max_gold" BETWEEN 1 AND 100
          AND 1 <= "game_platform_settings"."threshold_min" AND "game_platform_settings"."threshold_min" <= "game_platform_settings"."threshold_max"
          AND "game_platform_settings"."threshold_max" <= 1000)
);
--> statement-breakpoint
CREATE TABLE "game_profiles" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"board_opt_in" boolean DEFAULT false NOT NULL,
	"opted_in_at" timestamp with time zone,
	"handle" smallint DEFAULT (1000 + floor(random() * 9000))::smallint NOT NULL,
	"best_score" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "game_profiles_handle" CHECK ("game_profiles"."handle" BETWEEN 1000 AND 9999),
	CONSTRAINT "game_profiles_best" CHECK ("game_profiles"."best_score" BETWEEN 0 AND 2000),
	CONSTRAINT "game_profiles_opt_in" CHECK ("game_profiles"."board_opt_in" = ("game_profiles"."opted_in_at" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "game_reward_settings" (
	"shop_id" uuid PRIMARY KEY NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"threshold" smallint DEFAULT 20 NOT NULL,
	"bonus_gold" smallint DEFAULT 10 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid,
	CONSTRAINT "game_reward_settings_bounds" CHECK ("game_reward_settings"."threshold" BETWEEN 1 AND 1000
          AND "game_reward_settings"."bonus_gold" BETWEEN 1 AND 100)
);
--> statement-breakpoint
CREATE TABLE "game_sessions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"membership_id" uuid,
	"shop_id" uuid,
	"seed" integer DEFAULT ('x' || left(gen_random_uuid()::text, 8))::bit(32)::int NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"uk_day" date NOT NULL,
	"week_start" date NOT NULL,
	"eligible" boolean DEFAULT false NOT NULL,
	"eligible_slot" smallint,
	"threshold" smallint,
	"bonus_gold" smallint,
	"status" text DEFAULT 'open' NOT NULL,
	"submitted_at" timestamp with time zone,
	"score" integer,
	"game_ms" integer,
	"drops" double precision[],
	"perfects" smallint,
	"payload_hash" "bytea",
	"reject_reason" text,
	"reward_status" text,
	"reward_ledger_id" uuid,
	"reward_refused_reason" text,
	CONSTRAINT "game_sessions_shape" CHECK ("game_sessions"."status" IN ('open', 'scored', 'rejected', 'superseded')
          AND ("game_sessions"."shop_id" IS NULL) = ("game_sessions"."membership_id" IS NULL)
          AND (NOT "game_sessions"."eligible" OR "game_sessions"."shop_id" IS NOT NULL)
          AND "game_sessions"."eligible" = ("game_sessions"."eligible_slot" IS NOT NULL)
          AND "game_sessions"."eligible" = ("game_sessions"."threshold" IS NOT NULL)
          AND "game_sessions"."eligible" = ("game_sessions"."bonus_gold" IS NOT NULL)
          AND ("game_sessions"."eligible_slot" IS NULL OR "game_sessions"."eligible_slot" BETWEEN 1 AND 10)
          AND ("game_sessions"."threshold" IS NULL OR "game_sessions"."threshold" BETWEEN 1 AND 1000)
          AND ("game_sessions"."bonus_gold" IS NULL OR "game_sessions"."bonus_gold" BETWEEN 1 AND 100)
          AND ("game_sessions"."status" IN ('scored', 'rejected')) = ("game_sessions"."submitted_at" IS NOT NULL)
          AND ("game_sessions"."status" = 'rejected') = ("game_sessions"."reject_reason" IS NOT NULL)
          AND ("game_sessions"."reject_reason" IS NULL OR "game_sessions"."reject_reason" IN ('malformed', 'expired', 'clock', 'spawn_guard', 'too_fast', 'burst', 'replay', 'seed_mismatch'))
          AND ("game_sessions"."status" <> 'scored' OR ("game_sessions"."score" IS NOT NULL AND "game_sessions"."game_ms" IS NOT NULL
               AND "game_sessions"."drops" IS NOT NULL AND "game_sessions"."perfects" IS NOT NULL AND "game_sessions"."payload_hash" IS NOT NULL))
          AND ("game_sessions"."status" IN ('scored', 'rejected') OR ("game_sessions"."score" IS NULL AND "game_sessions"."game_ms" IS NULL
               AND "game_sessions"."drops" IS NULL AND "game_sessions"."perfects" IS NULL AND "game_sessions"."payload_hash" IS NULL))),
	CONSTRAINT "game_sessions_result" CHECK (("game_sessions"."score" IS NULL OR "game_sessions"."score" BETWEEN 0 AND 2000)
          AND ("game_sessions"."game_ms" IS NULL OR "game_sessions"."game_ms" >= 0)
          AND ("game_sessions"."perfects" IS NULL OR "game_sessions"."perfects" >= 0)
          AND ("game_sessions"."drops" IS NULL OR cardinality("game_sessions"."drops") BETWEEN 1 AND 2001)
          AND ("game_sessions"."payload_hash" IS NULL OR octet_length("game_sessions"."payload_hash") = 32)),
	CONSTRAINT "game_sessions_reward" CHECK (("game_sessions"."reward_status" IS NULL OR ("game_sessions"."reward_status" IN ('pending', 'paid', 'refused')
               AND "game_sessions"."status" = 'scored' AND "game_sessions"."eligible" AND "game_sessions"."score" >= "game_sessions"."threshold"))
          AND (coalesce("game_sessions"."reward_status", '') = 'paid') = ("game_sessions"."reward_ledger_id" IS NOT NULL)
          AND (coalesce("game_sessions"."reward_status", '') = 'refused') = ("game_sessions"."reward_refused_reason" IS NOT NULL)
          AND ("game_sessions"."reward_refused_reason" IS NULL OR "game_sessions"."reward_refused_reason" ~ '^[a-z_]{1,40}$'))
);
--> statement-breakpoint
ALTER TABLE "game_platform_settings" ADD CONSTRAINT "game_platform_settings_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "game_profiles" ADD CONSTRAINT "game_profiles_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "game_reward_settings" ADD CONSTRAINT "game_reward_settings_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "game_reward_settings" ADD CONSTRAINT "game_reward_settings_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "game_sessions" ADD CONSTRAINT "game_sessions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "game_sessions" ADD CONSTRAINT "game_sessions_membership_id_memberships_id_fk" FOREIGN KEY ("membership_id") REFERENCES "public"."memberships"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "game_sessions" ADD CONSTRAINT "game_sessions_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "game_platform_settings_updated_by_idx" ON "game_platform_settings" USING btree ("updated_by");--> statement-breakpoint
CREATE INDEX "game_reward_settings_updated_by_idx" ON "game_reward_settings" USING btree ("updated_by");--> statement-breakpoint
CREATE INDEX "game_sessions_user_day_idx" ON "game_sessions" USING btree ("user_id","uk_day");--> statement-breakpoint
CREATE UNIQUE INDEX "game_sessions_open_uq" ON "game_sessions" USING btree ("user_id") WHERE "game_sessions"."status" = 'open';--> statement-breakpoint
CREATE UNIQUE INDEX "game_sessions_eligible_slot_uq" ON "game_sessions" USING btree ("user_id","uk_day","eligible_slot") WHERE "game_sessions"."eligible";--> statement-breakpoint
CREATE UNIQUE INDEX "game_sessions_reward_day_uq" ON "game_sessions" USING btree ("membership_id","uk_day") WHERE "game_sessions"."reward_status" IN ('pending', 'paid');--> statement-breakpoint
CREATE INDEX "game_sessions_membership_idx" ON "game_sessions" USING btree ("membership_id");--> statement-breakpoint
CREATE INDEX "game_sessions_board_idx" ON "game_sessions" USING btree ("shop_id","week_start","score" DESC NULLS LAST) WHERE "game_sessions"."status" = 'scored';--> statement-breakpoint
CREATE INDEX "game_sessions_started_idx" ON "game_sessions" USING btree ("started_at");--> statement-breakpoint

-- ── the platform's single row (every environment, production included: the guard reads it) ────────────────────
INSERT INTO game_platform_settings (id) VALUES (true) ON CONFLICT (id) DO NOTHING;--> statement-breakpoint

-- ── grants and RLS (MUST 2: column grants are the first wall, the guards the second) ──────────────────────────
REVOKE ALL ON game_platform_settings, game_reward_settings, game_profiles, game_sessions FROM PUBLIC, moz_auth, moz_app;--> statement-breakpoint
REVOKE TRUNCATE, REFERENCES, TRIGGER ON game_platform_settings, game_reward_settings, game_profiles, game_sessions
  FROM moz_worker;--> statement-breakpoint
GRANT SELECT ON game_platform_settings TO moz_app;--> statement-breakpoint
GRANT UPDATE (eligible_plays_per_day, bonus_max_gold, threshold_min, threshold_max) ON game_platform_settings
  TO moz_app;--> statement-breakpoint
GRANT SELECT ON game_reward_settings TO moz_app;--> statement-breakpoint
GRANT INSERT (shop_id, enabled, threshold, bonus_gold) ON game_reward_settings TO moz_app;--> statement-breakpoint
GRANT UPDATE (enabled, threshold, bonus_gold) ON game_reward_settings TO moz_app;--> statement-breakpoint
GRANT SELECT ON game_profiles TO moz_app;--> statement-breakpoint
GRANT INSERT (user_id, board_opt_in) ON game_profiles TO moz_app;--> statement-breakpoint
GRANT UPDATE (board_opt_in) ON game_profiles TO moz_app;--> statement-breakpoint
GRANT SELECT ON game_sessions TO moz_app;--> statement-breakpoint
GRANT INSERT (user_id, shop_id, eligible) ON game_sessions TO moz_app;--> statement-breakpoint
GRANT UPDATE (status, submitted_at, score, game_ms, drops, perfects, payload_hash, reject_reason, reward_status)
  ON game_sessions TO moz_app;--> statement-breakpoint
ALTER TABLE game_platform_settings ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE game_platform_settings FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE game_reward_settings ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE game_reward_settings FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE game_profiles ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE game_profiles FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE game_sessions ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE game_sessions FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY game_platform_settings_read ON game_platform_settings AS PERMISSIVE FOR SELECT TO moz_app
  USING ((SELECT app_scope()) IN ('customer', 'shop', 'admin'));--> statement-breakpoint
CREATE POLICY game_platform_settings_admin_update ON game_platform_settings AS PERMISSIVE FOR UPDATE TO moz_app
  USING ((SELECT app_admin_role()) = 'owner') WITH CHECK ((SELECT app_admin_role()) = 'owner');--> statement-breakpoint
CREATE POLICY game_reward_settings_team_read ON game_reward_settings AS PERMISSIVE FOR SELECT TO moz_app
  USING (shop_id = (SELECT app_read_shop_id()));--> statement-breakpoint
CREATE POLICY game_reward_settings_member_read ON game_reward_settings AS PERMISSIVE FOR SELECT TO moz_app
  USING ((SELECT app_scope()) = 'customer' AND EXISTS (
    SELECT 1 FROM memberships m WHERE m.shop_id = game_reward_settings.shop_id
       AND m.user_id = (SELECT app_user_id()) AND m.left_at IS NULL));--> statement-breakpoint
CREATE POLICY game_reward_settings_admin_read ON game_reward_settings AS PERMISSIVE FOR SELECT TO moz_app
  USING ((SELECT app_is_admin()));--> statement-breakpoint
CREATE POLICY game_reward_settings_owner_insert ON game_reward_settings AS PERMISSIVE FOR INSERT TO moz_app
  WITH CHECK (shop_id = (SELECT app_shop_id()) AND (SELECT app_shop_role()) = 'owner');--> statement-breakpoint
CREATE POLICY game_reward_settings_owner_update ON game_reward_settings AS PERMISSIVE FOR UPDATE TO moz_app
  USING (shop_id = (SELECT app_shop_id()) AND (SELECT app_shop_role()) = 'owner')
  WITH CHECK (shop_id = (SELECT app_shop_id()) AND (SELECT app_shop_role()) = 'owner');--> statement-breakpoint
CREATE POLICY game_profiles_own_read ON game_profiles AS PERMISSIVE FOR SELECT TO moz_app
  USING ((SELECT app_scope()) = 'customer' AND user_id = (SELECT app_user_id()));--> statement-breakpoint
CREATE POLICY game_profiles_own_insert ON game_profiles AS PERMISSIVE FOR INSERT TO moz_app
  WITH CHECK ((SELECT app_scope()) = 'customer' AND user_id = (SELECT app_user_id()));--> statement-breakpoint
CREATE POLICY game_profiles_own_update ON game_profiles AS PERMISSIVE FOR UPDATE TO moz_app
  USING ((SELECT app_scope()) = 'customer' AND user_id = (SELECT app_user_id()))
  WITH CHECK ((SELECT app_scope()) = 'customer' AND user_id = (SELECT app_user_id()));--> statement-breakpoint
CREATE POLICY game_profiles_admin_read ON game_profiles AS PERMISSIVE FOR SELECT TO moz_app
  USING ((SELECT app_is_admin()));--> statement-breakpoint
CREATE POLICY game_sessions_own_read ON game_sessions AS PERMISSIVE FOR SELECT TO moz_app
  USING ((SELECT app_scope()) = 'customer' AND user_id = (SELECT app_user_id()));--> statement-breakpoint
CREATE POLICY game_sessions_own_insert ON game_sessions AS PERMISSIVE FOR INSERT TO moz_app
  WITH CHECK ((SELECT app_scope()) = 'customer' AND user_id = (SELECT app_user_id()));--> statement-breakpoint
CREATE POLICY game_sessions_own_update ON game_sessions AS PERMISSIVE FOR UPDATE TO moz_app
  USING ((SELECT app_scope()) = 'customer' AND user_id = (SELECT app_user_id()))
  WITH CHECK ((SELECT app_scope()) = 'customer' AND user_id = (SELECT app_user_id()));--> statement-breakpoint
CREATE POLICY game_sessions_admin_read ON game_sessions AS PERMISSIVE FOR SELECT TO moz_app
  USING ((SELECT app_is_admin()));--> statement-breakpoint
CREATE TRIGGER game_platform_settings_set_updated_at BEFORE UPDATE ON game_platform_settings
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
CREATE TRIGGER game_reward_settings_set_updated_at BEFORE UPDATE ON game_reward_settings
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
CREATE TRIGGER game_profiles_set_updated_at BEFORE UPDATE ON game_profiles
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint

-- ── settings: who saved them is the database's stamp ────────────────────────────────────────────────────────
CREATE FUNCTION public.game_settings_stamp() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND (to_jsonb(NEW) -> 'shop_id') IS DISTINCT FROM (to_jsonb(OLD) -> 'shop_id') THEN
    RAISE EXCEPTION 'game_reward_settings: a shop''s settings stay with the shop' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF current_user = 'moz_app' THEN
    NEW.updated_by := public.app_user_id();
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.game_settings_stamp() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER game_platform_settings_stamp BEFORE INSERT OR UPDATE ON game_platform_settings
  FOR EACH ROW EXECUTE FUNCTION public.game_settings_stamp();--> statement-breakpoint
CREATE TRIGGER game_reward_settings_stamp BEFORE INSERT OR UPDATE ON game_reward_settings
  FOR EACH ROW EXECUTE FUNCTION public.game_settings_stamp();--> statement-breakpoint

-- ── the definers' owners: moz_game (a start's facts and the supersede; the best score), moz_game_board (reads) ──
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'moz_game') THEN
    CREATE ROLE moz_game NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'moz_game_board') THEN
    CREATE ROLE moz_game_board NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  END IF;
END;
$$;--> statement-breakpoint
GRANT moz_game TO CURRENT_USER;--> statement-breakpoint
GRANT moz_game_board TO CURRENT_USER;--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO moz_game, moz_game_board;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.app_user_id() TO moz_game, moz_game_board;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.app_scope() TO moz_game, moz_game_board;--> statement-breakpoint
GRANT SELECT (id, blocked_at, erased_at) ON users TO moz_game, moz_game_board;--> statement-breakpoint
CREATE POLICY users_game_read ON users AS PERMISSIVE FOR SELECT TO moz_game, moz_game_board USING (true);--> statement-breakpoint
GRANT SELECT (user_id, erased_at) ON customer_profiles TO moz_game;--> statement-breakpoint
GRANT SELECT (user_id, full_name, is_adult_confirmed, erased_at) ON customer_profiles TO moz_game_board;--> statement-breakpoint
CREATE POLICY customer_profiles_game_read ON customer_profiles AS PERMISSIVE FOR SELECT TO moz_game, moz_game_board
  USING (true);--> statement-breakpoint
GRANT SELECT (id, user_id, shop_id, left_at) ON memberships TO moz_game, moz_game_board;--> statement-breakpoint
CREATE POLICY memberships_game_read ON memberships AS PERMISSIVE FOR SELECT TO moz_game, moz_game_board
  USING (true);--> statement-breakpoint
GRANT SELECT (shop_id, user_id) ON shop_staff TO moz_game;--> statement-breakpoint
CREATE POLICY shop_staff_game_read ON shop_staff AS PERMISSIVE FOR SELECT TO moz_game USING (true);--> statement-breakpoint
GRANT SELECT (key, enabled) ON feature_flags TO moz_game;--> statement-breakpoint
CREATE POLICY feature_flags_game_read ON feature_flags AS PERMISSIVE FOR SELECT TO moz_game USING (true);--> statement-breakpoint
GRANT SELECT ON game_platform_settings, game_reward_settings TO moz_game;--> statement-breakpoint
CREATE POLICY game_platform_settings_game_read ON game_platform_settings AS PERMISSIVE FOR SELECT TO moz_game
  USING (true);--> statement-breakpoint
CREATE POLICY game_reward_settings_game_read ON game_reward_settings AS PERMISSIVE FOR SELECT TO moz_game
  USING (true);--> statement-breakpoint
GRANT SELECT (id, user_id, membership_id, uk_day, eligible, status, reward_status) ON game_sessions TO moz_game;--> statement-breakpoint
GRANT UPDATE (status) ON game_sessions TO moz_game;--> statement-breakpoint
CREATE POLICY game_sessions_game_supersede ON game_sessions AS PERMISSIVE FOR UPDATE TO moz_game
  USING (status = 'open') WITH CHECK (status = 'superseded');--> statement-breakpoint
CREATE POLICY game_sessions_game_read ON game_sessions AS PERMISSIVE FOR SELECT TO moz_game USING (true);--> statement-breakpoint
GRANT SELECT (user_id, best_score), INSERT (user_id, best_score), UPDATE (best_score) ON game_profiles TO moz_game;--> statement-breakpoint
CREATE POLICY game_profiles_game_best ON game_profiles AS PERMISSIVE FOR ALL TO moz_game
  USING (true) WITH CHECK (true);--> statement-breakpoint
GRANT SELECT (id, user_id, shop_id, week_start, status, score, submitted_at) ON game_sessions TO moz_game_board;--> statement-breakpoint
CREATE POLICY game_sessions_board_read ON game_sessions AS PERMISSIVE FOR SELECT TO moz_game_board
  USING (status = 'scored');--> statement-breakpoint
GRANT SELECT (user_id, board_opt_in, handle) ON game_profiles TO moz_game_board;--> statement-breakpoint
CREATE POLICY game_profiles_board_read ON game_profiles AS PERMISSIVE FOR SELECT TO moz_game_board
  USING (board_opt_in);--> statement-breakpoint

-- ── a start's facts, decided by the database (design check MUST 1, MUST 3, LOW 14, SHOULD 7) ─────────────────
-- Called by the insert guard as the web role; also callable directly, where it only answers about the caller and
-- supersedes the caller's own open game. One start at a time per player (advisory lock), so the day's count and
-- the supersede see every earlier start; the partial unique index on the slot is the second wall.
CREATE FUNCTION public.game_session_begin(p_shop uuid, p_wants boolean,
  OUT o_membership uuid, OUT o_eligible boolean, OUT o_slot smallint, OUT o_threshold smallint, OUT o_bonus smallint)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_user uuid := public.app_user_id();
  v_day date := (now() AT TIME ZONE 'Europe/London')::date;
  v_shop record;
  v_platform record;
  v_count integer;
BEGIN
  o_eligible := false;
  IF public.app_scope() IS DISTINCT FROM 'customer' OR v_user IS NULL THEN
    RAISE EXCEPTION 'game_session_begin: a signed-in customer only' USING ERRCODE = '42501';
  END IF;
  IF EXISTS (SELECT 1 FROM public.users u WHERE u.id = v_user AND (u.blocked_at IS NOT NULL OR u.erased_at IS NOT NULL))
     OR EXISTS (SELECT 1 FROM public.customer_profiles c WHERE c.user_id = v_user AND c.erased_at IS NOT NULL) THEN
    RAISE EXCEPTION 'game_session_begin: a blocked or erased account plays nothing' USING ERRCODE = '42501';
  END IF;
  IF p_shop IS NOT NULL THEN
    SELECT m.id INTO o_membership FROM public.memberships m
     WHERE m.shop_id = p_shop AND m.user_id = v_user AND m.left_at IS NULL;
    IF o_membership IS NULL THEN
      RAISE EXCEPTION 'game_session_begin: not a current member of this shop' USING ERRCODE = '42501';
    END IF;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext('game_plays:' || v_user::text));
  UPDATE public.game_sessions s SET status = 'superseded' WHERE s.user_id = v_user AND s.status = 'open';
  IF NOT coalesce(p_wants, false) OR o_membership IS NULL
     OR NOT EXISTS (SELECT 1 FROM public.feature_flags f WHERE f.key = 'game_rewards' AND f.enabled)
     -- MUST 3: never a rewarded play at a shop whose team the player is on (any role, active or not).
     OR EXISTS (SELECT 1 FROM public.shop_staff t WHERE t.shop_id = p_shop AND t.user_id = v_user)
     -- LOW 14: today's bonus there is already earned: a board play, no slot spent.
     OR EXISTS (SELECT 1 FROM public.game_sessions s WHERE s.membership_id = o_membership AND s.uk_day = v_day
                  AND s.reward_status IN ('pending', 'paid')) THEN
    RETURN;
  END IF;
  SELECT g.threshold, g.bonus_gold INTO v_shop FROM public.game_reward_settings g
   WHERE g.shop_id = p_shop AND g.enabled;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  SELECT p.eligible_plays_per_day, p.bonus_max_gold, p.threshold_min, p.threshold_max INTO v_platform
    FROM public.game_platform_settings p WHERE p.id;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  SELECT count(*) INTO v_count FROM public.game_sessions s WHERE s.user_id = v_user AND s.uk_day = v_day AND s.eligible;
  IF v_count >= v_platform.eligible_plays_per_day THEN
    RETURN;
  END IF;
  o_eligible := true;
  o_slot := v_count + 1;
  o_threshold := least(greatest(v_shop.threshold, v_platform.threshold_min), v_platform.threshold_max);
  o_bonus := least(v_shop.bonus_gold, v_platform.bonus_max_gold);
END;
$$;--> statement-breakpoint
GRANT CREATE ON SCHEMA public TO moz_game;--> statement-breakpoint
ALTER FUNCTION public.game_session_begin(uuid, boolean) OWNER TO moz_game;--> statement-breakpoint
REVOKE CREATE ON SCHEMA public FROM moz_game;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.game_session_begin(uuid, boolean) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.game_session_begin(uuid, boolean) TO moz_app;--> statement-breakpoint

-- ── the session guard ───────────────────────────────────────────────────────────────────────────────────────
CREATE FUNCTION public.game_sessions_guard() RETURNS trigger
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
    IF OLD.status <> 'open' OR NEW.status <> 'superseded'
       OR (to_jsonb(NEW) - 'status') IS DISTINCT FROM (to_jsonb(OLD) - 'status') THEN
      RAISE EXCEPTION 'game_sessions: a newer start only supersedes an open game' USING ERRCODE = 'insufficient_privilege';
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
REVOKE ALL ON FUNCTION public.game_sessions_guard() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER game_sessions_guard BEFORE INSERT OR UPDATE ON game_sessions
  FOR EACH ROW EXECUTE FUNCTION public.game_sessions_guard();--> statement-breakpoint

-- ── profiles: opt-in is the player's; the handle and the best are the database's ─────────────────────────────
CREATE FUNCTION public.game_profiles_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF (NEW.user_id, NEW.handle) IS DISTINCT FROM (OLD.user_id, OLD.handle) THEN
      RAISE EXCEPTION 'game_profiles: a player''s handle never changes' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NEW.best_score < OLD.best_score THEN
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
REVOKE ALL ON FUNCTION public.game_profiles_guard() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER game_profiles_guard BEFORE INSERT OR UPDATE ON game_profiles
  FOR EACH ROW EXECUTE FUNCTION public.game_profiles_guard();--> statement-breakpoint
-- The best score rises beside the session that scored it, in the same transaction (a trigger: never by hand).
CREATE FUNCTION public.game_profiles_raise_best() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  INSERT INTO public.game_profiles AS p (user_id, best_score) VALUES (NEW.user_id, NEW.score)
  ON CONFLICT (user_id) DO UPDATE SET best_score = EXCLUDED.best_score WHERE p.best_score < EXCLUDED.best_score;
  RETURN NULL;
END;
$$;--> statement-breakpoint
GRANT CREATE ON SCHEMA public TO moz_game;--> statement-breakpoint
ALTER FUNCTION public.game_profiles_raise_best() OWNER TO moz_game;--> statement-breakpoint
REVOKE CREATE ON SCHEMA public FROM moz_game;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.game_profiles_raise_best() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER game_sessions_raise_best AFTER UPDATE OF status ON game_sessions
  FOR EACH ROW WHEN (OLD.status = 'open' AND NEW.status = 'scored')
  EXECUTE FUNCTION public.game_profiles_raise_best();--> statement-breakpoint

-- ── the board's name rule: the SQL twin of src/lib/game/board.ts `boardName` (step C's test runs both) ───────
-- Whitespace runs → one space (JS \s), then control and format characters (\p{Cc}, \p{Cf}: bidi, zero-width) out,
-- spaces collapsed and trimmed. Empty, an `@` or a digit (\p{Nd}), or a one-character first word → the handle.
-- The classes are written out (generated from the JS regexes, Unicode 17) so no locale changes them.
CREATE FUNCTION public.game_board_name(p_full_name text, p_adult boolean, p_handle smallint) RETURNS text
LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_handle text := 'Stacker ' || p_handle::text;
  v_name text;
  v_words text[];
BEGIN
  IF NOT coalesce(p_adult, false) OR p_full_name IS NULL OR p_full_name = '' THEN
    RETURN v_handle;
  END IF;
  v_name := regexp_replace(p_full_name, '['
    '\u0009-\u000D\u0020\u00A0\u1680\u2000-\u200A\u2028-\u2029\u202F\u205F\u3000\uFEFF'
    ']+', ' ', 'g');
  v_name := regexp_replace(v_name, '['
    '\u0001-\u001F\u007F-\u009F\u00AD\u0600-\u0605\u061C\u06DD\u070F\u0890-\u0891\u08E2\u180E'
    '\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u206F\uFEFF\uFFF9-\uFFFB\U000110BD\U000110CD'
    '\U00013430-\U0001343F\U0001BCA0-\U0001BCA3\U0001D173-\U0001D17A\U000E0001\U000E0020-\U000E007F'
    ']', '', 'g');
  v_name := btrim(regexp_replace(v_name, ' {2,}', ' ', 'g'), ' ');
  IF v_name = '' OR v_name ~ ('['
    '@\u0030-\u0039\u0660-\u0669\u06F0-\u06F9\u07C0-\u07C9\u0966-\u096F\u09E6-\u09EF\u0A66-\u0A6F'
    '\u0AE6-\u0AEF\u0B66-\u0B6F\u0BE6-\u0BEF\u0C66-\u0C6F\u0CE6-\u0CEF\u0D66-\u0D6F\u0DE6-\u0DEF'
    '\u0E50-\u0E59\u0ED0-\u0ED9\u0F20-\u0F29\u1040-\u1049\u1090-\u1099\u17E0-\u17E9\u1810-\u1819'
    '\u1946-\u194F\u19D0-\u19D9\u1A80-\u1A89\u1A90-\u1A99\u1B50-\u1B59\u1BB0-\u1BB9\u1C40-\u1C49'
    '\u1C50-\u1C59\uA620-\uA629\uA8D0-\uA8D9\uA900-\uA909\uA9D0-\uA9D9\uA9F0-\uA9F9\uAA50-\uAA59'
    '\uABF0-\uABF9\uFF10-\uFF19\U000104A0-\U000104A9\U00010D30-\U00010D39\U00010D40-\U00010D49'
    '\U00011066-\U0001106F\U000110F0-\U000110F9\U00011136-\U0001113F\U000111D0-\U000111D9'
    '\U000112F0-\U000112F9\U00011450-\U00011459\U000114D0-\U000114D9\U00011650-\U00011659'
    '\U000116C0-\U000116C9\U000116D0-\U000116E3\U00011730-\U00011739\U000118E0-\U000118E9'
    '\U00011950-\U00011959\U00011BF0-\U00011BF9\U00011C50-\U00011C59\U00011D50-\U00011D59'
    '\U00011DA0-\U00011DA9\U00011DE0-\U00011DE9\U00011F50-\U00011F59\U00016130-\U00016139'
    '\U00016A60-\U00016A69\U00016AC0-\U00016AC9\U00016B50-\U00016B59\U00016D70-\U00016D79'
    '\U0001CCF0-\U0001CCF9\U0001D7CE-\U0001D7FF\U0001E140-\U0001E149\U0001E2F0-\U0001E2F9'
    '\U0001E4F0-\U0001E4F9\U0001E5F1-\U0001E5FA\U0001E950-\U0001E959\U0001FBF0-\U0001FBF9'
    ']') THEN
    RETURN v_handle;
  END IF;
  v_words := string_to_array(v_name, ' ');
  IF char_length(v_words[1]) < 2 THEN
    RETURN v_handle;
  END IF;
  IF cardinality(v_words) > 1 THEN
    RETURN v_words[1] || ' ' || upper(left(v_words[cardinality(v_words)], 1) COLLATE pg_c_utf8) || '.';
  END IF;
  RETURN v_words[1];
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.game_board_name(text, boolean, smallint) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.game_board_name(text, boolean, smallint) TO moz_game_board;--> statement-breakpoint

-- ── the weekly board (SHOULD 8, LOW 13, LOW 15): members of the shop only; rank, display, score, mine ─────────
-- Per player: the best scored game (≥ 1) of the shop's week; listed only when opted in, still a member, not blocked
-- and not erased. Ties share a rank (1, 2, 2, 4), earlier first. At most 50 rows plus the caller's own.
CREATE FUNCTION public.game_board(p_shop uuid, p_week date)
RETURNS TABLE (rank integer, display text, score integer, mine boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
#variable_conflict use_column
DECLARE
  v_user uuid := public.app_user_id();
BEGIN
  IF public.app_scope() IS DISTINCT FROM 'customer' OR v_user IS NULL THEN
    RAISE EXCEPTION 'game_board: a signed-in customer only' USING ERRCODE = '42501';
  END IF;
  IF p_shop IS NULL OR p_week IS NULL THEN
    RAISE EXCEPTION 'game_board: invalid arguments' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.memberships m
                  WHERE m.shop_id = p_shop AND m.user_id = v_user AND m.left_at IS NULL) THEN
    RAISE EXCEPTION 'game_board: members of the shop only' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
  WITH best AS (
    SELECT DISTINCT ON (s.user_id) s.user_id, s.score, s.submitted_at, s.id
      FROM public.game_sessions s
     WHERE s.shop_id = p_shop AND s.week_start = p_week AND s.status = 'scored' AND s.score >= 1
     ORDER BY s.user_id, s.score DESC, s.submitted_at, s.id
  ), listed AS (
    SELECT b.user_id, b.score, b.submitted_at, b.id,
           public.game_board_name(c.full_name, coalesce(c.is_adult_confirmed, false), p.handle) AS display
      FROM best b
      JOIN public.game_profiles p ON p.user_id = b.user_id AND p.board_opt_in
      JOIN public.memberships m ON m.user_id = b.user_id AND m.shop_id = p_shop AND m.left_at IS NULL
      JOIN public.users u ON u.id = b.user_id AND u.blocked_at IS NULL AND u.erased_at IS NULL
      LEFT JOIN public.customer_profiles c ON c.user_id = b.user_id
     WHERE c.erased_at IS NULL
  ), ranked AS (
    SELECT l.user_id, l.score, l.display,
           (rank() OVER (ORDER BY l.score DESC))::integer AS r,
           row_number() OVER (ORDER BY l.score DESC, l.submitted_at, l.id) AS pos
      FROM listed l
  )
  SELECT k.r, k.display, k.score, k.user_id = v_user FROM ranked k
   WHERE k.pos <= 50 OR k.user_id = v_user
   ORDER BY k.pos;
END;
$$;--> statement-breakpoint
GRANT CREATE ON SCHEMA public TO moz_game_board;--> statement-breakpoint
ALTER FUNCTION public.game_board(uuid, date) OWNER TO moz_game_board;--> statement-breakpoint
REVOKE CREATE ON SCHEMA public FROM moz_game_board;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.game_board(uuid, date) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.game_board(uuid, date) TO moz_app;--> statement-breakpoint

-- ── erasure (COMPLIANCE §2.7): the profile's erasing update deletes the player's game rows ───────────────────
-- The bonus_game ledger rows stay, pseudonymous like every ledger row.
GRANT SELECT (user_id), DELETE ON game_profiles TO moz_erasure;--> statement-breakpoint
GRANT SELECT (id, user_id), DELETE ON game_sessions TO moz_erasure;--> statement-breakpoint
CREATE POLICY game_profiles_erasure ON game_profiles AS PERMISSIVE FOR ALL TO moz_erasure
  USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY game_sessions_erasure ON game_sessions AS PERMISSIVE FOR ALL TO moz_erasure
  USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE FUNCTION public.game_erase_player() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  DELETE FROM public.game_sessions s WHERE s.user_id = NEW.user_id;
  DELETE FROM public.game_profiles p WHERE p.user_id = NEW.user_id;
  RETURN NULL;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.game_erase_player() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER customer_profiles_erase_game AFTER UPDATE OF erased_at ON customer_profiles
  FOR EACH ROW WHEN (OLD.erased_at IS NULL AND NEW.erased_at IS NOT NULL)
  EXECUTE FUNCTION public.game_erase_player();--> statement-breakpoint

-- ── retention (COMPLIANCE §2.6 "Game sessions", 12 months): the worker never deletes a younger session, nor one
-- an open fraud flag points to (SHOULD 9: by `details.sessionId`, a `game_session` entity, or a `game_player_day`
-- flag for the session's player and UK day, which holds every refused session of that day, not only the first) ─────
CREATE FUNCTION public.game_sessions_retention_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF current_user <> 'moz_worker' THEN
    RETURN OLD;
  END IF;
  IF OLD.started_at >= now() - interval '12 months'
     OR EXISTS (SELECT 1 FROM public.fraud_flags f
                 WHERE f.status = 'open' AND ((f.entity = 'game_session' AND f.entity_id = OLD.id)
                                              OR f.details->>'sessionId' = OLD.id::text
                                              OR (f.entity = 'game_player_day'
                                                  AND lower(f.details->>'userId') = OLD.user_id::text
                                                  AND f.details->>'ukDay' = to_char(OLD.uk_day, 'YYYY-MM-DD')))) THEN
    RAISE EXCEPTION 'game_sessions: the worker deletes a session only 12 months after its start, with no open flag'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN OLD;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.game_sessions_retention_guard() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER game_sessions_retention_guard BEFORE DELETE ON game_sessions
  FOR EACH ROW EXECUTE FUNCTION public.game_sessions_retention_guard();
