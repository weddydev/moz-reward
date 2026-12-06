import { describe, expect, it } from "vitest";
import { INVITE_REF_MAX, inviteRef, landingJoinPath, referralLink } from "./referral-invite";

describe("[P3-11] invite links", () => {
  it("build the shop's landing link carrying the code", () => {
    expect(referralLink("https://moz.example", "ABC234", "ABCDEFGH23")).toBe(
      "https://moz.example/s/ABC234?ref=ABCDEFGH23",
    );
  });

  it("keep a `?ref=` value as typed (the server decides what it is) when it is short printable text", () => {
    expect(inviteRef("ABCDEFGH23")).toBe("ABCDEFGH23");
    expect(inviteRef("  abcd-efgh-23 ")).toBe("abcd-efgh-23");
    // A tampered value is still carried: the join flags an unknown code rather than dropping it silently.
    expect(inviteRef("NOTACODE!")).toBe("NOTACODE!");
    expect(inviteRef("x".repeat(INVITE_REF_MAX))).toBe("x".repeat(INVITE_REF_MAX));
  });

  it("drop a missing, repeated, empty, over-long or control-character value", () => {
    expect(inviteRef(undefined)).toBeNull();
    expect(inviteRef(["ABCDEFGH23", "ABCDEFGH24"])).toBeNull();
    expect(inviteRef("   ")).toBeNull();
    expect(inviteRef("x".repeat(INVITE_REF_MAX + 1))).toBeNull();
    expect(inviteRef("ABCD\nEFGH23")).toBeNull();
    expect(inviteRef("ABCDÉFGH23")).toBeNull();
  });

  it("send the visitor back to the join sheet with the code kept (through sign-in and join)", () => {
    expect(landingJoinPath("ABC234", null)).toBe("/s/ABC234?join=1");
    expect(landingJoinPath("ABC234", "ABCDEFGH23")).toBe("/s/ABC234?join=1&ref=ABCDEFGH23");
    expect(landingJoinPath("ABC234", "a b&c=d")).toBe("/s/ABC234?join=1&ref=a+b%26c%3Dd");
  });
});
