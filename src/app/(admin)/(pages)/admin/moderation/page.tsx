import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { EmptyState } from "@/components/ui/EmptyState";
import { TextField } from "@/components/ui/TextField";
import { AppealsPanel } from "@/features/admin/moderation/AppealsPanel";
import { ModerationTabs } from "@/features/admin/moderation/ModerationTabs";
import { type ModerationParams, parseModerationParams } from "@/features/admin/moderation/params";
import { QueuePanel } from "@/features/admin/moderation/QueuePanel";
import { RemoveOffer } from "@/features/admin/offers/RemoveOffer";
import { endLabel } from "@/features/offers/when";
import { normaliseSearch } from "@/lib/offers/feed";
import type { AdminScope } from "@/server/authz/scope";
import { gateAdminRoute } from "@/server/portal/gate";
import {
  readAppealsPage,
  readQueueCounts,
  readQueuePage,
} from "@/server/services/moderation-queue";
import { readRemovableOffers } from "@/server/services/offer-claims";
import type { Metadata } from "next";

export const metadata: Metadata = { title: "Moderation" };
export const dynamic = "force-dynamic";

/** P3-06's live offers with Remove (PRODUCT §16), now the third tab. */
async function OffersPanel({
  scope,
  q,
}: {
  scope: AdminScope;
  q: ModerationParams["q"];
}): Promise<React.JSX.Element> {
  const search = normaliseSearch(q);
  const offers = await readRemovableOffers(scope, search);
  return (
    <div className="flex flex-col gap-4">
      <p className="text-body text-ink-2">Live offers. Remove one that misleads customers.</p>
      <form role="search" className="flex flex-col gap-2 sm:flex-row sm:items-start">
        <input type="hidden" name="tab" value="offers" />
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

/**
 * The moderation page (P4-04 plan §4.2; PRODUCT §13, §16; COMPLIANCE §4): the Queue (reports, keyword holds, new
 * sellers' first listings, private offer flags; SLA timers, filters, "Open by link"), Appeals, and P3-06's Live
 * offers. Admin Owner and Moderator.
 */
export default async function AdminModerationPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const { scope } = await gateAdminRoute("/admin/moderation");
  const params = parseModerationParams(await searchParams);
  let panel: React.JSX.Element;
  let counts: { open: number; appeals: number };
  if (params.tab === "appeals") {
    const page = await readAppealsPage(scope, { status: params.status, after: params.before });
    counts = page.counts;
    panel = <AppealsPanel page={page} params={params} />;
  } else if (params.tab === "offers") {
    counts = await readQueueCounts(scope);
    panel = <OffersPanel scope={scope} q={params.q} />;
  } else {
    const page = await readQueuePage(scope, {
      status: params.status,
      kind: params.kind,
      breached: params.breached,
      after: params.before,
    });
    counts = page.counts;
    panel = <QueuePanel page={page} params={params} now={new Date()} />;
  }
  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-4 px-4 py-8">
      <div className="flex flex-col gap-1">
        <h1 className="text-h1">Moderation</h1>
        <p className="text-body text-ink-2">
          Reports, held listings and appeals, soonest due first. Every decision is in the audit log.
        </p>
      </div>
      <ModerationTabs tab={params.tab} counts={{ queue: counts.open, appeals: counts.appeals }}>
        {panel}
      </ModerationTabs>
    </div>
  );
}
