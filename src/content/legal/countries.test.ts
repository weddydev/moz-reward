import { describe, expect, it } from "vitest";
import { COUNTRIES, COUNTRY_CODES } from "@/lib/countries";
import { findLegalPage, LEGAL_PAGES } from ".";
import { OPERATOR } from "./operator";
import { legalPageText } from "./text";
import type { LegalSection } from "./types";

/**
 * IC-4 step A: the Privacy Policy, Terms of Use and Shop Terms each have a section for every shop country outside the
 * UK, and the same pages no longer say what is only true in the UK as if it held everywhere.
 */
const ABROAD = COUNTRY_CODES.filter((c) => c !== "GB");
const PAGES = ["privacy-policy", "terms-of-use", "shop-terms"] as const;

const page = (slug: string) => {
  const found = findLegalPage(slug);
  if (!found) throw new Error(`${slug} missing`);
  return found;
};
const sectionText = (s: LegalSection): string =>
  s.blocks.map((b) => (b.kind === "list" ? b.items.join("\n") : b.text)).join("\n");
const countrySections = (slug: string, name: string) =>
  page(slug).sections.filter((s) => s.heading.includes(name));
const countryText = (slug: string, code: (typeof ABROAD)[number]): string =>
  countrySections(slug, COUNTRIES[code].name).map(sectionText).join("\n");

describe("[IC-4] legal texts per country", () => {
  it("[IC-4] each of the three pages has one section per country and stays a draft", () => {
    for (const slug of PAGES) {
      expect(page(slug).draft, slug).toBe(true);
      for (const code of ABROAD)
        expect(countrySections(slug, COUNTRIES[code].name), `${slug} ${code}`).toHaveLength(1);
      const headings = page(slug).sections.map((s) => s.heading);
      expect(new Set(headings).size, `${slug}: no repeated heading`).toBe(headings.length);
    }
  });

  it("[IC-4] no page names another country; the United States and Europe only as places of storage", () => {
    const others =
      /\b(Bangladesh|Sri Lanka|Nepal|Afghanistan|Iran|Iraq|Oman|Qatar|Bahrain|Kuwait|Yemen|Jordan|Egypt|Turkey|China|United Arab Emirates|UAE|Dubai|France|Germany|Ireland|Spain|Italy|Canada|Australia|America)\b/;
    for (const p of Object.values(LEGAL_PAGES)) {
      if (!p) continue;
      expect(others.exec(legalPageText(p))?.[0], p.slug).toBeUndefined();
      if (p.slug !== "privacy-policy")
        expect(legalPageText(p), p.slug).not.toMatch(/United States|\bEurope/);
    }
  });

  it("[IC-4] privacy: who is responsible, where the data is, the rights and how to complain, per country", () => {
    for (const code of ABROAD) {
      const t = countryText("privacy-policy", code);
      for (const words of [
        OPERATOR.legalName,
        OPERATOR.privacyContactName,
        OPERATOR.privacyEmail,
        "London",
        "Europe",
        "United States",
        "18 or over",
      ])
        expect(t, `${code}: ${words}`).toContain(words);
    }
    expect(countryText("privacy-policy", "SA")).toContain("SDAIA");
    expect(countryText("privacy-policy", "SA")).toContain("90 days");
    expect(countryText("privacy-policy", "IN")).toMatch(
      /From 13 May 2027[^.]*Data Protection Board of India/,
    );
    // No general data protection law there yet, so no regulator is named (docs/plans/countries.md).
    expect(countryText("privacy-policy", "PK")).not.toMatch(/Commission|Authority|Board/);
  });

  it("[IC-4] terms: 18 and over, how gold is earned, redeemed and expires, and local consumer rights", () => {
    for (const code of ABROAD) {
      const t = countryText("terms-of-use", code);
      for (const words of ["18 or over", "earn", "one-time code", "90 days", "expire", "consumer"])
        expect(t, `${code}: ${words}`).toContain(words);
      expect(t, code).toContain("The Market is open in the UK only");
    }
  });

  it("[IC-4] Shop Terms: applicant 18 or over, fee in the shop's currency, taxes, local duties", () => {
    const currency = { SA: "Saudi riyals", IN: "Indian rupees", PK: "Pakistani rupees" } as const;
    for (const code of ABROAD) {
      const t = countryText("shop-terms", code);
      for (const words of ["18 or over", currency[code], "tax"])
        expect(t, `${code}: ${words}`).toContain(words);
      expect(t, code).toMatch(/may act for the business/);
    }
    expect(countryText("shop-terms", "SA")).toContain("within 72 hours");
    expect(legalPageText(page("shop-terms"))).toMatch(
      /A shop in the UK confirms it has paid the ICO data protection fee/,
    );
  });

  it("[IC-4] the shared texts say what is UK only: age, phone number, the Market, the paid label", () => {
    const privacy = legalPageText(page("privacy-policy"));
    const terms = legalPageText(page("terms-of-use"));
    const shop = legalPageText(page("shop-terms"));
    for (const t of [privacy, terms]) {
      expect(t).not.toContain("UK mobile number (");
      expect(t).not.toContain("your own UK mobile number");
      expect(t).toMatch(/outside the UK, or your mobile number isn't a UK one, you must be 18/);
      expect(t).toContain("UK only");
    }
    for (const t of [terms, shop]) {
      expect(t).toContain('"Featured · Ad"');
      expect(t).not.toContain('"Featured"');
    }
    expect(legalPageText(page("marketplace-rules"))).toContain("open in the UK only");
  });

  it("[IC-4] the privacy contact is a role, not an invented person, named beside the address in the shared text", () => {
    expect(OPERATOR.privacyContactName).toBe("Privacy team");
    const shared = page("privacy-policy").sections.filter(
      (s) => s.heading === "Who is responsible" || s.heading === "Complaints",
    );
    expect(shared).toHaveLength(2);
    for (const s of shared) {
      expect(sectionText(s), s.heading).toContain(OPERATOR.privacyContactName);
      expect(sectionText(s), s.heading).toContain(OPERATOR.privacyEmail);
    }
  });
});
