import type { BadgeTone } from "@/components/ui/Badge";
import { type AnnouncementStatus, formatDayTime } from "@/lib/announcements";
import { countryName } from "@/lib/countries";
import { formatTime } from "@/lib/format-date";
import { inQuietHours, quietHoursEnd } from "@/lib/push-schedule";
import { shopInstant, shopWall } from "@/lib/time";

/**
 * The Announcements page's words (P3-08; PRODUCT §14 "Announcements"). Pure: the page passes the clock and rows.
 */

export const STATUS_VIEW: Record<AnnouncementStatus, { label: string; tone: BadgeTone }> = {
  scheduled: { label: "Scheduled", tone: "happy-hour" },
  sending: { label: "Sending", tone: "open" },
  sent: { label: "Sent", tone: "open" },
  cancelled: { label: "Cancelled", tone: "closed" },
  not_sent: { label: "Not sent", tone: "warning" },
};

/** The row's badge: a due one the job hasn't picked up yet already reads as sending. */
export function statusView(
  row: { status: AnnouncementStatus; sendAt: Date },
  now: Date,
): { label: string; tone: BadgeTone } {
  return row.status === "scheduled" && row.sendAt <= now
    ? STATUS_VIEW.sending
    : STATUS_VIEW[row.status];
}

const members = (n: number): string =>
  `${n.toLocaleString("en-GB")} ${n === 1 ? "member" : "members"}`;

/**
 * What happened to one announcement, in a line (on the shop's clock). A due one the job hasn't picked up yet is going
 * out. No count (null) for an 18+ only send: it would give away how many members confirmed 18+ (P5-06 M1).
 */
export function historyLine(
  row: {
    status: AnnouncementStatus;
    sendAt: Date;
    sentAt: Date | null;
    cancelledAt: Date | null;
    recipientCount: number | null;
  },
  now: Date,
  country?: string,
): string {
  switch (row.status) {
    case "scheduled":
      return row.sendAt <= now
        ? "Going out now"
        : `Sends ${formatDayTime(row.sendAt, undefined, country)}`;
    case "sending":
      return row.recipientCount === null
        ? "Sending now"
        : `Sending now · ${members(row.recipientCount)} so far`;
    case "sent": {
      const sent = `Sent ${formatDayTime(row.sentAt ?? row.sendAt, now, country)}`;
      return row.recipientCount === null ? sent : `${sent} · ${members(row.recipientCount)}`;
    }
    case "cancelled":
      return `Cancelled ${formatDayTime(row.cancelledAt ?? row.sendAt, now, country)}`;
    case "not_sent":
      return `Not sent ${formatDayTime(row.sendAt, now, country)}: your plan didn't allow announcements then`;
  }
}

/** How the push reads on a lock screen: the shop names itself, line breaks become spaces (as the dispatcher). */
export function pushPreviewBody(shopName: string, body: string): string {
  const line = body.replace(/\s*[\r\n]+\s*/g, " ").trim();
  return `${shopName}: ${line || "Your message"}`;
}

const HOUR = 3_600_000;

/** Whose clock the "Schedule" fields are on, for their labels: "UK", or the shop's country (DI-03). */
export const clockName = (country: string): string =>
  country === "GB" ? "UK" : countryName(country);

/** The form's starting date and time for "Schedule", on the shop's clock: the next whole hour at least an hour away. */
export function defaultSchedule(now: Date, country?: string): { day: string; time: string } {
  const wall = shopWall(now.getTime() + HOUR, country);
  const next = new Date(Math.ceil(wall / HOUR) * HOUR).toISOString();
  return { day: next.slice(0, 10), time: next.slice(11, 16) };
}

/**
 * When quiet hours end, as the shop's clock reads it: "08:00" in the UK. Quiet hours are UK time for every shop
 * (T-31), so a shop outside the UK sees the matching time of its own day ("11:00" in Riyadh in winter).
 */
export const quietEndTime = (at: Date, country?: string): string =>
  formatTime(quietHoursEnd(at), country);

/**
 * A note when a picked time (on the shop's clock) falls in quiet hours (21:00–08:00 UK time): the inbox gets it then,
 * the push waits for their end. Null for any other time, or a date/time that isn't complete yet.
 */
export function quietHoursNote(day: string, time: string, country?: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !/^\d{2}:\d{2}$/.test(time)) return null;
  const wall = Date.parse(`${day}T${time}:00Z`);
  if (Number.isNaN(wall)) return null;
  const at = new Date(shopInstant(wall, country));
  if (!inQuietHours(at)) return null;
  return country === undefined || country === "GB"
    ? "That's in quiet hours (21:00 to 08:00): it reaches inboxes then, and phones at 08:00."
    : `That's in quiet hours: it reaches inboxes then, and phones at ${quietEndTime(at, country)}.`;
}
