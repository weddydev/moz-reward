-- P3-12 weekly owner email (PRODUCT §10; ARCHITECTURE §10; COMPLIANCE §2.6, §3; rules src/lib/weekly-owner-email.ts;
-- plan docs/plans/P3-12.md; DECISIONS 7 Dec "P3-12 step D"):
-- * weekly_owner_emails: one row per shop, owner and reported week (the Monday it starts). The Monday job inserts
--   ON CONFLICT DO NOTHING and queues `email:weekly-owner` only for the rows it inserted, in the same transaction, so
--   a re-run (or a restart later in the week) queues no second mail. The send stamps sent_at; expires_at is the next
--   Monday's batch, after which an unsent mail is dropped for that week (never sent a week late).
-- * Worker-only, like job_cursors (0096): RLS forced with the worker's policy; no web or auth grants.
-- * Ids and times only. Retention (COMPLIANCE §2.6 "Weekly owner email records"): the daily purge deletes a row 90
--   days after it was made; a shop or account removed takes its rows with it (foreign keys).
-- contract: none needed (a new table).
SET lock_timeout = '5s';--> statement-breakpoint
CREATE TABLE "weekly_owner_emails" (
	"shop_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"week_of" date NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"sent_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "weekly_owner_emails_shop_id_user_id_week_of_pk" PRIMARY KEY("shop_id","user_id","week_of"),
	CONSTRAINT "weekly_owner_emails_monday" CHECK (extract(isodow FROM "weekly_owner_emails"."week_of") = 1)
);
--> statement-breakpoint
ALTER TABLE "weekly_owner_emails" ADD CONSTRAINT "weekly_owner_emails_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "weekly_owner_emails" ADD CONSTRAINT "weekly_owner_emails_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "weekly_owner_emails_user_idx" ON "weekly_owner_emails" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "weekly_owner_emails_created_idx" ON "weekly_owner_emails" USING btree ("created_at");--> statement-breakpoint

-- ── grants and RLS ──────────────────────────────────────────────────────────────────────────────────────────
REVOKE ALL ON weekly_owner_emails FROM PUBLIC, moz_auth, moz_app;--> statement-breakpoint
REVOKE TRUNCATE, REFERENCES, TRIGGER ON weekly_owner_emails FROM moz_worker;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON weekly_owner_emails TO moz_worker;--> statement-breakpoint
ALTER TABLE weekly_owner_emails ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE weekly_owner_emails FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY weekly_owner_emails_worker ON weekly_owner_emails AS PERMISSIVE FOR ALL TO moz_worker
  USING (true) WITH CHECK (true);

