import {
  ChartColumn,
  Coins,
  Download,
  Footprints,
  Gift,
  Repeat,
  TicketPercent,
  Trophy,
  UserPlus,
  Users,
} from "lucide-react";
import { TransitionLink } from "@/components/motion";
import { Badge } from "@/components/ui/Badge";
import { buttonClasses } from "@/components/ui/button-classes";
import { Card } from "@/components/ui/Card";
import { EmptyState } from "@/components/ui/EmptyState";
import { Icon } from "@/components/ui/Icon";
import { KpiCard } from "@/components/ui/KpiCard";
import { DayBars, DayLine } from "@/features/analytics/DayCharts";
import { RangeTabs } from "@/features/analytics/RangeTabs";
import { type AnalyticsKpiKey, analyticsView, fmt } from "@/features/analytics/view";
import { formatMemberId } from "@/lib/code-format";
import { cx } from "@/lib/cx";
import { parseRange } from "@/lib/dashboard/analytics";
import { gateShopRoute } from "@/server/portal/gate";
import type { TopCustomer } from "@/server/repos/analytics";
import { readShopCountry } from "@/server/repos/shop-settings";
import {
  loadAnalytics,
  loadTopCustomers,
  loadTopCustomersInView,
} from "@/server/services/analytics";
import type { LucideIcon } from "lucide-react";
import type { Metadata } from "next";

export const metadata: Metadata = { title: "Analytics" };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

const KPI_ICONS: Record<AnalyticsKpiKey, LucideIcon> = {
  visits: Footprints,
  repeat: Repeat,
  gold: Coins,
  redeemed: Gift,
  joins: UserPlus,
  claims: TicketPercent,
};

/**
 * The shop's Analytics page (P2-07, PRODUCT §14): the period (7 / 30 / 90 UK days, `?range=`, default 30), six
 * KPIs, daily charts (visits, repeat rate, gold issued vs rewards redeemed, member growth, offer claims) and the
 * CSV of the daily aggregates. Owner and staff; the top customers table names people, so it is read and rendered
 * for the owner only, decided here and checked again in `loadTopCustomers` (a staff render never carries it).
 */
export default async function ShopAnalyticsPage({
  searchParams,
}: {
  searchParams: SearchParams;
}): Promise<React.JSX.Element> {
  const { shopId, scope, role } = await gateShopRoute("/dashboard/analytics");
  const range = parseRange((await searchParams).range);
  const now = new Date();
  const [report, top, country] = await Promise.all([
    loadAnalytics(scope, range, now),
    role !== "owner"
      ? Promise.resolve(null)
      : scope.kind === "viewas"
        ? loadTopCustomersInView(scope, range, now)
        : loadTopCustomers(shopId, range, now),
    readShopCountry(scope),
  ]);
  const view = analyticsView(report, range, country);

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-5 px-4 py-6 lg:py-8">
      {/* The CSV sits under the heading, never top-right: from lg the shell's floating header (Scan member QR)
          covers that corner. */}
      <header className="flex flex-col items-start gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <h1 className="text-h1">Analytics</h1>
          <p className="text-body text-ink-2" data-testid="analytics-heading">
            {view.heading}
          </p>
        </div>
        <a
          href={`/api/shops/${shopId}/analytics?range=${String(range)}`}
          className={buttonClasses({ variant: "orbit", size: 46 })}
          data-testid="analytics-csv"
        >
          <Icon icon={Download} />
          Download CSV
        </a>
      </header>

      <RangeTabs range={range}>
        {view.quiet ? (
          <Card data-testid="analytics-empty">
            <EmptyState
              title="Nothing to show yet"
              message="Visits, gold and new members will show here once members start visiting."
            />
          </Card>
        ) : null}

        <ul
          aria-label="Key numbers"
          className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6"
        >
          {view.kpis.map((kpi) => (
            <li key={kpi.key} className="grid min-w-0" data-kpi={kpi.key} data-value={kpi.value}>
              <KpiCard
                icon={KPI_ICONS[kpi.key]}
                label={kpi.label}
                value={kpi.value}
                trend={kpi.series}
                change={{ text: kpi.note, direction: "flat" }}
              />
            </li>
          ))}
        </ul>

        <div className="grid gap-5 lg:grid-cols-2">
          <ChartCard
            id="visits-title"
            icon={ChartColumn}
            title="Visits per day"
            text={`${view.visits.total} member ${view.visits.total === "1" ? "visit" : "visits"} in ${String(range)} days.`}
            empty={view.visits.empty ? "No visits in this period." : null}
          >
            <DayBars
              points={view.visits.points}
              caption={`Member visits per day, last ${String(range)} days`}
              column="Visits"
              testId="chart-visits"
            />
          </ChartCard>

          <ChartCard
            id="repeat-title"
            icon={Repeat}
            title="Repeat rate"
            text="Of each day's visitors, the share who had visited before."
            empty={view.visits.empty ? "No visitors in this period." : null}
          >
            <DayLine
              points={view.repeat.points}
              caption={`Repeat rate per day, last ${String(range)} days`}
              column="Repeat rate"
              max={100}
              unit="%"
              testId="chart-repeat"
            />
          </ChartCard>

          <ChartCard
            id="gold-title"
            icon={Coins}
            title="Gold issued vs rewards redeemed"
            text={`${view.gold.total} gold issued, ${view.redeemed.total} ${view.redeemed.total === "1" ? "reward" : "rewards"} redeemed.`}
            empty={
              view.gold.empty && view.redeemed.empty
                ? "No gold issued or rewards redeemed in this period."
                : null
            }
          >
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="flex min-w-0 flex-col gap-1">
                <p className="text-small font-semibold">Gold issued</p>
                <DayBars
                  points={view.gold.points}
                  caption={`Gold issued per day, last ${String(range)} days`}
                  column="Gold"
                  compact
                  testId="chart-gold"
                />
              </div>
              <div className="flex min-w-0 flex-col gap-1">
                <p className="text-small font-semibold">Rewards redeemed</p>
                <DayBars
                  points={view.redeemed.points}
                  caption={`Rewards redeemed per day, last ${String(range)} days`}
                  column="Rewards"
                  tone="dark"
                  compact
                  testId="chart-redeemed"
                />
              </div>
            </div>
          </ChartCard>

          <ChartCard
            id="members-title"
            icon={Users}
            title="Member growth"
            text={`${view.joins.total} new ${view.joins.total === "1" ? "member" : "members"}; members at the end of each day.`}
            empty={view.members.empty ? "No members yet." : null}
          >
            <DayLine
              points={view.members.points}
              caption={`Members at the end of each day, last ${String(range)} days`}
              column="Members"
              testId="chart-members"
            />
          </ChartCard>

          <ChartCard
            id="claims-title"
            icon={TicketPercent}
            title="Offer claims"
            text="Claims of your offers and Daily Drops."
            empty="No offers claimed in this period."
            // The fifth chart is alone in its row (Top customers, owner only, spans its own row below): it takes
            // the whole row, never a half-width card beside an empty column at 1440 (P2 close design review D3).
            wide
          >
            <DayBars
              points={view.claims.points}
              caption={`Offer claims per day, last ${String(range)} days`}
              column="Claims"
              testId="chart-claims"
            />
          </ChartCard>

          {top ? <TopCustomers rows={top} range={range} /> : null}
        </div>
      </RangeTabs>
    </div>
  );
}

function ChartCard({
  id,
  icon,
  title,
  text,
  empty,
  wide = false,
  children,
}: {
  id: string;
  icon: LucideIcon;
  title: string;
  text: string;
  empty: string | null;
  wide?: boolean;
  children: React.ReactNode;
}): React.JSX.Element {
  return (
    <Card
      className={cx("flex min-w-0 flex-col gap-4 p-4", wide && "lg:col-span-2")}
      aria-labelledby={id}
      data-testid={id.replace("-title", "-card")}
    >
      <div className="flex min-w-0 items-start gap-3">
        <span className="text-gold-deep mt-0.5" aria-hidden="true">
          <Icon icon={icon} size={24} />
        </span>
        <div className="flex min-w-0 flex-col">
          <h2 id={id} className="text-h3">
            {title}
          </h2>
          <p className="text-small text-ink-2">{text}</p>
        </div>
      </div>
      {empty ? (
        <p
          className="bg-surface-2 text-small text-ink-2 rounded-xl px-4 py-3"
          data-testid="chart-empty"
        >
          {empty}
        </p>
      ) : (
        // An empty card says so once; its all-zero chart would only repeat it (P2-A close design review M6).
        children
      )}
    </Card>
  );
}

/** The owner's top customers (most visits in the period): name and member ID, visits, gold issued to them. */
function TopCustomers({ rows, range }: { rows: TopCustomer[]; range: number }): React.JSX.Element {
  return (
    <Card
      className="flex min-w-0 flex-col gap-4 p-4 lg:col-span-2"
      aria-labelledby="top-title"
      data-testid="top-customers"
    >
      <div className="flex min-w-0 items-start gap-3">
        <span className="text-gold-deep mt-0.5" aria-hidden="true">
          <Icon icon={Trophy} size={24} />
        </span>
        <div className="flex min-w-0 flex-col">
          <h2 id="top-title" className="text-h3">
            Top customers
          </h2>
          <p className="text-small text-ink-2">
            {`Most visits in the last ${String(range)} days. Only you, the owner, see this list.`}
          </p>
        </div>
      </div>
      {rows.length === 0 ? (
        <p className="bg-surface-2 text-small text-ink-2 rounded-xl px-4 py-3">
          No visits in this period.
        </p>
      ) : (
        <table className="w-full border-collapse text-left">
          <caption className="sr-only">{`Top customers, last ${String(range)} days`}</caption>
          <thead>
            <tr className="text-caption text-ink-2 border-line border-b">
              <th scope="col" className="py-2 pr-2 font-semibold">
                Customer
              </th>
              <th scope="col" className="py-2 pr-2 text-right font-semibold">
                Visits
              </th>
              <th scope="col" className="py-2 text-right font-semibold">
                Gold
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr
                key={r.membershipId}
                className="border-line border-b last:border-0"
                data-testid="top-customer"
              >
                <td className="min-w-0 py-3 pr-2">
                  <div className="flex min-w-0 items-start gap-2">
                    <span className="text-small text-ink-2 tabular w-5 shrink-0 pt-0.5">
                      {i + 1}
                    </span>
                    <div className="flex min-w-0 flex-col">
                      {r.erased ? (
                        <span className="text-body text-ink-2">Former member</span>
                      ) : (
                        <TransitionLink
                          href={`/dashboard/customers/${r.membershipId}`}
                          className="text-body hit-44 font-semibold [overflow-wrap:anywhere] underline-offset-4 hover:underline"
                        >
                          {r.name ?? "Member"}
                        </TransitionLink>
                      )}
                      <span className="text-caption text-ink-2 flex flex-wrap items-center gap-2">
                        {r.memberId ? (
                          <span className="tabular">{formatMemberId(r.memberId)}</span>
                        ) : null}
                        {r.left ? <Badge>Left</Badge> : null}
                      </span>
                    </div>
                  </div>
                </td>
                <td className="text-body tabular py-3 pr-2 text-right align-top">
                  {fmt(r.visits)}
                </td>
                <td className="text-body tabular py-3 text-right align-top">{fmt(r.gold)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Card>
  );
}
