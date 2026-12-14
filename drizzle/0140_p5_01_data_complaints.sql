-- P5-01 step E, C-314 (COMPLIANCE 2.5-01; docs/compliance/COMPLAINTS_PROCESS.md; plan docs/plans/p5-01.md §6 + §13,
-- security design check 14 Dec [17]–[28]): data protection complaints.
-- * A customer (moz_app, customer scope) inserts their own (user_id, about, details) only; the guard sets every
--   server value (status open, times now(); ack_due_at = created_at + 30 days for every insert) [21] and refuses a 6th unresolved
--   complaint (a per-user advisory lock serialises two at once) [25].
-- * An admin owner or support (moz_app, admin scope) reads every complaint and moves one forward only: open →
--   acknowledged → closed (closing an open one acknowledges it too), never their own [24]; the guard stamps
--   `*_by := app_user_id()` and `*_at := now()` [21]. Nothing else changes. acknowledged_by / closed_by aren't in
--   moz_app's SELECT grant [22]. No DELETE for moz_app; no shop-scope read at all.
-- * Erasure: the update that erases a customer profile (customer_erase, running as moz_erasure) removes the text of
--   every complaint of theirs, in any status; the record (subject, dates, status) stays pseudonymous [17][18].
-- * Retention: the worker (BYPASSRLS) deletes a closed complaint only 3 years after closure [26]; it also reads
--   complaints for the DSAR export and the acknowledgement alert sweep.
-- contract: none needed (a new table with its own grants, policies and triggers; nothing existing changes).
SET lock_timeout = '5s';--> statement-breakpoint
CREATE TYPE "public"."data_complaint_about" AS ENUM('export', 'deletion', 'marketing', 'shop', 'account', 'other');--> statement-breakpoint
CREATE TYPE "public"."data_complaint_status" AS ENUM('open', 'acknowledged', 'closed');--> statement-breakpoint
CREATE TABLE "data_complaints" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"about" "data_complaint_about" NOT NULL,
	"details" text,
	"details_erased_at" timestamp with time zone,
	"status" "data_complaint_status" DEFAULT 'open' NOT NULL,
	"ack_due_at" timestamp with time zone DEFAULT now() NOT NULL,
	"acknowledged_at" timestamp with time zone,
	"acknowledged_by" uuid,
	"closed_at" timestamp with time zone,
	"closed_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "data_complaints_details" CHECK (CASE WHEN "data_complaints"."details" IS NULL THEN "data_complaints"."details_erased_at" IS NOT NULL
        ELSE "data_complaints"."details_erased_at" IS NULL
          AND char_length("data_complaints"."details") BETWEEN 10
            AND 2000 END),
	CONSTRAINT "data_complaints_shape" CHECK (CASE "data_complaints"."status"
        WHEN 'open' THEN "data_complaints"."acknowledged_at" IS NULL AND "data_complaints"."acknowledged_by" IS NULL
          AND "data_complaints"."closed_at" IS NULL AND "data_complaints"."closed_by" IS NULL
        WHEN 'acknowledged' THEN "data_complaints"."acknowledged_at" IS NOT NULL AND "data_complaints"."acknowledged_by" IS NOT NULL
          AND "data_complaints"."closed_at" IS NULL AND "data_complaints"."closed_by" IS NULL
        ELSE "data_complaints"."acknowledged_at" IS NOT NULL AND "data_complaints"."acknowledged_by" IS NOT NULL
          AND "data_complaints"."closed_at" IS NOT NULL AND "data_complaints"."closed_by" IS NOT NULL END)
);
--> statement-breakpoint
ALTER TABLE "data_complaints" ADD CONSTRAINT "data_complaints_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "data_complaints_user_idx" ON "data_complaints" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "data_complaints_unresolved_due_idx" ON "data_complaints" USING btree ("ack_due_at") WHERE "data_complaints"."status" <> 'closed';--> statement-breakpoint
CREATE INDEX "data_complaints_closed_idx" ON "data_complaints" USING btree ("closed_at") WHERE "data_complaints"."status" = 'closed';--> statement-breakpoint

-- ── grants and RLS ──────────────────────────────────────────────────────────────────────────────────────────
REVOKE ALL ON data_complaints FROM PUBLIC, moz_auth, moz_app;--> statement-breakpoint
-- ALL, not only the writes: the default privileges give moz_worker table-level SELECT, which would make the column
-- grant below moot (found by the column-privilege test, P5-01 step F).
REVOKE ALL ON data_complaints FROM moz_worker;--> statement-breakpoint
-- The DSAR export, the due sweep and the retention purge read these; never who handled it (review LOW 3).
GRANT SELECT (id, user_id, about, details, status, created_at, ack_due_at, acknowledged_at, closed_at), DELETE
  ON data_complaints TO moz_worker;--> statement-breakpoint
GRANT INSERT (id, user_id, about, details) ON data_complaints TO moz_app;--> statement-breakpoint
GRANT SELECT (id, user_id, about, details, details_erased_at, status, ack_due_at, acknowledged_at, closed_at,
              created_at, updated_at)
  ON data_complaints TO moz_app;--> statement-breakpoint
-- updated_at: Drizzle sends it on every update; set_updated_at() overwrites it.
GRANT UPDATE (status, acknowledged_at, acknowledged_by, closed_at, closed_by, updated_at) ON data_complaints TO moz_app;--> statement-breakpoint
ALTER TABLE data_complaints ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE data_complaints FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY data_complaints_own_read ON data_complaints AS PERMISSIVE FOR SELECT TO moz_app
  USING ((SELECT app_scope()) = 'customer' AND user_id = (SELECT app_user_id()));--> statement-breakpoint
CREATE POLICY data_complaints_own_make ON data_complaints AS PERMISSIVE FOR INSERT TO moz_app
  WITH CHECK ((SELECT app_scope()) = 'customer' AND user_id = (SELECT app_user_id()));--> statement-breakpoint
CREATE POLICY data_complaints_admin_read ON data_complaints AS PERMISSIVE FOR SELECT TO moz_app
  USING ((SELECT app_admin_role()) IN ('owner', 'support'));--> statement-breakpoint
CREATE POLICY data_complaints_admin_progress ON data_complaints AS PERMISSIVE FOR UPDATE TO moz_app
  USING ((SELECT app_admin_role()) IN ('owner', 'support') AND user_id <> (SELECT app_user_id()))
  WITH CHECK ((SELECT app_admin_role()) IN ('owner', 'support') AND user_id <> (SELECT app_user_id()));--> statement-breakpoint

-- ── guard: server values, forward-only progress, the erasure's one change ────────────────────────────────────
CREATE FUNCTION public.data_complaints_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF current_user = 'moz_app' THEN
      NEW.status := 'open';
      NEW.created_at := now();
      NEW.updated_at := now();
      NEW.details_erased_at := NULL;
      NEW.acknowledged_at := NULL;
      NEW.acknowledged_by := NULL;
      NEW.closed_at := NULL;
      NEW.closed_by := NULL;
    END IF;
    -- The due date is the rule's, never the caller's.
    NEW.ack_due_at := NEW.created_at + interval '30 days';
    -- At most 5 unresolved per person; two at once queue on the person's lock [25].
    PERFORM pg_advisory_xact_lock(hashtextextended('data_complaints:' || NEW.user_id::text, 0));
    IF (SELECT count(*) FROM public.data_complaints c
         WHERE c.user_id = NEW.user_id AND c.status <> 'closed') >= 5 THEN
      RAISE EXCEPTION 'data_complaints: too many unresolved complaints' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  -- Only the web and the erasure may update (the worker has no UPDATE grant); the table's owner (migrations, test
  -- set-up) is not held.
  IF current_user NOT IN ('moz_app', 'moz_erasure') THEN
    RETURN NEW;
  END IF;
  -- Who, what about, the text and the dates never change, except the erasure's removal of the text.
  IF NEW.id <> OLD.id OR NEW.user_id <> OLD.user_id OR NEW.about <> OLD.about
     OR NEW.created_at <> OLD.created_at OR NEW.ack_due_at <> OLD.ack_due_at THEN
    RAISE EXCEPTION 'data_complaints: a complaint''s identity is fixed' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF current_user = 'moz_erasure' THEN
    IF NEW.details IS NOT NULL OR NEW.status <> OLD.status
       OR NEW.acknowledged_at IS DISTINCT FROM OLD.acknowledged_at
       OR NEW.acknowledged_by IS DISTINCT FROM OLD.acknowledged_by
       OR NEW.closed_at IS DISTINCT FROM OLD.closed_at OR NEW.closed_by IS DISTINCT FROM OLD.closed_by THEN
      RAISE EXCEPTION 'data_complaints: erasure only removes the text' USING ERRCODE = 'insufficient_privilege';
    END IF;
    NEW.details_erased_at := coalesce(OLD.details_erased_at, now());
    RETURN NEW;
  END IF;
  IF NEW.details IS DISTINCT FROM OLD.details OR NEW.details_erased_at IS DISTINCT FROM OLD.details_erased_at THEN
    RAISE EXCEPTION 'data_complaints: the text is fixed' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF current_user = 'moz_app' THEN
    IF (SELECT app_admin_role()) IS NULL OR (SELECT app_admin_role()) NOT IN ('owner', 'support')
       OR OLD.user_id = (SELECT app_user_id()) THEN
      RAISE EXCEPTION 'data_complaints: only an admin owner or support moves someone else''s complaint on'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NOT ((OLD.status = 'open' AND NEW.status IN ('acknowledged', 'closed'))
            OR (OLD.status = 'acknowledged' AND NEW.status = 'closed')) THEN
      RAISE EXCEPTION 'data_complaints: a complaint only moves forward' USING ERRCODE = 'check_violation';
    END IF;
    IF OLD.status = 'open' THEN
      NEW.acknowledged_at := now();
      NEW.acknowledged_by := (SELECT app_user_id());
    ELSE
      NEW.acknowledged_at := OLD.acknowledged_at;
      NEW.acknowledged_by := OLD.acknowledged_by;
    END IF;
    IF NEW.status = 'closed' THEN
      NEW.closed_at := now();
      NEW.closed_by := (SELECT app_user_id());
    ELSE
      NEW.closed_at := NULL;
      NEW.closed_by := NULL;
    END IF;
    NEW.updated_at := now();
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.data_complaints_guard() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER data_complaints_guard BEFORE INSERT OR UPDATE ON data_complaints
  FOR EACH ROW EXECUTE FUNCTION public.data_complaints_guard();--> statement-breakpoint
CREATE TRIGGER data_complaints_set_updated_at BEFORE UPDATE ON data_complaints
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint

-- ── erasure: the account's erasing update removes the text of its complaints [17][18] ───────────────────────
-- On users, not customer_profiles: any signed-in account may complain, and one with no profile (never joined a shop)
-- is erased too (security review HIGH 1). customer_erase (moz_erasure) is the only role whose erasing update
-- succeeds here: another writer of users.erased_at has no grant on data_complaints and is refused (safe failure).
GRANT SELECT (id, user_id, details, details_erased_at), UPDATE (details, details_erased_at)
  ON data_complaints TO moz_erasure;--> statement-breakpoint
CREATE POLICY data_complaints_erasure ON data_complaints AS PERMISSIVE FOR ALL TO moz_erasure
  USING (true) WITH CHECK (details IS NULL);--> statement-breakpoint
CREATE FUNCTION public.data_complaints_erase_text() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  UPDATE public.data_complaints c SET details = NULL
   WHERE c.user_id = NEW.id AND c.details IS NOT NULL;
  RETURN NULL;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.data_complaints_erase_text() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER users_erase_complaints AFTER UPDATE OF erased_at ON users
  FOR EACH ROW WHEN (OLD.erased_at IS NULL AND NEW.erased_at IS NOT NULL)
  EXECUTE FUNCTION public.data_complaints_erase_text();--> statement-breakpoint

-- ── retention: the worker deletes a closed complaint 3 years after closure, nothing sooner [26] ───────────────
CREATE FUNCTION public.data_complaints_retention_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF current_user = 'moz_worker' AND NOT (OLD.status = 'closed' AND OLD.closed_at < now() - interval '3 years') THEN
    RAISE EXCEPTION 'data_complaints: the worker deletes a complaint only 3 years after it was closed'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN OLD;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.data_complaints_retention_guard() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER data_complaints_retention_guard BEFORE DELETE ON data_complaints
  FOR EACH ROW EXECUTE FUNCTION public.data_complaints_retention_guard();
