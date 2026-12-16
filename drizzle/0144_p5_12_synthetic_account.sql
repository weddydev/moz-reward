-- P5-12 step D (DECISIONS "P5-12 step D"; security design check 16 Dec, M2, L4): the synthetic checks' test account.
-- One fixed customer per environment (id and email are also constants in src/server/auth/synthetic-account.ts):
-- `scripts/synthetic-check.ts` mints a short session for it every 10 minutes and loads /wallet and /offers through
-- the public URL. It must never become anything more than a fresh customer sign-up, so the seal below refuses, for
-- every role but migrations (moz_owner, which also runs FK cascades) and a local superuser:
-- * users: DELETE, and UPDATE OF id, email, email_verified, two_factor_enabled (blocking it stays possible: the
--   check then fails and alerts, which is what a block should do);
-- * accounts (password, Google), two_factors, passkeys, shop_staff, admin_members, memberships: any row for it
--   (INSERT, or UPDATE OF user_id onto it).
-- Created here rather than by `db:seed`, which never runs in production; Better Auth's createUser hook is not involved.
-- contract: none needed (one new row, new triggers and a function; no column or signature changes).
SET lock_timeout = '5s';--> statement-breakpoint

INSERT INTO public.users (id, name, email, email_verified)
VALUES ('5717e71c-c4ec-4000-8000-000000000001', 'Synthetic check', 'synthetic-check@mozrewards.invalid', true)
ON CONFLICT (id) DO NOTHING;--> statement-breakpoint

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.users
     WHERE id = '5717e71c-c4ec-4000-8000-000000000001' AND email = 'synthetic-check@mozrewards.invalid'
  ) THEN
    RAISE EXCEPTION '0144: the synthetic account id is taken by another account';
  END IF;
END;
$$;--> statement-breakpoint

-- Whether the caller may change the sealed account: migrations (and the FK cascades they own) and a superuser only.
CREATE OR REPLACE FUNCTION public.synthetic_seal_caller_allowed() RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT current_user = 'moz_owner'
      OR COALESCE((SELECT r.rolsuper FROM pg_catalog.pg_roles r WHERE r.rolname = current_user), false);
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.synthetic_seal_caller_allowed() FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.synthetic_seal_caller_allowed() TO PUBLIC;--> statement-breakpoint

CREATE OR REPLACE FUNCTION public.synthetic_account_seal_user() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF OLD.id = '5717e71c-c4ec-4000-8000-000000000001'::uuid AND NOT public.synthetic_seal_caller_allowed() THEN
    RAISE EXCEPTION 'users: the synthetic check account is sealed'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'users_synthetic_sealed';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.synthetic_account_seal_user() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER users_synthetic_seal BEFORE DELETE OR UPDATE OF id, email, email_verified, two_factor_enabled
  ON public.users FOR EACH ROW EXECUTE FUNCTION public.synthetic_account_seal_user();--> statement-breakpoint

CREATE OR REPLACE FUNCTION public.synthetic_account_seal_child() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF NEW.user_id = '5717e71c-c4ec-4000-8000-000000000001'::uuid AND NOT public.synthetic_seal_caller_allowed() THEN
    RAISE EXCEPTION '%: the synthetic check account is sealed', TG_TABLE_NAME
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = TG_TABLE_NAME || '_synthetic_sealed';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.synthetic_account_seal_child() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER accounts_synthetic_seal BEFORE INSERT OR UPDATE OF user_id ON public.accounts
  FOR EACH ROW EXECUTE FUNCTION public.synthetic_account_seal_child();--> statement-breakpoint
CREATE TRIGGER two_factors_synthetic_seal BEFORE INSERT OR UPDATE OF user_id ON public.two_factors
  FOR EACH ROW EXECUTE FUNCTION public.synthetic_account_seal_child();--> statement-breakpoint
CREATE TRIGGER passkeys_synthetic_seal BEFORE INSERT OR UPDATE OF user_id ON public.passkeys
  FOR EACH ROW EXECUTE FUNCTION public.synthetic_account_seal_child();--> statement-breakpoint
CREATE TRIGGER shop_staff_synthetic_seal BEFORE INSERT OR UPDATE OF user_id ON public.shop_staff
  FOR EACH ROW EXECUTE FUNCTION public.synthetic_account_seal_child();--> statement-breakpoint
CREATE TRIGGER admin_members_synthetic_seal BEFORE INSERT OR UPDATE OF user_id ON public.admin_members
  FOR EACH ROW EXECUTE FUNCTION public.synthetic_account_seal_child();--> statement-breakpoint
CREATE TRIGGER memberships_synthetic_seal BEFORE INSERT OR UPDATE OF user_id ON public.memberships
  FOR EACH ROW EXECUTE FUNCTION public.synthetic_account_seal_child();
