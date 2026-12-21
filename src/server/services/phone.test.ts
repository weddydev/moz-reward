import { describe, expect, it } from "vitest";
import { COUNTRY_CODES } from "@/lib/countries";
import {
  formatRevealed,
  formatUkNational,
  maskPhone,
  parseJoinMobile,
  parseMobile,
  phoneBlindIndexWith,
  phoneForEdit,
} from "./phone";

/** Demo mode off, so always in production: the UK is the only country. */
const UK_ONLY = { defaultCountry: "GB", allowed: ["GB"] } as const;

describe("[P1-04] UK mobile numbers (stored E.164)", () => {
  it.each([
    ["07400 123456", "+447400123456"],
    ["07400123456", "+447400123456"],
    ["+44 7400 123456", "+447400123456"],
    ["+44 (0)7400 123456", "+447400123456"],
    ["0044 7400 123456", "+447400123456"],
    ["  07400-123-456 ", "+447400123456"],
    // Crown Dependencies share +44 07 numbering (Guernsey, Isle of Man): accepted (DECISIONS 17 Nov).
    ["07781 123456", "+447781123456"],
    ["07624 123456", "+447624123456"],
  ])("accepts %s as %s", (input, e164) => {
    expect(parseMobile(input, UK_ONLY)).toEqual({ ok: true, e164, country: "GB" });
  });

  it.each([
    ["020 7123 4567", "landline"],
    ["+33 6 12 34 56 78", "French mobile"],
    ["+1 415 555 2671", "US number"],
    ["0740012345", "too short"],
    ["074001234567", "too long"],
    ["", "empty"],
    ["not a number", "letters"],
    ["0800 123 4567", "freephone"],
    ["07400 123456 ext. 2", "extension"],
    ["7".repeat(40), "absurdly long"],
  ])("rejects %s (%s) with the UK-only message", (input) => {
    expect(parseMobile(input, UK_ONLY)).toEqual({ ok: false, reason: "not-mobile" });
  });

  it("masks all but the last three digits", () => {
    expect(maskPhone("+447400123456")).toBe("07••• •••456");
  });

  it("the blind index is stable for the same number and differs per number and per key", () => {
    const k = Buffer.alloc(32, 3);
    const a = phoneBlindIndexWith(k, "+447400123456");
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(phoneBlindIndexWith(k, "+447400123456")).toBe(a);
    expect(phoneBlindIndexWith(k, "+447400123457")).not.toBe(a);
    expect(phoneBlindIndexWith(Buffer.alloc(32, 4), "+447400123456")).not.toBe(a);
  });
});

describe("[P4-03] a revealed number as people write it", () => {
  it("UK mobiles in national format; anything else stays E.164", () => {
    expect(formatUkNational("+447700900123")).toBe("07700 900123");
    expect(formatUkNational("+447400123456")).toBe("07400 123456");
    expect(formatUkNational("+33612345678")).toBe("+33612345678");
    expect(formatUkNational("not a number")).toBe("not a number");
  });
});

describe("[DI-02] a stored number shown again", () => {
  // UK numbers read exactly as before; the others carry their country code.
  it.each([
    ["+447400123456", "07400 123456", "+44 7400 123456", "07••• •••456"],
    ["+447781123456", "07781 123456", "+44 7781 123456", "07••• •••456"],
    ["+966501234567", "+966 50 123 4567", "+966 50 123 4567", "+966 05••• •••567"],
    ["+919876543210", "+91 98765 43210", "+91 98765 43210", "+91 09••• •••210"],
    ["+917400123456", "+91 74001 23456", "+91 74001 23456", "+91 07••• •••456"],
    ["+923012345678", "+92 301 2345678", "+92 301 2345678", "+92 03••• •••678"],
    // Never ours: as stored, as before.
    ["+33612345678", "+33612345678", "+33612345678", "+3••• •••678"],
  ])("%s", (e164, edit, revealed, masked) => {
    expect(phoneForEdit(e164)).toBe(edit);
    expect(formatRevealed(e164)).toBe(revealed);
    expect(maskPhone(e164)).toBe(masked);
  });

  it("the edit form's own text reads back as the same number, demo mode on (item 1)", () => {
    for (const e164 of [
      "+447400123456",
      "+447781123456",
      "+966501234567",
      "+917400123456",
      "+919876543210",
      "+923012345678",
    ])
      expect(
        parseMobile(phoneForEdit(e164), { defaultCountry: "GB", allowed: COUNTRY_CODES }),
      ).toMatchObject({ ok: true, e164 });
  });

  it("a revealed number that isn't a mobile of ours stays as stored (P2-03)", () => {
    expect(formatRevealed("+447700900321")).toBe("+44 7700 900321");
    expect(formatRevealed("+4420")).toBe("+4420");
  });
});

describe("[DI-02] mobiles from the UK, Saudi Arabia, India and Pakistan", () => {
  const all = COUNTRY_CODES;
  const at = (defaultCountry: (typeof COUNTRY_CODES)[number]) => ({ defaultCountry, allowed: all });
  const NOT_MOBILE = { ok: false, reason: "not-mobile" };
  const NEEDS_CODE = { ok: false, reason: "country-code" };

  // Recorded from the code before DI-02 (key: 32 bytes of 0x03): a change here would lose every existing customer.
  it.each([
    [
      "07400 123456",
      "+447400123456",
      "e3d4ffbc401cb2f8716091abc528a48160ffe15623d2a8f9628f1869b9a0a4be",
    ],
    [
      "07781 123456",
      "+447781123456",
      "96d74cbf6349f2d3a71b0df70be88fee9bb36aee4157972b2f6915c5c21568e5",
    ],
    [
      "07624 123456",
      "+447624123456",
      "4125ba095243d7750efcda9658bca8ab155d4fb6776705dce0e5ff3e630706d4",
    ],
    [
      "+44 (0)7797 123456",
      "+447797123456",
      "a41f6ab921e710c82bcfb89999fe0a33ddd4bbf0f3a78c1ab897c54898cb7f28",
    ],
  ])(
    "UK (and Crown Dependencies) %s: same E.164 and blind index as before, demo mode on or off",
    (input, e164, hash) => {
      for (const allowed of [["GB"] as const, all]) {
        const parsed = parseMobile(input, { defaultCountry: "GB", allowed });
        expect(parsed).toEqual({ ok: true, e164, country: "GB" });
      }
      expect(phoneBlindIndexWith(Buffer.alloc(32, 3), e164)).toBe(hash);
    },
  );

  it.each([
    ["SA", "050 123 4567", "+966501234567", "SA"],
    ["SA", "501234567", "+966501234567", "SA"],
    ["SA", "\u0660\u0665\u0660\u0661\u0662\u0663\u0664\u0665\u0666\u0667", "+966501234567", "SA"],
    ["IN", "98765 43210", "+919876543210", "IN"],
    ["IN", "098765 43210", "+919876543210", "IN"],
    ["IN", "6000012345", "+916000012345", "IN"],
    ["PK", "0301 2345678", "+923012345678", "PK"],
    [
      "PK",
      "\u06F0\u06F3\u06F0\u06F1\u06F2\u06F3\u06F4\u06F5\u06F6\u06F7\u06F8",
      "+923012345678",
      "PK",
    ],
    ["GB", "00966 50 123 4567", "+966501234567", "SA"],
    ["GB", "+966 (0)50 123 4567", "+966501234567", "SA"],
    ["GB", "0091 98765 43210", "+919876543210", "IN"],
    ["GB", "\uFF0B91 98765 43210", "+919876543210", "IN"],
    ["SA", "+44 7400 123456", "+447400123456", "GB"],
    ["PK", "+44 (0)7400 123456", "+447400123456", "GB"],
  ] as const)("at a %s shop %s is %s", (home, input, e164, country) => {
    expect(parseMobile(input, at(home))).toEqual({ ok: true, e164, country });
  });

  it.each([
    ["GB", "+1 415 555 2671", "a US number"],
    ["GB", "+7 916 123 45 67", "a Russian mobile"],
    ["SA", "+971 50 123 4567", "a UAE mobile"],
    ["SA", "011 234 5678", "a Riyadh landline"],
    ["IN", "011 2345 6789", "a Delhi landline"],
    ["PK", "021 3456 7890", "a Karachi landline"],
    ["GB", "020 7946 0018", "a London landline"],
    ["IN", "9876543210 ext 2", "an extension"],
    ["SA", "05012345", "too short"],
    ["IN", "+91 98765 43210 00000", "over the length cap"],
    ["SA", "", "empty"],
  ] as const)("refuses at a %s shop: %s (%s)", (home, input, _what) => {
    expect(parseMobile(input, at(home))).toEqual(NOT_MOBILE);
  });

  it("asks for the country code when the number is a mobile in another of the four", () => {
    expect(parseMobile("07400 123456", at("SA"))).toEqual(NEEDS_CODE);
    expect(parseMobile("07400 123456", at("PK"))).toEqual(NEEDS_CODE);
    expect(parseMobile("0501234567", at("GB"))).toEqual(NEEDS_CODE);
    expect(parseMobile("9876543210", at("GB"))).toEqual(NEEDS_CODE);
  });

  it("only the UK allowed (demo mode off): foreign numbers refused, and a local one is read as UK at any shop", () => {
    const off = { allowed: ["GB"] } as const;
    for (const input of ["+966501234567", "+919876543210", "+923012345678", "0501234567"])
      expect(parseMobile(input, { defaultCountry: "SA", ...off })).toEqual(NOT_MOBILE);
    expect(parseJoinMobile("07400 123456", { defaultCountry: "IN", ...off })).toEqual({
      ok: true,
      e164: "+447400123456",
      country: "GB",
    });
  });

  it("the same digits in two countries are two numbers with two blind indexes", () => {
    const k = Buffer.alloc(32, 3);
    const hashes = (["GB", "IN"] as const).map((home) => {
      const p = parseMobile("7400 123456", at(home));
      return p.ok ? phoneBlindIndexWith(k, p.e164) : "refused";
    });
    expect(new Set(hashes).size).toBe(2);
    expect(hashes).not.toContain("refused");
  });

  describe("on the join sheet (design check item 2)", () => {
    it.each(["07400 123456", "(07400) 123456", "(0)7400 123456", "\u0660\u0667400123456"])(
      "at an Indian shop %s is a mobile in both countries: asks for the code",
      (input) => {
        expect(parseMobile(input, at("IN"))).toMatchObject({ ok: true, country: "IN" });
        expect(parseJoinMobile(input, at("IN"))).toEqual(NEEDS_CODE);
      },
    );

    it.each([
      ["IN", "7400 123456", "+917400123456"],
      ["IN", "+91 07400 123456", "+917400123456"],
      ["IN", "0091 7400 123456", "+917400123456"],
      ["IN", "+44 7400 123456", "+447400123456"],
      ["IN", "0044 7400 123456", "+447400123456"],
      ["IN", "098765 43210", "+919876543210"],
      ["SA", "0501234567", "+966501234567"],
      ["PK", "03012345678", "+923012345678"],
      ["GB", "07400 123456", "+447400123456"],
    ] as const)("at a %s shop %s joins as %s", (home, input, e164) => {
      expect(parseJoinMobile(input, at(home))).toMatchObject({ ok: true, e164 });
    });
  });
});
