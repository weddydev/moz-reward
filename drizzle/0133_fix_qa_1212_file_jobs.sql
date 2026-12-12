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
-- 4. nfc_tag_batches_guard: a failed batch may also be taken over at once (M6, below).
-- 5. failed_jobs_like / failed_jobs_discard_like: the System page's bulk discard of file jobs (M7, below).
-- contract: none needed (new role, functions, grant and policy, a replaced guard function; the index is built
-- CONCURRENTLY afterwards).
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
--> statement-breakpoint
-- 4. M6 (tag batches): a batch whose newest `pdf:tag-batch` job failed for good may be taken over at once, not only
--    after 10 minutes. The guard asks the same definer (owner/support only; the batch's own id), so the database
--    wall and the service agree; every other rule of 0112's guard is unchanged.
CREATE OR REPLACE FUNCTION public.nfc_tag_batches_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF OLD.status = 'generating' AND NEW.status = 'generating' THEN
    IF NEW.created_by IS NOT NULL AND NEW.created_by = public.app_user_id()
       AND NEW.shop_ids = OLD.shop_ids AND NEW.tags_per_shop = OLD.tags_per_shop
       AND NEW.sheet_key IS NULL AND NEW.ready_at IS NULL AND NEW.created_at = OLD.created_at
       AND (OLD.updated_at <= now() - interval '10 minutes'
            OR EXISTS (SELECT 1 FROM public.file_jobs_failed('pdf/tag-batch', ARRAY[OLD.id::text]))) THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'nfc_tag_batches: only an admin regenerating a batch stuck for 10 minutes (or failed) may take it over'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT (OLD.status = 'generating' AND NEW.status = 'ready' AND NEW.ready_at = now()
          AND NEW.sheet_key = 'tag-sheets/' || NEW.id::text || '.pdf') THEN
    RAISE EXCEPTION 'nfc_tag_batches: a batch only moves from generating to ready, with its sheet'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.nfc_tag_batches_guard() FROM PUBLIC;
--> statement-breakpoint
-- 5. M7 bulk discard (System page "Discard all like this", admin owner): both owned by 0088's moz_ops_admin, which
--    already has the column grants they use. File jobs only (never erasure, DSAR or recovery jobs). The example
--    row names (queue, job_name, error); matched exactly, `failed` only, at most 500.
--    failed_jobs_like(example): how many rows a discard would take now, the time of that count and a short hash of
--    the error (for the audit row; never the text).
--    failed_jobs_discard_like(example, shown_at, max): discards at most `max` of them that failed at or before
--    shown_at (the step-up is bound to example, count and shown_at), SKIP LOCKED; returns each row's id and
--    retry count, so the service writes one replay-safe worker row per job.
CREATE OR REPLACE FUNCTION public.failed_job_is_file_job(p_queue text, p_job text)
RETURNS boolean LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT (p_queue, p_job) IN (('pdf', 'kit'), ('pdf', 'tag-batch'), ('pdf', 'invoice'), ('pdf', 'credit-note'),
                              ('pdf', 'receipt'), ('images', 'offer-banner'), ('exports', 'customer-list'))
$$;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.failed_job_is_file_job(text, text) TO moz_ops_admin;--> statement-breakpoint

CREATE OR REPLACE FUNCTION public.failed_jobs_like(p_example uuid)
RETURNS TABLE (queue text, job_name text, matching integer, shown_at timestamptz, error_hash text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  ex record;
BEGIN
  IF public.app_admin_role() IS DISTINCT FROM 'owner' THEN
    RAISE EXCEPTION 'failed_jobs_like: admin owners only' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT f.queue, f.job_name, f.error INTO ex FROM public.failed_jobs f WHERE f.id = p_example;
  IF NOT FOUND OR NOT public.failed_job_is_file_job(ex.queue, ex.job_name) THEN
    RETURN;
  END IF;
  RETURN QUERY
    SELECT ex.queue::text, ex.job_name::text,
           (SELECT count(*)::integer FROM (
              SELECT 1 FROM public.failed_jobs f
              WHERE f.queue = ex.queue AND f.job_name = ex.job_name AND f.error IS NOT DISTINCT FROM ex.error
                AND f.status = 'failed'
              LIMIT 500) AS capped),
           now(),
           left(encode(sha256(convert_to(coalesce(ex.error, ''), 'UTF8')), 'hex'), 16);
END;
$$;--> statement-breakpoint

CREATE OR REPLACE FUNCTION public.failed_jobs_discard_like(p_example uuid, p_shown_at timestamptz, p_max integer)
RETURNS TABLE (id uuid, retry_count integer)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  ex record;
BEGIN
  IF public.app_admin_role() IS DISTINCT FROM 'owner' THEN
    RAISE EXCEPTION 'failed_jobs_discard_like: admin owners only' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_shown_at IS NULL OR p_shown_at > now() OR p_max IS NULL OR p_max < 1 OR p_max > 500 THEN
    RAISE EXCEPTION 'failed_jobs_discard_like: bad bounds' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  SELECT f.queue, f.job_name, f.error INTO ex FROM public.failed_jobs f WHERE f.id = p_example;
  IF NOT FOUND OR NOT public.failed_job_is_file_job(ex.queue, ex.job_name) THEN
    RETURN;
  END IF;
  RETURN QUERY
    UPDATE public.failed_jobs f
       SET status = 'discarded', resolved_at = now(), resolved_by = public.app_user_id(), retrying_since = NULL
     WHERE f.id IN (
       SELECT c.id FROM public.failed_jobs c
       WHERE c.queue = ex.queue AND c.job_name = ex.job_name AND c.error IS NOT DISTINCT FROM ex.error
         AND c.status = 'failed' AND c.failed_at <= p_shown_at
       ORDER BY c.failed_at, c.id
       LIMIT p_max
       FOR UPDATE SKIP LOCKED)
    RETURNING f.id, f.retry_count;
END;
$$;--> statement-breakpoint
GRANT CREATE ON SCHEMA public TO moz_ops_admin;--> statement-breakpoint
ALTER FUNCTION public.failed_jobs_like(uuid) OWNER TO moz_ops_admin;--> statement-breakpoint
ALTER FUNCTION public.failed_jobs_discard_like(uuid, timestamptz, integer) OWNER TO moz_ops_admin;--> statement-breakpoint
REVOKE CREATE ON SCHEMA public FROM moz_ops_admin;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.failed_jobs_like(uuid) FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.failed_jobs_discard_like(uuid, timestamptz, integer) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.failed_jobs_like(uuid) TO moz_app;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.failed_jobs_discard_like(uuid, timestamptz, integer) TO moz_app;
