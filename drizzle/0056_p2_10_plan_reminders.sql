-- P2-10 (PRODUCT §15; plan docs/phases/P2-10-plan.md §2). Two parts.
-- 1. plan_reminders: the daily plan job's record of each renewal reminder it sent (14, 7 and 1 days before the
--    expiry, once per shop and expiry date). Worker-only, like points_expiry_warnings (0031): the web role keeps no
--    grant except an admin read (RLS on, deny by default otherwise).
-- 2. plans.expiry_set_on: the UK day the current expiry was set (activation: the default; renewal: the admin's
--    UPDATE sets it with the new expiry, so moz_app gets that column's UPDATE). Reminders whose day had already
--    passed by then are never sent. Existing rows take the latest payment's UK day, else the plan's start; the
--    backfill runs with plans_guard off (it refuses an UPDATE that doesn't move the expiry later).
-- contract: none needed (new table; a column with a stable default is a catalogue-only change; the backfill
-- touches the handful of plans that exist before launch).
SET lock_timeout = '5s';--> statement-breakpoint
CREATE TABLE "plan_reminders" (
	"shop_id" uuid NOT NULL,
	"expires_on" date NOT NULL,
	"days_before" smallint NOT NULL,
	"sent_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "plan_reminders_shop_id_expires_on_days_before_pk" PRIMARY KEY("shop_id","expires_on","days_before"),
	CONSTRAINT "plan_reminders_days" CHECK ("plan_reminders"."days_before" IN (14, 7, 1))
);
--> statement-breakpoint
ALTER TABLE "plans" ADD COLUMN "expiry_set_on" date DEFAULT (now() AT TIME ZONE 'Europe/London')::date NOT NULL;--> statement-breakpoint
ALTER TABLE "plan_reminders" ADD CONSTRAINT "plan_reminders_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE plans DISABLE TRIGGER plans_guard;--> statement-breakpoint
UPDATE plans p SET expiry_set_on = coalesce(
  (SELECT (max(y.created_at) AT TIME ZONE 'Europe/London')::date FROM payments y WHERE y.shop_id = p.shop_id),
  p.starts_on);--> statement-breakpoint
ALTER TABLE plans ENABLE TRIGGER plans_guard;--> statement-breakpoint
GRANT UPDATE (expiry_set_on) ON plans TO moz_app;--> statement-breakpoint
REVOKE ALL ON plan_reminders FROM PUBLIC, moz_app, moz_auth;--> statement-breakpoint
ALTER TABLE plan_reminders ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE plan_reminders FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY plan_reminders_admin_read ON plan_reminders AS PERMISSIVE FOR SELECT TO moz_app
  USING ((SELECT app_is_admin()));--> statement-breakpoint
GRANT SELECT ON plan_reminders TO moz_app;
