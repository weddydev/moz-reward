-- TEMPORARY (T-34, removed after P6-01). Creates moz_shop_import, the role `shop-move import` works as
-- (docs/plans/fu-B-p601tool.md §2). Run as the superuser, inside the app database, right before a dry run or an
-- import; shop-import-role-drop.sql takes it away right after, whatever happened. It must never be there otherwise:
-- anything holding moz_worker's login could use it, and a backup taken meanwhile can't be restored.
--   psql -X -v ON_ERROR_STOP=1 -d moz -f shop-import-role.sql
-- Stops when the role is there already (a leftover): drop it first, then find out why. All or nothing.
-- Plain SQL, no psql commands: the integration tests run this same file. The UPDATE columns are compared with
-- src/server/shop-move/plan.ts (tests/integration/shop-move-role.test.ts).
BEGIN;

CREATE ROLE moz_shop_import WITH NOLOGIN NOSUPERUSER BYPASSRLS NOINHERIT NOCREATEROLE NOCREATEDB NOREPLICATION;
GRANT USAGE ON SCHEMA public TO moz_shop_import;

-- What the move writes, and reads back for its checks. No DELETE and no TRUNCATE anywhere.
GRANT SELECT, INSERT ON
  users, customer_profiles, age_refusals, shops, uploads, shop_gallery, shop_hours, shop_closures,
  suggestion_settings, referral_settings, plans, plan_reminders, applications, shop_staff, loyalty_programs, offers,
  memberships, marketing_consents, point_requests, receipts, shop_receipt_counters, ledger_entries, rewards,
  redemption_codes, referral_codes, referrals, points_expiry_warnings, notification_preferences,
  notification_category_consents, staff_invites, audit_logs
  TO moz_shop_import;

-- Single columns only: with UPDATE on all of `shops` it could set any status (shops_status_guard lets it pass).
GRANT UPDATE (expires_at) ON rewards TO moz_shop_import;
GRANT UPDATE (logo_url, cover_url, logo_upload_id, cover_upload_id) ON shops TO moz_shop_import;
GRANT UPDATE (last_number) ON shop_receipt_counters TO moz_shop_import;

-- `terse` keeps a failed row's values out of the server log; only a superuser may set it otherwise.
GRANT SET ON PARAMETER log_error_verbosity TO moz_shop_import;

-- The worker gets nothing from it until it says SET ROLE, and can't pass it on.
GRANT moz_shop_import TO moz_worker WITH ADMIN FALSE, INHERIT FALSE, SET TRUE;

COMMIT;
