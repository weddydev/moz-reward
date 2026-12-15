/**
 * Passkey wording and paths shared by the gate, the actions and the security page (P5-07 plan row 6). Client-safe.
 */

/** Where an admin owner without a passkey is sent: the security page, in its enrolment state. */
export const PASSKEY_ENROL_PATH = "/staff/security?passkey=required";

export const PASSKEY_REQUIRED_MESSAGE =
  "Admin owners need a passkey. Add one in Security settings, then try again.";

/** HIGH-3: an admin owner's last passkey stays; a lost device goes through the admin 2FA reset (audited). */
export const LAST_OWNER_PASSKEY_MESSAGE =
  "This is your only passkey, and admin owners need one. Add another passkey first. If you've lost the device, ask another admin owner to reset your two-step verification.";

/** Adding or removing a passkey without a fresh step-up (HIGH-3). */
export const PASSKEY_STEP_UP_MESSAGE =
  "Please confirm with your authenticator code or a passkey, then try again.";

/** P5-07 (plan row 7): the sealed break-glass owner gets no passkey (password + code only, CLI-managed). */
export const BREAK_GLASS_PASSKEY_MESSAGE =
  "The break-glass account signs in with its password and code only.";

/** A passkey's label on the security page: its name, else when it was added. */
export const PASSKEY_NAME_MAX = 64;

/** Registration with a name over `PASSKEY_NAME_MAX` or asking for a new session (security review D2 LOW-1). */
export const PASSKEY_REGISTRATION_INVALID_MESSAGE =
  "That passkey can't be added. Please try again.";
