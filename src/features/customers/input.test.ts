import { describe, expect, it } from "vitest";
import { parseCustomerSearch, SEARCH_MAX } from "@/server/services/customer-search";
import { directoryInput } from "./input";

/** Demo mode off: UK mobiles only. */
const UK_ONLY = { defaultCountry: "GB", allowed: ["GB"] } as const;

const SHOP = "8d0f8a3e-2a51-4c1b-9b8e-0c6f9f1a2b3c";
const page = (q: string) => ({
  shopId: SHOP,
  segment: "all",
  sort: "recent",
  q,
  after: null,
  limit: 20,
});

describe("[P4-10] Customers search: a long query is answered, not refused (FOLLOWUPS L131)", () => {
  it("[P4-10] a 200-character query passes the input and is searched on its first SEARCH_MAX characters", () => {
    const long = "Zoë ".repeat(50);
    expect(Array.from(long)).toHaveLength(200);
    expect(directoryInput.safeParse(page(long)).success).toBe(true);
    const search = parseCustomerSearch(long, (e) => e, UK_ONLY);
    expect(search).toMatchObject({ kind: "text" });
    expect(search?.kind === "text" && search.term).toBe(
      Array.from(long.trim()).slice(0, SEARCH_MAX).join(""),
    );
  });

  it("[P4-10] a pasted wall of text (2,000 characters) is still answered; only a body past that is refused", () => {
    expect(directoryInput.safeParse(page("a".repeat(2000))).success).toBe(true);
    expect(directoryInput.safeParse(page("a".repeat(2001))).success).toBe(false);
  });
});

describe("[P5-14] the directory cursor stays inside the database's range", () => {
  const page = (sort: string, num: string) =>
    directoryInput.safeParse({
      shopId: "0b5f6c1e-6a4e-4c39-9a51-6f1f2b0e7c11",
      segment: "all",
      sort,
      q: "",
      after: { num, id: "0b5f6c1e-6a4e-4c39-9a51-6f1f2b0e7c12" },
      limit: 25,
    }).success;

  it("[P5-14] takes a time in microseconds and a visit count", () => {
    expect(page("recent", "1798387200000000")).toBe(true);
    expect(page("joined", "1798387200000000")).toBe(true);
    expect(page("visits", "2147483647")).toBe(true);
  });

  it("[P5-14] refuses a value that would overflow there", () => {
    expect(page("recent", "9999999999999999999")).toBe(false);
    expect(page("joined", "-9999999999999999999")).toBe(false);
    expect(page("visits", "2147483648")).toBe(false);
    for (const num of ["abc", "1.5", ""]) expect(page("visits", num), num).toBe(false);
  });
});
