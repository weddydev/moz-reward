import { Megaphone } from "lucide-react";
import { Badge } from "@/components/ui/Badge";
import { Card } from "@/components/ui/Card";
import { Icon } from "@/components/ui/Icon";
import { BroadcastComposer } from "@/features/admin/broadcasts/BroadcastComposer";
import { CancelBroadcast } from "@/features/admin/broadcasts/CancelBroadcast";
import {
  type BroadcastGroup,
  type BroadcastListRow,
  canCancel,
  GROUP_EMPTY,
  GROUP_TITLES,
  groupBroadcasts,
  reachLine,
  statusBadge,
  whenLine,
} from "@/features/admin/broadcasts/view";
import { defaultSchedule } from "@/features/announcements/view";
import { gateAdminRoute } from "@/server/portal/gate";
import { readBroadcasts } from "@/server/services/broadcasts";
import type { Metadata } from "next";

export const metadata: Metadata = { title: "Broadcasts" };
export const dynamic = "force-dynamic";

const GROUPS: readonly BroadcastGroup[] = ["scheduled", "sent", "cancelled"];

/**
 * Admin Broadcasts (P4-09; PRODUCT §16; plan docs/plans/p4-09.md §5): an admin owner writes a short notice to every
 * active shop's team (dashboard banner, inbox and push; never email), sends it now or schedules it in UK time, and
 * sees the latest 50 by state, with shops reached and recipients. Cancel is offered on a scheduled one until it is
 * due. Owner only: the route gate answers every other role before anything streams; each action checks again.
 * The main landmark is the admin shell's.
 */
export default async function AdminBroadcastsPage(): Promise<React.JSX.Element> {
  const { scope } = await gateAdminRoute("/admin/broadcasts");
  const now = new Date();
  const groups = groupBroadcasts(await readBroadcasts(scope));

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-5 px-4 py-6 lg:py-8">
      <div className="flex max-w-3xl flex-col gap-1">
        <h1 className="text-h1">Broadcasts</h1>
        <p className="text-body text-ink-2">
          A short notice to the team of every active shop: on their dashboard, in their inbox and by
          push.
        </p>
      </div>

      <div className="grid gap-5 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] lg:items-start">
        <Card className="flex min-w-0 flex-col gap-4 p-4 lg:p-5">
          <div className="flex items-start gap-3">
            <span className="text-gold-deep mt-0.5" aria-hidden="true">
              <Icon icon={Megaphone} size={24} />
            </span>
            <div className="flex min-w-0 flex-col">
              <h2 className="text-h3">New broadcast</h2>
              <p className="text-small text-ink-2">
                Up to 5 can wait to send at once. A scheduled one can be cancelled until it sends.
              </p>
            </div>
          </div>
          <BroadcastComposer schedule={defaultSchedule(now)} />
        </Card>

        <div className="flex min-w-0 flex-col gap-5" data-testid="broadcast-list">
          {GROUPS.map((g) => (
            <section
              key={g}
              aria-labelledby={`broadcasts-${g}`}
              className="flex min-w-0 flex-col gap-3"
              data-testid={`broadcasts-${g}`}
            >
              <h2 id={`broadcasts-${g}`} className="text-h2">
                {GROUP_TITLES[g]}
              </h2>
              <Card className="p-2">
                {groups[g].length > 0 ? (
                  <ul className="divide-line flex flex-col divide-y">
                    {groups[g].map((row) => (
                      <BroadcastItem key={row.id} row={row} now={now} />
                    ))}
                  </ul>
                ) : (
                  <p className="text-small text-ink-2 px-3 py-3">{GROUP_EMPTY[g]}</p>
                )}
              </Card>
            </section>
          ))}
        </div>
      </div>
    </div>
  );
}

function BroadcastItem({ row, now }: { row: BroadcastListRow; now: Date }): React.JSX.Element {
  const badge = statusBadge(row, now);
  return (
    <li
      className="flex flex-col gap-2 px-3 py-3 sm:flex-row sm:items-start sm:gap-4"
      data-testid="broadcast"
      data-status={row.status}
      data-broadcast-id={row.id}
    >
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <p className="text-body min-w-0 font-semibold [overflow-wrap:anywhere]" dir="auto">
          {row.title}
        </p>
        <p className="text-small line-clamp-2 [overflow-wrap:anywhere]" dir="auto">
          {row.body}
        </p>
        <p className="text-small text-ink-2">{whenLine(row, now)}</p>
        {row.status === "sent" || row.status === "sending" ? (
          <p className="text-small text-ink-2 tabular" data-testid="broadcast-reach">
            {reachLine(row)}
          </p>
        ) : null}
      </div>
      <div className="flex shrink-0 items-center gap-2">
        <Badge tone={badge.tone}>{badge.label}</Badge>
        {canCancel(row, now) ? <CancelBroadcast broadcastId={row.id} title={row.title} /> : null}
      </div>
    </li>
  );
}
