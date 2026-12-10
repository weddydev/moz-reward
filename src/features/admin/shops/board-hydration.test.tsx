// @vitest-environment jsdom
import { renderToString } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { ShopRowView } from "./ShopsBoard";

vi.mock("next/navigation", () => ({
  usePathname: () => "/admin/shops",
  useRouter: () => ({ push: () => undefined, refresh: () => undefined }),
  useSearchParams: () => new URLSearchParams(),
}));

const { ShopsBoard } = await import("./ShopsBoard");

const row: ShopRowView = {
  id: "01a25e09-43c0-714e-a667-11f7c1a0758b",
  name: "Brew & Bloom Café",
  legalName: null,
  shopCode: "8XHHR9",
  category: "cafe",
  place: "—",
  status: "active",
};

/**
 * KI-321 (P3-14, `admin-shops.spec` desktop `[webkit]`, CI 48463818047): the server can't know the width, so it
 * sends the phone cards; a desktop swaps in the table once React runs. A tap on a server card's link as the table
 * replaces it is lost (the press starts on the card, the release lands on the table), so the Shops page stays put.
 * The card list is inert and marked `data-hydrating` until React owns it, like the other cards/table boards.
 */
describe("[P3-14] Shops list: the server's card list waits for React (KI-321)", () => {
  it("[P3-14] the server-rendered card list is inert and marked data-hydrating", () => {
    const html = renderToString(
      <ShopsBoard
        form={{ status: "", plan: "", region: "", category: "", q: "8XHHR9" }}
        categories={["cafe"]}
        canFilterPlan={false}
        rows={[row]}
        nextHref={null}
        firstHref="/admin/shops"
        paged={false}
      />,
    );
    const list = /<ul[^>]*aria-label="Shops"[^>]*>/.exec(html)?.[0] ?? "";
    expect(list).not.toBe("");
    expect(list).toContain('inert=""');
    expect(list).toContain('data-hydrating=""');
    expect(html).toContain('data-testid="shop-link"');
  });
});
