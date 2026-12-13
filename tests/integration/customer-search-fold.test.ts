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
import { openCustomerDataRequest } from "@/server/services/data-requests";
import {
  makeAdmin,
  makeCustomerProfile,
  makeMembership,
  makeShop,
  makeStaff,
  makeUser,
} from "@/server/testing/factories";

/**
 * P4-10 A1 (FOLLOWUPS L131), migration 0136 and its security design check (13 Dec; plan docs/plans/p4-10-steps.md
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
  const search = parseCustomerSearch(q, phoneBlindIndex);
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

/** The definer called directly with a raw term (what the app sends in p_name_pattern since 0136). */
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

  it("[P4-10] fullwidth wildcards are folded first, then escaped: ＿＿＿ and ％％％ match no name, a＼％ only the literal one", async () => {
    // As wildcards, `___` and `%%%` would match every name of 3+ characters.
    expect(await found(ownerA, "＿＿＿")).toEqual([]);
    expect(await found(ownerA, "％％％")).toEqual([]);
    expect(await found(ownerA, "a＼％")).toEqual(["Sa\\%m Literal"]);
    // Folded to 2 ASCII characters: too short for the app, and the definer refuses them itself.
    expect(parseCustomerSearch("％％", phoneBlindIndex)).toEqual({ kind: "short" });
    expect(parseCustomerSearch("＼a", phoneBlindIndex)).toEqual({ kind: "short" });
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
    for (const term of ["李娜", "王a", "zoe", "%za%", "x".repeat(80)])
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
    ];
    for (const q of tricky) {
      const parsed = parseCustomerSearch(q, phoneBlindIndex);
      if (parsed?.kind !== "text") continue;
      expect(await pgCode(() => direct(ownerA, parsed.term)), q).toBeUndefined();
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
