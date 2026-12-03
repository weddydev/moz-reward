// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/features/settings/actions", () => ({ saveNotificationsAction: vi.fn() }));

const { PlanLock, PlanLockNotice } = await import("./PlanLock");
const { PlanCard, planDatesLine } = await import("@/features/settings/NotificationsCard");

const REASON = "Your plan has lapsed, so this is paused. Renew your plan to switch it back on.";

describe("[P2-10] PlanLock", () => {
  it("[P2-10] disables every native control inside while a reason is set", () => {
    render(
      <PlanLock reason={REASON}>
        <button type="button">Save</button>
        <input aria-label="Name" />
        <input aria-label="Photo" type="file" />
      </PlanLock>,
    );
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
    expect(screen.getByLabelText("Name")).toBeDisabled();
    expect(screen.getByLabelText("Photo")).toBeDisabled();
  });

  it("[P2-10] leaves the controls alone (no fieldset) when the plan allows changes", () => {
    const { container } = render(
      <PlanLock reason={null}>
        <button type="button">Save</button>
      </PlanLock>,
    );
    expect(screen.getByRole("button", { name: "Save" })).toBeEnabled();
    expect(container.querySelector("fieldset")).toBeNull();
  });

  it("[P2-10] the notice states the reason, links to the plan unless told not to, and is absent without one", () => {
    const { rerender, container } = render(<PlanLockNotice reason={REASON} />);
    expect(screen.getByRole("note")).toHaveTextContent(REASON);
    expect(screen.getByRole("link", { name: "View plan" })).toHaveAttribute(
      "href",
      "/dashboard/settings",
    );
    rerender(<PlanLockNotice reason={REASON} link={false} />);
    expect(screen.queryByRole("link")).toBeNull();
    rerender(<PlanLockNotice reason={null} />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe("[P2-10] Settings plan card", () => {
  const monthly = { type: "monthly" as const, expiresOn: "2026-12-17" };

  it("[P2-10] shows the plan type and when it ends, or when it ended (DR-M5: nothing renews by itself)", () => {
    expect(planDatesLine("active", monthly)).toBe("Monthly plan · ends on 17 Dec 2026");
    expect(planDatesLine("expiring", monthly)).toBe("Monthly plan · ends on 17 Dec 2026");
    expect(planDatesLine("grace", monthly)).toBe("Monthly plan · ended on 17 Dec 2026");
    expect(planDatesLine("restricted", monthly)).toBe("Monthly plan · ended on 17 Dec 2026");
    expect(planDatesLine("active", { type: "lifetime", expiresOn: null })).toBe(
      "Lifetime plan · never expires",
    );
    expect(planDatesLine("pending", null)).toBeNull();
  });

  it("[P2-10] renders the status badge with the dates line and how to renew", () => {
    render(<PlanCard status="expiring" plan={monthly} />);
    expect(screen.getByTestId("settings-plan-status")).toHaveTextContent("Renewal due");
    expect(screen.getByTestId("settings-plan-dates")).toHaveTextContent(
      "Monthly plan · ends on 17 Dec 2026",
    );
    expect(screen.getByTestId("settings-plan-renew")).toHaveTextContent(
      "reply to one of our renewal emails",
    );
  });

  it("[P2-10] restricted says read-only, what still works and that customers keep their gold (DR-M5)", () => {
    render(<PlanCard status="restricted" plan={monthly} />);
    const card = screen.getByTestId("settings-plan");
    expect(card).toHaveTextContent("read-only until you renew");
    expect(card).toHaveTextContent("You can still approve visits and confirm rewards");
    expect(card).toHaveTextContent("your customers keep their gold");
    expect(screen.getByTestId("settings-plan-renew")).toBeInTheDocument();
  });

  it("[P2-10] an active or lifetime plan has no renewal line", () => {
    render(<PlanCard status="active" plan={{ type: "lifetime", expiresOn: null }} />);
    expect(screen.queryByTestId("settings-plan-renew")).toBeNull();
  });
});
