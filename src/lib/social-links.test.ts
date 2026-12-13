import { describe, expect, it } from "vitest";
import { normaliseSocialLink, SOCIAL_NETWORKS, validateSocialLinks } from "./social-links";

describe("[P2-05] shop social links (fix-qa-1212 Visitor 3)", () => {
  it("[fix-qa-1212] Instagram, TikTok and X take a link or a handle, and store one canonical https link", () => {
    expect(normaliseSocialLink("instagram", "@brew.bloom")).toBe(
      "https://www.instagram.com/brew.bloom",
    );
    expect(normaliseSocialLink("instagram", "https://instagram.com/brew_bloom/?hl=en")).toBe(
      "https://www.instagram.com/brew_bloom",
    );
    expect(normaliseSocialLink("tiktok", "https://www.tiktok.com/@brewbloom")).toBe(
      "https://www.tiktok.com/@brewbloom",
    );
    expect(normaliseSocialLink("tiktok", "brewbloom")).toBe("https://www.tiktok.com/@brewbloom");
    expect(normaliseSocialLink("x", "https://twitter.com/BrewBloom")).toBe(
      "https://x.com/BrewBloom",
    );
    expect(normaliseSocialLink("x", "@BrewBloom")).toBe("https://x.com/BrewBloom");
  });

  it("[fix-qa-1212] Facebook takes a page link (www, m or fb.com) and stores the www link", () => {
    expect(normaliseSocialLink("facebook", "https://m.facebook.com/BrewAndBloom")).toBe(
      "https://www.facebook.com/BrewAndBloom",
    );
    expect(normaliseSocialLink("facebook", "fb.com/brew.and.bloom")).toBe(
      "https://www.facebook.com/brew.and.bloom",
    );
    expect(normaliseSocialLink("facebook", "https://www.facebook.com/profile.php?id=1000123")).toBe(
      "https://www.facebook.com/profile.php?id=1000123",
    );
  });

  it("[fix-qa-1212] WhatsApp is a UK or international number, stored as wa.me/<digits>", () => {
    expect(normaliseSocialLink("whatsapp", "07700 900123")).toBe("https://wa.me/447700900123");
    expect(normaliseSocialLink("whatsapp", "+44 7700 900123")).toBe("https://wa.me/447700900123");
    expect(normaliseSocialLink("whatsapp", "https://wa.me/447700900123")).toBe(
      "https://wa.me/447700900123",
    );
    expect(normaliseSocialLink("whatsapp", "+353 87 123 4567")).toBe("https://wa.me/353871234567");
  });

  it("[fix-qa-1212] a website is any https link with a real host; no credentials, ports or other schemes", () => {
    expect(normaliseSocialLink("website", "https://brewandbloom.co.uk/menu")).toBe(
      "https://brewandbloom.co.uk/menu",
    );
    expect(normaliseSocialLink("website", "brewandbloom.co.uk")).toBe(
      "https://brewandbloom.co.uk/",
    );
    for (const bad of [
      "http://brewandbloom.co.uk",
      "javascript:alert(1)",
      "https://user:pass@brewandbloom.co.uk",
      "https://brewandbloom.co.uk:8443/",
      "https://localhost/",
      "https://192.168.0.1/",
      "data:text/html,hi",
      `https://example.com/${"a".repeat(300)}`,
    ])
      expect(normaliseSocialLink("website", bad), bad).toBeNull();
  });

  it("[fix-qa-1212] a link on the wrong network's host, or a bad handle, is refused (never stored)", () => {
    expect(normaliseSocialLink("instagram", "https://evil.example/brew")).toBeNull();
    expect(normaliseSocialLink("instagram", "https://instagram.com.evil.example/brew")).toBeNull();
    expect(normaliseSocialLink("instagram", "http://instagram.com/brew")).toBeNull();
    expect(normaliseSocialLink("instagram", "@bad handle")).toBeNull();
    expect(normaliseSocialLink("x", "@waytoolonghandle_123")).toBeNull();
    expect(normaliseSocialLink("facebook", "https://facebook.com/")).toBeNull();
    expect(normaliseSocialLink("whatsapp", "12")).toBeNull();
    expect(normaliseSocialLink("whatsapp", "https://wa.me/abc")).toBeNull();
  });

  it("[fix-qa-1212] validating the form: blanks are dropped, the first bad field is named", () => {
    expect(validateSocialLinks({ instagram: " @brew ", facebook: "", website: "" })).toEqual({
      ok: true,
      value: { instagram: "https://www.instagram.com/brew" },
    });
    expect(validateSocialLinks({ instagram: "@brew", tiktok: "https://evil.example/x" })).toEqual({
      ok: false,
      field: "tiktok",
    });
    expect(SOCIAL_NETWORKS).toEqual([
      "instagram",
      "facebook",
      "tiktok",
      "whatsapp",
      "x",
      "website",
    ]);
  });
});
