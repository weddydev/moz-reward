import { formatDate, formatTime } from "@/lib/format-date";
import { type PasswordLink, passwordLinkState } from "@/lib/password-reset";

/** How an admin's last password link to someone stands, in one line under their name; null when there is none. */
export function passwordLinkNote(link: PasswordLink | undefined, now: Date): string | null {
  if (!link) return null;
  switch (passwordLinkState(link, now)) {
    case "sending":
      return "Password link on its way.";
    case "sent":
      return link.expiresAt
        ? `Password link sent. It works until ${formatTime(link.expiresAt)}, ${formatDate(link.expiresAt)}.`
        : null;
    case "not_sent":
      return "Password link not sent: send it again.";
    case "expired":
      return "Password link expired: send it again.";
    case "used":
      return "Password changed with an emailed link.";
  }
}
