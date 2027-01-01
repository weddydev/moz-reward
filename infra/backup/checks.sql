-- Checks a restored copy of the app database (P0-15 D). Run by infra/host/moz-backup's monthly restore drill in
-- a scratch container and by `pnpm backup:verify` against a scratch database on a laptop, always as a superuser:
--   psql -X -v ON_ERROR_STOP=1 [-v expected_migrations=<n>] -d <restored db> -f checks.sql
-- Each line printed is `check|result|detail`. A failed check raises, so psql exits non-zero and nothing after it
-- runs; the last line is `all|pass|...` only when every check passed. Read-only apart from one temporary function.
\set QUIET on
\set ON_ERROR_STOP on
\pset format unaligned
\pset tuples_only on
\pset footer off
SET client_min_messages = warning;
\if :{?expected_migrations}
\else
\set expected_migrations ''
\endif

CREATE FUNCTION pg_temp.backup_check(name text, ok boolean, detail text) RETURNS text
LANGUAGE plpgsql AS $$
BEGIN
  IF ok IS NOT TRUE THEN
    RAISE EXCEPTION 'backup check failed: % (%)', name, detail;
  END IF;
  RETURN name || '|pass|' || detail;
END;
$$;

-- 1. Migration head: every migration of the source is there (the drill passes the source's count).
SELECT pg_temp.backup_check('migrations',
         n > 0 AND (:'expected_migrations' = '' OR n = nullif(:'expected_migrations', '')::int),
         n || ' applied' || CASE WHEN :'expected_migrations' = '' THEN '' ELSE ', expected ' || :'expected_migrations' END)
  FROM (SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations) m;

-- 2. Row-Level Security: every table is ENABLE + FORCE with at least one policy, except the tables a migration
--    declared global (`-- rls: global`, kept in step by scripts/backup-checks.test.ts) and PostGIS's own.
--    Partitions (P1-10) are reached only through their parent's policies: ENABLE + FORCE, no policy needed,
--    and no web-role privilege at all.
SELECT pg_temp.backup_check('rls',
         count(*) = 0,
         coalesce('missing on ' || string_agg(c.relname, ', ' ORDER BY c.relname), 'every app table'))
  FROM pg_class c
 WHERE c.relnamespace = 'public'::regnamespace
   AND c.relkind IN ('r', 'p')
   AND c.relname NOT IN ('failed_jobs', 'job_heartbeats', 'spatial_ref_sys')
   AND NOT (c.relrowsecurity AND c.relforcerowsecurity
            AND CASE WHEN c.relispartition
                  THEN NOT has_table_privilege('moz_app', c.oid, 'SELECT, INSERT, UPDATE, DELETE')
                   AND NOT has_table_privilege('moz_auth', c.oid, 'SELECT, INSERT, UPDATE, DELETE')
                  ELSE EXISTS (SELECT 1 FROM pg_policy p WHERE p.polrelid = c.oid) END);

-- 3. Foreign keys: all restored as validated (pg_restore re-checks each one when it adds it).
SELECT pg_temp.backup_check('foreign-keys',
         count(*) FILTER (WHERE NOT convalidated) = 0,
         count(*) || ' foreign keys, ' || count(*) FILTER (WHERE NOT convalidated) || ' not validated')
  FROM pg_constraint
 WHERE contype = 'f' AND connamespace = 'public'::regnamespace;

-- 4. Grants and definer functions came back as they were (a restore without roles or ACLs would differ).
SELECT pg_temp.backup_check('grants',
         has_table_privilege('moz_app', 'public.users', 'SELECT')
         AND NOT has_table_privilege('moz_app', 'public.job_heartbeats', 'SELECT')
         AND NOT has_table_privilege('moz_app', 'public.failed_jobs', 'SELECT')
         AND NOT has_table_privilege('moz_app', 'public.outbox', 'DELETE')
         AND NOT has_function_privilege('moz_app', 'public.record_backup_heartbeat(text)', 'EXECUTE')
         AND NOT has_function_privilege('moz_worker', 'public.record_backup_heartbeat(text)', 'EXECUTE')
         AND NOT has_function_privilege('moz_app', 'public.apply_left_forfeit(uuid, timestamptz, uuid)', 'EXECUTE')
         AND NOT has_function_privilege('moz_auth', 'public.apply_left_forfeit(uuid, timestamptz, uuid)', 'EXECUTE')
         AND NOT has_function_privilege('moz_app', 'public.ensure_notifications_partitions(integer)', 'EXECUTE')
         AND NOT has_function_privilege('moz_app', 'public.ensure_audit_partitions(integer)', 'EXECUTE')
         AND NOT has_table_privilege('moz_app', 'public.audit_logs', 'DELETE'),
         'app roles keep their grants and nothing more');
SELECT pg_temp.backup_check('definer-functions',
         -- moz_rls owns the helpers; moz_partitions owns only the notifications partition functions (P1-10;
         -- the 12-month drop, P2-13 step F) and the audit_logs ones (P2-13 step F2);
         -- moz_forfeit only the rejoin forfeit (P1-13); moz_rls_phone only the phone search and reveal (P2-03);
         -- moz_invite only the staff team definers (P2-04); moz_reward_pause only the C-109 reward restore and
         -- moz_viewas_end only the view-as sign-out cleanup (P2-12); moz_account_block only the admin block and
         -- unblock, moz_data_request only the DSAR download, its identity reads and the 90-day
         -- clean-up of sessions' device signals (P5-14), moz_account_recovery only the account recovery definers and
         -- moz_erasure only the erasure and its pre-check (P2-13); moz_admin_team only
         -- the admin team definers (and the audit log's actor names) and moz_admin_2fa_reset only the admin
         -- and shop team second-factor resets and the emailed password resets (P5-14); moz_audit_customer only the customer page's audit history;
         -- moz_ops_admin only the
         -- System page's failed-job definers and moz_admin_overview only the Overview's aggregates (P2-15);
         -- moz_push only the push subscription move (P3-07); moz_referral only the referral attribution (P3-11);
         -- moz_game only a game start's facts, the best score and the fraud monitor's void (P4-08), moz_game_board only the weekly board (P4-07),
         -- moz_blocks only the two-way block check and moz_listing only the listing admission and the marketplace's
         -- read definers (P4-01) and the category editor's in-use counts (P4-09); moz_reveal only the number reveal and moz_age only the 18+ confirmation (P4-03);
         -- moz_moderation only moderation's report, decision, appeal and queue definers (P4-04);
         -- moz_deletion_start only a customer's own deletion start (P5-01) and the review account's content (W7); the break-glass seal's
         -- is_break_glass_user (moz_admin_team) and break_glass_forget_devices (moz_admin_2fa_reset) (P5-07).
         count(*) > 0 AND count(*) FILTER (WHERE NOT (pg_get_userbyid(proowner) = 'moz_rls'
           OR (pg_get_userbyid(proowner) = 'moz_partitions'
               AND proname IN ('ensure_notifications_partitions', 'drop_expired_notifications_partitions',
                               'ensure_audit_partitions', 'drop_expired_audit_partitions',
                               'drop_exported_audit_partitions'))
           OR (pg_get_userbyid(proowner) = 'moz_forfeit' AND proname = 'forfeit_own_left_progress')
           OR (pg_get_userbyid(proowner) = 'moz_rls_phone'
               AND proname IN ('shop_members_by_phone_hash', 'reveal_member_phone'))
           OR (pg_get_userbyid(proowner) = 'moz_invite'
               AND proname IN ('staff_invite_preview', 'staff_invite_mark_credential', 'staff_invite_mark_enrolled',
                               'staff_invite_accept', 'shop_team', 'shop_lock_other_owners',
                               'shop_staff_cascading', 'shop_staff_keep_an_owner'))
           OR (pg_get_userbyid(proowner) = 'moz_reward_pause' AND proname = 'restore_shop_rewards')
           OR (pg_get_userbyid(proowner) = 'moz_viewas_end'
               AND proname = 'admin_view_sessions_end_on_signout')
           OR (pg_get_userbyid(proowner) = 'moz_account_block'
               AND proname IN ('admin_block_moved_team', 'admin_block_user', 'admin_unblock_user'))
           OR (pg_get_userbyid(proowner) = 'moz_data_request'
               AND proname IN ('dsar_take_download', 'dsar_sign_in_methods', 'dsar_devices', 'clear_session_signals'))
           OR (pg_get_userbyid(proowner) = 'moz_account_recovery'
               AND proname IN ('account_recovery_ineligible', 'account_recovery_open', 'account_recovery_confirm',
                               'account_recovery_approve', 'account_recovery_cancel',
                               'account_recovery_complete'))
           OR (pg_get_userbyid(proowner) = 'moz_erasure'
               AND proname IN ('customer_erase', 'customer_erasure_blocker'))
           OR (pg_get_userbyid(proowner) = 'moz_admin_team'
               AND proname IN ('admin_email_is_active_admin', 'admin_lock_other_owners', 'admin_members_cascading',
                               'admin_invite_preview', 'admin_invite_mark_credential', 'admin_invite_mark_enrolled',
                               'admin_invite_accept', 'admin_team', 'admin_team_has_email', 'audit_actor_names',
                               'is_break_glass_user', 'admin_members_keep_an_owner'))
           OR (pg_get_userbyid(proowner) = 'moz_admin_2fa_reset'
               AND proname IN ('admin_reset_second_factor', 'admin_reset_staff_second_factor',
                               'break_glass_forget_devices', 'admin_password_reset_open', 'password_reset_open',
                               'password_reset_token', 'password_reset_mailed', 'password_reset_live',
                               'password_reset_complete', 'password_reset_hold'))
           OR (pg_get_userbyid(proowner) = 'moz_audit_customer' AND proname = 'admin_customer_audit')
           OR (pg_get_userbyid(proowner) = 'moz_ops_admin'
               AND proname IN ('failed_jobs_page', 'failed_job_request', 'failed_jobs_like',
                               'failed_jobs_discard_like'))
           OR (pg_get_userbyid(proowner) = 'moz_admin_overview' AND proname = 'admin_overview')
           OR (pg_get_userbyid(proowner) = 'moz_push' AND proname = 'push_subscription_move')
           OR (pg_get_userbyid(proowner) = 'moz_referral' AND proname = 'referral_attribute')
           OR (pg_get_userbyid(proowner) = 'moz_game'
               AND proname IN ('game_session_begin', 'game_profiles_raise_best', 'game_session_void'))
           OR (pg_get_userbyid(proowner) = 'moz_game_board' AND proname = 'game_board')
           OR (pg_get_userbyid(proowner) = 'moz_blocks' AND proname = 'app_blocked_between')
           OR (pg_get_userbyid(proowner) = 'moz_listing'
               AND proname IN ('listing_admit', 'listing_seller_open', 'listing_feed_search', 'listing_feed_near',
                               'listing_photo_variants', 'listing_sellers', 'listing_seller_by_code',
                               'listing_public_state', 'marketplace_block_target', 'own_blocked_sellers',
                               'listing_category_in_use'))
           OR (pg_get_userbyid(proowner) = 'moz_reveal' AND proname = 'listing_reveal')
           OR (pg_get_userbyid(proowner) = 'moz_age' AND proname = 'customer_confirm_adult')
           OR (pg_get_userbyid(proowner) = 'moz_moderation'
               AND proname IN ('listings_enqueue', 'private_offer_flags_enqueue', 'moderation_report',
                               'moderation_decide', 'moderation_appeal', 'moderation_appeal_decide',
                               'moderation_own_actions', 'moderation_open_on_sight',
                               'review_report_subject', 'review_photo_enqueue'))
           OR (pg_get_userbyid(proowner) = 'moz_file_state' AND proname = 'file_jobs_failed')
           OR (pg_get_userbyid(proowner) = 'moz_deletion_start'
               AND proname IN ('customer_deletion_start', 'review_content_refresh', 'review_content_clean')))) = 0,
         count(*) || ' SECURITY DEFINER functions, owners: ' || string_agg(DISTINCT pg_get_userbyid(proowner), ', '))
  FROM pg_proc
 WHERE pronamespace = 'public'::regnamespace AND prosecdef;

-- TEMPORARY (T-34, P6-01): the shop move's one-off role is never part of a backup. A restore of one taken while it
-- existed already fails on its grants; this says why when the cluster has the role.
SELECT pg_temp.backup_check('shop-import-role', count(*) = 0, count(*) || ' left over')
  FROM pg_roles WHERE rolname = 'moz_shop_import';

-- 5. PostGIS is there (distance queries need it).
SELECT pg_temp.backup_check('postgis', count(*) = 1, coalesce(max(extversion), 'missing'))
  FROM pg_extension WHERE extname = 'postgis';

-- 6. Outbox reconciliation: counts by state, and no row in two final states at once.
SELECT pg_temp.backup_check('outbox',
         count(*) FILTER (WHERE completed_at IS NOT NULL AND failed_at IS NOT NULL) = 0,
         count(*) || ' rows: ' || count(*) FILTER (WHERE dispatched_at IS NULL AND completed_at IS NULL AND failed_at IS NULL)
           || ' pending, ' || count(*) FILTER (WHERE dispatched_at IS NOT NULL AND completed_at IS NULL AND failed_at IS NULL)
           || ' dispatched, ' || count(*) FILTER (WHERE completed_at IS NOT NULL) || ' completed, '
           || count(*) FILTER (WHERE failed_at IS NOT NULL) || ' failed')
  FROM public.outbox;

-- 7. Row counts per table (for the record; compare with the source when in doubt).
SELECT 'rows|' || c.relname || '|'
       || (xpath('/row/n/text()', query_to_xml(format('SELECT count(*) AS n FROM public.%I', c.relname), false, true, '')))[1]::text
  FROM pg_class c
 WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p') AND c.relname <> 'spatial_ref_sys'
 ORDER BY c.relname;

SELECT 'all|pass|every check passed';
