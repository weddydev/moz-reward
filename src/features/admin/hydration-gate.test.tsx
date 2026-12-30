// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { NO_PLAN_PRICES } from "@/lib/plan-prices";
import { ApplicationNotes } from "./applications/ApplicationNotes";
import { ApplicationReview } from "./applications/ApplicationReview";
import { InvoiceSettingsCard } from "./plans/InvoiceSettingsCard";
import { PlanPricesCard } from "./plans/PlanPricesCard";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => undefined }) }));
vi.mock("./plans/actions", () => ({
  saveInvoiceSettingsAction: vi.fn(),
  savePlanPricesAction: vi.fn(),
}));
vi.mock("./applications/actions", () => ({
  addApplicationNoteAction: vi.fn(),
  activateApplicationAction: vi.fn(),
  rejectApplicationAction: vi.fn(),
  stepUpForActivationAction: vi.fn(),
}));
// jsdom has no matchMedia; the activation dialogs ask it whether to be a sheet or a modal (P2-C close D3).
vi.stubGlobal("matchMedia", (query: string) => ({
  matches: false,
  media: query,
  addEventListener: () => undefined,
  removeEventListener: () => undefined,
}));

const forms = (): React.JSX.Element => (
  <>
    <InvoiceSettingsCard settings={null} canEdit />
    <PlanPricesCard prices={NO_PLAN_PRICES} canEdit />
    <ApplicationReview
      applicationId="a1"
      businessName="Brew & Bloom"
      appliedPlan="monthly"
      currency="GBP"
      prices={NO_PLAN_PRICES}
      template="cafe"
      today="2026-12-03"
      canActivate
      canReject
      settingsReady
      canEditSettings
      details={null}
      notes={<ApplicationNotes applicationId="a1" notes={[]} />}
    />
  </>
);

/**
 * KI-137 / KI-20 (CI 46977090234, Linux WebKit webkit + iphone14, J10): "Company name" was filled before the Plans
 * page hydrated, and hydration put the controlled field back to its empty state, so the save was refused. The
 * page-level P2-09 forms (invoice details, activation, notes) are disabled until React owns them, and marked
 * `data-hydrating` so the E2E axe guard waits it out; Playwright's `fill()` waits for an enabled field.
 */
describe("[P2-09] admin forms on server-rendered pages stay disabled until hydrated (KI-137)", () => {
  it("[P2-09] the server HTML disables every typed field of the three forms and marks them data-hydrating", () => {
    const html = renderToString(forms());
    const fieldsets = html.match(/<fieldset[^>]*>/g) ?? [];
    // The four forms' own, plus the Settings card's gates around fields and buttons (P5-14).
    expect(fieldsets).toHaveLength(8);
    for (const f of fieldsets) {
      expect(f).toContain('disabled=""');
      expect(f).toContain('data-hydrating=""');
    }
    expect(html).toMatch(/<button[^>]*data-testid="activation-submit"[^>]*>/);
    expect(html.match(/<button[^>]*data-testid="activation-submit"[^>]*>/)?.[0]).toContain(
      "disabled",
    );
  });

  it("[P2-09] once hydrated the fields are enabled and nothing carries the marker", () => {
    render(forms());
    expect(screen.getByLabelText("Company name")).toBeEnabled();
    expect(screen.getByLabelText("Saudi Arabia, monthly (SAR)")).toBeEnabled();
    expect(screen.getByTestId("activation-tag")).toBeEnabled();
    expect(screen.getByTestId("application-note-input")).toBeEnabled();
    expect(screen.getByTestId("activation-submit")).toBeEnabled();
    expect(document.querySelector("[data-hydrating]")).toBeNull();
  });
});
