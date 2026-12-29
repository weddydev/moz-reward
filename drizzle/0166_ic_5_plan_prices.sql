-- IC-5 step F (docs/plans/countries.md release 2): the plan prices outside the UK, one row per currency.
-- * The three rows are created here with talha.syed's provisional prices (29 Dec 2026, T-29), so the app only updates:
--   nobody but the migration inserts or deletes one. An emptied price is NULL ("Price agreed with you before you pay").
-- * Everyone reads the prices (`/join` shows them), nobody reads who saved them; the admin owner alone updates, signed
--   with their own id; the time is the trigger's. The worker has no use for them.
-- * The amount limits per currency are LISTING_PRICE_MAX (src/lib/money.ts), as in 0165.
-- Expand only: the release before this one doesn't know the table.
SET lock_timeout = '5s';--> statement-breakpoint
CREATE TABLE "plan_prices" (
	"currency" text PRIMARY KEY NOT NULL,
	"monthly_minor" integer,
	"lifetime_minor" integer,
	"updated_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "plan_prices_currency" CHECK ("plan_prices"."currency" IN ('SAR', 'INR', 'PKR')),
	CONSTRAINT "plan_prices_monthly" CHECK ("plan_prices"."monthly_minor" BETWEEN 1 AND CASE "plan_prices"."currency" WHEN 'SAR' THEN 50000000 WHEN 'INR' THEN 1000000000 ELSE 2000000000 END),
	CONSTRAINT "plan_prices_lifetime" CHECK ("plan_prices"."lifetime_minor" BETWEEN 1 AND CASE "plan_prices"."currency" WHEN 'SAR' THEN 50000000 WHEN 'INR' THEN 1000000000 ELSE 2000000000 END)
);--> statement-breakpoint
INSERT INTO plan_prices (currency, monthly_minor, lifetime_minor) VALUES
  ('SAR', 9500, 149900), ('INR', 199900, 2999900), ('PKR', 699900, 9999900);--> statement-breakpoint
REVOKE ALL ON plan_prices FROM PUBLIC, moz_auth, moz_worker, moz_app;--> statement-breakpoint
GRANT SELECT (currency, monthly_minor, lifetime_minor, updated_at) ON plan_prices TO moz_app;--> statement-breakpoint
GRANT UPDATE (monthly_minor, lifetime_minor, updated_by) ON plan_prices TO moz_app;--> statement-breakpoint
ALTER TABLE plan_prices ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE plan_prices FORCE ROW LEVEL SECURITY;--> statement-breakpoint
-- rls: open plan_prices — public prices: `/join` shows them to visitors; who saved them has no read grant
CREATE POLICY plan_prices_read ON plan_prices AS PERMISSIVE FOR SELECT TO moz_app USING (true);--> statement-breakpoint
CREATE POLICY plan_prices_owner_update ON plan_prices AS PERMISSIVE FOR UPDATE TO moz_app
  USING ((SELECT app_admin_role()) = 'owner')
  WITH CHECK ((SELECT app_admin_role()) = 'owner' AND updated_by = (SELECT app_user_id()));--> statement-breakpoint
CREATE TRIGGER plan_prices_set_updated_at BEFORE UPDATE ON plan_prices
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
