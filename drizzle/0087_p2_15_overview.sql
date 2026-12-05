-- P2-15 step E (plan docs/phases/P2-15-plan.md §5–6; security design check 4 Dec 2026, LOW 1 and LOW 2):
-- * The platform award cap (C-97): content_settings 'award_cap' is refused unless award_cap() (0029) would use it,
--   so a bad write can never silently fall back to the default. 0029's RESTRICTIVE policies already keep the key to
--   the admin owner; the service adds the step-up `award-cap` and the audit row.
-- * The admin Overview (screen 19): admin_overview() returns aggregates only, never rows. NOLOGIN owner
--   moz_admin_overview holds column grants on the columns it counts and no personal column (no names, emails,
--   phones, member postcodes; a shop's postcode leaves only as its area), plus one SELECT policy per table it
--   touches (the tables keep FORCE RLS). Sections a role may not see come back NULL (LOW 2): plans expiring for the
--   admin owner and finance; data requests and recoveries for the owner and support; failed jobs and integrity
--   issues for the owner. The ledger's created_at index is drizzle/concurrent/0087_ledger_entries_created_idx.sql.
SET lock_timeout = '5s';--> statement-breakpoint
-- ── Award cap: the database's own wall against a value award_cap() would ignore.
CREATE OR REPLACE FUNCTION public.content_settings_award_cap_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v jsonb := NEW.value;
BEGIN
  -- award_cap()'s rule exactly (0029); nested so each cast runs only after its pattern matched.
  IF v IS NOT NULL AND jsonb_typeof(v) = 'object'
     AND jsonb_typeof(v->'pence') = 'number' AND jsonb_typeof(v->'gold') = 'number'
     AND (v->>'pence') ~ '^[0-9]{1,8}$' AND (v->>'gold') ~ '^[0-9]{1,6}$' THEN
    IF (v->>'pence')::integer BETWEEN 100 AND 10000000 AND (v->>'gold')::integer BETWEEN 1 AND 100000 THEN
      RETURN NEW;
    END IF;
  END IF;
  RAISE EXCEPTION 'award_cap must be {"pence": 100..10000000, "gold": 1..100000}'
    USING ERRCODE = 'check_violation', CONSTRAINT = 'content_settings_award_cap_valid';
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.content_settings_award_cap_guard() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER content_settings_award_cap_valid
  BEFORE INSERT OR UPDATE OF key, value ON content_settings
  FOR EACH ROW WHEN (NEW.key = 'award_cap')
  EXECUTE FUNCTION public.content_settings_award_cap_guard();--> statement-breakpoint
-- ── The Overview definer's owner. NOLOGIN; only the migrator is a member; the boot check refuses to start while it
-- can log in.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'moz_admin_overview') THEN
    CREATE ROLE moz_admin_overview NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  END IF;
END;
$$;--> statement-breakpoint
GRANT moz_admin_overview TO CURRENT_USER;--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO moz_admin_overview;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.app_admin_role() TO moz_admin_overview;--> statement-breakpoint
GRANT SELECT (id, status, postcode) ON shops TO moz_admin_overview;--> statement-breakpoint
GRANT SELECT (id, erased_at) ON users TO moz_admin_overview;--> statement-breakpoint
GRANT SELECT (user_id) ON customer_profiles TO moz_admin_overview;--> statement-breakpoint
GRANT SELECT (type, points, created_at) ON ledger_entries TO moz_admin_overview;--> statement-breakpoint
GRANT SELECT (status) ON applications TO moz_admin_overview;--> statement-breakpoint
GRANT SELECT (shop_id, expires_on) ON plans TO moz_admin_overview;--> statement-breakpoint
GRANT SELECT (status, due_at) ON data_requests TO moz_admin_overview;--> statement-breakpoint
GRANT SELECT (status, new_email_confirmed_at) ON account_recoveries TO moz_admin_overview;--> statement-breakpoint
GRANT SELECT (resolved_at) ON integrity_issues TO moz_admin_overview;--> statement-breakpoint
GRANT SELECT (status) ON failed_jobs TO moz_admin_overview;--> statement-breakpoint
-- One read policy per table (failed_jobs has no RLS, 0009). Only an active admin's call gets rows.
CREATE POLICY shops_admin_overview ON shops AS PERMISSIVE FOR SELECT TO moz_admin_overview
  USING ((SELECT public.app_admin_role()) IS NOT NULL);--> statement-breakpoint
CREATE POLICY users_admin_overview ON users AS PERMISSIVE FOR SELECT TO moz_admin_overview
  USING ((SELECT public.app_admin_role()) IS NOT NULL);--> statement-breakpoint
CREATE POLICY customer_profiles_admin_overview ON customer_profiles AS PERMISSIVE FOR SELECT TO moz_admin_overview
  USING ((SELECT public.app_admin_role()) IS NOT NULL);--> statement-breakpoint
CREATE POLICY ledger_entries_admin_overview ON ledger_entries AS PERMISSIVE FOR SELECT TO moz_admin_overview
  USING ((SELECT public.app_admin_role()) IS NOT NULL);--> statement-breakpoint
CREATE POLICY applications_admin_overview ON applications AS PERMISSIVE FOR SELECT TO moz_admin_overview
  USING ((SELECT public.app_admin_role()) IS NOT NULL);--> statement-breakpoint
CREATE POLICY plans_admin_overview ON plans AS PERMISSIVE FOR SELECT TO moz_admin_overview
  USING ((SELECT public.app_admin_role()) IS NOT NULL);--> statement-breakpoint
CREATE POLICY data_requests_admin_overview ON data_requests AS PERMISSIVE FOR SELECT TO moz_admin_overview
  USING ((SELECT public.app_admin_role()) IS NOT NULL);--> statement-breakpoint
CREATE POLICY account_recoveries_admin_overview ON account_recoveries AS PERMISSIVE FOR SELECT TO moz_admin_overview
  USING ((SELECT public.app_admin_role()) IS NOT NULL);--> statement-breakpoint
CREATE POLICY integrity_issues_admin_overview ON integrity_issues AS PERMISSIVE FOR SELECT TO moz_admin_overview
  USING ((SELECT public.app_admin_role()) IS NOT NULL);--> statement-breakpoint
-- The Overview's numbers for the calling admin's role, as one jsonb (UK days, Europe/London):
--   kpis: shops active (active, expiring, grace) / restricted / suspended, members (customer accounts not erased),
--         visits (earn rows) and gold issued (earn, bonuses, reversals) since 00:00 UK six days ago, applications
--         waiting;
--   activity: visits per UK day for the 30 days ending today (oldest first, zero-filled);
--   regions: active shops by postcode area, the top 10 and the rest as `other` (no postcode counts as other);
--   plansExpiring (owner, finance): monthly plans of live shops ending today … today + 14;
--   dataRequestsDue / dataRequestsOverdue (owner, support): pending requests due within 7 days / already past due;
--   recoveriesWaiting (owner, support): confirmed recoveries awaiting the second admin;
--   failedJobs / integrityOpen (owner): dead letters still failed, open integrity issues.
-- Any other role's sections are NULL. Not an admin: insufficient_privilege.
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
      SELECT count(*) FROM public.integrity_issues i WHERE i.resolved_at IS NULL) END);
END;
$$;--> statement-breakpoint
GRANT CREATE ON SCHEMA public TO moz_admin_overview;--> statement-breakpoint
ALTER FUNCTION public.admin_overview() OWNER TO moz_admin_overview;--> statement-breakpoint
REVOKE CREATE ON SCHEMA public FROM moz_admin_overview;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.admin_overview() FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.admin_overview() TO moz_app;
