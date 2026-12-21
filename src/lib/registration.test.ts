import { describe, expect, it } from "vitest";
import { COUNTRY_CODES, type CountryCode } from "./countries";
import { normalisePostcode } from "./postcode";
import {
  APPLICATION_LIMITS,
  APPLICATION_MESSAGES,
  COMPANY_NUMBER_MESSAGE,
  PIN_REQUIRED,
  resolveCountry,
  NAME_NO_LINK,
  type ApplicationInput,
  normaliseApplicationEmail,
  normaliseCompaniesHouseNumber,
  validateApplication,
  validateGoogleBusinessLink,
} from "./registration";

const valid = (over: Partial<ApplicationInput> = {}): ApplicationInput => ({
  businessName: "Brew & Bloom Café",
  tradingName: "",
  category: "cafe",
  ownerName: "Aisha Khan",
  email: "aisha@brewandbloom.co.uk",
  phone: "07911 123456",
  addressLine1: "123 Camden High St",
  addressLine2: "",
  town: "London",
  postcode: "nw1 7jr",
  pin: null,
  googleBusinessLink: "",
  companiesHouseNumber: "",
  plan: "monthly",
  termsAccepted: true,
  ...over,
});

const errorsOf = (input: ApplicationInput) => {
  const r = validateApplication(input);
  return r.ok ? {} : r.errors;
};

describe("[P2-08] application validation", () => {
  it("accepts a complete application and normalises it (phone E.164, postcode, email, empty optionals → null)", () => {
    const r = validateApplication(
      valid({ email: "  Aisha@BrewAndBloom.co.uk ", businessName: "  Brew   &  Bloom  " }),
    );
    expect(r).toEqual({
      ok: true,
      value: {
        businessName: "Brew & Bloom",
        tradingName: null,
        category: "cafe",
        ownerName: "Aisha Khan",
        email: "aisha@brewandbloom.co.uk",
        phone: "+447911123456",
        addressLine1: "123 Camden High St",
        addressLine2: null,
        town: "London",
        postcode: "NW1 7JR",
        pin: null,
        googleBusinessLink: null,
        companiesHouseNumber: null,
        plan: "monthly",
      },
    });
  });

  it("keeps optional fields optional: Google link, Companies House number, trading name and line 2 may be empty", () => {
    expect(
      validateApplication(
        valid({
          googleBusinessLink: "  ",
          companiesHouseNumber: " ",
          tradingName: "",
          addressLine2: "",
        }),
      ).ok,
    ).toBe(true);
  });

  it("reports every bad field at once, so the form can mark them all", () => {
    const errors = errorsOf(
      valid({
        businessName: " ",
        category: "spaceship",
        ownerName: "",
        email: "not-an-email",
        phone: "12345",
        addressLine1: "",
        town: "",
        postcode: "NOT A POSTCODE",
        companiesHouseNumber: "1234",
        googleBusinessLink: "javascript:alert(1)",
        // @ts-expect-error — the server receives whatever the client sends
        plan: "weekly",
        termsAccepted: false,
      }),
    );
    expect(Object.keys(errors).sort()).toEqual(
      [
        "addressLine1",
        "businessName",
        "category",
        "companiesHouseNumber",
        "email",
        "googleBusinessLink",
        "ownerName",
        "phone",
        "plan",
        "postcode",
        "termsAccepted",
        "town",
      ].sort(),
    );
  });

  it("refuses over-long text at each field's limit (one character over), and accepts it at the limit", () => {
    const at = "a".repeat(APPLICATION_LIMITS.businessName);
    expect(validateApplication(valid({ businessName: at })).ok).toBe(true);
    expect(errorsOf(valid({ businessName: `${at}a` }))).toHaveProperty("businessName");
    expect(
      errorsOf(valid({ tradingName: "t".repeat(APPLICATION_LIMITS.tradingName + 1) })),
    ).toHaveProperty("tradingName");
    expect(
      errorsOf(valid({ ownerName: "o".repeat(APPLICATION_LIMITS.ownerName + 1) })),
    ).toHaveProperty("ownerName");
    expect(
      errorsOf(valid({ addressLine1: "x".repeat(APPLICATION_LIMITS.addressLine + 1) })),
    ).toHaveProperty("addressLine1");
    expect(
      errorsOf(valid({ addressLine2: "x".repeat(APPLICATION_LIMITS.addressLine + 1) })),
    ).toHaveProperty("addressLine2");
    expect(errorsOf(valid({ town: "x".repeat(APPLICATION_LIMITS.town + 1) }))).toHaveProperty(
      "town",
    );
  });

  it("keeps HTML-looking input as plain text (escaped where it is shown, never stripped or run)", () => {
    const r = validateApplication(valid({ businessName: "<script>alert('x')</script>" }));
    expect(r.ok && r.value.businessName).toBe("<script>alert('x')</script>");
  });

  it("accepts UK landlines and mobiles in any common spelling, and refuses foreign numbers", () => {
    for (const phone of ["020 7946 0018", "+44 7911 234567", "(0161) 496 0000", "07911123456"]) {
      expect(validateApplication(valid({ phone })).ok, phone).toBe(true);
    }
    for (const phone of ["+1 202 555 0143", "+33 1 23 45 67 89", "0791112345", ""]) {
      expect(errorsOf(valid({ phone })), phone).toHaveProperty("phone");
    }
  });

  it("checks the pin is inside the UK when one is given", () => {
    expect(validateApplication(valid({ pin: { lat: 51.5413, lng: -0.1466 } })).ok).toBe(true);
    expect(errorsOf(valid({ pin: { lat: 48.8566, lng: 2.3522 } }))).toHaveProperty("pin");
    expect(errorsOf(valid({ pin: { lat: Number.NaN, lng: 0 } }))).toHaveProperty("pin");
  });
});

describe("[P2-08] email, Companies House number and Google link", () => {
  it("compares emails trimmed and lower-cased", () => {
    expect(normaliseApplicationEmail("  Owner@Example.CO.UK ")).toBe("owner@example.co.uk");
    expect(normaliseApplicationEmail("no-at-sign")).toBeNull();
    expect(normaliseApplicationEmail(`${"a".repeat(250)}@b.co`)).toBeNull();
  });

  it("takes 8-character Companies House numbers (digits, or a 2-character prefix + 6 digits)", () => {
    expect(normaliseCompaniesHouseNumber("01234567")).toBe("01234567");
    expect(normaliseCompaniesHouseNumber(" sc 123 456 ")).toBe("SC123456");
    expect(normaliseCompaniesHouseNumber("ni012345")).toBe("NI012345");
    expect(normaliseCompaniesHouseNumber("R0123456")).toBe("R0123456");
    for (const bad of ["1234567", "123456789", "SC12345A", "ABCDEFGH", "S!123456"]) {
      expect(normaliseCompaniesHouseNumber(bad), bad).toBeNull();
    }
  });

  it("takes only https links to Google (Maps, g.page, business profile short links)", () => {
    for (const ok of [
      "https://g.page/BrewBloom",
      "https://maps.app.goo.gl/abc123",
      "https://www.google.com/maps/place/Brew",
      "https://g.co/kgs/BrewBloom",
      "https://business.google.com/n/123",
      "https://www.google.co.uk/maps/place/Brew",
    ]) {
      expect(validateGoogleBusinessLink(ok), ok).toBe(ok);
    }
    for (const bad of [
      "http://g.page/BrewBloom",
      "javascript:alert(1)",
      "https://evil.example/g.page",
      "https://g.page.evil.example/x",
      "https://user:pw@g.page/x",
      "g.page/BrewBloom",
      `https://g.page/${"x".repeat(300)}`,
    ]) {
      expect(validateGoogleBusinessLink(bad), bad).toBeNull();
    }
  });

  it("shares the postcode normaliser with the settings page (NW1 7JR spelling)", () => {
    expect(normalisePostcode(" sw1a1aa")).toBe("SW1A 1AA");
    expect(normalisePostcode("12345")).toBeNull();
  });
});

describe("[P2-08] names carry no web address (SR-M2: the confirmation mail repeats them)", () => {
  it.each([
    ["businessName", "Cheap pills at evil.com"],
    ["businessName", "www.example.org café"],
    ["tradingName", "Visit https://phish.example"],
    ["ownerName", "Click bit.ly/abc"],
    ["ownerName", "Ada shop.co.uk"],
  ] as const)("%s %j is refused with its own message", (field, text) => {
    const r = validateApplication(valid({ [field]: text }));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors[field]).toBe(NAME_NO_LINK);
  });

  it.each(["St. Albans Bakery", "J.Smith & Sons", "No.1 Coffee", "Café 2.0", "A.N. Other Ltd"])(
    "%j is a fine name",
    (businessName) => {
      expect(validateApplication(valid({ businessName })).ok).toBe(true);
    },
  );
});

describe("[DI-01] a shop outside the UK (demo mode)", () => {
  const ALL = COUNTRY_CODES;
  const riyadh = { lat: 24.7136, lng: 46.6753 };
  const saudi = (over: Partial<ApplicationInput> = {}): ApplicationInput =>
    valid({
      country: "SA",
      phone: "011 234 5678",
      postcode: "",
      pin: riyadh,
      companiesHouseNumber: "",
      ...over,
    });
  const check = (input: ApplicationInput, countries: readonly CountryCode[] = ALL) =>
    validateApplication(input, { countries });
  const errs = (input: ApplicationInput, countries: readonly CountryCode[] = ALL) => {
    const r = check(input, countries);
    return r.ok ? {} : r.errors;
  };

  it("accepts a Saudi, Indian and Pakistani application with no postal code and a pin in the country", () => {
    const cases = [
      { country: "SA", phone: "050 123 4567", pin: riyadh, e164: "+966501234567" },
      {
        country: "IN",
        phone: "98765 43210",
        pin: { lat: 28.6139, lng: 77.209 },
        e164: "+919876543210",
      },
      {
        country: "PK",
        phone: "0301 2345678",
        pin: { lat: 24.8607, lng: 67.0011 },
        e164: "+923012345678",
      },
    ] as const;
    for (const c of cases) {
      const r = check(saudi({ country: c.country, phone: c.phone, pin: c.pin }));
      expect(r.ok, c.country).toBe(true);
      if (!r.ok) continue;
      expect(r.value).toMatchObject({ phone: c.e164, postcode: null, pin: c.pin });
      expect(resolveCountry(c.country, ALL)).toBe(c.country);
    }
  });

  it("refuses every country but the UK when demo mode is off, and a tampered code always", () => {
    expect(errs(saudi(), ["GB"])).toMatchObject({ country: APPLICATION_MESSAGES.country });
    for (const bad of ["US", "sa", "", " GB", "GBR"]) {
      expect(errs(saudi({ country: bad })), bad).toMatchObject({
        country: APPLICATION_MESSAGES.country,
      });
    }
  });

  it("reads a missing country as the UK (a page from before DI-01)", () => {
    const { country: _c, ...noCountry } = valid();
    expect(validateApplication(noCountry as ApplicationInput).ok).toBe(true);
    expect(resolveCountry(undefined)).toBe("GB");
    expect(resolveCountry(undefined, ALL)).toBe("GB");
    expect(resolveCountry("SA")).toBeNull();
    expect(resolveCountry("sa", ALL)).toBeNull();
  });

  it("asks for the pin, and refuses one outside the country", () => {
    expect(errs(saudi({ pin: null }))).toEqual({ pin: PIN_REQUIRED });
    expect(errs(saudi({ pin: { lat: 51.5074, lng: -0.1278 } }))).toEqual({
      pin: "The pin isn't in Saudi Arabia.",
    });
    expect(errs(saudi({ country: "PK", phone: "0301 2345678" }))).toEqual({
      pin: "The pin isn't in Pakistan.",
    });
  });

  it("format-checks a postal code only when one is typed", () => {
    const r = check(saudi({ postcode: " 12271 " }));
    expect(r.ok && r.value.postcode).toBe("12271");
    expect(errs(saudi({ postcode: "1227" }))).toEqual({
      postcode: "Enter a 5-digit postal code, like 12271, or leave it empty.",
    });
    expect(
      errs(
        saudi({
          country: "IN",
          phone: "98765 43210",
          pin: { lat: 28.6, lng: 77.2 },
          postcode: "NW1 7JR",
        }),
      ),
    ).toEqual({
      postcode: "Enter a 6-digit PIN code, like 110001, or leave it empty.",
    });
  });

  it("takes the business phone in the shop's country only", () => {
    expect(errs(saudi({ phone: "07911 123456" }))).toEqual({
      phone: "Enter a Saudi Arabia phone number, like 011 234 5678 or 050 123 4567.",
    });
  });

  it("takes a company registration number as free text, upper-cased, up to 30 characters", () => {
    const cin = "u72900ka2010ptc123456";
    const r = check(
      saudi({
        country: "IN",
        phone: "98765 43210",
        pin: { lat: 28.6, lng: 77.2 },
        companiesHouseNumber: cin,
      }),
    );
    expect(r.ok && r.value.companiesHouseNumber).toBe("U72900KA2010PTC123456");
    expect(errs(saudi({ companiesHouseNumber: "1".repeat(31) }))).toEqual({
      companiesHouseNumber: COMPANY_NUMBER_MESSAGE,
    });
    expect(errs(saudi({ companiesHouseNumber: "<b>1010</b>" }))).toEqual({
      companiesHouseNumber: COMPANY_NUMBER_MESSAGE,
    });
  });

  it("keeps the UK rules when the country goes back to the UK", () => {
    expect(errs(valid({ country: "GB", postcode: "" }))).toEqual({
      postcode: APPLICATION_MESSAGES.postcode,
    });
    expect(errs(valid({ country: "GB", pin: riyadh }))).toEqual({ pin: APPLICATION_MESSAGES.pin });
    expect(errs(valid({ country: "GB", phone: "050 123 4567" }))).toEqual({
      phone: APPLICATION_MESSAGES.phone,
    });
    expect(check(valid({ country: "GB" })).ok).toBe(true);
  });
});
