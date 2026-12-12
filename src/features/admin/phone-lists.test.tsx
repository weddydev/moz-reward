// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { AuditLogTable, type AuditTableRow } from "./audit/AuditLogTable";
import { OverviewApplications } from "./overview/OverviewApplications";
import { FailedJobsTable } from "./system/FailedJobsTable";
import type { FailedJobView } from "./system/ops-view";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => undefined }),
  usePathname: () => "/admin/system",
}));
vi.mock("./system/actions", () => ({
  failedJobAction: vi.fn(),
  previewDiscardLikeAction: vi.fn(),
  stepUpForDiscardLikeAction: vi.fn(),
  discardLikeAction: vi.fn(),
}));

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
    this.setAttribute("open", "");
  };
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) {
    if (!this.hasAttribute("open")) return;
    this.removeAttribute("open");
    this.dispatchEvent(new Event("close"));
  };
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** A jsdom matchMedia where only the desktop (lg) query answers `desktop`. */
function viewport(desktop: boolean): void {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes("1024px") ? desktop : false,
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
}

const job = (over: Partial<FailedJobView>): FailedJobView => ({
  id: "j1",
  job: "email.send",
  failedAt: "5 Dec 2026, 10:00",
  attempts: 5,
  retries: 0,
  status: "failed",
  statusLabel: "Failed",
  tone: "warning",
  error: "SMTP refused",
  note: null,
  canRetry: true,
  canDiscard: true,
  canDiscardLike: false,
  ...over,
});

const entry: AuditTableRow = {
  id: "a1",
  when: "5 Dec 2026, 10:00",
  actorName: "Amina Owner",
  actorRole: "Owner",
  label: "Admin read",
  action: "admin.read",
  entity: "audit_logs",
  entityId: null,
  meta: {},
};

describe("admin lists are cards on phones, tables from lg (P2-C close D2)", () => {
  it("[P2-15] Failed jobs: a phone shows a card per job with Retry and Discard in view, no table", () => {
    viewport(false);
    render(
      <FailedJobsTable
        rows={[job({}), job({ id: "j2", job: "push.send", canRetry: false })]}
        olderHref={null}
      />,
    );
    expect(screen.queryByRole("table")).toBeNull();
    // The section keeps its visible title and region name on a phone, as the table caption gives them from lg.
    expect(screen.getByRole("region", { name: "Failed jobs" })).toBeTruthy();
    const cards = screen.getAllByTestId("failed-job-row");
    expect(cards).toHaveLength(2);
    const first = within(cards[0] as HTMLElement);
    expect(first.getByText("email.send")).toBeTruthy();
    expect(first.getByTestId("failed-job-status").textContent).toBe("Failed");
    expect(first.getByTestId("failed-job-retry")).toBeTruthy();
    expect(first.getByTestId("failed-job-discard")).toBeTruthy();
    expect(within(cards[1] as HTMLElement).queryByTestId("failed-job-retry")).toBeNull();
  });

  it("[P2-15] Failed jobs: from lg it is the table, rows carrying the same test id", () => {
    viewport(true);
    render(<FailedJobsTable rows={[job({})]} olderHref={null} />);
    expect(screen.getByRole("table")).toBeTruthy();
    expect(screen.getByTestId("failed-job-row").tagName).toBe("TR");
  });

  it("[P2-15] Failed jobs: no jobs shows the empty message on a phone too", () => {
    viewport(false);
    render(<FailedJobsTable rows={[]} olderHref={null} />);
    expect(screen.getByText("No failed jobs. Nothing to retry.")).toBeTruthy();
    expect(screen.getByRole("region", { name: "Failed jobs" })).toBeTruthy();
  });

  it("[P2-15] Audit log: a phone card opens the entry's side panel", () => {
    viewport(false);
    render(<AuditLogTable rows={[entry]} />);
    expect(screen.queryByRole("table")).toBeNull();
    const card = screen.getByTestId("audit-row");
    expect(card.getAttribute("data-action")).toBe("admin.read");
    fireEvent.click(
      within(card).getByRole("button", { name: "Open Admin read, 5 Dec 2026, 10:00" }),
    );
    expect(screen.getByRole("dialog", { name: "Admin read" })).toBeTruthy();
  });

  it("[P2-15] Audit log: from lg the table rows carry the row test id and action", () => {
    viewport(true);
    render(<AuditLogTable rows={[entry]} />);
    const row = screen.getByTestId("audit-row");
    expect(row.tagName).toBe("TR");
    expect(row.getAttribute("data-action")).toBe("admin.read");
  });

  it("[P2-15] Audit log: no entries shows the empty state on a phone", () => {
    viewport(false);
    render(<AuditLogTable rows={[]} />);
    expect(screen.getByTestId("audit-empty")).toBeTruthy();
  });

  it("[P2-11] Overview: a phone shows each application as a card linking to its review", () => {
    viewport(false);
    render(
      <OverviewApplications
        rows={[
          { id: "p1", business: "Brew & Bloom", town: "Leeds", plan: "Monthly", applied: "4 Dec" },
        ]}
      />,
    );
    expect(screen.queryByRole("table")).toBeNull();
    const link = screen.getByRole("link", { name: /Brew & Bloom/ });
    expect(link.getAttribute("href")).toBe("/admin/applications/p1");
    expect(link.textContent).toContain("Leeds");
  });

  it("[P2-11] Overview: from lg it is the table", () => {
    viewport(true);
    render(
      <OverviewApplications
        rows={[
          { id: "p1", business: "Brew & Bloom", town: "Leeds", plan: "Monthly", applied: "4 Dec" },
        ]}
      />,
    );
    expect(screen.getByRole("table")).toBeTruthy();
  });

  /**
   * KI-321 (CI 47523849208, desktop WebKit, admin-team.spec): the server can't know the width, so it sends the
   * phone cards; on a desktop the table replaces them once React runs. A click on a card before then had no
   * handler and was lost. The card lists stay inert and marked `data-hydrating` until React owns them, so a
   * click waits (Playwright retries a target that can't receive the pointer) and lands on the live layout.
   */
  it("[P2-15] Audit log and Failed jobs: the server's card lists are inert and marked until hydrated", () => {
    viewport(false);
    const html = renderToString(
      <>
        <AuditLogTable rows={[entry]} />
        <FailedJobsTable rows={[job({})]} olderHref={null} />
      </>,
    );
    const lists = html.match(/<ul[^>]*>/g) ?? [];
    expect(lists).toHaveLength(2);
    for (const ul of lists) {
      expect(ul).toContain('inert=""');
      expect(ul).toContain('data-hydrating=""');
    }
  });

  it("[P2-15] Audit log and Failed jobs: once hydrated the card lists take clicks and carry no marker", () => {
    viewport(false);
    render(
      <>
        <AuditLogTable rows={[entry]} />
        <FailedJobsTable rows={[job({})]} olderHref={null} />
      </>,
    );
    expect(document.querySelector("[data-hydrating]")).toBeNull();
    expect(document.querySelector("[inert]")).toBeNull();
  });
});
