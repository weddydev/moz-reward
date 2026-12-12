import "server-only";
import { eq, sql } from "drizzle-orm";
import { contentSettingValue } from "@/lib/content-settings";
import { testOwnerDb as db } from "@/server/db/client";
import { contentSettings } from "@/server/db/schema";
import { bumpContentSetting } from "@/server/services/content-settings";

/** The label every E2E chip starts with, then the project's tag (letters only: chip labels refuse digits, NOTE 14). */
export const E2E_CHIP_PREFIX = "Test chip";

/**
 * P4-09 test hook (APP_ENV=test): drops one Playwright project's own E2E chips (`Test chip <tag> …`, active or retired)
 * from the stored `review_chips`. The editor never deletes a chip (removing retires it, MUST 6), so without this every
 * run would leave retired chips behind until the 200-entry cap refused the next save. Written as the table owner under
 * the row lock; the cache is dropped after, so the next read is the new list. Nothing stored: nothing to drop.
 */
export async function dropE2eChips(tag: string): Promise<{ dropped: number }> {
  const prefix = `${E2E_CHIP_PREFIX} ${tag} `;
  const dropped = await db().transaction(async (tx) => {
    const [row] = await tx
      .select({ value: contentSettings.value })
      .from(contentSettings)
      .where(eq(contentSettings.key, "review_chips"))
      .for("update");
    if (!row) return 0;
    const list = contentSettingValue("review_chips", row.value);
    const kept = list.filter((c) => !("label" in c && c.label.startsWith(prefix)));
    if (kept.length === list.length) return 0;
    await tx
      .update(contentSettings)
      .set({ value: kept, updatedAt: sql`clock_timestamp()` })
      .where(eq(contentSettings.key, "review_chips"));
    return list.length - kept.length;
  });
  if (dropped > 0) await bumpContentSetting("review_chips");
  return { dropped };
}
