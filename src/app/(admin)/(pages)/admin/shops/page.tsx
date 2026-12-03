import { encodeShopCursor, parseShopsQuery, shopsHref } from "@/features/admin/shops/params";
import { ShopsBoard, type ShopRowView } from "@/features/admin/shops/ShopsBoard";
import { gateAdminRoute } from "@/server/portal/gate";
import { listAdminShopsPage, SHOP_BILLING_READERS } from "@/server/services/admin-shops";
import type { Metadata } from "next";

export const metadata: Metadata = { title: "Shops" };
export const dynamic = "force-dynamic";

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

/**
 * Admin Shops (P2-12, PRODUCT §16; plan §4): admin owner and support (other roles get the not-allowed page). The
 * filters and the keyset cursor come from the URL as untrusted text and parse to known values. The read is audited.
 */
export default async function AdminShopsPage({
  searchParams,
}: {
  searchParams: SearchParams;
}): Promise<React.JSX.Element> {
  const { scope, role } = await gateAdminRoute("/admin/shops");
  const query = parseShopsQuery(await searchParams);
  const canFilterPlan = SHOP_BILLING_READERS.includes(role);
  const form = canFilterPlan ? query.form : { ...query.form, plan: "" };
  const page = await listAdminShopsPage(scope, { filters: query.filters, after: query.after });
  const rows: ShopRowView[] = page.items.map((s) => ({
    id: s.id,
    name: s.tradingName ?? s.name,
    legalName: s.tradingName && s.tradingName !== s.name ? s.name : null,
    shopCode: s.shopCode,
    category: s.category,
    place: [s.town, s.postcode?.split(" ")[0]].filter(Boolean).join(" · ") || "—",
    status: s.status,
  }));
  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-4 px-4 py-8">
      <div className="flex flex-col gap-1">
        <h1 className="text-h1">Shops</h1>
        <p className="text-body text-ink-2">
          Every shop on Moz Rewards. Open one to see its team and numbers, suspend or close it, or
          view it as the shop sees it.
        </p>
      </div>
      <ShopsBoard
        form={form}
        categories={page.categories}
        canFilterPlan={canFilterPlan}
        rows={rows}
        nextHref={page.next ? shopsHref(form, encodeShopCursor(page.next)) : null}
        firstHref={shopsHref(form)}
        paged={query.after !== null}
      />
    </div>
  );
}
