-- P2-13 step C: data requests (DSAR export and deletion; PRODUCT §16–17, COMPLIANCE §2.7; plan
-- docs/phases/P2-13-plan.md §5, security design check 3 Dec).
-- 1. data_requests: one open request per (user, kind) (partial unique index: a second request returns the first);
--    due one calendar month after it was made, set here by the guard (UTC; `dataRequestDueAt` mirrors it).
-- 2. moz_app: an admin owner/support reads every request and opens one in their own name (source 'admin'); a
--    customer reads their own and opens their own export (source 'self'; a self-service deletion request is P5-01's).
--    Nothing else: no UPDATE or DELETE; SELECT by column grant (no file key, link hash or requester). Status, file,
--    link and download columns belong to the worker (guard), so the web can never mark a request done.
-- 3. dsar_take_download: SECURITY DEFINER owned by the NOLOGIN moz_data_request (KI-66). It hands out the file key of
--    a ready export to the emailed link's token hash (any scope: a blocked customer keeps the right of access) or
--    to the signed-in customer it belongs to, at most 5 times in all and within 7 days of it being ready (the
--    link: also before its own expiry); each take counts one download in the same statement. Two more read the
--    export's identity rows for the worker, which holds no grant on accounts, passkeys or sessions.
-- contract: none needed (new types, table, role and function).
SET lock_timeout = '5s';--> statement-breakpoint
CREATE TYPE "public"."data_request_kind" AS ENUM('export', 'deletion');--> statement-breakpoint
CREATE TYPE "public"."data_request_source" AS ENUM('admin', 'self', 'retention');--> statement-breakpoint
CREATE TYPE "public"."data_request_status" AS ENUM('pending', 'ready', 'completed', 'failed', 'cancelled');--> statement-breakpoint
CREATE TABLE "data_requests" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"kind" "data_request_kind" NOT NULL,
	"source" "data_request_source" NOT NULL,
	"requested_by" uuid,
	"requested_at" timestamp with time zone DEFAULT now() NOT NULL,
	"due_at" timestamp with time zone NOT NULL,
	"status" "data_request_status" DEFAULT 'pending' NOT NULL,
	"finished_at" timestamp with time zone,
	"file_key" text,
	"link_token_hash" text,
	"link_expires_at" timestamp with time zone,
	"download_count" integer DEFAULT 0 NOT NULL,
	"swept_at" timestamp with time zone,
	"failure" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "data_requests_requester" CHECK (("data_requests"."source" = 'retention') = ("data_requests"."requested_by" IS NULL)),
	CONSTRAINT "data_requests_retention_deletes" CHECK ("data_requests"."source" <> 'retention' OR "data_requests"."kind" = 'deletion'),
	CONSTRAINT "data_requests_failure_code" CHECK ("data_requests"."failure" IS NULL OR "data_requests"."failure" ~ '^[a-z_]{1,40}$'),
	CONSTRAINT "data_requests_downloads" CHECK ("data_requests"."download_count" BETWEEN 0 AND 5),
	CONSTRAINT "data_requests_link_together" CHECK (("data_requests"."link_token_hash" IS NULL) = ("data_requests"."link_expires_at" IS NULL)
        AND ("data_requests"."link_token_hash" IS NULL OR "data_requests"."link_token_hash" ~ '^[0-9a-f]{64}$')),
	CONSTRAINT "data_requests_deletion_no_file" CHECK ("data_requests"."kind" = 'export' OR ("data_requests"."file_key" IS NULL AND "data_requests"."link_token_hash" IS NULL
        AND "data_requests"."download_count" = 0 AND "data_requests"."status" IN ('pending', 'completed', 'cancelled'))),
	CONSTRAINT "data_requests_shape" CHECK (CASE "data_requests"."status"
        WHEN 'pending' THEN "data_requests"."finished_at" IS NULL AND "data_requests"."file_key" IS NULL AND "data_requests"."failure" IS NULL
          AND "data_requests"."link_token_hash" IS NULL AND "data_requests"."swept_at" IS NULL
        WHEN 'ready' THEN "data_requests"."finished_at" IS NOT NULL AND "data_requests"."failure" IS NULL
          AND ("data_requests"."file_key" IS NULL) = ("data_requests"."swept_at" IS NOT NULL)
        WHEN 'failed' THEN "data_requests"."finished_at" IS NOT NULL AND "data_requests"."failure" IS NOT NULL AND "data_requests"."file_key" IS NULL
        ELSE "data_requests"."finished_at" IS NOT NULL AND "data_requests"."failure" IS NULL AND "data_requests"."file_key" IS NULL END)
);
--> statement-breakpoint
ALTER TABLE "data_requests" ADD CONSTRAINT "data_requests_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "data_requests_one_open_uq" ON "data_requests" USING btree ("user_id","kind") WHERE "data_requests"."status" = 'pending';--> statement-breakpoint
CREATE INDEX "data_requests_open_due_idx" ON "data_requests" USING btree ("due_at") WHERE "data_requests"."status" = 'pending';--> statement-breakpoint
CREATE INDEX "data_requests_user_idx" ON "data_requests" USING btree ("user_id","requested_at");--> statement-breakpoint
CREATE INDEX "data_requests_sweep_idx" ON "data_requests" USING btree ("finished_at") WHERE "data_requests"."file_key" IS NOT NULL;
--> statement-breakpoint

-- ── 2. privileges, RLS, guard ───────────────────────────────────────────────────────────
REVOKE ALL ON data_requests FROM PUBLIC, moz_auth;--> statement-breakpoint
REVOKE SELECT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON data_requests FROM moz_app;--> statement-breakpoint
REVOKE DELETE, TRUNCATE, REFERENCES, TRIGGER ON data_requests FROM moz_worker;--> statement-breakpoint
GRANT INSERT ON data_requests TO moz_app;--> statement-breakpoint
-- The web reads the state, never the file's key, the link's hash or who asked (security review 3 Dec, L4).
GRANT SELECT (id, user_id, kind, source, requested_at, due_at, status, finished_at, link_expires_at, download_count,
              swept_at, failure, created_at, updated_at)
  ON data_requests TO moz_app;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON data_requests TO moz_worker;--> statement-breakpoint
ALTER TABLE data_requests ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE data_requests FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY data_requests_admin_read ON data_requests AS PERMISSIVE FOR SELECT TO moz_app
  USING ((SELECT app_admin_role()) IN ('owner', 'support'));--> statement-breakpoint
CREATE POLICY data_requests_own_read ON data_requests AS PERMISSIVE FOR SELECT TO moz_app
  USING ((SELECT app_scope()) = 'customer' AND user_id = (SELECT app_user_id()));--> statement-breakpoint
CREATE POLICY data_requests_admin_open ON data_requests AS PERMISSIVE FOR INSERT TO moz_app
  WITH CHECK ((SELECT app_admin_role()) IN ('owner', 'support') AND source = 'admin'
              AND requested_by = (SELECT app_user_id()) AND user_id <> (SELECT app_user_id()));--> statement-breakpoint
CREATE POLICY data_requests_own_open ON data_requests AS PERMISSIVE FOR INSERT TO moz_app
  WITH CHECK ((SELECT app_scope()) = 'customer' AND source = 'self' AND kind = 'export'
              AND user_id = (SELECT app_user_id()) AND requested_by = (SELECT app_user_id()));--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.data_requests_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    -- The due date is the rule's, never the caller's: one calendar month later in UTC (31 Jan → 28/29 Feb).
    NEW.due_at := ((NEW.requested_at AT TIME ZONE 'UTC') + interval '1 month') AT TIME ZONE 'UTC';
    IF current_user = 'moz_app' AND (
         NEW.status <> 'pending' OR NEW.requested_at <> now() OR NEW.finished_at IS NOT NULL
         OR NEW.file_key IS NOT NULL OR NEW.link_token_hash IS NOT NULL OR NEW.link_expires_at IS NOT NULL
         OR NEW.download_count <> 0 OR NEW.swept_at IS NOT NULL OR NEW.failure IS NOT NULL
         OR NEW.created_at <> now() OR NEW.updated_at <> now()) THEN
      RAISE EXCEPTION 'data_requests: a request may not set server-owned columns'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
  END IF;
  -- Who asked, about whom, what and when never change; neither does a finished request's outcome.
  IF NEW.id <> OLD.id OR NEW.user_id <> OLD.user_id OR NEW.kind <> OLD.kind OR NEW.source <> OLD.source
     OR NEW.requested_by IS DISTINCT FROM OLD.requested_by OR NEW.requested_at <> OLD.requested_at
     OR NEW.due_at <> OLD.due_at OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'data_requests: a request''s identity is fixed' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF OLD.status <> 'pending' AND (NEW.status <> OLD.status
       OR NEW.finished_at IS DISTINCT FROM OLD.finished_at
       OR (NEW.file_key IS NOT NULL AND NEW.file_key IS DISTINCT FROM OLD.file_key)) THEN
    RAISE EXCEPTION 'data_requests: a finished request only loses its file, gets a new link or counts a download'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- The emailed link (minted by the mail job, so a retried mail gets a fresh one) never outlives the file's week.
  IF NEW.link_expires_at IS NOT NULL AND NEW.link_expires_at > NEW.finished_at + interval '7 days' THEN
    RAISE EXCEPTION 'data_requests: the link ends with the file, 7 days after it was ready'
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.download_count < OLD.download_count THEN
    RAISE EXCEPTION 'data_requests: downloads only count up' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.data_requests_guard() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER data_requests_guard BEFORE INSERT OR UPDATE ON data_requests
  FOR EACH ROW EXECUTE FUNCTION public.data_requests_guard();--> statement-breakpoint
CREATE TRIGGER data_requests_set_updated_at BEFORE UPDATE ON data_requests
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
--> statement-breakpoint

-- ── 3. the download definer ─────────────────────────────────────────────────────────────
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'moz_data_request') THEN
    CREATE ROLE moz_data_request NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  END IF;
END;
$$;--> statement-breakpoint
GRANT moz_data_request TO CURRENT_USER;--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO moz_data_request;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.app_scope() TO moz_data_request;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.app_user_id() TO moz_data_request;--> statement-breakpoint
GRANT SELECT (id, user_id, kind, status, finished_at, file_key, link_token_hash, link_expires_at, download_count)
  ON data_requests TO moz_data_request;--> statement-breakpoint
GRANT UPDATE (download_count) ON data_requests TO moz_data_request;--> statement-breakpoint
CREATE POLICY data_requests_take_read ON data_requests AS PERMISSIVE FOR SELECT TO moz_data_request
  USING (true);--> statement-breakpoint
-- USING (true): the definer names the one row (id + token hash or owner) and counts within the limit; the column
-- grant limits the change to download_count, the guard keeps it counting up.
CREATE POLICY data_requests_take_count ON data_requests AS PERMISSIVE FOR UPDATE TO moz_data_request
  USING (true) WITH CHECK (true);--> statement-breakpoint

-- The file key and owner of a ready export, counting one download; no row when the request is unknown, not a ready
-- export, its file is gone, its link has expired, its downloads are used up, or the caller may not have it
-- (p_token_hash given: it must match; null: the signed-in customer it belongs to).
CREATE OR REPLACE FUNCTION public.dsar_take_download(p_request uuid, p_token_hash text)
RETURNS TABLE (user_id uuid, file_key text, downloads integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  me uuid := public.app_user_id();
BEGIN
  IF p_token_hash IS NULL AND (public.app_scope() IS DISTINCT FROM 'customer' OR me IS NULL) THEN
    RETURN;
  END IF;
  RETURN QUERY
    UPDATE public.data_requests d SET download_count = d.download_count + 1
     WHERE d.id = p_request
       AND d.kind = 'export' AND d.status = 'ready' AND d.file_key IS NOT NULL
       AND d.finished_at > now() - interval '7 days' AND d.download_count < 5
       AND (CASE WHEN p_token_hash IS NULL THEN d.user_id = me
                 ELSE d.link_token_hash = p_token_hash AND d.link_expires_at > now() END)
    RETURNING d.user_id, d.file_key, d.download_count;
END;
$$;--> statement-breakpoint
-- The export's identity rows (the worker holds no grant on accounts, passkeys or sessions, P1-12 / KI-111): the
-- sign-in methods (provider or passkey name, never a token, password, key or credential id) and the devices (when,
-- until, IP, user agent; never the session token) of the one user the worker names. EXECUTE for moz_worker only.
GRANT SELECT (user_id, provider_id, created_at) ON accounts TO moz_data_request;--> statement-breakpoint
GRANT SELECT (user_id, name, device_type, backed_up, created_at) ON passkeys TO moz_data_request;--> statement-breakpoint
GRANT SELECT (user_id, created_at, expires_at, ip_address, user_agent) ON sessions TO moz_data_request;--> statement-breakpoint
CREATE POLICY accounts_dsar_read ON accounts AS PERMISSIVE FOR SELECT TO moz_data_request USING (true);--> statement-breakpoint
CREATE POLICY passkeys_dsar_read ON passkeys AS PERMISSIVE FOR SELECT TO moz_data_request USING (true);--> statement-breakpoint
CREATE POLICY sessions_dsar_read ON sessions AS PERMISSIVE FOR SELECT TO moz_data_request USING (true);--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.dsar_sign_in_methods(p_user uuid)
RETURNS TABLE (method text, name text, device_type text, backed_up boolean, created_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT a.provider_id, NULL::text, NULL::text, NULL::boolean, a.created_at
    FROM public.accounts a WHERE a.user_id = p_user
  UNION ALL
  SELECT 'passkey', k.name, k.device_type, k.backed_up, k.created_at
    FROM public.passkeys k WHERE k.user_id = p_user
  ORDER BY 5;
$$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.dsar_devices(p_user uuid)
RETURNS TABLE (signed_in_at timestamptz, expires_at timestamptz, ip_address text, user_agent text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT s.created_at, s.expires_at, s.ip_address, s.user_agent
    FROM public.sessions s WHERE s.user_id = p_user ORDER BY s.created_at;
$$;--> statement-breakpoint
GRANT CREATE ON SCHEMA public TO moz_data_request;--> statement-breakpoint
ALTER FUNCTION public.dsar_take_download(uuid, text) OWNER TO moz_data_request;--> statement-breakpoint
ALTER FUNCTION public.dsar_sign_in_methods(uuid) OWNER TO moz_data_request;--> statement-breakpoint
ALTER FUNCTION public.dsar_devices(uuid) OWNER TO moz_data_request;--> statement-breakpoint
REVOKE CREATE ON SCHEMA public FROM moz_data_request;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.dsar_take_download(uuid, text) FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.dsar_sign_in_methods(uuid) FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.dsar_devices(uuid) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.dsar_take_download(uuid, text) TO moz_app;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.dsar_sign_in_methods(uuid) TO moz_worker;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.dsar_devices(uuid) TO moz_worker;
