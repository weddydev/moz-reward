import "server-only";
import { systemScope } from "@/server/authz/scope";
import { sendTemplateFromJob } from "@/server/emails/send";
import { log } from "@/server/log";
import {
  NOTIFICATION_TYPES,
  type NotificationPayload,
  type NotificationType,
} from "@/server/notifications/types";
import {
  inShopEmailAudience,
  notificationForEmail,
  shopNameForEmail,
} from "@/server/repos/notifications";
import { userEmailById } from "@/server/repos/users";

const SCOPE = systemScope(
  "job email:notification: re-check the recipient's link to the shop, then read their address (C-89)",
);

/** How each email-carrying notification type fills its template (only types with `email` appear here). */
const BUILD = {
  plan_reminder: async (p: NotificationPayload<"plan_reminder">) => {
    const shopName = await shopNameForEmail(SCOPE, p.shopId);
    if (!shopName) return null;
    return { shopName, expiresOn: p.expiresOn, daysBefore: p.daysBefore };
  },
  shop_status_changed: async (p: NotificationPayload<"shop_status_changed">) => {
    const shopName = await shopNameForEmail(SCOPE, p.shopId);
    if (!shopName) return null;
    return {
      shopName,
      status: p.status,
      effectiveOn: p.effectiveOn,
      redeemUntil: p.redeemUntil,
    };
  },
} satisfies Partial<Record<NotificationType, (payload: never) => Promise<unknown>>>;

export type NotificationEmailResult =
  { status: "sent" | "dropped" } | { status: "skipped"; reason: string };

/**
 * Jobs `email:notification` / `email:notification-system` (P1-10 producer, P2-11 sender). The payload holds ids
 * only. C-89: the recipient id may come from a tenant producer, so before any address is read the job checks
 * that the notification is this recipient's, that its type has email, and that the recipient is still in the
 * type's audience for the shop the notice is about. Over the budget → dropped (reminders) or parked to the next
 * UK day (deferrable), per the template's budget kind.
 */
export async function deliverNotificationEmail(job: {
  notificationId: string;
  userId: string;
  createdAt: string;
}): Promise<NotificationEmailResult> {
  const skip = (reason: string): NotificationEmailResult => {
    log().warn({ notificationId: job.notificationId, reason }, "notification email skipped");
    return { status: "skipped", reason };
  };
  const row = await notificationForEmail(SCOPE, {
    id: job.notificationId,
    userId: job.userId,
    createdAt: new Date(job.createdAt),
  });
  if (!row) return skip("no such notification for this recipient");
  if (!Object.hasOwn(NOTIFICATION_TYPES, row.type)) return skip("unknown type");
  const type = row.type as NotificationType;
  const def = NOTIFICATION_TYPES[type];
  const build = (BUILD as Partial<Record<NotificationType, (p: never) => Promise<unknown>>>)[type];
  if (!def.email || !build) return skip("type has no email");
  const parsed = def.payload.safeParse(row.payload);
  if (!parsed.success) return skip("payload does not match its type");
  const payload = parsed.data as { shopId?: string };
  // The notice must be about one shop, the same one its row names; the recipient must still belong there.
  if (!payload.shopId || payload.shopId !== row.shopId) return skip("not tied to one shop");
  const linked = await inShopEmailAudience(SCOPE, {
    userId: job.userId,
    shopId: payload.shopId,
    audience: def.email.audience,
  });
  if (!linked) return skip("recipient not in the audience");
  const to = await userEmailById(SCOPE, job.userId);
  if (!to) return skip("recipient has no address");
  const props = await build(payload as never);
  if (props === null) return skip("shop gone");
  const out = await sendTemplateFromJob(def.email.template, to, props as never);
  return { status: out.status };
}
