import { TransitionLink } from "@/components/motion";
import { Card } from "@/components/ui/Card";
import { EmptyState } from "@/components/ui/EmptyState";
import { AlertsSeen } from "@/features/feedback/AlertsSeen";
import { FeedbackList } from "@/features/feedback/FeedbackList";
import {
  filterQuery,
  INBOX_PAGE_SIZE,
  INBOX_PATH,
  inboxHref,
  parseFilters,
} from "@/features/feedback/inbox";
import { InboxFilters } from "@/features/feedback/InboxFilters";
import { decodeCursor, encodeCursor } from "@/features/requests/tabs";
import { gateShopRoute } from "@/server/portal/gate";
import { feedbackAlerts } from "@/server/portal/shell";
import { readRatingSummary } from "@/server/repos/feedback-inbox";
import { hasGooglePlace, readShopCountry } from "@/server/repos/shop-settings";
import { listFeedback } from "@/server/services/feedback-inbox";
import type { Metadata } from "next";

export const metadata: Metadata = { title: "Feedback" };

const LINK = "hit-44 text-small text-gold-deep font-semibold underline underline-offset-4";

/** The shop's private feedback (P3-03, PRODUCT §7). Stars filter this list and nothing else (COMPLIANCE §1). */
export default async function ShopFeedbackPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const { principal, shopId, scope, viewAs, role } = await gateShopRoute("/dashboard/feedback");
  const query = await searchParams;
  const filters = parseFilters(query);
  const before = decodeCursor(query["before"]);
  const [unread, summary, { rows, next }, onGoogle, country] = await Promise.all([
    viewAs ? 0 : feedbackAlerts(principal, shopId),
    readRatingSummary(scope),
    listFeedback(scope, { ...filterQuery(filters, new Date()), before, limit: INBOX_PAGE_SIZE }),
    hasGooglePlace(scope),
    readShopCountry(scope),
  ]);
  return (
    <div className="group/inbox mx-auto flex w-full max-w-6xl flex-col gap-4 px-4 py-8">
      <AlertsSeen shopId={shopId} unread={unread} />
      <div className="flex flex-col gap-1">
        <h1 className="text-h1">Feedback</h1>
        <p className="text-body text-ink-2">Private feedback from your customers.</p>
      </div>
      <Card className="flex flex-wrap items-baseline gap-x-3 p-4" data-testid="feedback-average">
        {summary.average === null ? (
          <p className="text-h3">No ratings yet</p>
        ) : (
          <>
            <p className="text-h1 tabular">{summary.average.toFixed(1)}</p>
            <p className="text-body text-ink-2">
              out of 5, from {summary.count.toLocaleString("en-GB")}{" "}
              {summary.count === 1 ? "rating" : "ratings"}, all time
            </p>
          </>
        )}
      </Card>
      {onGoogle ? null : (
        <Card className="flex flex-col gap-1 p-4" data-testid="feedback-no-google">
          <p className="text-body font-semibold">Customers can&apos;t post on Google yet</p>
          <p className="text-small text-ink-2">
            {role === "owner"
              ? "Add your Google Place ID under Business details, and every customer who rates a visit can post on Google too. "
              : "The owner can add the shop's Google Place ID in Settings, and every customer who rates a visit can post on Google too."}
            {role === "owner" ? (
              <TransitionLink href="/dashboard/settings" className={LINK}>
                Open Settings
              </TransitionLink>
            ) : null}
          </p>
        </Card>
      )}
      {summary.count > 0 ? <InboxFilters filters={filters} /> : null}
      {/* Dims while a filter change loads, as the customers list does (P3-A close design LOW). */}
      <div className="duration-quiet flex flex-col gap-4 transition-opacity ease-out group-has-[[aria-busy=true]]/inbox:opacity-60">
        {rows.length > 0 ? (
          <FeedbackList rows={rows} country={country} />
        ) : (
          <Card>
            {summary.count === 0 ? (
              <EmptyState
                title="No feedback yet"
                message="When a customer sends you private feedback, it shows here."
              />
            ) : (
              <EmptyState
                title="Nothing matches"
                message="No feedback fits these filters."
                action={
                  <TransitionLink href={INBOX_PATH} className={LINK}>
                    Show all feedback
                  </TransitionLink>
                }
              />
            )}
          </Card>
        )}
      </div>
      {before || next ? (
        <nav aria-label="Pages" className="flex flex-wrap justify-between gap-x-4 gap-y-6">
          {before ? (
            <TransitionLink href={inboxHref(filters)} className={LINK}>
              Back to the newest
            </TransitionLink>
          ) : (
            // Keeps "Show older feedback" on the right on every page (P3-A close design LOW).
            <span />
          )}
          {next ? (
            <TransitionLink href={inboxHref(filters, encodeCursor(next))} className={LINK}>
              Show older feedback
            </TransitionLink>
          ) : null}
        </nav>
      ) : null}
    </div>
  );
}
