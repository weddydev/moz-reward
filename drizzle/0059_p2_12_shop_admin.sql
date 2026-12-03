-- P2-12 admin shop actions (PRODUCT §15–16; plan docs/phases/P2-12-plan.md §2, security design check 3 Dec).
-- 1. shops.archived_at: stamped by the daily archive job once a closed shop's 30 redeem days are over.
-- 2. shop_suspensions: one open row per shop; an admin owner/support opens it with the status change; the restore
--    columns are written only by restore_shop_rewards (below). A deferred check makes an open row and the
--    `suspended` status go together at commit.
-- 3. shops_status_guard [7]: moz_app moves a shop only as an admin owner/support, only along the allowed
--    transitions (to `suspended` with an open suspension, out of it only after the restore closed it, `closed`
--    only by an admin owner); nothing leaves `closed`; the worker moves dated states only (P2-10's plan job) and
--    alone stamps `archived_at`. Migrations and the table owner (tests, demo reset) are not limited.
-- 4. C-109 [5]: restore_shop_rewards(shop, reason), SECURITY DEFINER owned by the NOLOGIN moz_reward_pause (only
--    UPDATE (expires_at) on rewards and the restore columns): closes the open suspension and moves every still-valid
--    unredeemed reward's expiry on by the time suspended, in one call; no open suspension = no-op. rewards_guard
--    lets moz_reward_pause change that one column by exactly that amount, inside such a restore.
-- 5. notifications_admin_shop_notice: an admin owner/support may notify a shop's active owners of its status
--    change and, once it is closed, its current members of the closure (in-app; the owner's email via the outbox).
-- 6. Archive (C-99): the worker may delete a closed shop's receipt rows once its 30 days are over, before stamping
--    archived_at; no other delete by the web role or worker.
-- contract: none needed (new table, role and functions; a nullable column; the guards' replaced bodies keep every
-- existing path: approvals, redeem confirms, the owner's Settings, the activation INSERT).
SET lock_timeout = '5s';--> statement-breakpoint
CREATE TABLE "shop_suspensions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"shop_id" uuid NOT NULL,
	"suspended_at" timestamp with time zone DEFAULT now() NOT NULL,
	"suspended_by" uuid NOT NULL,
	"reason" text NOT NULL,
	"restored_at" timestamp with time zone,
	"restored_by" uuid,
	"restore_reason" text,
	CONSTRAINT "shop_suspensions_reason_length" CHECK (char_length("shop_suspensions"."reason") BETWEEN 10 AND 500),
	CONSTRAINT "shop_suspensions_restore_reason_length" CHECK ("shop_suspensions"."restore_reason" IS NULL OR char_length("shop_suspensions"."restore_reason") BETWEEN 10 AND 500),
	CONSTRAINT "shop_suspensions_restored_together" CHECK (("shop_suspensions"."restored_at" IS NULL) = ("shop_suspensions"."restored_by" IS NULL) AND ("shop_suspensions"."restored_at" IS NULL) = ("shop_suspensions"."restore_reason" IS NULL)),
	CONSTRAINT "shop_suspensions_restored_after" CHECK ("shop_suspensions"."restored_at" IS NULL OR "shop_suspensions"."restored_at" >= "shop_suspensions"."suspended_at")
);
--> statement-breakpoint
ALTER TABLE "shops" ADD COLUMN "archived_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "shop_suspensions" ADD CONSTRAINT "shop_suspensions_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "shop_suspensions_one_open" ON "shop_suspensions" USING btree ("shop_id") WHERE "shop_suspensions"."restored_at" IS NULL;--> statement-breakpoint
CREATE INDEX "shop_suspensions_shop_idx" ON "shop_suspensions" USING btree ("shop_id","suspended_at");--> statement-breakpoint

-- ── 2. shop_suspensions privileges, RLS and guard ─────────────────────────────────────────────────────────────
REVOKE ALL ON shop_suspensions FROM PUBLIC, moz_auth, moz_app;--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON shop_suspensions FROM moz_worker;--> statement-breakpoint
GRANT SELECT ON shop_suspensions TO moz_app;--> statement-breakpoint
-- The whole row (Drizzle names every column, with DEFAULT): RLS keeps the restore columns empty and the guard
-- stamps suspended_at itself.
GRANT INSERT ON shop_suspensions TO moz_app;--> statement-breakpoint
ALTER TABLE shop_suspensions ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE shop_suspensions FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY shop_suspensions_admin_read ON shop_suspensions AS PERMISSIVE FOR SELECT TO moz_app
  USING ((SELECT app_is_admin()));--> statement-breakpoint
-- The shop's owner only: the reason is an admin's own words (security review SR-L3).
CREATE POLICY shop_suspensions_shop_read ON shop_suspensions AS PERMISSIVE FOR SELECT TO moz_app
  USING ((SELECT app_in_shop()) AND shop_id = (SELECT app_shop_id()) AND (SELECT app_shop_role()) = 'owner');--> statement-breakpoint
CREATE POLICY shop_suspensions_admin_open ON shop_suspensions AS PERMISSIVE FOR INSERT TO moz_app
  WITH CHECK ((SELECT app_admin_role()) IN ('owner', 'support') AND suspended_by = (SELECT app_user_id())
              AND restored_at IS NULL AND restored_by IS NULL AND restore_reason IS NULL);--> statement-breakpoint

-- INSERT (web role): the time is the database's. UPDATE (app roles): only the restore columns, once, by the
-- definer below (moz_app and moz_worker hold no UPDATE grant either). The table owner (tests) is not limited.
CREATE OR REPLACE FUNCTION public.shop_suspensions_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF current_user = 'moz_app' THEN
      NEW.suspended_at := now();
    END IF;
    RETURN NEW;
  END IF;
  IF current_user NOT IN ('moz_app', 'moz_worker', 'moz_reward_pause') THEN
    RETURN NEW;
  END IF;
  IF (to_jsonb(NEW) - ARRAY['restored_at', 'restored_by', 'restore_reason'])
       IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['restored_at', 'restored_by', 'restore_reason'])
     OR OLD.restored_at IS NOT NULL THEN
    RAISE EXCEPTION 'shop_suspensions: only an open suspension''s restore columns change, once'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF current_user = 'moz_reward_pause'
     AND (NEW.restored_at IS DISTINCT FROM now() OR NEW.restored_by IS DISTINCT FROM public.app_user_id()) THEN
    RAISE EXCEPTION 'shop_suspensions: a restore is stamped now, by its admin'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.shop_suspensions_guard() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER shop_suspensions_guard BEFORE INSERT OR UPDATE ON shop_suspensions
  FOR EACH ROW EXECUTE FUNCTION public.shop_suspensions_guard();--> statement-breakpoint

-- An open suspension and the `suspended` status go together: checked at commit, after the status change.
CREATE OR REPLACE FUNCTION public.shop_suspensions_open_check() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.shop_suspensions s WHERE s.id = NEW.id AND s.restored_at IS NULL)
     AND NOT EXISTS (SELECT 1 FROM public.shops sh WHERE sh.id = NEW.shop_id AND sh.status = 'suspended') THEN
    RAISE EXCEPTION 'shop_suspensions: an open suspension needs its shop suspended'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.shop_suspensions_open_check() FROM PUBLIC;--> statement-breakpoint
CREATE CONSTRAINT TRIGGER shop_suspensions_open_check AFTER INSERT ON shop_suspensions
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.shop_suspensions_open_check();--> statement-breakpoint

-- ── 3. shops_status_guard ───────────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.shops_status_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
DECLARE
  dated CONSTANT text[] := ARRAY['active', 'expiring', 'grace', 'restricted'];
  from_s text := OLD.status::text;
  to_s text := NEW.status::text;
  open_suspension boolean;
BEGIN
  IF current_user NOT IN ('moz_app', 'moz_worker') THEN
    RETURN NEW;
  END IF;
  IF NEW.archived_at IS DISTINCT FROM OLD.archived_at THEN
    IF current_user <> 'moz_worker' OR OLD.archived_at IS NOT NULL OR NEW.archived_at IS DISTINCT FROM now()
       OR from_s <> 'closed' OR to_s <> 'closed' OR OLD.closed_at IS NULL
       OR OLD.closed_at > now() - interval '30 days' THEN
      RAISE EXCEPTION 'shops: archived_at is stamped once, by the archive job, 30 days after closing'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;
  IF to_s = from_s THEN
    RETURN NEW;
  END IF;
  IF from_s = 'closed' THEN
    RAISE EXCEPTION 'shops: a closed shop stays closed' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF current_user = 'moz_worker' THEN
    IF from_s = ANY (dated) AND to_s = ANY (dated) THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'shops: the worker moves a shop between plan states only'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF public.app_admin_role() IS NULL OR public.app_admin_role() NOT IN ('owner', 'support')
     OR from_s = 'pending' OR to_s = 'pending' THEN
    RAISE EXCEPTION 'shops: % → % is not an admin shop action', from_s, to_s
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  open_suspension := EXISTS (SELECT 1 FROM public.shop_suspensions s
                             WHERE s.shop_id = OLD.id AND s.restored_at IS NULL);
  -- No dated → dated move for the web role: plan states are the worker's (security review SR-M1).
  IF (to_s = 'suspended' AND from_s = ANY (dated) AND open_suspension)
     OR (from_s = 'suspended' AND to_s = ANY (dated) AND NOT open_suspension)
     OR (to_s = 'closed' AND public.app_admin_role() = 'owner' AND NOT open_suspension) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'shops: % → % refused (suspend opens a suspension, restore ends it, only an admin owner closes)',
    from_s, to_s USING ERRCODE = 'insufficient_privilege';
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.shops_status_guard() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER shops_status_guard BEFORE UPDATE ON shops
  FOR EACH ROW EXECUTE FUNCTION public.shops_status_guard();--> statement-breakpoint

-- ── 4. C-109: the reward pause ──────────────────────────────────────────────────────────────────────────────
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'moz_reward_pause') THEN
    CREATE ROLE moz_reward_pause NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  END IF;
END;
$$;--> statement-breakpoint
GRANT moz_reward_pause TO CURRENT_USER;--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO moz_reward_pause;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.app_admin_role() TO moz_reward_pause;--> statement-breakpoint
GRANT SELECT (id, shop_id, suspended_at, restored_at, restored_by) ON shop_suspensions TO moz_reward_pause;--> statement-breakpoint
GRANT UPDATE (restored_at, restored_by, restore_reason) ON shop_suspensions TO moz_reward_pause;--> statement-breakpoint
GRANT SELECT (id, shop_id, expires_at, redeemed_at) ON rewards TO moz_reward_pause;--> statement-breakpoint
GRANT UPDATE (expires_at) ON rewards TO moz_reward_pause;--> statement-breakpoint
CREATE POLICY shop_suspensions_pause_read ON shop_suspensions AS PERMISSIVE FOR SELECT TO moz_reward_pause
  USING (true);--> statement-breakpoint
CREATE POLICY shop_suspensions_pause_restore ON shop_suspensions AS PERMISSIVE FOR UPDATE TO moz_reward_pause
  USING (restored_at IS NULL) WITH CHECK (restored_by = (SELECT app_user_id()));--> statement-breakpoint
-- Only rewards of a shop whose suspension this admin is ending in this transaction.
CREATE POLICY rewards_pause_read ON rewards AS PERMISSIVE FOR SELECT TO moz_reward_pause
  USING (EXISTS (SELECT 1 FROM shop_suspensions s WHERE s.shop_id = rewards.shop_id AND s.restored_at = now()
                   AND s.restored_by = (SELECT app_user_id())));--> statement-breakpoint
CREATE POLICY rewards_pause_shift ON rewards AS PERMISSIVE FOR UPDATE TO moz_reward_pause
  USING (redeemed_at IS NULL AND EXISTS (SELECT 1 FROM shop_suspensions s WHERE s.shop_id = rewards.shop_id
           AND s.restored_at = now() AND s.restored_by = (SELECT app_user_id())))
  WITH CHECK (redeemed_at IS NULL);--> statement-breakpoint

-- Ends the shop's open suspension (restore, or the closure of a suspended shop) and gives every reward that was
-- still valid when the shop was suspended the suspended time back. Returns the number of rewards moved; -1 when
-- there was no open suspension (a second call changes nothing).
CREATE OR REPLACE FUNCTION public.restore_shop_rewards(p_shop uuid, p_reason text)
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  s_id uuid;
  s_at timestamptz;
  moved integer;
BEGIN
  IF public.app_admin_role() IS NULL OR public.app_admin_role() NOT IN ('owner', 'support') THEN
    RAISE EXCEPTION 'restore_shop_rewards: an admin owner or support only'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT s.id, s.suspended_at INTO s_id, s_at FROM public.shop_suspensions s
    WHERE s.shop_id = p_shop AND s.restored_at IS NULL FOR UPDATE;
  IF s_id IS NULL THEN
    RETURN -1;
  END IF;
  UPDATE public.shop_suspensions SET restored_at = now(), restored_by = public.app_user_id(),
    restore_reason = p_reason WHERE id = s_id;
  UPDATE public.rewards r SET expires_at = r.expires_at + (now() - s_at)
    WHERE r.shop_id = p_shop AND r.redeemed_at IS NULL AND r.expires_at > s_at;
  GET DIAGNOSTICS moved = ROW_COUNT;
  RETURN moved;
END;
$$;--> statement-breakpoint
GRANT CREATE ON SCHEMA public TO moz_reward_pause;--> statement-breakpoint
ALTER FUNCTION public.restore_shop_rewards(uuid, text) OWNER TO moz_reward_pause;--> statement-breakpoint
REVOKE CREATE ON SCHEMA public FROM moz_reward_pause;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.restore_shop_rewards(uuid, text) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.restore_shop_rewards(uuid, text) TO moz_app;--> statement-breakpoint

-- rewards guard (replaces 0034's): adds the pause branch; every other path unchanged.
CREATE OR REPLACE FUNCTION public.rewards_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.expires_at := public.reward_expires_at(NEW.unlocked_at, coalesce(
      (SELECT p.reward_valid_days FROM public.loyalty_programs p
        WHERE p.shop_id = NEW.shop_id AND p.version = NEW.rewards_version), 90));
    IF current_user <> 'moz_app' THEN
      RETURN NEW;
    END IF;
    IF public.app_scope() IS DISTINCT FROM 'shop' OR NOT public.app_in_shop()
       OR NEW.shop_id IS DISTINCT FROM public.app_shop_id()
       OR NEW.kind NOT IN ('main', 'milestone') OR NEW.unlocked_at <> now() OR NEW.redeemed_at IS NOT NULL
       OR NOT EXISTS (SELECT 1 FROM public.memberships m WHERE m.id = NEW.membership_id
                        AND m.shop_id = NEW.shop_id AND m.user_id <> public.app_user_id())
       OR NOT EXISTS (SELECT 1 FROM public.ledger_entries l
                      WHERE l.membership_id = NEW.membership_id AND l.tx_id = txid_current()
                        AND l.type = 'earn' AND l.created_by = public.app_user_id()
                        AND l.request_id = NEW.request_id) THEN
      RAISE EXCEPTION 'rewards: unlocked only by an approval in this transaction'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
  END IF;
  IF current_user = 'moz_reward_pause' THEN
    -- C-109: exactly the suspended time, for a still-valid unredeemed reward, inside this admin's restore.
    IF (to_jsonb(NEW) - 'expires_at') IS DISTINCT FROM (to_jsonb(OLD) - 'expires_at')
       OR OLD.redeemed_at IS NOT NULL
       OR NOT EXISTS (SELECT 1 FROM public.shop_suspensions s
                      WHERE s.shop_id = OLD.shop_id AND s.restored_at = now()
                        AND s.restored_by = public.app_user_id() AND OLD.expires_at > s.suspended_at
                        AND NEW.expires_at = OLD.expires_at + (s.restored_at - s.suspended_at)) THEN
      RAISE EXCEPTION 'rewards: expiry moves only by a restore''s suspended time'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
  END IF;
  IF current_user <> 'moz_app' THEN
    RETURN NEW;
  END IF;
  IF (to_jsonb(NEW) - 'redeemed_at') IS DISTINCT FROM (to_jsonb(OLD) - 'redeemed_at')
     OR OLD.redeemed_at IS NOT NULL OR NEW.redeemed_at IS DISTINCT FROM now()
     OR public.app_scope() IS DISTINCT FROM 'shop' OR NOT public.app_in_shop()
     OR OLD.shop_id IS DISTINCT FROM public.app_shop_id()
     OR NOT EXISTS (SELECT 1 FROM public.redemption_codes c
                    WHERE c.reward_id = OLD.id AND c.shop_id = OLD.shop_id AND c.status = 'confirmed'
                      AND c.confirmed_by = public.app_user_id() AND c.confirm_tx_id = txid_current()) THEN
    RAISE EXCEPTION 'rewards: redeemed only by the team''s confirm of its code, once'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint

-- ── 5. Admin notices about a shop's status ────────────────────────────────────────────────────────────────────
-- The owner's notice goes to the shop's active owners; the closure notice to its current members, once the shop
-- is closed. Both under the admin's own RLS reads (memberships_admin, shop_staff_admin_read).
CREATE POLICY notifications_admin_shop_notice ON notifications AS PERMISSIVE FOR INSERT TO moz_app
  WITH CHECK (
    (SELECT app_admin_role()) IN ('owner', 'support') AND category = 'transactional' AND shop_id IS NOT NULL
    AND (
      (type = 'shop_status_changed'
       AND EXISTS (SELECT 1 FROM shop_staff s WHERE s.shop_id = notifications.shop_id
                     AND s.user_id = notifications.user_id AND s.active AND s.role = 'owner'))
      OR (type = 'shop_closing' AND (SELECT app_admin_role()) = 'owner'
       AND EXISTS (SELECT 1 FROM shops sh WHERE sh.id = notifications.shop_id AND sh.status = 'closed')
       AND EXISTS (SELECT 1 FROM memberships m WHERE m.shop_id = notifications.shop_id
                     AND m.user_id = notifications.user_id AND m.left_at IS NULL))
    )
  );--> statement-breakpoint

-- ── 6. Archive (C-99): receipt rows go with the shop's 30 redeem days ───────────────────────────────────────
GRANT DELETE ON receipts TO moz_worker;--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.receipts_delete_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF current_user NOT IN ('moz_app', 'moz_worker') THEN
    RETURN OLD;
  END IF;
  IF current_user = 'moz_app' OR NOT EXISTS (
       SELECT 1 FROM public.shops s WHERE s.id = OLD.shop_id AND s.status = 'closed'
         AND s.closed_at <= now() - interval '30 days' AND s.archived_at IS NULL) THEN
    RAISE EXCEPTION 'receipts: deleted only by the archive job, 30 days after the shop closed'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN OLD;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.receipts_delete_guard() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER receipts_delete_guard BEFORE DELETE ON receipts
  FOR EACH ROW EXECUTE FUNCTION public.receipts_delete_guard();
