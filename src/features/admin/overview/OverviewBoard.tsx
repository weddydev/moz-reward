import {
  Activity,
  AlertTriangle,
  ChevronRight,
  ClipboardList,
  Coins,
  Footprints,
  type LucideIcon,
  MapPin,
  PauseCircle,
  Store,
  Users,
} from "lucide-react";
import Link from "next/link";
import { Card } from "@/components/ui/Card";
import { EmptyState } from "@/components/ui/EmptyState";
import { Icon } from "@/components/ui/Icon";
import { KpiCard } from "@/components/ui/KpiCard";
import { DayLine } from "@/features/analytics/DayCharts";
import { cx } from "@/lib/cx";
import { OverviewApplications } from "./OverviewApplications";
import { OverviewFraud } from "./OverviewFraud";
import type { OverviewView } from "./view";

/**
 * The admin Overview (screen 19; PRODUCT §16; DESIGN §15; P2-15 plan §6, §10): KPI row, alerts, the newest
 * applications, the 30-day activity line and active shops by region, from existing primitives. It receives only the
 * role's view model (sections the role may not see are absent, design check LOW 2). Server-rendered; only the
 * applications table hydrates.
 */

const KPI_ICONS: Record<string, LucideIcon> = {
  "shops-active": Store,
  "shops-held": PauseCircle,
  members: Users,
  visits: Footprints,
  gold: Coins,
  applications: ClipboardList,
};

function SectionTitle({
  id,
  icon,
  title,
  text,
  link,
}: {
  id: string;
  icon: LucideIcon;
  title: string;
  text?: string;
  link?: { href: string; label: string };
}): React.JSX.Element {
  return (
    <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1">
      <div className="flex min-w-0 items-start gap-3">
        <span className="text-gold-deep mt-0.5" aria-hidden="true">
          <Icon icon={icon} size={24} />
        </span>
        <div className="flex min-w-0 flex-col">
          <h2 id={id} className="text-h3">
            {title}
          </h2>
          {text ? <p className="text-small text-ink-2">{text}</p> : null}
        </div>
      </div>
      {link ? (
        <Link
          href={link.href}
          className="text-small text-gold-deep pressable hit-44 shrink-0 font-semibold underline underline-offset-2"
        >
          {link.label}
        </Link>
      ) : null}
    </div>
  );
}

export function OverviewBoard({ view }: { view: OverviewView }): React.JSX.Element {
  return (
    <div className="flex flex-col gap-5" data-testid="overview-board">
      <ul aria-label="Key numbers" className="grid grid-cols-2 gap-3 lg:grid-cols-3 xl:grid-cols-6">
        {view.kpis.map((kpi) => (
          <li key={kpi.key} className="grid min-w-0" data-kpi={kpi.key}>
            <KpiCard
              gilded
              icon={KPI_ICONS[kpi.key] ?? Activity}
              label={kpi.label}
              value={kpi.value}
              {...(kpi.trend ? { trend: kpi.trend } : {})}
            />
          </li>
        ))}
      </ul>

      {view.alerts || view.applications ? (
        <div
          className={cx(
            "grid gap-5 lg:items-start",
            view.alerts && view.applications && "lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]",
          )}
        >
          {view.alerts ? (
            <Card
              className="flex min-w-0 flex-col gap-3 p-4"
              aria-labelledby="alerts-title"
              role="region"
              data-testid="overview-alerts"
            >
              <SectionTitle id="alerts-title" icon={AlertTriangle} title="Alerts" />
              {view.alerts.length === 0 ? (
                <p className="text-small text-ink-2" data-testid="overview-alerts-empty">
                  Nothing needs you right now.
                </p>
              ) : (
                <ul className="divide-line flex flex-col divide-y">
                  {view.alerts.map((a) => (
                    <li key={a.key} data-alert={a.key} data-tone={a.tone}>
                      <Link
                        href={a.href}
                        className="text-small flex min-h-11 items-center gap-2 py-2 underline-offset-2 hover:underline"
                      >
                        <span
                          aria-hidden="true"
                          className={cx(
                            "size-2 shrink-0 rounded-full",
                            a.tone === "danger" ? "bg-danger" : "bg-gold",
                          )}
                        />
                        <span className={cx("flex-1", a.tone === "danger" && "font-semibold")}>
                          {a.text}
                        </span>
                        <Icon icon={ChevronRight} size={16} className="text-ink-2 shrink-0" />
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          ) : null}
          {view.applications ? (
            <Card
              className="flex min-w-0 flex-col gap-3 p-4"
              aria-labelledby="applications-title"
              role="region"
              data-testid="overview-applications"
            >
              <SectionTitle
                id="applications-title"
                icon={ClipboardList}
                title="Applications waiting"
                link={{ href: "/admin/applications", label: "View all" }}
              />
              <OverviewApplications rows={view.applications} />
            </Card>
          ) : null}
        </div>
      ) : null}

      {/* P4-08: the fraud monitor's tile (owner, support, moderator). */}
      {view.fraud ? <OverviewFraud fraud={view.fraud} /> : null}

      <div className="grid gap-5 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <Card
          className="flex min-w-0 flex-col gap-4 p-4"
          aria-labelledby="activity-title"
          role="region"
          data-testid="overview-activity"
        >
          <SectionTitle
            id="activity-title"
            icon={Activity}
            title="Activity"
            text={`${view.activity.total} visits across all shops in the last 30 days.`}
          />
          {view.activity.empty ? (
            <EmptyState title="No visits yet" message="Visits across all shops show here by day." />
          ) : (
            <DayLine
              points={view.activity.points}
              caption="Visits per day across all shops, last 30 days"
              column="Visits"
              testId="overview-activity-chart"
            />
          )}
        </Card>
        <Card
          className="flex min-w-0 flex-col gap-3 p-4"
          aria-labelledby="regions-title"
          role="region"
          data-testid="overview-regions"
        >
          <SectionTitle
            id="regions-title"
            icon={MapPin}
            title="Shops by region"
            text="Active shops by postcode area."
          />
          {view.regions.empty ? (
            <EmptyState title="No active shops yet" message="Active shops show here by area." />
          ) : (
            <ul className="flex flex-col gap-2">
              {view.regions.rows.map((r) => (
                <li key={r.area} className="flex flex-col gap-1" data-region={r.area}>
                  <div className="text-small flex items-baseline justify-between gap-3">
                    <span className="font-semibold">{r.area}</span>
                    <span className="tabular text-ink-2">{r.shops}</span>
                  </div>
                  <span aria-hidden="true" className="bg-surface-2 block h-1.5 rounded-full">
                    <span
                      className="bg-gold block h-1.5 rounded-full"
                      style={{ width: `${((r.n / view.regions.max) * 100).toFixed(1)}%` }}
                    />
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
    </div>
  );
}
