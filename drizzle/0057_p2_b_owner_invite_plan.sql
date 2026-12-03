-- P2-B close, C-136 (P2-09 security re-review MEDIUM, 3 Dec): an admin support re-send of an owner invite (M5)
-- runs the `email:shop-activated` job under support's scope, and support can't read `plans` (plans_admin_read:
-- owner/finance only). The mail then fell back to "monthly", so a lifetime shop's owner was told the wrong plan.
-- Instead of widening `plans` to support, this one function hands out the plan type and end date of the shop an
-- OPEN owner invite belongs to, and nothing else:
-- * the caller must be in an admin scope with role owner, finance or support (the roles that may send or re-send
--   the activation mail; 42501 otherwise);
-- * the invite is named by id, must be role 'owner', not accepted and not revoked; any other id returns no row;
-- * it returns two columns, the plan's type and expires_on: no price, payment or invoice data.
-- Owned by moz_rls (the NOLOGIN owner of every SECURITY DEFINER helper, 0010), which gets column-level SELECT on
-- exactly the columns read plus read policies for itself; EXECUTE for moz_app only.
-- contract: none needed (new function, grants and policies; no table rewrite).
SET lock_timeout = '5s';--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.owner_invite_plan(p_invite_id uuid)
RETURNS TABLE (plan_type text, expires_on date)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
#variable_conflict use_column
BEGIN
  IF public.app_scope() IS DISTINCT FROM 'admin'
     OR public.app_admin_role() IS NULL
     OR public.app_admin_role() NOT IN ('owner', 'finance', 'support') THEN
    RAISE EXCEPTION 'owner_invite_plan: not an admin re-sender' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
  SELECT p.type, p.expires_on
    FROM public.staff_invites i
    JOIN public.plans p ON p.shop_id = i.shop_id
   WHERE i.id = p_invite_id
     AND i.role = 'owner'
     AND i.accepted_at IS NULL
     AND i.revoked_at IS NULL;
END;
$$;--> statement-breakpoint
GRANT SELECT (id, shop_id, role, accepted_at, revoked_at) ON staff_invites TO moz_rls;--> statement-breakpoint
GRANT SELECT (shop_id, type, expires_on) ON plans TO moz_rls;--> statement-breakpoint
CREATE POLICY staff_invites_rls_owner_plan ON staff_invites AS PERMISSIVE FOR SELECT TO moz_rls
  USING (role = 'owner');--> statement-breakpoint
CREATE POLICY plans_rls_owner_plan ON plans AS PERMISSIVE FOR SELECT TO moz_rls USING (true);--> statement-breakpoint
GRANT CREATE ON SCHEMA public TO moz_rls;--> statement-breakpoint
ALTER FUNCTION public.owner_invite_plan(uuid) OWNER TO moz_rls;--> statement-breakpoint
REVOKE CREATE ON SCHEMA public FROM moz_rls;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.owner_invite_plan(uuid) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.owner_invite_plan(uuid) TO moz_app;
