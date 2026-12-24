import {
  ArrowRight,
  Cake,
  ChartColumn,
  Coins,
  Footprints,
  Martini,
  MessageSquareText,
  ScanLine,
  Sparkles,
  Target,
  TicketPercent,
  TriangleAlert,
  UserPlus,
  Zap,
} from "lucide-react";
import { TransitionLink } from "@/components/motion";
import { buttonClasses } from "@/components/ui/button-classes";
import { Card } from "@/components/ui/Card";
import { Icon } from "@/components/ui/Icon";
import { KpiCard } from "@/components/ui/KpiCard";
import { BroadcastBanner } from "@/features/broadcasts/BroadcastBanner";
import {
  type KpiKey,
  overviewView,
  type PlanBanner,
  planBanner,
} from "@/features/dashboard/overview";
import { VisitsChart } from "@/features/dashboard/VisitsChart";
import { FeedbackSummary } from "@/features/feedback/FeedbackList";
import { INBOX_PATH } from "@/features/feedback/inbox";
import { HappyHourStatus } from "@/features/happy-hour/HappyHourStatus";
import { RequestsQueue } from "@/features/requests/RequestsQueue";
import { queueRows } from "@/features/requests/view";
import { previewLines, SUGGESTIONS_PATH } from "@/features/suggestions/view";
import { cx } from "@/lib/cx";
import { londonDays } from "@/lib/dashboard/kpis";
import { versionActiveAt } from "@/lib/loyalty/programme";
import { gateShopRoute } from "@/server/portal/gate";
import { readDailyTotals } from "@/server/repos/dashboard";
import { listProgrammeVersions } from "@/server/repos/loyalty";
import { listTeamOpenRequests } from "@/server/repos/point-requests";
import { readShopCountry } from "@/server/repos/shop-settings";
import { shopSummary } from "@/server/repos/shops";
import { loadBroadcastBanner } from "@/server/services/broadcasts";
import { listFeedback } from "@/server/services/feedback-inbox";
import { readPlanView } from "@/server/services/plan-guard";
import { REQUEST_TTL_MS } from "@/server/services/point-request-jobs";
import { loadSuggestionsPreview } from "@/server/services/suggestions";
import type { LucideIcon } from "lucide-react";
import type { Metadata } from "next";

export const metadata: Metadata = { title: "Overview" };

/** Rows of the live queue shown here; the rest are one tap away on Requests. */
const OVERVIEW_QUEUE_ROWS = 5;
const OVERVIEW_FEEDBACK_ROWS = 3;

const KPI_ICONS: Record<KpiKey, LucideIcon> = {
  visits: Footprints,
  gold: Coins,
  joins: UserPlus,
  claims: TicketPercent,
};

/**
 * The shop dashboard's Overview (P2-01, PRODUCT §14, DESIGN §15 screen 15): Scan member QR, the four KPIs with
 * 7-day sparklines, the live request queue (the top 5, approve/reject in place; the layout's shop stream
 * refreshes it), the suggestions waiting (P3-10: drafts per kind, each with a Review link), happy hour, the weekly
 * visits chart and the latest feedback. Owner and staff share the page; the plan banner is the owner's, decided here on the server, so a staff
 * render never carries the plan state (DECISIONS 28 Nov "P2-01 dashboard KPIs"). Above it, the newest live platform
 * broadcast (P4-09, PRODUCT §16) for the owner and staff alike (and an admin viewing as the shop).
 */
export default async function ShopOverviewPage(): Promise<React.JSX.Element> {
  const { shopId, scope, role } = await gateShopRoute("/dashboard");
  const now = new Date();
  const days = londonDays(now);
  const range = { from: days[0]?.start ?? now, to: days.at(-1)?.end ?? now };
  const [shop, totals, requests, versions, planView, feedback, suggestions, broadcast, country] =
    await Promise.all([
      shopSummary(scope),
      readDailyTotals(scope, range),
      listTeamOpenRequests(scope, { requestedAfter: new Date(now.getTime() - REQUEST_TTL_MS) }),
      listProgrammeVersions(scope),
      // P2-10: the owner's banner reads the effective status (dates at `now`) and the plan; staff never get it.
      role === "owner" ? readPlanView(scope, now) : null,
      listFeedback(scope, { limit: OVERVIEW_FEEDBACK_ROWS }),
      loadSuggestionsPreview(scope),
      loadBroadcastBanner(scope),
      readShopCountry(scope),
    ]);
  const suggestionLines = previewLines(suggestions.counts, suggestions.winbackDays);
  const view = overviewView({ days, totals, now });
  const rows = queueRows(requests, { versions, role, now, country });
  const banner = planView
    ? planBanner(planView.status, role, { plan: planView.plan, today: planView.today })
    : null;

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-5 px-4 py-6 lg:py-8">
      <header className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex min-w-0 flex-col gap-1">
          <h1 className="text-h1">Overview</h1>
          <p className="text-body text-ink-2 [overflow-wrap:anywhere]">
            {shop
              ? `Here's what's happening at ${shop.name} today.`
              : "Here's what's happening today."}
          </p>
        </div>
        {/* Phones and tablets: the big Scan button of screen 15. From lg the shell's header carries it. The
            wrapper hides it: `.m-btn` (unlayered molten.css) sets `display` and beats `lg:hidden` (KI-91). */}
        <div className="sm:shrink-0 lg:hidden">
          <TransitionLink
            href="/dashboard/scan"
            className={buttonClasses({ block: true, className: "sm:w-auto" })}
            data-testid="scan-member-qr"
          >
            <Icon icon={ScanLine} />
            Scan member QR
          </TransitionLink>
        </div>
      </header>

      {broadcast ? <BroadcastBanner title={broadcast.title} body={broadcast.body} /> : null}

      {banner ? <PlanNotice banner={banner} /> : null}

      <ul aria-label="Key numbers" className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {view.kpis.map((kpi) => (
          <li
            key={kpi.key}
            className="grid min-w-0"
            data-kpi={kpi.key}
            data-series={kpi.series.join(",")}
          >
            <KpiCard
              gilded
              icon={KPI_ICONS[kpi.key]}
              label={kpi.label}
              value={kpi.value}
              trend={kpi.series}
              {...(kpi.change ? { change: kpi.change } : {})}
            />
          </li>
        ))}
      </ul>

      <div className="grid gap-5 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <section
          aria-labelledby="queue-title"
          className="flex min-w-0 flex-col gap-3"
          data-testid="overview-queue"
        >
          <SectionHeader
            id="queue-title"
            icon={Zap}
            title="Live request queue"
            count={rows.length}
            text="Member visits waiting for you."
            link={{ href: "/dashboard/requests", label: "View all requests" }}
          />
          <RequestsQueue
            shopId={shopId}
            rows={rows.slice(0, OVERVIEW_QUEUE_ROWS)}
            all={rows.map(({ id, requestedIso }) => ({ id, requestedIso }))}
          />
          {rows.length > OVERVIEW_QUEUE_ROWS ? (
            <p className="text-small text-ink-2" data-testid="overview-queue-more">
              {rows.length - OVERVIEW_QUEUE_ROWS} more on{" "}
              <TransitionLink
                href="/dashboard/requests"
                className="text-gold-deep font-semibold underline"
              >
                Requests
              </TransitionLink>
              .
            </p>
          ) : null}
        </section>

        <div className="flex min-w-0 flex-col gap-5">
          <Card className="flex flex-col gap-2 p-4" data-testid="overview-suggestions">
            <SectionHeader
              id="suggestions-title"
              icon={Sparkles}
              title="Suggestions"
              text="Ideas to bring members back."
              link={{ href: SUGGESTIONS_PATH, label: "Open suggestions" }}
            />
            {suggestionLines.length > 0 ? (
              <ul className="flex flex-col" data-testid="overview-suggestion-lines">
                {suggestionLines.map((line) => (
                  <li
                    key={line.kind}
                    className="border-line flex items-center gap-3 border-t py-3 first:border-t-0"
                    data-kind={line.kind}
                  >
                    <span
                      aria-hidden="true"
                      className={cx(
                        "grid size-11 shrink-0 place-items-center rounded-full",
                        line.kind === "birthday"
                          ? "bg-champagne text-gold-deep"
                          : "bg-surface-2 text-ink",
                      )}
                    >
                      <Icon icon={line.kind === "birthday" ? Cake : Target} size={20} />
                    </span>
                    <div className="flex min-w-0 flex-1 flex-col">
                      <p className="text-body font-semibold">{line.title}</p>
                      <p className="text-small text-ink-2">{line.text}</p>
                    </div>
                    <TransitionLink
                      href={line.href}
                      className={buttonClasses({
                        variant: "orbit",
                        size: 46,
                        className: "shrink-0",
                      })}
                      aria-label={`Review: ${line.title}`}
                    >
                      Review
                      <Icon icon={ArrowRight} size={16} />
                    </TransitionLink>
                  </li>
                ))}
              </ul>
            ) : (
              <Waiting
                title="No suggestions yet"
                text="Birthday and win-back ideas for your members will show here."
              />
            )}
          </Card>
          <Card className="flex flex-col gap-2 p-4" data-testid="overview-happy-hour">
            <SectionHeader
              id="happy-hour-title"
              icon={Martini}
              title="Happy hour"
              text="Extra gold at quiet times."
            />
            <HappyHourStatus
              happyHours={versionActiveAt(versions, now)?.happyHours ?? null}
              serverNow={now.toISOString()}
              country={country}
              empty={
                <Waiting
                  title="No happy hours set"
                  text={
                    role === "owner"
                      ? "Add one on the Loyalty programme page: extra gold at quiet times."
                      : "When the owner sets a happy hour, its times and bonus show here."
                  }
                />
              }
            />
          </Card>
        </div>
      </div>

      <div className="grid gap-5 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <Card className="flex min-w-0 flex-col gap-4 p-4" data-testid="overview-visits">
          <SectionHeader
            id="visits-title"
            icon={ChartColumn}
            title="Weekly visits"
            text={`${view.weekVisits.toLocaleString("en-GB")} member ${view.weekVisits === 1 ? "visit" : "visits"} in the last 7 days.`}
          />
          <VisitsChart bars={view.chart} />
        </Card>
        <Card className="flex min-w-0 flex-col gap-2 p-4" data-testid="overview-feedback">
          <SectionHeader
            id="feedback-title"
            icon={MessageSquareText}
            title="Latest feedback"
            text="What your customers are saying."
            link={{ href: INBOX_PATH, label: "View all feedback" }}
          />
          {feedback.rows.length > 0 ? (
            <ul className="flex flex-col gap-2">
              {feedback.rows.map((row) => (
                <li key={row.id}>
                  <TransitionLink
                    href={`${INBOX_PATH}/${row.id}`}
                    className="bg-surface-2 hover:bg-surface duration-quiet flex flex-col gap-1 rounded-xl px-4 py-3 transition-colors ease-out"
                  >
                    <FeedbackSummary country={country} row={row} />
                  </TransitionLink>
                </li>
              ))}
            </ul>
          ) : (
            <Waiting
              title="No feedback yet"
              text="Private feedback from your members will show here."
            />
          )}
        </Card>
      </div>
    </div>
  );
}

/** A card's empty line (compact, so the phone Overview stays short, screen 15). */
function Waiting({ title, text }: { title: string; text: string }): React.JSX.Element {
  return (
    <div className="bg-surface-2 flex flex-col gap-0.5 rounded-xl px-4 py-3">
      <p className="text-body font-semibold">{title}</p>
      <p className="text-small text-ink-2">{text}</p>
    </div>
  );
}

function SectionHeader({
  id,
  icon,
  title,
  text,
  count,
  link,
}: {
  id: string;
  icon: LucideIcon;
  title: string;
  text: string;
  count?: number;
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
            {count !== undefined ? (
              <span
                className="tabular"
                data-testid="overview-queue-count"
              >{` (${String(count)})`}</span>
            ) : null}
          </h2>
          <p className="text-small text-ink-2">{text}</p>
        </div>
      </div>
      {link ? (
        <TransitionLink
          href={link.href}
          className="text-small text-gold-deep inline-flex min-h-11 items-center gap-1 font-semibold underline-offset-4 hover:underline"
        >
          {link.label}
          <Icon icon={ArrowRight} size={16} />
        </TransitionLink>
      ) : null}
    </div>
  );
}

/** The owner's plan notice (PRODUCT §15): a lapsing plan, the grace period, or a read-only dashboard. */
function PlanNotice({ banner }: { banner: PlanBanner }): React.JSX.Element {
  return (
    <div
      role="status"
      data-testid="plan-banner"
      data-tone={banner.tone}
      className={cx(
        "flex flex-col gap-3 rounded-md border p-4 sm:flex-row sm:items-center sm:justify-between",
        banner.tone === "danger"
          ? "border-danger bg-warning-tint"
          : "border-warning bg-warning-tint",
      )}
    >
      <div className="flex min-w-0 items-start gap-3">
        <Icon
          icon={TriangleAlert}
          className={cx("mt-0.5", banner.tone === "danger" ? "text-danger" : "text-warning")}
        />
        <div className="flex min-w-0 flex-col gap-1">
          <p className="text-body font-semibold">{banner.title}</p>
          <p className="text-small text-ink-2">{banner.text}</p>
        </div>
      </div>
      <TransitionLink
        href="/dashboard/settings"
        className={buttonClasses({ variant: "orbit", size: 46, className: "sm:shrink-0" })}
      >
        View plan
      </TransitionLink>
    </div>
  );
}
