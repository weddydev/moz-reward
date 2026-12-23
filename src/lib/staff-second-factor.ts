/**
 * An admin owner's two-step reset for a shop owner or staff member (P5-14, docs/plans/fu-A-mfareset.md rules 2 and 7).
 * Pure values shared by the shop page's dialog, its actions and the service: how the person was checked, which checks
 * are left when the number on file may be in someone else's hands, and how the emailed link stands.
 */
export const STAFF_RESET_CHECKS = [
  "rang_owner",
  "owner_confirmed",
  "met_in_person",
  "known_contact",
] as const;
export type StaffResetCheck = (typeof STAFF_RESET_CHECKS)[number];

/** Checks that rest on ringing the application's number. */
const RINGS_THE_NUMBER: ReadonlySet<StaffResetCheck> = new Set(["rang_owner", "owner_confirmed"]);

/** Rule 2: with the number lost, swapped or in doubt, only a check that doesn't ring it counts. */
export const staffResetCheckAllowed = (check: StaffResetCheck, numberLost: boolean): boolean =>
  !(numberLost && RINGS_THE_NUMBER.has(check));

/**
 * The check also has to be the one for their role: a shop's owner is rung back themselves, a staff member is confirmed
 * by the owner. The last two serve both. The dialog offers only these, and the service refuses the rest.
 */
export const staffResetCheckFits = (
  role: "owner" | "staff",
  check: StaffResetCheck,
  numberLost: boolean,
): boolean =>
  check !== (role === "owner" ? "owner_confirmed" : "rang_owner") &&
  staffResetCheckAllowed(check, numberLost);

/** The one target a reset's step-up is bound to: this person at this shop. */
export const staffResetTarget = (shopId: string, userId: string): string => `${shopId}:${userId}`;

/** A link still unsent after this long is not coming (the job retries within it; rule: "Link not sent"). */
export const RESET_LINK_LATE_MS = 5 * 60_000;

export type ResetLink = {
  /** The provider took the mail that carries the token now on the link (its `link_sent` audit row). */
  mailed: boolean;
  createdAt: Date;
  expiresAt: Date;
};
export type ResetLinkState = "sending" | "sent" | "not_sent" | "expired";

/**
 * How the open link stands. Not mailed (the job hasn't run, was skipped, or every provider refused it): on its way for
 * five minutes, then reported, until a retry gets through.
 */
export function resetLinkState(link: ResetLink, now: Date): ResetLinkState {
  if (link.mailed) return now >= link.expiresAt ? "expired" : "sent";
  return now.getTime() - link.createdAt.getTime() > RESET_LINK_LATE_MS ? "not_sent" : "sending";
}
