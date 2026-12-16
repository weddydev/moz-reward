import { Card } from "@/components/ui/Card";
import { InitialsAvatar } from "@/components/ui/InitialsAvatar";
import type { MeStats } from "@/server/repos/me-stats";

const nf = new Intl.NumberFormat("en-GB");

/**
 * Me's profile header (P5-01, DESIGN §15 screen 12): initials, name and when they joined, then three figures across
 * their shops. Without a profile (never joined a shop) it says so instead of a name.
 */
export function ProfileHeader({
  name,
  memberSince,
  stats,
}: {
  name: string | null;
  /** Already formatted, e.g. "Member since Nov 2026". */
  memberSince: string | null;
  stats: MeStats;
}): React.JSX.Element {
  const figures: ReadonlyArray<{ label: string; value: number; testId: string }> = [
    { label: stats.shops === 1 ? "Shop" : "Shops", value: stats.shops, testId: "me-stat-shops" },
    { label: "Gold", value: stats.gold, testId: "me-stat-gold" },
    {
      label: stats.rewardsRedeemed === 1 ? "Reward used" : "Rewards used",
      value: stats.rewardsRedeemed,
      testId: "me-stat-rewards",
    },
  ];
  return (
    <Card className="flex flex-col gap-5 p-5 sm:p-6" data-testid="me-profile">
      <div className="flex items-center gap-4">
        <InitialsAvatar name={name ?? undefined} size={56} />
        <div className="flex min-w-0 flex-col">
          <p className="text-h2 wrap-break-word">{name ?? "Welcome"}</p>
          <p className="text-small text-ink-2">
            {memberSince ?? "Join a shop to get your member card"}
          </p>
        </div>
      </div>
      <dl className="border-line grid grid-cols-3 gap-2 border-t pt-4 text-center">
        {/* Packed to the top, so the three numbers line up when a label wraps (320 px). */}
        {figures.map((f) => (
          <div key={f.testId} className="flex min-w-0 flex-col-reverse justify-end gap-0.5">
            <dt className="text-caption text-ink-2">{f.label}</dt>
            <dd className="text-h3 font-semibold tabular-nums" data-testid={f.testId}>
              {nf.format(f.value)}
            </dd>
          </div>
        ))}
      </dl>
    </Card>
  );
}
