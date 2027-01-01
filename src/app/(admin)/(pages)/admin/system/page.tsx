import { Card } from "@/components/ui/Card";
import { FailedJobsTable } from "@/features/admin/system/FailedJobsTable";
import { failedJobView, integrityView, workerView } from "@/features/admin/system/ops-view";
import { routeStatsView } from "@/features/admin/system/route-stats-view";
import { RouteStatsTable } from "@/features/admin/system/RouteStatsTable";
import { RunReconciliation } from "@/features/admin/system/RunReconciliation";
import { SystemView } from "@/features/admin/system/SystemView";
import { systemView } from "@/features/admin/system/view-model";
import { healthSnapshotSchema } from "@/server/ops/health-rules";
import { gateAdminRoute } from "@/server/portal/gate";
import { readOpsSnapshot } from "@/server/repos/ops";
import { readSystemPage, readSystemRouteStats } from "@/server/services/system-page";
import type { Metadata } from "next";

export const metadata: Metadata = { title: "System" };
export const dynamic = "force-dynamic";

function Shell({ children }: { children: React.ReactNode }): React.JSX.Element {
  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-4 px-4 py-8">
      <h1 className="text-h1">System</h1>
      {children}
    </div>
  );
}

/**
 * Admin System page (P0-13, ARCHITECTURE §11; P2-15 step D): the health monitor's latest snapshot, the worker row
 * (red after 180 s), the failed jobs with retry / discard, and the open data-integrity issues with "Run
 * reconciliation now". Admin owner only (DECISIONS P0-13), with two-step verification; the database shows the
 * snapshot, the dead letters and the integrity issues to that role alone (RLS, the moz_ops_admin definers). The
 * shared gate (P0-12) answers before anything streams: signed out → 307 to staff sign-in, no TOTP → enrolment, any
 * other admin role → the 403 page. The main landmark is the admin shell's.
 */
export default async function SystemPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const { scope } = await gateAdminRoute("/admin/system");
  const before = (await searchParams)["before"];
  const [row, data, routeStats] = await Promise.all([
    readOpsSnapshot(scope),
    readSystemPage(scope, typeof before === "string" ? before : undefined),
    readSystemRouteStats(scope),
  ]);
  const now = new Date();
  const parsed = row ? healthSnapshotSchema.safeParse(row.data) : null;
  const snapshot = parsed?.success ? parsed.data : null;
  const worker = workerView(snapshot, now);
  const integrity = integrityView(
    data.integrity,
    snapshot?.sweeps.find((s) => s.name === "integrity-check")?.lastRunAt ?? null,
    now,
  );
  return (
    <Shell>
      <p
        role={worker.stale ? "alert" : undefined}
        data-testid="worker-row"
        data-stale={worker.stale ? "true" : "false"}
        className={worker.stale ? "m-note font-semibold" : "text-small text-ink-2"}
      >
        {worker.text}
      </p>
      {snapshot ? (
        <SystemView view={systemView(snapshot, now)} />
      ) : parsed ? (
        <Card className="p-4">
          <p className="text-body">
            The stored snapshot can&apos;t be read (written by an older worker?). The next one
            arrives within a minute: reload.
          </p>
        </Card>
      ) : (
        <Card className="p-4">
          <p className="text-body">
            No health snapshot yet. The worker writes one every minute: check that it is running
            (RUNBOOK “Worker down”).
          </p>
        </Card>
      )}

      <RouteStatsTable card={routeStatsView(routeStats, now)} />

      <FailedJobsTable
        rows={data.failedJobs.map(failedJobView)}
        olderHref={
          data.olderCursor
            ? `/admin/system?before=${encodeURIComponent(data.olderCursor)}#failed-jobs`
            : null
        }
        older={typeof before === "string"}
      />

      <Card className="p-4 md:p-6" data-testid="integrity-card">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-h3">Data integrity</h2>
          <RunReconciliation />
        </div>
        <p className="text-small text-ink-2">Last run: {integrity.lastRun}</p>
        {integrity.total === 0 ? (
          <p className="text-small mt-2">No open issues.</p>
        ) : (
          <>
            <p className="text-small mt-2 font-semibold">
              {integrity.total} open {integrity.total === 1 ? "issue" : "issues"}
            </p>
            <dl className="divide-line divide-y">
              {integrity.counts.map((c) => (
                <div key={c.check} className="flex items-baseline justify-between gap-4 py-2">
                  <dt className="text-small text-ink-2">{c.label}</dt>
                  <dd className="text-small tabular font-semibold">{c.n}</dd>
                </div>
              ))}
            </dl>
            <h3 className="text-small mt-4 font-semibold">Oldest open</h3>
            <ul className="divide-line divide-y">
              {integrity.oldest.map((o) => (
                <li key={o.key} className="text-small flex flex-wrap justify-between gap-2 py-2">
                  <span>
                    {o.label} · <span className="break-all">{o.entity}</span>
                  </span>
                  <span className="text-ink-2">{o.detectedAt}</span>
                </li>
              ))}
            </ul>
          </>
        )}
      </Card>
    </Shell>
  );
}
