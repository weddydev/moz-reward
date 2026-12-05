-- P2-15 step D: the System page's failed jobs (plan docs/phases/P2-15-plan.md §4; security design check 4 Dec 2026,
-- MEDIUM 6, binding in the P2-15 brief). failed_jobs stays global (no RLS, no moz_app grant: 0009); an admin owner
-- reaches it only through two definers owned by the new NOLOGIN moz_ops_admin, which holds column grants only:
-- * failed_jobs_page(before_at, before_id, limit ≤ 50): newest first by (failed_at, id), the error cut to 300 chars
--   (re-redacted by the app), `erased` instead of the payload.
-- * failed_job_request(id, action): retry only from `failed` (retry_count + 1, retrying_since), refused when an
--   erasure replaced the payload; discard only from `failed`. The caller writes its audit row and the worker's
--   outbox row in the same transaction; the worker acts only on a `retrying` row whose retry_count matches (M6).
SET lock_timeout = '5s';--> statement-breakpoint
CREATE TYPE "public"."failed_job_status" AS ENUM('failed', 'retrying', 'succeeded', 'discarded');--> statement-breakpoint
ALTER TABLE "failed_jobs" ADD COLUMN "status" "failed_job_status" DEFAULT 'failed' NOT NULL;--> statement-breakpoint
ALTER TABLE "failed_jobs" ADD COLUMN "retry_count" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "failed_jobs" ADD COLUMN "retrying_since" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "failed_jobs" ADD COLUMN "resolved_by" uuid;--> statement-breakpoint
ALTER TABLE "failed_jobs" ADD COLUMN "resolution_note" text;--> statement-breakpoint

-- ── The definers' owner. NOLOGIN; only the migrator is a member; the boot check refuses to start while it can log in.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'moz_ops_admin') THEN
    CREATE ROLE moz_ops_admin NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  END IF;
END;
$$;--> statement-breakpoint
GRANT moz_ops_admin TO CURRENT_USER;--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO moz_ops_admin;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.app_admin_role() TO moz_ops_admin;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.app_user_id() TO moz_ops_admin;--> statement-breakpoint
GRANT SELECT (id, queue, job_name, job_id, payload, error, attempts, failed_at, status, retry_count, resolution_note)
  ON failed_jobs TO moz_ops_admin;--> statement-breakpoint
GRANT UPDATE (status, retry_count, retrying_since, resolved_at, resolved_by, resolution_note, updated_at)
  ON failed_jobs TO moz_ops_admin;--> statement-breakpoint

-- One page of dead letters for the System page, admin owner only.
CREATE OR REPLACE FUNCTION public.failed_jobs_page(p_before_at timestamptz, p_before_id uuid, p_limit integer)
RETURNS TABLE (id uuid, queue text, job_name text, job_id text, attempts integer, retry_count integer,
               failed_at timestamptz, status text, error text, erased boolean, resolution_note text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF public.app_admin_role() IS DISTINCT FROM 'owner' THEN
    RAISE EXCEPTION 'failed_jobs_page: admin owners only' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN QUERY
    SELECT f.id, f.queue, f.job_name, f.job_id, f.attempts, f.retry_count, f.failed_at, f.status::text,
           left(f.error, 300), f.payload = '{"redacted":"erasure"}'::jsonb, f.resolution_note
      FROM public.failed_jobs f
     WHERE p_before_at IS NULL OR p_before_id IS NULL OR (f.failed_at, f.id) < (p_before_at, p_before_id)
     ORDER BY f.failed_at DESC, f.id DESC
     LIMIT least(greatest(coalesce(p_limit, 50), 1), 50);
END;
$$;--> statement-breakpoint

-- An admin owner's retry or discard of one dead letter. Outcome `ok` (the row changed), `not_found`, `erased` (retry
-- of a payload an erasure replaced) or `not_failed` (the row is retrying, succeeded or discarded: `status` says which).
CREATE OR REPLACE FUNCTION public.failed_job_request(p_id uuid, p_action text)
RETURNS TABLE (outcome text, status text, retry_count integer, queue text, job_name text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  r record;
BEGIN
  IF public.app_admin_role() IS DISTINCT FROM 'owner' THEN
    RAISE EXCEPTION 'failed_job_request: admin owners only' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_action IS NULL OR p_action NOT IN ('retry', 'discard') THEN
    RAISE EXCEPTION 'failed_job_request: unknown action' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  SELECT f.id, f.status, f.retry_count, f.queue, f.job_name, f.payload = '{"redacted":"erasure"}'::jsonb AS erased
    INTO r FROM public.failed_jobs f WHERE f.id = p_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::text, NULL::integer, NULL::text, NULL::text;
    RETURN;
  END IF;
  IF r.status <> 'failed' THEN
    RETURN QUERY SELECT 'not_failed'::text, r.status::text, r.retry_count, r.queue, r.job_name;
    RETURN;
  END IF;
  IF p_action = 'retry' THEN
    IF r.erased THEN
      RETURN QUERY SELECT 'erased'::text, r.status::text, r.retry_count, r.queue, r.job_name;
      RETURN;
    END IF;
    UPDATE public.failed_jobs f
       SET status = 'retrying', retry_count = f.retry_count + 1, retrying_since = now(), resolution_note = NULL,
           resolved_by = public.app_user_id()
     WHERE f.id = p_id;
    RETURN QUERY SELECT 'ok'::text, 'retrying'::text, r.retry_count + 1, r.queue, r.job_name;
    RETURN;
  END IF;
  UPDATE public.failed_jobs f
     SET status = 'discarded', resolved_at = now(), resolved_by = public.app_user_id(), retrying_since = NULL
   WHERE f.id = p_id;
  RETURN QUERY SELECT 'ok'::text, 'discarded'::text, r.retry_count, r.queue, r.job_name;
END;
$$;--> statement-breakpoint

GRANT CREATE ON SCHEMA public TO moz_ops_admin;--> statement-breakpoint
ALTER FUNCTION public.failed_jobs_page(timestamptz, uuid, integer) OWNER TO moz_ops_admin;--> statement-breakpoint
ALTER FUNCTION public.failed_job_request(uuid, text) OWNER TO moz_ops_admin;--> statement-breakpoint
REVOKE CREATE ON SCHEMA public FROM moz_ops_admin;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.failed_jobs_page(timestamptz, uuid, integer) FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.failed_job_request(uuid, text) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.failed_jobs_page(timestamptz, uuid, integer) TO moz_app;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.failed_job_request(uuid, text) TO moz_app;
