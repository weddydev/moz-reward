import { randomBytes } from "node:crypto";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { and, eq, inArray, type SQL, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { ShopId } from "@/lib/brand";
import { newId } from "@/lib/id";
import { mintAdminScope, systemScope } from "@/server/authz/scope";
import { type Database, testOwnerDb as db } from "@/server/db/client";
import {
  accountBlocks,
  ageRefusals,
  applications,
  auditLogs,
  customerProfiles,
  dataComplaints,
  dataRequests,
  fraudFlags,
  memberships,
  notificationPreferences,
  redemptionCodes,
  sessions,
  shops,
  users,
} from "@/server/db/schema";
import { demoPersonIds } from "@/server/demo-ids";
import { storage } from "@/server/integrations/storage";
import type * as Base from "@/server/repos/_base";
import { transaction } from "@/server/repos/_base";
import { readMoveSource } from "@/server/repos/shop-move";
import { blockCustomer } from "@/server/services/admin-customers";
import { openArchive, type OpenedEntry } from "@/server/shop-move/archive";
import type { MovedKey } from "@/server/shop-move/plan";
import type { Row } from "@/server/shop-move/transform";
import { makeOffer, setCustomerPhone } from "@/server/testing/factories";
import { approvedVisit } from "@/server/testing/visits";
import { shopMoveMain } from "../../scripts/lib/shop-move-main";
import {
  makeAdmin,
  makeCustomerProfile,
  makeMembership,
  makeProgramme,
  makeShop,
  makeStaff,
  makeUser,
} from "../fixtures/factories";
import { makePhoto, photoFolder } from "../support/shop-move-fixtures";

/**
 * fu-B-p601tool step C (docs/plans/fu-B-p601tool.md §2, §5, §6, §8): the exporter, its refusals, the CLI's dry run,
 * `reconcile` and `close-sign-in`, on generated people. Everything runs through the CLI's main, as moz_worker, and
 * every line it prints is scanned for the people's details.
 */
const snapshot = vi.hoisted(() => ({
  inside: null as null | ((q: Pick<Database, "execute">) => Promise<void>),
}));
vi.mock("@/server/repos/_base", async (importOriginal) => {
  const actual = await importOriginal<typeof Base>();
  return {
    ...actual,
    // Runs a test's step inside the exporter's own transaction, before the exporter reads.
    readSnapshot: ((scope, fn) =>
      actual.readSnapshot(scope, async (q) => {
        await snapshot.inside?.(q);
        return fn(q);
      })) satisfies typeof actual.readSnapshot,
  };
});

const KEY = randomBytes(32);
const TEST = systemScope("shop-move test");
let dir = "";
beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "shop-move-"));
});
afterAll(() => rm(dir, { recursive: true, force: true }));
beforeEach(() => {
  snapshot.inside = null;
});

/** Runs a statement as the table owner with triggers and foreign keys off, for states only time or an admin makes. */
const force = (...statements: SQL[]): Promise<void> =>
  db().transaction(async (tx) => {
    await tx.execute(sql`SET LOCAL session_replication_role = replica`);
    for (const s of statements) await tx.execute(s);
  });

/** A category switched off (its consent record is the app's business, not the export's). */
const offersOff = (userId: string): Promise<void> =>
  force(sql`INSERT INTO notification_preferences (user_id, offers) VALUES (${userId}, false)`);

async function* once(bytes: Buffer): AsyncGenerator<Buffer> {
  if (bytes.length > 0) yield await Promise.resolve(bytes);
}

type Ran = { code: number; lines: string[]; out: Buffer };
/** Every name, address, phone and typed text of the fixtures: none may ever be printed. */
const SECRETS = new Set<string>();
async function cli(
  argv: string[],
  over: { stdin?: Buffer; appEnv?: string; onChunk?: (n: number) => Promise<void> } = {},
): Promise<Ran> {
  const lines: string[] = [];
  const chunks: Buffer[] = [];
  const code = await shopMoveMain(
    argv,
    { appEnv: over.appEnv ?? "test", release: undefined },
    {
      line: (text) => lines.push(text),
      stdin: once(over.stdin ?? Buffer.alloc(0)),
      stdout: async (chunk) => {
        chunks.push(Buffer.from(chunk));
        await over.onChunk?.(chunks.length);
      },
    },
    () => Promise.resolve(),
  );
  const printed = lines.join("\n");
  expect([...SECRETS].filter((s) => printed.includes(s))).toEqual([]);
  expect(printed).not.toContain(KEY.toString("hex"));
  expect(printed).not.toContain("@");
  return { code, lines, out: Buffer.concat(chunks) };
}

const listPath = () => path.join(dir, newId());
async function commit(
  codes: string[],
  extra: string[] = [],
  onChunk?: (n: number) => Promise<void>,
): Promise<Ran & { list: Buffer }> {
  const file = listPath();
  const ran = await cli(
    ["export", "--shops", codes.join(","), ...extra, "--commit", "--list", file],
    { stdin: KEY, ...(onChunk ? { onChunk } : {}) },
  );
  return { ...ran, list: ran.code === 0 ? await readFile(file) : Buffer.alloc(0) };
}

/** The archive's rows by table, opened as production would (another database). */
async function contents(file: Buffer) {
  const schema = await readMoveSource(TEST, async (s) => (await s.database()).schema);
  const entries: OpenedEntry[] = [];
  for await (const e of openArchive(KEY, once(file), {
    environment: "test",
    systemId: "1",
    databaseOid: "1",
    release: "local",
    schema,
    now: new Date(),
  }))
    entries.push(e);
  const of = (table: MovedKey): Row[] =>
    entries.flatMap((e) => (e.kind === "rows" && e.table === table ? e.rows : []));
  const [header] = entries;
  if (header?.kind !== "header") throw new Error("no header");
  return { of, header: header.header, all: JSON.stringify(entries) };
}

async function person(label: string, phone?: string) {
  const name = `Zoë ${label} O’Brien`;
  const user = await makeUser({
    name,
    email: `${label}.${newId()}@people.invalid`,
    password: null,
  });
  const profile = await makeCustomerProfile(user.id, {
    fullName: name,
    birthdayDay: 3,
    birthdayMonth: 4,
  });
  if (phone) await setCustomerPhone(user.id, phone);
  for (const s of [name, user.email, profile.memberId, phone ?? name]) SECRETS.add(s);
  return { ...user, name, phone: phone ?? null, memberId: profile.memberId };
}

async function suspend(shopId: string): Promise<void> {
  await force(
    sql`UPDATE shops SET status = 'suspended' WHERE id = ${shopId}`,
    sql`INSERT INTO shop_suspensions (id, shop_id, suspended_at, suspended_by, reason)
        VALUES (${newId()}, ${shopId}, now() - interval '1 hour', ${newId()}, 'Suspended for the move.')`,
  );
}

async function approvedApplication(shopId: string, email: string, country = "GB"): Promise<void> {
  await db()
    .insert(applications)
    .values({
      country: country as "GB",
      email,
      businessName: "Brew & Bloom Café",
      plan: "monthly",
      payload: {} as never,
      submissionId: newId(),
      status: "approved",
      termsAcceptedAt: new Date(),
      termsVersion: "draft-1",
      reviewedAt: new Date(),
      shopId,
    });
}

/** A UK shop ready to move: an owner whose address the application holds, a member, suspended unless `trading`. */
async function movable(opts: { trading?: boolean } = {}) {
  const shop = await makeShop({ status: "active", name: "Brew & Bloom Café" });
  const owner = await person("owner");
  await makeStaff(shop.id, owner.id, "owner");
  await makeProgramme(shop.id, 1_000);
  await approvedApplication(shop.id, owner.email);
  const member = await person("member", "+447700900123");
  const membership = await makeMembership(member.id, shop.id);
  if (!opts.trading) await suspend(shop.id);
  return { shop, owner, member, membership };
}

const why = (ran: Ran) => ran.lines.slice(0, -1);
const total = async (): Promise<string> => {
  const [row] = await db().execute<{ all: string }>(sql`
    SELECT concat_ws(' ', (SELECT count(*) FROM audit_logs), (SELECT count(*) FROM users WHERE blocked_at IS NOT NULL),
      (SELECT count(*) FROM memberships), (SELECT count(*) FROM outbox), (SELECT sum(xmin::text::bigint) FROM shops),
      (SELECT sum(xmin::text::bigint) FROM users)) AS all`);
  return row?.all ?? "";
};

describe("[P6-01] export: the source is read-only and one snapshot", () => {
  it("a write inside the exporter's own transaction is refused by the database", async () => {
    const { shop } = await movable();
    snapshot.inside = async (q) => {
      await q.execute(sql`UPDATE shops SET name = 'changed' WHERE id = ${shop.id}`);
    };
    const ran = await cli(["export", "--shops", shop.shopCode]);
    expect(ran.code).toBe(1);
    expect(ran.lines.join()).toContain("25006");
    const [row] = await db().select({ name: shops.name }).from(shops).where(eq(shops.id, shop.id));
    expect(row?.name).toBe("Brew & Bloom Café");
  });

  it("runs as moz_worker, repeatable read, read only", async () => {
    const seen: Record<string, unknown>[] = [];
    snapshot.inside = async (q) => {
      seen.push(
        ...(await q.execute(sql`SELECT current_user::text AS who,
          current_setting('transaction_isolation') AS level, current_setting('transaction_read_only') AS ro`)),
      );
    };
    const { shop } = await movable();
    expect((await cli(["export", "--shops", shop.shopCode])).code).toBe(0);
    expect(seen).toEqual([{ who: "moz_worker", level: "repeatable read", ro: "on" }]);
  });

  it("a change committed while the export runs isn't in the archive, and reconcile then finds it", async () => {
    const { shop, member } = await movable();
    let changed = false;
    const ran = await commit([shop.shopCode], [], async () => {
      if (changed) return;
      changed = true;
      await db().update(memberships).set({ muted: true }).where(eq(memberships.userId, member.id));
    });
    expect(ran.code).toBe(0);
    expect((await contents(ran.out)).of("memberships").map((m) => m.muted)).toEqual(["false"]);
    const after = await cli(["reconcile"], { stdin: ran.list });
    expect(after).toMatchObject({ code: 1 });
    expect(after.lines[0]).toBe(`${member.id} mute`);
  });
});

describe("[P6-01] export: what the archive holds", () => {
  it("the named shop and its people only, opened and transformed as the plan says, to the microsecond", async () => {
    const w = await movable({ trading: true });
    const other = await movable();
    const no = await person("refuser");
    const m2 = await makeMembership(no.id, w.shop.id, { marketingOptIn: false });
    const yes = await person("fan");
    await makeMembership(yes.id, w.shop.id, { marketingOptIn: true });
    await offersOff(no.id);
    await db().insert(notificationPreferences).values({ userId: yes.id });
    await db().insert(ageRefusals).values({ userId: yes.id });
    const visit = await approvedVisit({ ...w.membership }, { amountPence: 450, items: ["Tea"] });
    await approvedVisit({ ...m2 });
    await suspend(w.shop.id);

    const ran = await commit([w.shop.shopCode]);
    expect(ran.code).toBe(0);
    const a = await contents(ran.out);
    expect(a.header.shops.map((s) => s.id)).toEqual([w.shop.id]);
    expect(a.of("shops")).toHaveLength(1);
    expect(
      a
        .of("users")
        .map((u) => u.id)
        .sort(),
    ).toEqual([w.owner.id, w.member.id, no.id, yes.id].sort());
    for (const theirs of [
      other.shop.id,
      other.owner.email,
      other.member.email,
      other.member.memberId,
    ])
      expect(a.all).not.toContain(theirs);

    const profile = (id: string) => a.of("customerProfiles").find((p) => p.userId === id);
    expect(profile(w.member.id)).toMatchObject({
      phoneEnc: w.member.phone,
      phoneKeyId: null,
      phoneHash: null,
      birthdayDay: null,
      birthdayMonth: null,
    });
    const answer = (id: string) => a.of("memberships").find((m) => m.userId === id)?.marketingOptIn;
    expect([answer(no.id), answer(yes.id), answer(w.member.id)]).toEqual(["false", null, null]);
    expect(a.of("notificationPreferences").map((p) => p.userId)).toEqual([no.id]);
    expect(a.of("ageRefusals").map((p) => p.userId)).toEqual([yes.id]);
    expect(a.of("shopStaff").map((s) => s.active)).toEqual(["true"]);
    expect(a.of("receipts").map((r) => r.number)).toEqual(["1", "2"]);
    expect(a.of("ledgerEntries").length).toBeGreaterThanOrEqual(2);
    expect(a.of("ledgerEntries").every((l) => !("txId" in l))).toBe(true);
    const [exact] = await db().execute<{ at: string }>(
      sql`SELECT (created_at AT TIME ZONE 'UTC')::text || '+00' AS at FROM receipts WHERE id = ${visit.receiptId}`,
    );
    expect(a.of("receipts").find((r) => r.id === visit.receiptId)?.createdAt).toBe(exact?.at);
  });

  it("offers: drafts and live ones not yet over; never an ended, an over or a private one, nor its picture", async () => {
    const { shop } = await movable();
    const day = 86_400_000;
    const banner = async () => (await makePhoto(shop.id, "offer_banner")).id;
    await makeOffer(shop.id, { bannerUploadId: await banner() });
    await makeOffer(shop.id, { status: "draft", bannerUploadId: await banner() });
    await force(
      sql`UPDATE offers SET status = 'ended', ended_at = now() WHERE id = ${await makeOffer(shop.id)}`,
      sql`UPDATE offers SET audience = 'private' WHERE id = ${await makeOffer(shop.id)}`,
      sql`UPDATE offers SET ends_at = ${new Date(Date.now() - 1000).toISOString()},
          starts_at = ${new Date(Date.now() - 2 * day).toISOString()} WHERE id = ${await makeOffer(shop.id)}`,
    );
    const ran = await cli(["export", "--shops", shop.shopCode]);
    expect(ran.lines).toContain("offers 2");
    expect(ran.lines).toContain("uploads 2");
    await storage.deletePrefix(photoFolder(shop.id));
  });

  it("only confirmed reward codes, without their hash", async () => {
    const w = await movable({ trading: true });
    await db()
      .update(memberships)
      .set({ progressGold: 950 })
      .where(eq(memberships.id, w.membership.id));
    const visit = await approvedVisit({ ...w.membership });
    const at = new Date();
    const code = (status: "confirmed" | "voided", hash: string) => ({
      shopId: w.shop.id,
      membershipId: w.membership.id,
      rewardId: visit.rewardIds[0]!,
      codeHash: hash.repeat(64),
      status,
      createdAt: at,
      expiresAt: new Date(at.getTime() + 15 * 60_000),
      ...(status === "confirmed"
        ? { confirmedAt: at, confirmedBy: w.owner.id, confirmTxId: 7n }
        : { voidedAt: at, voidReason: "regenerated" as const }),
    });
    await db().transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL session_replication_role = replica`);
      await tx.insert(redemptionCodes).values([code("voided", "a"), code("confirmed", "b")]);
    });
    await suspend(w.shop.id);
    const a = await contents((await commit([w.shop.shopCode])).out);
    expect(a.of("redemptionCodes").map((c) => [c.status, c.codeHash])).toEqual([
      ["confirmed", null],
    ]);
    expect(a.all).not.toContain("b".repeat(64));
    expect(a.of("rewards").length).toBeGreaterThan(0);
  });

  it("an excluded, an erased, a seeded and a load-test person move as tombstones: no detail of theirs is there", async () => {
    const w = await movable({ trading: true });
    const out = await person("objector", "+447700900456");
    const erased = await person("erased", "+447700900457");
    const load = await person("load");
    const seeded = demoPersonIds()[0]!;
    await db()
      .insert(users)
      .values({ id: seeded, name: "Seeded Sam", email: `s.${newId()}@people.invalid` });
    SECRETS.add("Seeded Sam");
    const loadEmail = `c.${newId()}@load.invalid`;
    await db().update(users).set({ email: loadEmail }).where(eq(users.id, load.id));
    const theirs = await makeMembership(out.id, w.shop.id, { marketingOptIn: false });
    for (const id of [erased.id, load.id, seeded]) await makeMembership(id, w.shop.id);
    await approvedVisit({ ...theirs });
    await offersOff(out.id);
    const link = (membershipId: string, code: string) =>
      sql`INSERT INTO referral_codes (id, shop_id, membership_id, code)
          VALUES (${newId()}, ${w.shop.id}, ${membershipId}, ${code})`;
    await force(link(theirs.id, "AAAAABBBBB"), link(w.membership.id, "CCCCCDDDDD"));
    await db().insert(ageRefusals).values({ userId: out.id });
    await force(
      sql`UPDATE users SET erased_at = '2026-12-01 10:00:00.000001+00' WHERE id = ${erased.id}`,
    );
    await suspend(w.shop.id);

    const ran = await commit([w.shop.shopCode], ["--exclude-user", out.id]);
    expect(ran.code).toBe(0);
    expect(ran.lines).toContain('people 2, as "Former member" 4');
    const a = await contents(ran.out);
    for (const p of [out, erased, load])
      for (const detail of [p.name, p.email, p.phone ?? p.name])
        expect(a.all).not.toContain(detail);
    for (const detail of ["Seeded Sam", loadEmail]) expect(a.all).not.toContain(detail);
    const user = (id: string) => a.of("users").find((u) => u.id === id);
    expect(user(out.id)).toMatchObject({
      name: "Former member",
      email: `erased+${out.id}@erased.invalid`,
    });
    expect(user(erased.id)?.erasedAt).toBe("2026-12-01 10:00:00.000001+00");
    expect(a.of("memberships").find((m) => m.userId === out.id)?.marketingOptIn).toBeNull();
    expect(a.of("receipts").map((r) => r.membershipId)).toEqual([theirs.id]);
    expect(a.of("notificationPreferences")).toEqual([]);
    expect(a.of("ageRefusals")).toEqual([]);
    expect(a.of("referralCodes").map((c) => c.membershipId)).toEqual([w.membership.id]);
    // Nor are they in the list: nothing of theirs is carried over later. Only the objector's bare id is there, so that
    // close-sign-in leaves them alone (C-323).
    for (const id of [erased.id, load.id, seeded]) expect(ran.list.toString()).not.toContain(id);
    const kept = JSON.parse(ran.list.toString().split("\n")[0] ?? "") as {
      people: { id: string }[];
      excluded: string[];
    };
    expect(kept.excluded).toEqual([out.id]);
    expect(kept.people.map((p) => p.id)).not.toContain(out.id);
    expect(ran.list.toString()).toContain(w.member.id);
  });

  it("someone who only ever was on the team, and isn't now, moves as a tombstone; a leaver who was a member doesn't (L7)", async () => {
    const w = await movable({ trading: true });
    const [former, both, back] = [
      await person("former", "+447700900458"),
      await person("exstaffmember"),
      await person("exhere"),
    ];
    for (const p of [former, both, back])
      await makeStaff(w.shop.id, p.id, "staff", { active: false });
    await makeMembership(both.id, w.shop.id, { leftAt: new Date() });
    // On the team of another shop that moves too: still someone's staff.
    const other = await movable({ trading: true });
    await makeStaff(other.shop.id, back.id, "staff");
    for (const s of [w.shop, other.shop]) await suspend(s.id);

    const ran = await commit([w.shop.shopCode, other.shop.shopCode]);
    expect(ran.lines).toContain('people 6, as "Former member" 1');
    const a = await contents(ran.out);
    for (const detail of [former.name, former.email, former.phone ?? "no phone"])
      expect(a.all).not.toContain(detail);
    expect(a.of("shopStaff").map((s) => s.userId)).not.toContain(former.id);
    expect(ran.list.toString()).not.toContain(former.id);
    const names = a.of("users").map((u) => u.name);
    expect(names).toEqual(expect.arrayContaining([both.name, back.name, "Former member"]));

    // Without the other shop, `back` is a former team member and nothing else.
    const alone = await cli(["export", "--shops", w.shop.shopCode]);
    expect(alone.lines).toContain('people 3, as "Former member" 2');
  });

  it("more rows than one fetch all arrive, once", async () => {
    const w = await movable();
    await db().execute(sql`INSERT INTO shop_closures (id, shop_id, date)
      SELECT gen_random_uuid(), ${w.shop.id}::uuid, date '2027-01-01' + g FROM generate_series(1, 1200) g`);
    const a = await contents((await commit([w.shop.shopCode])).out);
    expect(new Set(a.of("shopClosures").map((c) => c.id)).size).toBe(1200);
    expect(a.of("shopClosures")).toHaveLength(1200);
  });
});

describe("[P6-01] export: dry run, commit and audit", () => {
  it("without --commit: counts only, nothing written anywhere, no key asked, no suspension needed", async () => {
    const { shop } = await movable({ trading: true });
    const before = await total();
    const ran = await cli(["export", "--shops", shop.shopCode]);
    expect(ran.code).toBe(0);
    expect(ran.out).toHaveLength(0);
    expect(await total()).toBe(before);
    expect(ran.lines).toEqual(
      expect.arrayContaining(["shops 1 (not suspended yet: 1)", "users 2", "memberships 1"]),
    );
    for (const line of ran.lines) expect(line).toMatch(/^[\w -]+[\w "():,-]*$/);
    expect(ran.lines.join()).not.toMatch(/digest/);
  });

  it("a real export writes one shop.export row per shop, with counts and the archive's hash, and the list 0600", async () => {
    const [a, b] = [await movable(), await movable()];
    const file = listPath();
    const ran = await cli(
      ["export", "--shops", `${a.shop.shopCode},${b.shop.shopCode}`, "--commit", "--list", file],
      { stdin: KEY },
    );
    expect(ran.code).toBe(0);
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    const rows = await db()
      .select()
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.action, "shop.export"),
          inArray(auditLogs.entityId, [a.shop.id, b.shop.id]),
        ),
      );
    expect(rows).toHaveLength(2);
    const digest = ran.lines.find((l) => l.startsWith("digest "))?.slice(7);
    expect(digest).toMatch(/^[0-9a-f]{64}$/);
    for (const row of rows) {
      expect(row).toMatchObject({ actorId: null, actorRole: "system", entity: "shop" });
      expect(row.meta).toMatchObject({
        archiveHash: digest,
        shops: 2,
        people: 4,
        excluded: 0,
        photos: 0,
      });
    }
  });

  it("a wrong key length, an existing list file or a failing output leaves no list and no audit row", async () => {
    const { shop } = await movable();
    const before = await total();
    const file = listPath();
    const args = ["export", "--shops", shop.shopCode, "--commit", "--list", file];
    for (const stdin of [Buffer.alloc(0), KEY.subarray(1), Buffer.concat([KEY, KEY])]) {
      const ran = await cli(args, { stdin });
      expect(ran).toMatchObject({ code: 1 });
      expect(ran.out).toHaveLength(0);
    }
    const broken = await cli(args, {
      stdin: KEY,
      onChunk: () => Promise.reject(new Error("closed")),
    });
    expect(broken.code).toBe(1);
    await expect(stat(file)).rejects.toThrow();
    const kept = await commit([shop.shopCode]);
    expect(kept.code).toBe(0);
    const taken = listPath();
    await writeFile(taken, "another run's list");
    const again = await cli(["export", "--shops", shop.shopCode, "--commit", "--list", taken], {
      stdin: KEY,
    });
    expect(again).toMatchObject({ code: 1 });
    expect(again.out).toHaveLength(0);
    expect(await readFile(taken, "utf8")).toBe("another run's list");
    expect(before).not.toBe(await total()); // only `kept`'s audit row
  });

  it("a phone number that doesn't open stops the export, naming the column alone", async () => {
    const { shop, member } = await movable();
    await force(
      sql`UPDATE customer_profiles SET phone_enc = 'v1.broken' WHERE user_id = ${member.id}`,
    );
    const ran = await commit([shop.shopCode]);
    expect(ran.code).toBe(1);
    expect(ran.lines.join()).toContain("customerProfiles.phoneEnc");
    expect(ran.lines.join()).not.toContain(member.id);
  });
});

describe("[P6-01] export: refusals (plan §6), nothing written", () => {
  const refusedFor = async (codes: string[], reason: RegExp, extra: string[] = []) => {
    const before = await total();
    const ran = await commit(codes, extra);
    expect(ran.code).toBe(1);
    expect(ran.out).toHaveLength(0);
    expect(why(ran).join("\n")).toMatch(reason);
    expect(await total()).toBe(before);
    // A dry run refuses for the same reason.
    if (!/isn't suspended/.test(reason.source))
      expect((await cli(["export", "--shops", codes.join(","), ...extra])).code).toBe(1);
    return ran;
  };

  it("production, and an environment it doesn't know, before anything is opened", async () => {
    const { shop } = await movable();
    for (const appEnv of ["production", "prod", ""]) {
      const ran = await cli(["export", "--shops", shop.shopCode], { appEnv });
      expect(ran).toMatchObject({ code: 2, out: Buffer.alloc(0) });
    }
  });

  it("a code that no shop has", async () => {
    await refusedFor(["222222"], /^222222 there is no shop/);
  });

  it("a shop outside the UK, by its own country or its application's", async () => {
    const [a, b] = [await movable(), await movable()];
    await force(
      sql`UPDATE shops SET country = 'PK' WHERE id = ${a.shop.id}`,
      sql`UPDATE applications SET country = 'IN' WHERE shop_id = ${b.shop.id}`,
    );
    const ran = await refusedFor([a.shop.shopCode, b.shop.shopCode], /isn't in the UK/);
    expect(why(ran)).toHaveLength(2);
  });

  it("a seeded shop, a load-test shop, a pending and a closed one", async () => {
    const seeded = await makeShop({ id: "0199d3e0-0000-7000-8000-000000000012" as ShopId });
    const load = await makeShop({ slug: `load-shop-${newId()}` });
    const pending = await makeShop({ status: "pending" });
    const closed = await makeShop({ status: "closed" });
    await refusedFor([seeded.shopCode], /seeded demo shop/);
    await refusedFor([load.shopCode], /load-test shop/);
    await refusedFor([pending.shopCode], /isn't activated/);
    await refusedFor([closed.shopCode], /is closed/);
  });

  it("a shop that still trades; one suspended before and restored counts as trading", async () => {
    const { shop } = await movable({ trading: true });
    await refusedFor([shop.shopCode], /isn't suspended/);
    await suspend(shop.id);
    await force(
      sql`UPDATE shops SET status = 'active' WHERE id = ${shop.id}`,
      sql`UPDATE shop_suspensions SET restored_at = now(), restored_by = ${newId()}, restore_reason = 'Back to trading.'
          WHERE shop_id = ${shop.id}`,
    );
    await refusedFor([shop.shopCode], /isn't suspended/);
  });

  it("no approved application; an application whose address isn't someone's who moves in full; no active owner", async () => {
    const w = await movable();
    await db()
      .update(applications)
      .set({ email: `someone.${newId()}@people.invalid` })
      .where(eq(applications.shopId, w.shop.id));
    await refusedFor([w.shop.shopCode], /application's address/);
    await db()
      .update(applications)
      .set({ email: w.owner.email })
      .where(eq(applications.shopId, w.shop.id));
    // The applicant excluded is no longer someone who moves in full.
    await refusedFor([w.shop.shopCode], /application's address/, ["--exclude-user", w.owner.id]);
    await refusedFor([w.shop.shopCode], /no active owner/, ["--exclude-user", w.owner.id]);
    await force(sql`DELETE FROM applications WHERE shop_id = ${w.shop.id}`);
    await refusedFor([w.shop.shopCode], /no approved application/);
  });

  it("an --exclude-user who isn't one of these shops' people (a typo would move an objector)", async () => {
    const { shop } = await movable();
    await refusedFor([shop.shopCode], /not a member or team member/, ["--exclude-user", newId()]);
  });

  const openCases: [string, RegExp, (id: string) => Promise<unknown>][] = [
    [
      "blocked",
      /blocked/,
      (id) => force(sql`UPDATE users SET blocked_at = now() WHERE id = ${id}`),
    ],
    [
      "suspended from the marketplace",
      /marketplace/,
      (id) =>
        force(sql`INSERT INTO marketplace_suspensions (user_id, action_id, automatic)
          VALUES (${id}, ${newId()}, false)`),
    ],
    [
      "with an open data request",
      /data request/,
      (id) =>
        db().insert(dataRequests).values({
          userId: id,
          kind: "export",
          source: "self",
          requestedBy: id,
          dueAt: new Date(),
        }),
    ],
    [
      "with an open complaint",
      /complaint/,
      (id) =>
        db()
          .insert(dataComplaints)
          .values({ userId: id, about: "other", details: "Please correct my details, thank you." }),
    ],
    [
      "with an open account recovery",
      /account recovery/,
      (id) =>
        force(sql`INSERT INTO account_recoveries (id, user_id, new_email, new_email_key, new_email_masked, opened_by)
          VALUES (${newId()}, ${id}, 'new@people.invalid', ${"k".repeat(22)}, 'n***', ${newId()})`),
    ],
    [
      "with an open fraud flag",
      /fraud flag/,
      (id) =>
        db()
          .insert(fraudFlags)
          .values({ rule: "velocity", entity: "receipt", entityId: newId(), subjectUserId: id }),
    ],
    [
      "who joined a non-UK shop, and left it",
      /outside the UK/,
      async (id) => {
        const abroad = await makeShop();
        await force(sql`UPDATE shops SET country = 'SA' WHERE id = ${abroad.id}`);
        await makeMembership(id, abroad.id, { leftAt: new Date() });
      },
    ],
    [
      "who was on a non-UK shop's team",
      /outside the UK/,
      async (id) => {
        const abroad = await makeShop();
        await force(sql`UPDATE shops SET country = 'IN' WHERE id = ${abroad.id}`);
        await makeStaff(abroad.id, id, "staff", { active: false });
      },
    ],
  ];
  it.each(openCases)("a member %s, until they are excluded", async (_label, reason, make) => {
    const w = await movable();
    await make(w.member.id);
    const ran = await refusedFor([w.shop.shopCode], reason);
    expect(why(ran)[0]).toContain(w.member.id);
    const without = await cli([
      "export",
      "--shops",
      w.shop.shopCode,
      "--exclude-user",
      w.member.id,
    ]);
    expect(without.code).toBe(0);
  });

  it("an open fraud flag on the shop or its team stops the shop, whoever is excluded; a closed one doesn't", async () => {
    const w = await movable();
    const staff = await person("staff");
    await makeStaff(w.shop.id, staff.id);
    const flag = (over: Partial<typeof fraudFlags.$inferInsert>) =>
      db()
        .insert(fraudFlags)
        .values({
          rule: "pattern",
          entity: "receipt",
          entityId: newId(),
          shopId: w.shop.id,
          ...over,
        })
        .returning({ id: fraudFlags.id });
    const [own] = await flag({});
    await refusedFor(
      [w.shop.shopCode],
      new RegExp(`${w.shop.shopCode} an open fraud flag on the shop`),
    );
    await force(sql`DELETE FROM fraud_flags WHERE id = ${own!.id}`);
    const [team] = await flag({ staffUserId: staff.id, subjectUserId: w.member.id });
    await refusedFor([w.shop.shopCode], /fraud flag on the shop/, [
      "--exclude-user",
      staff.id,
      "--exclude-user",
      w.member.id,
    ]);
    await force(
      sql`UPDATE fraud_flags SET status = 'dismissed', closed_at = now() WHERE id = ${team!.id}`,
    );
    expect((await cli(["export", "--shops", w.shop.shopCode])).code).toBe(0);
  });

  it("a picture that isn't ready", async () => {
    const { shop } = await movable();
    const offer = await makeOffer(shop.id);
    await force(sql`UPDATE uploads SET status = 'discarded', reason = 'released', discarded_at = now()
      WHERE id = (SELECT banner_upload_id FROM offers WHERE id = ${offer})`);
    await refusedFor([shop.shopCode], /picture in use isn't ready/);
  });

  it("a column the plan doesn't know", async () => {
    const { shop } = await movable();
    await db().execute(sql`ALTER TABLE shop_hours ADD COLUMN surprise text`);
    try {
      const ran = await cli(["export", "--shops", shop.shopCode]);
      expect(ran.code).toBe(1);
      expect(ran.lines.join()).toContain("shop_hours.surprise");
    } finally {
      await db().execute(sql`ALTER TABLE shop_hours DROP COLUMN surprise`);
    }
  });
});

describe("[P6-01] reconcile", () => {
  it("reports each kind of change by id, nothing for the rest, and writes nothing", async () => {
    const w = await movable();
    const names = [
      "email",
      "profile",
      "mute",
      "left",
      "marketing",
      "categories",
      "request",
      "complaint",
    ];
    const people = new Map<string, string>();
    for (const n of [...names, "block", "erased", "gone"]) {
      const p = await person(n);
      await makeMembership(p.id, w.shop.id);
      people.set(n, p.id);
    }
    const id = (n: string) => people.get(n)!;
    const { list, code } = await commit([w.shop.shopCode]);
    expect(code).toBe(0);
    expect(await cli(["reconcile"], { stdin: list })).toMatchObject({
      code: 0,
      lines: ["reconcile: 0 of 13 people changed"],
    });

    const mine = (n: string) => eq(memberships.userId, id(n));
    await db()
      .update(users)
      .set({ email: `new.${newId()}@people.invalid` })
      .where(eq(users.id, id("email")));
    await db()
      .update(customerProfiles)
      .set({ fullName: "Corrected Name" })
      .where(eq(customerProfiles.userId, id("profile")));
    SECRETS.add("Corrected Name");
    await db().update(memberships).set({ muted: true }).where(mine("mute"));
    await db().update(memberships).set({ leftAt: new Date() }).where(mine("left"));
    await force(
      sql`UPDATE memberships SET marketing_opt_in = false WHERE user_id = ${id("marketing")}`,
    );
    await force(
      sql`INSERT INTO notification_preferences (user_id, reminders) VALUES (${id("categories")}, false)`,
    );
    // A row with everything on says the same as no row: not a change.
    await db().insert(notificationPreferences).values({ userId: w.member.id });
    await db()
      .insert(dataRequests)
      .values({
        userId: id("request"),
        kind: "export",
        source: "self",
        requestedBy: id("request"),
        dueAt: new Date(),
      });
    await db()
      .insert(dataComplaints)
      .values({
        userId: id("complaint"),
        about: "other",
        details: "Please correct my details, thank you.",
      });
    await force(
      sql`UPDATE users SET blocked_at = now() WHERE id = ${id("block")}`,
      sql`UPDATE users SET erased_at = now(), email = ${`erased+${id("erased")}@erased.invalid`} WHERE id = ${id("erased")}`,
      sql`DELETE FROM users WHERE id = ${id("gone")}`,
    );

    const before = await total();
    const ran = await cli(["reconcile"], { stdin: list });
    expect(ran.code).toBe(1);
    expect(why(ran).sort()).toEqual(
      [
        ...[
          "email",
          "profile",
          "mute",
          "left",
          "marketing",
          "categories",
          "request",
          "block",
          "erased",
        ].map((n) => `${id(n)} ${n}`),
        `${id("complaint")} request`,
        `${id("gone")} erased`,
      ].sort(),
    );
    expect(ran.lines.at(-1)).toBe("reconcile: 11 of 13 people changed");
    expect(await total()).toBe(before);
  });

  it("refuses a changed or empty list, and production", async () => {
    const { shop, member } = await movable();
    const { list } = await commit([shop.shopCode]);
    const forged = Buffer.from(list.toString().replace(member.id, newId()));
    for (const stdin of [forged, Buffer.alloc(0), list.subarray(0, -20)])
      expect(await cli(["reconcile"], { stdin })).toMatchObject({
        code: 1,
        lines: [
          "shop-move: failed: the list was altered, cut short, or belongs to another environment",
        ],
      });
    expect((await cli(["reconcile"], { stdin: list, appEnv: "production" })).code).toBe(2);
  });
});

describe("[P6-01] close-sign-in", () => {
  async function world() {
    const w = await movable();
    const admin = await person("admin");
    await makeAdmin(admin.id, "support");
    await db()
      .insert(sessions)
      .values({
        userId: w.member.id,
        token: randomBytes(24).toString("hex"),
        expiresAt: new Date(Date.now() + 3_600_000),
      });
    const { list } = await commit([w.shop.shopCode]);
    const run = (extra: string[], over: { appEnv?: string } = {}) =>
      cli(["close-sign-in", "--admin", admin.id, ...extra], { stdin: list, ...over });
    const blockedAt = async (id: string) =>
      (await db().select({ at: users.blockedAt }).from(users).where(eq(users.id, id)))[0]?.at ??
      null;
    return { ...w, admin, list, run, blockedAt };
  }

  it("is a dry run by default: counts, and changes nothing", async () => {
    const w = await world();
    const before = await total();
    const ran = await w.run([]);
    // Exit 1 while anyone can still sign in, a dry run too.
    expect(ran).toMatchObject({ code: 1, lines: ["close-sign-in: dry run, would block 2 of 2"] });
    expect(await total()).toBe(before);
    expect(await w.blockedAt(w.member.id)).toBeNull();
  });

  it("blocks the member and the team, one audited block each, ends sessions, audits the run; reconcile stays clean", async () => {
    const w = await world();
    const ran = await w.run(["--commit", "--operator", "zoe"]);
    expect(ran).toMatchObject({
      code: 0,
      lines: ["close-sign-in: blocked 2 of 2, still open 0, accepted 0"],
    });
    expect(await w.blockedAt(w.member.id)).not.toBeNull();
    expect(await w.blockedAt(w.owner.id)).not.toBeNull();
    expect(await db().select().from(sessions).where(eq(sessions.userId, w.member.id))).toEqual([]);
    const [block] = await db()
      .select()
      .from(accountBlocks)
      .where(eq(accountBlocks.userId, w.member.id));
    expect(block).toMatchObject({ blockedBy: w.admin.id });
    expect(block?.reason).toMatch(/^Moved to production/);
    const audits = await db()
      .select()
      .from(auditLogs)
      .where(inArray(auditLogs.action, ["customer.block", "shop.move_sign_in_closed"]))
      .orderBy(auditLogs.at);
    expect(audits.find((a) => a.entityId === w.member.id)).toMatchObject({
      action: "customer.block",
      actorId: w.admin.id,
    });
    expect(audits.find((a) => a.entityId === w.owner.id)).toMatchObject({
      action: "customer.block",
      actorId: w.admin.id,
      meta: { team: true },
    });
    const runRows = audits.filter((a) => (a.meta as { adminId?: string }).adminId === w.admin.id);
    const as = { adminId: w.admin.id, operator: "zoe", listed: 2, offList: 0 };
    expect(runRows.map((a) => [a.action, a.actorRole, a.meta])).toEqual([
      ["shop.move_sign_in_closed", "system", { ...as, step: "start", open: 2 }],
      [
        "shop.move_sign_in_closed",
        "system",
        { ...as, step: "end", blocked: 2, stillOpen: 0, accepted: [] },
      ],
    ]);
    expect((await cli(["reconcile"], { stdin: w.list })).lines).toEqual([
      "reconcile: 0 of 2 people changed",
    ]);
    // The sign-off asks for this too: who can still sign in on staging, as a count.
    expect((await cli(["reconcile", "--sign-ins"], { stdin: w.list })).lines).toEqual([
      "sign-ins: 0 of 2 still open on staging",
      "reconcile: 0 of 2 people changed",
    ]);
    // Again: nothing left to block.
    expect((await w.run(["--commit", "--operator", "zoe"])).lines.at(-1)).toBe(
      "close-sign-in: blocked 0 of 2, still open 0, accepted 0",
    );
  });

  it("the run's own record comes first: when it can't be written, nobody is blocked", async () => {
    const w = await world();
    await db().execute(sql`REVOKE INSERT ON audit_logs FROM moz_worker`);
    try {
      expect((await w.run(["--commit", "--operator", "zoe"])).code).toBe(1);
    } finally {
      await db().execute(sql`GRANT INSERT ON audit_logs TO moz_worker`);
    }
    expect(await w.blockedAt(w.member.id)).toBeNull();
    // A dry run leaves none.
    await w.run([]);
    expect(
      await db()
        .select({ id: auditLogs.id })
        .from(auditLogs)
        .where(sql`${auditLogs.meta} ->> 'adminId' = ${w.admin.id}`),
    ).toEqual([]);
  });

  it("someone an admin blocked for another reason stays that way, and reconcile still names them", async () => {
    const w = await world();
    const scope = mintAdminScope({ userId: w.admin.id, role: "support" });
    await blockCustomer(scope, {
      userId: w.member.id,
      reason: "Abusive messages to staff.",
      ip: "",
    });
    expect((await w.run(["--commit", "--operator", "zoe"])).lines.at(-1)).toBe(
      "close-sign-in: blocked 1 of 2, still open 0, accepted 0",
    );
    expect((await cli(["reconcile"], { stdin: w.list })).lines[0]).toBe(`${w.member.id} block`);
  });

  it("[P6-01] closes the team the list doesn't hold too: a leaver, and whoever joined after the export", async () => {
    const w = await world();
    const [leaver, joined] = [await person("leaver"), await person("joined")];
    await makeStaff(w.shop.id, leaver.id, "staff", { active: false });
    await makeStaff(w.shop.id, joined.id, "staff");
    const signIns = ["reconcile", "--sign-ins"];
    expect((await cli(signIns, { stdin: w.list })).lines[0]).toBe(
      "sign-ins: 4 of 4 still open on staging",
    );
    expect(await w.run(["--commit", "--operator", "zoe"])).toMatchObject({
      code: 0,
      lines: ["close-sign-in: blocked 4 of 4, still open 0, accepted 0"],
    });
    for (const p of [leaver, joined]) expect(await w.blockedAt(p.id)).not.toBeNull();
    expect((await cli(signIns, { stdin: w.list })).lines[0]).toBe(
      "sign-ins: 0 of 4 still open on staging",
    );
  });

  it("[P6-01] someone off the list who is a customer of another shop stays open; one who left it is closed", async () => {
    const w = await world();
    const elsewhere = await makeShop();
    const [helper, past] = [await person("helper"), await person("past")];
    for (const p of [helper, past]) await makeStaff(w.shop.id, p.id, "staff", { active: false });
    await makeMembership(helper.id, elsewhere.id);
    await makeMembership(past.id, elsewhere.id, { leftAt: new Date() });
    const args = ["--commit", "--operator", "zoe"];
    expect(await w.run(args)).toMatchObject({
      code: 1,
      lines: [
        `${helper.id} still open: other_shop`,
        "close-sign-in: blocked 3 of 4, still open 1, accepted 0",
      ],
    });
    expect(await w.blockedAt(helper.id)).toBeNull();
    expect(await w.blockedAt(past.id)).not.toBeNull();
    expect((await w.run([...args, "--accept", helper.id])).code).toBe(0);
  });

  it("[P6-01] someone who joins a trading shop's team during the run stays open and fails it, accepted or not asked", async () => {
    const w = await world();
    const trading = await makeShop();
    // The start row is written after the first look and before the first block: the join lands right there.
    await db().execute(
      sql.raw(`CREATE FUNCTION test_join() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $f$
      BEGIN
        IF NEW.action = 'shop.move_sign_in_closed' AND NEW.meta ->> 'step' = 'start' THEN
          INSERT INTO public.shop_staff (id, shop_id, user_id, role, active)
            VALUES ('${newId()}', '${trading.id}', '${w.owner.id}', 'staff', true);
        END IF;
        RETURN NULL;
      END $f$`),
    );
    await db().execute(
      sql`CREATE TRIGGER test_join AFTER INSERT ON audit_logs FOR EACH ROW EXECUTE FUNCTION test_join()`,
    );
    try {
      expect(await w.run(["--commit", "--operator", "zoe"])).toMatchObject({
        code: 1,
        lines: [
          `${w.owner.id} still open: other_shop`,
          "close-sign-in: blocked 1 of 2, still open 1, accepted 0",
        ],
      });
    } finally {
      await db().execute(sql`DROP TRIGGER test_join ON audit_logs`);
      await db().execute(sql`DROP FUNCTION test_join()`);
    }
    expect(await w.blockedAt(w.owner.id)).toBeNull();
  });

  it("[P6-01] counts who said no to the move and isn't on a team, and leaves them alone", async () => {
    const w = await movable();
    const admin = await person("admin");
    await makeAdmin(admin.id, "owner");
    const customer = await person("customer");
    await makeMembership(customer.id, w.shop.id);
    const { list } = await commit([w.shop.shopCode], ["--exclude-user", customer.id]);
    const ran = await cli(["close-sign-in", "--admin", admin.id, "--commit", "--operator", "zoe"], {
      stdin: list,
    });
    expect(ran).toMatchObject({
      code: 0,
      lines: [
        "said no to the move, not on a team: 1, left as they are",
        "close-sign-in: blocked 2 of 2, still open 0, accepted 0",
      ],
    });
  });

  it("[P6-01] leaves an objector, someone at another shop and an admin open until a human accepts each by id", async () => {
    const w = await movable();
    const admin = await person("admin");
    await makeAdmin(admin.id, "owner");
    const [objector, elsewhere, colleague] = [
      await person("objector"),
      await person("elsewhere"),
      await person("colleague"),
    ];
    for (const p of [objector, elsewhere, colleague]) await makeStaff(w.shop.id, p.id, "staff");
    const { list, code } = await commit([w.shop.shopCode], ["--exclude-user", objector.id]);
    expect(code).toBe(0);
    await makeStaff((await makeShop()).id, elsewhere.id, "staff");
    await makeAdmin(colleague.id, "support");
    const run = (...extra: string[]) =>
      cli(["close-sign-in", "--admin", admin.id, "--commit", "--operator", "zoe", ...extra], {
        stdin: list,
      });
    const before = await total();

    // A closable account can't be kept open this way, nor can a stranger's id pass: nothing is written.
    for (const id of [w.owner.id, w.member.id, newId()]) {
      const refused = await run("--accept", `${objector.id},${id}`);
      expect(refused.code).toBe(2);
      expect(refused.lines[0]).toContain(id);
      expect(refused.lines.join()).not.toContain(objector.id);
    }
    expect(await total()).toBe(before);

    const open = [
      `${objector.id} still open: excluded`,
      `${elsewhere.id} still open: other_shop`,
      `${colleague.id} still open: admin`,
    ];
    const first = await run();
    expect(first.code).toBe(1);
    expect(first.lines.slice(0, -1).sort()).toEqual([...open].sort());
    expect(first.lines.at(-1)).toBe("close-sign-in: blocked 2 of 5, still open 3, accepted 0");

    expect((await run("--accept", `${objector.id},${elsewhere.id}`)).code).toBe(1);
    const all = await run("--accept", [objector, elsewhere, colleague].map((p) => p.id).join());
    expect(all.code).toBe(0);
    expect(all.lines.slice(0, -1).sort()).toEqual(open.map((l) => `${l}, accepted`).sort());
    for (const p of [objector, elsewhere, colleague]) {
      const [row] = await db().select().from(users).where(eq(users.id, p.id));
      expect(row?.blockedAt).toBeNull();
    }
    const [last] = await db()
      .select()
      .from(auditLogs)
      .where(
        sql`${auditLogs.action} = 'shop.move_sign_in_closed' AND ${auditLogs.meta} ->> 'adminId' = ${admin.id}`,
      )
      .orderBy(sql`${auditLogs.at} DESC`)
      .limit(1);
    const { accepted } = last?.meta as { accepted: { id: string; state: string }[] };
    expect([...accepted].sort((a, b) => a.state.localeCompare(b.state))).toEqual([
      { id: colleague.id, state: "admin" },
      { id: objector.id, state: "excluded" },
      { id: elsewhere.id, state: "other_shop" },
    ]);
  });

  it("refuses production, an unknown admin, a moderator, a removed admin and the break-glass account", async () => {
    const w = await world();
    const refusedAs = async (id: string) => {
      const ran = await cli(["close-sign-in", "--admin", id, "--commit", "--operator", "zoe"], {
        stdin: w.list,
      });
      expect(ran).toMatchObject({ code: 2 });
    };
    expect((await w.run(["--commit", "--operator", "zoe"], { appEnv: "production" })).code).toBe(2);
    await refusedAs(newId());
    await refusedAs(w.member.id);
    const [moderator, removed, glass] = [
      await person("mod"),
      await person("ex"),
      await person("glass"),
    ];
    await makeAdmin(moderator.id, "moderator");
    await makeAdmin(removed.id, "support", { active: false });
    await makeAdmin(glass.id, "owner", { breakGlass: true }, { passkey: false });
    for (const p of [moderator, removed, glass]) await refusedAs(p.id);
    expect(await w.blockedAt(w.member.id)).toBeNull();
  });
});

describe("[P6-01] the worker's rights are what the tool relies on", () => {
  it("moz_worker can't write a block itself: only the admin's definer can", async () => {
    const { member } = await movable();
    await expect(
      transaction(TEST, (tx) =>
        tx
          .insert(accountBlocks)
          .values({ userId: member.id, blockedBy: member.id, reason: "x".repeat(12) }),
      ),
    ).rejects.toThrow();
  });
});
