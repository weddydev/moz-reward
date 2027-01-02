import { parsePhoneNumberFromString } from "libphonenumber-js/max";
import { describe, expect, it } from "vitest";
import { QUICK_PICKS } from "./requests";
import {
  distanceMetres,
  isPremiumPhone,
  MAX_CLOSURES,
  MAX_WINDOWS_PER_DAY,
  normaliseVatNumber,
  PROFILE_LIMITS,
  SHOP_CATEGORIES,
  validateClosures,
  validateHours,
  phoneE164,
  ukPhoneE164,
  validatePin,
  validatePlaceId,
  validateProfile,
  validateQuickPicks,
} from "./shop-settings";

/** Builds a valid 9-digit UK VAT number from 7 digits with the given scheme (mod 97 or 9755). */
function ukVat(seven: string, scheme: "97" | "9755"): string {
  let sum = 0;
  for (let i = 0; i < 7; i++) sum += Number(seven.charAt(i)) * (8 - i);
  const offset = scheme === "9755" ? 55 : 0;
  const check = (97 - ((sum + offset) % 97)) % 97;
  return `${seven}${String(check).padStart(2, "0")}`;
}

describe("[P2-05] VAT number", () => {
  it("accepts a standard 9-digit number under both check schemes, with or without GB and spaces", () => {
    const a = ukVat("1234567", "97");
    const b = ukVat("1000000", "9755");
    expect(normaliseVatNumber(`GB ${a.slice(0, 3)} ${a.slice(3, 7)} ${a.slice(7)}`)).toEqual({
      ok: true,
      value: `GB${a}`,
    });
    expect(normaliseVatNumber(b)).toEqual({ ok: true, value: `GB${b}` });
    expect(normaliseVatNumber(` gb${b} `)).toEqual({ ok: true, value: `GB${b}` });
  });

  it("accepts a 12-digit branch number when its first nine digits check out", () => {
    const base = ukVat("7654321", "97");
    expect(normaliseVatNumber(`GB${base}001`)).toEqual({ ok: true, value: `GB${base}001` });
  });

  it("accepts government (GD 000–499) and health authority (HA 500–999) numbers only in range", () => {
    expect(normaliseVatNumber("GBGD001")).toEqual({ ok: true, value: "GBGD001" });
    expect(normaliseVatNumber("GBHA599")).toEqual({ ok: true, value: "GBHA599" });
    expect(normaliseVatNumber("GBGD500").ok).toBe(false);
    expect(normaliseVatNumber("GBHA499").ok).toBe(false);
  });

  it("refuses a wrong check digit, wrong length, letters and other countries", () => {
    const good = ukVat("1234567", "97");
    const bad = `${good.slice(0, 7)}${String((Number(good.slice(7)) + 1) % 100).padStart(2, "0")}`;
    for (const input of [bad, "12345678", "1234567890", "GB12345678A", "DE123456789", "", "GB"]) {
      expect(normaliseVatNumber(input), input).toEqual({ ok: false, error: "vat_invalid" });
    }
  });

  it("an empty value clears the field (VAT is optional)", () => {
    expect(normaliseVatNumber("   ", { allowEmpty: true })).toEqual({ ok: true, value: null });
  });
});

describe("[P2-05] Google Place ID", () => {
  it("accepts a typical Place ID and trims it", () => {
    expect(validatePlaceId("  ChIJN1t_tDeuEmsRUsoyG83frY4 ")).toEqual({
      ok: true,
      value: "ChIJN1t_tDeuEmsRUsoyG83frY4",
    });
  });

  it("refuses URLs, spaces, short strings and over-long strings", () => {
    for (const input of [
      "https://maps.google.com/?cid=1",
      "ChIJ N1t",
      "short",
      "x".repeat(257),
      "ChIJ<script>",
    ]) {
      expect(validatePlaceId(input), input).toEqual({ ok: false, error: "place_id_invalid" });
    }
  });

  it("an empty value clears the field", () => {
    expect(validatePlaceId("")).toEqual({ ok: true, value: null });
  });
});

describe("[P2-05] opening hours", () => {
  it("accepts ordinary days, an overnight window and a closed day (no rows)", () => {
    const r = validateHours([
      { weekday: 1, opens: "08:00", closes: "12:00" },
      { weekday: 1, opens: "13:00", closes: "17:30" },
      { weekday: 5, opens: "18:00", closes: "02:00" },
      { weekday: 6, opens: "10:00", closes: "24:00" },
    ]);
    expect(r).toEqual({ ok: true });
  });

  it("refuses windows that overlap on the same day", () => {
    expect(
      validateHours([
        { weekday: 2, opens: "08:00", closes: "12:00" },
        { weekday: 2, opens: "11:00", closes: "14:00" },
      ]),
    ).toEqual({ ok: false, error: "hours_overlap", weekday: 2 });
  });

  it("refuses an overnight window that runs into the next day's first window", () => {
    expect(
      validateHours([
        { weekday: 5, opens: "20:00", closes: "03:00" },
        { weekday: 6, opens: "02:00", closes: "06:00" },
      ]),
    ).toEqual({ ok: false, error: "hours_overlap", weekday: 6 });
  });

  it("Sunday overnight wraps to Monday", () => {
    expect(
      validateHours([
        { weekday: 7, opens: "22:00", closes: "04:00" },
        { weekday: 1, opens: "03:00", closes: "09:00" },
      ]),
    ).toEqual({ ok: false, error: "hours_overlap", weekday: 1 });
  });

  it("windows that only touch are fine", () => {
    expect(
      validateHours([
        { weekday: 3, opens: "18:00", closes: "24:00" },
        { weekday: 4, opens: "00:00", closes: "02:00" },
        { weekday: 4, opens: "09:00", closes: "12:00" },
        { weekday: 4, opens: "12:00", closes: "15:00" },
      ]),
    ).toEqual({ ok: true });
  });

  it("refuses an empty window, a bad time, a bad weekday and too many windows", () => {
    expect(validateHours([{ weekday: 1, opens: "09:00", closes: "09:00" }])).toEqual({
      ok: false,
      error: "hours_invalid",
      weekday: 1,
    });
    expect(validateHours([{ weekday: 1, opens: "24:00", closes: "02:00" }])).toMatchObject({
      ok: false,
      error: "hours_invalid",
    });
    expect(validateHours([{ weekday: 1, opens: "9:00", closes: "17:00" }])).toMatchObject({
      ok: false,
      error: "hours_invalid",
    });
    expect(validateHours([{ weekday: 8, opens: "09:00", closes: "17:00" }])).toMatchObject({
      ok: false,
      error: "hours_invalid",
    });
    const many = Array.from({ length: MAX_WINDOWS_PER_DAY + 1 }, (_, i) => ({
      weekday: 2,
      opens: `0${i}:00`,
      closes: `0${i}:30`,
    }));
    expect(validateHours(many)).toEqual({ ok: false, error: "hours_too_many", weekday: 2 });
  });
});

describe("[P2-05] special closures", () => {
  const today = "2026-11-30";

  it("accepts future dates (incl. today and a DST change day) with an optional note", () => {
    expect(
      validateClosures(
        [
          { date: "2026-11-30", note: "Stocktake" },
          { date: "2027-03-28", note: null },
          { date: "2027-10-31" },
        ],
        today,
      ),
    ).toEqual({ ok: true });
  });

  it("refuses past dates, impossible dates, duplicates, long notes and too many closures", () => {
    expect(validateClosures([{ date: "2026-11-29" }], today)).toEqual({
      ok: false,
      error: "closure_past",
      date: "2026-11-29",
    });
    expect(validateClosures([{ date: "2027-02-30" }], today)).toMatchObject({
      error: "closure_invalid",
    });
    expect(validateClosures([{ date: "2027-01-01" }, { date: "2027-01-01" }], today)).toEqual({
      ok: false,
      error: "closure_duplicate",
      date: "2027-01-01",
    });
    expect(validateClosures([{ date: "2027-01-01", note: "x".repeat(121) }], today)).toMatchObject({
      error: "closure_invalid",
    });
    const many = Array.from({ length: MAX_CLOSURES + 1 }, (_, i) => ({
      date: new Date(Date.UTC(2027, 0, 1 + i)).toISOString().slice(0, 10),
    }));
    expect(validateClosures(many, today)).toEqual({ ok: false, error: "closure_too_many" });
  });
});

describe("[P2-05] profile", () => {
  const base = {
    name: "Bean & Leaf",
    tradingName: "",
    category: "cafe",
    description: "",
    phone: "",
  };

  it("accepts a valid profile and stores empty optional fields as null", () => {
    expect(validateProfile(base)).toEqual({
      ok: true,
      value: {
        name: "Bean & Leaf",
        tradingName: null,
        category: "cafe",
        description: null,
        phone: null,
      },
    });
  });

  it("trims and collapses whitespace in the name", () => {
    const r = validateProfile({ ...base, name: "  Bean   &  Leaf " });
    expect(r.ok && r.value.name).toBe("Bean & Leaf");
  });

  it.each([
    ["empty name", { name: "   " }, "name"],
    ["name too long", { name: "x".repeat(PROFILE_LIMITS.name + 1) }, "name"],
    [
      "trading name too long",
      { tradingName: "x".repeat(PROFILE_LIMITS.tradingName + 1) },
      "tradingName",
    ],
    ["unknown category", { category: "casino" }, "category"],
    [
      "description too long",
      { description: "x".repeat(PROFILE_LIMITS.description + 1) },
      "description",
    ],
    ["not a UK number", { phone: "+1 202 555 0100" }, "phone"],
    ["not a number", { phone: "call us" }, "phone"],
  ])("refuses %s", (_label, patch, field) => {
    const r = validateProfile({ ...base, ...patch });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.field).toBe(field);
  });

  it("stores a UK landline or mobile in E.164", () => {
    const land = validateProfile({ ...base, phone: "020 7946 0018" });
    expect(land.ok && land.value.phone).toBe("+442079460018");
    const mobile = validateProfile({ ...base, phone: "07400 123456" });
    expect(mobile.ok && mobile.value.phone).toBe("+447400123456");
  });

  it("every category has a label and the demo shops' categories are in the list", () => {
    for (const key of ["cafe", "bakery", "convenience", "beauty", "retail"])
      expect(SHOP_CATEGORIES).toHaveProperty(key);
  });
});

describe("[P2-05] quick picks", () => {
  it("accepts up to the limit, trims labels and keeps null prices", () => {
    expect(
      validateQuickPicks([
        { label: " Flat white ", pricePence: 320 },
        { label: "Croissant", pricePence: null },
      ]),
    ).toEqual({
      ok: true,
      value: [
        { label: "Flat white", pricePence: 320 },
        { label: "Croissant", pricePence: null },
      ],
    });
    expect(validateQuickPicks([])).toEqual({ ok: true, value: [] });
  });

  it.each([
    [
      "too many",
      Array.from({ length: QUICK_PICKS.max + 1 }, (_, i) => ({
        label: `Item ${String(i)}`,
        pricePence: null,
      })),
      "quick_picks_too_many",
    ],
    ["an empty label", [{ label: "  ", pricePence: 100 }], "quick_pick_invalid"],
    [
      "a label too long",
      [{ label: "x".repeat(QUICK_PICKS.labelMax + 1), pricePence: 100 }],
      "quick_pick_invalid",
    ],
    ["a zero price", [{ label: "Tea", pricePence: 0 }], "quick_pick_invalid"],
    ["a fractional price", [{ label: "Tea", pricePence: 1.5 }], "quick_pick_invalid"],
    ["a price over £10,000", [{ label: "Tea", pricePence: 1_000_001 }], "quick_pick_invalid"],
    [
      "the same label twice (any case)",
      [
        { label: "Tea", pricePence: 100 },
        { label: "tea", pricePence: 200 },
      ],
      "quick_pick_duplicate",
    ],
  ])("refuses %s", (_label, picks, error) => {
    const r = validateQuickPicks(picks);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toBe(error);
  });
});

describe("[P2-05] map pin", () => {
  const centre = { lat: 51.5413, lng: -0.1466 };

  it("accepts a pin near the postcode", () => {
    expect(validatePin({ lat: 51.542, lng: -0.145 }, centre)).toEqual({ ok: true });
  });

  it("refuses a pin further than the limit from the postcode", () => {
    // ~3.3 km north
    expect(validatePin({ lat: 51.5713, lng: -0.1466 }, centre)).toEqual({
      ok: false,
      error: "pin_too_far",
    });
  });

  it("without a postcode answer (postcodes.io down) a pin anywhere in the UK is accepted", () => {
    expect(validatePin({ lat: 57.1497, lng: -2.0943 }, null)).toEqual({ ok: true });
  });

  it.each([
    ["Paris", { lat: 48.8566, lng: 2.3522 }],
    ["not a number", { lat: Number.NaN, lng: 0 }],
  ])("refuses a pin outside the UK: %s", (_label, pin) => {
    expect(validatePin(pin, null)).toEqual({ ok: false, error: "pin_outside_uk" });
  });

  it("distanceMetres is symmetric and about right", () => {
    const d = distanceMetres(centre, { lat: 51.5713, lng: -0.1466 });
    expect(d).toBeGreaterThan(3_300);
    expect(d).toBeLessThan(3_400);
    expect(distanceMetres({ lat: 51.5713, lng: -0.1466 }, centre)).toBeCloseTo(d, 6);
  });
});

describe("[DI-01] a business phone in the shop's country", () => {
  it("reads a local-format number with the shop's country, landline or mobile, as E.164", () => {
    expect(phoneE164("011 234 5678", "SA")).toBe("+966112345678");
    expect(phoneE164("050 123 4567", "SA")).toBe("+966501234567");
    expect(phoneE164("98765 43210", "IN")).toBe("+919876543210");
    expect(phoneE164("011 2345 6789", "IN")).toBe("+911123456789");
    expect(phoneE164("0301 2345678", "PK")).toBe("+923012345678");
    expect(phoneE164("021 3456 7890", "PK")).toBe("+922134567890");
  });

  it("refuses a number from another country, even with its code typed", () => {
    expect(phoneE164("+44 7911 123456", "SA")).toBeNull();
    expect(phoneE164("+966 50 123 4567", "IN")).toBeNull();
    expect(phoneE164("+1 202 555 0143", "PK")).toBeNull();
    expect(phoneE164("+966 50 123 4567", "GB")).toBeNull();
  });

  it("keeps the UK rule exactly (Crown Dependencies included)", () => {
    for (const n of [
      "07911 123456",
      "020 7946 0018",
      "+44 7911 123456",
      "01481 712345",
      "12",
      "",
    ]) {
      expect(phoneE164(n, "GB")).toBe(ukPhoneE164(n));
    }
    expect(phoneE164("07911 123456", "GB")).toBe("+447911123456");
  });

  it("refuses rubbish and too-short numbers", () => {
    for (const code of ["SA", "IN", "PK"] as const) {
      expect(phoneE164("12", code)).toBeNull();
      expect(phoneE164("call me", code)).toBeNull();
    }
  });
});

describe("[P5-14] premium-rate numbers, never shown for others to call", () => {
  const premium = (typed: string, country: "GB" | "SA" | "IN" | "PK" = "GB"): boolean => {
    const e164 = phoneE164(typed, country);
    if (e164 === null) throw new Error(`${typed} is no phone number`);
    return isPremiumPhone(e164);
  };

  it.each([
    "0909 879 0000",
    "0900 123 4567",
    "0911 123 4567",
    "0982 123 4567",
    "+44 909 879 0000",
    "+44 (0)909 879 0000",
    "0044 909 879 0000",
    "070 1234 5678",
    "+44 70 1234 5678",
  ])("UK 09 and 070 are premium, however they are typed: %s", (typed) => {
    expect(premium(typed)).toBe(true);
  });

  it.each([
    "07911 123456",
    "07400 123456",
    "07100 123456",
    "+44 7911 123456",
    "020 7946 0018",
    "01909 500000",
    "01481 712345",
    "0300 123 4567",
    "0800 123 4567",
    "0808 157 0000",
    "0845 123 4567",
    "0871 200 0000",
  ])("mobiles, landlines, 080, 084 and 087 are not: %s", (typed) => {
    expect(premium(typed)).toBe(false);
  });

  it("outside the UK: exactly the numbers the full phone metadata calls premium", () => {
    for (const [typed, country, expected] of [
      ["925 123 456", "SA", true],
      ["920 012 345", "SA", false],
      ["050 123 4567", "SA", false],
      ["1861 123 456 789", "IN", true],
      ["1862 123 456 789", "IN", true],
      // A landline of area code 1862 starts the same and is shorter.
      ["01862 234567", "IN", false],
      ["1860 123 4567", "IN", false],
      ["98765 43210", "IN", false],
      ["0900 12345", "PK", true],
      ["0800 12345", "PK", false],
      ["0301 2345678", "PK", false],
    ] as const) {
      expect(premium(typed, country), typed).toBe(expected);
      const type = parsePhoneNumberFromString(typed, country)?.getType();
      expect(type === "PREMIUM_RATE", `${typed}: ${String(type)}`).toBe(expected);
    }
  });
});
