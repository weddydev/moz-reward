import { ErrorState } from "@/components/ui/ErrorState";
import { OverviewBoard } from "@/features/admin/overview/OverviewBoard";
import { overviewView } from "@/features/admin/overview/view";
import { workerView } from "@/features/admin/system/ops-view";
import { log } from "@/server/log";
import { healthSnapshotSchema } from "@/server/ops/health-rules";
import { gateAdminRoute } from "@/server/portal/gate";
import { readOpsSnapshot } from "@/server/repos/ops";
import { readAdminOverview } from "@/server/services/admin-overview";
import type { Metadata } from "next";

export const metadata: Metadata = { title: "Overview" };
export const dynamic = "force-dynamic";

function Shell({ children }: { children: React.ReactNode }): React.JSX.Element {
  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-5 px-4 py-6 lg:py-8">
      <div className="flex flex-col gap-1">
        <h1 className="text-h1">Overview</h1>
        <p className="text-body text-ink-2">
          The platform at a glance: shops, members, activity and what needs you.
        </p>
      </div>
      {children}
    </div>
  );
}

/**
 * Admin Overview (screen 19; PRODUCT §16; P2-15 plan §6): every admin role, sections filtered by role in the definer
 * and the view model (design check LOW 2). The shared gate (P0-12) answers before anything streams. The numbers are
 * one audited read (cached 60 s per role); the owner's worker row is the System page's rule (stale after 180 s). A
 * failed read shows the error state, never partial numbers. The main landmark is the admin shell's.
 */
export default async function AdminOverviewPage(): Promise<React.JSX.Element> {
  const { scope } = await gateAdminRoute("/admin");
  const now = new Date();
  let view;
  try {
    const [data, snapshotRow] = await Promise.all([
      readAdminOverview(scope),
      scope.role === "owner" ? readOpsSnapshot(scope) : Promise.resolve(null),
    ]);
    const parsed = snapshotRow ? healthSnapshotSchema.safeParse(snapshotRow.data) : null;
    view = overviewView({
      role: data.role,
      aggregates: data.aggregates,
      applications: data.applications,
      worker: scope.role === "owner" ? workerView(parsed?.success ? parsed.data : null, now) : null,
    });
  } catch (err) {
    log().error({ err }, "admin overview: read failed");
    return (
      <Shell>
        <ErrorState
          title="The overview can't load right now"
          message="Nothing is shown rather than numbers that might be wrong. Reload in a minute."
        />
      </Shell>
    );
  }
  return (
    <Shell>
      <OverviewBoard view={view} />
    </Shell>
  );
}
