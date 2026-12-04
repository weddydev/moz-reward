import "server-only";
import { eq, isNull } from "drizzle-orm";
import type { MemberId } from "@/lib/brand";
import type { CustomerScope } from "@/server/authz/scope";
import { customerProfiles, memberships, shops } from "@/server/db/schema";
import { ownedBy, withScope } from "./_base";

export type Reviewer = {
  shopStatus: (typeof shops.$inferSelect)["status"];
  fullName: string;
  memberId: MemberId;
  isAdultConfirmed: boolean;
  adultConfirmedAt: Date | null;
};

/**
 * What AI review help checks about the caller (P3-02); null when they aren't a current member of the shop. Takes no
 * lock: the provider is called afterwards, and an approval for this member must not wait for it.
 */
export async function readOwnReviewer(
  scope: CustomerScope,
  shopId: string,
): Promise<Reviewer | null> {
  const [row] = await withScope(scope, (q) =>
    q
      .select({
        shopStatus: shops.status,
        fullName: customerProfiles.fullName,
        memberId: customerProfiles.memberId,
        isAdultConfirmed: customerProfiles.isAdultConfirmed,
        adultConfirmedAt: customerProfiles.adultConfirmedAt,
      })
      .from(memberships)
      .innerJoin(shops, eq(shops.id, memberships.shopId))
      .innerJoin(customerProfiles, eq(customerProfiles.userId, memberships.userId))
      .where(
        ownedBy(
          memberships.userId,
          scope,
          eq(memberships.shopId, shopId),
          isNull(memberships.leftAt),
        ),
      )
      .limit(1),
  );
  return row ?? null;
}
