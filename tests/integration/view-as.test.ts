import { and, eq, type SQL, sql } from "drizzle-orm";
import postgres from "postgres";
import { beforeEach, describe, expect, it } from "vitest";
import { newId } from "@/lib/id";
import type { Principal } from "@/server/authz/policies";
import {
  type AdminScope,
  authScope,
  mintAdminScope,
  mintCustomerScope,
  mintShopScope,
  type ShopScope,
  mintViewAsScope,
  type ViewAsScope,
} from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import {
  adminMembers,
  adminViewSessions,
  auditLogs,
  feedback,
  memberNotes,
  memberships,
  sessions,
  shops,
} from "@/server/db/schema";
import { AppError } from "@/server/errors";
import { transaction, withScope } from "@/server/repos/_base";
import {
  deleteAllOwnSessions,
  deleteOwnSession,
  deleteUserSessions,
} from "@/server/repos/sessions";
import { readTeam } from "@/server/repos/staff";
import { openViewSession, readOpenViewSession, recordViewAsPageView } from "@/server/repos/view-as";
import { listFeedback } from "@/server/services/feedback-inbox";
import { readKitPage } from "@/server/services/shop-kit";
import { endExpiredView, exitViewAs, startViewAs } from "@/server/services/view-as";
import {
  makeAdmin,
  makeCustomerProfile,
  makeMembership,
  makeProgramme,
  makeShop,
  makeStaff,
  makeUser,
} from "@/server/testing/factories";
import { approvedVisit } from "@/server/testing/visits";

/**
 * P2-12 step C (plan docs/phases/P2-12-plan.md §3 and §7; drizzle/0060): view as shop. Start, replace and the
 * refusals; every shop table the dashboard reads returns the viewed shop's rows and no other shop's; writes refused
 * by READ ONLY (25006) and by RLS; each widened read definer; expiry; every session-deletion path and the 2 h cap;
 * a demoted or deactivated admin; the tables a view never sees; the page audit row.
 */
const DENIED = "42501";
const READ_ONLY = "25006";

async function pgCode(run: () => Promise<unknown>): Promise<string | undefined> {
  try {
    await run();
  } catch (err) {
    const e = err as { code?: string; cause?: { code?: string } };
    return e.cause?.code ?? e.code;
  }
  return undefined;
}

async function appError(run: () => Promise<unknown>): Promise<AppError> {
  try {
    await run();
  } catch (err) {
    if (err instanceof AppError) return err;
    throw err;
  }
  throw new Error("expected an AppError");
}

async function sessionFor(userId: string): Promise<string> {
  const [row] = await db()
    .insert(sessions)
    .values({ userId, token: `t_${newId()}`, expiresAt: new Date(Date.now() + 3_600_000) })
    .returning({ id: sessions.id });
  if (!row) throw new Error("no session");
  return row.id;
}

type Admin = { scope: AdminScope; principal: Principal; sessionId: string };

async function admin(role: AdminScope["role"]): Promise<Admin> {
  const user = await makeUser();
  await makeAdmin(user.id, role);
  const sessionId = await sessionFor(user.id);
  return {
    scope: mintAdminScope({ userId: user.id, role }),
    sessionId,
    principal: {
      userId: user.id,
      mfaVerified: true,
      sessionCreatedAt: new Date(),
      sessionId,
      shopRoles: [],
      adminRole: role,
      // makeAdmin registers a passkey for an owner (P5-07 rule), as a real owner has one.
      hasPasskey: true,
    },
  };
}

/** A shop with an owner, a member with an approved visit (ledger rows, a reward) and a programme. */
async function shopWithData(name: string) {
  const [shop, owner, customer] = await Promise.all([
    makeShop({ status: "active", name }),
    makeUser(),
    makeUser(),
  ]);
  await Promise.all([
    makeStaff(shop.id, owner.id, "owner"),
    makeProgramme(shop.id, 1_000, { milestones: [], streak: null, rewardValidDays: 90 }),
  ]);
  await makeCustomerProfile(customer.id);
  const member = await makeMembership(customer.id, shop.id, { progressGold: 950 });
  await approvedVisit(member);
  await db()
    .insert(memberNotes)
    .values({
      shopId: shop.id,
      memberUserId: customer.id,
      body: `${name} note`,
      updatedBy: owner.id,
    });
  return { shop, ownerId: owner.id, customerId: customer.id, member };
}

async function world() {
  const [a, b, owner, support] = await Promise.all([
    shopWithData("View A"),
    shopWithData("View B"),
    admin("owner"),
    admin("support"),
  ]);
  return { a, b, owner, support };
}

let w: Awaited<ReturnType<typeof world>>;
beforeEach(async () => {
  w = await world();
});

async function view(who: Admin = w.owner, shopId: string = w.a.shop.id): Promise<ViewAsScope> {
  const { viewSessionId } = await startViewAs(who.scope, who.principal, shopId);
  return mintViewAsScope({
    userId: who.scope.userId,
    adminRole: who.scope.role as ViewAsScope["adminRole"],
    shopId,
    viewSessionId,
  });
}

const viewRow = async (id: string) => {
  const [row] = await db().select().from(adminViewSessions).where(eq(adminViewSessions.id, id));
  if (!row) throw new Error("no view row");
  return row;
};

/** The shop a view resolves to in the database right now (NULL once it stops counting). */
const viewShop = (v: ViewAsScope) =>
  transaction(v, async (tx) => {
    const r = await tx.execute<{ shop: string | null }>(
      sql`SELECT app_viewas_shop_id()::text AS shop`,
    );
    return (r as unknown as { shop: string | null }[])[0]?.shop ?? null;
  });

/** The shops whose members a scope can read (memberships have no public policy, unlike the shop directory). */
const memberShops = (scope: ViewAsScope) =>
  withScope(scope, (q) => q.selectDistinct({ id: memberships.shopId }).from(memberships)).then(
    (r) => r.map((x) => x.id),
  );

const auditRows = (action: string, actorId: string) =>
  db()
    .select()
    .from(auditLogs)
    .where(and(eq(auditLogs.action, action), eq(auditLogs.actorId, actorId)));

describe("[P2-12] view as shop: start, replace, exit", () => {
  it("an admin owner opens a 30-minute view of a shop, audited view_as.start; exit ends it once", async () => {
    const { viewSessionId, expiresAt } = await startViewAs(
      w.owner.scope,
      w.owner.principal,
      w.a.shop.id,
    );
    const row = await viewRow(viewSessionId);
    expect(row.shopId).toBe(w.a.shop.id);
    expect(row.authSessionId).toBe(w.owner.sessionId);
    expect(row.expiresAt.getTime() - row.startedAt.getTime()).toBe(30 * 60_000);
    expect(expiresAt.getTime()).toBe(row.expiresAt.getTime());
    const open = await readOpenViewSession(w.owner.scope, w.owner.sessionId);
    expect(open).toMatchObject({
      id: viewSessionId,
      shopId: w.a.shop.id,
      shopName: "View A",
      expired: false,
    });
    expect(
      await readOpenViewSession(w.owner.scope, await sessionFor(w.owner.scope.userId)),
    ).toBeNull();

    const [start] = await auditRows("view_as.start", w.owner.scope.userId);
    expect(start).toMatchObject({
      actorRole: "admin:owner",
      entity: "shop",
      entityId: w.a.shop.id,
    });

    expect(await exitViewAs(w.owner.scope)).toEqual({ shopId: w.a.shop.id });
    expect(await viewRow(viewSessionId)).toMatchObject({ endReason: "exit" });
    expect(await exitViewAs(w.owner.scope)).toBeNull();
    expect(await auditRows("view_as.end", w.owner.scope.userId)).toHaveLength(1);
  });

  it("an admin support may view too; a newer view replaces the older one (replaced, audited), which stops reading", async () => {
    const first = await view(w.support, w.a.shop.id);
    const second = await view(w.support, w.b.shop.id);
    expect(await viewRow(first.viewSessionId)).toMatchObject({ endReason: "replaced" });
    expect(await viewRow(second.viewSessionId)).toMatchObject({ endedAt: null });
    const [ended] = await auditRows("view_as.end", w.support.scope.userId);
    expect(ended).toMatchObject({ entityId: w.a.shop.id, actorRole: "admin:support" });
    expect(ended?.meta).toMatchObject({ reason: "replaced", viewSessionId: first.viewSessionId });
    expect(await memberShops(first)).toEqual([]);
    expect(await memberShops(second)).toEqual([w.b.shop.id]);
  });

  it("moderator and finance admins are refused, by the service and by RLS", async () => {
    for (const role of ["moderator", "finance"] as const) {
      const a = await admin(role);
      expect((await appError(() => startViewAs(a.scope, a.principal, w.a.shop.id))).code).toBe(
        "FORBIDDEN",
      );
      expect(
        await pgCode(() =>
          openViewSession(a.scope, { shopId: w.a.shop.id, authSessionId: a.sessionId }),
        ),
      ).toBe(DENIED);
    }
  });

  it("an admin with an active shop membership is refused, by the service and by the database guard [10]", async () => {
    await makeStaff(w.b.shop.id, w.owner.scope.userId, "staff");
    const member = {
      ...w.owner.principal,
      shopRoles: [{ shopId: w.b.shop.id, role: "staff" as const, perAwardLimit: 200 }],
    };
    expect((await appError(() => startViewAs(w.owner.scope, member, w.a.shop.id))).code).toBe(
      "FORBIDDEN",
    );
    // The principal can be stale; the guard reads shop_staff itself.
    expect(
      await pgCode(() =>
        openViewSession(w.owner.scope, { shopId: w.a.shop.id, authSessionId: w.owner.sessionId }),
      ),
    ).toBe(DENIED);
  });

  it("a session that isn't the admin's, an expired one, or one past the 2 h cap can't open a view", async () => {
    const foreign = await sessionFor(w.support.scope.userId);
    const expired = await sessionFor(w.owner.scope.userId);
    await db()
      .update(sessions)
      .set({ expiresAt: new Date(Date.now() - 1_000) })
      .where(eq(sessions.id, expired));
    const old = await sessionFor(w.owner.scope.userId);
    await db()
      .update(sessions)
      .set({ createdAt: sql`now() - interval '2 hours 1 minute'` })
      .where(eq(sessions.id, old));
    for (const authSessionId of [foreign, expired, old]) {
      expect(
        await pgCode(() => openViewSession(w.owner.scope, { shopId: w.a.shop.id, authSessionId })),
      ).toBe(DENIED);
    }
    const { sessionId: _drop, ...noSession } = w.owner.principal;
    expect((await appError(() => startViewAs(w.owner.scope, noSession, w.a.shop.id))).code).toBe(
      "REAUTH_REQUIRED",
    );
  });

  it("an archived or unknown shop is NOT_FOUND", async () => {
    await db().update(shops).set({ archivedAt: new Date() }).where(eq(shops.id, w.b.shop.id));
    for (const shopId of [w.b.shop.id, newId()]) {
      expect(
        (await appError(() => startViewAs(w.owner.scope, w.owner.principal, shopId))).code,
      ).toBe("NOT_FOUND");
    }
    expect(await adminViewRows(w.owner.scope.userId)).toHaveLength(0);
  });

  it("the database sets the times, and only an open view's end columns change, once", async () => {
    const v = await view();
    // An `expired` end before the 30 minutes are over is refused (check_violation).
    expect(await pgCode(() => endExpiredView(w.owner.scope, v.viewSessionId))).toBe("23514");
    expect(
      await pgCode(() =>
        transaction(w.owner.scope, (tx) =>
          tx
            .update(adminViewSessions)
            .set({ endedAt: sql`now()`, endReason: "signed_out" })
            .where(eq(adminViewSessions.id, v.viewSessionId)),
        ),
      ),
    ).toBe(DENIED);
    await exitViewAs(w.owner.scope);
    expect(
      await pgCode(() =>
        transaction(w.owner.scope, (tx) =>
          tx
            .update(adminViewSessions)
            .set({ endedAt: sql`now()`, endReason: "exit" })
            .where(eq(adminViewSessions.id, v.viewSessionId)),
        ),
      ),
    ).toBe(DENIED);
  });
});

const adminViewRows = (userId: string) =>
  db().select().from(adminViewSessions).where(eq(adminViewSessions.adminUserId, userId));

describe("[P2-12] view as shop: reads", () => {
  it("every table with a view-as policy returns all of the viewed shop's rows and none of another shop's", async () => {
    const v = await view();
    const tables = (await db().execute<{ table: string; cmd: string }>(sql`
      SELECT tablename AS table, cmd FROM pg_policies
       WHERE schemaname = 'public' AND qual LIKE '%app_viewas_shop_id()%' ORDER BY 1`)) as unknown as {
      table: string;
      cmd: string;
    }[];
    expect(tables.length).toBeGreaterThanOrEqual(19);
    // SELECT only: no view-as policy ever lets a write through.
    expect(tables.filter((t) => t.cmd !== "SELECT")).toEqual([]);
    // Baseline: the same admin with a forged view id sees only what any signed-in admin may (the public shop
    // directory, active programmes…). A view must add exactly the viewed shop's rows to that, nothing else.
    const none = mintViewAsScope({ ...v, viewSessionId: newId() });
    const counts = async (scope: ViewAsScope | null, table: string) => {
      const col = sql.identifier(table === "shops" ? "id" : "shop_id");
      const q = sql`SELECT count(*) FILTER (WHERE ${col} = ${w.a.shop.id})::int AS a,
                           count(*) FILTER (WHERE ${col} <> ${w.a.shop.id})::int AS other
                      FROM ${sql.identifier(table)}`;
      const rows = scope ? await transaction(scope, (tx) => tx.execute(q)) : await db().execute(q);
      const [row] = rows as unknown as { a: number; other: number }[];
      return { a: row?.a ?? 0, other: row?.other ?? 0 };
    };
    let withRows = 0;
    for (const { table } of tables) {
      const [seen, base, truth] = await Promise.all([
        counts(v, table),
        counts(none, table),
        counts(null, table),
      ]);
      expect({ table, a: seen.a, other: seen.other }).toEqual({
        table,
        a: truth.a,
        other: base.other,
      });
      if (truth.a > base.a) withRows += 1;
    }
    // The world gives the main dashboard tables rows the baseline can't see, so the check isn't vacuous.
    expect(withRows).toBeGreaterThanOrEqual(6);
  });

  it("plans, invoices, customer exports and receipt counters have no view-as policy (C-120)", async () => {
    const rows = (await db().execute<{ table: string }>(sql`
      SELECT DISTINCT tablename AS table FROM pg_policies
       WHERE schemaname = 'public' AND qual LIKE '%app_viewas_shop_id()%'
         AND tablename IN ('plans', 'invoices', 'customer_exports', 'shop_receipt_counters')`)) as unknown as unknown[];
    expect(rows).toEqual([]);
  });

  it("each widened read definer gives a view exactly what the shop's owner sees, and nothing of another shop", async () => {
    const v = await view();
    const definers = (scope: ViewAsScope | ShopScope) =>
      transaction(scope, async (tx) => {
        const rows = async <T>(q: SQL) => (await tx.execute(q)) as unknown as T[];
        return {
          directory: (
            await rows<{ id: string }>(sql`
              SELECT member_user_id::text AS id FROM public.shop_customer_directory(now(),
                date_trunc('month', now()), 'all', 'recent', NULL, NULL, NULL, NULL, NULL, 50)`)
          ).map((r) => r.id),
          // `top_as_of` is the call's own clock, not shop data.
          counts:
            await rows(sql`SELECT all_members, lapsed, close_to_reward, top_spenders, new_this_month
                                   FROM public.shop_customer_segment_counts(now(), date_trunc('month', now()))`),
          cards: (
            await rows<{ id: string }>(sql`SELECT user_id::text AS id FROM public.shop_member_cards(
              ${sql.param([w.a.customerId, w.b.customerId])}::uuid[])`)
          ).map((r) => r.id),
          repeat:
            await rows(sql`SELECT * FROM public.shop_repeat_visitors(now() - interval '30 days',
                                   now() + interval '1 minute') ORDER BY day NULLS FIRST`),
          team: (await readTeam(scope, tx)).map((m) => m.userId),
        };
      });
    const owner = (x: typeof w.a) =>
      mintShopScope({ userId: x.ownerId, shopId: x.shop.id, role: "owner" });
    const [seen, ownA, ownB] = await Promise.all([
      definers(v),
      definers(owner(w.a)),
      definers(owner(w.b)),
    ]);
    expect(seen).toEqual(ownA);
    expect(seen.directory).toEqual([w.a.customerId]);
    expect(seen.cards).toEqual([w.a.customerId]);
    expect(seen.team).toEqual([w.a.ownerId]);
    expect(seen.repeat).not.toEqual([]);
    expect(ownB.directory).toEqual([w.b.customerId]);
  });

  it("the Kit page loads in a view (its shop read needs no membership there), and only the viewed shop's", async () => {
    const v = await view();
    const page = await readKitPage(v);
    expect(page.shopCode).toBe(w.a.shop.shopCode);
    expect(page.canRequestReplacement).toBe(false);
    const other = mintViewAsScope({ ...v, shopId: w.b.shop.id });
    expect((await appError(() => readKitPage(other))).code).toBe("NOT_FOUND");
  });

  it("with no open view (exited), every definer refuses or returns nothing and every table reads empty", async () => {
    const v = await view();
    await exitViewAs(w.owner.scope);
    expect(await viewShop(v)).toBeNull();
    expect(await memberShops(v)).toEqual([]);
    expect(
      await pgCode(() =>
        transaction(v, (tx) =>
          tx.execute(
            sql`SELECT * FROM public.shop_repeat_visitors(now() - interval '1 day', now())`,
          ),
        ),
      ),
    ).toBe(DENIED);
    expect(await pgCode(() => readTeam(v))).toBe(DENIED);
  });

  it("a view-as scope naming another admin's view, or a forged view id, reads nothing", async () => {
    const v = await view(w.owner, w.a.shop.id);
    const stolen = mintViewAsScope({ ...v, userId: w.support.scope.userId, adminRole: "support" });
    const forged = mintViewAsScope({ ...v, viewSessionId: newId() });
    expect(await memberShops(stolen)).toEqual([]);
    expect(await memberShops(forged)).toEqual([]);
  });
});

describe("[P2-12] view as shop: read-only [8]", () => {
  it("a write under a view fails READ ONLY (25006), with or without an open transaction", async () => {
    const v = await view();
    const write = (q: Parameters<Parameters<typeof withScope>[1]>[0]) =>
      q.update(shops).set({ name: "Hijacked" }).where(eq(shops.id, w.a.shop.id));
    expect(await pgCode(() => transaction(v, (tx) => write(tx)))).toBe(READ_ONLY);
    expect(await pgCode(() => withScope(v, (q) => write(q)))).toBe(READ_ONLY);
    expect(
      await pgCode(() =>
        withScope(v, (q) =>
          q.insert(memberNotes).values({
            shopId: w.a.shop.id,
            memberUserId: w.b.customerId,
            body: "x",
            updatedBy: v.userId,
          }),
        ),
      ),
    ).toBe(READ_ONLY);
  });

  it("without READ ONLY, RLS still refuses: no write policy or guard matches app.scope = 'viewas'", async () => {
    const v = await view();
    const client = postgres(process.env.DATABASE_URL ?? "", { max: 1, onnotice: () => {} });
    try {
      const asView = (tx: postgres.TransactionSql) =>
        tx`SELECT set_config('app.scope', 'viewas', true), set_config('app.user_id', ${v.userId}, true),
                  set_config('app.shop_id', '', true), set_config('app.view_session_id', ${v.viewSessionId}, true)`;
      const updated = await client.begin(async (tx) => {
        await asView(tx);
        return tx`UPDATE shops SET name = 'Hijacked' WHERE id = ${w.a.shop.id} RETURNING id`;
      });
      expect(updated).toHaveLength(0);
      const insert = pgCode(() =>
        client.begin(async (tx) => {
          await asView(tx);
          await tx`INSERT INTO member_notes (shop_id, member_user_id, body, updated_by)
                   VALUES (${w.a.shop.id}, ${w.b.customerId}, 'x', ${v.userId})`;
        }),
      );
      expect(await insert).toBe(DENIED);
      // A write definer (the phone reveal, C-120) refuses a view too.
      const reveal = pgCode(() =>
        client.begin(async (tx) => {
          await asView(tx);
          await tx`SELECT * FROM public.reveal_member_phone(${newId()}::uuid, ${w.a.member.id}::uuid)`;
        }),
      );
      expect(await reveal).toBe(DENIED);
    } finally {
      await client.end();
    }
    const [shop] = await db()
      .select({ name: shops.name })
      .from(shops)
      .where(eq(shops.id, w.a.shop.id));
    expect(shop?.name).toBe("View A");
  });
});

describe("[P2-12] view as shop: expiry and the end of the auth session [9][20]", () => {
  const backdate = (id: string) =>
    db()
      .update(adminViewSessions)
      .set({
        startedAt: sql`now() - interval '31 minutes'`,
        expiresAt: sql`now() - interval '1 minute'`,
      })
      .where(eq(adminViewSessions.id, id));

  it("after 30 minutes the view reads nothing; the next request ends it lazily as expired, audited", async () => {
    const v = await view();
    await backdate(v.viewSessionId);
    expect(await viewShop(v)).toBeNull();
    expect(await memberShops(v)).toEqual([]);
    expect(await readOpenViewSession(w.owner.scope, w.owner.sessionId)).toMatchObject({
      expired: true,
    });
    expect(await endExpiredView(w.owner.scope, v.viewSessionId)).toEqual({ shopId: w.a.shop.id });
    expect(await viewRow(v.viewSessionId)).toMatchObject({ endReason: "expired" });
    const [ended] = await auditRows("view_as.end", w.owner.scope.userId);
    expect(ended?.meta).toMatchObject({ reason: "expired" });
    expect(await readOpenViewSession(w.owner.scope, w.owner.sessionId)).toBeNull();
  });

  const deletions: [string, (a: Admin) => Promise<unknown>][] = [
    [
      "sign-out (identity layer)",
      (a) => deleteUserSessions(authScope("test: sign-out"), a.scope.userId),
    ],
    [
      "revoking this device",
      (a) => deleteOwnSession(mintCustomerScope({ userId: a.scope.userId }), a.sessionId),
    ],
    ["revoke all", (a) => deleteAllOwnSessions(mintCustomerScope({ userId: a.scope.userId }))],
    [
      "privilege change: demoted to moderator",
      (a) =>
        db()
          .update(adminMembers)
          .set({ role: "moderator" })
          .where(eq(adminMembers.userId, a.scope.userId)),
    ],
    [
      "privilege change: deactivated",
      (a) =>
        db()
          .update(adminMembers)
          .set({ active: false })
          .where(eq(adminMembers.userId, a.scope.userId)),
    ],
  ];
  for (const [name, end] of deletions) {
    it(`${name} ends the view as signed_out, and the view reads nothing`, async () => {
      const v = await view();
      await end(w.owner);
      expect(await viewRow(v.viewSessionId)).toMatchObject({ endReason: "signed_out" });
      expect(await viewShop(v)).toBeNull();
      expect(await memberShops(v)).toEqual([]);
    });
  }

  it("the 2 h admin cap (no row deleted) stops the view reading", async () => {
    const v = await view();
    expect(await viewShop(v)).toBe(w.a.shop.id);
    await db()
      .update(sessions)
      .set({ createdAt: sql`now() - interval '2 hours 1 minute'` })
      .where(eq(sessions.id, w.owner.sessionId));
    expect(await viewShop(v)).toBeNull();
    expect(await memberShops(v)).toEqual([]);
  });

  it("another user's session ending leaves the view open", async () => {
    const v = await view();
    await deleteUserSessions(authScope("test: someone else signs out"), w.support.scope.userId);
    expect(await viewRow(v.viewSessionId)).toMatchObject({ endedAt: null });
    expect(await viewShop(v)).toBe(w.a.shop.id);
  });
});

describe("[P2-12] view as shop: page audit [4][12]", () => {
  it("each recorded page view is one view_as.page row naming the admin, the shop, the path and the entity", async () => {
    const v = await view();
    await recordViewAsPageView(w.owner.scope, v, {
      path: "/dashboard/customers",
      entity: "customers",
    });
    const rows = await auditRows("view_as.page", w.owner.scope.userId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      actorRole: "admin:owner",
      entity: "customers",
      entityId: w.a.shop.id,
    });
    expect(rows[0]?.meta).toMatchObject({
      viewas: true,
      viewSessionId: v.viewSessionId,
      path: "/dashboard/customers",
    });
  });
});

describe("[P3-03] view as shop: the feedback inbox", () => {
  it("[P3-03] an admin's view reads the viewed shop's feedback only, and can't reply", async () => {
    for (const s of [w.a, w.b])
      await db().insert(feedback).values({
        shopId: s.shop.id,
        membershipId: s.member.id,
        stars: 3,
        note: s.shop.name,
        idempotencyKey: newId(),
      });
    const v = await view();
    const { rows } = await listFeedback(v, { limit: 25 });
    expect(rows.map((r) => r.note)).toEqual(["View A"]);
    expect(rows[0]?.customerName).toBeTruthy();
    expect(
      await pgCode(() =>
        withScope(v, (q) =>
          q.execute(sql`INSERT INTO feedback_replies (feedback_id, shop_id, body, replied_by)
                        VALUES (${rows[0]!.id}::uuid, ${w.a.shop.id}::uuid, 'Hi', ${v.userId}::uuid)`),
        ),
      ),
    ).toBe("25006");
    // Without an open view an admin reads no feedback.
    expect([...(await withScope(w.owner.scope, (q) => q.select().from(feedback)))]).toEqual([]);
  });
});
