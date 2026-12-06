-- P3-12 monthly recap (PRODUCT §10; COMPLIANCE §2.6, §2.7, §3; rules src/lib/recap.ts; plan docs/plans/P3-12.md;
-- DECISIONS 7 Dec "P3-12"):
-- * monthly_recaps: one row per customer and UK month (monthly_recaps_user_month_uq makes the job's re-runs no-ops: it
--   inserts ON CONFLICT DO NOTHING and pushes only for the rows it inserted). Only the job (moz_worker) inserts; nobody
--   updates one (a recap is what the month was). The customer reads their own (owner-only RLS); no shop, staff or admin
--   policy: a recap spans every shop the customer visited.
-- * The favourite shop's name is a snapshot (the shop's FK is SET NULL if it is ever deleted), so a shop closed after
--   the month is still named.
-- * Erasure (COMPLIANCE §2.7): the update that erases a customer profile deletes that customer's recaps in the
--   erasure's own transaction, by trigger, so customer_erase isn't replaced.
-- * Retention (COMPLIANCE §2.6 "Monthly recaps"): the daily purge deletes a recap 13 months after it was made;
--   monthly_recaps_retention_guard stops the worker deleting one sooner.
-- contract: none needed (a new table; the DELETE is inside the erasure trigger's function, on the new table only).
SET lock_timeout = '5s';--> statement-breakpoint
CREATE TABLE "monthly_recaps" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"month" text NOT NULL,
	"visits" integer NOT NULL,
	"gold" integer NOT NULL,
	"ingots" integer NOT NULL,
	"favourite_shop_id" uuid,
	"favourite_shop_name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "monthly_recaps_month" CHECK ("monthly_recaps"."month" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
	CONSTRAINT "monthly_recaps_counts" CHECK ("monthly_recaps"."visits" >= 1 AND "monthly_recaps"."gold" >= 0 AND "monthly_recaps"."ingots" >= 0),
	CONSTRAINT "monthly_recaps_shop_name" CHECK (char_length("monthly_recaps"."favourite_shop_name") BETWEEN 1 AND 120)
);
--> statement-breakpoint
ALTER TABLE "monthly_recaps" ADD CONSTRAINT "monthly_recaps_user_id_customer_profiles_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."customer_profiles"("user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "monthly_recaps" ADD CONSTRAINT "monthly_recaps_favourite_shop_id_shops_id_fk" FOREIGN KEY ("favourite_shop_id") REFERENCES "public"."shops"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "monthly_recaps_user_month_uq" ON "monthly_recaps" USING btree ("user_id","month");--> statement-breakpoint
CREATE INDEX "monthly_recaps_created_idx" ON "monthly_recaps" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "monthly_recaps_favourite_shop_idx" ON "monthly_recaps" USING btree ("favourite_shop_id");--> statement-breakpoint

-- ── grants and RLS ──────────────────────────────────────────────────────────────────────────────────────────
REVOKE ALL ON monthly_recaps FROM PUBLIC, moz_auth, moz_app;--> statement-breakpoint
REVOKE UPDATE, TRUNCATE, REFERENCES, TRIGGER ON monthly_recaps FROM moz_worker;--> statement-breakpoint
GRANT SELECT ON monthly_recaps TO moz_app;--> statement-breakpoint
ALTER TABLE monthly_recaps ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE monthly_recaps FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY monthly_recaps_own_read ON monthly_recaps AS PERMISSIVE FOR SELECT TO moz_app
  USING ((SELECT app_scope()) = 'customer' AND user_id = (SELECT app_user_id()));--> statement-breakpoint

-- ── erasure: the profile's erasing update deletes the customer's recaps ────────────────────────────────────
GRANT SELECT (id, user_id), DELETE ON monthly_recaps TO moz_erasure;--> statement-breakpoint
CREATE POLICY monthly_recaps_erasure ON monthly_recaps AS PERMISSIVE FOR ALL TO moz_erasure
  USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE FUNCTION public.monthly_recaps_erase_customer() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  DELETE FROM public.monthly_recaps r WHERE r.user_id = NEW.user_id;
  RETURN NULL;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.monthly_recaps_erase_customer() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER customer_profiles_erase_monthly_recaps AFTER UPDATE OF erased_at ON customer_profiles
  FOR EACH ROW WHEN (OLD.erased_at IS NULL AND NEW.erased_at IS NOT NULL)
  EXECUTE FUNCTION public.monthly_recaps_erase_customer();--> statement-breakpoint

-- ── retention: the worker deletes a recap only 13 months after it was made ─────────────────────────────────
CREATE FUNCTION public.monthly_recaps_retention_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF current_user = 'moz_worker' AND OLD.created_at >= now() - interval '13 months' THEN
    RAISE EXCEPTION 'monthly_recaps: the worker deletes a recap only 13 months after it was made'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN OLD;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.monthly_recaps_retention_guard() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER monthly_recaps_retention_guard BEFORE DELETE ON monthly_recaps
  FOR EACH ROW EXECUTE FUNCTION public.monthly_recaps_retention_guard();
