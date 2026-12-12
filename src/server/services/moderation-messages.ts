import "server-only";
import { REPORT_ACKNOWLEDGEMENT } from "@/lib/moderation/notices";

/** P4-04: the words the moderation services answer with (reports, decisions, appeals). */
export const MODERATION_MESSAGES = {
  acknowledged: REPORT_ACKNOWLEDGEMENT,
  checkFailed: "Please complete the security check and try again.",
  checkDown: "We couldn't run the security check just now. Please try again in a minute.",
  own: "You can't report your own listing or profile.",
  gone: "This has already been taken down.",
  listingEnded: "This listing has ended.",
  offerEnded: "This offer has ended.",
  notFound: "We couldn't find that. It may have been taken down already.",
  alreadyDecided: "Already decided: another moderator got there first.",
  changed: "This listing was edited since you opened it. Reload to review the new version.",
  reporter: "You reported this, so another moderator needs to decide it.",
  invalid: "That action doesn't apply to this item.",
  held: "This listing is waiting for review. Approve or remove it first, then warn or suspend the seller.",
  appealOwn: "You made this decision, so another moderator needs to decide the appeal.",
  appealRepeat: "You've already appealed this decision.",
  appealExpired: "The 30 days to appeal this decision have passed.",
  onSightGone: "This listing has already been removed.",
} as const;
