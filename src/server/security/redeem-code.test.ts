import { describe, expect, it } from "vitest";
import { claimCodeHash, redeemCodeHash } from "./redeem-code";

const key = Buffer.alloc(32, 7);
const SHOP = "0190a8f0-0000-7000-8000-00000000000a";
const MEMBER = "0190a8f0-0000-7000-8000-00000000000b";
const OTHER = "0190a8f0-0000-7000-8000-00000000000c";

describe("[P3-06] claim code hash (SECURITY §6)", () => {
  it("[P3-06] one code hashes differently as a reward's, per member and per shop", () => {
    const hashes = [
      redeemCodeHash(SHOP, "K7M2QX", key),
      claimCodeHash(SHOP, MEMBER, "K7M2QX", key),
      claimCodeHash(SHOP, OTHER, "K7M2QX", key),
      claimCodeHash(OTHER, MEMBER, "K7M2QX", key),
    ];
    expect(new Set(hashes).size).toBe(4);
  });

  it("[P3-06] ids match in either case", () => {
    expect(claimCodeHash(SHOP.toUpperCase(), MEMBER.toUpperCase(), "K7M2QX", key)).toBe(
      claimCodeHash(SHOP, MEMBER, "K7M2QX", key),
    );
  });
});
