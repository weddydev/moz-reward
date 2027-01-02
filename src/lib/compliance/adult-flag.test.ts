import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * COMPLIANCE §7 row 7-02 (P5-06): the 18+ flag "is never shown to shops or used for segments, offers
 * or ads". Every reader of `is_adult_confirmed` is named here with what it does; a new reader fails
 * this test until it is checked against the rule and added. Behaviour is proven by the tests the
 * report cites (age-confirm, offers-feed, listings, reveals, game board, announcements M1).
 */
const SRC = join(process.cwd(), "src");
const DRIZZLE = join(process.cwd(), "drizzle");
const FLAG = /\b(is_adult_confirmed|isAdultConfirmed)\b/;

const sources = (): [string, string][] =>
  readdirSync(SRC, { recursive: true, encoding: "utf8" })
    .map((f) => f.split("\\").join("/"))
    .filter((f) => /\.tsx?$/.test(f) && !/\.(test|spec)\.tsx?$/.test(f))
    .map((f) => [f, readFileSync(join(SRC, f), "utf8")]);

const migrations = (): [string, string][] =>
  readdirSync(DRIZZLE)
    .filter((f) => f.endsWith(".sql"))
    .sort()
    .map((f) => [f, readFileSync(join(DRIZZLE, f), "utf8").replace(/--.*$/gm, "")]);

/** Functions whose body names the flag, and the statements outside function bodies that do. */
export function sqlUses(files: [string, string][]): { functions: string[]; statements: string[] } {
  const functions = new Set<string>();
  const statements: string[] = [];
  for (const [file, sql] of files) {
    for (const m of sql.matchAll(/(\$\w*\$)([\s\S]*?)\1/g))
      if (FLAG.test(m[2] ?? ""))
        functions.add(
          [...sql.slice(0, m.index).matchAll(/\bFUNCTION\s+([\w."]+)/gi)].at(-1)?.[1] ?? "?",
        );
    const outside = sql.replace(/(\$\w*\$)[\s\S]*?\1/g, "");
    for (const statement of outside.split(";"))
      if (FLAG.test(statement))
        statements.push(`${file}: ${statement.replace(/\s+/g, " ").trim()}`);
  }
  return { functions: [...functions].sort(), statements };
}

/**
 * "file: how" for each read of whole `customer_profiles` rows, which takes the flag along without naming it: drizzle's
 * bare `select()` / `returning()` / `query.customerProfiles`, and `p.*`, `SELECT *` or `to_jsonb(p)` in SQL.
 */
export function wholeRowReads(files: [string, string][]): string[] {
  const out: string[] = [];
  const DRIZZLE_ROW =
    /\.(select)\(\s*\)[^;]*?\bcustomerProfiles\b|\.(?:insert|update|delete)\(\s*(?:\w+\.)*customerProfiles\s*\)[^;]*?\.(returning)\(\s*\)|\b(query)\.customerProfiles\b/g;
  const TABLE =
    /\b(?:from|join|update|into)\s+(?:public\.)?"?customer_profiles"?(?:\s+(?:as\s+)?(?!(?:on|where|set|for|using|order|limit|group|left|join|inner|cross|returning|values)\b)(\w+))?/gi;
  for (const [file, code] of files) {
    for (const m of code.matchAll(DRIZZLE_ROW)) out.push(`${file}: ${m[1] ?? m[2] ?? m[3] ?? ""}`);
    for (const m of code.matchAll(TABLE)) {
      const start =
        Math.max(code.lastIndexOf(";", m.index), code.lastIndexOf("`", m.index - 1)) + 1;
      const rest = code.slice(m.index);
      const end = rest.search(/[;`]/);
      const statement = code.slice(start, end < 0 ? code.length : m.index + end);
      const row = new RegExp(
        String.raw`\b${m[1] ?? "customer_profiles"}\.\*|\b(?:to_jsonb?|row_to_json|jsonb?_agg)\(\s*${m[1] ?? "customer_profiles"}\s*\)|\bselect\s+\*[^()]*\bcustomer_profiles\b|\bcustomer_profiles\b[^;]*\breturning\s+\*`,
        "i",
      ).exec(statement)?.[0];
      if (row) out.push(`${file}: ${row.replace(/\s+/g, " ")}`);
    }
  }
  return out;
}

describe("[P5-06] the 18+ flag's readers (COMPLIANCE §7, row 7-02)", () => {
  const tree = sources();
  const readers = tree.filter(([, s]) => FLAG.test(s)).map(([f]) => f);

  it("[P5-06] the reader checks see a seeded reader (red first)", () => {
    const seeded: [string, string][] = [
      [
        "0999_seeded.sql",
        "CREATE FUNCTION shop_adults() RETURNS int AS $$ SELECT count(*) FROM customer_profiles WHERE is_adult_confirmed $$ LANGUAGE sql; GRANT SELECT (is_adult_confirmed) ON customer_profiles TO moz_shop;",
      ],
    ];
    const uses = sqlUses(seeded);
    expect(uses.functions).toEqual(["shop_adults"]);
    expect(uses.statements).toEqual([
      "0999_seeded.sql: GRANT SELECT (is_adult_confirmed) ON customer_profiles TO moz_shop",
    ]);
  });

  it("[P5-06] no code reads whole profile rows, which would carry the flag unnamed (red first)", () => {
    for (const [code, how] of [
      ["await db.select().from(customerProfiles).where(x)", "select"],
      ["await db.select().from(users).innerJoin(customerProfiles, eq(a, b))", "select"],
      ["await db.update(schema.customerProfiles).set(v).returning()", "returning"],
      ["await db.query.customerProfiles.findFirst()", "query"],
      ["sql`SELECT p.* FROM memberships m JOIN customer_profiles p ON true`", "p.*"],
      ["SELECT to_jsonb(p) FROM public.customer_profiles AS p;", "to_jsonb(p)"],
      ["SELECT * FROM customer_profiles WHERE user_id = 1;", "SELECT * FROM customer_profiles"],
    ] as const)
      expect(wholeRowReads([["x", code]]), code).toEqual([`x: ${how}`]);
    expect(
      wholeRowReads([
        ["x", "await db.select({ name: customerProfiles.fullName }).from(customerProfiles);"],
        ["y", "sql`SELECT count(*) FROM customer_profiles p`"],
      ]),
    ).toEqual([]);
    expect(wholeRowReads([...tree, ...migrations()])).toEqual([
      "server/testing/factories.ts: returning", // test fixtures only: the row they have just made
    ]);
  });

  it("[P5-06] no screen names the flag: only the customer's own age check, outside every shop and admin page", () => {
    expect(readers.filter((f) => /^(app|features|components)\//.test(f))).toEqual([]);
  });

  it("[P5-06] the TypeScript readers are exactly these, each gating the customer's own access", () => {
    expect(
      readers.filter((f) => !/^server\/(db\/(demo-|load-seed)|testing\/)/.test(f)).sort(),
    ).toEqual([
      "lib/game/board.ts", // leaderboard: a name only for 18+, else the anonymous handle (row 7-05)
      "server/db/schema/age.ts", // column type for the age repo
      "server/db/schema/core.ts", // the column itself
      "server/repos/age.ts", // the customer's own confirmation state (P4-03)
      "server/repos/dsar.ts", // the customer's own data export (UK GDPR access right)
      "server/repos/listings.ts", // listing needs the seller's own 18+ (row 7-04)
      "server/repos/marketing.ts", // adults-only announcement: reached members only, no count back (M1)
      "server/repos/offers-feed.ts", // age-restricted offers hidden from the viewer unless 18+ (row 7-03)
      "server/repos/review-help.ts", // review help for 18+ only (P3-02b, the reviewer's own flag)
      "server/services/review-help.ts", // the same gate
      "server/shop-move/plan.ts", // P6-01 move tool (T-34): the customer's own flag to their own row; shown to nobody
    ]);
  });

  it("[P5-06] in SQL the flag gates the viewer's own access; it is granted to no shop or admin role", () => {
    const { functions, statements } = sqlUses(migrations());
    expect(functions).toEqual([
      "public.customer_confirm_adult", // the customer sets their own flag (P4-03)
      "public.customer_erase", // erasure clears it
      "public.customer_profiles_guard", // a customer can't set it by profile insert/update
      "public.game_board", // name or handle on the leaderboard (row 7-05)
      "public.listing_admit", // the seller's own 18+ (row 7-04)
      "public.listing_reveal", // the viewer's own 18+ for a number reveal (row 7-04)
      "public.memberships_customer_guard", // joining a shop outside the UK needs the joiner's own 18+ (IC-4, 0164)
      "public.offer_banner_variants", // age-restricted banner hidden unless the viewer is 18+
      "public.offer_claims_insert_guard", // an age-restricted claim needs the claimer's own 18+
      "public.review_account_ensure", // sets it on Google Play's sealed test account, a made-up adult (W7, 0169)
      "public.review_seal_profile", // W7: the Play review profile's flag can't change; reads nothing for anyone (0169)
    ]);
    const grants = statements.filter((s) => /\bGRANT\b/i.test(s));
    // Each role is a single-purpose function owner or the app's RLS role; none is a shop or admin role.
    expect(grants.map((s) => s.match(/\bTO\s+(\w+)/i)?.[1]).sort()).toEqual([
      "moz_age", // customer_confirm_adult: sets the customer's own flag
      "moz_erasure", // customer_erase
      "moz_game_board", // game_board
      "moz_listing", // listing_admit
      "moz_reveal", // listing_reveal
      // The member-card functions' definer role: it may read profile rows, but a function can only
      // expose the flag by naming it, and the function list above pins that none of its functions does.
      "moz_rls", // used by the offer policies below (the viewer's own row)
    ]);
    // Row-level policies read only the signed-in customer's own row.
    for (const s of statements.filter(
      (x) => /\bPOLICY\b|\bEXISTS\b/i.test(x) && !/\bGRANT\b/i.test(x),
    ))
      expect(s, s).toMatch(/p\.user_id\s*=\s*app_user_id\(\)\s+AND\s+p\.is_adult_confirmed/);
  });
});
