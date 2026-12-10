// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

const search = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({
  usePathname: () => "/admin/customers",
  useRouter: () => ({ push: () => undefined, refresh: () => undefined, prefetch: () => undefined }),
}));
vi.mock("./actions", () => ({ searchCustomersAction: search }));

const { CustomersLookup } = await import("./CustomersLookup");

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  search.mockReset();
});

/**
 * KI-321 (P3-14, FOLLOWUPS [P3-14] 10 Dec): a cards-on-phones list the server sends to a desktop is swapped for the
 * table once React runs, and a tap on a card link as it's replaced is lost. The admin lookup's results come from a
 * search, so the server sends no card list at all; its card list carries the same gate as the other boards, so it
 * stays safe if results are ever server-rendered, and it is live once React owns the page.
 */
describe("[P3-14] Admin customer lookup: card list gated until React (KI-321)", () => {
  it("[P3-14] the server HTML holds no card list, only the start card", () => {
    const html = renderToString(<CustomersLookup />);
    expect(html).toContain('data-testid="customers-start"');
    expect(html).not.toContain('data-testid="customer-row"');
    expect(html).not.toMatch(/<ul[^>]*aria-label="Customers"/);
  });

  it("[P3-14] after a search, the hydrated phone card list is neither inert nor hydrating", async () => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: false,
      media: query,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }));
    search.mockResolvedValue({
      ok: true,
      data: {
        kind: "name",
        next: null,
        items: [
          {
            userId: "01a25e09-43c0-714e-a667-11f7c1a0758c",
            name: "Aisha Khan",
            email: "aisha@example.com",
            memberId: "K7Q42M",
            blocked: false,
            erased: false,
            createdAt: new Date("2026-11-01T10:00:00Z"),
          },
        ],
      },
    });
    render(<CustomersLookup />);
    fireEvent.change(screen.getByTestId("customers-search"), { target: { value: "Aisha" } });
    fireEvent.click(screen.getByTestId("customers-apply"));
    const list = await screen.findByRole("list", { name: "Customers" });
    expect(list).not.toHaveAttribute("inert");
    expect(list).not.toHaveAttribute("data-hydrating");
    expect(screen.getByTestId("customer-link")).toHaveAttribute(
      "href",
      "/admin/customers/01a25e09-43c0-714e-a667-11f7c1a0758c",
    );
  });
});
