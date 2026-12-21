import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  escapeLike,
  foldForLength,
  parseCustomerSearch,
  SEARCH_MAX,
  SEARCH_SHORT_SCRIPTS,
} from "./customer-search";

/** Demo mode off: UK mobiles only. */
const UK_ONLY = { defaultCountry: "GB", allowed: ["GB"] } as const;

const hash = (e164: string): string => `h(${e164})`;

describe("[P2-03] customer search input", () => {
  it("[P2-03] an empty or blank query searches nothing", () => {
    expect(parseCustomerSearch("", hash, UK_ONLY)).toBeNull();
    expect(parseCustomerSearch("   ", hash, UK_ONLY)).toBeNull();
  });

  it("[P2-03] fewer than 3 characters (not a phone) searches nothing: the trigram index needs 3", () => {
    expect(parseCustomerSearch("a", hash, UK_ONLY)).toEqual({ kind: "short" });
    expect(parseCustomerSearch(" ab ", hash, UK_ONLY)).toEqual({ kind: "short" });
    expect(parseCustomerSearch("%_", hash, UK_ONLY)).toEqual({ kind: "short" });
    expect(parseCustomerSearch("عا", hash, UK_ONLY)).toEqual({ kind: "short" });
    expect(parseCustomerSearch("abc", hash, UK_ONLY)).toMatchObject({ kind: "text", term: "abc" });
    // Counted in characters, not UTF-16 units: "Jo" and an emoji are three characters.
    expect(parseCustomerSearch("Jo😀", hash, UK_ONLY)).toMatchObject({ kind: "text" });
  });

  it("[P2-03] a UK mobile becomes a blind-index hash of its E.164 form, never a name pattern", () => {
    expect(parseCustomerSearch("07400 123456", hash, UK_ONLY)).toEqual({
      kind: "phone",
      phoneHash: "h(+447400123456)",
    });
    expect(parseCustomerSearch("+44 (0)7400 123 456", hash, UK_ONLY)).toEqual({
      kind: "phone",
      phoneHash: "h(+447400123456)",
    });
  });

  it("[P2-03] a partial number is not a phone search (no prefix scan) and matches names only", () => {
    expect(parseCustomerSearch("07400", hash, UK_ONLY)).toEqual({
      kind: "text",
      term: "07400",
      memberId: null,
    });
  });

  it("[P2-03] a member ID (with or without the dash, any case) also matches it exactly", () => {
    expect(parseCustomerSearch("k7q-42m", hash, UK_ONLY)).toEqual({
      kind: "text",
      term: "k7q-42m",
      memberId: "K7Q42M",
    });
  });

  it("[P2-03] a six-letter name is searched as a name and as a member ID", () => {
    expect(parseCustomerSearch("Hassan", hash, UK_ONLY)).toEqual({
      kind: "text",
      term: "Hassan",
      memberId: "HASSAN",
    });
  });

  it("[P2-03] escapeLike escapes % _ and \\ (the admin searches); the shop search sends the raw term, escaped by the definer after folding", () => {
    expect(escapeLike("50%_off\\")).toBe("50\\%\\_off\\\\");
    expect(parseCustomerSearch("a%b_c", hash, UK_ONLY)).toEqual({
      kind: "text",
      term: "a%b_c",
      memberId: null,
    });
  });

  it("[P2-03] Unicode, RTL and a leading = are plain text", () => {
    expect(parseCustomerSearch("عائشة", hash, UK_ONLY)).toMatchObject({ term: "عائشة" });
    expect(parseCustomerSearch("=cmd", hash, UK_ONLY)).toMatchObject({ term: "=cmd" });
  });

  it("[P2-03] the query is trimmed and capped at 80 characters", () => {
    const long = "a".repeat(200);
    const parsed = parseCustomerSearch(`  ${long}  `, hash, UK_ONLY);
    expect(parsed).toMatchObject({ term: "a".repeat(80) });
  });
});

describe("[P4-10] customer search: folded length, 2-character CJK names, a surrogate-safe cut (FOLLOWUPS L131)", () => {
  it("[P4-10] a 2-character Chinese, Japanese or Korean name is searched; 2 other characters are not", () => {
    for (const q of ["王小", "佐々", "さち", "ユキ", "ｱｲ", "김민", "ᄀᄁ"])
      expect(parseCustomerSearch(q, hash, UK_ONLY), q).toMatchObject({ kind: "text", term: q });
    for (const q of ["ab", "Zö", "عا", "王", "김", "〇〇", "王\u0301", "  王  "])
      expect(parseCustomerSearch(q, hash, UK_ONLY), q).toEqual({ kind: "short" });
    // Mixed: one CJK character is enough for 2.
    expect(parseCustomerSearch("王a", hash, UK_ONLY)).toMatchObject({ kind: "text", term: "王a" });
  });

  it("[P4-10] the length counts the folded term (NFKC, lower case, marks dropped), never the escaped pattern", () => {
    // NFD "Zoë" is 4 code points but 3 folded characters; a mark-only tail never adds length.
    expect(parseCustomerSearch("Zoe\u0308", hash, UK_ONLY)).toMatchObject({
      kind: "text",
      term: "Zoe\u0308",
    });
    expect(parseCustomerSearch("e\u0301\u0323\u0301", hash, UK_ONLY)).toEqual({ kind: "short" });
    expect(parseCustomerSearch("a\u0361b", hash, UK_ONLY)).toEqual({ kind: "short" });
    // Fullwidth wildcards fold to 2 ASCII characters: too short, and never a wildcard (the definer escapes).
    expect(parseCustomerSearch("％％", hash, UK_ONLY)).toEqual({ kind: "short" });
    expect(parseCustomerSearch("＼a", hash, UK_ONLY)).toEqual({ kind: "short" });
    expect(parseCustomerSearch("sa＼％", hash, UK_ONLY)).toMatchObject({
      kind: "text",
      term: "sa＼％",
    });
    expect(foldForLength("ZOË")).toBe("zoe");
    expect(foldForLength("Ｚｏｅ")).toBe("zoe");
    expect(foldForLength("İ")).toBe("i");
    expect(foldForLength("김")).toBe("김");
  });

  it("[P4-10] a term with nothing for the trigram index to look up is too short: no letter or digit, or one letter then only punctuation (A1 review M1)", () => {
    // pg_trgm takes no trigram from '%---%' or '%a--%' (a word touching the % gets no padding on that side), so
    // the probe would read every profile on the platform; the definer refuses these too.
    for (const q of [
      "---",
      "...",
      "－－－",
      "😀😀😀",
      "＿＿＿",
      "％％％",
      "a--",
      "a＼％",
      "a😀😀",
      "王-",
    ])
      expect(parseCustomerSearch(q, hash, UK_ONLY), q).toEqual({ kind: "short" });
    for (const q of ["ab-", "-a-", "a b", "x.y", "Jo.", "%za%", "-王", "王小", "Zoe\u0308"])
      expect(parseCustomerSearch(q, hash, UK_ONLY), q).toMatchObject({ kind: "text", term: q });
  });

  it("[P4-10] the CJK class is the definer's, character for character (one rule for the app and the database)", () => {
    const dir = path.join(process.cwd(), "drizzle");
    const file = readdirSync(dir).find((f) => f.endsWith("_p4_10_customer_search_fold.sql"));
    expect(file).toBeDefined();
    const sql = readFileSync(path.join(dir, file ?? ""), "utf8");
    expect(sql).toContain(`v_term !~ '${SEARCH_SHORT_SCRIPTS}'`);
    // The trigram rule (A1 review M1): [[:alnum:]] there, \p{L}\p{N} here.
    expect(sql).toContain("OR v_term !~ '[[:alnum:]]{2}|[^[:alnum:]][[:alnum:]]' THEN");
    // 〇 is left out: unaccent folds it to "0".
    expect(new RegExp(SEARCH_SHORT_SCRIPTS, "u").test("〇")).toBe(false);
  });

  it("[P4-10] a long query is cut at SEARCH_MAX characters, never inside a surrogate pair", () => {
    const parsed = parseCustomerSearch(`xy${"😀".repeat(100)}`, hash, UK_ONLY);
    expect(parsed?.kind === "text" && parsed.term).toBe(`xy${"😀".repeat(SEARCH_MAX - 2)}`);
    expect(parsed?.kind === "text" && /\p{Cs}/u.test(parsed.term)).toBe(false);
  });

  it("[P4-10] control characters are spaces (Postgres refuses NUL), so a pasted line break still searches", () => {
    expect(parseCustomerSearch("Zoë\u0000Hart", hash, UK_ONLY)).toMatchObject({ term: "Zoë Hart" });
    expect(parseCustomerSearch("\n\tZoë\r\n", hash, UK_ONLY)).toMatchObject({ term: "Zoë" });
  });
});

describe("[DI-02] a member's number at a shop outside the UK", () => {
  const all = ["GB", "SA", "IN", "PK"] as const;
  it("a local number is read as the shop's country, one with a code as its own", () => {
    const at = (defaultCountry: (typeof all)[number], q: string) =>
      parseCustomerSearch(q, hash, { defaultCountry, allowed: all });
    const phone = (e164: string) => ({ kind: "phone", phoneHash: hash(e164) });
    expect(at("SA", "0501234567")).toEqual(phone("+966501234567"));
    expect(at("IN", "98765 43210")).toEqual(phone("+919876543210"));
    expect(at("PK", "0301 2345678")).toEqual(phone("+923012345678"));
    expect(at("SA", "+44 7400 123456")).toEqual(phone("+447400123456"));
    expect(at("GB", "07400 123456")).toEqual(phone("+447400123456"));
  });
  it("demo mode off: a number from another country is ordinary text, never a phone search", () => {
    expect(parseCustomerSearch("+966 50 123 4567", hash, UK_ONLY)).toMatchObject({ kind: "text" });
    expect(parseCustomerSearch("0501234567", hash, UK_ONLY)).toMatchObject({ kind: "text" });
  });
});
