import "server-only";
import { eq } from "drizzle-orm";
import { testOwnerDb as db } from "@/server/db/client";
import { customerProfiles, featureFlags } from "@/server/db/schema";

/** P3-02: review help on and the customer confirmed 18+. Only they see the button. */
export async function allowReviewHelp(userId: string): Promise<void> {
  await db()
    .insert(featureFlags)
    .values({ key: "ai_review_help", enabled: true })
    .onConflictDoUpdate({ target: featureFlags.key, set: { enabled: true } });
  await db()
    .update(customerProfiles)
    .set({ isAdultConfirmed: true, adultConfirmedAt: new Date() })
    .where(eq(customerProfiles.userId, userId));
}
