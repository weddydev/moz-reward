-- P5-07 step C (SECURITY §12, §15; plan docs/plans/p5-07.md rows 8–9; design check HIGH-1, HIGH-2, MED-6; CARRIED
-- C-300): the hourly audit export's batch table, its watermark and chain anchors, and the retention drop that waits
-- for them.
-- * audit_export_batches: one row per hourly object in the write-once audit bucket. Append-only (UPDATE, DELETE and
--   TRUNCATE refused) and contiguous (seq n+1 starts at seq n's to_at, with its last_hash and chain), RLS forced; the
--   worker appends and reads, the audit partitions' owner reads (the drop check below). Nobody else.
-- * HIGH-1: the export never passes the start of the oldest open transaction, read from pg_stat_activity; the worker
--   needs pg_read_all_stats to see other roles' sessions. Granted here when the migrator may (local, CI) and by
--   infra/postgres/bootstrap.sql on staging and production (moz_owner can't grant a predefined role).
-- * C-300: drop_exported_audit_partitions(p_max) drops a month past 2 years only once the export watermark has reached
--   its upper bound and the month's row count equals the rows its batches exported; otherwise it drops nothing from
--   that month on and reports why (the retention job alerts). drop_expired_audit_partitions keeps its signature (an
--   older worker during a rolling deploy) and now goes through the same checks.
-- contract: none needed (a new table with its own grants, policies and triggers; the drop definer gains checks, its
-- signature unchanged; a read policy for the partitions' owner on audit_logs).
SET lock_timeout = '5s';--> statement-breakpoint
CREATE TABLE "audit_export_batches" (
	"seq" bigint PRIMARY KEY NOT NULL,
	"chain_id" uuid NOT NULL,
	"from_at" timestamp with time zone NOT NULL,
	"to_at" timestamp with time zone NOT NULL,
	"row_count" integer NOT NULL,
	"prev_hash" text NOT NULL,
	"last_hash" text NOT NULL,
	"object_key" text NOT NULL,
	"object_sha256" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "audit_export_batches_objectKey_unique" UNIQUE("object_key"),
	CONSTRAINT "audit_export_batches_seq" CHECK ("audit_export_batches"."seq" >= 1),
	CONSTRAINT "audit_export_batches_count" CHECK ("audit_export_batches"."row_count" >= 0),
	CONSTRAINT "audit_export_batches_hour" CHECK ("audit_export_batches"."to_at" = "audit_export_batches"."from_at" + interval '1 hour'),
	CONSTRAINT "audit_export_batches_hashes" CHECK ("audit_export_batches"."prev_hash" ~ '^[0-9a-f]{64}$' AND "audit_export_batches"."last_hash" ~ '^[0-9a-f]{64}$' AND "audit_export_batches"."object_sha256" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
CREATE INDEX "audit_export_batches_range_idx" ON "audit_export_batches" USING btree ("from_at","to_at");--> statement-breakpoint

-- ── grants and RLS ──────────────────────────────────────────────────────────────────────────────────────────
REVOKE ALL ON audit_export_batches FROM PUBLIC, moz_app, moz_auth, moz_worker;--> statement-breakpoint
GRANT SELECT, INSERT ON audit_export_batches TO moz_worker;--> statement-breakpoint
GRANT SELECT ON audit_export_batches TO moz_partitions;--> statement-breakpoint
ALTER TABLE audit_export_batches ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE audit_export_batches FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY audit_export_batches_worker_read ON audit_export_batches AS PERMISSIVE FOR SELECT TO moz_worker
  USING (true);--> statement-breakpoint
CREATE POLICY audit_export_batches_worker_append ON audit_export_batches AS PERMISSIVE FOR INSERT TO moz_worker
  WITH CHECK (true);--> statement-breakpoint
CREATE POLICY audit_export_batches_partitions_read ON audit_export_batches AS PERMISSIVE FOR SELECT
  TO moz_partitions USING (true);--> statement-breakpoint

-- Append-only, like audit_logs (SECURITY §12).
CREATE TRIGGER audit_export_batches_append_only BEFORE UPDATE OR DELETE ON audit_export_batches
  FOR EACH ROW EXECUTE FUNCTION public.reject_mutation();--> statement-breakpoint
CREATE TRIGGER audit_export_batches_no_truncate BEFORE TRUNCATE ON audit_export_batches
  FOR EACH STATEMENT EXECUTE FUNCTION public.reject_mutation();--> statement-breakpoint

-- Contiguous: the first batch starts the chain from the genesis hash; every later one continues the newest exactly
-- (same chain, next seq, from its to_at, from its last hash) and covers one whole UTC hour. Two exports racing for
-- the same seq: the primary key refuses the second.
CREATE OR REPLACE FUNCTION public.audit_export_batches_chain() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  prev record;
BEGIN
  IF date_trunc('hour', NEW.from_at AT TIME ZONE 'UTC') <> (NEW.from_at AT TIME ZONE 'UTC') THEN
    RAISE EXCEPTION 'audit_export_batches: a batch starts on a whole UTC hour' USING ERRCODE = 'check_violation';
  END IF;
  SELECT b.seq, b.chain_id, b.to_at, b.last_hash INTO prev
    FROM public.audit_export_batches b ORDER BY b.seq DESC LIMIT 1;
  IF NOT FOUND THEN
    IF NEW.seq <> 1 OR NEW.prev_hash <> repeat('0', 64) THEN
      RAISE EXCEPTION 'audit_export_batches: the first batch is seq 1 from the genesis hash'
        USING ERRCODE = 'check_violation';
    END IF;
  ELSIF NEW.seq <> prev.seq + 1 OR NEW.chain_id <> prev.chain_id OR NEW.from_at <> prev.to_at
     OR NEW.prev_hash <> prev.last_hash THEN
    RAISE EXCEPTION 'audit_export_batches: batch % does not continue batch %', NEW.seq, prev.seq
      USING ERRCODE = 'check_violation';
  END IF;
  NEW.created_at := now();
  RETURN NEW;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.audit_export_batches_chain() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER audit_export_batches_chain BEFORE INSERT ON audit_export_batches
  FOR EACH ROW EXECUTE FUNCTION public.audit_export_batches_chain();--> statement-breakpoint

-- HIGH-1: the worker reads every session's transaction start (pg_stat_activity) for the export bound.
DO $$
BEGIN
  IF (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) THEN
    EXECUTE 'GRANT pg_read_all_stats TO moz_worker';
  END IF;
END;
$$;--> statement-breakpoint

-- C-300: the retention drop counts a month's rows through the parent. Partitions have RLS forced with no policy and
-- audit_logs' policies name only moz_app and moz_auth, so its owner (the definer below) would count 0 rows.
CREATE POLICY audit_logs_partitions_count ON audit_logs AS PERMISSIVE FOR SELECT TO moz_partitions
  USING (true);--> statement-breakpoint

-- contract: as 0077, the only DROP TABLE below drops audit months past their 2-year retention (COMPLIANCE §2.6), now
-- only once they are exported (C-300); never a table the code still reads.
-- The months past 2 years (found through pg_inherits and their bounds, never by name; whole calendar months only;
-- never a DEFAULT partition), oldest first, at most p_max. A month goes only when (1) the export watermark (the
-- newest batch's to_at) is at or past its upper bound and (2) its row count equals the sum of the row counts of the
-- batches inside it (a row that reached it after its hour was exported, or one removed, stops the drop: HIGH-1).
-- The first month that fails stops the run (later months can't pass either) and is reported:
-- {"dropped": n, "refused": [{"month": "YYYY-MM", "reason": "not_exported" | "count_mismatch", "rows": r,
-- "exported": e}]}.
CREATE OR REPLACE FUNCTION public.drop_exported_audit_partitions(p_max integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
SET lock_timeout = '5s'
SET "TimeZone" = 'UTC'
AS $$
DECLARE
  floor_at timestamptz := date_trunc('month', now() - interval '24 months');
  watermark timestamptz;
  r record;
  n bigint;
  exported bigint;
  dropped integer := 0;
  refused jsonb := '[]'::jsonb;
BEGIN
  IF p_max IS NULL OR p_max < 1 OR p_max > 24 THEN
    RAISE EXCEPTION 'drop_exported_audit_partitions: max must be 1..24, got %', p_max;
  END IF;
  SELECT b.to_at INTO watermark FROM public.audit_export_batches b ORDER BY b.seq DESC LIMIT 1;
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
    SELECT count(*) INTO n FROM public.audit_logs a WHERE a.at >= r.lower_at AND a.at < r.upper_at;
    SELECT coalesce(sum(b.row_count), 0) INTO exported FROM public.audit_export_batches b
     WHERE b.from_at >= r.lower_at AND b.to_at <= r.upper_at;
    IF watermark IS NULL OR watermark < r.upper_at THEN
      refused := refused || jsonb_build_object('month', to_char(r.lower_at, 'YYYY-MM'), 'reason', 'not_exported',
                                               'rows', n, 'exported', exported);
      EXIT;
    END IF;
    IF n <> exported THEN
      refused := refused || jsonb_build_object('month', to_char(r.lower_at, 'YYYY-MM'), 'reason', 'count_mismatch',
                                               'rows', n, 'exported', exported);
      EXIT;
    END IF;
    EXECUTE format('DROP TABLE %s', r.part);
    dropped := dropped + 1;
  END LOOP;
  RETURN jsonb_build_object('dropped', dropped, 'refused', refused);
END;
$$;--> statement-breakpoint
GRANT CREATE ON SCHEMA public TO moz_partitions;--> statement-breakpoint
ALTER FUNCTION public.drop_exported_audit_partitions(integer) OWNER TO moz_partitions;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.drop_exported_audit_partitions(integer) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.drop_exported_audit_partitions(integer) TO moz_worker;--> statement-breakpoint

-- The 0077 name, kept for an older worker during a rolling deploy: the same checked drop, its count only.
CREATE OR REPLACE FUNCTION public.drop_expired_audit_partitions(p_max integer) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  RETURN (public.drop_exported_audit_partitions(p_max) ->> 'dropped')::integer;
END;
$$;
