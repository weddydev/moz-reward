-- P2-09 security review of 0053/0054 (d2340cc..6c1e911):
-- * HIGH-1: `applications_admin_decide` let owner/finance approve a pending application naming an EXISTING shop X,
--   which made app_activating(X) true for the transaction, and so unlocked an owner invite, NFC tags and a plan for
--   X. An approval now has to name a shop that doesn't exist yet: the activation sets status and a fresh shop id in
--   step 1 and inserts the shop in step 2 (the FK is deferred for exactly this), so the legitimate order passes.
--   The NOT EXISTS reads shops under the caller's RLS; every admin reads every shop (shops_admin_read, 0011), and
--   only an admin owner/finance reaches the approved branch at all, so no existing shop is hidden from it.
-- * L2: the worker (BYPASSRLS) never writes invoice_settings, only reads them for the invoice PDF: INSERT revoked
--   (UPDATE/DELETE/TRUNCATE already were, 0053).
-- * L3: `staff_invites_admin_reissue` is for re-sends only: an admin can't revoke an owner invite through it.
-- contract: none needed (policy tightening and a revoked grant the code never uses; no column, type or data change).
SET lock_timeout = '5s';--> statement-breakpoint
ALTER POLICY applications_admin_decide ON applications
  WITH CHECK (reviewed_by = (SELECT app_user_id()) AND reviewed_at = now() AND (
    (status = 'rejected' AND (SELECT app_admin_role()) IN ('owner', 'support'))
    OR (status = 'approved' AND (SELECT app_admin_role()) IN ('owner', 'finance')
        AND NOT EXISTS (SELECT 1 FROM shops s WHERE s.id = applications.shop_id))));--> statement-breakpoint
REVOKE INSERT ON invoice_settings FROM moz_worker;--> statement-breakpoint
ALTER POLICY staff_invites_admin_reissue ON staff_invites
  WITH CHECK (role = 'owner' AND revoked_at IS NULL AND (SELECT app_admin_role()) IN ('owner', 'support', 'finance'));
