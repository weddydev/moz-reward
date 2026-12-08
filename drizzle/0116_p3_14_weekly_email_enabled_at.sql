-- P3-14 (FOLLOWUPS weekly unsubscribe security review LOW 2): a one-click unsubscribe token can't be revoked for its 60
-- days, so a leaked mail's link could turn the weekly email off again each time the owner turned it back on. The shop
-- now records when `weekly_email` last went from off to on, and the unsubscribe refuses tokens minted before that
-- (src/server/services/weekly-unsubscribe.ts). Kept by the database for every role: set on that flip, NULL on insert,
-- otherwise always the stored value, so no caller (owner, worker, admin) writes it. `shops_team_guard` doesn't list it
-- as owner-writable, so an owner's direct write is refused before this trigger runs (BEFORE triggers fire by name:
-- shops_team_guard < shops_weekly_email_enabled_at). Nullable, no default: existing rows have no limit.
-- contract: none needed (a new nullable column and a trigger; the code that reads it ships with it).
SET lock_timeout = '5s';--> statement-breakpoint
ALTER TABLE "shops" ADD COLUMN "weekly_email_enabled_at" timestamp with time zone;--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.shops_weekly_email_enabled_at() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.weekly_email_enabled_at := NULL;
  ELSIF NEW.weekly_email AND NOT OLD.weekly_email THEN
    NEW.weekly_email_enabled_at := now();
  ELSE
    NEW.weekly_email_enabled_at := OLD.weekly_email_enabled_at;
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.shops_weekly_email_enabled_at() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER shops_weekly_email_enabled_at BEFORE INSERT OR UPDATE ON shops
  FOR EACH ROW EXECUTE FUNCTION shops_weekly_email_enabled_at();
