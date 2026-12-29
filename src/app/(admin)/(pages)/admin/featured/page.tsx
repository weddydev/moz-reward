import { FeaturedBoard } from "@/features/admin/featured/FeaturedBoard";
import { slotRowView, takenNow } from "@/features/admin/featured/rows";
import { londonDate } from "@/lib/time";
import { gateAdminRoute } from "@/server/portal/gate";
import { readFeaturedPage } from "@/server/services/featured-slots";
import type { Metadata } from "next";

export const metadata: Metadata = { title: "Featured slots" };
export const dynamic = "force-dynamic";

/**
 * Featured slots (P3-13, PRODUCT §10, §16): admin owner and finance. Running and upcoming slots (cancelled ones
 * too), then the latest ended ones, with each slot's payment; booking, moving, cancelling and recording a payment
 * happen in dialogs. One audited read.
 */
export default async function AdminFeaturedPage(): Promise<React.JSX.Element> {
  const { scope } = await gateAdminRoute("/admin/featured");
  const now = new Date();
  const page = await readFeaturedPage(scope, now);
  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-6 px-4 py-8">
      <div className="flex flex-col gap-1">
        <h1 className="text-h1">Featured slots</h1>
        <p className="text-body text-ink-2">
          Paid places in the offers feed: at most three shops in each country at any moment.
          Payments are recorded by hand once received.
        </p>
      </div>
      <FeaturedBoard
        current={page.current.map((s) => slotRowView(s, now))}
        ended={page.ended.map((s) => slotRowView(s, now))}
        taken={takenNow(page.current, now)}
        today={londonDate(now)}
      />
    </div>
  );
}
