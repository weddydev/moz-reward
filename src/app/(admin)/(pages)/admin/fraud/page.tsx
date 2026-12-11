import { FraudBoard, type FraudRowView } from "@/features/admin/fraud/FraudBoard";
import { flagStatus, fraudHref, parseFraudQuery, ruleLabel } from "@/features/admin/fraud/view";
import { formatDateTime } from "@/lib/format-date";
import { gateAdminRoute } from "@/server/portal/gate";
import { listFraudFlags } from "@/server/services/fraud-monitor";
import type { Metadata } from "next";

export const metadata: Metadata = { title: "Fraud monitor" };
export const dynamic = "force-dynamic";

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

/**
 * The fraud monitor (P4-08 plan §6; PRODUCT §16): admin owner, support and moderator (others get the not-allowed
 * page). Filters and the cursor come from the URL as untrusted text and parse to known values; the service checks
 * them again, counts the read limit and writes one `admin.read` per page naming the filters used (M1).
 */
export default async function AdminFraudPage({
  searchParams,
}: {
  searchParams: SearchParams;
}): Promise<React.JSX.Element> {
  const { scope } = await gateAdminRoute("/admin/fraud");
  const { form, before } = parseFraudQuery(await searchParams);
  const page = await listFraudFlags(scope, {
    status: form.status,
    severity: form.severity || undefined,
    rule: form.rule || undefined,
    shopId: form.shop || undefined,
    from: form.from || undefined,
    to: form.to || undefined,
    before,
  });
  const rows: FraudRowView[] = page.items.map((f) => ({
    id: f.id,
    severity: f.severity,
    rule: ruleLabel(f.rule),
    shop: f.shopName ?? "—",
    created: formatDateTime(f.createdAt),
    createdIso: f.createdAt.toISOString(),
    status: flagStatus(f.status, f.resolution),
    failed: f.resolution === "action_failed",
  }));
  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-4 px-4 py-8">
      <div className="flex flex-col gap-1">
        <h1 className="text-h1">Fraud monitor</h1>
        <p className="text-body text-ink-2">
          Flags raised by the fraud rules. Open one to see its evidence, then dismiss it or act.
        </p>
      </div>
      <FraudBoard
        form={form}
        shopName={form.shop ? (page.items[0]?.shopName ?? null) : null}
        rows={rows}
        nextHref={page.next ? fraudHref(form, page.next) : null}
        paged={before !== undefined}
      />
    </div>
  );
}
