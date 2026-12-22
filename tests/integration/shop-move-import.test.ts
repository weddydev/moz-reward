import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { eq, getTableName, type SQL, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { newId } from "@/lib/id";
import { generateReferralCode } from "@/lib/referrals";
import { acceptStaffInvite } from "@/server/auth/staff-invite";
import { mintAdminScope, mintShopScope, systemScope } from "@/server/authz/scope";
import { closeDbPools, testOwnerDb as db } from "@/server/db/client";
import * as schema from "@/server/db/schema";
import { sendShopActivated } from "@/server/jobs/billing-mail";
import { transaction } from "@/server/repos/_base";
import { readMoveSource } from "@/server/repos/shop-move";
import { type Keyring, openField, parseKeyring } from "@/server/security/field-crypto";
import { profilePhoneContext, setFieldKeyringForTests } from "@/server/security/field-keys";
import { resendOwnerInvite } from "@/server/services/applications";
import { phoneBlindIndexWith } from "@/server/services/phone";
import {
  type ArchiveEntry,
  type ArchiveHeader,
  openArchive,
  sealArchive,
} from "@/server/shop-move/archive";
import { importShops } from "@/server/shop-move/import";
import {
  INSERT_ORDER,
  MOVE_PLAN,
  type MovedKey,
  type MoveRule,
  snake,
} from "@/server/shop-move/plan";
import type { Row } from "@/server/shop-move/transform";
import { setCustomerPhone } from "@/server/testing/factories";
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
  setShopPlan,
} from "../fixtures/factories";
import { makeApplication } from "../support/billing";
import { latestEmailTo } from "../support/mailpit";
import {
  DROP_ROLE_SQL,
  everything,
  openProduction,
  ownDatabase,
  type Production,
  roleExists,
  ROLE_SQL,
  runAsSuperuser,
  serverLog,
  withImportRole,
  withRoleLock,
} from "../support/shop-move";

/**
 * fu-B-p601tool step D (docs/plans/fu-B-p601tool.md §2, §4–§7, §11): the importer, between two databases with
 * different keys. The worker's own database plays staging, its clone production. Every line printed is scanned for the
 * people's details. Generated people only.
 */
const KEY = randomBytes(32);
const TEST = systemScope("shop-move import test");
const PRODUCTION_KEYS: Keyring = parseKeyring({ key: Buffer.alloc(32, 77).toString("base64") });
const PRODUCTION_INDEX = Buffer.alloc(32, 78);
const HOUR = 3_600_000;
const LAUNCH = new Date(Date.now() + 24 * HOUR).toISOString();

let dir = "";
let production: Production;
beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "shop-import-"));
  await closeDbPools();
  production = await openProduction();
}, 60_000);
afterAll(async () => {
  await production.close();
  await rm(dir, { recursive: true, force: true });
});
afterEach(() => {
  setFieldKeyringForTests(undefined);
});

// ── Staging's side ────────────────────────────────────────────────────────────────────────────────────────────
const force = (...statements: SQL[]): Promise<void> =>
  db().transaction(async (tx) => {
    await tx.execute(sql`SET LOCAL session_replication_role = replica`);
    for (const s of statements) await tx.execute(s);
  });
const SECRETS = new Set<string>();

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
  return { ...user, name, memberId: profile.memberId, phone: phone ?? null };
}
const suspend = (shopId: string): Promise<void> =>
  force(
    sql`UPDATE shops SET status = 'suspended' WHERE id = ${shopId}`,
    sql`INSERT INTO shop_suspensions (id, shop_id, suspended_at, suspended_by, reason)
        VALUES (${newId()}, ${shopId}, now() - interval '1 hour', ${newId()}, 'Suspended for the move.')`,
  );

/** A UK shop, its owner and one member with one approved visit; suspended, ready to move. */
async function movable(
  opts: { trading?: boolean; member?: Awaited<ReturnType<typeof person>> } = {},
) {
  const shop = await makeShop({
    addressLine1: "1 High Street",
    town: "Camden",
    postcode: "NW1 7JR",
    phone: "+442079460958",
    socialLinks: { instagram: "https://www.instagram.com/brewandbloom" },
    quickPicks: [{ label: "Flat white", pricePence: 380 }],
  });
  const owner = await person("owner");
  await makeStaff(shop.id, owner.id, "owner");
  await makeProgramme(shop.id, 1_000);
  await setShopPlan(shop.id, { type: "lifetime" });
  const application = await makeApplication({
    email: owner.email,
    payload: { phone: "+447911123459" },
  });
  await force(sql`UPDATE applications SET status = 'approved', shop_id = ${shop.id}, reviewed_at = now()
    WHERE id = ${application.id}`);
  const member = opts.member ?? (await person("member", "+447911123456"));
  const membership = await makeMembership(member.id, shop.id);
  await approvedVisit(membership, { amountPence: 450, items: ["Flat white"] });
  if (!opts.trading) await suspend(shop.id);
  return { shop, owner, member, membership, applicationId: application.id };
}

async function* bytes(...parts: Buffer[]): AsyncGenerator<Buffer> {
  // Cut at odd places, as a pipe does: the key and the archive share the first chunks.
  const all = Buffer.concat(parts);
  for (let at = 0; at < all.length; at += 7_001)
    yield await Promise.resolve(all.subarray(at, at + 7_001));
}

type Ran = { code: number; lines: string[]; out: Buffer };
async function cli(
  argv: string[],
  over: { stdin?: Buffer; appEnv?: string; maintenance?: string } = {},
): Promise<Ran> {
  const lines: string[] = [];
  const chunks: Buffer[] = [];
  const code = await shopMoveMain(
    argv,
    { appEnv: over.appEnv ?? "test", release: undefined, maintenance: over.maintenance },
    {
      line: (text) => lines.push(text),
      stdin: bytes(over.stdin ?? Buffer.alloc(0)),
      stdout: (chunk) => {
        chunks.push(Buffer.from(chunk));
        return Promise.resolve();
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

async function exported(codes: string[], extra: string[] = []): Promise<Buffer> {
  const ran = await cli(
    ["export", "--shops", codes.join(","), ...extra, "--commit", "--list", path.join(dir, newId())],
    { stdin: KEY },
  );
  expect(ran.lines.join("\n")).toContain("export: archive written");
  return ran.out;
}

/** The same archive with something changed inside, sealed again with the right key: a forged one. */
async function resealed(
  file: Buffer,
  change: {
    rows?: Partial<Record<MovedKey, (row: Row) => Row | readonly Row[]>>;
    header?: Partial<ArchiveHeader>;
    more?: ArchiveEntry[];
    /** Rows of a table the archive has none of, at their place in the order. */
    add?: { table: MovedKey; rows: Row[] };
  },
): Promise<Buffer> {
  const schemaHash = await readMoveSource(TEST, async (s) => (await s.database()).schema);
  const entries: ArchiveEntry[] = [];
  let header: ArchiveHeader | undefined;
  for await (const e of openArchive(KEY, bytes(file), {
    environment: "test",
    systemId: "1",
    databaseOid: "1",
    release: "local",
    schema: schemaHash,
    now: new Date(),
  })) {
    if (e.kind === "header") header = e.header;
    else if (e.kind === "photo") entries.push(e);
    else if (e.kind === "rows")
      entries.push({
        ...e,
        rows: e.rows.flatMap((r): readonly Row[] => [change.rows?.[e.table]?.(r) ?? r].flat()),
      });
  }
  if (!header) throw new Error("no header");
  if (change.add) {
    const { table } = change.add;
    const at = entries.findIndex(
      (e) => e.kind === "photo" || INSERT_ORDER.indexOf(e.table) > INSERT_ORDER.indexOf(table),
    );
    entries.splice(at < 0 ? entries.length : at, 0, { kind: "rows", ...change.add });
  }
  const chunks: Buffer[] = [];
  await sealArchive(
    KEY,
    { ...header, ...change.header },
    [...entries, ...(change.more ?? [])],
    (c) => {
      chunks.push(c);
    },
  );
  return Buffer.concat(chunks);
}

// ── Production's side ─────────────────────────────────────────────────────────────────────────────────────────
const bare = (file: Buffer, argv: string[] = [], launch = LAUNCH): Promise<Ran> =>
  production.use(() =>
    cli(["import", "--launch-at", launch, ...argv], { stdin: Buffer.concat([KEY, file]) }),
  );
const run = (file: Buffer, argv: string[] = [], launch = LAUNCH): Promise<Ran> =>
  withImportRole(production.name, () => bare(file, argv, launch));
const digestOf = (ran: Ran): string =>
  ran.lines.find((l) => l.startsWith("expect "))?.slice("expect ".length) ?? "";
/** A dry run, then the real import with its digest, as the host script does. */
async function moved(file: Buffer): Promise<Ran> {
  const dry = await run(file);
  expect(dry.lines.join("\n")).toContain("dry run, nothing written");
  const real = await run(file, ["--commit", "--expect", digestOf(dry)]);
  expect(real.lines.join("\n")).toContain("import: done");
  expect(real.code).toBe(0);
  return real;
}
/** The import is refused: nothing changed anywhere, no role left; returns what it said. */
async function refused(file: Buffer, argv: string[] = [], launch = LAUNCH): Promise<string> {
  const before = await everything(production.owner);
  const ran = await run(file, argv, launch);
  expect(ran.lines.join("\n")).not.toContain("import: d");
  expect(ran.code).toBe(1);
  expect(await everything(production.owner)).toEqual(before);
  expect(await roleExists()).toBe(false);
  return ran.lines.join("\n");
}
const rowsOf = async (d: typeof production.owner, q: SQL): Promise<Record<string, unknown>[]> => [
  ...(await d.execute(q)),
];
const one = async (q: SQL): Promise<Record<string, unknown>> =>
  (await rowsOf(production.owner, q))[0] ?? {};

/** The copied columns of one table's rows for these shops or people, as text in UTC, from one database. */
async function copiedRows(
  d: typeof production.owner,
  table: MovedKey,
  shops: string[],
  people: string[],
) {
  const rule: MoveRule = MOVE_PLAN[table];
  const columns = Object.entries(rule.columns).flatMap(([c, cell]) =>
    cell.copy ? [snake(c)] : [],
  );
  const by = (() => {
    if (table === "users") return sql`t.id = ANY(${sql.param(people)}::uuid[])`;
    if (table === "shops") return sql`t.id = ANY(${sql.param(shops)}::uuid[])`;
    if ("shopId" in rule.columns) return sql`t.shop_id = ANY(${sql.param(shops)}::uuid[])`;
    if ("membershipId" in rule.columns)
      return sql`t.membership_id IN (SELECT id FROM memberships WHERE shop_id = ANY(${sql.param(shops)}::uuid[]))`;
    return sql`t.user_id = ANY(${sql.param(people)}::uuid[])`;
  })();
  const list = sql.join(
    columns.map((c) => sql`t.${sql.identifier(c)}::text`),
    sql`, `,
  );
  return (
    await rowsOf(
      d,
      sql`SELECT jsonb_build_array(${list})::text AS row
      FROM ${sql.identifier(snake(table))} t WHERE ${by} ORDER BY 1`,
    )
  ).map((r) => r["row"]);
}

describe("[P6-01] import: a whole shop arrives", () => {
  it("dry run changes nothing; the import brings every copied value, other keys, no access, and a second one changes nothing", async () => {
    const w = await movable({ trading: true });
    const [refuser, fan, leaver] = [
      await person("refuser"),
      await person("fan"),
      await person("leaver"),
    ];
    const m2 = await makeMembership(refuser.id, w.shop.id, { marketingOptIn: false });
    const m3 = await makeMembership(fan.id, w.shop.id, { marketingOptIn: true });
    await makeMembership(leaver.id, w.shop.id, { leftAt: new Date(), muted: true });
    const former = await person("former");
    await makeStaff(w.shop.id, former.id, "staff");
    await db().insert(schema.ageRefusals).values({ userId: fan.id });
    // Ten visits of 100 gold fill an ingot: a milestone and a main reward, one of them then redeemed.
    for (let i = 0; i < 10; i++) await approvedVisit(m2, { amountPence: 100 + i });
    await approvedVisit(m3, { amountPence: 999, items: ["Tea", "Naïve cake"] });
    const [open, used] = await db()
      .select()
      .from(schema.rewards)
      .where(eq(schema.rewards.membershipId, m2.id))
      .orderBy(schema.rewards.id);
    if (!open || !used) throw new Error("the fixture earned no rewards");
    const codeHash = "ab".repeat(32);
    await force(
      sql`INSERT INTO notification_preferences (user_id, offers) VALUES (${refuser.id}, false)`,
      sql`UPDATE shop_staff SET active = false WHERE user_id = ${former.id}`,
      sql`UPDATE rewards SET redeemed_at = now() WHERE id = ${used.id}`,
      sql`INSERT INTO redemption_codes (id, shop_id, membership_id, reward_id, status, code_hash, expires_at,
            confirmed_by, confirmed_at, confirm_tx_id)
          VALUES (${newId()}, ${w.shop.id}, ${m2.id}, ${used.id}, 'confirmed', ${codeHash}, now() + interval '15 minutes', ${w.owner.id}, now(), 42)`,
      sql`INSERT INTO ledger_entries (id, membership_id, shop_id, type, points, program_version, idempotency_key, ref)
          VALUES (${newId()}, ${m2.id}, ${w.shop.id}, 'redeem', 0, 1, ${newId()}, ${JSON.stringify({ rewardId: used.id })}::jsonb)`,
      sql`INSERT INTO shop_hours (id, shop_id, weekday, opens, closes) VALUES (${newId()}, ${w.shop.id}, 1, '09:00', '17:30')`,
      sql`INSERT INTO shop_closures (id, shop_id, date, note) VALUES (${newId()}, ${w.shop.id}, '2026-12-25', 'Christmas')`,
      sql`INSERT INTO referral_codes (id, shop_id, membership_id, code) VALUES (${newId()}, ${w.shop.id}, ${m2.id}, ${generateReferralCode()})`,
      sql`INSERT INTO offers (id, shop_id, kind, status, title, description)
          VALUES (${newId()}, ${w.shop.id}, 'shop', 'draft', 'Free cookie', 'Any hot drink.')`,
    );
    await suspend(w.shop.id);
    const people = [w.owner, w.member, refuser, fan, leaver, former].map((p) => p.id);

    const file = await exported([w.shop.shopCode]);
    const before = await everything(production.owner);
    const dry = await run(file);
    expect(dry).toMatchObject({ code: 0 });
    expect(dry.lines).toEqual(
      expect.arrayContaining(["users 6", "receipts 12", "shopReceiptCounters 1"]),
    );
    expect(await everything(production.owner)).toEqual(before);

    setFieldKeyringForTests(undefined);
    const wrongDigest = await run(file, ["--commit", "--expect", "0".repeat(64)]);
    expect(wrongDigest.code).toBe(1);
    expect(await everything(production.owner)).toEqual(before);

    // Production's own keys: straight through the service, which the CLI gives the environment's.
    await withImportRole(production.name, () =>
      production.use(() =>
        importShops(TEST, {
          runKey: Buffer.from(KEY),
          archive: bytes(file),
          environment: "test",
          release: "local",
          keyring: PRODUCTION_KEYS,
          blindIndexKey: PRODUCTION_INDEX,
          launchAt: new Date(LAUNCH),
          commit: { expect: digestOf(dry) },
        }),
      ),
    );

    for (const table of INSERT_ORDER.filter((t): t is MovedKey => MOVE_PLAN[t].how === "move")) {
      const source = await copiedRows(db(), table, [w.shop.id], people);
      expect(await copiedRows(production.owner, table, [w.shop.id], people), table).toEqual(source);
    }
    // Rewards: the open one keeps the time its shop was suspended, to the microsecond; the redeemed one doesn't move.
    const expiry = (id: string) => sql`SELECT expires_at::text AS at FROM rewards WHERE id = ${id}`;
    const [should] = await rowsOf(
      db(),
      sql`SELECT (r.expires_at + (${LAUNCH}::timestamptz - s.suspended_at))::text AS at
          FROM rewards r JOIN shop_suspensions s ON s.shop_id = r.shop_id WHERE r.id = ${open.id}`,
    );
    expect(await one(expiry(open.id))).toEqual(should);
    expect(await one(expiry(used.id))).toEqual((await rowsOf(db(), expiry(used.id)))[0]);

    // The phone: production's key opens it, production's index finds it, nothing of staging's is left.
    const phone = await one(
      sql`SELECT phone_enc, phone_key_id, phone_hash FROM customer_profiles WHERE user_id = ${w.member.id}`,
    );
    expect(
      openField(
        PRODUCTION_KEYS,
        { keyId: String(phone["phone_key_id"]), ciphertext: String(phone["phone_enc"]) },
        profilePhoneContext(w.member.id),
      ),
    ).toBe(w.member.phone);
    expect(phone["phone_hash"]).toBe(phoneBlindIndexWith(PRODUCTION_INDEX, w.member.phone ?? ""));
    const everywhere = [...(await everything(production.owner)).values()].flat().join("\n");
    const [theirs] = await rowsOf(
      db(),
      sql`SELECT phone_enc, phone_key_id, phone_hash FROM customer_profiles WHERE user_id = ${w.member.id}`,
    );
    for (const secret of [...Object.values(theirs ?? {}), codeHash, w.member.phone])
      expect(everywhere).not.toContain(String(secret));

    // Nobody has access, a birthday or a yes; every no is still a no, with its own record.
    const [state] = await rowsOf(
      production.owner,
      sql`SELECT (SELECT count(*) FROM shop_staff WHERE active OR can_reveal_phone OR can_manage_offers)::int AS access,
        (SELECT count(*) FROM customer_profiles WHERE birthday_day IS NOT NULL)::int AS birthdays,
        (SELECT count(*) FROM memberships WHERE marketing_opt_in)::int AS yes,
        (SELECT string_agg(c.wording_version || c.opted_in, ',') FROM marketing_consents c WHERE c.membership_id = ${m2.id}) AS no,
        (SELECT string_agg(k.category || k.enabled, ',') FROM notification_category_consents k WHERE k.user_id = ${refuser.id}) AS off,
        (SELECT status::text FROM shops WHERE id = ${w.shop.id}) AS status,
        (SELECT last_number FROM shop_receipt_counters WHERE shop_id = ${w.shop.id}) AS receipts,
        (SELECT string_agg(email, ',') FROM staff_invites WHERE shop_id = ${w.shop.id}) = ${w.owner.email} AS invited,
        (SELECT count(*) FROM accounts)::int + (SELECT count(*) FROM sessions)::int AS credentials`,
    );
    expect(state).toEqual({
      access: 0,
      birthdays: 0,
      yes: 0,
      no: "shop-import-1false",
      off: "offersfalse",
      status: "active",
      receipts: 12,
      invited: true,
      credentials: 0,
    });
    const audit = await rowsOf(
      production.owner,
      sql`SELECT actor_id, actor_role, entity, meta FROM audit_logs WHERE action = 'shop.import' AND entity_id = ${w.shop.id}`,
    );
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({
      actor_id: null,
      actor_role: "system",
      entity: "shop",
      meta: { shops: 1, people: 6, excluded: 0, launchAt: LAUNCH },
    });
    expect((audit[0]?.["meta"] as { archiveHash: string }).archiveHash).toMatch(/^[0-9a-f]{64}$/);

    // A replayed archive changes nothing, as a dry run or for real.
    const after = await everything(production.owner);
    for (const argv of [[], ["--commit", "--expect", digestOf(dry)]]) {
      const again = await run(file, argv);
      expect(again).toMatchObject({ code: 0 });
      expect(again.lines.join("\n")).toContain("already imported");
    }
    expect(await everything(production.owner)).toEqual(after);
  }, 60_000);

  it("the ledger's transaction id is the import's own, so no later action rides on an imported row; guards still hold", async () => {
    const w = await movable();
    await moved(await exported([w.shop.shopCode]));
    const [source] = await rowsOf(
      db(),
      sql`SELECT tx_id::text AS tx FROM ledger_entries WHERE membership_id = ${w.membership.id}`,
    );
    const imported = await rowsOf(
      production.owner,
      sql`SELECT tx_id::text AS tx, xmin::text AS xmin, (SELECT xmin::text FROM memberships WHERE id = ${w.membership.id}) AS whole
          FROM ledger_entries WHERE membership_id = ${w.membership.id}`,
    );
    expect(imported).toHaveLength(1);
    expect(imported[0]?.["tx"]).toBe(imported[0]?.["xmin"]);
    expect(imported[0]?.["xmin"]).toBe(imported[0]?.["whole"]);
    expect(imported[0]?.["tx"]).not.toBe(source?.["tx"]);

    await production.use(async () => {
      // The owner after accepting the invite.
      await production.owner.execute(
        sql`UPDATE shop_staff SET active = true WHERE shop_id = ${w.shop.id}`,
      );
      const scope = mintShopScope({ userId: w.owner.id, shopId: w.shop.id, role: "owner" });
      const code = (statement: SQL, as: Parameters<typeof transaction>[0]) =>
        transaction(as, (tx) => tx.execute(statement)).then(
          () => "allowed",
          (e: unknown) => (e as { cause?: { code?: string } }).cause?.code,
        );
      expect(
        await code(
          sql`UPDATE memberships SET progress_gold = progress_gold + 1 WHERE id = ${w.membership.id}`,
          scope,
        ),
      ).toBe("42501");
      expect(
        await code(sql`DELETE FROM ledger_entries WHERE membership_id = ${w.membership.id}`, TEST),
      ).not.toBe("allowed");
      expect(
        await code(
          sql`UPDATE ledger_entries SET points = 1 WHERE membership_id = ${w.membership.id}`,
          TEST,
        ),
      ).not.toBe("allowed");
      await expect(
        production.owner.execute(
          sql`DELETE FROM ledger_entries WHERE membership_id = ${w.membership.id}`,
        ),
      ).rejects.toThrow();
      // The shop goes on where it stopped: the next receipt is number 2.
      await approvedVisit(w.membership, { amountPence: 300 });
    });
    expect(
      await one(
        sql`SELECT string_agg(number::text, ',' ORDER BY number) AS numbers FROM receipts WHERE shop_id = ${w.shop.id}`,
      ),
    ).toEqual({ numbers: "1,2" });
  }, 60_000);

  it("the owner gets in only through the re-sent invite; the invite goes to the longest-serving owner who was active", async () => {
    const w = await movable({ trading: true });
    const [older, oldest] = [await person("older"), await person("oldest")];
    for (const p of [older, oldest]) await makeStaff(w.shop.id, p.id, "owner");
    await force(
      sql`UPDATE shop_staff SET created_at = now() - interval '2 years' WHERE user_id = ${older.id}`,
      sql`UPDATE shop_staff SET created_at = now() - interval '3 years', active = false WHERE user_id = ${oldest.id}`,
    );
    await suspend(w.shop.id);
    await moved(await exported([w.shop.shopCode]));
    const invite = await one(
      sql`SELECT id, email, token_hash, invited_by FROM staff_invites WHERE shop_id = ${w.shop.id}`,
    );
    expect(invite).toMatchObject({ email: older.email, invited_by: null });
    expect(invite["token_hash"]).toMatch(/^[A-Za-z0-9_-]{43}$/);

    await production.use(async () => {
      const adminUser = await makeUser({ password: null });
      await makeAdmin(adminUser.id, "support");
      const admin = mintAdminScope({ userId: adminUser.id, role: "support" });
      expect(
        await resendOwnerInvite(admin, { applicationId: w.applicationId, ip: "local" }),
      ).toEqual({ queued: true });
      expect(await sendShopActivated(admin, String(invite["id"]))).toBe("sent");
      const token =
        /token=([A-Za-z0-9_-]{43})/.exec((await latestEmailTo(older.email)).text)?.[1] ?? "";
      await production.owner.insert(schema.twoFactors).values({
        userId: older.id,
        secret: "unused-in-this-test",
        backupCodes: "unused",
        verified: true,
      });
      await production.owner
        .update(schema.users)
        .set({ twoFactorEnabled: true })
        .where(eq(schema.users.id, older.id));
      await acceptStaffInvite({
        token,
        session: {
          user: { id: older.id, email: older.email, name: older.name, twoFactorEnabled: true },
          session: { id: newId(), createdAt: new Date(), mfaVerified: true },
        } as unknown as Parameters<typeof acceptStaffInvite>[0]["session"],
        ip: "local",
      });
    });
    const active = await rowsOf(
      production.owner,
      sql`SELECT user_id, role::text AS role FROM shop_staff WHERE shop_id = ${w.shop.id} AND active`,
    );
    expect(active).toEqual([{ user_id: older.id, role: "owner" }]);
  }, 60_000);

  it("someone left out arrives as a former member, in no table by name, and points still add up", async () => {
    const w = await movable({ trading: true });
    const objector = await person("objector", "+447911123457");
    const m = await makeMembership(objector.id, w.shop.id, { marketingOptIn: false });
    await approvedVisit(m);
    await suspend(w.shop.id);
    await moved(await exported([w.shop.shopCode], ["--exclude-user", objector.id]));
    const everywhere = [...(await everything(production.owner)).values()].flat().join("\n");
    for (const secret of [objector.name, objector.email, objector.phone])
      expect(everywhere).not.toContain(String(secret));
    expect(
      await one(sql`SELECT u.name, u.erased_at IS NOT NULL AS erased, m.marketing_opt_in, m.progress_gold,
          (SELECT count(*) FROM marketing_consents c WHERE c.membership_id = m.id)::int AS consents
        FROM users u JOIN memberships m ON m.user_id = u.id WHERE u.id = ${objector.id}`),
    ).toEqual({
      name: "Former member",
      erased: true,
      marketing_opt_in: null,
      progress_gold: 100,
      consents: 0,
    });
  }, 60_000);

  it("a person already moved with another shop keeps production's row; one erased there isn't brought back", async () => {
    const [both, gone] = [await person("both", "+447911123458"), await person("gone")];
    const first = await movable({ trading: true, member: both });
    await makeMembership(gone.id, first.shop.id);
    await suspend(first.shop.id);
    const second = await movable({ trading: true, member: both });
    await makeMembership(gone.id, second.shop.id, { marketingOptIn: false });
    await suspend(second.shop.id);
    await moved(await exported([first.shop.shopCode]));
    const erased = `erased+${gone.id}@erased.invalid`;
    await production.owner.execute(
      sql`UPDATE users SET name = 'Changed since' WHERE id = ${both.id}`,
    );
    await production.owner.execute(
      sql`UPDATE users SET name = 'Former member', email = ${erased}, erased_at = now() WHERE id = ${gone.id}`,
    );
    // Left out now, while production has them by name: their history would join that account.
    const without = await exported([second.shop.shopCode], ["--exclude-user", both.id]);
    expect(await refused(without)).toContain(`${both.id} left out`);
    const file = await exported([second.shop.shopCode]);
    const ran = await moved(file);
    expect(ran.lines).toEqual(expect.arrayContaining(["people 2, already there 1"]));
    expect(await one(sql`SELECT name FROM users WHERE id = ${both.id}`)).toEqual({
      name: "Changed since",
    });
    expect(
      await one(sql`SELECT u.name, u.email = ${erased} AS erased, m.marketing_opt_in FROM users u
        JOIN memberships m ON m.user_id = u.id WHERE u.id = ${gone.id} AND m.shop_id = ${second.shop.id}`),
    ).toEqual({ name: "Former member", erased: true, marketing_opt_in: null });

    // The first and a new one together: refused rather than half used.
    const third = await movable();
    const said = await refused(await exported([first.shop.shopCode, third.shop.shopCode]));
    expect(said).toContain(`${first.shop.shopCode} already imported`);
  }, 60_000);
});

describe("[P6-01] import: refused, with nothing written", () => {
  let w: Awaited<ReturnType<typeof movable>>;
  let file: Buffer;
  beforeAll(async () => {
    w = await movable();
    file = await exported([w.shop.shopCode]);
  });

  it("what is already on production under another id: an email, slug, shop code, member ID or referral code", async () => {
    const own = production.owner;
    const cases: { put: () => Promise<{ undo: SQL }>; says: string; id: string }[] = [
      {
        id: w.member.id,
        says: "email",
        put: async () => {
          const u = await production.use(() => makeUser({ email: w.member.email, password: null }));
          return { undo: sql`DELETE FROM users WHERE id = ${u.id}` };
        },
      },
      {
        id: w.shop.shopCode,
        says: "shop code",
        put: async () => {
          const s = await production.use(() => makeShop({ shopCode: w.shop.shopCode }));
          return { undo: sql`DELETE FROM shops WHERE id = ${s.id}` };
        },
      },
      {
        id: w.shop.shopCode,
        says: "web address",
        put: async () => {
          const s = await production.use(() => makeShop({ slug: w.shop.slug }));
          return { undo: sql`DELETE FROM shops WHERE id = ${s.id}` };
        },
      },
      {
        id: w.member.id,
        says: "member ID",
        put: async () => {
          const u = await production.use(async () => {
            const made = await makeUser({ password: null });
            await makeCustomerProfile(made.id, { memberId: w.member.memberId });
            return made;
          });
          return { undo: sql`DELETE FROM users WHERE id = ${u.id}` };
        },
      },
      {
        id: w.member.id,
        says: "different email",
        put: async () => {
          await production.owner.insert(schema.users).values({
            id: w.member.id,
            name: "Someone",
            email: `${newId()}@people.invalid`,
          });
          return { undo: sql`DELETE FROM users WHERE id = ${w.member.id}` };
        },
      },
      {
        id: w.shop.shopCode,
        says: "without an import",
        put: async () => {
          await production.use(() => makeShop({ id: w.shop.id }));
          return { undo: sql`DELETE FROM shops WHERE id = ${w.shop.id}` };
        },
      },
    ];
    for (const { put, says, id } of cases) {
      const { undo } = await put();
      const said = await refused(file);
      expect(said).toContain(says);
      expect(said).toContain(id);
      await own.execute(undo);
    }
    const code = generateReferralCode();
    const withCode = await resealed(file, {
      add: {
        table: "referralCodes",
        rows: [
          {
            id: newId(),
            shopId: w.shop.id,
            membershipId: w.membership.id,
            code,
            createdAt: "2026-12-01 10:00:00+00",
          },
        ],
      },
    });
    const other = await production.use(async () => {
      const shop = await makeShop();
      const m = await makeMembership((await makeUser({ password: null })).id, shop.id);
      await own.execute(
        sql`INSERT INTO referral_codes (id, shop_id, membership_id, code) VALUES (${newId()}, ${shop.id}, ${m.id}, ${code})`,
      );
      return shop;
    });
    expect(await refused(withCode)).toContain("referral code");
    await own.execute(sql`DELETE FROM shops WHERE id = ${other.id}`);
  }, 90_000);

  it("a forged archive: another country, a seeded or load-test shop or person, no active owner, no or two applications", async () => {
    const cases: [string, Parameters<typeof resealed>[1]][] = [
      ["isn't in the UK", { rows: { shops: (r) => ({ ...r, country: "SA" }) } }],
      ["isn't in the UK", { rows: { applications: (r) => ({ ...r, country: "IN" }) } }],
      ["load-test", { rows: { shops: (r) => ({ ...r, slug: "load-shop-1" }) } }],
      ["no active owner", { rows: { shopStaff: (r) => ({ ...r, active: "false" }) } }],
      ["no active owner", { rows: { shopStaff: () => [] } }],
      ["no approved application", { rows: { applications: () => [] } }],
      [
        "application's address",
        {
          rows: {
            applications: (r) => ({
              ...r,
              email: "other@people.invalid",
              payload: (r["payload"] ?? "").replace(w.owner.email, "other@people.invalid"),
            }),
          },
        },
      ],
      [
        "seeded or load-test person",
        {
          rows: { users: (r) => (r["id"] === w.member.id ? { ...r, email: "x@load.invalid" } : r) },
        },
      ],
    ];
    SECRETS.add("other@people.invalid");
    for (const [says, change] of cases)
      expect(await refused(await resealed(file, change)), says).toContain(says);
  }, 90_000);

  it("a forged archive: rows that point outside it, a person of no shop, photos, or values the app would refuse", async () => {
    const outsider = await production.use(() => makeUser({ password: null }));
    const theirs = await production.use(async () =>
      makeMembership(outsider.id, (await makeShop()).id),
    );
    const only = (id: string, change: Row) => (r: Row) =>
      r["id"] === id ? { ...r, ...change } : r;
    const cases: [string, Parameters<typeof resealed>[1]][] = [
      ["memberships.userId", { rows: { memberships: (r) => ({ ...r, userId: outsider.id }) } }],
      ["shopStaff.userId", { rows: { shopStaff: (r) => ({ ...r, userId: outsider.id }) } }],
      [
        "ledgerEntries.membershipId",
        { rows: { ledgerEntries: (r) => ({ ...r, membershipId: theirs.id }) } },
      ],
      ["memberships.shopId", { rows: { memberships: (r) => ({ ...r, shopId: theirs.shopId }) } }],
      [
        "none of the shops",
        {
          rows: {
            users: (r) =>
              r["id"] === w.member.id
                ? [r, { ...r, id: newId(), email: "extra@people.invalid" }]
                : r,
          },
        },
      ],
      [
        "shops.socialLinks",
        {
          rows: { shops: (r) => ({ ...r, socialLinks: '{"instagram":"https://evil.example/x"}' }) },
        },
      ],
      [
        "shops.socialLinks",
        { rows: { shops: (r) => ({ ...r, socialLinks: '{"website":"javascript:alert(1)"}' }) } },
      ],
      ["shops.description", { rows: { shops: (r) => ({ ...r, description: "x".repeat(501) }) } }],
      ["shops.postcode", { rows: { shops: (r) => ({ ...r, postcode: "110001" }) } }],
      [
        "loyaltyPrograms.mainReward",
        { rows: { loyaltyPrograms: (r) => ({ ...r, mainReward: '{"text":"Free\\u202e tea"}' }) } },
      ],
      [
        "applications.payload",
        {
          rows: {
            applications: (r) => ({
              ...r,
              payload: (r["payload"] ?? "").replace("Ada Lovelace", "www.evil.example"),
            }),
          },
        },
      ],
      [
        "pointRequests.items",
        { rows: { pointRequests: (r) => ({ ...r, items: JSON.stringify(["x".repeat(41)]) }) } },
      ],
      [
        "customerProfiles.fullName",
        { rows: { customerProfiles: (r) => ({ ...r, fullName: "Zo\u202Ee" }) } },
      ],
      [
        "memberships.progressGold",
        { rows: { memberships: only(w.membership.id, { progressGold: "ten" }) } },
      ],
      [
        "memberships.joinedAt",
        { rows: { memberships: only(w.membership.id, { joinedAt: "yesterday" }) } },
      ],
      ["memberships.tier", { rows: { memberships: only(w.membership.id, { tier: "diamond" }) } }],
      ["shops.quickPicks", { rows: { shops: (r) => ({ ...r, quickPicks: "[not json" }) } }],
      ["receipts.number", { rows: { receipts: (r) => ({ ...r, number: "2" }) } }],
    ];
    SECRETS.add("extra@people.invalid");
    for (const [says, change] of cases)
      expect(await refused(await resealed(file, change)), says).toContain(says);
    const photo = Buffer.from("not a photo");
    expect(
      await refused(
        await resealed(file, {
          more: [
            { kind: "photo", key: `public/shops/${w.shop.id}/${newId()}/480.webp`, bytes: photo },
          ],
        }),
      ),
    ).toContain("step E");
    await production.owner.execute(sql`DELETE FROM shops WHERE id = ${theirs.shopId}`);
  }, 120_000);

  it("another release or environment, an old archive, the same database, or an end that is cut or altered", async () => {
    const header = (over: Partial<ArchiveHeader>) => resealed(file, { header: over });
    expect(await refused(await header({ release: "other" }))).toContain("another release");
    expect(await refused(await header({ schema: "0".repeat(64) }))).toContain("other columns");
    expect(
      await refused(await header({ createdAt: new Date(Date.now() - 25 * HOUR).toISOString() })),
    ).toContain("24 hours");
    expect(
      await refused(
        await header({ source: { environment: "staging", systemId: "1", databaseOid: "1" } }),
      ),
    ).toContain("can't go into");
    // Every row has been inserted by the time the end is missed: it still leaves nothing.
    expect(await refused(file.subarray(0, file.length - 1))).toContain("cut short");
    const altered = Buffer.from(file);
    altered.writeUInt8(altered.readUInt8(altered.length - 1) ^ 1, altered.length - 1);
    expect(await refused(altered)).toContain("altered");
    expect(await refused(Buffer.concat([file, Buffer.of(0)]))).toContain("after the last frame");
    const own = await withImportRole(ownDatabase(), () =>
      cli(["import", "--launch-at", LAUNCH], { stdin: Buffer.concat([KEY, file]) }),
    );
    expect(own).toMatchObject({ code: 1 });
    expect(own.lines.join()).toContain("same database");
    const wrongKey = await withImportRole(production.name, () =>
      production.use(() =>
        cli(["import", "--launch-at", LAUNCH], { stdin: Buffer.concat([randomBytes(32), file]) }),
      ),
    );
    expect(wrongKey.lines.join()).toContain("wrong key");
    const noKey = await withImportRole(production.name, () =>
      production.use(() => cli(["import", "--launch-at", LAUNCH], { stdin: KEY.subarray(1) })),
    );
    expect(noKey).toMatchObject({ code: 1 });
  }, 90_000);

  it("--expect names this archive with this launch time: another time, or another archive, is refused", async () => {
    const dry = await run(file);
    const later = new Date(Date.parse(LAUNCH) + 60_000).toISOString();
    expect(await refused(file, ["--commit", "--expect", digestOf(dry)], later)).toContain(
      "--expect",
    );
    expect(
      await refused(await resealed(file, {}), ["--commit", "--expect", digestOf(dry)]),
    ).toContain("--expect");
    // The same moment written another way is the same launch time.
    const london = LAUNCH.replace("Z", "+00:00");
    expect(digestOf(await run(file, [], london))).toBe(digestOf(dry));
    expect(await refused(file, [], new Date(Date.now() - HOUR).toISOString())).toContain("launch");
    expect(await refused(file, [], new Date(Date.now() + 8 * 24 * HOUR).toISOString())).toContain(
      "launch",
    );
  }, 60_000);

  it("one member whose gold doesn't match their ledger: the integrity checks roll everything back", async () => {
    const forged = await resealed(file, {
      rows: { memberships: (r) => ({ ...r, progressGold: "101" }) },
    });
    const said = await refused(forged);
    expect(said).toContain("membership_counters");
    expect(said).toContain(w.membership.id);
    const noEntry = await resealed(file, {
      rows: { ledgerEntries: () => [], memberships: (r) => ({ ...r, progressGold: "0" }) },
    });
    expect(await refused(noEntry)).toContain("approved_without_ledger");
  }, 60_000);

  it("a failure in any table's insert, at any point, leaves no row; every insert runs as the import role, terse", async () => {
    const own = production.owner;
    await own.execute(sql`CREATE FUNCTION import_probe() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'probe % as % %', TG_TABLE_NAME, current_user, current_setting('log_error_verbosity'); END $$`);
    try {
      const written = new Set<string>();
      for (const table of INSERT_ORDER) {
        const name = getTableName(schema[table]);
        await own.execute(
          sql`CREATE TRIGGER import_probe BEFORE INSERT ON ${sql.identifier(name)} FOR EACH ROW EXECUTE FUNCTION import_probe()`,
        );
        const before = await everything(own);
        const ran = await run(file);
        if (ran.code !== 0) {
          written.add(table);
          expect(ran.lines.join("\n")).toMatch(
            new RegExp(`probe ${name}(_[0-9]+)? as moz_shop_import terse`),
          );
        }
        expect(await everything(own), table).toEqual(before);
        await own.execute(sql`DROP TRIGGER import_probe ON ${sql.identifier(name)}`);
      }
      for (const t of [
        "users",
        "shops",
        "receipts",
        "shopReceiptCounters",
        "ledgerEntries",
        "staffInvites",
        "auditLogs",
      ])
        expect([...written]).toContain(t);
    } finally {
      await own.execute(sql`DROP FUNCTION import_probe() CASCADE`);
    }
  }, 180_000);

  it("a failed CHECK leaves no value in Postgres's own log, nor in ours", async () => {
    const marker = `Zebedee ${newId()}`;
    SECRETS.add(marker);
    const since = new Date(Date.now() - 1000);
    const forged = await resealed(file, {
      rows: { customerProfiles: (r) => ({ ...r, fullName: marker, memberId: "bad id" }) },
    });
    SECRETS.add("bad id");
    expect(await refused(forged)).toContain("23514");
    const log = serverLog(since);
    expect(log).toContain("customer_profiles_member_id");
    expect(log).not.toContain(marker);
    // The same failure without the setting does write the row: the check above can see it.
    const control = `Control ${newId()}`;
    await expect(
      production.owner.execute(
        sql`INSERT INTO customer_profiles (user_id, full_name, member_id) VALUES (${newId()}, ${control}, 'bad id')`,
      ),
    ).rejects.toThrow();
    expect(serverLog(since)).toContain(control);
  }, 60_000);

  it("without the role it does nothing; a second import at the same time is turned away", async () => {
    await withRoleLock(async () => {
      const before = await everything(production.owner);
      const ran = await bare(file);
      expect(ran).toMatchObject({ code: 1 });
      expect(ran.lines.join()).toContain("moz_shop_import");
      expect(await everything(production.owner)).toEqual(before);
    });
    await withImportRole(production.name, async () => {
      await production.owner.transaction(async (tx) => {
        await tx.execute(
          sql`SELECT pg_advisory_xact_lock(hashtextextended('shop_move:import', 0))`,
        );
        const ran = await bare(file);
        expect(ran).toMatchObject({ code: 1 });
        expect(ran.lines.join()).toContain("another import");
      });
    });
  }, 60_000);

  it("killed half-way: no row, and the role is gone after the host's drop", async () => {
    await withRoleLock(async () => {
      const before = await everything(production.owner);
      await runAsSuperuser(production.name, ROLE_SQL);
      const cut = Math.floor(file.length / 2);
      async function* killed(): AsyncGenerator<Buffer> {
        yield Buffer.concat([KEY, file.subarray(0, cut)]);
        await production.owner.execute(sql`SELECT pg_terminate_backend(pid) FROM pg_stat_activity
          WHERE datname = current_database() AND usename = 'moz_worker' AND state = 'idle in transaction'`);
        yield file.subarray(cut);
      }
      const lines: string[] = [];
      const code = await production.use(() =>
        shopMoveMain(
          ["import", "--launch-at", LAUNCH],
          { appEnv: "test", release: undefined, maintenance: undefined },
          { line: (t) => lines.push(t), stdin: killed(), stdout: () => Promise.resolve() },
          () => Promise.resolve(),
        ),
      );
      expect(code).toBe(1);
      await runAsSuperuser(production.name, DROP_ROLE_SQL);
      expect(await roleExists()).toBe(false);
      expect(await everything(production.owner)).toEqual(before);
    });
  }, 60_000);

  it("where it may run: never on staging; on production the real import needs maintenance on and a named release", async () => {
    const argv = ["import", "--launch-at", LAUNCH];
    const real = [...argv, "--commit", "--expect", "0".repeat(64)];
    for (const appEnv of ["staging", "", "Production"])
      expect((await cli(argv, { appEnv })).code).toBe(2);
    for (const maintenance of [undefined, "", "off", "'on'"]) {
      const ran = await cli(real, {
        appEnv: "production",
        ...(maintenance === undefined ? {} : { maintenance }),
      });
      expect(ran).toMatchObject({ code: 2 });
      expect(ran.lines.join()).toContain("MAINTENANCE");
    }
    const unnamed = await cli(real, { appEnv: "production", maintenance: "on" });
    expect(unnamed).toMatchObject({ code: 1 });
    expect(unnamed.lines.join()).toContain("APP_RELEASE");
    for (const command of [["export", "--shops", "K7Q42M"], ["reconcile"]])
      expect((await cli(command, { appEnv: "production", maintenance: "on" })).code).toBe(2);
  });
});
