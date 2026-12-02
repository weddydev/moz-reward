-- P2-08: shop applications from the public /join page (PRODUCT §15).
-- An anonymous visitor writes them under the public scope (moz_app, app.scope = 'public'), so the table keeps the
-- rules itself: the web role may only INSERT the form's columns (never read, change or date a row), one email gets
-- one application in any 24 hours (exclusion constraint on email + [created_at, dedupe_until), both set by
-- defaults), one form load inserts once (unique submission_id). The confirmation mail goes through the outbox in
-- the same transaction: the public scope may append exactly one job, email:application-received (policy below;
-- the job's handler reads the row as the system and sends at most once).
SET lock_timeout = '5s';--> statement-breakpoint
CREATE EXTENSION IF NOT EXISTS btree_gist;--> statement-breakpoint
CREATE TABLE "applications" (
	"id" uuid PRIMARY KEY NOT NULL,
	"email" text NOT NULL,
	"business_name" text NOT NULL,
	"plan" text NOT NULL,
	"payload" jsonb NOT NULL,
	"submission_id" uuid NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"terms_accepted_at" timestamp with time zone NOT NULL,
	"dedupe_until" timestamp with time zone DEFAULT now() + interval '24 hours' NOT NULL,
	"confirmation_sent_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "applications_submissionId_unique" UNIQUE("submission_id"),
	CONSTRAINT "applications_email_lower" CHECK ("applications"."email" = lower(btrim("applications"."email"))),
	CONSTRAINT "applications_email_length" CHECK (length("applications"."email") BETWEEN 3 AND 254),
	CONSTRAINT "applications_business_name_length" CHECK (length("applications"."business_name") BETWEEN 1 AND 80),
	CONSTRAINT "applications_plan" CHECK ("applications"."plan" IN ('monthly', 'lifetime')),
	CONSTRAINT "applications_status" CHECK ("applications"."status" IN ('pending', 'approved', 'rejected')),
	CONSTRAINT "applications_payload_shape" CHECK (jsonb_typeof("applications"."payload") = 'object' AND octet_length("applications"."payload"::text) <= 8192),
	CONSTRAINT "applications_dedupe_window" CHECK ("applications"."dedupe_until" > "applications"."created_at")
);
--> statement-breakpoint
CREATE INDEX "applications_status_created_idx" ON "applications" USING btree ("status","created_at");--> statement-breakpoint
-- One application per email in any 24 hours (P2-08 AC), whatever its status: atomic under concurrent submits.
ALTER TABLE "applications" ADD CONSTRAINT "applications_one_per_email_per_day"
  EXCLUDE USING gist ("email" WITH =, tstzrange("created_at", "dedupe_until") WITH &&);--> statement-breakpoint
CREATE TRIGGER applications_set_updated_at BEFORE UPDATE ON applications
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint

-- Privileges and RLS. moz_app: INSERT of the form's columns only (no SELECT, so ON CONFLICT DO NOTHING is the only
-- conflict answer it gets; the times, status and confirmation stamp come from defaults or the worker). moz_auth
-- and PUBLIC: nothing. moz_worker (BYPASSRLS) reads the row and stamps the confirmation. Admin reads: P2-09.
REVOKE ALL ON applications FROM PUBLIC, moz_app, moz_auth;--> statement-breakpoint
GRANT INSERT (id, email, business_name, plan, payload, submission_id, terms_accepted_at) ON applications TO moz_app;--> statement-breakpoint
REVOKE TRUNCATE, REFERENCES, TRIGGER ON applications FROM moz_worker;--> statement-breakpoint
ALTER TABLE applications ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE applications FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY applications_public_insert ON applications AS PERMISSIVE FOR INSERT TO moz_app
  WITH CHECK ((SELECT app_scope()) = 'public' AND status = 'pending' AND confirmation_sent_at IS NULL);--> statement-breakpoint

-- Outbox: a public scope may append one job, the application's confirmation mail, and nothing else. The check is
-- widened to the 'public' kind (NOT VALID: locking rules; every existing row already passes the narrower one).
ALTER TABLE "outbox" DROP CONSTRAINT "outbox_scope_kind";--> statement-breakpoint
ALTER TABLE "outbox" ADD CONSTRAINT "outbox_scope_kind" CHECK ("outbox"."scope_kind" IN ('customer', 'shop', 'admin', 'auth', 'system', 'public')) NOT VALID;--> statement-breakpoint
CREATE POLICY outbox_public_append ON outbox AS PERMISSIVE FOR INSERT TO moz_app WITH CHECK (
  scope_kind = 'public' AND (SELECT app_scope()) = 'public'
  AND scope_user_id IS NULL AND scope_shop_id IS NULL AND scope_role IS NULL
  AND queue = 'email' AND job_name = 'application-received');
