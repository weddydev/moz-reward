import { KitBoard } from "@/features/kit/KitBoard";
import { formatDate } from "@/lib/format-date";
import { tagLabel } from "@/lib/nfc-tag";
import { gateShopRoute } from "@/server/portal/gate";
import { readPlanView } from "@/server/services/plan-guard";
import { readKitPage } from "@/server/services/shop-kit";
import type { Metadata } from "next";

export const metadata: Metadata = { title: "QR & NFC kit" };

/** A tag's last-tap date (stored as the UK calendar date) as `7 Nov 2026`. */
const dayLabel = (isoDate: string): string => formatDate(new Date(`${isoDate}T12:00:00Z`));

/**
 * The shop's QR & NFC kit (P2-06, PRODUCT §14): the whole team's (the route's roles); the replacement request is
 * the owner's. Print files are rendered by the worker on the first visit after any change to what they print.
 */
export default async function ShopKitPage(): Promise<React.JSX.Element> {
  const { shopId, scope } = await gateShopRoute("/dashboard/kit");
  const [page, planView] = await Promise.all([readKitPage(scope), readPlanView(scope)]);
  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-6 px-4 py-8" data-testid="kit-page">
      <div className="flex flex-col gap-1">
        <h1 className="text-h1">QR &amp; NFC kit</h1>
        <p className="text-body text-ink-2">
          Put these where customers pay. Tapping the tag or scanning the code opens your shop page.
        </p>
      </div>
      <KitBoard
        shopId={shopId}
        shopCode={page.shopCode}
        nfcUrl={page.nfcUrl}
        files={page.files}
        canRequestReplacement={page.canRequestReplacement}
        planLock={planView?.locks.edit ?? null}
        tags={page.tags.map((t) => ({
          id: t.id,
          label: tagLabel(t),
          status: t.status,
          lastArrival: t.lastArrivalOn ? dayLabel(t.lastArrivalOn) : null,
        }))}
      />
    </div>
  );
}
