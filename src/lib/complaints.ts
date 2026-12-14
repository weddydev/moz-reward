import { z } from "zod";

/**
 * Data protection complaints (C-314, P5-01 plan §6 + §13; COMPLIANCE 2.5-01; `docs/compliance/COMPLAINTS_PROCESS.md`).
 * Pure rules: the service applies them and migration 0140's guard enforces the same limits, so a complaint the
 * form accepts is never refused by the database's CHECK (design check [20]).
 */
export const COMPLAINT = {
  abouts: ["export", "deletion", "marketing", "shop", "account", "other"] as const,
  /** Code points after cleaning (the DB CHECK counts `char_length`, which is code points too). */
  minChars: 10,
  maxChars: 2_000,
  /** Acknowledged in writing within 30 days of receipt (COMPLAINTS_PROCESS §2). */
  ackDays: 30,
  /** The ops alert starts this long before the acknowledgement is due (design check [19]). */
  alertDaysBefore: 7,
  /** Open or acknowledged complaints one person may have at once (design check [25]). */
  maxUnresolved: 5,
  /** Per user: complaints in 24 h (the action's limit) and the burst bucket. */
  perDay: 3,
  burstWindowSec: 60,
  /** Kept this long after closure, then the retention job removes it (COMPLAINTS_PROCESS §6, proposed). */
  keepYearsAfterClose: 3,
} as const;

export type ComplaintAbout = (typeof COMPLAINT.abouts)[number];
export type ComplaintStatus = "open" | "acknowledged" | "closed";

export const COMPLAINT_ABOUT: Record<ComplaintAbout, string> = {
  export: "Getting a copy of my data",
  deletion: "Deleting my account or data",
  marketing: "Marketing messages",
  shop: "How a shop used my data",
  account: "My account details",
  other: "Something else",
};

export const COMPLAINT_STATUS: Record<ComplaintStatus, string> = {
  open: "Received",
  acknowledged: "Acknowledged",
  closed: "Closed",
};

/** Control and format characters (bidi overrides and isolates, zero-width marks), except `\n` and the ZWJ. */
const UNSAFE = /(?![\n‍])[\p{Cc}\p{Cf}]/gu;

/** The text as stored: NFC, `\r\n` → `\n`, tabs → spaces, control and bidi characters out, trimmed. */
export function cleanComplaintText(text: string): string {
  return text
    .normalize("NFC")
    .replace(/\r\n?/g, "\n")
    .replace(/\t/g, " ")
    .replace(UNSAFE, "")
    .trim();
}

/** Length in code points, as Postgres `char_length` counts it. */
export const complaintTextLength = (text: string): number => Array.from(text).length;

export const COMPLAINT_MESSAGES = {
  tooShort: `Please tell us a little more (at least ${String(COMPLAINT.minChars)} characters).`,
  tooLong: `Please keep it under ${COMPLAINT.maxChars.toLocaleString("en-GB")} characters.`,
  tooMany: `You already have ${String(COMPLAINT.maxUnresolved)} complaints we're still dealing with. We'll reply to those first; you can add to one by email.`,
  deleting: "Your account is being deleted, so a complaint can't be made here. Please email us.",
} as const;

export const complaintInput = z
  .object({
    about: z.enum(COMPLAINT.abouts),
    details: z
      .string()
      .max(COMPLAINT.maxChars * 4)
      .transform(cleanComplaintText)
      .refine((s) => complaintTextLength(s) >= COMPLAINT.minChars, COMPLAINT_MESSAGES.tooShort)
      .refine((s) => complaintTextLength(s) <= COMPLAINT.maxChars, COMPLAINT_MESSAGES.tooLong),
  })
  .strict();

const DAY_MS = 86_400_000;

/** When the written acknowledgement is due (the guard sets the same: `created_at + 30 days`). */
export const complaintAckDueAt = (receivedAt: Date): Date =>
  new Date(receivedAt.getTime() + COMPLAINT.ackDays * DAY_MS);

/** From when the ops alert fires for an unacknowledged complaint. */
export const complaintAlertFrom = (ackDueAt: Date): Date =>
  new Date(ackDueAt.getTime() - COMPLAINT.alertDaysBefore * DAY_MS);

/**
 * The reference quoted to the person and in the admin queue: the id's last 8 hex digits, from its random part (a
 * UUIDv7 starts with the time, so its first 8 digits repeat for every complaint made within about a minute).
 */
export const complaintReference = (id: string): string =>
  id.replace(/-/g, "").slice(-8).toUpperCase();
