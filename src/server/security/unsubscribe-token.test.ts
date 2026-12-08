import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  mintUnsubscribeToken,
  UNSUBSCRIBE_TOKEN_SHAPE,
  UNSUBSCRIBE_TOKEN_TTL_SEC,
  verifyUnsubscribeToken,
} from "./unsubscribe-token";

const key = Buffer.alloc(32, 7);
const otherKey = Buffer.alloc(32, 8);
const SHOP = "0190a8f0-0000-7000-8000-00000000000a";
const USER = "0190a8f0-0000-7000-8000-00000000000b";
const OTHER = "0190a8f0-0000-7000-8000-00000000000c";
const NOW = new Date("2026-12-07T09:00:00Z");
const at = (sec: number): Date => new Date(NOW.getTime() + sec * 1000);

const mint = (): string => mintUnsubscribeToken({ shopId: SHOP, userId: USER }, NOW, key);

/** Replaces one dot-separated part of a token, keeping the rest (mac included) as minted. */
function swapPart(token: string, index: number, value: string): string {
  const parts = token.split(".");
  parts[index] = value;
  return parts.join(".");
}

describe("[P3-12] weekly email one-click unsubscribe token (plan weekly-unsubscribe §1)", () => {
  it("[P3-12] a minted token verifies to its shop and owner, and has the documented shape", () => {
    const token = mint();
    expect(token).toMatch(UNSUBSCRIBE_TOKEN_SHAPE);
    expect(token.startsWith(`v1.${SHOP}.${USER}.`)).toBe(true);
    const verified = verifyUnsubscribeToken(token, NOW, key);
    // P3-14: the mint time comes back too, so a token older than the email's last re-enable can be refused.
    expect(verified).toEqual({
      shopId: SHOP,
      userId: USER,
      issuedAtSec: Math.floor(NOW.getTime() / 1000),
    });
  });

  it("[P3-12] the mac is a full HMAC-SHA256 over a purpose-labelled string", () => {
    const token = mint();
    const [, , , iat, mac] = token.split(".");
    const expected = createHmac("sha256", key)
      .update(`weekly-unsubscribe|v1|${SHOP}|${USER}|${String(iat)}`)
      .digest("base64url");
    expect(mac).toBe(expected);
    expect(mac).toHaveLength(43);
  });

  it("[P3-12] tampering with any field is refused", () => {
    const token = mint();
    const mac = token.split(".")[4] ?? "";
    const flipped = `${mac.slice(0, -1)}${mac.endsWith("A") ? "B" : "A"}`;
    for (const bad of [
      swapPart(token, 0, "v2"),
      swapPart(token, 1, OTHER),
      swapPart(token, 2, OTHER),
      swapPart(token, 3, String(Math.floor(NOW.getTime() / 1000) - 1)),
      swapPart(token, 4, flipped),
    ]) {
      expect(verifyUnsubscribeToken(bad, NOW, key)).toBeNull();
    }
  });

  it("[P3-12] a token made with another key (another purpose or a rotated master key) is refused", () => {
    const token = mintUnsubscribeToken({ shopId: SHOP, userId: USER }, NOW, otherKey);
    expect(verifyUnsubscribeToken(token, NOW, key)).toBeNull();
  });

  it("[P3-12] expires after 60 days; a little clock skew is tolerated, a future token is not", () => {
    const token = mint();
    expect(UNSUBSCRIBE_TOKEN_TTL_SEC).toBe(60 * 24 * 3600);
    expect(verifyUnsubscribeToken(token, at(UNSUBSCRIBE_TOKEN_TTL_SEC), key)).not.toBeNull();
    expect(verifyUnsubscribeToken(token, at(UNSUBSCRIBE_TOKEN_TTL_SEC + 1), key)).toBeNull();
    // Minted on a server whose clock runs 4 min ahead: fine. 6 min ahead: refused.
    const ahead4 = mintUnsubscribeToken({ shopId: SHOP, userId: USER }, at(4 * 60), key);
    const ahead6 = mintUnsubscribeToken({ shopId: SHOP, userId: USER }, at(6 * 60), key);
    expect(verifyUnsubscribeToken(ahead4, NOW, key)).not.toBeNull();
    expect(verifyUnsubscribeToken(ahead6, NOW, key)).toBeNull();
  });

  it("[P3-12] badly shaped input is refused before any HMAC (no throw)", () => {
    const token = mint();
    for (const bad of [
      "",
      "v1",
      `${token}.extra`,
      ` ${token}`,
      token.toUpperCase(),
      token.replace(SHOP, "not-a-uuid"),
      swapPart(token, 3, "12ab"),
      swapPart(token, 3, "0"),
      swapPart(token, 4, "short"),
      swapPart(token, 4, `${"A".repeat(42)}=`),
      "x".repeat(5000),
    ]) {
      expect(verifyUnsubscribeToken(bad, NOW, key)).toBeNull();
    }
    expect(verifyUnsubscribeToken(undefined, NOW, key)).toBeNull();
    expect(verifyUnsubscribeToken(["a", "b"], NOW, key)).toBeNull();
  });

  it("[P3-12] minting refuses ids that aren't UUIDs (the ids are server-generated, never user input)", () => {
    expect(() => mintUnsubscribeToken({ shopId: "shop.a", userId: USER }, NOW, key)).toThrow();
    expect(() => mintUnsubscribeToken({ shopId: SHOP, userId: "" }, NOW, key)).toThrow();
  });

  it("[P3-12] ids are compared in lower case, so an upper-case mint still verifies to the same ids", () => {
    const token = mintUnsubscribeToken(
      { shopId: SHOP.toUpperCase(), userId: USER.toUpperCase() },
      NOW,
      key,
    );
    expect(verifyUnsubscribeToken(token, NOW, key)).toEqual({
      shopId: SHOP,
      userId: USER,
      issuedAtSec: Math.floor(NOW.getTime() / 1000),
    });
  });
});
