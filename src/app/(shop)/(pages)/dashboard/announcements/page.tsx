import { Eye, Megaphone } from "lucide-react";
import { Badge } from "@/components/ui/Badge";
import { Card } from "@/components/ui/Card";
import { EmptyState } from "@/components/ui/EmptyState";
import { Icon } from "@/components/ui/Icon";
import { AnnouncementComposer } from "@/features/announcements/AnnouncementComposer";
import { CancelAnnouncement } from "@/features/announcements/CancelAnnouncement";
import {
  defaultSchedule,
  historyLine,
  quietEndTime,
  statusView,
} from "@/features/announcements/view";
import { gateShopRoute } from "@/server/portal/gate";
import { shopSummary } from "@/server/repos/shops";
import { type AnnouncementHistoryRow, loadAnnouncements } from "@/server/services/announcements";
import { readPlanView } from "@/server/services/plan-guard";
import type { Metadata } from "next";

export const metadata: Metadata = { title: "Announcements" };

/**
 * Announcements (P3-08; PRODUCT §14 "Announcements", §9, §15): the owner composes, schedules and cancels; push +
 * inbox only, to members who get offers from the shop. At most 2 notices per rolling 7 days, offer notifications
 * included (the quota line). Staff (and an admin's view) read the history with no controls; every action checks the
 * role again. A restricted, suspended or closed shop can't compose (C-141).
 */
export default async function ShopAnnouncementsPage(): Promise<React.JSX.Element> {
  const { shopId, scope, role, viewAs } = await gateShopRoute("/dashboard/announcements");
  const now = new Date();
  const canSend = role === "owner" && !viewAs;
  const [view, shop, planView] = await Promise.all([
    loadAnnouncements(scope, now),
    shopSummary(scope),
    canSend ? readPlanView(scope, now) : null,
  ]);
  const lock = planView?.locks.announce ?? null;

  return (
    <div
      className="mx-auto flex w-full max-w-6xl flex-col gap-5 px-4 py-6 lg:py-8"
      data-testid="announcements-page"
      data-can-send={canSend ? "true" : "false"}
    >
      <header className="flex flex-col gap-1">
        <h1 className="text-h1">Announcements</h1>
        <p className="text-body text-ink-2">
          News for your members, by push and in their inbox. Only members who get offers from you
          receive it.
        </p>
      </header>

      {!canSend ? (
        <Card className="flex items-start gap-3 p-4" data-testid="announcements-read-only">
          <Icon icon={Eye} className="text-ink-2 mt-0.5" />
          <p className="text-body">
            Only the shop&apos;s owner can send announcements. You can see what was sent.
          </p>
        </Card>
      ) : lock ? (
        <div
          role="status"
          className="border-warning bg-warning-tint rounded-md border p-4"
          data-testid="announcements-locked"
        >
          <p className="text-body">{lock}</p>
        </div>
      ) : null}

      <div className="grid gap-5 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] lg:items-start">
        {canSend ? (
          <Card className="flex min-w-0 flex-col gap-4 p-4 lg:p-5">
            <div className="flex items-start gap-3">
              <span className="text-gold-deep mt-0.5" aria-hidden="true">
                <Icon icon={Megaphone} size={24} />
              </span>
              <div className="flex min-w-0 flex-col">
                <h2 className="text-h3">New announcement</h2>
                <p className="text-small text-ink-2">
                  Up to 2 a week. Pushes wait until {quietEndTime(now, view.country)} during quiet
                  hours.
                </p>
              </div>
            </div>
            <AnnouncementComposer
              shopId={shopId}
              shopName={shop?.name ?? "Your shop"}
              offers={view.offers}
              quotaLabel={view.quotaLabel}
              usedByLabel={view.usedByLabel}
              noneLeft={view.quota.left === 0}
              schedule={defaultSchedule(now, view.country)}
              country={view.country}
              lock={lock}
            />
          </Card>
        ) : null}

        <section
          aria-labelledby="history-title"
          className={
            canSend ? "flex min-w-0 flex-col gap-3" : "flex min-w-0 flex-col gap-3 lg:col-span-2"
          }
          data-testid="announcements-history"
        >
          <div className="flex flex-col">
            <h2 id="history-title" className="text-h2">
              History
            </h2>
            <p className="text-small text-ink-2">
              This week: <span className="tabular">{view.quotaLabel}</span>
            </p>
          </div>
          {view.history.length > 0 ? (
            <Card className="p-2">
              <ul className="divide-line flex flex-col divide-y">
                {view.history.map((row) => (
                  <HistoryRow
                    key={row.id}
                    row={row}
                    shopId={shopId}
                    canCancel={canSend}
                    now={now}
                    country={view.country}
                  />
                ))}
              </ul>
            </Card>
          ) : (
            <Card>
              <EmptyState
                title="No announcements yet"
                message="Sent and scheduled ones show here."
              />
            </Card>
          )}
        </section>
      </div>
    </div>
  );
}

function HistoryRow({
  row,
  shopId,
  canCancel,
  now,
  country,
}: {
  row: AnnouncementHistoryRow;
  shopId: string;
  canCancel: boolean;
  now: Date;
  country: string;
}): React.JSX.Element {
  const status = statusView(row, now);
  return (
    <li
      className="flex flex-col gap-2 px-3 py-3 sm:flex-row sm:items-start sm:gap-4"
      data-testid="announcement"
      data-status={row.status}
      data-announcement-id={row.id}
    >
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <p className="text-body min-w-0 font-semibold [overflow-wrap:anywhere]" dir="auto">
          {row.title}
        </p>
        <p className="text-small line-clamp-2 [overflow-wrap:anywhere]" dir="auto">
          {row.body}
        </p>
        <p className="text-small text-ink-2">
          {historyLine(row, now, country)}
          {row.offerId ? " · links to an offer" : ""}
          {row.adultsOnly ? " · 18+ only" : ""}
        </p>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        <Badge tone={status.tone}>{status.label}</Badge>
        {canCancel && row.status === "scheduled" && row.sendAt > now ? (
          <CancelAnnouncement shopId={shopId} announcementId={row.id} title={row.title} />
        ) : null}
      </div>
    </li>
  );
}
