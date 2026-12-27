import { sql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { generateMemberId } from "@/lib/codes";
import {
  mintAdminScope,
  mintCustomerScope,
  mintShopScope,
  type ShopScope,
  systemScope,
} from "@/server/authz/scope";
import { transaction, withScope } from "@/server/repos/_base";
import { readCustomerDirectory } from "@/server/repos/customers";
import { eraseCustomerRow } from "@/server/repos/erasure";
import { createOwnProfile } from "@/server/repos/profiles";
import { phoneBlindIndex } from "@/server/security/field-keys";
import { parseCustomerSearch } from "@/server/services/customer-search";
import { listCustomers } from "@/server/services/customers";
import { openCustomerDataRequest } from "@/server/services/data-requests";
import {
  makeAdmin,
  makeCustomerProfile,
  makeMembership,
  makeShop,
  makeStaff,
  makeUser,
} from "@/server/testing/factories";

/** Demo mode off: UK mobiles only. */
const UK_ONLY = { defaultCountry: "GB", allowed: ["GB"] } as const;

/**
 * P4-10 A1 (FOLLOWUPS L131), migration 0138 and its security design check (13 Dec; plan docs/plans/p4-10-steps.md
 * step A1): the shop Customers search folds the raw term (NFKC, unaccent, lower) before escaping it, so "Zoe" finds
 * "Zoë" stored NFC or NFD and fullwidth wildcards stay text [1]; the length rule counts the folded term, 2 characters
 * only with a Chinese, Japanese or Korean one [2]; a 2-character term walks only the shop's members [3]; the
 * index's function works for every role that writes a profile [5]; another shop's members and erased members are
 * never found [6].
 */
const IP = "203.0.113.47";

async function pgCode(run: () => Promise<unknown>): Promise<string | undefined> {
  try {
    await run();
  } catch (err) {
    const e = err as { code?: string; cause?: { code?: string } };
    return e.cause?.code ?? e.code;
  }
  return undefined;
}

async function member(shopId: string, name: string, profile = {}) {
  const user = await makeUser();
  await makeCustomerProfile(user.id, { fullName: name, ...profile });
  const m = await makeMembership(user.id, shopId);
  return { userId: user.id, membershipId: m.id };
}

/** Every page of the directory for the box text `q`, through the app's parser (as the action does). */
async function found(scope: ShopScope, q: string): Promise<string[]> {
  const search = parseCustomerSearch(q, phoneBlindIndex, UK_ONLY);
  const page = await readCustomerDirectory(scope, {
    now: new Date(),
    segment: "all",
    sort: "recent",
    search,
    after: null,
    limit: 50,
  });
  return page.rows.map((r) => r.name ?? "(former)").sort();
}

/** The definer called directly with a raw term (what the app sends in p_name_pattern since 0138). */
const direct = (scope: ShopScope, term: string) =>
  withScope(scope, (q) =>
    q.execute(sql`SELECT * FROM public.shop_customer_directory(now(), now() - interval '1 day', 'all',
      'recent', ${term}, NULL, NULL, NULL, NULL, 50)`),
  );

let ownerA: ShopScope;
let ownerB: ShopScope;
let shopA: string;
let shopB: string;

beforeAll(async () => {
  const a = await makeShop({ status: "active" });
  const b = await makeShop({ status: "active" });
  shopA = a.id;
  shopB = b.id;
  const ua = await makeUser();
  await makeStaff(shopA, ua.id, "owner");
  ownerA = mintShopScope({ userId: ua.id, shopId: shopA, role: "owner" });
  const ub = await makeUser();
  await makeStaff(shopB, ub.id, "owner");
  ownerB = mintShopScope({ userId: ub.id, shopId: shopB, role: "owner" });
  await member(shopA, "Zoë Hart"); // NFC
  await member(shopA, "Zoe\u0308 Lane"); // NFD: e + combining diaeresis
  await member(shopA, "Zara Ahmed");
  await member(shopA, "王小明");
  await member(shopA, "李娜");
  await member(shopA, "Sa\\%m Literal"); // a literal backslash and percent
  await member(shopA, "Zoë Gone", { erasedAt: new Date() });
  await member(shopB, "Zoë Elsewhere");
  await member(shopB, "李娜");
});

describe("[P4-10] customer search folds the term: accents, width, case (FOLLOWUPS L131)", () => {
  it("[P4-10] 'Zoe', 'ZOË' (NFD) and fullwidth 'ｚｏｅ' find Zoë stored NFC and NFD; never shop B's, never the erased one", async () => {
    const zoes = ["Zoe\u0308 Lane", "Zoë Hart"].sort();
    expect(await found(ownerA, "Zoe")).toEqual(zoes);
    expect(await found(ownerA, "ZOE\u0308")).toEqual(zoes);
    expect(await found(ownerA, "ｚｏｅ")).toEqual(zoes);
    expect(await found(ownerA, "zoë hart")).toEqual(["Zoë Hart"]);
    // Shop B's Zoë, under its own owner only.
    expect(await found(ownerB, "zoe")).toEqual(["Zoë Elsewhere"]);
    // The erased member is never matched (and shows as Former member only in the unsearched list).
    expect(await found(ownerA, "gone")).toEqual([]);
  });

  it("[P4-10] fullwidth wildcards are folded first, then escaped: ａ％ｍ matches no name, sa＼％ only the literal one", async () => {
    // As a wildcard, `a%m` would match "Sa\%m Literal" and "Zara Ahmed".
    expect(await found(ownerA, "ａ％ｍ")).toEqual([]);
    expect(await found(ownerA, "sa＼％")).toEqual(["Sa\\%m Literal"]);
    // `___` and `%%%` (as wildcards, every name of 3+ characters) have no letter or digit: too short (A1 review M1).
    for (const term of ["＿＿＿", "％％％"]) {
      expect(parseCustomerSearch(term, phoneBlindIndex, UK_ONLY), term).toEqual({ kind: "short" });
      expect(await pgCode(() => direct(ownerA, term)), term).toBe("22023");
    }
    // Folded to 2 ASCII characters: too short for the app, and the definer refuses them itself.
    expect(parseCustomerSearch("％％", phoneBlindIndex, UK_ONLY)).toEqual({ kind: "short" });
    expect(parseCustomerSearch("＼a", phoneBlindIndex, UK_ONLY)).toEqual({ kind: "short" });
    expect(await pgCode(() => direct(ownerA, "％％"))).toBe("22023");
    expect(await pgCode(() => direct(ownerA, "＼a"))).toBe("22023");
    // ASCII wildcards stay text too (the definer escapes after folding).
    expect(await found(ownerA, "a%a")).toEqual([]);
    expect(await found(ownerA, "a_a")).toEqual([]);
  });
});

describe("[P4-10] 2-character Chinese, Japanese or Korean names", () => {
  it("[P4-10] '李娜' finds this shop's member only; '小明' finds 王小明 through the shop-driven probe", async () => {
    expect(await found(ownerA, "李娜")).toEqual(["李娜"]);
    expect(await found(ownerB, "李娜")).toEqual(["李娜"]);
    expect(await found(ownerA, "小明")).toEqual(["王小明"]);
    expect(await found(ownerA, "小")).toEqual([]);
  });

  it("[P4-10] the definer's length rule counts the folded term: 2 only with a CJK character, never 1, at most 80 raw", async () => {
    for (const term of ["za", "%", "%%", "王", "王\u0301", "〇〇", "e\u0301\u0301\u0301"])
      expect(await pgCode(() => direct(ownerA, term)), term).toBe("22023");
    for (const term of ["李娜", "王a", "zoe", "%za%", "-a-", "x".repeat(80)])
      expect(await pgCode(() => direct(ownerA, term)), term).toBeUndefined();
    expect(await pgCode(() => direct(ownerA, "x".repeat(81)))).toBe("22023");
  });

  it("[P4-10] the app's rule never sends a term the definer refuses (folding expansions, marks, ligatures, width)", async () => {
    const tricky = [
      "Zoë",
      "Zoe\u0308",
      "ǅa",
      "ﬁa",
      "…a",
      "㈱",
      "ｱｲ",
      "ﾍﾞｲ",
      "王\u0301a",
      "æ",
      "ßa",
      "İs",
      "a\u0361bc",
      "ﬀa",
      "ǈe",
      "ＡＢＣ",
      "김민",
      "ᄀᄁ",
      "ㄱㄴ",
      "\u00a0ab",
      "a\u200bb",
      "ab-",
      "-a-",
      "x.y",
      "a b",
      "-王",
      "ـــ",
      "٣٣٣",
      "Ⅻa",
    ];
    for (const q of tricky) {
      const parsed = parseCustomerSearch(q, phoneBlindIndex, UK_ONLY);
      if (parsed?.kind !== "text") continue;
      expect(await pgCode(() => direct(ownerA, parsed.term)), q).toBeUndefined();
    }
  });
});

/**
 * The trigram probe on the folded name, as the definer runs it (enable_seqscan off): how many profiles the index
 * scan hands back for the term, and how many profiles there are.
 */
async function probe(term: string): Promise<{ index: number; total: number }> {
  return transaction(systemScope("P4-10 test: EXPLAIN the trigram probe"), async (tx) => {
    const [row] = await tx.execute<{ pattern: string; total: number }>(
      sql`SELECT '%' || replace(replace(replace(public.moz_fold(${term}), '\\', '\\\\'), '%', '\\%'), '_', '\\_') || '%'
            AS pattern, (SELECT count(*)::int FROM public.customer_profiles) AS total`,
    );
    await tx.execute(sql`SET LOCAL enable_seqscan = off`);
    const [plan] = await tx.execute<{ "QUERY PLAN": unknown }>(
      sql`EXPLAIN (ANALYZE, FORMAT JSON) SELECT 1 FROM public.customer_profiles p
            WHERE public.moz_fold(p.full_name) LIKE ${row?.pattern ?? ""} ESCAPE '\\'`,
    );
    type Node = { "Node Type": string; "Actual Rows": number; Plans?: Node[] };
    const raw = plan?.["QUERY PLAN"];
    const root = (typeof raw === "string" ? JSON.parse(raw) : raw) as { Plan: Node }[];
    const find = (n: Node): Node | undefined =>
      n["Node Type"] === "Bitmap Index Scan" ? n : n.Plans?.map(find).find(Boolean);
    const scan = root[0] && find(root[0].Plan);
    expect(scan, `index scan for ${term}`).toBeDefined();
    return { index: scan?.["Actual Rows"] ?? -1, total: row?.total ?? 0 };
  });
}

describe("[P4-10] a term with nothing for the trigram index to look up never reaches the probe (A1 review M1)", () => {
  it("[P4-10] '---', '...', '－－－', 'a--', 'a😀😀' would read every profile on the platform: the app calls them short and the definer refuses them", async () => {
    for (const term of ["---", "...", "－－－", "a--", "a😀😀", "😀😀😀", "王-"]) {
      expect(parseCustomerSearch(term, phoneBlindIndex, UK_ONLY), term).toEqual({ kind: "short" });
      expect(await pgCode(() => direct(ownerA, term)), term).toBe("22023");
    }
    // Why: pg_trgm takes no trigram from these patterns, so the GIN scan hands back every profile.
    for (const term of ["---", "－－－", "a--", "a😀😀"]) {
      const { index, total } = await probe(term);
      expect(total, term).toBeGreaterThan(5);
      expect(index, term).toBe(total);
    }
  });

  it("[P4-10] every term the definer takes with 3+ characters gives the index a trigram: the probe reads fewer than all profiles", async () => {
    for (const term of ["qx-", "-qx-", "q x", "x.q", "qxz", "%qx%"]) {
      expect(await pgCode(() => direct(ownerA, term)), term).toBeUndefined();
      const { index, total } = await probe(term);
      expect(index, term).toBeLessThan(total);
    }
  });
});

describe("[P4-10] the folded-name index works for every role that writes a profile", () => {
  it("[P4-10] insert and update as moz_app (the customer) and moz_worker, erase as moz_erasure: each found or gone by its folded name", async () => {
    // moz_app: the join flow's own profile, then a rename of the own row.
    const customer = await makeUser();
    const scope = mintCustomerScope({ userId: customer.id });
    await transaction(scope, (tx) =>
      createOwnProfile(
        scope,
        { fullName: "Chloé Appwriter", phoneE164: "+447400111222", birthday: null },
        tx,
      ),
    );
    await makeMembership(customer.id, shopA);
    expect(await found(ownerA, "chloe app")).toEqual(["Chloé Appwriter"]);
    await withScope(scope, (q) =>
      q.execute(
        sql`UPDATE customer_profiles SET full_name = 'Chloé Renamed' WHERE user_id = ${customer.id}::uuid`,
      ),
    );
    expect(await found(ownerA, "chloe ren")).toEqual(["Chloé Renamed"]);

    // moz_worker (BYPASSRLS, a system scope): insert and update.
    const worked = await makeUser();
    const system = systemScope("P4-10 test: a worker writes a profile");
    await transaction(system, (tx) =>
      tx.execute(sql`INSERT INTO customer_profiles (user_id, full_name, member_id)
        VALUES (${worked.id}::uuid, 'Renée Worker', ${generateMemberId()})`),
    );
    await makeMembership(worked.id, shopA);
    expect(await found(ownerA, "renee work")).toEqual(["Renée Worker"]);
    await transaction(system, (tx) =>
      tx.execute(
        sql`UPDATE customer_profiles SET full_name = 'Renée Moved' WHERE user_id = ${worked.id}::uuid`,
      ),
    );
    expect(await found(ownerA, "renee mov")).toEqual(["Renée Moved"]);

    // moz_erasure (customer_erase, the worker's job): the anonymised row is never found again.
    const supportUser = await makeUser();
    await makeAdmin(supportUser.id, "support");
    const support = mintAdminScope({ userId: supportUser.id, role: "support" });
    const opened = await openCustomerDataRequest(support, {
      userId: worked.id,
      kind: "deletion",
      ip: IP,
    });
    const erased = await transaction(system, (tx) =>
      eraseCustomerRow(system, tx, opened.request.id),
    );
    expect(erased).toMatchObject({ outcome: "erased" });
    expect(await found(ownerA, "renee")).toEqual([]);
  });
});

describe("[P5-14] a term the app counts and the database refuses", () => {
  it("[P5-14] asks for more characters instead of ending in an error", async () => {
    // U+1C89 (Unicode 16): a letter for JavaScript, not for this database's [[:alnum:]].
    const term = "\u1c89".repeat(3);
    expect(parseCustomerSearch(term, phoneBlindIndex, UK_ONLY)).toMatchObject({ kind: "text" });
    const shop = await makeShop();
    const ownerUser = await makeUser();
    await makeStaff(shop.id, ownerUser.id, "owner");
    const scope = mintShopScope({ userId: ownerUser.id, shopId: shop.id, role: "owner" });
    expect(
      await listCustomers(scope, {
        now: new Date(),
        segment: "all",
        sort: "recent",
        q: term,
        after: null,
        limit: 25,
        ip: IP,
        phoneCountries: ["GB"],
      }),
    ).toEqual({ rows: [], next: null, searchTooShort: true });
  });
});
