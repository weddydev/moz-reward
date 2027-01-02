import { randomBytes } from "node:crypto";
import { eq, type SQL, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { newId } from "@/lib/id";
import { systemScope } from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import { adminInvites, auditLogs, staffInvites } from "@/server/db/schema";
import { sweepStaffInvites } from "@/server/jobs/staff-invites-sweep";
import { withScope } from "@/server/repos/_base";
import { clearClosedInviteAddresses } from "@/server/repos/staff";
import { fakeEmail, makeShop, makeUser } from "@/server/testing/factories";

/** W6 104: two-step set-up links and admin invites lose their address 30 days after they ended (COMPLIANCE §2.6). */

const SWEEP = systemScope("W6 tests: closed invites");
const DENIED = "42501";
const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000);
const hash = () => randomBytes(32).toString("base64url");
const placeholder = (id: string) => `erased+${id}@erased.invalid`;

async function codeOf(run: () => Promise<unknown>): Promise<string | undefined> {
  try {
    await run();
  } catch (err) {
    const e = err as { code?: string; cause?: { code?: string } };
    return e.cause?.code ?? e.code ?? "THROWN";
  }
  return undefined;
}

type StaffOver = Partial<typeof staffInvites.$inferInsert>;
type AdminOver = Partial<typeof adminInvites.$inferInsert>;

/** A two-step set-up link, put in past the guard (only the reset may insert one, always open). */
async function reenrol(shopId: string, targetUserId: string, over: StaffOver = {}) {
  const id = newId();
  const email = fakeEmail().toLowerCase();
  await db().transaction(async (tx) => {
    await tx.execute(sql`SET LOCAL session_replication_role = replica`);
    await tx.insert(staffInvites).values({
      id,
      shopId,
      email,
      kind: "reenrol",
      targetUserId,
      role: "staff",
      perAwardLimit: 100,
      tokenHash: hash(),
      expiresAt: daysAgo(60),
      ...over,
    });
  });
  return { id, email };
}

async function adminInvite(over: AdminOver = {}) {
  const id = newId();
  const email = fakeEmail().toLowerCase();
  await db()
    .insert(adminInvites)
    .values({
      id,
      email,
      role: "support",
      tokenHash: hash(),
      expiresAt: daysAgo(60),
      ...over,
    });
  return { id, email };
}

const staffRow = async (id: string) =>
  (await db().select().from(staffInvites).where(eq(staffInvites.id, id)))[0];
const adminRow = async (id: string) =>
  (await db().select().from(adminInvites).where(eq(adminInvites.id, id)))[0];

describe("[P5-14] addresses of closed invites", () => {
  it("[W6 104] a two-step set-up link's address goes 30 days after it ended, an owner's too", async () => {
    const shop = await makeShop();
    const member = await makeUser();
    const used = await reenrol(shop.id, member.id, {
      acceptedAt: daysAgo(31),
      acceptedBy: member.id,
    });
    const revoked = await reenrol(shop.id, member.id, { revokedAt: daysAgo(31) });
    const expired = await reenrol(shop.id, member.id, { expiresAt: daysAgo(31) });
    // The shop has no active owner: its owner *invite* would wait, a set-up link is never re-sent.
    const owners = await reenrol(shop.id, member.id, { role: "owner", perAwardLimit: null });
    const lately = await reenrol(shop.id, member.id, { revokedAt: daysAgo(29) });
    const before = await staffRow(lately.id);

    await sweepStaffInvites(SWEEP);
    for (const i of [used, revoked, expired, owners]) {
      expect((await staffRow(i.id))?.email).toBe(placeholder(i.id));
    }
    expect((await staffRow(used.id))?.revokedAt).toBeNull();
    expect((await staffRow(expired.id))?.revokedAt).not.toBeNull();
    expect(await staffRow(lately.id)).toEqual(before);
  });

  it("[W6 104] an admin invite's address goes 30 days after it ended; open and recent ones stay", async () => {
    const admin = await makeUser();
    const accepted = await adminInvite({ acceptedAt: daysAgo(31), acceptedBy: admin.id });
    const revoked = await adminInvite({ revokedAt: daysAgo(31) });
    const expired = await adminInvite({ expiresAt: daysAgo(31) });
    const link = await adminInvite({ kind: "reenrol", targetUserId: admin.id });
    const gone = [accepted, revoked, expired, link];
    const kept = [
      await adminInvite({ acceptedAt: daysAgo(29), acceptedBy: admin.id }),
      await adminInvite({ revokedAt: daysAgo(29) }),
      await adminInvite({ expiresAt: daysAgo(29) }),
      await adminInvite({ expiresAt: daysAgo(-3) }),
    ];
    const before = new Map<string, Awaited<ReturnType<typeof adminRow>>>();
    for (const i of [...gone, ...kept]) before.set(i.id, await adminRow(i.id));
    // Its password hasn't been looked at by the credential sweep: that comes first.
    const unswept = await adminInvite({ credentialUserId: admin.id });

    const batches: number[] = [];
    do batches.push(await clearClosedInviteAddresses(SWEEP, 2));
    while (batches.at(-1) === 2);
    expect(Math.max(...batches)).toBe(2);
    expect((await adminRow(unswept.id))?.email).toBe(unswept.email);

    // On record: which invites, never an address.
    const rows = await db()
      .select({ meta: auditLogs.meta })
      .from(auditLogs)
      .where(sql`${auditLogs.meta} ? 'closedInvites'`);
    const named = rows.flatMap((r) => (r.meta as { closedInvites: string[] }).closedInvites);
    for (const i of gone) expect(named.filter((id) => id === i.id)).toHaveLength(1);
    for (const i of kept) expect(named).not.toContain(i.id);
    expect(JSON.stringify(rows)).not.toContain("@");

    for (const i of gone) {
      const was = before.get(i.id);
      const row = await adminRow(i.id);
      expect(row?.email).toBe(placeholder(i.id));
      if (was?.acceptedAt || was?.revokedAt) expect(row?.revokedAt).toEqual(was.revokedAt);
      else expect(row?.revokedAt).not.toBeNull();
      const rest = { email: "", updatedAt: null, revokedAt: null };
      expect({ ...row, ...rest }).toEqual({ ...was, ...rest });
    }
    for (const i of kept) expect(await adminRow(i.id)).toEqual(before.get(i.id));

    await sweepStaffInvites(SWEEP);
    expect((await adminRow(unswept.id))?.email).toBe(placeholder(unswept.id));
    expect((await sweepStaffInvites(SWEEP)).cleared).toBe(0);
  });

  it("[P5-14] an invite that a re-send or an accept is holding waits for the next run, and is judged as they left it", async () => {
    const shop = await makeShop();
    const member = await makeUser();
    const resent = await reenrol(shop.id, member.id, { expiresAt: daysAgo(31) });
    const accepted = await adminInvite({ expiresAt: daysAgo(31) });
    const left = await reenrol(shop.id, member.id, { expiresAt: daysAgo(31) });
    const open = daysAgo(-7);
    await db().transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL session_replication_role = replica`);
      await tx.update(staffInvites).set({ expiresAt: open }).where(eq(staffInvites.id, resent.id));
      await tx
        .update(adminInvites)
        .set({ acceptedAt: new Date(), acceptedBy: member.id })
        .where(eq(adminInvites.id, accepted.id));
      await tx.select().from(staffInvites).where(eq(staffInvites.id, left.id)).for("update");
      // Another connection: it neither waits for these three nor changes them.
      await sweepStaffInvites(SWEEP);
      expect((await staffRow(left.id))?.email).toBe(left.email);
    });
    await sweepStaffInvites(SWEEP);
    expect(await staffRow(resent.id)).toMatchObject({ email: resent.email, revokedAt: null });
    expect(await adminRow(accepted.id)).toMatchObject({ email: accepted.email, revokedAt: null });
    expect((await staffRow(left.id))?.email).toBe(placeholder(left.id));
  });

  it("[W6 104] the worker can write nothing but that placeholder, and only on an invite that ended 30 days ago", async () => {
    const shop = await makeShop();
    const member = await makeUser();
    const refused = async (change: SQL) => {
      expect(await codeOf(() => withScope(SWEEP, (q) => q.execute(change)))).toBe(DENIED);
    };

    const openAdmin = await adminInvite({ expiresAt: daysAgo(-3) });
    const lateAdmin = await adminInvite({ revokedAt: daysAgo(29) });
    const oldAdmin = await adminInvite({ revokedAt: daysAgo(31) });
    for (const i of [openAdmin, lateAdmin]) {
      await refused(
        sql`UPDATE admin_invites SET email = ${placeholder(i.id)} WHERE id = ${i.id}::uuid`,
      );
    }
    await refused(
      sql`UPDATE admin_invites SET email = ${fakeEmail("thief").toLowerCase()} WHERE id = ${oldAdmin.id}::uuid`,
    );
    await refused(
      sql`UPDATE admin_invites SET email = ${placeholder(oldAdmin.id)}, revoked_at = NULL WHERE id = ${oldAdmin.id}::uuid`,
    );
    await refused(
      sql`UPDATE admin_invites SET revoked_at = now() WHERE id = ${openAdmin.id}::uuid`,
    );
    await refused(
      sql`UPDATE admin_invites SET token_hash = ${hash()} WHERE id = ${openAdmin.id}::uuid`,
    );

    const lateLink = await reenrol(shop.id, member.id, { revokedAt: daysAgo(29) });
    const oldLink = await reenrol(shop.id, member.id, { revokedAt: daysAgo(31) });
    await refused(
      sql`UPDATE staff_invites SET email = ${placeholder(lateLink.id)} WHERE id = ${lateLink.id}::uuid`,
    );
    await refused(
      sql`UPDATE staff_invites SET email = ${fakeEmail("thief").toLowerCase()} WHERE id = ${oldLink.id}::uuid`,
    );
  });

  it("[P5-14] on a team invite the worker writes that placeholder only too, and never opens or closes one otherwise (539)", async () => {
    const shop = await makeShop();
    const member = await makeUser();
    const join = async (over: StaffOver) => {
      const id = newId();
      const email = fakeEmail().toLowerCase();
      await db()
        .insert(staffInvites)
        .values({
          ...{ id, shopId: shop.id, email, role: "staff", perAwardLimit: 100, tokenHash: hash() },
          ...{ expiresAt: daysAgo(60), ...over },
        });
      return { id, email };
    };
    const open = await join({ expiresAt: daysAgo(-3) });
    const late = await join({ revokedAt: daysAgo(29) });
    const old = await join({ revokedAt: daysAgo(31) });
    const used = await join({ acceptedAt: daysAgo(31), acceptedBy: member.id });
    const thief = fakeEmail("thief").toLowerCase();
    for (const [id, set] of [
      [open.id, sql`email = ${placeholder(open.id)}`],
      [late.id, sql`email = ${placeholder(late.id)}`],
      [old.id, sql`email = ${thief}`],
      [old.id, sql`email = ${placeholder(late.id)}`],
      [old.id, sql`email = ${placeholder(old.id)}, revoked_at = NULL`],
      [old.id, sql`revoked_at = NULL`],
      [open.id, sql`revoked_at = now()`],
    ] as const) {
      const change = sql`UPDATE staff_invites SET ${set} WHERE id = ${id}::uuid`;
      expect(await codeOf(() => withScope(SWEEP, (q) => q.execute(change)))).toBe(DENIED);
    }
    // Its own clean-up still passes, and so does the mark the credential sweep leaves on an open one.
    const expired = await join({ expiresAt: daysAgo(31) });
    await withScope(SWEEP, (q) =>
      q.execute(sql`UPDATE staff_invites SET swept_at = now() WHERE id = ${open.id}::uuid`),
    );
    await sweepStaffInvites(SWEEP);
    for (const i of [old, used, expired])
      expect((await staffRow(i.id))?.email).toBe(placeholder(i.id));
    expect((await staffRow(expired.id))?.revokedAt).not.toBeNull();
    expect((await staffRow(used.id))?.revokedAt).toBeNull();
    for (const i of [open, late]) expect((await staffRow(i.id))?.email).toBe(i.email);
  });

  it("[P5-14] on invites the worker holds UPDATE on the clean-up's four columns only, never on a token or an expiry", async () => {
    const shop = await makeShop();
    const held = await db().execute<{ name: string; columns: string[] }>(sql`
      SELECT c.table_name AS name, array_agg(c.column_name::text ORDER BY c.column_name::text) AS columns
        FROM information_schema.columns c
       WHERE c.table_schema = 'public' AND c.table_name IN ('staff_invites', 'admin_invites')
         AND has_column_privilege('moz_worker', format('public.%I', c.table_name), c.column_name, 'UPDATE')
       GROUP BY 1 ORDER BY 1`);
    const columns = ["email", "revoked_at", "swept_at", "updated_at"];
    expect([...held]).toEqual([
      { name: "admin_invites", columns },
      { name: "staff_invites", columns },
    ]);

    const id = newId();
    const email = fakeEmail().toLowerCase();
    await db()
      .insert(staffInvites)
      .values({
        ...{ id, shopId: shop.id, email, role: "staff", perAwardLimit: 100 },
        ...{ tokenHash: hash(), expiresAt: daysAgo(-3) },
      });
    const before = await staffRow(id);
    const write = (set: SQL) => () =>
      withScope(SWEEP, (q) =>
        q.execute(sql`UPDATE staff_invites SET ${set} WHERE id = ${id}::uuid`),
      );
    for (const set of [
      sql`token_hash = ${hash()}`,
      sql`expires_at = now() + interval '7 days'`,
      sql`role = 'owner', per_award_limit = NULL`,
      sql`accepted_at = now()`,
      sql`swept_at = now(), token_hash = ${hash()}`,
    ])
      expect(await codeOf(write(set))).toBe(DENIED);
    expect(await staffRow(id)).toEqual(before);
    // What the sweep does to an open one: lock it, mark it.
    await withScope(SWEEP, (q) =>
      q.execute(sql`SELECT id FROM staff_invites WHERE id = ${id}::uuid FOR UPDATE`),
    );
    expect(await codeOf(write(sql`swept_at = now(), updated_at = now()`))).toBeUndefined();
    expect((await staffRow(id))?.sweptAt).not.toBeNull();
  });

  it("[W6 104] a password given again after a re-send puts a swept invite back in front of the sweep", async () => {
    const shop = await makeShop();
    const user = await makeUser();
    const email = user.email.toLowerCase();
    const open = { email, expiresAt: daysAgo(-1), sweptAt: daysAgo(5), credentialUserId: user.id };
    const teamHash = hash();
    const adminHash = hash();
    const teamId = newId();
    await db()
      .insert(staffInvites)
      .values({
        id: teamId,
        shopId: shop.id,
        role: "staff",
        perAwardLimit: 100,
        tokenHash: teamHash,
        ...open,
      });
    const admin = await adminInvite({ ...open, tokenHash: adminHash });
    await db().execute(sql`SELECT staff_invite_mark_credential(${teamHash}, ${user.id}::uuid)`);
    await db().execute(sql`SELECT admin_invite_mark_credential(${adminHash}, ${user.id}::uuid)`);
    expect(await staffRow(teamId)).toMatchObject({ sweptAt: null, credentialUserId: user.id });
    expect(await adminRow(admin.id)).toMatchObject({ sweptAt: null, credentialUserId: user.id });
  });
});
