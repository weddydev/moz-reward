-- P5-14 fu-A-pwreset step B (docs/plans/fu-A-pwreset.md): who may run 0157's definers. The identity layer (moz_auth) opens,
-- checks and uses a link, and asks whether a recent reset holds an invite back; the mail job (moz_worker) puts the token
-- on and says a provider took it. No role gets both halves: moz_auth can't make a token, moz_worker can't open or use a
-- link. `admin_password_reset_open` stays closed until its button (step D). Each definer checks everything itself (0157).
-- Expand only: grants on functions the running release doesn't call.
GRANT EXECUTE ON FUNCTION public.password_reset_open(uuid, uuid) TO moz_auth;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.password_reset_live(text) TO moz_auth;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.password_reset_complete(text, text, boolean) TO moz_auth;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.password_reset_hold(uuid) TO moz_auth;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.password_reset_token(uuid, text) TO moz_worker;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.password_reset_mailed(uuid) TO moz_worker;
