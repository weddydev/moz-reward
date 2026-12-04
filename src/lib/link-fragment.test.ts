import { describe, expect, it } from "vitest";
import { parseLinkFragment } from "./link-fragment";

const ID = "0b6f3c1e-8f5a-4d2b-9c7e-1a2b3c4d5e6f";
const TOKEN = "AbC_-0123456789abcdefghijklmnopqrstuvwxyzAB";

describe("[P2-13] parseLinkFragment", () => {
  it("reads `#<id>.<token>` with or without the hash, the id lower-cased", () => {
    expect(TOKEN).toHaveLength(43);
    expect(parseLinkFragment(`#${ID}.${TOKEN}`)).toEqual({ id: ID, token: TOKEN });
    expect(parseLinkFragment(`${ID.toUpperCase()}.${TOKEN}`)).toEqual({ id: ID, token: TOKEN });
  });

  it.each([
    ["empty", ""],
    ["only the hash", "#"],
    ["no dot", `#${ID}${TOKEN}`],
    ["not a uuid", `#not-a-uuid.${TOKEN}`],
    ["a short token", `#${ID}.${TOKEN.slice(1)}`],
    ["a long token", `#${ID}.${TOKEN}A`],
    ["a token with a dot", `#${ID}.${TOKEN.slice(0, 20)}.${TOKEN.slice(21)}`],
    ["a token outside base64url", `#${ID}.${TOKEN.slice(1)}+`],
    ["something far too long", `#${ID}.${"A".repeat(200)}`],
  ])("refuses %s", (_name, hash) => {
    expect(parseLinkFragment(hash)).toBeNull();
  });
});
