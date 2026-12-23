import "server-only";

/**
 * Password links by email for shop team members and admins (P5-14, docs/plans/fu-A-pwreset.md): what the 0157 definers
 * answer. No login role may run them yet; the calls arrive with the service (step B).
 */

/** Why a person may not get, or use, a link now (`password_reset_refusal`). For the audit log, never for the page. */
export type PasswordResetRefusal =
  | "unavailable"
  | "break_glass"
  | "removed_admin"
  | "admin"
  | "not_member"
  | "not_allowed"
  | "customer"
  | "no_password"
  | "two_step_recent"
  | "no_factor";

/** `password_reset_open`: `limited` is the person's own 10 in 24 h, `capped` everyone's 100. */
export type PasswordResetOpenStatus = "opened" | "limited" | "capped" | PasswordResetRefusal;

/** `admin_password_reset_open`. */
export type AdminPasswordResetOpenStatus = "opened" | "self" | PasswordResetRefusal;

/** `password_reset_token`, asked by the mail job; anything but `set` mails nothing. */
export type PasswordResetTokenStatus = "set" | "closed" | "mailed" | "late" | PasswordResetRefusal;

/** `password_reset_complete`: `reason` is for the audit log only (the page has one answer for every dead link). */
export type PasswordResetCompletion =
  | {
      status: "completed";
      reason: null;
      resetId: string;
      userId: string;
      channel: "self" | "admin";
    }
  | { status: "closed"; reason: "unknown" | "used" | "revoked" | "expired" }
  | { status: "refused"; reason: PasswordResetRefusal | "network" };

/** `password_reset_hold`: a used reset in the last 72 h, and whether a second factor was confirmed before it. */
export type PasswordResetHold = "confirmed" | "no_factor" | null;
