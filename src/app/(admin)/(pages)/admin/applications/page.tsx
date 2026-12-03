import {
  ApplicationsBoard,
  type ApplicationRowView,
} from "@/features/admin/applications/ApplicationsBoard";
import { encodeAppCursor, parseAppTab, parseCursor } from "@/features/admin/params";
import { formatDate } from "@/lib/format-date";
import { gateAdminRoute } from "@/server/portal/gate";
import { listApplicationsPage } from "@/server/services/applications";
import type { Metadata } from "next";

export const metadata: Metadata = { title: "Applications" };
export const dynamic = "force-dynamic";

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

/**
 * Admin Applications (P2-09, PRODUCT §15–16): admin owner, support and finance (moderators get the not-allowed
 * page: applications hold the applicant's personal details). The tab and the keyset cursor come from the URL as
 * untrusted text and parse to known values. The read is audited (M6).
 */
export default async function AdminApplicationsPage({
  searchParams,
}: {
  searchParams: SearchParams;
}): Promise<React.JSX.Element> {
  const { scope } = await gateAdminRoute("/admin/applications");
  const query = await searchParams;
  const tab = parseAppTab(query["tab"]);
  const after = parseCursor(query["after"]);
  const page = await listApplicationsPage(scope, { status: tab, after });
  const rows: ApplicationRowView[] = page.items.map((a) => ({
    id: a.id,
    business: a.businessName,
    town: a.town ?? "—",
    plan: a.plan === "lifetime" ? "Lifetime" : "Monthly",
    applied: formatDate(a.createdAt),
    appliedIso: a.createdAt.toISOString(),
  }));
  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-4 px-4 py-8">
      <div className="flex flex-col gap-1">
        <h1 className="text-h1">Applications</h1>
        <p className="text-body text-ink-2">
          Shops that applied to join. Open one to review, activate or reject it.
        </p>
      </div>
      <ApplicationsBoard
        tab={tab}
        counts={page.counts}
        rows={rows}
        older={page.next ? encodeAppCursor(page.next) : null}
        paged={after !== null}
      />
    </div>
  );
}
