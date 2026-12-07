import { Card } from "@/components/ui/Card";
import { ShareCardButton } from "@/features/share-cards/ShareCardButton";
import { recapMonthLabel } from "@/lib/share-cards";

export type RecapCardData = {
  month: string;
  visits: number;
  gold: number;
  ingots: number;
  favouriteShopName: string;
};

const gb = (n: number): string => n.toLocaleString("en-GB");

/** Me's monthly recap (P3-12; PRODUCT §10, DESIGN §15 screen 12): last month's numbers and Share as a card. */
export function RecapCard({ recap }: { recap: RecapCardData }): React.JSX.Element {
  const stats = [
    { value: recap.visits, label: recap.visits === 1 ? "visit" : "visits" },
    { value: recap.gold, label: "gold earned" },
    { value: recap.ingots, label: recap.ingots === 1 ? "ingot filled" : "ingots filled" },
  ];
  return (
    <Card
      className="flex flex-col gap-4 p-5 sm:p-6"
      data-testid="me-recap"
      data-month={recap.month}
    >
      <div className="flex flex-col gap-1">
        <p className="text-caption text-gold-deep font-semibold tracking-wide uppercase">
          Your month in gold
        </p>
        <h2 className="text-h3">{recapMonthLabel(recap.month)}</h2>
      </div>
      <dl className="grid grid-cols-3 gap-3">
        {stats.map((s) => (
          <div key={s.label} className="flex flex-col-reverse justify-end gap-0.5">
            <dt className="text-small text-ink-2">{s.label}</dt>
            <dd className="font-display text-h2 text-gold-deep tabular-nums">{gb(s.value)}</dd>
          </div>
        ))}
      </dl>
      <p className="text-body">
        Favourite shop: <span className="font-semibold">{recap.favouriteShopName}</span>
      </p>
      <div className="flex flex-wrap gap-3">
        <ShareCardButton kind="recap" subject={recap.month} testId="me-recap-share">
          Share
        </ShareCardButton>
        <ShareCardButton
          kind="recap"
          subject={recap.month}
          size="story"
          variant="ghost"
          testId="me-recap-share-story"
        >
          Share as a story
        </ShareCardButton>
      </div>
    </Card>
  );
}
