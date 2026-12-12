import "server-only";
import { eq, like, sql } from "drizzle-orm";
import type { ShopId } from "@/lib/brand";
import { broadcastDraft } from "@/lib/broadcast-text";
import { newId } from "@/lib/id";
import { systemScope } from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import { broadcasts, shops } from "@/server/db/schema";
import { testWorkerTransaction } from "@/server/repos/_base";
import { lockBroadcastForSend, updateBroadcastSend } from "@/server/repos/broadcasts";
import { deliverToShops } from "@/server/services/broadcast-send";

/** Every E2E broadcast's title starts with this, then the project's tag (so a project drops only its own). */
export const E2E_BROADCAST_PREFIX = "Test broadcast";

/**
 * P4-09 step H test hook `broadcast-deliver` (APP_ENV=test only; the route answers 404 everywhere else): one sent
 * broadcast delivered to the spec's own shop and no other, through the send's own `deliverToShops` (the
 * `broadcast_shops` row, the team's inbox notices and their pushes), so the dashboard banner can be shown without a
 * real send reaching every shop of the run (five projects at once, other specs' dashboards and snapshots).
 *
 * One transaction (`testWorkerTransaction`: E2E has no worker, the web process no system pool): the row is written
 * by the table owner already `sending` (an admin's insert is always `scheduled`), then, as `moz_worker`, the shop is
 * delivered and the row marked sent through the guard's own `sending → sent` step; nothing is visible until it is
 * sent to that one shop. The text goes through the composer's rules first (`broadcastDraft`): what a real broadcast
 * could never hold, the hook refuses too (null, as for a shop that doesn't exist: the route answers 400).
 */
export async function deliverE2eBroadcast(input: {
  shopId: ShopId;
  title: string;
  body: string;
  showDays: number;
}): Promise<{ broadcastId: string; shops: number; recipients: number } | null> {
  const parsed = broadcastDraft.safeParse({
    title: input.title,
    body: input.body,
    when: { kind: "now" },
    showDays: input.showDays,
  });
  if (!parsed.success) return null;
  const draft = parsed.data;
  const [shop] = await db().select({ id: shops.id }).from(shops).where(eq(shops.id, input.shopId));
  if (!shop) return null;
  const id = newId();
  const scope = systemScope("E2E test hook: deliver one broadcast to the spec's own shop");
  return testWorkerTransaction(
    db(),
    scope,
    async (tx) => {
      await tx.execute(sql`
        INSERT INTO broadcasts (id, title, body, send_at, show_until, status)
        VALUES (${id}::uuid, ${draft.title}, ${draft.body}, now(),
                now() + make_interval(days => ${draft.showDays}::integer), 'sending')`);
    },
    async (tx) => {
      const b = await lockBroadcastForSend(scope, tx, id);
      if (!b) throw new Error("broadcast-deliver: row missing");
      const delivered = await deliverToShops(scope, tx, b, [shop.id]);
      await updateBroadcastSend(scope, tx, id, {
        status: "sent",
        addShops: delivered.shops,
        addRecipients: delivered.recipients,
      });
      return { broadcastId: id, ...delivered };
    },
  );
}

/**
 * P4-09 step H test hook `broadcasts-drop`: deletes one Playwright project's own E2E broadcasts (`Test broadcast <tag>
 * …`, any status; their `broadcast_shops` rows go with them), so a run never leaves scheduled ones holding the
 * five-waiting cap for the next run.
 */
export async function dropE2eBroadcasts(tag: string): Promise<{ dropped: number }> {
  const rows = await db()
    .delete(broadcasts)
    .where(like(broadcasts.title, `${E2E_BROADCAST_PREFIX} ${tag} %`))
    .returning({ id: broadcasts.id });
  return { dropped: rows.length };
}
