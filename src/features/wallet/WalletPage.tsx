import { Clock3, Gift, ScanLine } from "lucide-react";
import { TransitionLink } from "@/components/motion/TransitionLink";
import { Badge } from "@/components/ui/Badge";
import { buttonClasses } from "@/components/ui/button-classes";
import { Card } from "@/components/ui/Card";
import { EmptyState } from "@/components/ui/EmptyState";
import { Icon } from "@/components/ui/Icon";
import { ShopCard } from "@/components/ui/ShopCard";
import { HappyHourBadge } from "@/features/happy-hour/HappyHourBadge";
import { LazyPushExplainer } from "@/features/notifications/LazyPushExplainer";
import { RewardsReady } from "@/features/rewards/RewardsReady";
import type { ReadyRewardView } from "@/features/rewards/view";
import { hasWindows } from "@/lib/loyalty/happy-hour";
import { GameCard } from "./GameCard";
import { PullToRefresh } from "./PullToRefresh";
import {
  AVAILABILITY_TEXT,
  STACK_SIZE,
  type WalletCard,
  type WalletView,
  goldText,
  ingotsText,
} from "./view";
import { WalletHeader } from "./WalletHeader";
import { WalletStack } from "./WalletStack";

/**
 * The Wallet (P1-07, DESIGN §15 screen 3). Mobile: the reference's header (greeting, bell, the gold total panel),
 * the summary row, the shop cards (pull to refresh). Desktop: greeting with the summary tiles beside it, a 3-column shop grid and a right column with
 * rewards ready and recent activity (from the rewards and ledger tables, C-62; the rewards list with Redeem
 * comes with P1-16, C-65). The daily game card (P4-06, C-63) sits below the summary strip on mobile and between
 * rewards and activity on desktop, and is left out while the game is paused. Each card opens the shop page, its
 * logo and name morphing into the page header.
 */
export function WalletPage({
  view,
  greeting,
  rewards = [],
  unread = 0,
  game = false,
  offersPrompt = null,
}: {
  view: WalletView;
  greeting: { part: string; name: string | null };
  /** P1-16 (C-65): the rewards ready at every current shop, each with Redeem. */
  rewards?: readonly ReadyRewardView[];
  /** P3-07 (C-87): the caller's unread notifications, for the bell's badge. */
  unread?: number;
  /** P4-06 (C-63): Stack the Gold is available (not paused): show its card. */
  game?: boolean;
  /** One shop's "Get offers" card at most (`WalletOffersPrompt`). */
  offersPrompt?: React.ReactNode;
}): React.JSX.Element {
  const { cards, summary } = view;
  return (
    <div
      data-page="wallet"
      className="mx-auto w-full max-w-[560px] px-4 pt-6 pb-8 md:max-w-none md:px-8 lg:max-w-[1280px] lg:px-10 lg:pt-10"
    >
      <PullToRefresh>
        <div className="flex flex-col gap-8 lg:grid lg:grid-cols-[minmax(0,1fr)_320px] lg:items-start lg:gap-8">
          <div className="flex min-w-0 flex-col gap-6 lg:gap-8">
            <header className="flex flex-col gap-4">
              {/* The page is named "Wallet" like every portal page (P0-12); the greeting is its visible title. */}
              <h1 className="sr-only">Wallet</h1>
              <WalletHeader
                part={greeting.part}
                name={greeting.name}
                gold={summary.gold}
                shops={summary.shops}
                unread={unread}
              >
                {/* No shops yet: no "0 / 0" tiles, like the total panel (P1-B close QA L2); the empty state speaks. */}
                {cards.length > 0 ? (
                  <SummaryStrip
                    rewardsReady={summary.rewardsReady}
                    ingotsCompleted={summary.ingotsCompleted}
                  />
                ) : null}
              </WalletHeader>
            </header>

            {game ? <GameCard className="lg:hidden" /> : null}

            {cards.length === 0 ? (
              <Card data-testid="wallet-empty">
                <EmptyState
                  title="No shops yet"
                  message="Scan a shop's QR code at the counter to join and start collecting gold."
                  action={
                    <TransitionLink
                      href="/scan"
                      direction="forward"
                      className={buttonClasses({ variant: "molten" })}
                    >
                      <Icon icon={ScanLine} />
                      Scan a QR code
                    </TransitionLink>
                  }
                />
              </Card>
            ) : (
              <section aria-labelledby="wallet-shops" className="flex flex-col gap-3">
                <h2 id="wallet-shops" className="text-h2">
                  Your shops ({cards.length})
                </h2>
                <WalletStack
                  cards={cards.map((card, i) => ({
                    key: card.membershipId,
                    path: shopPath(card),
                    card: (
                      <WalletShopCard
                        card={card}
                        eager={i < STACK_SIZE}
                        serverNow={view.serverNow}
                      />
                    ),
                  }))}
                />
              </section>
            )}
            {offersPrompt}
            {/* P3-07: after the first points; last in the column, so appearing after hydration moves nothing. */}
            <LazyPushExplainer hasPoints={summary.gold > 0 || view.activity.length > 0} />
          </div>

          <aside className="hidden flex-col gap-6 lg:flex" aria-label="Rewards, game and activity">
            <Card className="flex flex-col gap-2 p-5" data-testid="wallet-rewards-ready">
              <h2 className="text-h3 flex items-center gap-2">
                <Icon icon={Gift} className="text-gold-deep" />
                {/* No count here: the summary tile above already says how many (design review M1, P1-D close). */}
                Rewards ready
              </h2>
              {rewards.length === 0 ? (
                <p className="text-small text-ink-2">
                  Nothing to redeem yet. Fill an ingot to unlock a shop{"\u2019"}s reward.
                </p>
              ) : (
                <RewardsReady rewards={rewards} showShop />
              )}
            </Card>
            {game ? <GameCard /> : null}
            <Card className="flex flex-col gap-2 p-5" data-testid="wallet-activity">
              <h2 className="text-h3 flex items-center gap-2">
                <Icon icon={Clock3} className="text-gold-deep" />
                Recent activity
              </h2>
              {view.activity.length === 0 ? (
                <p className="text-small text-ink-2">Gold you collect will show here.</p>
              ) : (
                <ul className="flex flex-col" aria-label="Recent activity">
                  {view.activity.map((a) => (
                    <li
                      key={a.requestId}
                      className="border-line flex items-center justify-between gap-3 border-b py-2 last:border-b-0"
                    >
                      <span className="flex min-w-0 flex-col">
                        <span className="text-small truncate font-semibold">{a.shopName}</span>
                        <span className="text-caption text-ink-2">{a.date}</span>
                      </span>
                      <span className="text-small text-gold-deep shrink-0 font-semibold tabular-nums">
                        {a.gold}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          </aside>
        </div>
      </PullToRefresh>
    </div>
  );
}

const shopPath = (card: WalletCard): string => `/shops/${card.shopId}`;

function SummaryStrip({
  rewardsReady,
  ingotsCompleted,
}: {
  rewardsReady: number;
  ingotsCompleted: number;
}): React.JSX.Element {
  const tiles = [
    { label: "Rewards ready", value: rewardsReady, icon: <Icon icon={Gift} />, id: "rewards" },
    { label: "Ingots filled", value: ingotsCompleted, icon: <IngotIcon />, id: "ingots" },
  ];
  return (
    <ul className="grid grid-cols-2 gap-3 xl:flex" aria-label="Summary">
      {tiles.map((t) => (
        <li key={t.id}>
          <Card
            className="flex h-full items-center gap-3 px-4 py-3 xl:min-w-[168px]"
            data-testid={`summary-${t.id}`}
          >
            <span className="text-gold-deep shrink-0" aria-hidden="true">
              {t.icon}
            </span>
            <p className="flex min-w-0 flex-col">
              <span className="text-h2 tabular">{t.value.toLocaleString("en-GB")}</span>
              <span className="text-small text-ink-2">{t.label}</span>
            </p>
          </Card>
        </li>
      ))}
    </ul>
  );
}

/** Small ingot outline (gold-deep line art, like the empty-state illustrations). */
function IngotIcon(): React.JSX.Element {
  return (
    <svg
      width="24"
      height="24"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
    >
      <path d="M6 7h12l4 11H2z" strokeLinejoin="round" />
      <path d="M9 11h6" strokeLinecap="round" />
    </svg>
  );
}

/** `eager`: the first stack's cards are the first screenful (their photos are the page's largest paint). */
function WalletShopCard({
  card,
  eager,
  serverNow,
}: {
  card: WalletCard;
  eager: boolean;
  serverNow: string;
}): React.JSX.Element {
  const unavailable = card.availability !== "live";
  // P3-09: the badge names itself to the card link through aria-describedby (the link's label is fixed).
  const happyId = `happy-hour-${card.shopId}`;
  const happy = hasWindows(card.happyHours);
  const open = card.open ? <Badge tone={card.open.tone}>{card.open.text}</Badge> : null;
  const badges = unavailable ? (
    <Badge tone="closed">{AVAILABILITY_TEXT[card.availability as "suspended" | "closed"]}</Badge>
  ) : (
    open
  );
  // P3-D close QA Q2: the happy-hour badge goes in the top strip, the part of a stacked card that always shows.
  const flag =
    !unavailable && happy ? (
      <HappyHourBadge happyHours={card.happyHours} serverNow={serverNow} id={happyId} compact />
    ) : null;
  const gold = card.ingotSize ? goldText(card.progressGold, card.ingotSize) : null;
  return (
    <ShopCard
      name={card.name}
      address={card.address}
      logoUrl={card.logoUrl}
      coverUrl={card.coverUrl}
      gold={card.ingotSize ? card.progressGold.toLocaleString("en-GB") : null}
      // No shared-element morph: the gold wipe carries the card into the shop, and a morph's layer would paint
      // over the metal and the dock outside the circle (DECISIONS 23 Nov "PD-08 wipe replaces the morph").
      dimmed={unavailable}
      eager={eager}
      progress={card.progress}
      progressLabel={card.meta}
      badges={badges}
      flag={flag}
      render={({ className, children, ...data }) => (
        <TransitionLink
          href={shopPath(card)}
          direction="forward"
          hero={{ id: card.shopId, name: card.name, imageUrl: card.logoUrl }}
          wipe="open"
          className={className}
          {...data}
          data-testid="wallet-card"
          data-availability={card.availability}
          aria-describedby={happy ? happyId : undefined}
          aria-label={[
            card.name,
            unavailable ? AVAILABILITY_TEXT[card.availability as "suspended" | "closed"] : null,
            card.open?.text ?? null,
            gold,
            card.reward,
            card.label,
            card.ingotsCompleted ? ingotsText(card.ingotsCompleted) : null,
          ]
            .filter(Boolean)
            .join(", ")}
        >
          {children}
        </TransitionLink>
      )}
    />
  );
}
