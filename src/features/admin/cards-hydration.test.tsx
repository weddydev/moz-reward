// @vitest-environment jsdom
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToString } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { NO_PLAN_PRICES } from "@/lib/plan-prices";

vi.mock("next/navigation", () => ({
  usePathname: () => "/admin/plans",
  useRouter: () => ({ push: () => undefined, refresh: () => undefined }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("./plans/actions", () => ({ recordRenewalAction: vi.fn() }));
vi.mock("./plans/credit-note-actions", () => ({
  issueCreditNoteAction: vi.fn(),
  stepUpForCreditNoteAction: vi.fn(),
}));

const { PlansBoard } = await import("./plans/PlansBoard");
const { InvoicesList } = await import("./plans/InvoicesList");
const { CreditNotesList } = await import("./plans/CreditNotes");
const { ApplicationsBoard } = await import("./applications/ApplicationsBoard");
const { OverviewApplications } = await import("./overview/OverviewApplications");

const id = "01a25e09-43c0-714e-a667-11f7c1a0758b";
const application = {
  id,
  business: "Riyadh Roasters",
  town: "Riyadh",
  plan: "Monthly" as const,
  applied: "30 Dec 2026",
  appliedIso: "2026-12-30",
};

const LISTS: ReadonlyArray<[label: string, ui: React.JSX.Element]> = [
  [
    "Plans, soonest expiry first",
    <PlansBoard
      key="plans"
      filter="all"
      plans={[
        {
          shopId: id,
          shop: "Riyadh Roasters",
          code: "TCZKTX",
          currency: "SAR",
          type: "monthly",
          starts: "30 Dec 2026",
          expires: "30 Jan 2027",
          expiresOn: "2027-01-30",
          standing: { tone: "open", label: "Active" },
          renewable: true,
        },
      ]}
      page={0}
      hasMore={false}
      today="2026-12-31"
      prices={NO_PLAN_PRICES}
    />,
  ],
  [
    "Latest invoices",
    <InvoicesList
      key="invoices"
      invoices={[
        {
          id,
          number: "MR-000001",
          shop: "Riyadh Roasters",
          issued: "30 Dec 2026",
          amount: "SAR 95.00",
          currency: "SAR",
          pdfReady: true,
        },
      ]}
    />,
  ],
  [
    "Latest credit notes",
    <CreditNotesList
      key="credit-notes"
      notes={[
        {
          id,
          number: "CN-000001",
          invoiceNumber: "MR-000001",
          shop: "Riyadh Roasters",
          issued: "30 Dec 2026",
          amount: "SAR 95.00",
          pdfReady: true,
        },
      ]}
    />,
  ],
  [
    "Pending applications",
    <ApplicationsBoard
      key="applications"
      tab="pending"
      counts={{ pending: 1, approved: 0, rejected: 0 }}
      rows={[application]}
      older={null}
      paged={false}
    />,
  ],
  [
    "Newest applications waiting for review",
    <OverviewApplications key="overview" rows={[application]} />,
  ],
];

/**
 * KI-321 (IC-7, `countries-journey.spec` desktop `[webkit]`, CI 52808243999): the server can't know the width, so it
 * sends the phone cards and a desktop swaps in the table once React runs. A press on a server card ("Renew", an
 * application) before that was lost. Such a list is inert and marked `data-hydrating` until React owns it.
 */
describe("[IC-7] a list that is cards on a phone and a table on a desktop waits for React (KI-321)", () => {
  it.each(LISTS)("[IC-7] %s: the server's cards are inert and data-hydrating", (label, ui) => {
    const html = renderToString(ui);
    const list = (html.match(/<ul[^>]*>/g) ?? []).find((ul) =>
      ul.includes(`aria-label="${label}"`),
    );
    expect(list).toBeDefined();
    expect(list).toContain('inert=""');
    expect(list).toContain('data-hydrating=""');
  });

  // Nothing in it can be pressed.
  const NOTHING_TO_PRESS = ["customers/PurchaseHistory.tsx"];

  it("[IC-7] no cards/table list in the features is without the gate", () => {
    const root = join(process.cwd(), "src/features");
    const ungated = readdirSync(root, { recursive: true, encoding: "utf8" })
      .filter((f) => f.endsWith(".tsx") && !f.endsWith(".test.tsx"))
      .filter((f) => {
        const src = readFileSync(join(root, f), "utf8");
        return (
          src.includes("useMediaQuery(DESKTOP_QUERY)") &&
          /<Table\b/.test(src) &&
          /<ul\b/.test(src) &&
          !src.includes("inert={!hydrated}")
        );
      });
    expect(ungated).toEqual(NOTHING_TO_PRESS);
  });
});
