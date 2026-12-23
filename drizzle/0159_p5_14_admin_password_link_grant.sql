-- P5-14 fu-A-pwreset step D (docs/plans/fu-A-pwreset.md rule 1): "Send password link" goes live. The definer (0157 §4)
-- checks everything itself: an active admin owner calling, never for themself, the person's account, two-step and rule
-- 4's 72 h. It returns no token: the mail job makes it (0158). The action that calls it ships with this grant.
GRANT EXECUTE ON FUNCTION public.admin_password_reset_open(uuid, uuid) TO moz_app;--> statement-breakpoint
-- The mail job reads whose a link is, and who sent it, from the link itself, never from its payload or the audit log: a
-- request can write both (C-30), and a wrong person there would mail one person's token to another. Three columns more
-- than 0157's (id, created_at); never the token's hash. The worker bypasses RLS, so no policy goes with it.
-- Expand only: grants, nothing the running release uses.
GRANT SELECT (user_id, channel, requested_by) ON password_resets TO moz_worker;
