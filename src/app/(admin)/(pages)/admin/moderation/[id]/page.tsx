import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Badge } from "@/components/ui/Badge";
import { Card } from "@/components/ui/Card";
import { Icon } from "@/components/ui/Icon";
import { DecisionPanel } from "@/features/admin/moderation/DecisionPanel";
import {
  actionLabel,
  kindLabel,
  MODERATION_PATH,
  reporterLabel,
  slaBadge,
  sourceLabel,
} from "@/features/admin/moderation/view";
import { REPORT_REASON_LABELS } from "@/features/moderation/view";
import type { MarketplaceCategory } from "@/lib/content-settings";
import { formatDateTime } from "@/lib/format-date";
import { priceLabel } from "@/lib/marketplace/listing-fields";
import { STRIKES_TO_SUSPEND } from "@/lib/moderation/policy";
import type { AdminScope } from "@/server/authz/scope";
import { isAppError } from "@/server/errors";
import { gateAdminRoute } from "@/server/portal/gate";
import type { ItemTarget } from "@/server/repos/moderation-queue";
import { readSetting } from "@/server/services/content-settings";
import { MODERATION_MESSAGES } from "@/server/services/moderation-messages";
import { type ItemPage, readItemPage } from "@/server/services/moderation-queue";
import type { Metadata } from "next";

export const metadata: Metadata = { title: "Moderation item" };
export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TONE = { ok: "neutral", warning: "warning", danger: "danger" } as const;
const LISTING_STATE: Readonly<Record<string, string>> = {
  pending_review: "Under review",
  active: "Live",
  sold: "Sold",
  ended: "Ended",
  removed: "Removed",
};

async function load(scope: AdminScope, id: string): Promise<ItemPage> {
  if (!UUID.test(id)) notFound();
  try {
    return await readItemPage(scope, id.toLowerCase());
  } catch (err) {
    if (isAppError(err) && err.code === "NOT_FOUND") notFound();
    throw err;
  }
}

function Section({
  id,
  title,
  children,
}: {
  id: string;
  title: string;
  children: React.ReactNode;
}): React.JSX.Element {
  return (
    <section aria-labelledby={id} data-testid={id}>
      <Card className="flex flex-col gap-3 p-5">
        <h2 id={id} className="text-h3">
          {title}
        </h2>
        {children}
      </Card>
    </section>
  );
}

function titleOf(p: ItemPage): string {
  const t = p.target;
  if (t?.kind === "listing" || t?.kind === "offer") return t.title;
  if (t?.kind === "feedback") return `Feedback for ${t.shopName}`;
  if (p.item.kind === "seller")
    return p.seller?.sellerCode ? `Seller ${p.seller.sellerCode}` : "A seller";
  return "No longer available";
}

function Row({ term, children }: { term: string; children: React.ReactNode }): React.JSX.Element {
  return (
    <>
      <dt className="text-ink-2">{term}</dt>
      <dd className="[overflow-wrap:anywhere]">{children}</dd>
    </>
  );
}

function Content({
  target,
  categories,
}: {
  target: ItemTarget | null;
  categories: readonly MarketplaceCategory[];
}): React.JSX.Element {
  if (!target) return <p className="text-body text-ink-2">This is no longer stored.</p>;
  if (target.kind === "seller")
    return <p className="text-body text-ink-2">A report about the seller as a whole.</p>;
  if (target.kind === "feedback")
    return (
      <dl className="text-small grid gap-x-4 gap-y-1 sm:grid-cols-[auto_minmax(0,1fr)]">
        <Row term="Shop">{target.shopName}</Row>
        <Row term="Left">{formatDateTime(target.createdAt)}</Row>
        <Row term="Note">
          <span className="whitespace-pre-line" data-testid="item-note">
            {target.note ?? "No note (removed or never written)."}
          </span>
        </Row>
      </dl>
    );
  if (target.kind === "offer")
    return (
      <>
        <p className="text-body [overflow-wrap:anywhere] whitespace-pre-line">
          {target.description}
        </p>
        <dl className="text-small grid gap-x-4 gap-y-1 sm:grid-cols-[auto_minmax(0,1fr)]">
          <Row term="Shop">{target.shopName}</Row>
          <Row term="State">{target.status}</Row>
          <Row term="Audience">{target.audience === "private" ? "Private offer" : "Everyone"}</Row>
          {target.flags > 0 ? <Row term="Flags">{target.flags} from members</Row> : null}
        </dl>
      </>
    );
  return (
    <>
      {target.photoIds.length > 0 ? (
        <ul aria-label="Photos" className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          {target.photoIds.map((id, n) => (
            <li key={id} className="bg-surface-2 aspect-square overflow-hidden rounded-[16px]">
              {/* A private variant streamed for moderators (never cached, never the CDN). */}
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={`/api/admin/moderation/photo?uploadId=${id}`}
                alt={`Photo ${String(n + 1)} of ${String(target.photoIds.length)}`}
                className="size-full object-cover"
                data-testid="item-photo"
              />
            </li>
          ))}
        </ul>
      ) : null}
      {target.live ? null : (
        <p className="text-small text-ink-2">
          The listing has been purged; this is the snapshot kept at its removal.
        </p>
      )}
      <p
        className="text-body [overflow-wrap:anywhere] whitespace-pre-line"
        data-testid="item-description"
      >
        {target.description}
      </p>
      <dl className="text-small grid gap-x-4 gap-y-1 sm:grid-cols-[auto_minmax(0,1fr)]">
        {target.status ? (
          <Row term="State">
            <span data-testid="item-listing-state">
              {LISTING_STATE[target.status] ?? target.status}
            </span>
          </Row>
        ) : null}
        {target.pricePence !== null ? (
          <Row term="Price">{priceLabel(target.pricePence, target.currency ?? "GBP")}</Row>
        ) : null}
        {target.category ? (
          <Row term="Category">
            {categories.find((c) => c.slug === target.category)?.label ?? target.category}
          </Row>
        ) : null}
        {target.areaLabel ? <Row term="Area">{target.areaLabel}</Row> : null}
        {target.sellerType === "business" ? (
          <Row term="Business">{target.businessName ?? "—"}</Row>
        ) : null}
        {target.createdAt ? <Row term="Posted">{formatDateTime(target.createdAt)}</Row> : null}
      </dl>
    </>
  );
}

/**
 * One moderation item (P4-04 plan §4.2): the content (a listing's text and photos, an offer, a feedback note), the
 * seller's standing (strikes, suspension), the reports (the reporter's first name and member ID, for moderators
 * only), the decision and the history. Admin Owner and Moderator.
 */
export default async function ModerationItemPage({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<React.JSX.Element> {
  const { scope } = await gateAdminRoute("/admin/moderation/[id]");
  const { id } = await params;
  const [p, categories] = await Promise.all([
    load(scope, id),
    readSetting("marketplace_categories"),
  ]);
  const { item, seller, reports, history } = p;
  const sla = item.status === "open" ? slaBadge(item.slaDueAt, new Date()) : null;
  const title = titleOf(p);
  return (
    <div
      className="mx-auto flex w-full max-w-3xl flex-col gap-4 px-4 py-8 lg:max-w-6xl"
      data-testid="moderation-item"
      data-status={item.status}
    >
      <Link
        href={MODERATION_PATH}
        className="text-small text-ink-2 hit-44 inline-flex items-center gap-1 self-start font-semibold"
      >
        <Icon icon={ArrowLeft} size={16} />
        Moderation
      </Link>
      <div className="flex flex-col gap-2">
        <h1 className="text-h1 [overflow-wrap:anywhere]">{title}</h1>
        <div className="flex flex-wrap items-center gap-2">
          <Badge>{kindLabel(item.kind)}</Badge>
          <Badge>{sourceLabel(item.source)}</Badge>
          {sla ? (
            <Badge tone={TONE[sla.tone]} data-testid="item-sla">
              {sla.text}
            </Badge>
          ) : (
            <Badge tone="closed" data-testid="item-decided">
              Decided {item.decidedAt ? formatDateTime(item.decidedAt) : ""}
            </Badge>
          )}
        </div>
        <p className="text-small text-ink-2">
          Opened {formatDateTime(item.openedAt)} · review due {formatDateTime(item.slaDueAt)}
        </p>
        {item.matchedTerms.length > 0 ? (
          <p className="text-small" data-testid="item-terms">
            <span className="text-ink-2">Matched terms: </span>
            <span className="font-semibold">{item.matchedTerms.join(", ")}</span>
          </p>
        ) : null}
      </div>

      {/* From lg: what is decided on the left, the decision and its history in a sticky column on the right, so the
          moderator acts without scrolling past the content (DESIGN §5; P4-A close D5). Phones keep one column. */}
      <div className="flex flex-col gap-4 lg:grid lg:grid-cols-[minmax(0,1fr)_minmax(0,24rem)] lg:items-start lg:gap-6">
        <div className="flex min-w-0 flex-col gap-4">
          <Section id="item-content" title="Content">
            <Content target={p.target} categories={categories} />
          </Section>

          {seller ? (
            <Section id="item-seller" title="Seller">
              <dl className="text-small grid gap-x-4 gap-y-1 sm:grid-cols-[auto_minmax(0,1fr)]">
                <Row term="Seller code">
                  <span className="font-mono">{seller.sellerCode ?? "—"}</span>
                </Row>
                <Row term="Name">{seller.fullName?.split(/\s+/)[0] ?? "Erased account"}</Row>
                <Row term="Listings posted">{seller.listingsPosted}</Row>
                <Row term="Strikes">
                  <span data-testid="item-strikes">
                    {seller.activeStrikes} of {STRIKES_TO_SUSPEND} active
                  </span>
                </Row>
                <Row term="Marketplace">
                  <span data-testid="item-suspension">
                    {seller.suspension
                      ? `Suspended since ${formatDateTime(seller.suspension.since)}${seller.suspension.automatic ? ` (${String(STRIKES_TO_SUSPEND)} strikes)` : ""}`
                      : "Can sell"}
                  </span>
                </Row>
              </dl>
            </Section>
          ) : null}

          <Section id="item-reports" title={`Reports (${String(reports.length)})`}>
            {reports.length === 0 ? (
              <p className="text-small text-ink-2">
                No reports: {sourceLabel(item.source).toLowerCase()}.
              </p>
            ) : (
              <ul className="divide-line flex flex-col divide-y">
                {reports.map((r) => (
                  <li key={r.id} className="flex flex-col gap-1 py-2" data-testid="item-report">
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <span className="font-semibold">{REPORT_REASON_LABELS[r.reason]}</span>
                      <span className="text-small text-ink-2">{formatDateTime(r.createdAt)}</span>
                    </div>
                    {r.details ? (
                      <p className="text-small [overflow-wrap:anywhere] whitespace-pre-line">
                        {r.details}
                      </p>
                    ) : null}
                    <span className="text-small text-ink-2" data-testid="item-reporter">
                      {r.reporterShop
                        ? `${r.reporterShop} team`
                        : reporterLabel({ fullName: r.reporterName, memberId: r.reporterMemberId })}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </Section>
        </div>
        <div className="flex min-w-0 flex-col gap-4 lg:sticky lg:top-6" data-testid="item-side">
          {item.status === "open" ? (
            <Section id="item-decision" title="Decision">
              <DecisionPanel
                itemId={item.id}
                kind={item.kind}
                version={item.version}
                disabledReason={p.viewerReported ? MODERATION_MESSAGES.reporter : null}
                held={p.target?.kind === "listing" && p.target.status === "pending_review"}
              />
            </Section>
          ) : null}

          <Section id="item-history" title="History">
            {history.length === 0 ? (
              <p className="text-small text-ink-2">No decisions yet.</p>
            ) : (
              <ol className="divide-line flex flex-col divide-y">
                {history.map((h) => (
                  <li key={h.id} className="flex flex-col gap-1 py-2" data-testid="item-action">
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <span className="font-semibold">{actionLabel(h.action)}</span>
                      <span className="text-small text-ink-2">{formatDateTime(h.createdAt)}</span>
                    </div>
                    {h.reason ? (
                      <p className="text-small [overflow-wrap:anywhere]">Reason: {h.reason}</p>
                    ) : null}
                    <span className="text-small text-ink-2">
                      {h.actorName ?? "A former admin"}
                      {h.soleModerator ? " · the only moderator at the time" : ""}
                      {h.appealStatus
                        ? ` · appeal ${h.appealStatus === "open" ? "waiting" : h.appealStatus === "granted" ? "granted" : "refused"}`
                        : ""}
                    </span>
                  </li>
                ))}
              </ol>
            )}
          </Section>
        </div>
      </div>
    </div>
  );
}
