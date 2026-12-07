-- FOLLOWUPS (P3-06 security review LOW, owner task P3-13): `offers_admin_read` (0068) let admin owners and
-- moderators read every offer row, drafts included. A draft is the shop's unpublished work: nothing an admin
-- moderates or removes (`offers_admin_remove` takes live and ended offers only), so the read stops at published
-- rows. The removal's UPDATE … RETURNING still reads the row it turned 'removed'.
-- contract: narrows one read policy; no admin path reads drafts (admin offer lists read live and ended offers).
SET lock_timeout = '5s';--> statement-breakpoint
ALTER POLICY offers_admin_read ON offers
  USING ((SELECT app_admin_role()) IN ('owner', 'moderator') AND status <> 'draft');
