-- P3-02b review help, built-in draft writer (security design check 5 Dec 2026, HIGH-1; DECISIONS 5 Dec "P3-02b"):
-- * The £ spend cap is gone with the outside provider: its content_settings row 'ai_daily_cap_pence' and 0083's three
--   policies are dropped.
-- * content_settings 'review_help_daily_per_user' (drafts per customer per UK day) is written by the admin owner
--   only, RESTRICTIVE per command as in 0083, so every role keeps reading it and moderators keep the other keys.
-- * The trigger refuses any value but a whole number 1..20, so a bad write can never fall back to the default.
SET lock_timeout = '5s';--> statement-breakpoint
DROP POLICY IF EXISTS content_settings_ai_cap_insert ON content_settings;--> statement-breakpoint
DROP POLICY IF EXISTS content_settings_ai_cap_update ON content_settings;--> statement-breakpoint
DROP POLICY IF EXISTS content_settings_ai_cap_delete ON content_settings;--> statement-breakpoint
-- contract: no code of this release reads the row; old code rolled back reads a missing cap as 0, so it refuses (fails closed).
-- Under FORCE RLS this matches no row as moz_owner (KI-309); it relies on none existing: the row was only written when the
-- flag was switched on, which needed a key no environment ever had, and no seed writes it.
DELETE FROM content_settings WHERE key = 'ai_daily_cap_pence';--> statement-breakpoint
CREATE POLICY content_settings_review_help_daily_insert ON content_settings AS RESTRICTIVE FOR INSERT TO moz_app
  WITH CHECK (key <> 'review_help_daily_per_user' OR (SELECT app_admin_role()) = 'owner');--> statement-breakpoint
CREATE POLICY content_settings_review_help_daily_update ON content_settings AS RESTRICTIVE FOR UPDATE TO moz_app
  USING (key <> 'review_help_daily_per_user' OR (SELECT app_admin_role()) = 'owner')
  WITH CHECK (key <> 'review_help_daily_per_user' OR (SELECT app_admin_role()) = 'owner');--> statement-breakpoint
CREATE POLICY content_settings_review_help_daily_delete ON content_settings AS RESTRICTIVE FOR DELETE TO moz_app
  USING (key <> 'review_help_daily_per_user' OR (SELECT app_admin_role()) = 'owner');--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.content_settings_review_help_daily_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  -- Nested so the cast runs only after the pattern matched.
  IF NEW.value IS NOT NULL AND jsonb_typeof(NEW.value) = 'number' AND (NEW.value #>> '{}') ~ '^[0-9]{1,2}$' THEN
    IF (NEW.value #>> '{}')::integer BETWEEN 1 AND 20 THEN
      RETURN NEW;
    END IF;
  END IF;
  RAISE EXCEPTION 'review_help_daily_per_user must be a whole number 1..20'
    USING ERRCODE = 'check_violation', CONSTRAINT = 'content_settings_review_help_daily_valid';
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.content_settings_review_help_daily_guard() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER content_settings_review_help_daily_valid
  BEFORE INSERT OR UPDATE OF key, value ON content_settings
  FOR EACH ROW WHEN (NEW.key = 'review_help_daily_per_user')
  EXECUTE FUNCTION public.content_settings_review_help_daily_guard();
