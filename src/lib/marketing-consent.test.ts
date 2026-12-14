import { describe, expect, it } from "vitest";
import {
  MARKETING_CONSENT_VERSION,
  marketingConsentParts,
  marketingConsentText,
} from "./marketing-consent";

describe("[P1-04][P5-01] marketing consent wording", () => {
  it("version 2026-12-14 names where the setting really is (C-55); question and details are the stored text", () => {
    expect(MARKETING_CONSENT_VERSION).toBe("2026-12-14");
    expect(marketingConsentText("Brew & Bloom Café")).toBe(
      "Get offers and news from Brew & Bloom Café? We'll send them in the app only, never by email. You can change this any time in Me, under Notifications and offers.",
    );
    const { question, details } = marketingConsentParts("Brew & Bloom Café");
    expect(`${question} ${details}`).toBe(marketingConsentText("Brew & Bloom Café"));
    expect(question).toBe("Get offers and news from Brew & Bloom Café?");
  });
});
