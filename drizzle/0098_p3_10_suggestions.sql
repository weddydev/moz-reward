-- P3-10 Suggestions inbox: birthdays and win-back (PRODUCT §10, §14; COMPLIANCE §1, §2.6, §3; rules src/lib/suggestions.ts;
-- DECISIONS 5 Dec "P3-10"):
-- * suggestions: one draft private offer per shop, member, kind and cycle (suggestions_cycle_uq makes the jobs'
--   re-runs no-ops). Only the jobs (moz_worker) insert. The shop's team, or an admin's read-only view of the shop,
--   reads its own; only the owner decides one (Send, Edit and send, Skip, or a send-time check that closes it), once.
-- * suggestions_guard: shop, member, kind, cycle and expiry never change; a decided suggestion never changes; from the
--   web, an open one moves to a decision in one step stamped now(), keeps its draft unless it is sent (Edit and send),
--   and is `sent` only with a private offer of the same shop.
-- * suggestion_settings: the owner's win-back threshold (30/60/90, default 60) and saved templates; the team reads it.
-- * Erasure (COMPLIANCE §2.7): the update that erases a customer profile deletes that customer's suggestions (a
--   birthday draft dates their birthday) in the erasure's own transaction, by trigger, so customer_erase isn't replaced.
-- * Retention (COMPLIANCE §2.6 "Suggestions"): the daily purge deletes a suggestion 12 months after it was made;
--   suggestions_retention_guard stops the worker deleting one sooner.
-- contract: none needed (two new tables; the DELETE is inside the erasure trigger's function, on the new table only).
SET lock_timeout = '5s';--> statement-breakpoint
CREATE TABLE "suggestion_settings" (
	"shop_id" uuid PRIMARY KEY NOT NULL,
	"winback_days" smallint DEFAULT 60 NOT NULL,
	"birthday_title" text,
	"birthday_description" text,
	"birthday_terms" text,
	"birthday_valid_days" smallint,
	"winback_title" text,
	"winback_description" text,
	"winback_terms" text,
	"winback_valid_days" smallint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "suggestion_settings_winback_days" CHECK ("suggestion_settings"."winback_days" IN (30, 60, 90)),
	CONSTRAINT "suggestion_settings_birthday_template" CHECK (("suggestion_settings"."birthday_title" IS NULL) = ("suggestion_settings"."birthday_description" IS NULL) AND ("suggestion_settings"."birthday_title" IS NULL) = ("suggestion_settings"."birthday_valid_days" IS NULL)
      AND ("suggestion_settings"."birthday_terms" IS NULL OR "suggestion_settings"."birthday_title" IS NOT NULL)
      AND ("suggestion_settings"."birthday_title" IS NULL OR char_length("suggestion_settings"."birthday_title") BETWEEN 1 AND 60)
      AND ("suggestion_settings"."birthday_description" IS NULL OR char_length("suggestion_settings"."birthday_description") BETWEEN 1 AND 300)
      AND ("suggestion_settings"."birthday_terms" IS NULL OR char_length("suggestion_settings"."birthday_terms") BETWEEN 1 AND 500)
      AND ("suggestion_settings"."birthday_valid_days" IS NULL OR "suggestion_settings"."birthday_valid_days" BETWEEN 1 AND 30)),
	CONSTRAINT "suggestion_settings_winback_template" CHECK (("suggestion_settings"."winback_title" IS NULL) = ("suggestion_settings"."winback_description" IS NULL) AND ("suggestion_settings"."winback_title" IS NULL) = ("suggestion_settings"."winback_valid_days" IS NULL)
      AND ("suggestion_settings"."winback_terms" IS NULL OR "suggestion_settings"."winback_title" IS NOT NULL)
      AND ("suggestion_settings"."winback_title" IS NULL OR char_length("suggestion_settings"."winback_title") BETWEEN 1 AND 60)
      AND ("suggestion_settings"."winback_description" IS NULL OR char_length("suggestion_settings"."winback_description") BETWEEN 1 AND 300)
      AND ("suggestion_settings"."winback_terms" IS NULL OR char_length("suggestion_settings"."winback_terms") BETWEEN 1 AND 500)
      AND ("suggestion_settings"."winback_valid_days" IS NULL OR "suggestion_settings"."winback_valid_days" BETWEEN 1 AND 30))
);
--> statement-breakpoint
CREATE TABLE "suggestions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"shop_id" uuid NOT NULL,
	"membership_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"cycle" date NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"title" text NOT NULL,
	"description" text NOT NULL,
	"terms" text,
	"valid_days" smallint NOT NULL,
	"expires_at" timestamp with time zone,
	"offer_id" uuid,
	"decided_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "suggestions_kind" CHECK ("suggestions"."kind" IN ('birthday', 'winback')),
	CONSTRAINT "suggestions_status_shape" CHECK ("suggestions"."status" IN ('open', 'sent', 'skipped', 'not_sent', 'withdrawn', 'expired')
          AND ("suggestions"."status" = 'open') = ("suggestions"."decided_at" IS NULL)
          AND ("suggestions"."offer_id" IS NULL OR "suggestions"."status" = 'sent')),
	CONSTRAINT "suggestions_expiry" CHECK (("suggestions"."kind" = 'birthday') = ("suggestions"."expires_at" IS NOT NULL)),
	CONSTRAINT "suggestions_draft" CHECK (char_length("suggestions"."title") BETWEEN 1 AND 60
          AND char_length("suggestions"."description") BETWEEN 1 AND 300
          AND ("suggestions"."terms" IS NULL OR char_length("suggestions"."terms") BETWEEN 1 AND 500)
          AND "suggestions"."valid_days" BETWEEN 1 AND 30)
);
--> statement-breakpoint
ALTER TABLE "suggestion_settings" ADD CONSTRAINT "suggestion_settings_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "suggestions" ADD CONSTRAINT "suggestions_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "suggestions" ADD CONSTRAINT "suggestions_membership_id_memberships_id_fk" FOREIGN KEY ("membership_id") REFERENCES "public"."memberships"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "suggestions" ADD CONSTRAINT "suggestions_offer_id_offers_id_fk" FOREIGN KEY ("offer_id") REFERENCES "public"."offers"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "suggestions_cycle_uq" ON "suggestions" USING btree ("shop_id","membership_id","kind","cycle");--> statement-breakpoint
CREATE INDEX "suggestions_shop_status_idx" ON "suggestions" USING btree ("shop_id","status","created_at");--> statement-breakpoint
CREATE INDEX "suggestions_member_decided_idx" ON "suggestions" USING btree ("membership_id","kind","decided_at");--> statement-breakpoint
CREATE INDEX "suggestions_created_idx" ON "suggestions" USING btree ("created_at");--> statement-breakpoint

-- ── grants and RLS ──────────────────────────────────────────────────────────────────────────────────────────
REVOKE ALL ON suggestions, suggestion_settings FROM PUBLIC, moz_auth, moz_app;--> statement-breakpoint
REVOKE TRUNCATE, REFERENCES, TRIGGER ON suggestions, suggestion_settings FROM moz_worker;--> statement-breakpoint
GRANT SELECT ON suggestions TO moz_app;--> statement-breakpoint
GRANT UPDATE (status, title, description, terms, valid_days, offer_id, decided_at, updated_at) ON suggestions TO moz_app;--> statement-breakpoint
GRANT SELECT, INSERT ON suggestion_settings TO moz_app;--> statement-breakpoint
GRANT UPDATE (winback_days, birthday_title, birthday_description, birthday_terms, birthday_valid_days, winback_title,
  winback_description, winback_terms, winback_valid_days, updated_at) ON suggestion_settings TO moz_app;--> statement-breakpoint
ALTER TABLE suggestions ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE suggestions FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE suggestion_settings ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE suggestion_settings FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY suggestions_team_read ON suggestions AS PERMISSIVE FOR SELECT TO moz_app
  USING (shop_id = (SELECT app_read_shop_id()));--> statement-breakpoint
CREATE POLICY suggestions_owner_decide ON suggestions AS PERMISSIVE FOR UPDATE TO moz_app
  USING (shop_id = (SELECT app_shop_id()) AND (SELECT app_shop_role()) = 'owner')
  WITH CHECK (shop_id = (SELECT app_shop_id()) AND (SELECT app_shop_role()) = 'owner');--> statement-breakpoint
CREATE POLICY suggestion_settings_team_read ON suggestion_settings AS PERMISSIVE FOR SELECT TO moz_app
  USING (shop_id = (SELECT app_read_shop_id()));--> statement-breakpoint
CREATE POLICY suggestion_settings_owner_insert ON suggestion_settings AS PERMISSIVE FOR INSERT TO moz_app
  WITH CHECK (shop_id = (SELECT app_shop_id()) AND (SELECT app_shop_role()) = 'owner');--> statement-breakpoint
CREATE POLICY suggestion_settings_owner_update ON suggestion_settings AS PERMISSIVE FOR UPDATE TO moz_app
  USING (shop_id = (SELECT app_shop_id()) AND (SELECT app_shop_role()) = 'owner')
  WITH CHECK (shop_id = (SELECT app_shop_id()) AND (SELECT app_shop_role()) = 'owner');--> statement-breakpoint
CREATE TRIGGER suggestions_set_updated_at BEFORE UPDATE ON suggestions
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
CREATE TRIGGER suggestion_settings_set_updated_at BEFORE UPDATE ON suggestion_settings
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint

-- ── the guard ───────────────────────────────────────────────────────────────────────────────────────────────
CREATE FUNCTION public.suggestions_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF (NEW.id, NEW.shop_id, NEW.membership_id, NEW.kind, NEW.cycle, NEW.expires_at, NEW.created_at)
     IS DISTINCT FROM (OLD.id, OLD.shop_id, OLD.membership_id, OLD.kind, OLD.cycle, OLD.expires_at, OLD.created_at) THEN
    RAISE EXCEPTION 'suggestions: a suggestion''s shop, member, kind, cycle and expiry never change'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF OLD.status <> 'open' THEN
    IF (to_jsonb(NEW) - 'updated_at') IS DISTINCT FROM (to_jsonb(OLD) - 'updated_at') THEN
      RAISE EXCEPTION 'suggestions: a decided suggestion does not change'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
  END IF;
  IF current_user = 'moz_app' THEN
    IF NEW.status = 'open' OR NEW.decided_at IS DISTINCT FROM now() THEN
      RAISE EXCEPTION 'suggestions: the owner decides an open suggestion in one step, now'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NEW.status <> 'sent'
       AND (NEW.title, NEW.description, NEW.terms, NEW.valid_days)
           IS DISTINCT FROM (OLD.title, OLD.description, OLD.terms, OLD.valid_days) THEN
      RAISE EXCEPTION 'suggestions: only a sent suggestion keeps an edited draft'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NEW.status = 'sent' AND NOT EXISTS (
         SELECT 1 FROM public.offers o
          WHERE o.id = NEW.offer_id AND o.shop_id = NEW.shop_id AND o.audience::text = 'private') THEN
      RAISE EXCEPTION 'suggestions: a sent suggestion names its shop''s private offer'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.suggestions_guard() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER suggestions_guard BEFORE UPDATE ON suggestions
  FOR EACH ROW EXECUTE FUNCTION public.suggestions_guard();--> statement-breakpoint

-- ── erasure: the profile's erasing update deletes the customer's suggestions ───────────────────────────────
GRANT SELECT (id, membership_id), DELETE ON suggestions TO moz_erasure;--> statement-breakpoint
CREATE POLICY suggestions_erasure ON suggestions AS PERMISSIVE FOR ALL TO moz_erasure
  USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE FUNCTION public.suggestions_erase_member() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  DELETE FROM public.suggestions s
   WHERE s.membership_id IN (SELECT m.id FROM public.memberships m WHERE m.user_id = NEW.user_id);
  RETURN NULL;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.suggestions_erase_member() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER customer_profiles_erase_suggestions AFTER UPDATE OF erased_at ON customer_profiles
  FOR EACH ROW WHEN (OLD.erased_at IS NULL AND NEW.erased_at IS NOT NULL)
  EXECUTE FUNCTION public.suggestions_erase_member();--> statement-breakpoint

-- ── retention: the worker deletes a suggestion only 12 months after it was made ─────────────────────────────
CREATE FUNCTION public.suggestions_retention_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF current_user = 'moz_worker' AND OLD.created_at >= now() - interval '12 months' THEN
    RAISE EXCEPTION 'suggestions: the worker deletes a suggestion only 12 months after it was made'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN OLD;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.suggestions_retention_guard() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER suggestions_retention_guard BEFORE DELETE ON suggestions
  FOR EACH ROW EXECUTE FUNCTION public.suggestions_retention_guard();
