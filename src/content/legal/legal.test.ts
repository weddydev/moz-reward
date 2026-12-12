import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { MARKETPLACE_LEGAL_SLUGS } from "@/lib/legal-paths";
import { PROHIBITED_TERM_GROUPS } from "@/lib/moderation/default-terms";
import { APPEAL_WINDOW_DAYS, REPORT_REVIEW_HOURS } from "@/lib/moderation/policy";
import type * as PolicyModule from "@/lib/moderation/policy";
import {
  draftMarketplaceLegalPages,
  findLegalPage,
  LEGAL_PAGES,
  missingMarketplaceLegalPages,
} from ".";
import { PROHIBITED_CATEGORIES, PROHIBITED_ITEMS } from "./prohibited-items";
import type { LegalPage } from "./types";

/** Every word a reader sees on a page, in order. */
function pageText(page: LegalPage): string {
  const parts = [page.title, page.summary];
  for (const section of page.sections) {
    parts.push(section.heading);
    for (const block of section.blocks)
      parts.push(...(block.kind === "list" ? block.items : [block.text]));
  }
  return parts.join("\n");
}

describe("[P4-05] marketplace legal drafts", () => {
  it("the three marketplace pages are registered under their own slugs, each a draft", () => {
    for (const slug of MARKETPLACE_LEGAL_SLUGS) {
      const page = findLegalPage(slug);
      expect(page?.slug, slug).toBe(slug);
      expect(page?.draft, slug).toBe(true);
      expect(page?.updated, slug).toMatch(/^\d{1,2} [A-Z][a-z]{2} \d{4}$/);
    }
    expect(missingMarketplaceLegalPages()).toEqual([]);
  });

  it("the /legal route and its view read no flag and no session (they render whether or not the Market is on)", () => {
    for (const file of [
      "../../app/(public)/legal/[slug]/page.tsx",
      "../../features/legal/LegalPageView.tsx",
    ]) {
      const source = readFileSync(new URL(file, import.meta.url), "utf8");
      expect(source, file).not.toMatch(
        /services\/flags|marketplaceOn|isEnabled|gate|authz|principal/i,
      );
    }
  });

  it("every page ships as a draft; a signed-off page (draft false) or a missing one is not listed as a draft", () => {
    expect(draftMarketplaceLegalPages()).toEqual([...MARKETPLACE_LEGAL_SLUGS]);
    const rules = LEGAL_PAGES["marketplace-rules"];
    if (!rules) throw new Error("rules page missing");
    expect(
      draftMarketplaceLegalPages({
        ...LEGAL_PAGES,
        "marketplace-rules": { ...rules, draft: false },
      }),
    ).toEqual(["prohibited-items", "reporting-and-complaints"]);
    expect(draftMarketplaceLegalPages({})).toEqual([]);
  });

  it("an unknown or inherited slug is no page (the route answers 404)", () => {
    expect(findLegalPage("unknown")).toBeNull();
    expect(findLegalPage("__proto__")).toBeNull();
    expect(findLegalPage("toString")).toBeNull();
  });

  it("the readiness check names a missing, misfiled, untitled or empty page", () => {
    const rules = LEGAL_PAGES["marketplace-rules"];
    if (!rules) throw new Error("rules page missing");
    const { "marketplace-rules": _gone, ...rest } = LEGAL_PAGES;
    expect(missingMarketplaceLegalPages(rest)).toEqual(["marketplace-rules"]);
    expect(missingMarketplaceLegalPages({})).toEqual([...MARKETPLACE_LEGAL_SLUGS]);
    expect(
      missingMarketplaceLegalPages({ ...rest, "marketplace-rules": { ...rules, slug: "x" } }),
    ).toEqual(["marketplace-rules"]);
    expect(
      missingMarketplaceLegalPages({ ...rest, "marketplace-rules": { ...rules, title: " " } }),
    ).toEqual(["marketplace-rules"]);
    expect(
      missingMarketplaceLegalPages({ ...rest, "marketplace-rules": { ...rules, sections: [] } }),
    ).toEqual(["marketplace-rules"]);
    expect(
      missingMarketplaceLegalPages({
        ...rest,
        "marketplace-rules": { ...rules, sections: [{ heading: "Empty", blocks: [] }] },
      }),
    ).toEqual(["marketplace-rules"]);
  });

  it("every 'see' link points at a registered page", () => {
    for (const page of Object.values(LEGAL_PAGES))
      for (const section of page?.sections ?? [])
        for (const block of section.blocks)
          if (block.kind === "see") expect(findLegalPage(block.slug), block.slug).not.toBeNull();
  });

  it("Prohibited items has one section per keyword-filter group, in the same words and order", () => {
    expect(PROHIBITED_CATEGORIES.map((c) => c.category)).toEqual(
      Object.keys(PROHIBITED_TERM_GROUPS),
    );
    const headings = PROHIBITED_ITEMS.sections.map((s) => s.heading);
    for (const { category } of PROHIBITED_CATEGORIES) expect(headings).toContain(category);
  });

  it("Prohibited items names every category in COMPLIANCE §4", () => {
    const doc = readFileSync(new URL("../../../docs/COMPLIANCE.md", import.meta.url), "utf8");
    const line = doc.split("\n").find((l) => l.startsWith("- Prohibited items enforced"));
    if (!line) throw new Error("COMPLIANCE §4 prohibited-items line not found");
    const list = line.slice(line.indexOf(":") + 1);
    const items = list
      .split(/[;,]/)
      .map((s) => s.trim().replace(/\.$/, ""))
      .filter(Boolean);
    expect(items.length).toBeGreaterThan(30);
    const text = pageText(PROHIBITED_ITEMS).toLowerCase();
    // "counterfeit/replica goods" → each word must be on the page (wording may say "or" for "/").
    for (const item of items)
      for (const word of item
        .toLowerCase()
        .split(/[\s/]+/)
        .filter(Boolean))
        expect(text, `${item}: "${word}"`).toContain(word.replace(/s$/, ""));
  });

  it("Reporting and complaints states the review timeframe and the appeal steps from the policy constants", () => {
    const page = findLegalPage("reporting-and-complaints");
    if (!page) throw new Error("reporting page missing");
    const text = pageText(page);
    expect(text).toContain(`within ${String(REPORT_REVIEW_HOURS)} hours`);
    expect(text).toContain(`${String(APPEAL_WINDOW_DAYS)} days from the decision`);
    expect(page.sections.map((s) => s.heading)).toContain("How to appeal");
    expect(text).toContain("A different moderator");
  });

  it("a changed timeframe constant reaches the page without an edit", async () => {
    vi.resetModules();
    vi.doMock("@/lib/moderation/policy", async (importOriginal) => ({
      ...(await importOriginal<typeof PolicyModule>()),
      REPORT_REVIEW_HOURS: 72,
    }));
    const { REPORTING_AND_COMPLAINTS } = await import("./reporting-and-complaints");
    const text = pageText(REPORTING_AND_COMPLAINTS);
    expect(text).toContain("within 72 hours");
    expect(text).not.toContain("48 hours");
    vi.doUnmock("@/lib/moderation/policy");
  });
});
