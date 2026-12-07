import "server-only";
import { reminderOwed } from "@/lib/offers/reminders";
import type { SystemScope } from "@/server/authz/scope";
import { notifyMarketing } from "@/server/notifications/marketing";
import { transaction } from "@/server/repos/_base";
import {
  inOfferSegment,
  savedEndingSoon,
  type SavedReminder,
  stampReminded,
} from "@/server/repos/offer-reminders";

/** Saves read per page; one notice call takes at most this many people. */
const PAGE = 100;
/** Every reminder falls within the offer's last 24 hours (25 on the day the clocks go back). */
const AHEAD_MS = 25 * 3_600_000;

/**
 * `scheduled:offer-reminders` (P3-06, PRODUCT §8): one reminder per saved offer, 24 h before it ends (a Daily Drop:
 * 17:00 UK). The stamp and the notice share a transaction, and a save whose owner refuses marketing is stamped too:
 * a re-run or a later unmute sends nothing. A segment offer's saver who is no longer in the segment (or left the
 * shop) gets nothing and stays unstamped (P3-07 review), as do saves of sold-out or used-up offers (the read).
 */
export async function remindSavedOffers(
  scope: SystemScope,
  now: Date = new Date(),
): Promise<{ reminded: number; sent: number }> {
  const until = new Date(now.getTime() + AHEAD_MS);
  let reminded = 0;
  let sent = 0;
  let after: SavedReminder | null = null;
  for (;;) {
    const page: SavedReminder[] = await savedEndingSoon(scope, { now, until, after, limit: PAGE });
    const byOffer = new Map<string, SavedReminder[]>();
    for (const s of page)
      if (reminderOwed(s.offer, s.savedAt, now))
        byOffer.set(s.offerId, [...(byOffer.get(s.offerId) ?? []), s]);
    for (const [offerId, saves] of byOffer) {
      const [first] = saves;
      if (!first) continue;
      const { shopId, ageRestricted, segment, offer } = first;
      const done = await transaction(scope, async (tx) => {
        const savers = saves.map((s) => s.userId);
        const owed = segment
          ? await inOfferSegment(scope, tx, { shopId, segment, userIds: savers, now })
          : savers;
        if (owed.length === 0) return { reminded: 0, notified: 0 };
        const userIds = await stampReminded(scope, tx, offerId, owed, now);
        const notified = await notifyMarketing(
          scope,
          tx,
          userIds,
          {
            type: "offer_reminder",
            shopId,
            payload: { shopId, offerId, endsAt: offer.endsAt.toISOString() },
            adultsOnly: ageRestricted,
          },
          now,
        );
        return { reminded: userIds.length, notified };
      });
      reminded += done.reminded;
      sent += done.notified;
    }
    after = page.at(-1) ?? null;
    if (page.length < PAGE) return { reminded, sent };
  }
}
