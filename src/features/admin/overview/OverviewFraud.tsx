import { ShieldAlert } from "lucide-react";
import Link from "next/link";
import { Badge } from "@/components/ui/Badge";
import { Card } from "@/components/ui/Card";
import { Icon } from "@/components/ui/Icon";
import type { OverviewFraud as Fraud } from "./view";

const TONE = { high: "danger", medium: "warning", low: "neutral" } as const;

/**
 * The Overview's "Fraud flags" tile (P4-08 plan §6; PRODUCT §16 "alerts … fraud flags"): open flags by severity,
 * each a link to the monitor's list filtered by it, for the admins who open the monitor (owner, support, moderator).
 * Server-rendered from the role's view model; numbers are the Overview's cached aggregates (60 s).
 */
export function OverviewFraud({ fraud }: { fraud: Fraud }): React.JSX.Element {
  return (
    <Card
      className="flex min-w-0 flex-col gap-3 p-4"
      aria-labelledby="fraud-title"
      role="region"
      data-testid="overview-fraud"
    >
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1">
        <div className="flex min-w-0 items-start gap-3">
          <span className="text-gold-deep mt-0.5" aria-hidden="true">
            <Icon icon={ShieldAlert} size={24} />
          </span>
          <div className="flex min-w-0 flex-col">
            <h2 id="fraud-title" className="text-h3">
              Fraud flags
            </h2>
            <p className="text-small text-ink-2">{fraud.total} open, by severity.</p>
          </div>
        </div>
        <Link
          href={fraud.href}
          className="text-small text-gold-deep pressable hit-44 shrink-0 font-semibold underline underline-offset-2"
        >
          Open the monitor
        </Link>
      </div>
      <ul aria-label="Open fraud flags by severity" className="grid grid-cols-3 gap-3">
        {fraud.rows.map((r) => (
          <li key={r.key} data-severity={r.key}>
            <Link
              href={r.href}
              className="pressable border-line hover:bg-surface-2 flex min-h-11 flex-col items-start gap-1 rounded-2xl border p-3"
              aria-label={`${r.value} open ${r.label.toLowerCase()} severity flags`}
            >
              <Badge tone={TONE[r.key]}>{r.label}</Badge>
              <span className="text-h2 tabular-nums">{r.value}</span>
            </Link>
          </li>
        ))}
      </ul>
    </Card>
  );
}
