import { describe, expect, it } from "vitest";
import {
  MAX_CLOSURES,
  MAX_WINDOWS_PER_DAY,
  normaliseVatNumber,
  validateClosures,
  validateHours,
  validatePlaceId,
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
