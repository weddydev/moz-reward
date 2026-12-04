-- P2-13 step F2: `audit_logs` becomes range-partitioned by month on `at` (ARCHITECTURE §4, ENGINEERING §4: large
-- append-only tables are partitioned monthly and retention drops whole partitions; plan docs/phases/P2-13-plan.md
-- §7 [1]). Drizzle does not model partitioning, so the generated PK change is replaced by this hand-written
-- conversion; the primary key now includes the partition key, as Postgres requires: (id, at).
-- One transaction (Drizzle applies the file in one) with lock_timeout: rename the old table, create the partitioned
-- parent owned by moz_partitions, partitions from the oldest row's month to three months ahead, copy, prove the
-- counts match, drop the old table, then indexes, grants, RLS, policies and the append-only triggers. Exactly as
-- 0027 for notifications: each partition has ALL revoked from PUBLIC and the app roles and RLS enabled + forced
-- with no policy, so rows are reachable only through the parent's grants and policies.
SET lock_timeout = '5s';--> statement-breakpoint
LOCK TABLE audit_logs IN ACCESS EXCLUSIVE MODE;--> statement-breakpoint
-- contract: audit_logs is rebuilt as a partitioned table in this one transaction; the old table is renamed, every row is copied (counts checked below) and only then dropped, and the code reads the new table under the same name.
ALTER TABLE audit_logs RENAME TO audit_logs_unpartitioned;--> statement-breakpoint
-- The migration role owns the old table and RLS is forced on it; moz_owner has no BYPASSRLS, so without this the
-- copy would read no rows on staging and production.
ALTER TABLE audit_logs_unpartitioned NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE audit_logs_unpartitioned DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "audit_logs" (
	"id" uuid NOT NULL,
	"actor_id" uuid,
	"actor_role" text NOT NULL,
	"action" text NOT NULL,
	"entity" text NOT NULL,
	"entity_id" text,
	"meta" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"ip_hash" text,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "audit_logs_id_at_pk" PRIMARY KEY("id","at")
) PARTITION BY RANGE ("at");
--> statement-breakpoint
-- moz_partitions owns the parent (only the owner may attach or drop a partition) and keeps CREATE on public (0027;
-- granted again for the owner change, KI-120).
GRANT CREATE ON SCHEMA public TO moz_partitions;--> statement-breakpoint
ALTER TABLE audit_logs OWNER TO moz_partitions;--> statement-breakpoint

-- Monthly partitions, created ahead: the daily `partitions-ensure` job keeps 3 months ahead and the health monitor
-- alerts below 2. No DEFAULT partition: a missing month fails every audited action, so the alert gives the lead
-- time. SECURITY DEFINER because only the parent's owner may attach a partition; no table-name input, bounded
-- input, names built from dates only, pinned search_path and time zone, EXECUTE for moz_worker alone. A statement
-- TRUNCATE trigger is not cloned to partitions (the row trigger is), so each partition gets its own.
CREATE OR REPLACE FUNCTION public.ensure_audit_partitions(p_months integer) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
SET lock_timeout = '5s'
SET "TimeZone" = 'UTC'
AS $$
DECLARE
  first_month date := date_trunc('month', now())::date;
  m date;
  part text;
  created integer := 0;
BEGIN
  IF p_months IS NULL OR p_months < 1 OR p_months > 12 THEN
    RAISE EXCEPTION 'ensure_audit_partitions: months must be 1..12, got %', p_months;
  END IF;
  FOR i IN 0..p_months LOOP
    m := (first_month + make_interval(months => i))::date;
    part := 'audit_logs_' || to_char(m, 'YYYYMM');
    IF to_regclass('public.' || quote_ident(part)) IS NULL THEN
      EXECUTE format(
        'CREATE TABLE IF NOT EXISTS public.%I PARTITION OF public.audit_logs FOR VALUES FROM (%L) TO (%L)',
        part,
        (m::text || ' 00:00:00+00'),
        ((m + interval '1 month')::date::text || ' 00:00:00+00')
      );
      EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, moz_app, moz_auth, moz_worker', part);
      EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', part);
      EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', part);
      EXECUTE format(
        'CREATE TRIGGER audit_logs_no_truncate BEFORE TRUNCATE ON public.%I FOR EACH STATEMENT EXECUTE FUNCTION public.reject_mutation()',
        part
      );
      created := created + 1;
    END IF;
  END LOOP;
  RETURN created;
END;
$$;--> statement-breakpoint
ALTER FUNCTION public.ensure_audit_partitions(integer) OWNER TO moz_partitions;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.ensure_audit_partitions(integer) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.ensure_audit_partitions(integer) TO moz_worker;--> statement-breakpoint
SELECT public.ensure_audit_partitions(3);--> statement-breakpoint

-- Months that already hold rows (before this month, or any stray future row past the three ahead): the same
-- partition, made once here by the migration role (a member of moz_partitions) and handed to moz_partitions so
-- the retention drop (below) can remove it.
DO $$
DECLARE
  lo date;
  hi date;
  m date;
  part text;
BEGIN
  SELECT date_trunc('month', min(at) AT TIME ZONE 'UTC')::date, date_trunc('month', max(at) AT TIME ZONE 'UTC')::date
    INTO lo, hi FROM public.audit_logs_unpartitioned;
  IF lo IS NULL THEN
    RETURN;
  END IF;
  m := lo;
  WHILE m <= hi LOOP
    part := 'audit_logs_' || to_char(m, 'YYYYMM');
    IF to_regclass('public.' || quote_ident(part)) IS NULL THEN
      EXECUTE format(
        'CREATE TABLE public.%I PARTITION OF public.audit_logs FOR VALUES FROM (%L) TO (%L)',
        part,
        (m::text || ' 00:00:00+00'),
        ((m + interval '1 month')::date::text || ' 00:00:00+00')
      );
      EXECUTE format('ALTER TABLE public.%I OWNER TO moz_partitions', part);
      EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, moz_app, moz_auth, moz_worker', part);
      EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', part);
      EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', part);
      EXECUTE format(
        'CREATE TRIGGER audit_logs_no_truncate BEFORE TRUNCATE ON public.%I FOR EACH STATEMENT EXECUTE FUNCTION public.reject_mutation()',
        part
      );
    END IF;
    m := (m + interval '1 month')::date;
  END LOOP;
END;
$$;--> statement-breakpoint

-- Copy every row, then prove nothing was lost before the old table goes.
INSERT INTO audit_logs (id, actor_id, actor_role, action, entity, entity_id, meta, ip_hash, at)
  SELECT id, actor_id, actor_role, action, entity, entity_id, meta, ip_hash, at FROM audit_logs_unpartitioned;--> statement-breakpoint
DO $$
DECLARE
  old_n bigint;
  new_n bigint;
BEGIN
  SELECT count(*) INTO old_n FROM public.audit_logs_unpartitioned;
  SELECT count(*) INTO new_n FROM public.audit_logs;
  IF old_n <> new_n THEN
    RAISE EXCEPTION 'audit_logs partitioning: copied % of % rows', new_n, old_n;
  END IF;
END;
$$;--> statement-breakpoint
-- contract: the old, unpartitioned audit table; every row was copied into the partitioned audit_logs above (count checked).
DROP TABLE audit_logs_unpartitioned;--> statement-breakpoint

CREATE INDEX "audit_logs_actor_idx" ON "audit_logs" USING btree ("actor_id","at");--> statement-breakpoint
CREATE INDEX "audit_logs_entity_idx" ON "audit_logs" USING btree ("entity","entity_id");--> statement-breakpoint
CREATE INDEX "audit_logs_action_idx" ON "audit_logs" USING btree ("action","at");--> statement-breakpoint

-- Parent privileges as before (0003, 0009): the web, auth and worker roles append; the web role and the worker
-- read; nobody updates, deletes or truncates.
REVOKE ALL ON audit_logs FROM PUBLIC, moz_app, moz_auth, moz_worker;--> statement-breakpoint
GRANT SELECT, INSERT ON audit_logs TO moz_app, moz_worker;--> statement-breakpoint
GRANT INSERT ON audit_logs TO moz_auth;--> statement-breakpoint

ALTER TABLE audit_logs ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE audit_logs FORCE ROW LEVEL SECURITY;--> statement-breakpoint
-- The policies of 0009 / 0010, unchanged: the web role appends as itself only, the auth role appends, admins read.
CREATE POLICY audit_logs_admin ON audit_logs AS PERMISSIVE FOR SELECT TO moz_app USING ((SELECT app_is_admin()));--> statement-breakpoint
CREATE POLICY audit_logs_app_append ON audit_logs AS PERMISSIVE FOR INSERT TO moz_app
  WITH CHECK ((SELECT app_scope()) IS NOT NULL AND actor_id IS NOT DISTINCT FROM (SELECT app_user_id()));--> statement-breakpoint
CREATE POLICY audit_logs_auth_append ON audit_logs AS PERMISSIVE FOR INSERT TO moz_auth WITH CHECK (true);--> statement-breakpoint

-- Append-only (SECURITY §12): the row trigger on the parent is cloned to every partition, present and future; the
-- statement TRUNCATE trigger is not, so the parent has one and each partition its own (above).
CREATE TRIGGER audit_logs_append_only BEFORE UPDATE OR DELETE ON audit_logs
  FOR EACH ROW EXECUTE FUNCTION public.reject_mutation();--> statement-breakpoint
CREATE TRIGGER audit_logs_no_truncate BEFORE TRUNCATE ON audit_logs
  FOR EACH STATEMENT EXECUTE FUNCTION public.reject_mutation();--> statement-breakpoint

-- contract: the only DROP TABLE in the definer below drops audit months past their 2-year retention (COMPLIANCE §2.6; data removal by design), never a table the code still reads.
-- Retention (plan §7 [19], [13]): whole audit months past 2 years, found through pg_inherits and their bounds
-- (never by name), only a whole calendar month whose upper bound is on or before the first of the month 24 months
-- ago, never a DEFAULT partition, at most p_max per call. Same shape as drop_expired_notifications_partitions
-- (0076). No partition reaches 24 months before Nov 2028; before then P5-07 makes it wait for the hourly export
-- watermark and keep an anchor hash (CARRIED).
CREATE OR REPLACE FUNCTION public.drop_expired_audit_partitions(p_max integer) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
SET lock_timeout = '5s'
SET "TimeZone" = 'UTC'
AS $$
DECLARE
  floor_at timestamptz := date_trunc('month', now() - interval '24 months');
  r record;
  dropped integer := 0;
BEGIN
  IF p_max IS NULL OR p_max < 1 OR p_max > 24 THEN
    RAISE EXCEPTION 'drop_expired_audit_partitions: max must be 1..24, got %', p_max;
  END IF;
  FOR r IN
    SELECT b.part, b.lower_at, b.upper_at FROM (
      SELECT c.oid::regclass AS part,
             (regexp_match(pg_get_expr(c.relpartbound, c.oid), '^FOR VALUES FROM \(''([^'']+)''\) TO \(''([^'']+)''\)$'))[1]::timestamptz AS lower_at,
             (regexp_match(pg_get_expr(c.relpartbound, c.oid), '^FOR VALUES FROM \(''([^'']+)''\) TO \(''([^'']+)''\)$'))[2]::timestamptz AS upper_at
        FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid
       WHERE i.inhparent = 'public.audit_logs'::regclass
    ) b
    WHERE b.upper_at IS NOT NULL AND b.upper_at <= floor_at
      AND b.lower_at = date_trunc('month', b.lower_at) AND b.upper_at = b.lower_at + interval '1 month'
    ORDER BY b.upper_at
    LIMIT p_max
  LOOP
    EXECUTE format('DROP TABLE %s', r.part);
    dropped := dropped + 1;
  END LOOP;
  RETURN dropped;
END;
$$;--> statement-breakpoint
ALTER FUNCTION public.drop_expired_audit_partitions(integer) OWNER TO moz_partitions;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.drop_expired_audit_partitions(integer) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.drop_expired_audit_partitions(integer) TO moz_worker;
