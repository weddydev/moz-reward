-- P5-14 fu-A-mfareset step C (docs/plans/fu-A-mfareset.md): the two-step reset of a shop owner or staff member goes
-- live. The definer (0153 §5) checks everything itself: an active admin owner calling, the target, the caps. The
-- sign-in walls that make a password alone open nothing after a reset came first (step B), and the action that calls
-- this ships with it. Expand only: one grant, nothing the running release uses.
GRANT EXECUTE ON FUNCTION public.admin_reset_staff_second_factor(uuid, uuid, uuid, text) TO moz_app;
