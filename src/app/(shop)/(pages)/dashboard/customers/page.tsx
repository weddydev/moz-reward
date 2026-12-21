import { CustomerExport } from "@/features/customers/CustomerExport";
import { CustomersBoard } from "@/features/customers/CustomersBoard";
import { exportReasonMessage, parseSegment, parseSort } from "@/features/customers/params";
import { SendPrivateOffer } from "@/features/offers/SendPrivateOffer";
import { CUSTOMER_PAGE_SIZE } from "@/lib/customers";
import { isOfferSegment } from "@/lib/offers/rules";
import { gateShopRoute } from "@/server/portal/gate";
import { readCustomerDirectory, readSegmentCounts } from "@/server/repos/customers";
import { readShopCountry } from "@/server/repos/shop-settings";
import { readExportAllowance } from "@/server/services/customer-export";
import { readerCanManage } from "@/server/services/offers";
import { readPlanView } from "@/server/services/plan-guard";
import type { Metadata } from "next";

export const metadata: Metadata = { title: "Customers" };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

/**
 * The shop's Customers page (P2-03, PRODUCT §14, DESIGN §15 screen 16): owner and staff. Segment tabs with counts
 * and the sort come from the URL (untrusted text, parsed to known values); the server reads the first page through
 * the scoped directory definer (only this shop's members). Search, further pages and the export run through the
 * customers actions. The owner exports the list as CSV after a TOTP check; `?export=` carries a download refusal.
 */
export default async function ShopCustomersPage({
  searchParams,
}: {
  searchParams: SearchParams;
}): Promise<React.JSX.Element> {
  const { shopId, scope, role } = await gateShopRoute("/dashboard/customers");
  const query = await searchParams;
  const segment = parseSegment(query["segment"]);
  const sort = parseSort(query["sort"]);
  const exportMessage = exportReasonMessage(query["export"]);
  const now = new Date();
  const [page, counts, canSend, planView, allowance, country] = await Promise.all([
    readCustomerDirectory(scope, {
      now,
      segment,
      sort,
      search: null,
      after: null,
      limit: CUSTOMER_PAGE_SIZE,
    }),
    readSegmentCounts(scope, now),
    readerCanManage(scope),
    readPlanView(scope, now),
    // Only an owner's own session exports (view-as reads the directory only, P2-12).
    role === "owner" && scope.kind === "shop" ? readExportAllowance(scope, now) : null,
    readShopCountry(scope),
  ]);
  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-4 px-4 py-8">
      <div className="flex flex-col gap-1">
        <h1 className="text-h1">Customers</h1>
        <p className="text-body text-ink-2">Your members, their visits and their progress.</p>
      </div>
      {exportMessage ? (
        <p role="alert" className="text-body text-danger" data-testid="customers-export-reason">
          {exportMessage}
        </p>
      ) : null}
      <CustomersBoard
        shopId={shopId}
        segment={segment}
        sort={sort}
        counts={{
          all: counts.all,
          lapsed: counts.lapsed,
          close: counts.close,
          top: counts.top,
          new: counts.new,
        }}
        topAsOf={counts.topAsOf}
        rows={page.rows}
        next={page.next}
        now={now}
        country={country}
        actions={
          <>
            {canSend && !planView?.locks.offer ? (
              <SendPrivateOffer
                shopId={shopId}
                target={{ segment: isOfferSegment(segment) ? segment : "lapsed" }}
                country={country}
              />
            ) : null}
            {allowance ? (
              <CustomerExport shopId={shopId} members={counts.all} allowance={allowance} />
            ) : null}
          </>
        }
      />
    </div>
  );
}
