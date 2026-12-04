import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { EmptyState } from "@/components/ui/EmptyState";
import { TextField } from "@/components/ui/TextField";
import { RemoveOffer } from "@/features/admin/offers/RemoveOffer";
import { endLabel } from "@/features/offers/when";
import { normaliseSearch } from "@/lib/offers/feed";
import { gateAdminRoute } from "@/server/portal/gate";
import { readRemovableOffers } from "@/server/services/offer-claims";
import type { Metadata } from "next";

export const metadata: Metadata = { title: "Moderation" };

/** Live offers with Remove (P3-06, PRODUCT §16). The reports queue joins it in P4-04. */
export default async function AdminModerationPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const { scope } = await gateAdminRoute("/admin/moderation");
  const search = normaliseSearch((await searchParams)["q"]);
  const offers = await readRemovableOffers(scope, search);
  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-4 px-4 py-8">
      <div className="flex flex-col gap-1">
        <h1 className="text-h1">Moderation</h1>
        <p className="text-body text-ink-2">Live offers. Remove one that misleads customers.</p>
      </div>
      <form role="search" className="flex flex-col gap-2 sm:flex-row sm:items-start">
        <TextField
          label="Search offers"
          name="q"
          hint="Offer title, shop name or shop code."
          defaultValue={search ?? ""}
          className="min-w-0 flex-1"
        />
        <Button type="submit" size={46} className="sm:mt-1.5">
          Search
        </Button>
      </form>
      {offers.length === 0 ? (
        <Card data-testid="moderation-empty">
          <EmptyState title={search ? "No live offers found" : "No live offers"} />
        </Card>
      ) : (
        <ul className="flex flex-col gap-3" data-testid="moderation-offers">
          {offers.map((o) => (
            <li key={o.id} data-testid="moderation-offer" data-offer-id={o.id}>
              <Card className="flex flex-col gap-3 p-4 sm:flex-row sm:items-start sm:justify-between">
                <div className="flex min-w-0 flex-col gap-1">
                  <h2 className="text-h3 [overflow-wrap:anywhere]">{o.title}</h2>
                  <p className="text-small text-ink-2 [overflow-wrap:anywhere]">
                    {o.shopName} · <span className="font-mono">{o.shopCode}</span> · until{" "}
                    {endLabel(o.endsAt)}
                  </p>
                  <p className="text-body [overflow-wrap:anywhere] whitespace-pre-line">
                    {o.description}
                  </p>
                  {o.audience === "private" ? (
                    <span>
                      <Badge>Private offer</Badge>
                    </span>
                  ) : null}
                </div>
                <RemoveOffer offerId={o.id} title={o.title} />
              </Card>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
