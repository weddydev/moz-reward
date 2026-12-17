// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { findLegalPage } from "@/content/legal";
import { LEGAL_DEMO_NOTE, LEGAL_DRAFT_MARKER } from "@/content/legal/types";
import { SITE_LEGAL_LINKS } from "@/lib/legal-paths";
import { LegalPageView } from "./LegalPageView";
import { legalPageMetadata } from "./metadata";

afterEach(cleanup);

const load = (slug: string) => {
  const page = findLegalPage(slug);
  if (!page) throw new Error(`${slug} missing`);
  return page;
};

describe("[P5-05] policy page view", () => {
  it("a site page shows the draft marker, links back to the start page and lists the seven site policies", () => {
    render(<LegalPageView page={load("privacy-policy")} />);
    expect(screen.getByTestId("legal-draft").textContent).toBe(LEGAL_DRAFT_MARKER);
    expect(screen.getByTestId("legal-back").getAttribute("href")).toBe("/");
    const nav = screen.getByRole("navigation", { name: "Policies" });
    const links = within(nav).getAllByRole("link");
    expect(links.map((l) => l.getAttribute("href"))).toEqual(SITE_LEGAL_LINKS.map((l) => l.href));
    expect(
      within(nav).getByRole("link", { name: "Privacy Policy" }).getAttribute("aria-current"),
    ).toBe("page");
    // A "see" link to a page with a short address uses it.
    expect(screen.getByRole("link", { name: /Cookie Notice/ }).getAttribute("href")).toBe(
      "/legal/cookie-notice",
    );
  });

  it("[DR-02] a draft page says the site is a demo and the text awaits review; a signed-off page doesn't", () => {
    render(<LegalPageView page={load("privacy-policy")} />);
    expect(screen.getByTestId("legal-demo").textContent).toBe(LEGAL_DEMO_NOTE);
    cleanup();
    render(<LegalPageView page={{ ...load("privacy-policy"), draft: false }} />);
    expect(screen.queryByTestId("legal-demo")).toBeNull();
    expect(screen.queryByTestId("legal-draft")).toBeNull();
  });

  it("a marketplace page keeps the Market's way back and its three policies (P4-05)", () => {
    render(<LegalPageView page={load("marketplace-rules")} />);
    expect(screen.getByTestId("legal-back").getAttribute("href")).toBe("/market");
    const nav = screen.getByRole("navigation", { name: "Marketplace policies" });
    expect(
      within(nav)
        .getAllByRole("link")
        .map((l) => l.textContent),
    ).toEqual([
      "Marketplace Rules",
      "Prohibited items",
      "Reporting and complaints",
      "Back to the Market",
    ]);
  });

  it("metadata: drafts are noindex; the canonical address is the short one where there is one", () => {
    expect(legalPageMetadata(load("terms-of-use"))).toMatchObject({
      title: "Terms of Use",
      alternates: { canonical: "/terms" },
      robots: { index: false, follow: true },
    });
    expect(legalPageMetadata(load("game-rules")).alternates).toEqual({
      canonical: "/legal/game-rules",
    });
    expect(legalPageMetadata(null)).toEqual({ title: "Page not found", robots: { index: false } });
  });

  it("the short routes read no flag and no session (they render signed out, whatever the flags say)", () => {
    for (const file of [
      "../../app/(public)/terms/page.tsx",
      "../../app/(public)/terms/shop/page.tsx",
      "../../app/(public)/privacy/page.tsx",
      "./metadata.ts",
    ]) {
      const source = readFileSync(new URL(file, import.meta.url), "utf8");
      expect(source, file).not.toMatch(/services\/flags|isEnabled|gate|authz|principal|cookies\(/i);
    }
  });
});
