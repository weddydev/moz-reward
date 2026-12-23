-- P5-14 fu-A-pwreset step D (docs/plans/fu-A-pwreset.md rule 1): "Send password link" goes live. The definer (0157 §4)
-- checks everything itself: an active admin owner calling, never for themself, the person's account, two-step and rule
-- 4's 72 h. It returns no token: the mail job makes it (0158). The action that calls it ships with this grant.
-- Expand only: one grant, nothing the running release uses.
GRANT EXECUTE ON FUNCTION public.admin_password_reset_open(uuid, uuid) TO moz_app;
