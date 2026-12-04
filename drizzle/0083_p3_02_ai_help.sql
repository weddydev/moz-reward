-- P3-02 AI review help (docs/phases/P3-02-plan.md §4):
-- * feedback.ai_used: an AI draft was in the note when it was sent. The draft itself is never stored.
-- * content_settings 'ai_daily_cap_pence' (the daily spend cap) is written by the admin owner only, like 'award_cap'
--   (0029): RESTRICTIVE per command, so every role keeps reading it and moderators keep the other keys.
SET lock_timeout = '5s';--> statement-breakpoint
ALTER TABLE "feedback" ADD COLUMN "ai_used" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE POLICY content_settings_ai_cap_insert ON content_settings AS RESTRICTIVE FOR INSERT TO moz_app
  WITH CHECK (key <> 'ai_daily_cap_pence' OR (SELECT app_admin_role()) = 'owner');--> statement-breakpoint
CREATE POLICY content_settings_ai_cap_update ON content_settings AS RESTRICTIVE FOR UPDATE TO moz_app
  USING (key <> 'ai_daily_cap_pence' OR (SELECT app_admin_role()) = 'owner')
  WITH CHECK (key <> 'ai_daily_cap_pence' OR (SELECT app_admin_role()) = 'owner');--> statement-breakpoint
CREATE POLICY content_settings_ai_cap_delete ON content_settings AS RESTRICTIVE FOR DELETE TO moz_app
  USING (key <> 'ai_daily_cap_pence' OR (SELECT app_admin_role()) = 'owner');
