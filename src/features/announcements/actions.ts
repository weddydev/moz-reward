"use server";

import { defineAction } from "@/server/actionTemplate";
import { requireShopRole } from "@/server/authz";
import { cancelAnnouncement, scheduleAnnouncement } from "@/server/services/announcements";
import { cancelAnnouncementInput, scheduleAnnouncementInput } from "./input";

/**
 * The Announcements actions (P3-08, PRODUCT §14 "Announcements", §9). The shop's owner only: staff and other shops are
 * refused here (FORBIDDEN), by the service and by RLS. Each runs in one transaction with its audit row and, for a
 * send, its slot of the shop's cap. Fails closed when Redis is down: an announcement reaches customers.
 */

const owner = ({ shopId }: { shopId: string }, p: Parameters<typeof requireShopRole>[2]) =>
  requireShopRole(shopId, ["owner"], p);
const LIMIT = { max: 30, windowSec: 60, failMode: "closed" } as const;

const need = <T>(tx: T | undefined): T => {
  if (!tx) throw new Error("announcement actions run in a transaction");
  return tx;
};

export const scheduleAnnouncementAction = defineAction({
  name: "announcements.schedule",
  input: scheduleAnnouncementInput,
  authorize: owner,
  rateLimit: LIMIT,
  transaction: true,
  handler: async ({ shopId: _shop, ...input }, scope, { tx, ip }) => {
    const { announcementId, sendAt } = await scheduleAnnouncement(
      scope,
      { ...input, ip },
      need(tx),
    );
    return { announcementId, sendAt: sendAt.toISOString() };
  },
});

export const cancelAnnouncementAction = defineAction({
  name: "announcements.cancel",
  input: cancelAnnouncementInput,
  authorize: owner,
  rateLimit: LIMIT,
  transaction: true,
  handler: ({ announcementId }, scope, { tx, ip }) =>
    cancelAnnouncement(scope, { announcementId, ip }, need(tx)),
});
