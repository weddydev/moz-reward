import { eq, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { newId } from "@/lib/id";
import { type AdminScope, mintAdminScope, mintShopScope } from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import { accountBlocks, sessions, users } from "@/server/db/schema";
import { transaction } from "@/server/repos/_base";
import { unblockUser } from "@/server/repos/admin-customers";
import { blockMovedTeam, MOVED_BLOCK_REASON } from "@/server/repos/shop-move";
import {
  makeAdmin,
  makeCustomerProfile,
  makeShop,
  makeStaff,
  makeUser,
} from "@/server/testing/factories";

/**
 * TEMPORARY (T-34, removed after P6-01). C-323 (docs/plans/fu-B-c323.md; drizzle/0152): the definer that closes a
 * moved shop's team sign-ins on staging. It takes only an account whose every shop is suspended and was exported by
 * the tool since that suspension; `admin_block_user` keeps refusing teams.
 */
const DENIED = "42501";

async function admin(role: AdminScope["role"] = "owner"): Promise<AdminScope> {
  const user = await makeUser();
  await makeAdmin(user.id, role);
  return mintAdminScope({ userId: user.id, role });
}

/** Suspended an hour ago. */
async function suspend(shopId: string): Promise<void> {
  await db().execute(sql`UPDATE shops SET status = 'suspended' WHERE id = ${shopId}`);
  await db()
    .execute(sql`INSERT INTO shop_suspensions (id, shop_id, suspended_at, suspended_by, reason)
    VALUES (${newId()}, ${shopId}, now() - interval '1 hour', ${newId()}, 'Moving to production.')`);
}
async function restore(shopId: string): Promise<void> {
  await db().execute(sql`UPDATE shop_suspensions SET restored_at = now(), restored_by = ${newId()},
    restore_reason = 'Back to trading.' WHERE shop_id = ${shopId} AND restored_at IS NULL`);
  await db().execute(sql`UPDATE shops SET status = 'active' WHERE id = ${shopId}`);
}
/** The audit row the export writes; `by` forges one with an actor. */
async function exported(shopId: string, o: { ago?: string; by?: string } = {}): Promise<void> {
  await db()
    .execute(sql`INSERT INTO audit_logs (id, actor_id, actor_role, action, entity, entity_id, at)
    VALUES (${newId()}, ${o.by ?? null}, ${o.by ? "admin" : "system"}, 'shop.export', 'shop', ${shopId},
      now() - ${o.ago ?? "1 minute"}::interval)`);
}
async function movedShop() {
  const shop = await makeShop();
  await suspend(shop.id);
  await exported(shop.id);
  return shop;
}
/** After the last role is given: a role change ends every session (0006). */
async function signIn(userId: string): Promise<void> {
  await db()
    .insert(sessions)
    .values({ id: newId(), userId, token: newId(), expiresAt: new Date(Date.now() + 3_600_000) });
}
async function member(shopId: string, role: "owner" | "staff" = "staff", active = true) {
  const user = await makeUser();
  await makeStaff(shopId, user.id, role, { active });
  await signIn(user.id);
  return user;
}
const close = (scope: AdminScope, userId: string) =>
  transaction(scope, (tx) => blockMovedTeam(scope, tx, { id: newId(), userId }));

async function state(userId: string) {
  const [user] = await db().select().from(users).where(eq(users.id, userId));
  const blocks = await db().select().from(accountBlocks).where(eq(accountBlocks.userId, userId));
  const open = await db().select().from(sessions).where(eq(sessions.userId, userId));
  return { blocked: user?.blockedAt != null, blocks, sessions: open.length };
}
async function untouched(userId: string): Promise<void> {
  expect(await state(userId)).toEqual({ blocked: false, blocks: [], sessions: 1 });
}
async function pgCode(run: () => Promise<unknown>): Promise<string | undefined> {
  try {
    await run();
  } catch (err) {
    const e = err as { code?: string; cause?: { code?: string } };
    return e.cause?.code ?? e.code;
  }
  return undefined;
}

describe("[P6-01] closing a moved shop's team sign-ins (admin_block_moved_team)", () => {
  it.each([
    ["the owner", "owner", true, "owner"],
    ["active staff", "staff", true, "owner"],
    ["former staff", "staff", false, "owner"],
    ["the owner, by a support admin", "owner", true, "support"],
  ] as const)(
    "closes %s: one block with the tool's reason, sessions gone",
    async (_n, role, active, by) => {
      const scope = await admin(by);
      const shop = await movedShop();
      const user = await member(shop.id, role, active);
      expect(await close(scope, user.id)).toBe("blocked");
      const after = await state(user.id);
      expect(after).toMatchObject({ blocked: true, sessions: 0 });
      // The function's own text must stay the one `reconcile` knows the tool's blocks by.
      expect(after.blocks).toMatchObject([
        { reason: MOVED_BLOCK_REASON, blockedBy: scope.userId, unblockedAt: null },
      ]);
      expect(await close(scope, user.id)).toBe("already");
      expect((await state(user.id)).blocks).toHaveLength(1);
    },
  );

  it("closes someone on two moved shops, not someone who also works at a shop that still trades", async () => {
    const scope = await admin();
    const [one, two, trading] = [await movedShop(), await movedShop(), await makeShop()];
    const both = await member(one.id);
    await makeStaff(two.id, both.id, "staff");
    const elsewhere = await member(one.id);
    await makeStaff(trading.id, elsewhere.id, "staff", { active: false });
    await signIn(elsewhere.id);
    expect(await close(scope, both.id)).toBe("blocked");
    expect(await close(scope, elsewhere.id)).toBe("other_shop");
    await untouched(elsewhere.id);
  });

  it.each([
    ["trades, never exported", async () => {}],
    ["trades, exported", (id: string) => exported(id)],
    ["is suspended, never exported", (id: string) => suspend(id)],
    [
      "was exported before its suspension",
      async (id: string) => {
        await exported(id, { ago: "2 hours" });
        await suspend(id);
      },
    ],
    [
      "was exported, then restored",
      async (id: string) => {
        await suspend(id);
        await exported(id);
        await restore(id);
      },
    ],
    [
      "was exported, restored and suspended again",
      async (id: string) => {
        await exported(id, { ago: "2 hours" });
        await suspend(id);
        await restore(id);
        await suspend(id);
      },
    ],
    [
      "has an export row written by a person",
      async (id: string) => {
        await suspend(id);
        await exported(id, { by: newId() });
      },
    ],
  ] as [string, (id: string) => Promise<void>][])(
    "refuses when the shop %s",
    async (_n, arrange) => {
      const shop = await makeShop();
      await arrange(shop.id);
      const user = await member(shop.id, "owner");
      expect(await close(await admin(), user.id)).toBe("other_shop");
      await untouched(user.id);
    },
  );

  it("refuses an admin on the team, a plain customer, an erased and an unknown account", async () => {
    const scope = await admin();
    const shop = await movedShop();
    const colleague = await member(shop.id);
    await makeAdmin(colleague.id, "support");
    await signIn(colleague.id);
    expect(await close(scope, colleague.id)).toBe("admin");
    await untouched(colleague.id);
    const customer = await makeUser();
    await makeCustomerProfile(customer.id);
    expect(await close(scope, customer.id)).toBe("not_team");
    const gone = await member(shop.id);
    await db().update(users).set({ erasedAt: new Date() }).where(eq(users.id, gone.id));
    expect(await close(scope, gone.id)).toBe("erased");
    expect(await close(scope, newId())).toBe("missing");
  });

  it("refuses an admin without the role, a shop's team and a call with no scope", async () => {
    const shop = await movedShop();
    const user = await member(shop.id, "owner");
    const call = sql`SELECT public.admin_block_moved_team(${newId()}::uuid, ${user.id}::uuid)`;
    const finance = await admin("finance");
    expect(await pgCode(() => transaction(finance, (tx) => tx.execute(call)))).toBe(DENIED);
    const owner = mintShopScope({ userId: user.id, shopId: shop.id, role: "owner" });
    expect(await pgCode(() => transaction(owner, (tx) => tx.execute(call)))).toBe(DENIED);
    await untouched(user.id);
  });

  it("doesn't wait for a restore that holds the shop, so the two can't deadlock", async () => {
    const scope = await admin();
    const shop = await movedShop();
    const user = await member(shop.id, "owner");
    await db().transaction(async (restoring) => {
      await restoring.execute(sql`SELECT 1 FROM shops WHERE id = ${shop.id} FOR UPDATE`);
      expect(await close(scope, user.id)).toBe("blocked");
      // What the restore needs next: its notice to the owner points at the user row.
      await restoring.execute(sql`SELECT 1 FROM users WHERE id = ${user.id} FOR KEY SHARE`);
    });
  });

  it("waits for an invite being accepted, then sees the new team row", async () => {
    const scope = await admin();
    const trading = await makeShop();
    const user = await member((await movedShop()).id);
    const closing = await db().transaction(async (accepting) => {
      await accepting.execute(
        sql`SELECT pg_advisory_xact_lock(hashtextextended(${`invite_accept:${user.id}`}, 0))`,
      );
      const result = close(scope, user.id);
      const deadline = Date.now() + 5_000;
      for (;;) {
        const [row] = [
          ...(await db().execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM pg_locks
            WHERE locktype = 'advisory' AND NOT granted
              AND database = (SELECT oid FROM pg_database WHERE datname = current_database())
              AND ((classid::bigint << 32) | objid::bigint)
                = hashtextextended(${`invite_accept:${user.id}`}, 0)`)),
        ];
        if ((row?.n ?? 0) > 0) break;
        if (Date.now() > deadline) throw new Error("the block never waited for the invite's lock");
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      await accepting.execute(sql`INSERT INTO shop_staff (id, shop_id, user_id, role, active)
        VALUES (${newId()}, ${trading.id}, ${user.id}, 'staff', true)`);
      return { result };
    });
    expect(await closing.result).toBe("other_shop");
    expect((await state(user.id)).blocked).toBe(false);
  });

  it("the admin's normal unblock undoes it", async () => {
    const scope = await admin();
    const user = await member((await movedShop()).id, "owner");
    expect(await close(scope, user.id)).toBe("blocked");
    const undo = await transaction(scope, (tx) =>
      unblockUser(scope, tx, { userId: user.id, reason: "Closed by mistake, opened again." }),
    );
    expect(undo).toBe("unblocked");
    expect((await state(user.id)).blocked).toBe(false);
  });

  it("[P6-01] its role reads only the columns it needs, and only the tool's export rows", async () => {
    const rows = await db().execute<{ t: string; cols: string }>(sql`
      SELECT table_name AS t, string_agg(column_name, ' ' ORDER BY column_name) AS cols
      FROM information_schema.column_privileges
      WHERE grantee = 'moz_account_block' AND privilege_type = 'SELECT'
        AND table_name IN ('shops', 'shop_staff', 'shop_suspensions', 'audit_logs') GROUP BY 1 ORDER BY 1`);
    expect([...rows]).toEqual([
      { t: "audit_logs", cols: "action actor_id actor_role at entity entity_id" },
      { t: "shop_staff", cols: "shop_id user_id" },
      { t: "shop_suspensions", cols: "restored_at shop_id suspended_at" },
      { t: "shops", cols: "id status" },
    ]);
    const writes = await db().execute(sql`SELECT 1 FROM information_schema.column_privileges
      WHERE grantee = 'moz_account_block' AND privilege_type <> 'SELECT'
        AND table_name IN ('shops', 'shop_staff', 'shop_suspensions', 'audit_logs')`);
    expect([...writes]).toEqual([]);
  });
});
