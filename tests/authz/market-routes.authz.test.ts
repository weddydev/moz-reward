import { afterEach, describe, expect, it, vi } from "vitest";
import { CUSTOMER_ROUTES, isAppealPath, isMarketPath } from "@/features/portal/routes";
import { gateMarketplaceLayout, marketplaceOn } from "@/server/portal/gate";
import type * as NextHeaders from "next/headers";

/**
 * P4-01 (brief: "`marketplace` flag off → every marketplace route answers 404 and the nav entry is hidden"). The
 * customer layout calls `gateMarketplaceLayout` before anything streams, so a Market page is a real 404 while the
 * flag is off; its answer drops the Market from the nav (`customerNav`, routes.test.ts). The actions and upload routes
 * answer NOT_FOUND through `assertMarketplaceOn` (listings.authz, listing-uploads.authz).
 */
const path = vi.hoisted(() => ({ value: null as string | null }));
vi.mock("next/headers", async (importOriginal) => {
  const actual = await importOriginal<typeof NextHeaders>();
  return {
    ...actual,
    headers: () =>
      Promise.resolve(new Headers(path.value === null ? {} : { "x-pathname": path.value })),
  };
});

async function layoutAnswer(pathname: string | null): Promise<boolean | "404"> {
  path.value = pathname;
  try {
    return await gateMarketplaceLayout();
  } catch (err) {
    if ((err as { digest?: unknown }).digest === "NEXT_HTTP_ERROR_FALLBACK;404") return "404";
    throw err;
  }
}

afterEach(() => {
  vi.unstubAllEnvs();
});

const MARKET_URLS = [
  "/market",
  "/market/0199d3e0-0000-7000-8000-000000000001",
  "/market/sellers/abcdefghjkmn",
  "/market/sell",
  "/market/sell/0199d3e0-0000-7000-8000-000000000001",
  "/market/mine",
  "/market/appeals/0199d3e0-0000-7000-8000-000000000001",
];

describe("[P4-01] the Market's pages behind the flag", () => {
  it("[P4-01] every Market route in the table is a Market path (so the layout gate covers it)", () => {
    const market = CUSTOMER_ROUTES.filter((r) => r.path.startsWith("/market"));
    expect(market.length).toBeGreaterThanOrEqual(3);
    for (const r of market) expect(isMarketPath(r.path), r.path).toBe(true);
  });

  it("[P4-01] flag off: every Market URL is a real 404 from the layout; other pages and prefetches go on", async () => {
    vi.stubEnv("FLAG_MARKETPLACE", "false");
    for (const url of MARKET_URLS.filter((u) => !isAppealPath(u)))
      expect(await layoutAnswer(url), url).toBe("404");
    // Not a Market page: the shell renders, without the Market in its nav.
    expect(await layoutAnswer("/offers")).toBe(false);
    expect(await layoutAnswer("/marketplace")).toBe(false);
    // A router prefetch carries no pathname: the page's own check (`marketplaceOn`) answers instead.
    expect(await layoutAnswer(null)).toBe(false);
    expect(await marketplaceOn()).toBe(false);
  });

  it("[P4-10] flag off: a seller's appeal page still renders (OSA complaints duty; FOLLOWUPS P4-A close S6)", async () => {
    vi.stubEnv("FLAG_MARKETPLACE", "false");
    const appeals = MARKET_URLS.filter(isAppealPath);
    expect(appeals).toHaveLength(1);
    for (const url of appeals) expect(await layoutAnswer(url), url).toBe(false);
    // Only the appeal pages: not the list of them, nor a look-alike segment.
    expect(isAppealPath("/market/appeals")).toBe(false);
    expect(isAppealPath("/market/appealsx/1")).toBe(false);
    expect(isAppealPath("/market/appeals/a/b")).toBe(false);
    expect(await layoutAnswer("/market/appeals")).toBe("404");
  });

  it("[P4-10] flag off: an encoded Market path is a 404 too; an odd encoding of the appeal page fails closed", async () => {
    vi.stubEnv("FLAG_MARKETPLACE", "false");
    expect(await layoutAnswer("/%6Darket/mine")).toBe("404");
    expect(await layoutAnswer("/%6darket")).toBe("404");
    expect(await layoutAnswer("/market/%61ppeals/0199d3e0-0000-7000-8000-000000000001")).toBe(
      "404",
    );
    expect(await layoutAnswer("/market/appeals/a%2Fb")).toBe("404");
    expect(await layoutAnswer("/market/appeals/%E0%A4%A")).toBe("404");
    expect(await layoutAnswer("/%6Fffers")).toBe(false);
  });

  it("[P4-01] flag on: Market pages render and the nav keeps the Market", async () => {
    vi.stubEnv("FLAG_MARKETPLACE", "true");
    for (const url of MARKET_URLS) expect(await layoutAnswer(url), url).toBe(true);
    expect(await marketplaceOn()).toBe(true);
  });

  it("[P4-05] production: the Market stays off while its legal pages are drafts, whatever the env says (C-213)", async () => {
    vi.stubEnv("APP_ENV", "production");
    vi.stubEnv("FLAG_MARKETPLACE", "true");
    expect(await layoutAnswer("/market")).toBe("404");
    expect(await marketplaceOn()).toBe(false);
  });
});
