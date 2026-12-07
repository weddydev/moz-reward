import "server-only";
import { and, eq } from "drizzle-orm";
import { parseShopId } from "@/lib/brand";
import { addDays, londonWeekStart } from "@/lib/time";
import { testOwnerDb as db } from "@/server/db/client";
import { shops, shopStaff, users } from "@/server/db/schema";
import { sendTemplate } from "@/server/emails/send";
import { mintUnsubscribeToken } from "@/server/security/unsubscribe-token";

/**
 * Test-only (APP_ENV=test): the weekly owner email for one shop, sent now through the real registry, renderer and
 * SMTP (Mailpit) to each live owner, with a freshly minted one-click unsubscribe token (plan weekly-unsubscribe,
 * criterion 4). The web process has no system pool, so the shop and owners are read on the owner connection and the
 * KPIs are zero; the job itself (fan-out, eligibility, KPIs, the token minted per send) is
 * tests/integration/weekly-owner-email.test.ts and weekly-unsubscribe.test.ts. Also returns an expired token (minted
 * 61 days ago) for the first owner, for the page's "no longer works" case.
 */
export async function sendWeeklyOwnerEmailNow(
  shopId: string,
): Promise<{ sent: number; expiredToken: string | null }> {
  const id = parseShopId(shopId);
  if (!id) return { sent: 0, expiredToken: null };
  const [shop] = await db()
    .select({ name: shops.name })
    .from(shops)
    .where(eq(shops.id, id))
    .limit(1);
  if (!shop) return { sent: 0, expiredToken: null };
  const owners = await db()
    .select({ userId: users.id, email: users.email })
    .from(shopStaff)
    .innerJoin(users, eq(users.id, shopStaff.userId))
    .where(
      and(eq(shopStaff.shopId, shopId), eq(shopStaff.role, "owner"), eq(shopStaff.active, true)),
    );
  const now = new Date();
  const weekOf = addDays(londonWeekStart(now), -7);
  let sent = 0;
  for (const owner of owners) {
    const outcome = await sendTemplate(
      "weekly-owner",
      owner.email,
      {
        shopName: shop.name,
        weekOf,
        visits: 0,
        gold: 0,
        redeemed: 0,
        joins: 0,
        repeatPercent: 0,
        claims: 0,
        suggestionsWaiting: 0,
        unsubscribeToken: mintUnsubscribeToken({ shopId, userId: owner.userId }, now),
      },
      { now, counts: () => Promise.resolve({ sentToday: 0, weeklyToday: 0 }) },
    );
    if (outcome.status === "sent") sent += 1;
  }
  const first = owners[0];
  const expiredToken = first
    ? mintUnsubscribeToken(
        { shopId, userId: first.userId },
        new Date(now.getTime() - 61 * 24 * 3600 * 1000),
      )
    : null;
  return { sent, expiredToken };
}
