-- P2-12 step F, C-144 (plan docs/phases/P2-12-plan.md §6): a restore stores the status the plan's dates give
-- today (`planStatusOn`), so a monthly plan that ran out while the shop was suspended lands in grace or restricted,
-- not "active". Support restores shops but may not read `plans` (plans_admin_read: owner/finance only), so this one
-- function hands out the plan type and end date of one shop, and nothing else:
-- * the caller must be in an admin scope with role owner or support (the roles that restore; 42501 otherwise);
-- * the shop must be suspended right now (the restore reads it after locking the shop row, before the status
--   change); any other shop returns no row;
-- * it returns two columns, the plan's type and expires_on: no price, payment or invoice data.
-- Owned by moz_rls (the NOLOGIN owner of every SECURITY DEFINER helper, 0010), which gets column-level SELECT on
-- exactly the columns read plus a read policy for itself; EXECUTE for moz_app only.
-- contract: none needed (new function, grants and policy; no table rewrite).
SET lock_timeout = '5s';--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.restore_shop_plan(p_shop_id uuid)
RETURNS TABLE (plan_type text, expires_on date)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
#variable_conflict use_column
BEGIN
  IF public.app_scope() IS DISTINCT FROM 'admin'
     OR public.app_admin_role() IS NULL
     OR public.app_admin_role() NOT IN ('owner', 'support') THEN
    RAISE EXCEPTION 'restore_shop_plan: not an admin restorer' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
  SELECT p.type::text, p.expires_on
    FROM public.shops s
    JOIN public.plans p ON p.shop_id = s.id
   WHERE s.id = p_shop_id
     AND s.status = 'suspended';
END;
$$;--> statement-breakpoint
GRANT SELECT (shop_id, type, expires_on) ON plans TO moz_rls;--> statement-breakpoint
CREATE POLICY plans_rls_restore ON plans AS PERMISSIVE FOR SELECT TO moz_rls USING (true);--> statement-breakpoint
GRANT CREATE ON SCHEMA public TO moz_rls;--> statement-breakpoint
ALTER FUNCTION public.restore_shop_plan(uuid) OWNER TO moz_rls;--> statement-breakpoint
REVOKE CREATE ON SCHEMA public FROM moz_rls;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.restore_shop_plan(uuid) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.restore_shop_plan(uuid) TO moz_app;
