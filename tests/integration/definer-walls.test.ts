import { eq, ne, type SQL, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { newId } from "@/lib/id";
import { type AdminScope, mintAdminScope, mintShopScope } from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import { pgError } from "@/server/db/pg-error";
import { adminMembers, shopStaff, users } from "@/server/db/schema";
import { withScope } from "@/server/repos/_base";
import { inviteTokenHash } from "@/server/security/invite-token";
import { fakeEmail, makeAdmin, makeShop, makeStaff, makeUser } from "../fixtures/factories";

/**
 * P5-14 definer walls (migration p5_14_definer_walls): the last-owner helpers answer no login role, their triggers
 * still work for every role that writes the tables, and "is this an active admin?" answers an admin owner only.
 */
const LOGIN_ROLES = ["moz_app", "moz_worker", "moz_auth"] as const;
type LoginRole = (typeof LOGIN_ROLES)[number];

/** The refusal's SQLSTATE and constraint, {} when it went through. */
async function refusal(
  run: () => Promise<unknown>,
): Promise<{ code?: string; constraint?: string }> {
  try {
    await run();
    return {};
  } catch (e) {
    const pg = pgError(e);
    if (!pg.code) throw e;
    return pg;
  }
}

const as = (role: LoginRole, q: SQL) =>
  refusal(() =>
    db().transaction(async (tx) => {
      await tx.execute(sql.raw(`SET LOCAL ROLE ${role}`));
      await tx.execute(q);
    }),
  );

const SHOP_WALL = { code: "23514", constraint: "shop_staff_last_owner" };
const ADMIN_WALL = { code: "23514", constraint: "admin_members_last_owner" };

describe("[P5-14] the last-owner helpers answer no login role", () => {
  it.each(LOGIN_ROLES)("%s can't call one, for its own or any other team", async (role) => {
    const shop = await makeShop();
    const owner = await makeUser();
    await makeStaff(shop.id, owner.id, "owner");
    for (const q of [
      sql`SELECT public.shop_lock_other_owners(${shop.id}::uuid, ${newId()}::uuid)`,
      sql`SELECT public.shop_staff_cascading(${shop.id}::uuid, ${owner.id}::uuid)`,
      sql`SELECT public.admin_lock_other_owners(${newId()}::uuid)`,
      sql`SELECT public.admin_members_cascading(${owner.id}::uuid)`,
    ]) {
      expect(await as(role, q)).toEqual({ code: "42501" });
    }
  });

  it("only the erasure and a customer's own deletion start may ask, besides the owners", async () => {
    const grants = await db().execute<{ fn: string; roles: string[] }>(sql`
      SELECT p.proname AS fn,
             array_agg(CASE a.grantee WHEN 0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee)::text END) AS roles
        FROM pg_proc p
       CROSS JOIN LATERAL aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
       WHERE p.proname IN ('shop_lock_other_owners', 'shop_staff_cascading', 'admin_lock_other_owners',
                           'admin_members_cascading', 'shop_staff_keep_an_owner', 'admin_members_keep_an_owner') AND a.grantee <> p.proowner
       GROUP BY p.proname ORDER BY p.proname`);
    expect([...grants].map((g) => ({ ...g, roles: [...g.roles].sort() }))).toEqual([
      { fn: "shop_lock_other_owners", roles: ["moz_deletion_start", "moz_erasure"] },
      { fn: "shop_staff_cascading", roles: ["moz_erasure"] },
    ]);
  });

  it("their trigger functions run as the helpers' owners", async () => {
    const fns = await db().execute<{ fn: string; owner: string; definer: boolean }>(sql`
      SELECT p.proname AS fn, pg_get_userbyid(p.proowner)::text AS owner, p.prosecdef AS definer
        FROM pg_proc p WHERE p.proname IN ('shop_staff_keep_an_owner', 'admin_members_keep_an_owner')
       ORDER BY p.proname`);
    expect([...fns]).toEqual([
      { fn: "admin_members_keep_an_owner", owner: "moz_admin_team", definer: true },
      { fn: "shop_staff_keep_an_owner", owner: "moz_invite", definer: true },
    ]);
  });
});

describe("[P5-14] the last-owner triggers still work for every role that writes the tables", () => {
  it("shop team: the web role and the worker are refused the last owner, and pass with a second one", async () => {
    const shop = await makeShop();
    const a = await makeUser();
    const rowA = await makeStaff(shop.id, a.id, "owner");
    const scope = mintShopScope({ userId: a.id, shopId: shop.id, role: "owner" });
    const web = (id: string) =>
      refusal(() =>
        withScope(scope, (q) =>
          q.execute(sql`UPDATE shop_staff SET active = false WHERE id = ${id}`),
        ),
      );
    const drop = sql`DELETE FROM shop_staff WHERE id = ${rowA.id}`;
    expect(await web(rowA.id)).toEqual(SHOP_WALL);
    expect(await as("moz_worker", drop)).toEqual(SHOP_WALL);

    const b = await makeUser();
    const rowB = await makeStaff(shop.id, b.id, "owner");
    expect(await web(rowB.id)).toEqual({});
    const [after] = await db().select().from(shopStaff).where(eq(shopStaff.id, rowB.id));
    expect(after?.active).toBe(false);
    expect(await web(rowA.id)).toEqual(SHOP_WALL);
    await db().update(shopStaff).set({ active: true }).where(eq(shopStaff.id, rowB.id));
    expect(await as("moz_worker", drop)).toEqual({});
  });

  it("admin team: the web role and the worker are refused the last owner, and pass with a second one", async () => {
    const a = await makeUser();
    await makeAdmin(a.id, "owner");
    await db().update(adminMembers).set({ role: "support" }).where(ne(adminMembers.userId, a.id));
    const scope = mintAdminScope({ userId: a.id, role: "owner" });
    const web = (id: string) =>
      refusal(() =>
        withScope(scope, (q) =>
          q.execute(sql`UPDATE admin_members SET role = 'support' WHERE user_id = ${id}`),
        ),
      );
    const drop = sql`DELETE FROM admin_members WHERE user_id = ${a.id}`;
    expect(await web(a.id)).toEqual(ADMIN_WALL);
    expect(await as("moz_worker", drop)).toEqual(ADMIN_WALL);

    const b = await makeUser();
    await makeAdmin(b.id, "owner");
    expect(await web(b.id)).toEqual({});
    expect(await web(a.id)).toEqual(ADMIN_WALL);
    await db().update(adminMembers).set({ role: "owner" }).where(eq(adminMembers.userId, b.id));
    expect(await as("moz_worker", drop)).toEqual({});
  });

  it("an account's own deletion still cascades past both walls (the sign-in role)", async () => {
    const shop = await makeShop();
    const shopOwner = await makeUser();
    await makeStaff(shop.id, shopOwner.id, "owner");
    const admin = await makeUser();
    await makeAdmin(admin.id, "owner");
    for (const id of [shopOwner.id, admin.id]) {
      expect(await as("moz_auth", sql`DELETE FROM users WHERE id = ${id}`)).toEqual({});
      expect(await db().select().from(users).where(eq(users.id, id))).toEqual([]);
    }
  });
});

describe("[P5-14] whether an address is an active admin is an admin owner's question", () => {
  it("an owner is answered; any other scope, and no scope, is refused", async () => {
    const owner = await makeUser();
    await makeAdmin(owner.id, "owner");
    const support = await makeUser();
    await makeAdmin(support.id, "support");
    const shop = await makeShop();
    const shopOwner = await makeUser();
    await makeStaff(shop.id, shopOwner.id, "owner");
    const ask = (email: string) => sql`SELECT public.admin_email_is_active_admin(${email}) AS yes`;
    const ownerScope = mintAdminScope({ userId: owner.id, role: "owner" });
    const answer = async (email: string) => {
      const [row] = await withScope(ownerScope, (q) => q.execute<{ yes: boolean }>(ask(email)));
      return row?.yes;
    };
    expect(await answer(support.email.toUpperCase())).toBe(true);
    expect(await answer(shopOwner.email)).toBe(false);
    for (const scope of [
      mintAdminScope({ userId: support.id, role: "support" }),
      // A forged role: the database reads the role from the admin row, not from the scope.
      mintAdminScope({ userId: support.id, role: "owner" }),
      mintShopScope({ userId: shopOwner.id, shopId: shop.id, role: "owner" }),
    ]) {
      expect(await refusal(() => withScope(scope, (q) => q.execute(ask(owner.email))))).toEqual({
        code: "42501",
      });
    }
    expect(await as("moz_app", ask(owner.email))).toEqual({ code: "42501" });
  });

  it("a support admin's insert is refused alike for an admin's address and a stranger's", async () => {
    const support = await makeUser();
    await makeAdmin(support.id, "support");
    const other = await makeUser();
    await makeAdmin(other.id, "owner");
    const scope: AdminScope = mintAdminScope({ userId: support.id, role: "support" });
    const insert = (email: string) =>
      refusal(() =>
        withScope(scope, (q) =>
          q.execute(
            sql`INSERT INTO admin_invites (id, email, role, token_hash, expires_at, invited_by)
                VALUES (${newId()}, ${email}, 'support', ${inviteTokenHash(newId())},
                        now() + interval '72 hours', ${support.id})`,
          ),
        ),
      );
    expect(await insert(other.email)).toEqual({ code: "42501" });
    expect(await insert(fakeEmail("stranger"))).toEqual({ code: "42501" });
  });
});
