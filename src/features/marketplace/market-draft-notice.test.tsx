// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { LEGAL_PAGES, type LegalRegistry } from "@/content/legal";
import { MARKETPLACE_LEGAL_SLUGS, MARKETPLACE_RULES_PATH } from "@/lib/legal-paths";
import { MarketDraftNotice } from "./MarketDraftNotice";

afterEach(cleanup);

/** The registry with the three marketplace pages signed off (H-74 done). */
const signedOff = (): LegalRegistry =>
  Object.fromEntries(
    Object.entries(LEGAL_PAGES).map(([slug, page]) => [
      slug,
      page && (MARKETPLACE_LEGAL_SLUGS as readonly string[]).includes(slug)
        ? { ...page, draft: false }
        : page,
    ]),
  );

describe("[DR-02] Market demo notice while the marketplace's rules are drafts", () => {
  it("shows the demo and draft-rules notice with a link to the Marketplace Rules while any of them is a draft", () => {
    render(<MarketDraftNotice />);
    const notice = screen.getByTestId("market-draft-notice");
    expect(notice.textContent).toContain("demo");
    expect(notice.textContent).toContain("drafts awaiting legal review");
    expect(screen.getByRole("link", { name: "Read the draft rules" }).getAttribute("href")).toBe(
      MARKETPLACE_RULES_PATH,
    );
  });

  it("shows nothing once the solicitor has signed off all three pages", () => {
    const { container } = render(<MarketDraftNotice pages={signedOff()} />);
    expect(container.innerHTML).toBe("");
  });

  it("still shows when only one of the three is a draft", () => {
    const pages = signedOff();
    const rules = LEGAL_PAGES["reporting-and-complaints"];
    if (!rules) throw new Error("reporting-and-complaints missing");
    render(
      <MarketDraftNotice
        pages={{ ...pages, "reporting-and-complaints": { ...rules, draft: true } }}
      />,
    );
    expect(screen.getByTestId("market-draft-notice")).toBeTruthy();
  });
});
