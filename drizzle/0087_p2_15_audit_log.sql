-- P2-15 step C: the audit log (plan docs/phases/P2-15-plan.md §3; SECURITY §12; security design check 4 Dec 2026,
-- binding, in the P2-15 brief). The walls, in the database:
-- * MEDIUM 1, read wall: full audit rows (meta included) are read by the web role only for an active admin owner
--   (`audit_logs_owner_read` replaces 0077's `audit_logs_admin`, which let every active admin read every row).
--   Support's customer history moves to admin_customer_audit(p_user): NOLOGIN owner moz_audit_customer, column
--   grants without meta, the account's own `user` rows only, newest 20, for an admin owner or support.
-- * LOW 5: audit_actor_names(uuid[]) gives the Audit log its actor names, admin owner only, at most 50 ids a call.
-- * The Audit log pages by (at, id) newest first: audit_logs_at_idx on the partitioned parent (cascades to every
--   partition, present and future).
-- The worker (BYPASSRLS), the DSAR export, retention and partition definers read as before.
-- contract: drops only the 0077 SELECT policy `audit_logs_admin` (any active admin read every row), replaced in this
-- transaction by the owner-only policy; the one app read that relied on it (the customer page's history) now calls
-- admin_customer_audit, shipped in the same release.
SET lock_timeout = '5s';--> statement-breakpoint
-- partitioned-index: audit_logs — Postgres refuses CREATE INDEX CONCURRENTLY on a partitioned table; the table is small before launch (DECISIONS "P2-15 audit log").
CREATE INDEX "audit_logs_at_idx" ON "audit_logs" USING btree ("at","id");--> statement-breakpoint

-- ── 1. Read wall (MEDIUM 1).
DROP POLICY audit_logs_admin ON audit_logs;--> statement-breakpoint
CREATE POLICY audit_logs_owner_read ON audit_logs AS PERMISSIVE FOR SELECT TO moz_app
  USING ((SELECT app_admin_role()) = 'owner');--> statement-breakpoint

-- ── 2. The customer page's history definer. NOLOGIN; only the migrator is a member; the boot check refuses to start
--    while it can log in (src/server/boot.ts). Explicit FORCE-RLS policy below, no BYPASSRLS.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'moz_audit_customer') THEN
    CREATE ROLE moz_audit_customer NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  END IF;
END;
$$;--> statement-breakpoint
GRANT moz_audit_customer TO CURRENT_USER;--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO moz_audit_customer;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.app_admin_role() TO moz_audit_customer;--> statement-breakpoint
GRANT SELECT (action, actor_role, at, entity, entity_id) ON audit_logs TO moz_audit_customer;--> statement-breakpoint
CREATE POLICY audit_logs_audit_customer ON audit_logs AS PERMISSIVE FOR SELECT TO moz_audit_customer
  USING (entity = 'user');--> statement-breakpoint

-- One account's last 20 audit rows (action, who by role, when; never meta), for the roles the customer page allows.
CREATE OR REPLACE FUNCTION public.admin_customer_audit(p_user uuid)
RETURNS TABLE (action text, actor_role text, at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF public.app_admin_role() IS NULL OR public.app_admin_role() NOT IN ('owner', 'support') THEN
    RAISE EXCEPTION 'admin_customer_audit: admin owners and support only' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_user IS NULL THEN
    RETURN;
  END IF;
  RETURN QUERY
    SELECT l.action, l.actor_role, l.at
      FROM public.audit_logs l
     WHERE l.entity = 'user' AND l.entity_id = p_user::text
     ORDER BY l.at DESC
     LIMIT 20;
END;
$$;--> statement-breakpoint

-- ── 3. Actor names for the Audit log (LOW 5): admin owner only, at most 50 ids; an erased account has no name.
CREATE OR REPLACE FUNCTION public.audit_actor_names(p_ids uuid[])
RETURNS TABLE (user_id uuid, name text, erased boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF public.app_admin_role() IS DISTINCT FROM 'owner' THEN
    RAISE EXCEPTION 'audit_actor_names: admin owners only' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF coalesce(cardinality(p_ids), 0) > 50 THEN
    RAISE EXCEPTION 'audit_actor_names: at most 50 ids, got %', cardinality(p_ids)
      USING ERRCODE = 'program_limit_exceeded';
  END IF;
  RETURN QUERY
    SELECT u.id, CASE WHEN u.erased_at IS NULL THEN u.name END, u.erased_at IS NOT NULL
      FROM public.users u
     WHERE u.id = ANY (coalesce(p_ids, '{}'::uuid[]));
END;
$$;--> statement-breakpoint

GRANT CREATE ON SCHEMA public TO moz_audit_customer;--> statement-breakpoint
ALTER FUNCTION public.admin_customer_audit(uuid) OWNER TO moz_audit_customer;--> statement-breakpoint
REVOKE CREATE ON SCHEMA public FROM moz_audit_customer;--> statement-breakpoint
GRANT CREATE ON SCHEMA public TO moz_admin_team;--> statement-breakpoint
ALTER FUNCTION public.audit_actor_names(uuid[]) OWNER TO moz_admin_team;--> statement-breakpoint
REVOKE CREATE ON SCHEMA public FROM moz_admin_team;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.admin_customer_audit(uuid) FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.audit_actor_names(uuid[]) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.admin_customer_audit(uuid) TO moz_app;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.audit_actor_names(uuid[]) TO moz_app;
