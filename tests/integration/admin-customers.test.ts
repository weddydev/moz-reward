import { randomBytes } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { BLOCKED_SIGN_IN_MESSAGE, SIGN_IN_REFUSAL_CODES } from "@/lib/customer-admin";
import { newId } from "@/lib/id";
import { getAuth } from "@/server/auth/auth";
import { type AdminScope, authScope, mintAdminScope, mintShopScope } from "@/server/authz/scope";
import { cacheKey, cacheRedis } from "@/server/cache";
import { testOwnerDb as db } from "@/server/db/client";
import {
  accountBlocks,
  accountRecoveries,
  adminInvites,
  auditLogs,
  dataRequests,
  sessions,
  staffInvites,
  twoFactors,
  users,
} from "@/server/db/schema";
import { AppError } from "@/server/errors";
import { transaction, withScope } from "@/server/repos/_base";
import { blockUser } from "@/server/repos/admin-customers";
import { acceptAdminInviteRow } from "@/server/repos/admin-team";
import { acceptInviteRow } from "@/server/repos/staff";
import { inviteTokenHash } from "@/server/security/invite-token";
import { cancelAccountRecovery } from "@/server/services/account-recovery";
import {
  ADMIN_CUSTOMER_MESSAGES,
  blockCustomer,
  CUSTOMER_SEARCH_LIMIT,
  listPendingCustomerRequests,
  readAdminCustomerDetail,
  searchCustomers,
  unblockCustomer,
} from "@/server/services/admin-customers";
import { openCustomerDataRequest } from "@/server/services/data-requests";
import {
  makeAdmin,
  makeCustomerProfile,
  makeMembership,
  makeShop,
  makeStaff,
  makeUser,
  setCustomerPhone,
} from "@/server/testing/factories";

/**
 * P2-13 step B (PRODUCT §16; plan docs/phases/P2-13-plan.md §3; drizzle/0071): blocking a customer account ends its
 * sessions and refuses every new one; the reason stays out of the audit row; only admin owner/support, through the
 * definers, never on an admin account.
 */
const DENIED = "42501";
const IP = "203.0.113.7";
const REASON = "Repeated abuse reported by three shops.";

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

async function admin(role: AdminScope["role"]): Promise<AdminScope> {
  const user = await makeUser();
  await makeAdmin(user.id, role);
  return mintAdminScope({ userId: user.id, role });
}

async function customer() {
  const user = await makeUser({ password: null });
  await makeCustomerProfile(user.id);
  return user;
}

async function addSession(userId: string): Promise<void> {
  await db()
    .insert(sessions)
    .values({
      id: newId(),
      userId,
      token: newId(),
      expiresAt: new Date(Date.now() + 3_600_000),
    });
}

const sessionCount = async (userId: string): Promise<number> =>
  (await db().select().from(sessions).where(eq(sessions.userId, userId))).length;

type TestHelpers = { login(o: { userId: string }): Promise<{ token: string }> };
const helpers = async (): Promise<TestHelpers> =>
  ((await getAuth().$context) as unknown as { test: TestHelpers }).test;

describe("[P4-01] a block or unblock reaches the Market at once (security review L6)", () => {
  it("[P4-01] both replace the Market feed cache generation after their commit", async () => {
    const generation = () => cacheRedis().get(cacheKey("market-feed:generation"));
    const support = await admin("support");
    const owner = await admin("owner");
    const c = await customer();
    const before = await generation();
    await blockCustomer(support, { userId: c.id, reason: REASON, ip: IP });
    const blocked = await generation();
    expect(blocked).not.toBeNull();
    expect(blocked).not.toBe(before);
    await unblockCustomer(owner, { userId: c.id, reason: "Appeal accepted after review.", ip: IP });
    expect(await generation()).not.toBe(blocked);
  });
});

describe("[P2-13] block and unblock a customer account", () => {
  it("ends every session, refuses a new one with the support message, and unblocking lets them back in", async () => {
    const support = await admin("support");
    const c = await customer();
    await addSession(c.id);
    await addSession(c.id);

    await blockCustomer(support, { userId: c.id, reason: `  ${REASON}  `, ip: IP });

    expect(await sessionCount(c.id)).toBe(0);
    const [u] = await db().select().from(users).where(eq(users.id, c.id));
    expect(u?.blockedAt).toBeInstanceOf(Date);
    const [block] = await db().select().from(accountBlocks).where(eq(accountBlocks.userId, c.id));
    expect(block).toMatchObject({ blockedBy: support.userId, reason: REASON, unblockedAt: null });

    await expect((await helpers()).login({ userId: c.id })).rejects.toThrow(
      BLOCKED_SIGN_IN_MESSAGE,
    );
    // P5-01 (L123): the refusal carries a code, which a Google sign-in's error redirect passes to /sign-in.
    const refused: unknown = await (
      await helpers()
    )
      .login({ userId: c.id })
      .catch((e: unknown) => e);
    expect((refused as { body?: { code?: string } }).body?.code).toBe(
      SIGN_IN_REFUSAL_CODES.blocked,
    );
    expect(await sessionCount(c.id)).toBe(0);

    const owner = await admin("owner");
    await unblockCustomer(owner, { userId: c.id, reason: "Appeal accepted after review.", ip: IP });
    const [after] = await db().select().from(accountBlocks).where(eq(accountBlocks.userId, c.id));
    expect(after).toMatchObject({
      unblockedBy: owner.userId,
      unblockReason: "Appeal accepted after review.",
    });
    expect((await (await helpers()).login({ userId: c.id })).token).toEqual(
      expect.stringMatching(/.+/),
    );
  });

  it("audits both actions without the reason (it stays where erasure can remove it)", async () => {
    const support = await admin("support");
    const c = await customer();
    await blockCustomer(support, { userId: c.id, reason: REASON, ip: IP });
    await unblockCustomer(support, {
      userId: c.id,
      reason: "Appeal accepted after review.",
      ip: IP,
    });
    const rows = await db()
      .select()
      .from(auditLogs)
      .where(and(eq(auditLogs.entity, "user"), eq(auditLogs.entityId, c.id)))
      .orderBy(auditLogs.at);
    expect(rows.map((r) => r.action)).toEqual(["customer.block", "customer.unblock"]);
    expect(Object.keys(rows[0]?.meta ?? {}).sort()).toEqual(["blockId", "reasonLength"]);
    expect(rows[0]?.meta.reasonLength).toBe(REASON.length);
    expect(JSON.stringify(rows.map((r) => r.meta))).not.toContain("abuse");
    expect(JSON.stringify(rows.map((r) => r.meta))).not.toContain("Appeal");
  });

  it("refuses a second block, an unblock of an open account, an admin account and a missing one", async () => {
    const support = await admin("support");
    const c = await customer();
    await blockCustomer(support, { userId: c.id, reason: REASON, ip: IP });
    expect(
      (await appError(() => blockCustomer(support, { userId: c.id, reason: REASON, ip: IP }))).code,
    ).toBe("CONFLICT");

    const open = await customer();
    expect(
      (await appError(() => unblockCustomer(support, { userId: open.id, reason: REASON, ip: IP })))
        .code,
    ).toBe("CONFLICT");

    const other = await admin("moderator");
    expect(
      (
        await appError(() =>
          blockCustomer(support, { userId: other.userId, reason: REASON, ip: IP }),
        )
      ).code,
    ).toBe("CONFLICT");
    expect(
      (
        await appError(() =>
          blockCustomer(support, { userId: support.userId, reason: REASON, ip: IP }),
        )
      ).code,
    ).toBe("CONFLICT");

    expect(
      (await appError(() => blockCustomer(support, { userId: newId(), reason: REASON, ip: IP })))
        .code,
    ).toBe("NOT_FOUND");
  });

  it("refuses an erased account and a reason outside 10–500 characters", async () => {
    const support = await admin("owner");
    const c = await customer();
    await db().update(users).set({ erasedAt: new Date() }).where(eq(users.id, c.id));
    expect(
      (await appError(() => blockCustomer(support, { userId: c.id, reason: REASON, ip: IP }))).code,
    ).toBe("CONFLICT");
    await expect((await helpers()).login({ userId: c.id })).rejects.toThrow(
      BLOCKED_SIGN_IN_MESSAGE,
    );

    const d = await customer();
    expect(
      (await appError(() => blockCustomer(support, { userId: d.id, reason: "too short", ip: IP })))
        .code,
    ).toBe("VALIDATION");
    expect(
      (
        await appError(() =>
          blockCustomer(support, { userId: d.id, reason: "x".repeat(501), ip: IP }),
        )
      ).code,
    ).toBe("VALIDATION");
  });

  it("refuses moderator and finance in the service and in the definer", async () => {
    const c = await customer();
    for (const role of ["moderator", "finance"] as const) {
      const scope = await admin(role);
      expect(
        (await appError(() => blockCustomer(scope, { userId: c.id, reason: REASON, ip: IP }))).code,
      ).toBe("FORBIDDEN");
      expect(
        await pgCode(() =>
          transaction(scope, (tx) =>
            withScope(
              scope,
              (d) =>
                d.execute(
                  sql`SELECT public.admin_block_user(${newId()}::uuid, ${c.id}::uuid, ${REASON})`,
                ),
              tx,
            ),
          ),
        ),
      ).toBe(DENIED);
    }
  });

  it("gives the web role no direct write on account_blocks or users.blocked_at", async () => {
    const support = await admin("support");
    const c = await customer();
    expect(
      await pgCode(() =>
        transaction(support, (tx) =>
          withScope(
            support,
            (d) =>
              d.insert(accountBlocks).values({
                id: newId(),
                userId: c.id,
                blockedBy: support.userId,
                reason: REASON,
              }),
            tx,
          ),
        ),
      ),
    ).toBe(DENIED);
    expect(
      await pgCode(() =>
        transaction(support, (tx) =>
          withScope(
            support,
            (d) => d.update(users).set({ blockedAt: new Date() }).where(eq(users.id, c.id)),
            tx,
          ),
        ),
      ),
    ).toBe(DENIED);
  });
});

/**
 * A unique 8-letter name part (a–p: hex digits mapped to g–p). Always 8 letters, so never a 6-character member ID:
 * keeping only a UUID's a–f letters left 6 now and then, and the search read it as a member ID (CI 47352895233).
 */
const token = (): string =>
  newId()
    .replace(/-/g, "")
    .slice(-8)
    .replace(/\d/g, (d) => "ghijklmnop"[Number(d)] ?? "g");

async function named(fullName: string, over: { email?: string } = {}) {
  const user = await makeUser({ password: null, ...over });
  await makeCustomerProfile(user.id, { fullName, birthdayDay: 14, birthdayMonth: 2 });
  return user;
}

const search = (scope: AdminScope, q: string, filters = {}) =>
  searchCustomers(scope, { q, filters, after: null, ip: IP });

describe("[P2-13] customer lookup", () => {
  it("finds a customer by exact email (any case), UK mobile, member ID and part of the name", async () => {
    const support = await admin("support");
    const t = token();
    const c = await named(`Priya ${t} Shah`, { email: `priya.${t}@example.com` });
    await setCustomerPhone(c.id, "+447400123456");
    const [profile] = await db().execute<{ member_id: string }>(
      sql`SELECT member_id FROM customer_profiles WHERE user_id = ${c.id}`,
    );

    const byEmail = await search(support, `PRIYA.${t}@Example.com`);
    expect(byEmail.kind).toBe("email");
    expect(byEmail.items.map((i) => i.userId)).toEqual([c.id]);

    const byPhone = await search(support, "07400 123456");
    expect(byPhone.kind).toBe("phone");
    expect(byPhone.items.map((i) => i.userId)).toContain(c.id);

    const byMember = await search(support, String(profile?.member_id).toLowerCase());
    expect(byMember.items.map((i) => i.userId)).toEqual([c.id]);

    const byName = await search(support, t);
    expect(byName.kind).toBe("name");
    expect(byName.items).toEqual([
      expect.objectContaining({
        userId: c.id,
        name: `Priya ${t} Shah`,
        blocked: false,
        erased: false,
      }),
    ]);
  });

  it("escapes LIKE wildcards, refuses unusable input without searching, and leaves admins out", async () => {
    const support = await admin("support");
    expect((await search(support, "%%")).items).toEqual([]);
    expect(await search(support, "x")).toEqual({ kind: "invalid", items: [], next: null });
    expect(await search(support, "07123")).toEqual({ kind: "invalid", items: [], next: null });
    expect(await search(support, "")).toEqual({ kind: "filters", items: [], next: null });

    const t = token();
    const a = await makeUser({ name: `Admin ${t}` });
    await makeAdmin(a.id, "finance");
    expect((await search(support, a.email)).items).toEqual([]);
  });

  it("[P5-14] finds a name typed without its accents and the other way round, account names included", async () => {
    const support = await admin("support");
    const t = token();
    const zoe = await named(`Zoë ${t}`);
    const plain = await named(`Zoe ${t}`);
    const noProfile = await makeUser({ name: `Renée ${t}`, password: null });
    const ids = async (q: string) => (await search(support, q)).items.map((i) => i.userId).sort();
    const both = [zoe.id, plain.id].sort();
    expect(await ids(`Zoe ${t}`)).toEqual(both);
    expect(await ids(`ZOË ${t}`)).toEqual(both);
    expect(await ids(`Zoe\u0308 ${t}`)).toEqual(both);
    expect(await ids(`renee ${t}`)).toEqual([noProfile.id]);
  });

  it("[P5-14] text that folds to a wildcard or to nothing never matches everyone", async () => {
    const support = await admin("support");
    await named(`Folded ${token()}`);
    for (const q of ["％％", "＿＿", "\u0301\u0301", "¨¨"])
      expect((await search(support, q)).items, JSON.stringify(q)).toEqual([]);
    const t = token();
    const percent = await named(`Half 50％ ${t}`);
    expect((await search(support, `50% ${t}`)).items.map((i) => i.userId)).toEqual([percent.id]);
  });

  it("[P5-14] one letter and its accent is still one letter: too short to search", async () => {
    const support = await admin("support");
    await named(`Aa ${token()}`);
    for (const q of ["a\u0301", "a¨", "\u0301a", "％\u0301"])
      expect(await search(support, q), JSON.stringify(q)).toMatchObject({
        kind: "invalid",
        items: [],
      });
    expect((await search(support, "Jo\u0301")).kind).toBe("name");
  });

  it("shows an erased account as Former member with no email or member ID, and filters by state", async () => {
    const support = await admin("owner");
    const t = token();
    const gone = await named(`Gone ${t}`);
    await db().update(users).set({ erasedAt: new Date() }).where(eq(users.id, gone.id));
    const blocked = await named(`Blocked ${t}`);
    await blockCustomer(support, { userId: blocked.id, reason: REASON, ip: IP });

    const erasedOnly = await search(support, gone.email, { erased: true });
    expect(erasedOnly.items).toEqual([
      expect.objectContaining({
        userId: gone.id,
        name: "Former member",
        email: null,
        memberId: null,
      }),
    ]);
    const blockedOnly = await search(support, "", { blocked: true });
    expect(blockedOnly.items.map((i) => i.userId)).toContain(blocked.id);
    expect(blockedOnly.items.every((i) => i.blocked)).toBe(true);
  });

  it("pages by name with a keyset cursor", async () => {
    const support = await admin("support");
    const t = token();
    for (let i = 0; i < 22; i++) await named(`Pager ${t} ${String(i).padStart(2, "0")}`);
    const first = await search(support, `Pager ${t}`);
    expect(first.items).toHaveLength(20);
    expect(first.next).not.toBeNull();
    const second = await searchCustomers(support, {
      q: `Pager ${t}`,
      filters: {},
      after: first.next,
      ip: IP,
    });
    expect(second.items.map((i) => i.name)).toEqual([`Pager ${t} 20`, `Pager ${t} 21`]);
    expect(second.next).toBeNull();
  });

  it("audits the kind, count and returned ids, never the query", async () => {
    const support = await admin("support");
    const t = token();
    const c = await named(`Audit ${t}`);
    await search(support, `Audit ${t}`);
    const [row] = await db()
      .select()
      .from(auditLogs)
      .where(and(eq(auditLogs.actorId, support.userId), eq(auditLogs.action, "customer.search")));
    expect(row?.meta).toEqual({ kind: "name", count: 1, userIds: [c.id] });
    expect(JSON.stringify(row?.meta)).not.toContain(t);
  });

  it("limits searches per admin and audits the refusal", async () => {
    const support = await admin("support");
    const t = token();
    for (let i = 0; i < CUSTOMER_SEARCH_LIMIT.max; i++) await search(support, `Nobody ${t}`);
    expect((await appError(() => search(support, `Nobody ${t}`))).code).toBe("RATE_LIMITED");
    const refused = await db()
      .select()
      .from(auditLogs)
      .where(
        and(eq(auditLogs.actorId, support.userId), eq(auditLogs.action, "customer.search_refused")),
      );
    expect(refused.map((r) => r.meta)).toEqual([{ kind: "name" }]);
  });

  it("refuses moderator and finance", async () => {
    for (const role of ["moderator", "finance"] as const) {
      const scope = await admin(role);
      expect((await appError(() => search(scope, "Someone"))).code).toBe("FORBIDDEN");
      expect((await appError(() => readAdminCustomerDetail(scope, newId()))).code).toBe(
        "FORBIDDEN",
      );
    }
  });
});

describe("[P2-13] customer detail", () => {
  it("shows the profile with a masked phone, memberships, blocks and history, and audits the read", async () => {
    const support = await admin("support");
    const t = token();
    const c = await named(`Detail ${t}`);
    await setCustomerPhone(c.id, "+447400123456");
    const shop = await makeShop({ name: `Shop ${t}` });
    await makeMembership(c.id, shop.id);
    await blockCustomer(support, { userId: c.id, reason: REASON, ip: IP });

    const d = await readAdminCustomerDetail(support, c.id);
    expect(d).toMatchObject({
      userId: c.id,
      state: "blocked",
      isAdmin: false,
      name: `Detail ${t}`,
      email: c.email,
      maskedPhone: "07••• •••456",
      birthdayMonth: 2,
    });
    expect(d?.memberships.map((m) => m.shopName)).toEqual([`Shop ${t}`]);
    expect(d?.blocks).toEqual([expect.objectContaining({ reason: REASON, unblockedAt: null })]);
    expect(d?.history.map((h) => h.action)).toContain("customer.block");
    const reads = await db()
      .select()
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.actorId, support.userId),
          eq(auditLogs.action, "admin.read"),
          eq(auditLogs.entityId, c.id),
        ),
      );
    expect(reads.map((r) => r.meta)).toEqual([{ reason: "customers.view" }]);
  });

  it("shows no PII for an erased account and null for a missing one", async () => {
    const owner = await admin("owner");
    const c = await named(`Erased ${token()}`);
    await setCustomerPhone(c.id, "+447400123457");
    await db().update(users).set({ erasedAt: new Date() }).where(eq(users.id, c.id));
    expect(await readAdminCustomerDetail(owner, c.id)).toMatchObject({
      state: "erased",
      name: "Former member",
      email: null,
      memberId: null,
      maskedPhone: null,
      birthdayMonth: null,
    });
    expect(await readAdminCustomerDetail(owner, newId())).toBeNull();
  });
});

describe("[P2-13] blocked and erased members in the shop lookups", () => {
  async function shopWithMember() {
    const shop = await makeShop();
    const ownerUser = await makeUser();
    await makeStaff(shop.id, ownerUser.id, "owner");
    const staff = mintShopScope({ userId: ownerUser.id, shopId: shop.id, role: "owner" });
    const c = await named(`Member ${token()}`);
    await makeMembership(c.id, shop.id);
    const [p] = await db().execute<{ member_id: string }>(
      sql`SELECT member_id FROM customer_profiles WHERE user_id = ${c.id}`,
    );
    return { staff, c, memberId: String(p?.member_id) };
  }

  const byMemberId = (scope: ReturnType<typeof mintShopScope>, memberId: string) =>
    transaction(scope, (tx) =>
      withScope(
        scope,
        (d) =>
          d.execute<{ user_id: string }>(
            sql`SELECT user_id FROM public.shop_member_by_member_id(${memberId})`,
          ),
        tx,
      ),
    );
  const cards = (scope: ReturnType<typeof mintShopScope>, userId: string) =>
    transaction(scope, (tx) =>
      withScope(
        scope,
        (d) =>
          d.execute<{ user_id: string }>(
            sql`SELECT user_id FROM public.shop_member_cards(${sql.param([userId])}::uuid[])`,
          ),
        tx,
      ),
    );

  it("the member-ID / QR lookup finds no blocked member (no award or redeem can start); cards still show them", async () => {
    const w = await shopWithMember();
    expect([...(await byMemberId(w.staff, w.memberId))].map((r) => r.user_id)).toEqual([w.c.id]);
    await blockCustomer(await admin("support"), { userId: w.c.id, reason: REASON, ip: IP });
    expect([...(await byMemberId(w.staff, w.memberId))]).toEqual([]);
    expect([...(await cards(w.staff, w.c.id))].map((r) => r.user_id)).toEqual([w.c.id]);
  });

  it("C-104: an erased member has no card and no lookup", async () => {
    const w = await shopWithMember();
    await db().update(users).set({ erasedAt: new Date() }).where(eq(users.id, w.c.id));
    await db().execute(
      sql`UPDATE customer_profiles SET erased_at = now() WHERE user_id = ${w.c.id}`,
    );
    expect([...(await cards(w.staff, w.c.id))]).toEqual([]);
    expect([...(await byMemberId(w.staff, w.memberId))]).toEqual([]);
  });
});

/** An open recovery to a new address, written as the definer would (the guard wants the opener's scope). */
async function openRecoveryRow(userId: string, openedBy: string): Promise<string> {
  const id = newId();
  const email = `new.${token()}@example.com`;
  await db().transaction(async (tx) => {
    await tx.execute(sql`ALTER TABLE account_recoveries DISABLE TRIGGER account_recoveries_guard`);
    await tx.insert(accountRecoveries).values({
      id,
      userId,
      newEmail: email,
      newEmailKey: randomBytes(16).toString("base64url").slice(0, 22),
      newEmailMasked: `n***@${email.split("@")[1] ?? ""}`,
      openedBy,
    });
    await tx.execute(sql`ALTER TABLE account_recoveries ENABLE TRIGGER account_recoveries_guard`);
  });
  return id;
}

describe("[P2-13] customer lookup filters and detail (step G)", () => {
  it("filters by inactive, open data request and open recovery, with an empty search box", async () => {
    const support = await admin("support");
    const t = token();
    const idle = await named(`Idle ${t}`);
    await db().update(users).set({ inactiveFlaggedAt: new Date() }).where(eq(users.id, idle.id));
    const asking = await named(`Asking ${t}`);
    await openCustomerDataRequest(support, { userId: asking.id, kind: "deletion", ip: IP });
    const moving = await named(`Moving ${t}`);
    await openRecoveryRow(moving.id, support.userId);
    const plain = await named(`Plain ${t}`);

    const ids = async (filters: object) =>
      (await search(support, t, filters)).items.map((i) => i.userId);
    expect(await ids({ inactive: true })).toEqual([idle.id]);
    expect(await ids({ openRequest: true })).toEqual([asking.id]);
    expect(await ids({ openRecovery: true })).toEqual([moving.id]);
    expect(await ids({})).toEqual(
      expect.arrayContaining([idle.id, asking.id, moving.id, plain.id]),
    );
    // A filter alone (no search text) still lists accounts; no filter and no text lists nothing.
    expect((await search(support, "", { inactive: true })).items.map((i) => i.userId)).toContain(
      idle.id,
    );
    expect((await search(support, "", {})).items).toEqual([]);
  });

  it("a cancelled recovery doesn't count as open", async () => {
    const support = await admin("owner");
    const t = token();
    const c = await named(`Finished ${t}`);
    const recoveryId = await openRecoveryRow(c.id, support.userId);
    expect((await search(support, t, { openRecovery: true })).items.map((i) => i.userId)).toEqual([
      c.id,
    ]);
    await cancelAccountRecovery(support, { recoveryId, ip: IP });
    expect((await search(support, t, { openRecovery: true })).items).toEqual([]);
  });

  it("the detail lists data requests and recoveries, shows erasure pending, last sign-in and the inactive flag", async () => {
    const support = await admin("support");
    const t = token();
    const c = await named(`Lister ${t}`);
    const flagged = new Date("2026-11-01T04:15:00Z");
    const signedIn = new Date("2024-10-30T09:00:00Z");
    await db()
      .update(users)
      .set({ inactiveFlaggedAt: flagged, lastSignInAt: signedIn })
      .where(eq(users.id, c.id));
    await openCustomerDataRequest(support, { userId: c.id, kind: "deletion", ip: IP });
    const recoveryId = await openRecoveryRow(c.id, support.userId);

    const d = await readAdminCustomerDetail(support, c.id);
    expect(d).toMatchObject({
      state: "active",
      erasurePending: true,
      lastSignInAt: signedIn,
      inactiveSince: flagged,
    });
    expect(d?.requests).toEqual([
      expect.objectContaining({ kind: "deletion", source: "admin", status: "pending" }),
    ]);
    expect(d?.recoveries).toEqual([
      expect.objectContaining({
        id: recoveryId,
        status: "open",
        newEmailMasked: "n***@example.com",
      }),
    ]);
    // The view never carries the new address itself, its key or a token hash.
    expect(Object.keys(d?.recoveries[0] ?? {})).not.toEqual(
      expect.arrayContaining(["newEmail", "newEmailKey"]),
    );
  });

  it("an erased account shows no inactive flag and no erasure pending", async () => {
    const support = await admin("support");
    const c = await named(`Erased ${token()}`);
    await db()
      .update(users)
      .set({ erasedAt: new Date(), inactiveFlaggedAt: new Date() })
      .where(eq(users.id, c.id));
    const d = await readAdminCustomerDetail(support, c.id);
    expect(d).toMatchObject({ state: "erased", inactiveSince: null, erasurePending: false });
  });
});

describe("[P2-13] data requests page (step G2)", () => {
  it("lists pending requests by due date, overdue first, leaves finished ones out, and audits the read", async () => {
    const support = await admin("support");
    const late = await customer();
    const soon = await customer();
    const done = await customer();
    const opened = new Map<string, string>();
    for (const [c, kind] of [
      [late, "deletion"],
      [soon, "export"],
      [done, "export"],
    ] as const) {
      const r = await openCustomerDataRequest(support, { userId: c.id, kind, ip: IP });
      opened.set(c.id, r.request.id);
    }
    // The guard fixes the due date and keeps the status for the worker: age one and finish one as the owner,
    // without the guard (in one transaction, like the DSAR tests).
    const DAY = 86_400_000;
    await db().transaction(async (tx) => {
      await tx.execute(sql`ALTER TABLE data_requests DISABLE TRIGGER data_requests_guard`);
      await tx
        .update(dataRequests)
        .set({ dueAt: new Date(Date.now() - 2 * DAY) })
        .where(eq(dataRequests.id, opened.get(late.id) ?? ""));
      await tx
        .update(dataRequests)
        .set({ status: "completed", finishedAt: new Date() })
        .where(eq(dataRequests.id, opened.get(done.id) ?? ""));
      await tx.execute(sql`ALTER TABLE data_requests ENABLE TRIGGER data_requests_guard`);
    });

    const page = await listPendingCustomerRequests(support);
    const ids = page.items.map((r) => r.id);
    expect(ids).toContain(opened.get(late.id));
    expect(ids).toContain(opened.get(soon.id));
    expect(ids).not.toContain(opened.get(done.id));
    expect(ids.indexOf(opened.get(late.id) ?? "")).toBeLessThan(
      ids.indexOf(opened.get(soon.id) ?? ""),
    );
    const dues = page.items.map((r) => r.dueAt.getTime());
    expect(dues).toEqual([...dues].sort((a, b) => a - b));
    const lateRow = page.items.find((r) => r.id === opened.get(late.id));
    expect(lateRow).toMatchObject({
      userId: late.id,
      kind: "deletion",
      source: "admin",
      overdue: true,
    });
    expect(page.items.find((r) => r.id === opened.get(soon.id))?.overdue).toBe(false);
    expect(lateRow?.memberId).toMatch(/^[A-Z0-9]{6}$/);

    const reads = await db()
      .select({ meta: auditLogs.meta })
      .from(auditLogs)
      .where(and(eq(auditLogs.actorId, support.userId), eq(auditLogs.action, "admin.read")));
    expect(reads.map((r) => r.meta)).toContainEqual({ reason: "customers.requests" });
  });

  it("refuses moderator and finance", async () => {
    for (const role of ["moderator", "finance"] as const) {
      const err = await appError(async () => listPendingCustomerRequests(await admin(role)));
      expect(err.code).toBe("FORBIDDEN");
    }
  });
});

/*
 * P4-09 step B (plan docs/plans/p4-09.md §3, §10 MUST 1–3; FOLLOWUPS fu-B-p408 security review L1): the team check
 * lives in `admin_block_user`, under the per-account `invite_accept:<user>` advisory lock the staff and admin invite
 * acceptances take first, then the `users … FOR UPDATE` lock. A block and an acceptance for one account run one at a
 * time: exactly one wins, never a blocked team member, never a deadlock.
 */
describe("[P4-09] the block's team check and lock order (admin_block_user)", () => {
  const AUTH = authScope("test: P4-09 invite accept against a block");
  const lockKey = (userId: string) => sql`hashtextextended(${`invite_accept:${userId}`}, 0)`;

  /** Resolves once `n` sessions wait on the account's invite_accept lock (fails after 5 s). */
  async function waiters(userId: string, n: number): Promise<void> {
    const deadline = Date.now() + 5_000;
    for (;;) {
      const [row] = [
        ...(await db().execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM pg_locks
          WHERE locktype = 'advisory' AND NOT granted AND objsubid = 1
            AND database = (SELECT oid FROM pg_database WHERE datname = current_database())
            AND ((classid::bigint << 32) | objid::bigint) = ${lockKey(userId)}`)),
      ];
      if ((row?.n ?? 0) >= n) return;
      if (Date.now() > deadline) throw new Error(`expected ${n} waiter(s) on invite_accept`);
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }

  /** A customer with a verified second factor (what both invite acceptances ask for). */
  async function invitee() {
    const user = await customer();
    await db().update(users).set({ twoFactorEnabled: true }).where(eq(users.id, user.id));
    await db()
      .insert(twoFactors)
      .values({ id: newId(), userId: user.id, secret: "s", backupCodes: "b", verified: true });
    return user;
  }

  type Accept = () => Promise<string>;
  const INVITES: Record<"staff" | "admin", (u: { id: string; email: string }) => Promise<Accept>> =
    {
      staff: async (u) => {
        const shop = await makeShop();
        const inviter = await makeUser();
        await makeStaff(shop.id, inviter.id, "owner");
        const tokenHash = inviteTokenHash(newId());
        await db()
          .insert(staffInvites)
          .values({
            id: newId(),
            shopId: shop.id,
            email: u.email,
            role: "staff",
            perAwardLimit: 100,
            tokenHash,
            expiresAt: new Date(Date.now() + 86_400_000),
            invitedBy: inviter.id,
          });
        return async () =>
          (
            await transaction(AUTH, (tx) =>
              acceptInviteRow(
                AUTH,
                { tokenHash, userId: u.id, sessionId: newId(), mfa: true, staffId: newId() },
                tx,
              ),
            )
          ).status;
      },
      admin: async (u) => {
        const inviter = await admin("owner");
        const tokenHash = inviteTokenHash(newId());
        await db()
          .insert(adminInvites)
          .values({
            id: newId(),
            email: u.email,
            role: "support",
            tokenHash,
            expiresAt: new Date(Date.now() + 3_600_000),
            invitedBy: inviter.userId,
          });
        return async () =>
          (
            await transaction(AUTH, (tx) =>
              acceptAdminInviteRow(
                AUTH,
                { tokenHash, userId: u.id, sessionId: newId(), mfa: true },
                tx,
              ),
            )
          ).status;
      },
    };

  /** Never rejects: the value, or the error it threw. */
  const settle = <T>(
    p: Promise<T>,
  ): Promise<{ ok: true; value: T } | { ok: false; error: unknown }> =>
    p.then(
      (value) => ({ ok: true as const, value }),
      (error: unknown) => ({ ok: false as const, error }),
    );

  const blockAudits = async (userId: string) =>
    db()
      .select()
      .from(auditLogs)
      .where(and(eq(auditLogs.action, "customer.block"), eq(auditLogs.entityId, userId)));

  it.each([
    ["staff", "accept"],
    ["staff", "block"],
    ["admin", "accept"],
    ["admin", "block"],
  ] as const)(
    "block ∥ %s invite accept (%s queued first): exactly one winner, no deadlock, no blocked team member",
    async (kind, first) => {
      const owner = await admin("owner");
      const u = await invitee();
      const accept = await INVITES[kind](u);
      const block = () => blockCustomer(owner, { userId: u.id, reason: REASON, ip: IP });
      // A barrier: another connection holds the account's invite_accept lock, so both queue on it in a known order.
      const results = await db().transaction(async (barrier) => {
        await barrier.execute(sql`SELECT pg_advisory_xact_lock(${lockKey(u.id)})`);
        const one = first === "accept" ? settle(accept()) : settle(block());
        await waiters(u.id, 1);
        const two = first === "accept" ? settle(block()) : settle(accept());
        await waiters(u.id, 2);
        return [one, two] as const;
      });
      const [a, b] = await Promise.all(results);
      const [acceptResult, blockResult] = first === "accept" ? [a, b] : [b, a];

      const [row] = await db().select().from(users).where(eq(users.id, u.id));
      const team = [...(await db().execute(sql`SELECT 1 FROM shop_staff WHERE user_id = ${u.id}`))];
      const admins = [
        ...(await db().execute(sql`SELECT 1 FROM admin_members WHERE user_id = ${u.id}`)),
      ];
      // No deadlock: the loser was refused by its own check, never aborted by Postgres.
      for (const r of [acceptResult, blockResult])
        if (!r.ok) expect(r.error).toBeInstanceOf(AppError);
      if (first === "accept") {
        expect(acceptResult).toEqual({ ok: true, value: "accepted" });
        expect(blockResult.ok).toBe(false);
        expect(row?.blockedAt).toBeNull();
        expect(team.length + admins.length).toBe(1);
        expect(await blockAudits(u.id)).toHaveLength(0);
      } else {
        expect(blockResult).toEqual({ ok: true, value: { blocked: true } });
        expect(acceptResult).toEqual({ ok: true, value: "wrong_account" });
        expect(row?.blockedAt).toBeInstanceOf(Date);
        expect(team.length + admins.length).toBe(0);
        expect(await blockAudits(u.id)).toHaveLength(1);
      }
    },
  );

  it("admin_block_user on a staff member returns 'team' (moz_account_block reads shop_staff), on a customer 'blocked'", async () => {
    const owner = await admin("owner");
    const shop = await makeShop();
    const call = (userId: string) =>
      transaction(owner, (tx) => blockUser(owner, tx, { id: newId(), userId, reason: REASON }));
    const active = await makeUser();
    await makeStaff(shop.id, active.id, "staff");
    const left = await makeUser();
    await makeStaff(shop.id, left.id, "staff", { active: false });
    const plain = await customer();
    expect(await call(active.id)).toBe("team");
    expect(await call(left.id)).toBe("team");
    expect(await call(plain.id)).toBe("blocked");
    const [a] = await db().select().from(users).where(eq(users.id, active.id));
    expect(a?.blockedAt).toBeNull();
  });

  it("blockCustomer on a team member is refused: no customer.block audit, blocked_at null, sessions kept", async () => {
    const support = await admin("support");
    const shop = await makeShop();
    const member = await makeUser();
    await makeStaff(shop.id, member.id, "owner");
    await addSession(member.id);
    const err = await appError(() =>
      blockCustomer(support, { userId: member.id, reason: REASON, ip: IP }),
    );
    expect(err.code).toBe("CONFLICT");
    expect(err.message).toBe(ADMIN_CUSTOMER_MESSAGES.team);
    const [row] = await db().select().from(users).where(eq(users.id, member.id));
    expect(row?.blockedAt).toBeNull();
    expect(await blockAudits(member.id)).toHaveLength(0);
    expect(await sessionCount(member.id)).toBe(1);
    expect(
      await db().select().from(accountBlocks).where(eq(accountBlocks.userId, member.id)),
    ).toHaveLength(0);
  });
});
