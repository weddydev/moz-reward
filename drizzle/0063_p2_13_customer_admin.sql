-- P2-13 admin customer tools, step B (PRODUCT §16–17; plan docs/phases/P2-13-plan.md §3, security design check 3 Dec).
-- 1. users.blocked_at / users.erased_at: the fast checks the sign-in hook and the member lookups read.
-- 2. account_blocks: one open block per user; the reason lives only here (never in audit meta), so erasure can null
--    it [M9]. No role writes it directly: only the definers below.
-- 3. admin_block_user / admin_unblock_user: SECURITY DEFINER owned by the NOLOGIN moz_account_block (only what they
--    need: the block columns, account_blocks, sessions DELETE). An admin owner/support only; never an admin account
--    or an erased one; compare-and-set on users.blocked_at; a block deletes every session of the user in the same
--    transaction (the 0006 / 0060 session triggers run as usual).
-- 4. The member-ID / QR lookup skips blocked and erased members [L22]; shop_member_cards skips erased ones (C-104).
--    A request made before the block is refused at approval by `shop_member_account_open` (0067, security review M3).
-- contract: none needed (new table, role and functions; two nullable columns; the replaced lookups only return fewer
-- rows, for accounts that no longer sign in).
SET lock_timeout = '5s';--> statement-breakpoint
CREATE TABLE "account_blocks" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"blocked_at" timestamp with time zone DEFAULT now() NOT NULL,
	"blocked_by" uuid NOT NULL,
	"reason" text,
	"unblocked_at" timestamp with time zone,
	"unblocked_by" uuid,
	"unblock_reason" text,
	CONSTRAINT "account_blocks_reason_length" CHECK ("account_blocks"."reason" IS NULL OR char_length("account_blocks"."reason") BETWEEN 10 AND 500),
	CONSTRAINT "account_blocks_unblock_reason_length" CHECK ("account_blocks"."unblock_reason" IS NULL OR char_length("account_blocks"."unblock_reason") BETWEEN 10 AND 500),
	CONSTRAINT "account_blocks_unblocked_together" CHECK (("account_blocks"."unblocked_at" IS NULL) = ("account_blocks"."unblocked_by" IS NULL)),
	CONSTRAINT "account_blocks_unblocked_after" CHECK ("account_blocks"."unblocked_at" IS NULL OR "account_blocks"."unblocked_at" >= "account_blocks"."blocked_at")
);
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "blocked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "erased_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "account_blocks" ADD CONSTRAINT "account_blocks_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "account_blocks_one_open" ON "account_blocks" USING btree ("user_id") WHERE "account_blocks"."unblocked_at" IS NULL;--> statement-breakpoint
CREATE INDEX "account_blocks_user_idx" ON "account_blocks" USING btree ("user_id","blocked_at");
--> statement-breakpoint

-- ── 2. account_blocks privileges and RLS ───────────────────────────────────────────────
REVOKE ALL ON account_blocks FROM PUBLIC, moz_auth, moz_app;--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON account_blocks FROM moz_worker;--> statement-breakpoint
GRANT SELECT ON account_blocks TO moz_app;--> statement-breakpoint
ALTER TABLE account_blocks ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE account_blocks FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY account_blocks_admin_read ON account_blocks AS PERMISSIVE FOR SELECT TO moz_app
  USING ((SELECT app_admin_role()) IN ('owner', 'support'));--> statement-breakpoint

-- ── 3. the block definers ─────────────────────────────────────────────────────────────
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'moz_account_block') THEN
    CREATE ROLE moz_account_block NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  END IF;
END;
$$;--> statement-breakpoint
GRANT moz_account_block TO CURRENT_USER;--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO moz_account_block;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.app_admin_role() TO moz_account_block;--> statement-breakpoint
GRANT SELECT (id, blocked_at, erased_at) ON users TO moz_account_block;--> statement-breakpoint
GRANT UPDATE (blocked_at) ON users TO moz_account_block;--> statement-breakpoint
GRANT SELECT (user_id) ON admin_members TO moz_account_block;--> statement-breakpoint
GRANT SELECT (id, user_id, unblocked_at) ON account_blocks TO moz_account_block;--> statement-breakpoint
GRANT INSERT (id, user_id, blocked_at, blocked_by, reason) ON account_blocks TO moz_account_block;--> statement-breakpoint
GRANT UPDATE (unblocked_at, unblocked_by, unblock_reason) ON account_blocks TO moz_account_block;--> statement-breakpoint
GRANT SELECT (user_id), DELETE ON sessions TO moz_account_block;--> statement-breakpoint
CREATE POLICY users_account_block_read ON users AS PERMISSIVE FOR SELECT TO moz_account_block
  USING (true);--> statement-breakpoint
-- USING (true): the definers lock the row FOR UPDATE before deciding (an erased account is refused there, by
-- name); the column grant limits the change to blocked_at.
CREATE POLICY users_account_block_mark ON users AS PERMISSIVE FOR UPDATE TO moz_account_block
  USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY admin_members_account_block ON admin_members AS PERMISSIVE FOR SELECT TO moz_account_block
  USING (true);--> statement-breakpoint
CREATE POLICY account_blocks_account_block_read ON account_blocks AS PERMISSIVE FOR SELECT TO moz_account_block
  USING (true);--> statement-breakpoint
CREATE POLICY account_blocks_account_block_open ON account_blocks AS PERMISSIVE FOR INSERT TO moz_account_block
  WITH CHECK (blocked_by = (SELECT app_user_id()) AND unblocked_at IS NULL AND unblocked_by IS NULL);--> statement-breakpoint
CREATE POLICY account_blocks_account_block_end ON account_blocks AS PERMISSIVE FOR UPDATE TO moz_account_block
  USING (unblocked_at IS NULL) WITH CHECK (unblocked_by = (SELECT app_user_id()));--> statement-breakpoint
CREATE POLICY sessions_account_block_read ON sessions AS PERMISSIVE FOR SELECT TO moz_account_block
  USING (true);--> statement-breakpoint
CREATE POLICY sessions_account_block_revoke ON sessions AS PERMISSIVE FOR DELETE TO moz_account_block
  USING (true);--> statement-breakpoint

-- Returns 'blocked', or why not: 'missing', 'erased', 'admin', 'already'. The reason is checked by the table's CHECK
-- too; here it must be present. The caller passes the new row's id (UUIDv7 from the app, like every id).
CREATE OR REPLACE FUNCTION public.admin_block_user(p_id uuid, p_user uuid, p_reason text)
RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  me uuid := public.app_user_id();
  u_blocked timestamptz;
  u_erased timestamptz;
BEGIN
  IF me IS NULL OR public.app_admin_role() IS NULL OR public.app_admin_role() NOT IN ('owner', 'support') THEN
    RAISE EXCEPTION 'admin_block_user: an admin owner or support only' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_reason IS NULL OR char_length(btrim(p_reason)) NOT BETWEEN 10 AND 500 THEN
    RAISE EXCEPTION 'admin_block_user: a reason of 10 to 500 characters' USING ERRCODE = 'check_violation';
  END IF;
  SELECT u.blocked_at, u.erased_at INTO u_blocked, u_erased FROM public.users u WHERE u.id = p_user FOR UPDATE;
  IF NOT FOUND THEN
    RETURN 'missing';
  END IF;
  IF u_erased IS NOT NULL THEN
    RETURN 'erased';
  END IF;
  IF EXISTS (SELECT 1 FROM public.admin_members a WHERE a.user_id = p_user) THEN
    RETURN 'admin';
  END IF;
  IF u_blocked IS NOT NULL THEN
    RETURN 'already';
  END IF;
  INSERT INTO public.account_blocks (id, user_id, blocked_at, blocked_by, reason)
    VALUES (p_id, p_user, now(), me, btrim(p_reason));
  UPDATE public.users SET blocked_at = now() WHERE id = p_user;
  DELETE FROM public.sessions WHERE user_id = p_user;
  RETURN 'blocked';
END;
$$;--> statement-breakpoint

-- Returns 'unblocked', or why not: 'missing', 'erased', 'not_blocked'.
CREATE OR REPLACE FUNCTION public.admin_unblock_user(p_user uuid, p_reason text)
RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  me uuid := public.app_user_id();
  u_blocked timestamptz;
  u_erased timestamptz;
BEGIN
  IF me IS NULL OR public.app_admin_role() IS NULL OR public.app_admin_role() NOT IN ('owner', 'support') THEN
    RAISE EXCEPTION 'admin_unblock_user: an admin owner or support only' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_reason IS NULL OR char_length(btrim(p_reason)) NOT BETWEEN 10 AND 500 THEN
    RAISE EXCEPTION 'admin_unblock_user: a reason of 10 to 500 characters' USING ERRCODE = 'check_violation';
  END IF;
  SELECT u.blocked_at, u.erased_at INTO u_blocked, u_erased FROM public.users u WHERE u.id = p_user FOR UPDATE;
  IF NOT FOUND THEN
    RETURN 'missing';
  END IF;
  IF u_erased IS NOT NULL THEN
    RETURN 'erased';
  END IF;
  IF u_blocked IS NULL THEN
    RETURN 'not_blocked';
  END IF;
  UPDATE public.account_blocks SET unblocked_at = now(), unblocked_by = me, unblock_reason = btrim(p_reason)
    WHERE user_id = p_user AND unblocked_at IS NULL;
  UPDATE public.users SET blocked_at = NULL WHERE id = p_user;
  RETURN 'unblocked';
END;
$$;--> statement-breakpoint
GRANT CREATE ON SCHEMA public TO moz_account_block;--> statement-breakpoint
ALTER FUNCTION public.admin_block_user(uuid, uuid, text) OWNER TO moz_account_block;--> statement-breakpoint
ALTER FUNCTION public.admin_unblock_user(uuid, text) OWNER TO moz_account_block;--> statement-breakpoint
REVOKE CREATE ON SCHEMA public FROM moz_account_block;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.admin_block_user(uuid, uuid, text) FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.admin_unblock_user(uuid, text) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.admin_block_user(uuid, uuid, text) TO moz_app;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.admin_unblock_user(uuid, text) TO moz_app;
--> statement-breakpoint

-- ── 4. the shop lookups that start an award or a redeem skip blocked and erased members [L22] ─────
-- moz_rls (owner of the lookup definers) may read whether an account is blocked or erased, nothing else of users.
GRANT SELECT (id, blocked_at, erased_at) ON users TO moz_rls;--> statement-breakpoint
CREATE POLICY users_rls_state ON users AS PERMISSIVE FOR SELECT TO moz_rls USING (true);--> statement-breakpoint
-- 0032's body plus the account-state check: the member-ID / member-QR lookup (scan awards, redeem) finds no
-- blocked or erased member, so nothing new starts for them; their history keeps showing (shop_member_cards).
CREATE OR REPLACE FUNCTION public.shop_member_by_member_id(p_member_id text)
RETURNS TABLE (user_id uuid, full_name text, member_id text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  RETURN QUERY
    SELECT p.user_id, p.full_name, p.member_id
    FROM public.customer_profiles p
    WHERE public.app_scope() = 'shop'
      AND (SELECT public.app_shop_role()) IS NOT NULL
      AND p.member_id = p_member_id
      AND p.erased_at IS NULL
      AND EXISTS (SELECT 1 FROM public.memberships m
                  WHERE m.user_id = p.user_id
                    AND m.shop_id = (SELECT public.app_shop_id())
                    AND m.left_at IS NULL)
      AND NOT EXISTS (SELECT 1 FROM public.users u
                      WHERE u.id = p.user_id AND (u.blocked_at IS NOT NULL OR u.erased_at IS NOT NULL));
END;
$$;--> statement-breakpoint
-- 0060's body plus C-104: no card for an erased member (the queue shows "Former member" for a missing card).
CREATE OR REPLACE FUNCTION public.shop_member_cards(p_user_ids uuid[])
 RETURNS TABLE(user_id uuid, full_name text, member_id text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
BEGIN
  IF cardinality(p_user_ids) > 100 THEN
    RAISE EXCEPTION 'shop_member_cards: at most 100 ids per call' USING ERRCODE = '22023';
  END IF;
  RETURN QUERY
    SELECT p.user_id, p.full_name, p.member_id
    FROM public.customer_profiles p
    WHERE (SELECT public.app_read_shop_id()) IS NOT NULL
      AND p.user_id = ANY (p_user_ids)
      AND p.erased_at IS NULL
      AND EXISTS (SELECT 1 FROM public.memberships m
                  WHERE m.user_id = p.user_id AND m.shop_id = (SELECT public.app_read_shop_id()));
END;
$function$;
