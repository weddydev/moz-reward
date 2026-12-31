// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ApplicationDetails, type ApplicationDetailsView } from "./ApplicationDetails";

const view: ApplicationDetailsView = {
  businessName: "Brew and Bloom Ltd",
  tradingName: null,
  category: "cafe",
  ownerName: "Sam Reed",
  email: "sam@example.com",
  phone: "020 7946 0000",
  address: ["1 High Street", "London", "N1 1AA"],
  googleLink: null,
  companiesHouse: null,
  shopTerms: { label: "2027-01-01", known: true },
  plan: "Monthly",
  applied: "3 Dec 2026",
};

describe("[P5-14] the application's Shop Terms version (item 373)", () => {
  it("[P5-14] names the version the applicant agreed to", () => {
    render(<ApplicationDetails view={view} />);
    expect(screen.getByTestId("application-shop-terms").textContent).toBe(
      "Shop Terms agreedVersion 2027-01-01",
    );
  });

  it("[P5-14] an application from before versions says v0, and a version the app doesn't know says so", () => {
    const { rerender } = render(
      <ApplicationDetails view={{ ...view, shopTerms: { label: "v0", known: true } }} />,
    );
    const row = screen.getByTestId("application-shop-terms");
    expect(row.textContent).toBe("Shop Terms agreedVersion v0 (before versions were recorded)");
    rerender(
      <ApplicationDetails view={{ ...view, shopTerms: { label: "2020-02-02", known: false } }} />,
    );
    expect(row.textContent).toBe("Shop Terms agreedVersion 2020-02-02 (not a version we list)");
  });
});
