-- P5-01 step B (PRODUCT §17, COMPLIANCE §2; plan docs/plans/p5-01.md §2, security design check 14 Dec, numbers in
-- brackets): a customer starts their own deletion. customer_deletion_start(p_request) takes only the new request's
-- id (made by the server, never sent by the client [10]) and acts only on the signed-in customer (app_user_id() in
-- customer scope; anything else → 42501). In one transaction:
-- 1. The users row FOR UPDATE (the same first lock as customer_erase, so the two serialise), then each owner seat's
--    advisory lock in shop_id order, as customer_erase takes them [9]. Refusals change nothing, in this order:
--    `forbidden` (no account, blocked or erased: such an account has no session, so only a race gets here),
--    `admin` (any admin_members row), `sole_owner` (the only active owner of a shop that isn't closed: "transfer or
--    close first"), `team` (any other active seat in a shop that isn't closed, or a password: a password means a
--    business account, as accountKind in src/server/auth/device-signal.ts decides) [1]. A closed shop's seats don't
--    count (customer_erase keeps a closed shop's last owner and deletes the rest).
-- 2. The deletion request (source 'self', requested_by = the customer) ON CONFLICT DO NOTHING on the one-open
--    index; when one was open already (two tabs, or an admin's), that one is used: `pending`, steps 3–4 still run [9].
-- 3. Every session goes (push subscriptions cascade, 0099).
-- 4. Live redemption and claim codes voided (`erased`), open point requests cancelled, a pending export cancelled, a
--    ready export's link ended [11]. Ledger, audit and everything else wait for the erase job.
-- The caller (src/server/services/account-deletion.ts) writes the `exports:customer-erase` outbox row and the audit
-- row in the same transaction. data_requests_own_open (0072) still lets a customer insert `export` only: the
-- deletion row comes from this definer alone.
-- Owner: the new NOLOGIN role moz_deletion_start (KI-66 pattern) [2]: column grants only, and every policy is the
-- customer's own rows (user_id = app_user_id(); memberships, shops and codes by subquery), never USING (true).
-- users gets UPDATE (id) with WITH CHECK (false), as 0085 gives moz_rls: enough to lock the row, never to change it.
-- shop_lock_other_owners (0042, owned by moz_invite) runs as its owner and locks the other owners' seats.
-- Sign-in (moz_auth, before any session exists) reads whether the account has a pending self-service deletion
-- [4]: accountSignInBlock answers `deleting` and the session-create hook refuses. Four columns, those rows only.
-- contract: none needed (a new role, new policies for it and a new function; nothing existing changes).
SET lock_timeout = '5s';--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'moz_deletion_start') THEN
    CREATE ROLE moz_deletion_start NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  END IF;
END;
$$;--> statement-breakpoint
GRANT moz_deletion_start TO CURRENT_USER;--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO moz_deletion_start;--> statement-breakpoint

GRANT SELECT (id, blocked_at, erased_at), UPDATE (id) ON users TO moz_deletion_start;--> statement-breakpoint
CREATE POLICY users_deletion_start_read ON users AS PERMISSIVE FOR SELECT TO moz_deletion_start
  USING (id = public.app_user_id());--> statement-breakpoint
CREATE POLICY users_deletion_start_lock ON users AS PERMISSIVE FOR UPDATE TO moz_deletion_start
  USING (id = public.app_user_id()) WITH CHECK (false);--> statement-breakpoint
GRANT SELECT (user_id) ON admin_members TO moz_deletion_start;--> statement-breakpoint
CREATE POLICY admin_members_deletion_start ON admin_members AS PERMISSIVE FOR SELECT TO moz_deletion_start
  USING (user_id = public.app_user_id());--> statement-breakpoint
GRANT SELECT (user_id, provider_id) ON accounts TO moz_deletion_start;--> statement-breakpoint
CREATE POLICY accounts_deletion_start ON accounts AS PERMISSIVE FOR SELECT TO moz_deletion_start
  USING (user_id = public.app_user_id());--> statement-breakpoint
GRANT SELECT (id, shop_id, user_id, role, active) ON shop_staff TO moz_deletion_start;--> statement-breakpoint
CREATE POLICY shop_staff_deletion_start ON shop_staff AS PERMISSIVE FOR SELECT TO moz_deletion_start
  USING (user_id = public.app_user_id());--> statement-breakpoint
GRANT SELECT (id, status) ON shops TO moz_deletion_start;--> statement-breakpoint
CREATE POLICY shops_deletion_start ON shops AS PERMISSIVE FOR SELECT TO moz_deletion_start
  USING (id IN (SELECT s.shop_id FROM public.shop_staff s WHERE s.user_id = public.app_user_id()));--> statement-breakpoint
GRANT SELECT (id, user_id) ON memberships TO moz_deletion_start;--> statement-breakpoint
CREATE POLICY memberships_deletion_start ON memberships AS PERMISSIVE FOR SELECT TO moz_deletion_start
  USING (user_id = public.app_user_id());--> statement-breakpoint
GRANT SELECT (user_id), DELETE ON sessions TO moz_deletion_start;--> statement-breakpoint
CREATE POLICY sessions_deletion_start ON sessions AS PERMISSIVE FOR ALL TO moz_deletion_start
  USING (user_id = public.app_user_id()) WITH CHECK (user_id = public.app_user_id());--> statement-breakpoint
GRANT SELECT (id, membership_id, status), UPDATE (status, voided_at, void_reason)
  ON redemption_codes TO moz_deletion_start;--> statement-breakpoint
CREATE POLICY redemption_codes_deletion_start ON redemption_codes AS PERMISSIVE FOR ALL TO moz_deletion_start
  USING (membership_id IN (SELECT m.id FROM public.memberships m WHERE m.user_id = public.app_user_id()))
  WITH CHECK (membership_id IN (SELECT m.id FROM public.memberships m WHERE m.user_id = public.app_user_id()));--> statement-breakpoint
GRANT SELECT (user_id, status), UPDATE (status, decided_at, updated_at) ON point_requests TO moz_deletion_start;--> statement-breakpoint
CREATE POLICY point_requests_deletion_start ON point_requests AS PERMISSIVE FOR ALL TO moz_deletion_start
  USING (user_id = public.app_user_id()) WITH CHECK (user_id = public.app_user_id());--> statement-breakpoint
GRANT SELECT (id, user_id, kind, source, status, link_token_hash), INSERT,
      UPDATE (status, finished_at, link_token_hash, link_expires_at)
  ON data_requests TO moz_deletion_start;--> statement-breakpoint
CREATE POLICY data_requests_deletion_start_read ON data_requests AS PERMISSIVE FOR SELECT TO moz_deletion_start
  USING (user_id = public.app_user_id());--> statement-breakpoint
CREATE POLICY data_requests_deletion_start_open ON data_requests AS PERMISSIVE FOR INSERT TO moz_deletion_start
  WITH CHECK (user_id = public.app_user_id() AND requested_by = public.app_user_id()
              AND kind = 'deletion' AND source = 'self');--> statement-breakpoint
CREATE POLICY data_requests_deletion_start_end ON data_requests AS PERMISSIVE FOR UPDATE TO moz_deletion_start
  USING (user_id = public.app_user_id() AND kind = 'export')
  WITH CHECK (user_id = public.app_user_id() AND kind = 'export');--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.shop_lock_other_owners(uuid, uuid) TO moz_deletion_start;--> statement-breakpoint
GRANT SELECT (user_id, kind, source, status) ON data_requests TO moz_auth;--> statement-breakpoint
CREATE POLICY data_requests_auth_deleting ON data_requests AS PERMISSIVE FOR SELECT TO moz_auth
  USING (kind = 'deletion' AND source = 'self' AND status = 'pending');--> statement-breakpoint

CREATE FUNCTION public.customer_deletion_start(p_request uuid)
RETURNS TABLE (outcome text, request_id uuid)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_user uuid := public.app_user_id();
  v_req uuid;
  v_outcome text := 'started';
  u record;
  o record;
BEGIN
  IF public.app_scope() IS DISTINCT FROM 'customer' OR v_user IS NULL THEN
    RAISE EXCEPTION 'customer_deletion_start: a signed-in customer only' USING ERRCODE = '42501';
  END IF;
  IF p_request IS NULL THEN
    RAISE EXCEPTION 'customer_deletion_start: a new request id is required' USING ERRCODE = '22004';
  END IF;
  SELECT x.id, x.blocked_at, x.erased_at INTO u FROM public.users x WHERE x.id = v_user FOR UPDATE;
  IF NOT FOUND OR u.blocked_at IS NOT NULL OR u.erased_at IS NOT NULL THEN
    RETURN QUERY SELECT 'forbidden'::text, NULL::uuid;
    RETURN;
  END IF;
  IF EXISTS (SELECT 1 FROM public.admin_members a WHERE a.user_id = v_user) THEN
    RETURN QUERY SELECT 'admin'::text, NULL::uuid;
    RETURN;
  END IF;
  FOR o IN SELECT s.id, s.shop_id FROM public.shop_staff s JOIN public.shops sh ON sh.id = s.shop_id
            WHERE s.user_id = v_user AND s.role = 'owner' AND s.active AND sh.status <> 'closed'
            ORDER BY s.shop_id LOOP
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('shop_owners:' || o.shop_id::text, 0));
    IF public.shop_lock_other_owners(o.shop_id, o.id) < 1 THEN
      RETURN QUERY SELECT 'sole_owner'::text, NULL::uuid;
      RETURN;
    END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM public.shop_staff s JOIN public.shops sh ON sh.id = s.shop_id
              WHERE s.user_id = v_user AND s.active AND sh.status <> 'closed')
     OR EXISTS (SELECT 1 FROM public.accounts a WHERE a.user_id = v_user AND a.provider_id = 'credential') THEN
    RETURN QUERY SELECT 'team'::text, NULL::uuid;
    RETURN;
  END IF;

  INSERT INTO public.data_requests (id, user_id, kind, source, requested_by, requested_at, due_at)
  VALUES (p_request, v_user, 'deletion', 'self', v_user, now(), now())
  ON CONFLICT (user_id, kind) WHERE status = 'pending' DO NOTHING
  RETURNING id INTO v_req;
  IF v_req IS NULL THEN
    SELECT d.id INTO v_req FROM public.data_requests d
     WHERE d.user_id = v_user AND d.kind = 'deletion' AND d.status = 'pending';
    v_outcome := 'pending';
  END IF;

  DELETE FROM public.sessions s WHERE s.user_id = v_user;
  UPDATE public.redemption_codes c SET status = 'voided', voided_at = now(), void_reason = 'erased'
   WHERE c.status = 'live' AND c.membership_id IN (SELECT m.id FROM public.memberships m WHERE m.user_id = v_user);
  UPDATE public.point_requests q SET status = 'cancelled', decided_at = now(), updated_at = now()
   WHERE q.user_id = v_user AND q.status IN ('pending', 'awaiting_owner');
  UPDATE public.data_requests d SET status = 'cancelled', finished_at = now()
   WHERE d.user_id = v_user AND d.kind = 'export' AND d.status = 'pending';
  UPDATE public.data_requests d SET link_token_hash = NULL, link_expires_at = NULL
   WHERE d.user_id = v_user AND d.kind = 'export' AND d.link_token_hash IS NOT NULL;
  RETURN QUERY SELECT v_outcome, v_req;
END;
$$;--> statement-breakpoint
GRANT CREATE ON SCHEMA public TO moz_deletion_start;--> statement-breakpoint
ALTER FUNCTION public.customer_deletion_start(uuid) OWNER TO moz_deletion_start;--> statement-breakpoint
REVOKE CREATE ON SCHEMA public FROM moz_deletion_start;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.customer_deletion_start(uuid) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.customer_deletion_start(uuid) TO moz_app;
