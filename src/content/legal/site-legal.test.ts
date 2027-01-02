import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { PRIVACY_PATH as AGE_SHEET_PRIVACY_PATH } from "@/lib/age";
import { CONSENT_COOKIE } from "@/lib/consent";
import { FRAUD_LIMITS } from "@/lib/fraud/rules";
import {
  GAME_RULES_PATH,
  LEGAL_SHORT_PATHS,
  legalHref,
  legalPath,
  MARKETPLACE_LEGAL_SLUGS,
  PRIVACY_PATH,
  SHOP_TERMS_PATH,
  SITE_LEGAL_LINKS,
  SITE_LEGAL_SLUGS,
  TERMS_PATH,
} from "@/lib/legal-paths";
import { findLegalPage, LEGAL_PAGES, missingLegalPages } from ".";
import { OPERATOR } from "./operator";
import { REVIEW_POLICY } from "./review-policy";
import { legalPageText } from "./text";

const page = (slug: string) => {
  const found = findLegalPage(slug);
  if (!found) throw new Error(`${slug} missing`);
  return found;
};
const text = (slug: string): string => legalPageText(page(slug));
const ropa = readFileSync(new URL("../../../docs/compliance/ROPA.md", import.meta.url), "utf8");

describe("[P5-05] site legal drafts (COMPLIANCE §8)", () => {
  it("the seven Phase 5 pages are registered under their own slugs, each a draft with an update date", () => {
    expect(SITE_LEGAL_SLUGS).toHaveLength(7);
    for (const slug of SITE_LEGAL_SLUGS) {
      const p = page(slug);
      expect(p.slug, slug).toBe(slug);
      expect(p.draft, slug).toBe(true);
      expect(p.updated, slug).toMatch(/^\d{1,2} [A-Z][a-z]{2} \d{4}$/);
      expect(p.title.trim(), slug).not.toBe("");
    }
    expect(missingLegalPages(SITE_LEGAL_SLUGS)).toEqual([]);
  });

  it("every registered page carries a wording version a consent record can store (1–32 characters)", () => {
    const pages = Object.values(LEGAL_PAGES);
    expect(pages).toHaveLength(SITE_LEGAL_SLUGS.length + MARKETPLACE_LEGAL_SLUGS.length);
    for (const p of pages) {
      expect(p?.version, p?.slug).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(p?.version.length, p?.slug).toBeLessThanOrEqual(32);
    }
  });

  it("the readiness check names a missing or empty page, never throws (the guard fires, not a 500)", () => {
    const { "game-rules": _gone, ...rest } = LEGAL_PAGES;
    expect(missingLegalPages(SITE_LEGAL_SLUGS, rest)).toEqual(["game-rules"]);
    expect(missingLegalPages(["game-rules"], {})).toEqual(["game-rules"]);
    expect(
      missingLegalPages(["game-rules"], {
        "game-rules": { ...page("game-rules"), sections: [] },
      }),
    ).toEqual(["game-rules"]);
  });

  it("/terms, /terms/shop and /privacy are the Terms of Use, Shop Terms and Privacy Policy", () => {
    expect(LEGAL_SHORT_PATHS).toEqual({
      [TERMS_PATH]: "terms-of-use",
      [SHOP_TERMS_PATH]: "shop-terms",
      [PRIVACY_PATH]: "privacy-policy",
    });
    expect([TERMS_PATH, SHOP_TERMS_PATH, PRIVACY_PATH]).toEqual([
      "/terms",
      "/terms/shop",
      "/privacy",
    ]);
    // The 18+ sheet's link (P4-03, C-220) is the same address.
    expect(AGE_SHEET_PRIVACY_PATH).toBe(PRIVACY_PATH);
    expect(legalHref("privacy-policy")).toBe("/privacy");
    expect(legalHref("game-rules")).toBe(legalPath("game-rules"));
    expect(GAME_RULES_PATH).toBe("/legal/game-rules");
    for (const slug of Object.values(LEGAL_SHORT_PATHS)) expect(findLegalPage(slug)).not.toBeNull();
  });

  it("the site policy links name every Phase 5 page once", () => {
    expect(SITE_LEGAL_LINKS.map((l) => l.slug)).toEqual([...SITE_LEGAL_SLUGS]);
    for (const link of SITE_LEGAL_LINKS) expect(link.href).toBe(legalHref(link.slug));
  });

  it("every 'see' link on every page points at a registered page", () => {
    for (const p of Object.values(LEGAL_PAGES))
      for (const section of p?.sections ?? [])
        for (const block of section.blocks)
          if (block.kind === "see") expect(findLegalPage(block.slug), block.slug).not.toBeNull();
  });

  it("the company details are bracketed placeholders until the client fills them in (H-15)", () => {
    // The privacy contact is a role by decision (T-29, 29 Dec), not a company detail.
    const { privacyContactName, ...details } = OPERATOR;
    expect(privacyContactName).toBe("Privacy team");
    for (const value of Object.values(details)) expect(value).toMatch(/^\[.+\]$/);
    expect(text("privacy-policy")).toContain(OPERATOR.privacyEmail);
    expect(text("terms-of-use")).toContain(OPERATOR.legalName);
  });
});

describe("[P5-05] Privacy Policy content", () => {
  it("states the controller roles (COMPLIANCE §2.1), complaints (§2.5) and retention (§2.6)", () => {
    const headings = page("privacy-policy").sections.map((s) => s.heading);
    expect(headings).toEqual(
      expect.arrayContaining(["Who is responsible", "How long we keep it", "Complaints"]),
    );
    const t = text("privacy-policy");
    expect(t).toContain("independent controller");
    expect(t).toContain("within 30 days");
    expect(t).toContain("Information Commissioner's Office");
    expect(t).toContain("ico.org.uk");
  });

  it("(C-311) covers the optional per-request location: on tap, distance only, position never stored", () => {
    const section = page("privacy-policy").sections.find(
      (s) => s.heading === "Your location on a points request",
    );
    if (!section) throw new Error("location section missing");
    const t = section.blocks.map((b) => (b.kind === "list" ? b.items.join(" ") : b.text)).join(" ");
    expect(t).toContain('"Add my location"');
    expect(t).toContain("optional");
    expect(t).toContain("fraud");
    expect(t).toContain(`${FRAUD_LIMITS.farFromShopKm.toFixed(1)} km`);
    expect(t).toContain("only the distance");
    expect(t).toContain("never stored");
  });

  it("(C-309) carries the leaderboard notice line drafted with the feature, word for word", () => {
    const line = /\*\*Stack the Gold leaderboard[^"]*"(.+)" The same words, shorter/.exec(
      ropa,
    )?.[1];
    if (!line) throw new Error("ROPA leaderboard notice line not found");
    expect(text("privacy-policy")).toContain(line.replaceAll("*", ""));
  });
});

describe("[P5-05] the other drafts say what the product does", () => {
  it("Game Rules: free to play, no purchase, skill thresholds at most once a day per shop, no prizes (COMPLIANCE §5)", () => {
    const t = text("game-rules");
    for (const words of [
      "free to play",
      "no purchase",
      "once per day",
      "no random prize draws",
      "The leaderboard has no prizes",
    ])
      expect(t, words).toContain(words);
  });

  it("Review policy: the same two options for every rating, no rewards for reviews (COMPLIANCE §1)", () => {
    const t = text("review-policy");
    for (const words of ["Post on Google", "Send to the shop privately", "every star rating"])
      expect(t, words).toContain(words);
    expect(t).toMatch(/never reward/i);
  });

  it("[P5-14] W8: Review policy says the steps depend only on Send or Skip, never on the stars, and stays a draft", () => {
    const t = text("review-policy");
    for (const words of [
      "what the shop could do better",
      '"Send to the shop" or "Skip"',
      "we tell you once the shop has it",
      "depends only on whether you send or skip, never on your stars",
    ])
      expect(t, words).toContain(words);
    expect(REVIEW_POLICY.draft).toBe(true);
  });

  it("[P5-14] W8: Review policy is literally true: only the rating's name differs, Google only with a link", () => {
    const t = text("review-policy");
    expect(t).toContain(
      "the steps, the questions and the buttons are the same; only the name of your rating differs",
    );
    expect(t).not.toContain("the steps, the words and the buttons are the same");
    expect(t.match(/if the shop has a Google link/g)).toHaveLength(2);
  });

  it("Cookie Notice names strictly necessary cookies, Umami analytics and device signals (COMPLIANCE §2.8)", () => {
    const t = text("cookie-notice");
    for (const words of [
      CONSENT_COOKIE,
      "moz-push",
      "moz-country",
      "copy of your Wallet",
      "strictly necessary",
      "Umami",
      "Device signals",
    ])
      expect(t, words).toContain(words);
  });

  it("[P5-14] the notices name Cloudflare's own cookie: nothing says every cookie is ours", () => {
    const t = text("cookie-notice");
    expect(t).toContain("cf_clearance cookie");
    expect(t).toContain("set by Cloudflare");
    expect(t).not.toMatch(/only our own cookies/i);
    expect(text("privacy-policy")).not.toMatch(/only first-party cookies/i);
  });

  it("[P5-14] Privacy Policy names both pages whose map tiles come from OpenStreetMap", () => {
    expect(text("privacy-policy")).toMatch(
      /settings page and on the form to join as a shop come from OpenStreetMap/,
    );
    // The browser fetches the tiles itself, so OpenStreetMap sees the visitor's IP address (FOLLOWUPS, P2-05 review).
    expect(text("privacy-policy")).toMatch(/OpenStreetMap, which sees the IP address/);
  });

  it("Cookie Notice covers every row of the ROPA's device-storage table", () => {
    const words: Record<string, string> = {
      "Session cookie": "Session cookie",
      "`moz-country` cookie": "moz-country",
      "`moz_consent` cookie": CONSENT_COOKIE,
      "Preference storage (sound, reduced motion)": "a code that stands for your account",
      "Per-shop entry-animation marker (this browser session only)": "Entry animation marker",
      "Offline member card and last QR token": "latest QR code",
      "Offline Wallet copy": "copy of your Wallet",
      "Photo cache": "Photo cache",
      "`moz-push` cookie": "moz-push cookie",
      "`moz:install`": "moz:install",
      "`moz:android-app`": "moz:android-app",
      "`cf_clearance` cookie": "cf_clearance cookie",
      "Push subscription": "push address",
      "Analytics script": "Umami",
      "Device signals": "Device signals",
    };
    const table = ropa.split("## Storage on the person's device")[1]?.split("\n## ")[0] ?? "";
    const items = [...table.matchAll(/^\| ([^|]+) \|/gm)]
      .map((m) => m[1]?.trim() ?? "")
      .filter((item) => item !== "Item" && !item.startsWith("---"));
    expect(items.length).toBeGreaterThanOrEqual(Object.keys(words).length);
    const t = text("cookie-notice");
    for (const item of items) {
      const key = Object.keys(words).find((k) => item.startsWith(k));
      expect(key, `"${item}": add it to the Cookie Notice and to this list`).toBeDefined();
      expect(t, item).toContain(words[key ?? ""]);
    }
  });

  it("Shop Terms set out the controller roles and data-sharing terms (COMPLIANCE §2.1)", () => {
    const t = text("shop-terms");
    for (const words of ["independent controller", "within 24 hours", "2 working days"])
      expect(t, words).toContain(words);
  });

  it("no page promises marketing by email (COMPLIANCE §3)", () => {
    for (const slug of SITE_LEGAL_SLUGS)
      expect(text(slug), slug).not.toMatch(/marketing (e-?mails?|by email) (to|for) customers/i);
  });
});
