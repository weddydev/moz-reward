import { randomBytes } from "node:crypto";
import { and, asc, eq, gte, sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mintAdminScope, mintShopScope } from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import { auditLogs, customerProfiles } from "@/server/db/schema";
import { env } from "@/server/env";
import {
  phoneHashState,
  rehashPhones,
  rehashPreflight,
  unlistedHashColumns,
} from "@/server/jobs/rehash";
import { withScope } from "@/server/repos/_base";
import { parseKeyring, sealField } from "@/server/security/field-crypto";
import { phoneBlindIndex, profilePhoneContext } from "@/server/security/field-keys";
import { lookupKeyId, lookupKeyIdOf } from "@/server/security/key-rotation";
import { derivePurposeKey, setLookupMasterKeyForTests } from "@/server/security/keys";
import { searchCustomers } from "@/server/services/admin-customers";
import { listCustomers } from "@/server/services/customers";
import { phoneBlindIndexWith } from "@/server/services/phone";
import {
  makeAdmin,
  makeCustomerProfile,
  makeMembership,
  makeShop,
  makeStaff,
  makeUser,
  setCustomerPhone,
} from "@/server/testing/factories";
import { keysRehashMain } from "../../scripts/lib/keys-rehash-main";

/**
 * P5-14 (fu-A-rehash, docs/plans/fu-A-rehash.md): after a new `BLIND_INDEX_KEY`, `rehashPhones` makes every phone's
 * lookup value again from the sealed phone, in keyset batches (audited, resumable, idempotent). Nothing else changes.
 * Live recoveries across a rotation are in account-recovery.test.ts.
 */
const A = env().BLIND_INDEX_KEY;
const B = randomBytes(32).toString("base64");
const IP = "203.0.113.9";
const hashWith = (master: string, phone: string): string =>
  phoneBlindIndexWith(derivePurposeKey(master, "blind-index"), phone);

type Seeded = { userId: string; phone: string; membershipId: string };

/** `n` customers of one shop in primary-key order, each with a phone hashed with the current key. */
async function seed(n: number): Promise<{ shopId: string; people: Seeded[] }> {
  const shop = await makeShop({ status: "active" });
  const people: Seeded[] = [];
  for (let i = 0; i < n; i += 1) {
    const user = await makeUser({ password: null });
    await makeCustomerProfile(user.id);
    const phone = `+4474000000${String(i).padStart(2, "0")}`;
    await setCustomerPhone(user.id, phone);
    const m = await makeMembership(user.id, shop.id);
    people.push({ userId: user.id, phone, membershipId: m.id });
  }
  people.sort((x, y) => (x.userId < y.userId ? -1 : 1));
  return { shopId: shop.id, people };
}

const rows = () => db().select().from(customerProfiles).orderBy(asc(customerProfiles.userId));
const hashes = async () => (await rows()).map((r) => r.phoneHash);
const writeHash = (userId: string, master: string, phone: string) =>
  db()
    .update(customerProfiles)
    .set({ phoneHash: hashWith(master, phone) })
    .where(eq(customerProfiles.userId, userId));

/** The database's clock (it stamps audit_logs.at, KI-323), a moment ago. */
async function dbClock(): Promise<Date> {
  const [row] = await db().execute<{ t: string }>(
    sql`SELECT (clock_timestamp() - interval '1 millisecond')::text AS t`,
  );
  return new Date(row!.t);
}
const rehashAudits = (since: Date) =>
  db()
    .select()
    .from(auditLogs)
    .where(and(eq(auditLogs.action, "keys.rehash"), gte(auditLogs.at, since)));

/** Waits (up to ~2 s) until a session of this database waits for a lock. */
async function lockWaiters(): Promise<number> {
  let n = 0;
  for (let i = 0; i < 200 && n === 0; i += 1) {
    const [row] = await db().execute<{ n: number }>(
      sql`SELECT count(*)::int AS n FROM pg_stat_activity
           WHERE datname = current_database() AND wait_event_type = 'Lock'`,
    );
    n = row?.n ?? 0;
    if (n === 0) await new Promise((r) => setTimeout(r, 10));
  }
  return n;
}

function gate() {
  let open = () => {};
  const opened = new Promise<void>((res) => (open = res));
  return { open, opened };
}

async function cli(...argv: string[]) {
  const lines: string[] = [];
  const io = { log: (l: string) => lines.push(l), error: (l: string) => lines.push(l) };
  const code = await keysRehashMain(argv, io, () => Promise.resolve());
  return { code, text: lines.join("\n") };
}

const erased = {
  phoneEnc: null,
  phoneKeyId: null,
  phoneHash: null,
  fullName: "Former member",
  erasedAt: new Date(),
};

beforeEach(async () => {
  await db().delete(customerProfiles);
});
afterEach(() => {
  setLookupMasterKeyForTests(undefined);
});

describe("[P5-14] re-hashing phones after a lookup key rotation", () => {
  it("finds every customer by phone with the new key and none with the old one, over several batches", async () => {
    const { shopId, people } = await seed(5);
    const ownerUser = await makeUser();
    await makeStaff(shopId, ownerUser.id, "owner");
    const owner = mintShopScope({ userId: ownerUser.id, shopId, role: "owner" });
    const adminUser = await makeUser();
    await makeAdmin(adminUser.id, "support");
    const support = mintAdminScope({ userId: adminUser.id, role: "support" });
    const byDefiner = async (hash: string) =>
      [
        ...(await withScope(owner, (q) =>
          q.execute<{ membership_id: string }>(
            sql`SELECT membership_id FROM public.shop_members_by_phone_hash(${hash})`,
          ),
        )),
      ].map((r) => r.membership_id);
    const inShop = async (phone: string) => {
      const page = await listCustomers(owner, {
        now: new Date(),
        segment: "all",
        sort: "recent",
        q: phone,
        after: null,
        limit: 10,
        ip: IP,
        phoneCountries: ["GB"],
      });
      return page.rows.map((r) => r.membershipId);
    };
    const inAdmin = async (phone: string) =>
      (
        await searchCustomers(support, {
          q: phone,
          filters: {},
          after: null,
          ip: IP,
          phoneCountries: ["GB"],
        })
      ).items.map((r) => r.userId);
    const first = people[0]!;
    expect(await inShop(first.phone)).toEqual([first.membershipId]);

    setLookupMasterKeyForTests(B);
    expect(await inShop(first.phone)).toEqual([]);
    expect(await phoneHashState()).toEqual({ phones: 5, stale: 5 });
    expect(await rehashPhones({ batchSize: 2 })).toEqual({
      lookupKeyId: lookupKeyIdOf(B),
      rehashed: 5,
      batches: 3,
      phones: 5,
      left: 0,
    });

    for (const p of people) {
      expect(await byDefiner(hashWith(B, p.phone))).toEqual([p.membershipId]);
      expect(await byDefiner(hashWith(A, p.phone))).toEqual([]);
    }
    for (const p of [first, people[4]!]) {
      expect(await inShop(p.phone)).toEqual([p.membershipId]);
      expect(await inAdmin(p.phone)).toEqual([p.userId]);
    }
    setLookupMasterKeyForTests(A);
    expect(await inShop(first.phone)).toEqual([]);
    expect(await inAdmin(first.phone)).toEqual([]);
  });

  it("changes only phone_hash and updated_at; phone-less and erased profiles stay as they are", async () => {
    const { people } = await seed(3);
    const phoneless = await makeUser({ password: null });
    await makeCustomerProfile(phoneless.id);
    await db()
      .update(customerProfiles)
      .set(erased)
      .where(eq(customerProfiles.userId, people[1]!.userId));
    const before = await rows();

    setLookupMasterKeyForTests(B);
    expect(await rehashPhones()).toMatchObject({ rehashed: 2, phones: 2, left: 0 });
    const after = await rows();
    for (const [i, was] of before.entries()) {
      const now = after[i]!;
      if (was.phoneEnc === null) {
        expect(now).toEqual(was);
        continue;
      }
      const phone = people.find((p) => p.userId === was.userId)!.phone;
      expect(now).toEqual({
        ...was,
        phoneHash: hashWith(B, phone),
        updatedAt: now.updatedAt,
      });
      expect(now.updatedAt.getTime()).toBeGreaterThan(was.updatedAt.getTime());
    }
  });

  it("changes nothing with the same key, on a second run or in a dry run, and writes no audit row for it", async () => {
    await seed(3);
    const start = await dbClock();
    const before = await rows();
    expect(await rehashPhones({ batchSize: 2 })).toMatchObject({ rehashed: 0, left: 0 });
    expect(await rows()).toEqual(before);

    setLookupMasterKeyForTests(B);
    expect((await cli("--dry-run")).text).toContain("3 of 3 phone(s)");
    expect(await rows()).toEqual(before);
    expect(await rehashAudits(start)).toEqual([]);

    await rehashPhones({ batchSize: 2 });
    const after = await rows();
    expect(await rehashPhones({ batchSize: 2 })).toMatchObject({ rehashed: 0, left: 0 });
    expect(await rows()).toEqual(after);
    expect(await rehashAudits(start)).toHaveLength(2);
  });

  it("back to the old key and a run restores every value; a row restored from before a rotation is fixed by a run", async () => {
    const { people } = await seed(3);
    const original = await hashes();
    setLookupMasterKeyForTests(B);
    await rehashPhones({ batchSize: 2 });
    const rotated = await hashes();
    expect(rotated).not.toEqual(original);

    await writeHash(people[1]!.userId, A, people[1]!.phone);
    expect(await rehashPhones()).toMatchObject({ rehashed: 1, left: 0 });
    expect(await hashes()).toEqual(rotated);

    setLookupMasterKeyForTests(A);
    expect(await rehashPhones({ batchSize: 2 })).toMatchObject({ rehashed: 3, left: 0 });
    expect(await hashes()).toEqual(original);
  });

  it("an interruption loses at most the batch in flight, and the next run finishes", async () => {
    const { people } = await seed(5);
    setLookupMasterKeyForTests(B);
    await expect(
      rehashPhones({
        batchSize: 2,
        onBatch: (batch) =>
          batch === 2 ? Promise.reject(new Error("killed mid-batch")) : Promise.resolve(),
      }),
    ).rejects.toThrow("killed mid-batch");
    expect(await hashes()).toEqual(people.map((p, i) => hashWith(i < 2 ? B : A, p.phone)));

    expect(await rehashPhones({ batchSize: 2 })).toMatchObject({ rehashed: 3, left: 0 });
    expect(await hashes()).toEqual(people.map((p) => hashWith(B, p.phone)));
  });

  it("a phone written with the old key behind the run is caught by the next pass; one that keeps coming fails the run", async () => {
    const { people } = await seed(2);
    const [a, b] = [people[0]!, people[1]!];
    setLookupMasterKeyForTests(B);
    // One late write: the first row, once its batch has committed.
    const late = await rehashPhones({
      batchSize: 1,
      onBatch: async (batch) => {
        if (batch === 2) await writeHash(a.userId, A, a.phone);
      },
    });
    expect(late).toMatchObject({ rehashed: 3, left: 0 });

    // A process still on the old key: after every batch it writes the other row again.
    await writeHash(a.userId, A, a.phone);
    const stuck = await rehashPhones({
      batchSize: 1,
      onBatch: async (batch) => {
        const other = batch % 2 === 1 ? b : a;
        await writeHash(other.userId, A, other.phone);
      },
    });
    expect(stuck.left).toBe(1);
  });

  it("an erasure racing a batch leaves the phone and its lookup value empty, whichever comes first", async () => {
    const { people } = await seed(2);
    const [first, second] = [people[0]!, people[1]!];
    setLookupMasterKeyForTests(B);

    // The erasure holds the row; the batch waits for it, then passes the row by.
    const [locked, commit] = [gate(), gate()];
    const erasing = db().transaction(async (tx) => {
      await tx
        .update(customerProfiles)
        .set(erased)
        .where(eq(customerProfiles.userId, first.userId));
      locked.open();
      await commit.opened;
    });
    await locked.opened;
    const run = rehashPhones();
    expect(await lockWaiters()).toBeGreaterThanOrEqual(1);
    commit.open();
    await erasing;
    expect(await run).toMatchObject({ rehashed: 1, phones: 1, left: 0 });

    // The batch holds the row; the erasure waits, then clears what the batch wrote.
    setLookupMasterKeyForTests(A);
    let later: Promise<unknown> = Promise.resolve();
    await rehashPhones({
      onBatch: async (batch) => {
        if (batch !== 1) return;
        later = db()
          .update(customerProfiles)
          .set(erased)
          .where(eq(customerProfiles.userId, second.userId))
          .execute();
        expect(await lockWaiters()).toBeGreaterThanOrEqual(1);
      },
    });
    await later;
    for (const r of await rows())
      expect(r).toMatchObject({ phoneEnc: null, phoneKeyId: null, phoneHash: null });
  });

  it("a damaged value stops the run with only the row id, rolls its batch back and fails a dry run", async () => {
    const { people } = await seed(3);
    const [a, b] = [people[0]!, people[1]!];
    const [rowA] = await rows();
    await db()
      .update(customerProfiles)
      .set({ phoneEnc: rowA!.phoneEnc })
      .where(eq(customerProfiles.userId, b.userId));
    const before = await rows();
    setLookupMasterKeyForTests(B);

    const err = (await rehashPhones().catch((e: unknown) => e)) as Error;
    expect(err.name).toBe("RehashError");
    expect(err.message).toContain(`row ${b.userId}`);
    expect(err.message).toContain("does not open");
    const dry = await cli("--dry-run");
    expect(dry.code).toBe(1);
    expect((await cli()).code).toBe(1);
    for (const text of [err.message, dry.text])
      for (const secret of [a.phone.slice(3), rowA!.phoneEnc!, rowA!.phoneHash!])
        expect(text).not.toContain(secret);
    expect(await rows()).toEqual(before);
  });

  it("a phone sealed under an unknown data key stops the run before any write", async () => {
    const { people } = await seed(3);
    const last = people[2]!;
    const stray = parseKeyring({ key: randomBytes(32).toString("base64") });
    const sealed = sealField(stray, last.phone, profilePhoneContext(last.userId));
    await db()
      .update(customerProfiles)
      .set({ phoneEnc: sealed.ciphertext, phoneKeyId: sealed.keyId })
      .where(eq(customerProfiles.userId, last.userId));
    const before = await rows();
    setLookupMasterKeyForTests(B);
    await expect(rehashPhones({ batchSize: 1 })).rejects.toThrow(
      new RegExp(`"${stray.current}", which is not in the keyring.*Nothing was changed`),
    );
    expect((await cli("--dry-run")).code).toBe(1);
    expect(await rows()).toEqual(before);
  });

  it("knows every *_hash and *_key column, audit partitions included, and refuses to run beside an unlisted one", async () => {
    const [parts] = await db().execute<{ n: number }>(
      sql`SELECT count(*)::int AS n FROM pg_inherits WHERE inhparent = 'public.audit_logs'::regclass`,
    );
    expect(parts?.n).toBeGreaterThan(0);
    expect(await unlistedHashColumns()).toEqual([]);
    await expect(rehashPreflight()).resolves.toBeUndefined();

    await seed(1);
    const before = await rows();
    setLookupMasterKeyForTests(B);
    // Created by the owner; the worker may not read it, and information_schema wouldn't show it.
    await db().execute(sql`CREATE TABLE public.zz_rehash_probe (id int, visitor_hash text)`);
    try {
      await db().execute(sql`REVOKE ALL ON public.zz_rehash_probe FROM moz_worker, PUBLIC`);
      expect(await unlistedHashColumns()).toEqual(["zz_rehash_probe.visitor_hash is not listed"]);
      await expect(rehashPhones()).rejects.toThrow(/zz_rehash_probe\.visitor_hash.*Nothing was/);
      expect(await rows()).toEqual(before);
    } finally {
      await db().execute(sql`DROP TABLE public.zz_rehash_probe`);
    }
  });

  it("the audit rows and the command's output hold counts and the key id, never a phone, a hash or a key", async () => {
    const { people } = await seed(3);
    setLookupMasterKeyForTests(B);
    const start = await dbClock();
    const outputs = [
      await cli("--dry-run"),
      await cli("--batch-size", "2"),
      await cli("--dry-run"),
    ];
    expect(outputs.map((o) => o.code)).toEqual([0, 0, 0]);
    expect(outputs[1]!.text).toContain(`"${lookupKeyId()}"`);
    expect(outputs[2]!.text).toContain("0 of 3 phone(s)");

    const audits = await rehashAudits(start);
    expect(audits.map((a) => a.meta).sort((x, y) => Number(y.rows) - Number(x.rows))).toEqual([
      { column: "phone_hash", rows: 2, toKeyId: lookupKeyIdOf(B) },
      { column: "phone_hash", rows: 1, toKeyId: lookupKeyIdOf(B) },
    ]);
    for (const a of audits)
      expect(a).toMatchObject({ actorRole: "system", actorId: null, entity: "customer_profiles" });

    const text = JSON.stringify(audits.map((a) => a.meta)) + outputs.map((o) => o.text).join("\n");
    expect(text).not.toContain(A);
    expect(text).not.toContain(B);
    for (const p of people)
      for (const secret of [p.phone.slice(3), hashWith(A, p.phone), hashWith(B, p.phone)])
        expect(text).not.toContain(secret);
    expect(phoneBlindIndex(people[0]!.phone)).toBe(hashWith(B, people[0]!.phone));
  });

  it("refuses a batch size outside 1–5000", async () => {
    await expect(rehashPhones({ batchSize: 0 })).rejects.toThrow(/batch size/);
    await expect(rehashPhones({ batchSize: 1.5 })).rejects.toThrow(/batch size/);
  });
});
