import { describe, expect, it } from "vitest";
import { LEGAL_PAGES } from "@/content/legal";
import { CONSENT_VERSION } from "@/lib/consent";
import {
  CONSENT_RECORD_KINDS,
  CONSENT_VERSION_HISTORY,
  consentVersionProblems,
  currentConsentVersions,
  isKnownConsentVersion,
  LEGACY_CONSENT_VERSION,
  resolveConsentVersion,
  SHOP_TERMS_VERSION,
} from "@/lib/consent-versions";
import { MARKETING_CONSENT_VERSION } from "@/lib/marketing-consent";
import { NOTIFICATION_CATEGORY_CONSENT_VERSION } from "@/lib/notification-preferences";

/**
 * P5-05 criterion "Consent versions": every wording version a stored consent record names (marketing opt-in,
 * notification categories, the analytics cookie, the Shop Terms) is in the registry, which keeps every version ever
 * shipped so a new wording only adds one. A record from before versions existed (NULL) reads as "v0", never an error.
 */
describe("[P5-05] consent wording versions", () => {
  it("the registry is consistent today: each kind's current version is its newest, no problems", () => {
    expect(consentVersionProblems()).toEqual([]);
    expect(currentConsentVersions()).toEqual({
      marketing: MARKETING_CONSENT_VERSION,
      "notification-category": NOTIFICATION_CATEGORY_CONSENT_VERSION,
      "analytics-cookie": String(CONSENT_VERSION),
      "shop-terms": LEGAL_PAGES["shop-terms"]?.version,
      "terms-of-use": LEGAL_PAGES["terms-of-use"]?.version,
    });
    expect(SHOP_TERMS_VERSION).toBe(LEGAL_PAGES["shop-terms"]?.version);
    for (const kind of CONSENT_RECORD_KINDS) {
      const history = CONSENT_VERSION_HISTORY[kind];
      expect(history.at(-1), kind).toBe(currentConsentVersions()[kind]);
      expect(new Set(history).size, `${kind}: no repeats`).toBe(history.length);
      for (const v of history) expect(v.length, `${kind} ${v}`).toBeGreaterThanOrEqual(1);
      for (const v of history) expect(v.length, `${kind} ${v}`).toBeLessThanOrEqual(32);
    }
  });

  it("changing a page's version without adding it to the history is named as a problem", () => {
    const page = LEGAL_PAGES["shop-terms"];
    if (!page) throw new Error("shop-terms page");
    const bumped = { ...LEGAL_PAGES, "shop-terms": { ...page, version: "2027-01-10" } };
    expect(consentVersionProblems(bumped)).toEqual([
      "shop-terms: the current version 2027-01-10 is not the newest in CONSENT_VERSION_HISTORY",
    ]);
    // A page missing from the registry is a problem too, never a crash.
    const { "shop-terms": _gone, ...without } = LEGAL_PAGES;
    expect(consentVersionProblems(without)).toEqual([
      "shop-terms: the page is missing from the legal registry",
    ]);
  });

  it("a new version is added, and records given to the earlier one still resolve", () => {
    const page = LEGAL_PAGES["shop-terms"];
    if (!page) throw new Error("shop-terms page");
    const bumped = { ...LEGAL_PAGES, "shop-terms": { ...page, version: "2027-01-10" } };
    const history = {
      ...CONSENT_VERSION_HISTORY,
      "shop-terms": [...CONSENT_VERSION_HISTORY["shop-terms"], "2027-01-10"],
    };
    expect(consentVersionProblems(bumped, history)).toEqual([]);
    expect(resolveConsentVersion("shop-terms", page.version, history)).toEqual({
      label: page.version,
      known: true,
    });
    expect(resolveConsentVersion("shop-terms", "2027-01-10", history).known).toBe(true);
  });

  it("[IC-4] the Shop Terms keep their first version beside the new one; the Terms of Use are a kind of their own", () => {
    expect(CONSENT_VERSION_HISTORY["shop-terms"]).toEqual(["2026-12-13", "2026-12-29"]);
    expect(SHOP_TERMS_VERSION).toBe("2026-12-29");
    expect(isKnownConsentVersion("shop-terms", "2026-12-13")).toBe(true);
    expect(CONSENT_VERSION_HISTORY["terms-of-use"]).toEqual(["2026-12-29"]);
    // Nobody could agree to the earlier Terms of Use wording: no record names it (IC-4 step B stores the first).
    expect(isKnownConsentVersion("terms-of-use", "2026-12-13")).toBe(false);
  });

  it("a record from before versions existed reads as v0; an unknown version is reported, not thrown", () => {
    expect(LEGACY_CONSENT_VERSION).toBe("v0");
    expect(resolveConsentVersion("shop-terms", null)).toEqual({ label: "v0", known: true });
    expect(resolveConsentVersion("shop-terms", undefined)).toEqual({ label: "v0", known: true });
    expect(resolveConsentVersion("marketing", "1999-01-01")).toEqual({
      label: "1999-01-01",
      known: false,
    });
    expect(isKnownConsentVersion("marketing", MARKETING_CONSENT_VERSION)).toBe(true);
    expect(isKnownConsentVersion("notification-category", MARKETING_CONSENT_VERSION)).toBe(false);
    expect(isKnownConsentVersion("shop-terms", "")).toBe(false);
  });
});
