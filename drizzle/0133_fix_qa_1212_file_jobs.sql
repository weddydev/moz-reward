-- fix-qa-1212 group 1 (plan docs/plans/fix-qa-1212.md "Group 1 design" + "Security design check" M1–M4, S3–S5): the
-- file screens (kit, tag batches, invoices, credit notes, receipts, offer banners) learn that a file's job has failed
-- for good, so they stop spinning and offer Try again. The worker already stamps outbox.failed_at when it dead-letters
-- a job; moz_app may only INSERT into outbox, so one definer answers "which of these refs' newest job failed?".
-- 1. outbox_file_ref(): the one reference of an allowlisted file job (a kit's is `<shop>:<kind>`), NULL for any other
--    job. IMMUTABLE: the definer and the partial index (drizzle/concurrent/0133_outbox_file_ref_idx.sql) share it.
-- 2. moz_file_state: NOLOGIN NOBYPASSRLS owner of the definer, column SELECT on outbox, a SELECT policy limited to the
--    allowlisted rows (outbox has FORCE RLS, 0009).
-- 3. file_jobs_failed(job, refs[] ≤ 20): the refs whose newest row has failed_at set and isn't being retried from
--    the System page (S1: failed_jobs `retrying`, matched by job_id = outbox id); a boolean per ref, never the
--    error text. Scope and role checked inside (customer/shop/admin with a user; per-job roles); a kit is always the
--    caller's own shop (app_shop_id(), NULL unless a real shop scope). The callers pass only refs they have already
--    read under their own scope (src/server/services/file-jobs.ts).
-- contract: none needed (new role, functions, grant and policy only; the index is built CONCURRENTLY afterwards).
CREATE OR REPLACE FUNCTION public.outbox_file_ref(p_queue text, p_job text, p_payload jsonb, p_shop uuid)
RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT CASE
    WHEN p_queue = 'pdf' AND p_job = 'kit' AND p_shop IS NOT NULL
      THEN p_shop::text || ':' || (p_payload -> 'data' ->> 'kind')
    WHEN p_queue = 'pdf' AND p_job = 'tag-batch' THEN p_payload -> 'data' ->> 'batchId'
    WHEN p_queue = 'pdf' AND p_job = 'invoice' THEN p_payload -> 'data' ->> 'invoiceId'
    WHEN p_queue = 'pdf' AND p_job = 'credit-note' THEN p_payload -> 'data' ->> 'creditNoteId'
    WHEN p_queue = 'pdf' AND p_job = 'receipt' THEN p_payload -> 'data' ->> 'receiptId'
    WHEN p_queue = 'images' AND p_job = 'offer-banner' THEN p_payload -> 'data' ->> 'uploadId'
  END
$$;--> statement-breakpoint

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'moz_file_state') THEN
    CREATE ROLE moz_file_state NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  END IF;
END;
$$;--> statement-breakpoint
GRANT moz_file_state TO CURRENT_USER;--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO moz_file_state;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.app_user_id() TO moz_file_state;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.app_scope() TO moz_file_state;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.app_shop_id() TO moz_file_state;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.app_shop_role() TO moz_file_state;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.app_admin_role() TO moz_file_state;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.outbox_file_ref(text, text, jsonb, uuid) TO moz_file_state;--> statement-breakpoint
GRANT SELECT (id, queue, job_name, payload, created_at, failed_at, scope_shop_id) ON outbox TO moz_file_state;--> statement-breakpoint
-- S1: a dead letter an admin owner is retrying (System page) is not "failed" (failed_jobs has no RLS, 0009).
GRANT SELECT (queue, job_id, status) ON failed_jobs TO moz_file_state;--> statement-breakpoint
CREATE POLICY outbox_file_state ON outbox AS PERMISSIVE FOR SELECT TO moz_file_state
  USING (public.outbox_file_ref(queue, job_name, payload, scope_shop_id) IS NOT NULL);--> statement-breakpoint

CREATE OR REPLACE FUNCTION public.file_jobs_failed(p_job text, p_refs text[])
RETURNS SETOF text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_queue text;
  v_name text;
  v_scope text := public.app_scope();
  v_shop_role text := public.app_shop_role();
  v_admin_role text := public.app_admin_role();
BEGIN
  CASE p_job
    WHEN 'pdf/kit' THEN
      v_queue := 'pdf'; v_name := 'kit';
      IF public.app_shop_id() IS NULL OR v_shop_role IS DISTINCT FROM 'owner' AND v_shop_role IS DISTINCT FROM 'staff' THEN
        RETURN;
      END IF;
    WHEN 'pdf/tag-batch' THEN
      v_queue := 'pdf'; v_name := 'tag-batch';
      IF v_admin_role IS NULL OR v_admin_role NOT IN ('owner', 'support') THEN RETURN; END IF;
    WHEN 'pdf/invoice', 'pdf/credit-note' THEN
      v_queue := 'pdf'; v_name := split_part(p_job, '/', 2);
      IF NOT (coalesce(v_admin_role IN ('owner', 'finance'), false) OR v_shop_role IS NOT DISTINCT FROM 'owner') THEN
        RETURN;
      END IF;
    WHEN 'pdf/receipt' THEN
      v_queue := 'pdf'; v_name := 'receipt';
      IF NOT (v_scope = 'customer' OR v_shop_role IN ('owner', 'staff')) THEN RETURN; END IF;
    WHEN 'images/offer-banner' THEN
      v_queue := 'images'; v_name := 'offer-banner';
      IF v_shop_role IS NULL OR v_shop_role NOT IN ('owner', 'staff') THEN RETURN; END IF;
    ELSE
      RAISE EXCEPTION 'file_jobs_failed: unknown job' USING ERRCODE = '22023';
  END CASE;
  IF public.app_user_id() IS NULL OR v_scope IS NULL OR v_scope NOT IN ('customer', 'shop', 'admin') THEN
    RETURN;
  END IF;
  IF p_refs IS NULL OR cardinality(p_refs) = 0 THEN RETURN; END IF;
  IF cardinality(p_refs) > 20 THEN
    RAISE EXCEPTION 'file_jobs_failed: at most 20 refs' USING ERRCODE = '22023';
  END IF;
  RETURN QUERY
    SELECT r.ref
    FROM (SELECT DISTINCT x AS ref FROM unnest(p_refs) AS x WHERE x IS NOT NULL) AS r
    CROSS JOIN LATERAL (
      SELECT o.id, o.failed_at
      FROM outbox o
      WHERE o.queue = v_queue
        AND o.job_name = v_name
        AND public.outbox_file_ref(o.queue, o.job_name, o.payload, o.scope_shop_id)
            = CASE WHEN p_job = 'pdf/kit' THEN public.app_shop_id()::text || ':' || r.ref ELSE r.ref END
      ORDER BY o.created_at DESC NULLS LAST, o.id DESC NULLS LAST
      LIMIT 1
    ) AS newest
    WHERE newest.failed_at IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM failed_jobs fj
                      WHERE fj.queue = v_queue AND fj.job_id = newest.id::text AND fj.status = 'retrying');
END;
$$;--> statement-breakpoint
GRANT CREATE ON SCHEMA public TO moz_file_state;--> statement-breakpoint
ALTER FUNCTION public.file_jobs_failed(text, text[]) OWNER TO moz_file_state;--> statement-breakpoint
REVOKE CREATE ON SCHEMA public FROM moz_file_state;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.file_jobs_failed(text, text[]) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.file_jobs_failed(text, text[]) TO moz_app;
