// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const data = vi.hoisted(() => ({ olderCursor: null as string | null }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));
vi.mock("@/server/portal/gate", () => ({ gateAdminRoute: () => Promise.resolve({ scope: {} }) }));
vi.mock("@/server/repos/ops", () => ({ readOpsSnapshot: () => Promise.resolve(null) }));
vi.mock("@/server/services/system-page", () => ({
  readSystemPage: () =>
    Promise.resolve({
      failedJobs: [],
      olderCursor: data.olderCursor,
      integrity: { counts: {}, oldest: [] },
    }),
  readSystemRouteStats: () => Promise.resolve(null),
}));
vi.mock("@/features/admin/system/RunReconciliation", () => ({ RunReconciliation: () => null }));
vi.mock("@/features/admin/system/FailedJobsTable", () => ({
  FailedJobsTable: (p: { olderHref: string | null; older?: boolean }) => (
    <p data-testid="jobs" data-older={String(p.older)}>
      {p.olderHref ?? "none"}
    </p>
  ),
}));

import SystemPage from "./page";

const show = async (search: Record<string, string>) => {
  render(await SystemPage({ searchParams: Promise.resolve(search) }));
  return screen.getByTestId("jobs");
};

describe("[P5-14] admin System page: older failed jobs", () => {
  beforeEach(() => {
    data.olderCursor = null;
  });
  afterEach(cleanup);

  it("[P5-14] the link to the older ones opens at the jobs", async () => {
    data.olderCursor = "2027-01-01T10:00:00.000Z_a";
    const jobs = await show({});
    expect(jobs).toHaveTextContent(
      "/admin/system?before=2027-01-01T10%3A00%3A00.000Z_a#failed-jobs",
    );
    expect(jobs).toHaveAttribute("data-older", "false");
  });

  it("[P5-14] a page opened through that link is marked as an older one", async () => {
    const jobs = await show({ before: "2027-01-01T10:00:00.000Z_a" });
    expect(jobs).toHaveAttribute("data-older", "true");
    expect(jobs).toHaveTextContent("none");
  });
});
