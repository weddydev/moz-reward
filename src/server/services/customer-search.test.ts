import { describe, expect, it } from "vitest";
import { escapeLike, parseCustomerSearch } from "./customer-search";

const hash = (e164: string): string => `h(${e164})`;

describe("[P2-03] customer search input", () => {
  it("[P2-03] an empty or blank query searches nothing", () => {
    expect(parseCustomerSearch("", hash)).toBeNull();
    expect(parseCustomerSearch("   ", hash)).toBeNull();
  });

  it("[P2-03] fewer than 3 characters (not a phone) searches nothing: the trigram index needs 3", () => {
    expect(parseCustomerSearch("a", hash)).toEqual({ kind: "short" });
    expect(parseCustomerSearch(" ab ", hash)).toEqual({ kind: "short" });
    expect(parseCustomerSearch("%_", hash)).toEqual({ kind: "short" });
    expect(parseCustomerSearch("عا", hash)).toEqual({ kind: "short" });
    expect(parseCustomerSearch("abc", hash)).toMatchObject({ kind: "text", namePattern: "%abc%" });
    // Counted in characters, not UTF-16 units: three emoji are three characters.
    expect(parseCustomerSearch("😀😀😀", hash)).toMatchObject({ kind: "text" });
  });

  it("[P2-03] a UK mobile becomes a blind-index hash of its E.164 form, never a name pattern", () => {
    expect(parseCustomerSearch("07400 123456", hash)).toEqual({
      kind: "phone",
      phoneHash: "h(+447400123456)",
    });
    expect(parseCustomerSearch("+44 (0)7400 123 456", hash)).toEqual({
      kind: "phone",
      phoneHash: "h(+447400123456)",
    });
  });

  it("[P2-03] a partial number is not a phone search (no prefix scan) and matches names only", () => {
    expect(parseCustomerSearch("07400", hash)).toEqual({
      kind: "text",
      namePattern: "%07400%",
      memberId: null,
    });
  });

  it("[P2-03] a member ID (with or without the dash, any case) also matches it exactly", () => {
    expect(parseCustomerSearch("k7q-42m", hash)).toEqual({
      kind: "text",
      namePattern: "%k7q-42m%",
      memberId: "K7Q42M",
    });
  });

  it("[P2-03] a six-letter name is searched as a name and as a member ID", () => {
    expect(parseCustomerSearch("Hassan", hash)).toEqual({
      kind: "text",
      namePattern: "%Hassan%",
      memberId: "HASSAN",
    });
  });

  it("[P2-03] % _ and \\ are escaped, so they match themselves and never act as wildcards", () => {
    expect(escapeLike("50%_off\\")).toBe("50\\%\\_off\\\\");
    expect(parseCustomerSearch("a%b_c", hash)).toEqual({
      kind: "text",
      namePattern: "%a\\%b\\_c%",
      memberId: null,
    });
  });

  it("[P2-03] Unicode, RTL and a leading = are plain text", () => {
    expect(parseCustomerSearch("عائشة", hash)).toMatchObject({ namePattern: "%عائشة%" });
    expect(parseCustomerSearch("=cmd", hash)).toMatchObject({ namePattern: "%=cmd%" });
  });

  it("[P2-03] the query is trimmed and capped at 80 characters", () => {
    const long = "a".repeat(200);
    const parsed = parseCustomerSearch(`  ${long}  `, hash);
    expect(parsed).toMatchObject({ namePattern: `%${"a".repeat(80)}%` });
  });
});
