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

/** The one target a reset's step-up is bound to: this person at this shop. */
export const staffResetTarget = (shopId: string, userId: string): string => `${shopId}:${userId}`;

/** A link still unsent after this long is not coming (the job retries within it; rule: "Link not sent"). */
export const RESET_LINK_LATE_MS = 5 * 60_000;

export type ResetLink = {
  sendCount: number;
  createdAt: Date;
  expiresAt: Date;
};
export type ResetLinkState = "sending" | "sent" | "not_sent" | "expired";

/**
 * How the open link stands. The mail job puts a new token on the row just before it mails it (`send_count` 2), so a row
 * still at 1 was never mailed: on its way for five minutes, then reported.
 */
export function resetLinkState(link: ResetLink, now: Date): ResetLinkState {
  if (link.sendCount > 1) return now >= link.expiresAt ? "expired" : "sent";
  return now.getTime() - link.createdAt.getTime() > RESET_LINK_LATE_MS ? "not_sent" : "sending";
}
