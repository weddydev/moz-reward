/**
 * A forgotten password for shop teams and admins (P5-14, docs/plans/fu-A-pwreset.md): the pages, the link and the words
 * the server and the pages share. The token follows the `#`: a fragment never reaches a server, a log or a Referer.
 */
export const FORGOT_PASSWORD_PATH = "/staff/forgot-password";
export const RESET_PASSWORD_PATH = "/staff/reset-password";
/** Where someone goes once the password is changed: they sign in again, with the code too. */
export const PASSWORD_CHANGED_PATH = "/staff/sign-in?changed=1";

/** The staff sign-in page's notice after `PASSWORD_CHANGED_PATH`, or null on a plain sign-in. */
export const passwordChangedNotice = (params: {
  get(name: string): string | null;
}): string | null =>
  params.get("changed")
    ? "Your password is changed and you're signed out everywhere. Sign in with your new password and the code from your app."
    : null;

/** The forgotten password form's security check: an answer solved for another form doesn't count here. */
export const PASSWORD_RESET_TURNSTILE_ACTION = "password-reset";

/** Minutes a link works once it is mailed (`password_reset_token`, 0157). */
export const PASSWORD_RESET_MINUTES = 30;

export const passwordResetUrl = (appUrl: string, token: string): string => {
  const url = new URL(RESET_PASSWORD_PATH, appUrl);
  url.hash = token;
  return url.toString();
};

/** The refusals a person is told about by email; every other one is in the audit log only. */
export const PASSWORD_RESET_MAIL_REASONS = ["admin", "two_step_recent", "no_factor"] as const;
export type PasswordResetMailReason = (typeof PASSWORD_RESET_MAIL_REASONS)[number];

export const PASSWORD_RESET_ROLES = ["admin", "owner", "staff"] as const;
/** Whose password it was: an admin (any admin row), an active owner of a shop, or anyone else on a team. */
export type PasswordResetRole = (typeof PASSWORD_RESET_ROLES)[number];

export const PASSWORD_RESET_MESSAGES = {
  /** The one answer for every dead link: unknown, used, replaced, expired or no longer allowed. */
  dead: "This link no longer works. Ask for a new one.",
  securityCheck: "Please complete the security check and try again.",
  unavailable: "We can't send links just now. Please try again in a few minutes.",
} as const;
