/**
 * How a fraud flag is closed (P4-08 plan §3–4; design check M8). The admin sets the review outcome; the money and
 * team actions go through a pending state the worker finishes (or fails, `action_failed`, retryable).
 * `fraud_flags_resolve_guard` (newest body: migration `p5_14_contact_failed`) enforces the same transitions per
 * database role.
 */
export const FRAUD_RESOLUTIONS = [
  "dismissed",
  "no_action",
  "customer_suspended",
  "shop_contacted",
  "reversal_requested",
  "staff_suspension_requested",
  "void_requested",
  "reversed",
  "staff_suspended",
  "session_voided",
  "action_failed",
] as const;
export type FraudResolution = (typeof FRAUD_RESOLUTIONS)[number];

/** Pending (the worker acts next) → the worker's final resolution. */
export const FRAUD_PENDING_FINAL = {
  reversal_requested: "reversed",
  staff_suspension_requested: "staff_suspended",
  void_requested: "session_voided",
} as const satisfies Partial<Record<FraudResolution, FraudResolution>>;
export type FraudPendingResolution = keyof typeof FRAUD_PENDING_FINAL;

/**
 * What the worker can fail (→ `action_failed`) and a retry asks for again: the pending states and "Contact shop", which
 * has no "in progress" of its own (the flag reads "Shop contacted" at once, and failed only if the notice never went).
 */
export type FraudFailableResolution = FraudPendingResolution | "shop_contacted";

/** Resolutions any monitor role (owner, support, moderator) may set; the rest are the admin owner's and support's. */
export const FRAUD_REVIEW_RESOLUTIONS = ["dismissed", "no_action"] as const;

/** The admin's message to a shop (plain text; the database CHECK repeats the bound). */
export const FRAUD_CONTACT_MESSAGE_MAX = 500;

/**
 * Whether "Suspend customer" fits a flag: open, it names a user, and that user is neither on a shop team (any shop,
 * active or not; P4-08 review L3) nor an admin (P4-09, FOLLOWUPS fu-B-p408 L2). The server refuses both anyway
 * (`admin_block_user` 'team' / 'admin'); this only keeps the button away.
 */
export function suspendCustomerFits(f: {
  status: string;
  subjectUserId: string | null;
  subjectOnTeam: boolean;
  subjectIsAdmin: boolean;
}): boolean {
  return f.status === "open" && f.subjectUserId !== null && !f.subjectOnTeam && !f.subjectIsAdmin;
}
