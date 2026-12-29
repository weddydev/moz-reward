import { describe, expect, it, vi } from "vitest";
import { type CountryCode, COUNTRY_CODES } from "@/lib/countries";
import { type OwnCountry, countryCookie, homeCountry, offersCountry } from "./country";

const ALL = COUNTRY_CODES;
const joined = (country: string, day: number): OwnCountry => ({
  country,
  joinedAt: new Date(Date.UTC(2026, 11, day)),
});
const pick = (
  over: Partial<{
    address: string | string[];
    cookie: string;
    own: OwnCountry[];
    on: readonly CountryCode[];
  }>,
): Promise<CountryCode> =>
  offersCountry({
    address: over.address,
    cookie: over.cookie,
    on: over.on ?? ALL,
    own: () => Promise.resolve(over.own ?? []),
  });

describe("[IC-2] which country /offers shows", () => {
  it("[IC-2] the address, then the cookie, then the customer's own shops, then the UK", async () => {
    const own = [joined("PK", 1)];
    expect(await pick({ address: "SA", cookie: "IN", own })).toBe("SA");
    expect(await pick({ cookie: "IN", own })).toBe("IN");
    expect(await pick({ own })).toBe("PK");
    expect(await pick({})).toBe("GB");
    expect(await pick({ address: "GB", cookie: "IN", own })).toBe("GB");
  });

  it("[IC-2] a code that is unknown, not exact or switched off is skipped, wherever it comes from", async () => {
    for (const junk of ["sa", " SA", "SA ", "US", "", "SA,IN", "__proto__", "%53A", '"SA"']) {
      expect(await pick({ address: junk, cookie: "IN" }), `address ${junk}`).toBe("IN");
      expect(await pick({ cookie: junk, own: [joined("PK", 1)] }), `cookie ${junk}`).toBe("PK");
    }
    expect(await pick({ address: ["SA", "IN"], cookie: "PK" })).toBe("PK");
    const on: CountryCode[] = ["GB", "PK"];
    expect(await pick({ address: "SA", cookie: "IN", own: [joined("PK", 1)], on })).toBe("PK");
    expect(await pick({ own: [joined("SA", 2), joined("SA", 3), joined("PK", 1)], on })).toBe("PK");
    expect(await pick({ own: [joined("SA", 2)], on })).toBe("GB");
  });

  it("[IC-2] most shops wins; a tie goes to the country joined last", () => {
    expect(homeCountry([joined("SA", 1), joined("GB", 9), joined("SA", 2)], ALL)).toBe("SA");
    expect(homeCountry([joined("SA", 5), joined("GB", 9)], ALL)).toBe("GB");
    expect(homeCountry([joined("GB", 5), joined("SA", 9)], ALL)).toBe("SA");
    expect(
      homeCountry([joined("IN", 1), joined("PK", 8), joined("IN", 9), joined("PK", 2)], ALL),
    ).toBe("IN");
    expect(homeCountry([], ALL)).toBeNull();
  });

  it("[IC-2] the customer's shops are read only when nothing was chosen and there is a choice", async () => {
    const own = vi.fn(() => Promise.resolve([joined("PK", 1)]));
    await offersCountry({ address: "SA", cookie: undefined, on: ALL, own });
    await offersCountry({ address: undefined, cookie: "SA", on: ALL, own });
    expect(await offersCountry({ address: "PK", cookie: "PK", on: ["GB"], own })).toBe("GB");
    expect(own).not.toHaveBeenCalled();
    expect(await offersCountry({ address: undefined, cookie: undefined, on: ALL, own })).toBe("PK");
    expect(own).toHaveBeenCalledOnce();
  });

  it("[IC-2] the cookie holds the code alone: this host only, 180 days, Lax, Secure on https", () => {
    expect(countryCookie("IN", true)).toBe(
      "moz-country=IN; Path=/; Max-Age=15552000; SameSite=Lax; Secure",
    );
    expect(countryCookie("GB", false)).toBe(
      "moz-country=GB; Path=/; Max-Age=15552000; SameSite=Lax",
    );
  });
});
