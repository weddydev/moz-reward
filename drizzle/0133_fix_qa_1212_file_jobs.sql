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
