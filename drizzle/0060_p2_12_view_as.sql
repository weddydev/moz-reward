-- P2-12 step C: view as shop (plan docs/phases/P2-12-plan.md §3, security design check 3 Dec, numbers in brackets).
-- 1. admin_view_sessions: one open row per admin; the database sets both times (30 minutes); an admin owner/support
--    opens their own row only from a live session of theirs, and only while they hold no active shop membership
--    [10]; only the end columns change, once. Deleting the auth session ends the row (trigger on sessions, owned by
--    the NOLOGIN moz_viewas_end: sign-out, revoke-all and privilege change delete it) [9]; past the 2 h cap the
--    view stops reading (2.) and the next start replaces the row.
-- 2. app_viewas_shop_id() [1]: the shop of the open, unexpired row named by app.view_session_id, owned by the
--    caller, from a live auth session inside the admin 2 h cap (the cap deletes no row, so it is checked here),
--    while the caller is an active admin owner/support; else NULL. Every statement re-checks it. app_shop_id()
--    is not widened (the write guards compare against it), so no write policy or guard ever matches under
--    app.scope = 'viewas'.
-- 3. One SELECT-only `<table>_viewas` policy per shop table the dashboard reads. Not: plans, invoices (support may
--    not read them), customer_exports (C-120), shop_receipt_counters.
-- 4. The dashboard's definer reads (0040/0041 directory + segment counts, 0032 member cards, 0049 repeat visitors,
--    0042 shop_team) take their shop from app_read_shop_id() = the team's shop, or the view-as shop. No write
--    definer, phone search or reveal is widened.
-- contract: none needed (new table, role and functions; replaced read definers keep every team path unchanged).
SET lock_timeout = '5s';--> statement-breakpoint
CREATE TABLE "admin_view_sessions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"admin_user_id" uuid NOT NULL,
	"shop_id" uuid NOT NULL,
	"auth_session_id" uuid NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"ended_at" timestamp with time zone,
	"end_reason" text,
	CONSTRAINT "admin_view_sessions_end_reason" CHECK ("admin_view_sessions"."end_reason" IS NULL OR "admin_view_sessions"."end_reason" IN ('exit', 'replaced', 'expired', 'signed_out')),
	CONSTRAINT "admin_view_sessions_ended_together" CHECK (("admin_view_sessions"."ended_at" IS NULL) = ("admin_view_sessions"."end_reason" IS NULL)),
	CONSTRAINT "admin_view_sessions_window" CHECK ("admin_view_sessions"."expires_at" = "admin_view_sessions"."started_at" + interval '30 minutes')
);
--> statement-breakpoint
ALTER TABLE "admin_view_sessions" ADD CONSTRAINT "admin_view_sessions_admin_user_id_users_id_fk" FOREIGN KEY ("admin_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "admin_view_sessions" ADD CONSTRAINT "admin_view_sessions_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "admin_view_sessions_one_open" ON "admin_view_sessions" USING btree ("admin_user_id") WHERE "admin_view_sessions"."ended_at" IS NULL;--> statement-breakpoint
CREATE INDEX "admin_view_sessions_auth_session_idx" ON "admin_view_sessions" USING btree ("auth_session_id") WHERE "admin_view_sessions"."ended_at" IS NULL;--> statement-breakpoint
CREATE INDEX "admin_view_sessions_shop_idx" ON "admin_view_sessions" USING btree ("shop_id","started_at");
--> statement-breakpoint

-- ── 1. admin_view_sessions privileges, RLS and guard ────────────────────────────────────────────────────────
REVOKE ALL ON admin_view_sessions FROM PUBLIC, moz_auth, moz_app;--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON admin_view_sessions FROM moz_worker;--> statement-breakpoint
GRANT SELECT, INSERT ON admin_view_sessions TO moz_app;--> statement-breakpoint
GRANT UPDATE (ended_at, end_reason) ON admin_view_sessions TO moz_app;--> statement-breakpoint
ALTER TABLE admin_view_sessions ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE admin_view_sessions FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY admin_view_sessions_own_read ON admin_view_sessions AS PERMISSIVE FOR SELECT TO moz_app
  USING ((SELECT app_is_admin()) AND admin_user_id = (SELECT app_user_id()));--> statement-breakpoint
CREATE POLICY admin_view_sessions_own_start ON admin_view_sessions AS PERMISSIVE FOR INSERT TO moz_app
  WITH CHECK ((SELECT app_admin_role()) IN ('owner', 'support') AND admin_user_id = (SELECT app_user_id())
              AND ended_at IS NULL AND end_reason IS NULL);--> statement-breakpoint
CREATE POLICY admin_view_sessions_own_end ON admin_view_sessions AS PERMISSIVE FOR UPDATE TO moz_app
  USING ((SELECT app_is_admin()) AND admin_user_id = (SELECT app_user_id()))
  WITH CHECK (admin_user_id = (SELECT app_user_id()));--> statement-breakpoint
GRANT SELECT (id, admin_user_id, shop_id, auth_session_id, expires_at, ended_at) ON admin_view_sessions TO moz_rls;--> statement-breakpoint
CREATE POLICY admin_view_sessions_rls_read ON admin_view_sessions AS PERMISSIVE FOR SELECT TO moz_rls USING (true);--> statement-breakpoint

-- Whether `p_admin` may open a view from auth session `p_session` now: the session is theirs, live and inside the
-- admin 2 h cap (SECURITY §2; the cap hides a session without deleting its row), and they hold no active shop
-- membership [10]. Definer (moz_rls reads sessions and shop_staff); the guard below calls it.
CREATE OR REPLACE FUNCTION public.admin_view_start_allowed(p_admin uuid, p_session uuid) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  RETURN EXISTS (SELECT 1 FROM public.sessions s
                  WHERE s.id = p_session AND s.user_id = p_admin AND s.expires_at > now()
                    AND s.created_at > now() - interval '2 hours')
     AND NOT EXISTS (SELECT 1 FROM public.shop_staff st WHERE st.user_id = p_admin AND st.active);
END;
$$;--> statement-breakpoint
GRANT CREATE ON SCHEMA public TO moz_rls;--> statement-breakpoint
ALTER FUNCTION public.admin_view_start_allowed(uuid, uuid) OWNER TO moz_rls;--> statement-breakpoint
REVOKE CREATE ON SCHEMA public FROM moz_rls;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.admin_view_start_allowed(uuid, uuid) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.admin_view_start_allowed(uuid, uuid) TO moz_app;--> statement-breakpoint

-- INSERT (web role): the times are the database's, from a live own session, no shop membership. UPDATE (app roles):
-- only ended_at/end_reason, once, at now(); `expired` only once the window is over; `signed_out` only by the
-- session trigger's role. The table owner (tests, demo reset) is not limited.
CREATE OR REPLACE FUNCTION public.admin_view_sessions_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF current_user NOT IN ('moz_app', 'moz_worker', 'moz_viewas_end') THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF current_user <> 'moz_app' THEN
      RAISE EXCEPTION 'admin_view_sessions: opened by the web role only' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NOT public.admin_view_start_allowed(NEW.admin_user_id, NEW.auth_session_id) THEN
      RAISE EXCEPTION 'admin_view_sessions: needs a live own session and no shop membership'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    NEW.started_at := now();
    NEW.expires_at := now() + interval '30 minutes';
    RETURN NEW;
  END IF;
  IF (to_jsonb(NEW) - ARRAY['ended_at', 'end_reason']) IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['ended_at', 'end_reason'])
     OR OLD.ended_at IS NOT NULL OR NEW.ended_at IS NULL THEN
    RAISE EXCEPTION 'admin_view_sessions: only an open view''s end columns change, once'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF (NEW.end_reason = 'signed_out') <> (current_user = 'moz_viewas_end') THEN
    RAISE EXCEPTION 'admin_view_sessions: signed_out is written by the session trigger only'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.end_reason = 'expired' AND now() < OLD.expires_at THEN
    RAISE EXCEPTION 'admin_view_sessions: not expired yet' USING ERRCODE = 'check_violation';
  END IF;
  NEW.ended_at := now();
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER admin_view_sessions_guard BEFORE INSERT OR UPDATE ON admin_view_sessions
  FOR EACH ROW EXECUTE FUNCTION public.admin_view_sessions_guard();--> statement-breakpoint

-- Ending a view when its auth session goes [9]: one hook for every deletion path.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'moz_viewas_end') THEN
    CREATE ROLE moz_viewas_end NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  END IF;
END;
$$;--> statement-breakpoint
GRANT moz_viewas_end TO CURRENT_USER;--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO moz_viewas_end;--> statement-breakpoint
GRANT SELECT (id, auth_session_id, ended_at) ON admin_view_sessions TO moz_viewas_end;--> statement-breakpoint
GRANT UPDATE (ended_at, end_reason) ON admin_view_sessions TO moz_viewas_end;--> statement-breakpoint
CREATE POLICY admin_view_sessions_end_on_signout ON admin_view_sessions AS PERMISSIVE FOR ALL TO moz_viewas_end
  USING (true) WITH CHECK (end_reason = 'signed_out');--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.admin_view_sessions_end_on_signout() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  UPDATE public.admin_view_sessions SET ended_at = now(), end_reason = 'signed_out'
   WHERE auth_session_id = OLD.id AND ended_at IS NULL;
  RETURN NULL;
END;
$$;--> statement-breakpoint
GRANT CREATE ON SCHEMA public TO moz_viewas_end;--> statement-breakpoint
ALTER FUNCTION public.admin_view_sessions_end_on_signout() OWNER TO moz_viewas_end;--> statement-breakpoint
REVOKE CREATE ON SCHEMA public FROM moz_viewas_end;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.admin_view_sessions_end_on_signout() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER sessions_end_view_as AFTER DELETE ON sessions
  FOR EACH ROW EXECUTE FUNCTION public.admin_view_sessions_end_on_signout();--> statement-breakpoint

-- ── 2. The view-as shop, re-checked on every statement [1][3] ───────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.app_viewas_shop_id() RETURNS uuid
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_id uuid;
BEGIN
  IF public.app_scope() IS DISTINCT FROM 'viewas' THEN
    RETURN NULL;
  END IF;
  v_id := NULLIF(pg_catalog.current_setting('app.view_session_id', true), '')::uuid;
  RETURN (SELECT v.shop_id FROM public.admin_view_sessions v
           WHERE v.id = v_id AND v.admin_user_id = public.app_user_id()
             AND v.ended_at IS NULL AND v.expires_at > now()
             AND EXISTS (SELECT 1 FROM public.sessions s
                          WHERE s.id = v.auth_session_id AND s.user_id = v.admin_user_id AND s.expires_at > now()
                            AND s.created_at > now() - interval '2 hours')
             AND EXISTS (SELECT 1 FROM public.admin_members a
                          WHERE a.user_id = v.admin_user_id AND a.active AND a.role IN ('owner', 'support')));
END;
$$;--> statement-breakpoint
-- The shop a read definer serves: the caller's team shop, or the view-as shop. Never used by a write path.
CREATE OR REPLACE FUNCTION public.app_read_shop_id() RETURNS uuid
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF public.app_scope() = 'shop' THEN
    RETURN CASE WHEN public.app_shop_role() IS NOT NULL THEN public.app_shop_id() END;
  END IF;
  RETURN public.app_viewas_shop_id();
END;
$$;--> statement-breakpoint
GRANT CREATE ON SCHEMA public TO moz_rls;--> statement-breakpoint
ALTER FUNCTION public.app_viewas_shop_id() OWNER TO moz_rls;--> statement-breakpoint
ALTER FUNCTION public.app_read_shop_id() OWNER TO moz_rls;--> statement-breakpoint
REVOKE CREATE ON SCHEMA public FROM moz_rls;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.app_viewas_shop_id() FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.app_read_shop_id() FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.app_viewas_shop_id() TO moz_app;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.app_read_shop_id() TO moz_app;--> statement-breakpoint
-- shop_team (0042) is owned by moz_invite and now asks for the view-as shop too.
GRANT EXECUTE ON FUNCTION public.app_viewas_shop_id() TO moz_invite;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.app_read_shop_id() TO moz_invite;--> statement-breakpoint

-- ── 3. Read-only view-as policies (SELECT only; the view-as transaction is READ ONLY as well [8]) ───────────
CREATE POLICY shops_viewas ON shops AS PERMISSIVE FOR SELECT TO moz_app USING (id = (SELECT app_viewas_shop_id()));--> statement-breakpoint
CREATE POLICY admin_tasks_viewas ON admin_tasks AS PERMISSIVE FOR SELECT TO moz_app USING (shop_id = (SELECT app_viewas_shop_id()));--> statement-breakpoint
CREATE POLICY ledger_entries_viewas ON ledger_entries AS PERMISSIVE FOR SELECT TO moz_app USING (shop_id = (SELECT app_viewas_shop_id()));--> statement-breakpoint
CREATE POLICY loyalty_programs_viewas ON loyalty_programs AS PERMISSIVE FOR SELECT TO moz_app USING (shop_id = (SELECT app_viewas_shop_id()));--> statement-breakpoint
CREATE POLICY marketing_consents_viewas ON marketing_consents AS PERMISSIVE FOR SELECT TO moz_app USING (shop_id = (SELECT app_viewas_shop_id()));--> statement-breakpoint
CREATE POLICY member_notes_viewas ON member_notes AS PERMISSIVE FOR SELECT TO moz_app USING (shop_id = (SELECT app_viewas_shop_id()));--> statement-breakpoint
CREATE POLICY memberships_viewas ON memberships AS PERMISSIVE FOR SELECT TO moz_app USING (shop_id = (SELECT app_viewas_shop_id()));--> statement-breakpoint
CREATE POLICY nfc_tags_viewas ON nfc_tags AS PERMISSIVE FOR SELECT TO moz_app USING (shop_id = (SELECT app_viewas_shop_id()));--> statement-breakpoint
CREATE POLICY point_requests_viewas ON point_requests AS PERMISSIVE FOR SELECT TO moz_app USING (shop_id = (SELECT app_viewas_shop_id()));--> statement-breakpoint
CREATE POLICY receipts_viewas ON receipts AS PERMISSIVE FOR SELECT TO moz_app USING (shop_id = (SELECT app_viewas_shop_id()));--> statement-breakpoint
CREATE POLICY redemption_codes_viewas ON redemption_codes AS PERMISSIVE FOR SELECT TO moz_app USING (shop_id = (SELECT app_viewas_shop_id()));--> statement-breakpoint
CREATE POLICY rewards_viewas ON rewards AS PERMISSIVE FOR SELECT TO moz_app USING (shop_id = (SELECT app_viewas_shop_id()));--> statement-breakpoint
CREATE POLICY shop_closures_viewas ON shop_closures AS PERMISSIVE FOR SELECT TO moz_app USING (shop_id = (SELECT app_viewas_shop_id()));--> statement-breakpoint
CREATE POLICY shop_gallery_viewas ON shop_gallery AS PERMISSIVE FOR SELECT TO moz_app USING (shop_id = (SELECT app_viewas_shop_id()));--> statement-breakpoint
CREATE POLICY shop_hours_viewas ON shop_hours AS PERMISSIVE FOR SELECT TO moz_app USING (shop_id = (SELECT app_viewas_shop_id()));--> statement-breakpoint
CREATE POLICY shop_staff_viewas ON shop_staff AS PERMISSIVE FOR SELECT TO moz_app USING (shop_id = (SELECT app_viewas_shop_id()));--> statement-breakpoint
CREATE POLICY shop_suspensions_viewas ON shop_suspensions AS PERMISSIVE FOR SELECT TO moz_app USING (shop_id = (SELECT app_viewas_shop_id()));--> statement-breakpoint
CREATE POLICY staff_invites_viewas ON staff_invites AS PERMISSIVE FOR SELECT TO moz_app USING (shop_id = (SELECT app_viewas_shop_id()));--> statement-breakpoint
CREATE POLICY uploads_viewas ON uploads AS PERMISSIVE FOR SELECT TO moz_app USING (shop_id = (SELECT app_viewas_shop_id()));--> statement-breakpoint

-- ── 4. The dashboard's read definers serve the view-as shop too (bodies unchanged but the shop check) ───────
CREATE OR REPLACE FUNCTION public.shop_customer_directory(p_now timestamp with time zone, p_month_start timestamp with time zone, p_segment text, p_sort text, p_name_pattern text, p_member_id text, p_only uuid[], p_after_num bigint, p_after_id uuid, p_limit integer)
 RETURNS TABLE(membership_id uuid, member_user_id uuid, full_name text, member_id text, erased boolean, joined_at timestamp with time zone, left_at timestamp with time zone, visits integer, last_visit_at timestamp with time zone, progress_gold integer, ingots_completed integer, tier text, ingot_size integer, marketing_opt_in boolean, total_spend_pence bigint, sort_num bigint)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
 SET plan_cache_mode TO 'force_custom_plan'
AS $function$
DECLARE
  v_shop uuid := public.app_read_shop_id();
  v_top uuid[];
  v_breaks timestamptz[];
  v_sizes integer[];
  v_after timestamptz;
  v_page uuid[];
  v_only uuid[] := p_only;
  v_pattern text := p_name_pattern;
  v_member_id text := p_member_id;
BEGIN
  IF v_shop IS NULL THEN
    RAISE EXCEPTION 'shop_customer_directory: not on this shop''s team' USING ERRCODE = '42501';
  END IF;
  IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 50
     OR p_now IS NULL OR p_month_start IS NULL OR p_month_start > p_now
     OR p_segment IS NULL OR p_segment NOT IN ('all', 'lapsed', 'close', 'top', 'new')
     OR p_sort IS NULL OR p_sort NOT IN ('recent', 'joined', 'visits')
     OR char_length(p_name_pattern) NOT BETWEEN 5 AND 170
     OR (p_member_id IS NOT NULL AND p_member_id !~ '^[2-9A-HJKMNP-TV-Z]{6}$')
     OR (p_member_id IS NOT NULL AND p_name_pattern IS NULL)
     OR cardinality(p_only) > 10
     OR (p_after_num IS NULL) <> (p_after_id IS NULL) THEN
    RAISE EXCEPTION 'shop_customer_directory: invalid arguments' USING ERRCODE = '22023';
  END IF;
  SELECT s.breaks, s.sizes INTO v_breaks, v_sizes FROM public.shop_ingot_steps(v_shop) s;
  -- A search with few hits in this shop (≤ 2,000) becomes their id list, so the page plan knows the real count; the
  -- trigram estimate alone (hundreds for a rare name) made it walk the shop's whole sort index (81 ms on the 50k
  -- seed). More hits: the index walk finds a page quickly. The probe is bounded (LIMIT) and the ids never leave.
  IF p_name_pattern IS NOT NULL THEN
    v_page := public.shop_search_hits(v_shop, p_name_pattern, p_member_id, 2001);
    IF cardinality(v_page) <= 2000 THEN
      v_only := CASE WHEN p_only IS NULL THEN v_page
                     ELSE ARRAY(SELECT unnest(p_only) INTERSECT SELECT unnest(v_page)) END;
      v_pattern := NULL;
      v_member_id := NULL;
    END IF;
  END IF;
  IF p_segment = 'top' THEN
    v_top := ARRAY(SELECT t.membership_id FROM public.shop_top_spenders(v_shop, p_now) t);
  END IF;
  IF p_sort = 'recent' THEN
    IF p_after_num IS NOT NULL THEN
      v_after := timestamptz 'epoch' + p_after_num * interval '1 microsecond';
    END IF;
    v_page := ARRAY(
      SELECT r.id FROM public.shop_customer_rows(v_shop, p_now, p_month_start, p_segment, v_only, v_top, v_breaks,
                                                 v_sizes, v_pattern, v_member_id) r
      WHERE p_after_id IS NULL OR (r.recent_at, r.id) < (v_after, p_after_id)
      ORDER BY r.recent_at DESC, r.id DESC NULLS LAST
      LIMIT p_limit);
  ELSIF p_sort = 'joined' THEN
    IF p_after_num IS NOT NULL THEN
      v_after := timestamptz 'epoch' + p_after_num * interval '1 microsecond';
    END IF;
    v_page := ARRAY(
      SELECT r.id FROM public.shop_customer_rows(v_shop, p_now, p_month_start, p_segment, v_only, v_top, v_breaks,
                                                 v_sizes, v_pattern, v_member_id) r
      WHERE p_after_id IS NULL OR (r.joined_at, r.id) < (v_after, p_after_id)
      ORDER BY r.joined_at DESC NULLS LAST, r.id DESC NULLS LAST
      LIMIT p_limit);
  ELSE
    IF p_after_num IS NOT NULL AND p_after_num NOT BETWEEN 0 AND 2147483647 THEN
      RAISE EXCEPTION 'shop_customer_directory: invalid arguments' USING ERRCODE = '22023';
    END IF;
    v_page := ARRAY(
      SELECT r.id FROM public.shop_customer_rows(v_shop, p_now, p_month_start, p_segment, v_only, v_top, v_breaks,
                                                 v_sizes, v_pattern, v_member_id) r
      WHERE p_after_id IS NULL OR (r.purchase_count, r.id) < (p_after_num::integer, p_after_id)
      ORDER BY r.purchase_count DESC NULLS LAST, r.id DESC NULLS LAST
      LIMIT p_limit);
  END IF;
  RETURN QUERY
    SELECT m.id, m.user_id,
           CASE WHEN p.erased_at IS NULL THEN p.full_name END,
           CASE WHEN p.erased_at IS NULL THEN p.member_id END,
           p.erased_at IS NOT NULL, m.joined_at, m.left_at, m.purchase_count, m.last_visit_at, m.progress_gold,
           m.ingots_completed, m.tier::text,
           v_sizes[width_bucket(coalesce(m.ingot_started_at, m.joined_at), v_breaks) + 1],
           m.marketing_opt_in,
           (SELECT coalesce(sum(r.amount_pence), 0)::bigint FROM public.point_requests r
            WHERE r.membership_id = m.id AND r.status = 'approved' AND r.amount_pence IS NOT NULL
              AND NOT EXISTS (SELECT 1 FROM public.receipts rc
                              JOIN public.ledger_entries l ON l.receipt_id = rc.id AND l.type = 'reversal'
                              WHERE rc.request_id = r.id)),
           CASE p_sort
             WHEN 'recent' THEN (extract(epoch FROM coalesce(m.last_visit_at, m.joined_at)) * 1000000)::bigint
             WHEN 'joined' THEN (extract(epoch FROM m.joined_at) * 1000000)::bigint
             ELSE m.purchase_count::bigint
           END
    FROM unnest(v_page) WITH ORDINALITY AS pg(id, ord)
    JOIN public.memberships m ON m.id = pg.id
    JOIN public.customer_profiles p ON p.user_id = m.user_id
    ORDER BY pg.ord;
END;
$function$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.shop_customer_segment_counts(p_now timestamp with time zone, p_month_start timestamp with time zone)
 RETURNS TABLE(all_members bigint, lapsed bigint, close_to_reward bigint, top_spenders bigint, new_this_month bigint, top_as_of timestamp with time zone)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
 SET plan_cache_mode TO 'force_custom_plan'
AS $function$
DECLARE
  v_shop uuid := public.app_read_shop_id();
  v_breaks timestamptz[];
  v_sizes integer[];
  v_top uuid[];
  v_as_of timestamptz;
BEGIN
  IF v_shop IS NULL THEN
    RAISE EXCEPTION 'shop_customer_segment_counts: not on this shop''s team' USING ERRCODE = '42501';
  END IF;
  IF p_now IS NULL OR p_month_start IS NULL OR p_month_start > p_now THEN
    RAISE EXCEPTION 'shop_customer_segment_counts: invalid arguments' USING ERRCODE = '22023';
  END IF;
  SELECT s.breaks, s.sizes INTO v_breaks, v_sizes FROM public.shop_ingot_steps(v_shop) s;
  SELECT t.ids, t.as_of INTO v_top, v_as_of FROM public.shop_top_set(v_shop, p_now) t;
  RETURN QUERY
    WITH base AS (
      -- Erased members through a hash anti-join on the tiny partial index (one probe per row, not a subplan).
      SELECT m.left_at IS NULL AND e.user_id IS NULL AS active,
             coalesce(m.last_visit_at, m.joined_at) AS recent_at, m.joined_at, m.progress_gold,
             v_sizes[width_bucket(coalesce(m.ingot_started_at, m.joined_at), v_breaks) + 1] AS ingot_size
      FROM public.memberships m
      LEFT JOIN public.customer_profiles e ON e.user_id = m.user_id AND e.erased_at IS NOT NULL
      WHERE m.shop_id = v_shop
    )
    SELECT count(*),
           count(*) FILTER (WHERE b.active AND b.recent_at <= p_now - interval '720 hours'),
           count(*) FILTER (WHERE b.active AND b.progress_gold * 4 >= 3 * b.ingot_size),
           -- The snapshot's members still active now (the same rule as the directory's top segment).
           (SELECT count(*) FROM unnest(v_top) AS t(id)
            JOIN public.memberships m ON m.id = t.id AND m.shop_id = v_shop AND m.left_at IS NULL
            WHERE NOT EXISTS (SELECT 1 FROM public.customer_profiles e
                              WHERE e.user_id = m.user_id AND e.erased_at IS NOT NULL)),
           count(*) FILTER (WHERE b.active AND b.joined_at >= p_month_start),
           v_as_of
    FROM base b;
END;
$function$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.shop_member_cards(p_user_ids uuid[])
 RETURNS TABLE(user_id uuid, full_name text, member_id text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
BEGIN
  IF cardinality(p_user_ids) > 100 THEN
    RAISE EXCEPTION 'shop_member_cards: at most 100 ids per call' USING ERRCODE = '22023';
  END IF;
  RETURN QUERY
    SELECT p.user_id, p.full_name, p.member_id
    FROM public.customer_profiles p
    WHERE (SELECT public.app_read_shop_id()) IS NOT NULL
      AND p.user_id = ANY (p_user_ids)
      AND EXISTS (SELECT 1 FROM public.memberships m
                  WHERE m.user_id = p.user_id AND m.shop_id = (SELECT public.app_read_shop_id()));
END;
$function$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.shop_repeat_visitors(p_from timestamp with time zone, p_to timestamp with time zone)
 RETURNS TABLE(day text, visitors integer, returning_visitors integer)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
 SET plan_cache_mode TO 'force_custom_plan'
AS $function$
#variable_conflict use_column
DECLARE
  v_shop uuid := public.app_read_shop_id();
BEGIN
  IF v_shop IS NULL THEN
    RAISE EXCEPTION 'shop_repeat_visitors: not on this shop''s team' USING ERRCODE = '42501';
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_to <= p_from OR p_to - p_from > interval '92 days' THEN
    RAISE EXCEPTION 'shop_repeat_visitors: invalid arguments' USING ERRCODE = '22023';
  END IF;
  RETURN QUERY
  WITH d AS (
    SELECT e.membership_id, to_char(e.created_at AT TIME ZONE 'Europe/London', 'YYYY-MM-DD') AS d_day,
           count(*) AS n, min(e.created_at) AS first_at
      FROM public.ledger_entries e
     WHERE e.shop_id = v_shop AND e.type = 'earn' AND e.created_at >= p_from AND e.created_at < p_to
     GROUP BY 1, 2
  ), m AS (
    SELECT d.membership_id, min(d.first_at) AS first_in_range, sum(d.n) AS n_range,
           EXISTS (SELECT 1 FROM public.ledger_entries p
                    WHERE p.membership_id = d.membership_id AND p.shop_id = v_shop
                      AND p.type = 'earn' AND p.created_at < p_from) AS prior
      FROM d GROUP BY d.membership_id
  )
  SELECT d.d_day, count(*)::integer,
         (count(*) FILTER (WHERE m.prior OR d.n > 1 OR d.first_at > m.first_in_range))::integer
    FROM d JOIN m ON m.membership_id = d.membership_id
   GROUP BY d.d_day
  UNION ALL
  SELECT NULL::text, count(*)::integer, (count(*) FILTER (WHERE m.prior OR m.n_range > 1))::integer FROM m;
END;
$function$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.shop_team()
 RETURNS TABLE(staff_id uuid, user_id uuid, name text, email text, role text, active boolean, per_award_limit integer, can_reveal_phone boolean, joined_at timestamp with time zone)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
BEGIN
  IF public.app_shop_role() IS DISTINCT FROM 'owner' AND public.app_viewas_shop_id() IS NULL THEN
    RAISE EXCEPTION 'shop_team: owners only' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN QUERY
    SELECT s.id, s.user_id, u.name, lower(u.email), s.role::text, s.active, s.per_award_limit, s.can_reveal_phone,
           s.created_at
      FROM public.shop_staff s JOIN public.users u ON u.id = s.user_id
     WHERE s.shop_id = public.app_read_shop_id()
     ORDER BY s.active DESC, (s.role = 'owner') DESC, lower(u.name), s.id
     LIMIT 500;
END;
$function$;--> statement-breakpoint
