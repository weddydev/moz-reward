import { describe, expect, it } from "vitest";
import { decodeShopCursor, encodeShopCursor, parseShopsQuery, shopsHref } from "./params";

const ID = "0b6f6c3e-2d1a-4c5e-9f00-1a2b3c4d5e6f";

describe("[P2-12] admin shops URL parameters", () => {
  it("[P2-12] parses known filters and keeps the raw values for the form", () => {
    const q = parseShopsQuery({
      status: "suspended",
      plan: "lifetime",
      region: " sw ",
      category: "Café",
      q: "Rose",
    });
    expect(q.filters).toEqual({
      status: "suspended",
      plan: "lifetime",
      region: "SW",
      category: "Café",
      namePattern: "%Rose%",
      code: null,
    });
    expect(q.form).toEqual({
      status: "suspended",
      plan: "lifetime",
      region: "SW",
      category: "Café",
      q: "Rose",
    });
    expect(q.after).toBeNull();
  });

  it("[P2-12] drops unknown or malformed values instead of failing", () => {
    const q = parseShopsQuery({
      status: "deleted",
      plan: "yearly",
      region: "S1",
      category: "x".repeat(61),
      after: "not a cursor!",
    });
    expect(q.filters).toEqual({
      status: null,
      plan: null,
      region: null,
      category: null,
      namePattern: null,
      code: null,
    });
    expect(q.after).toBeNull();
  });

  it("[P2-12] escapes LIKE wildcards, caps the search and also matches a typed shop code", () => {
    expect(parseShopsQuery({ q: "50%_off" }).filters.namePattern).toBe("%50\\%\\_off%");
    expect(parseShopsQuery({ q: "y".repeat(200) }).form.q).toHaveLength(80);
    const code = parseShopsQuery({ q: " abc-234 " }).filters;
    expect(code.code).toBe("ABC234");
    expect(code.namePattern).toBe("%abc-234%");
  });

  it("[P2-12] takes the first value of a repeated parameter", () => {
    expect(parseShopsQuery({ status: ["closed", "active"] }).filters.status).toBe("closed");
  });

  it("[P2-12] round-trips the keyset cursor, any name included, and refuses a forged one", () => {
    const c = { name: 'Rose | "Thorn" Café', id: ID };
    expect(decodeShopCursor(encodeShopCursor(c))).toEqual(c);
    expect(decodeShopCursor(Buffer.from('["a","not-a-uuid"]').toString("base64url"))).toBeNull();
    expect(decodeShopCursor(Buffer.from('{"name":"a"}').toString("base64url"))).toBeNull();
    expect(decodeShopCursor(Buffer.from("[1").toString("base64url"))).toBeNull();
    expect(decodeShopCursor("a".repeat(401))).toBeNull();
    expect(decodeShopCursor(undefined)).toBeNull();
  });

  it("[P2-12] builds the list link with only the filters set", () => {
    expect(shopsHref({ status: "", plan: "", region: "", category: "", q: "" })).toBe(
      "/admin/shops",
    );
    expect(
      shopsHref({ status: "closed", plan: "", region: "M", category: "", q: "a b" }, "abc"),
    ).toBe("/admin/shops?status=closed&region=M&q=a+b&after=abc");
  });
});
