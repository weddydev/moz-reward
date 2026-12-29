import { ListChecks, ShieldAlert, Store, Tag } from "lucide-react";
import { TransitionLink } from "@/components/motion/TransitionLink";
import { buttonClasses } from "@/components/ui/button-classes";
import { Card } from "@/components/ui/Card";
import { Icon } from "@/components/ui/Icon";
import type { AgeRefusal } from "@/features/age/AgeCheck";
import { SellAgeGate } from "@/features/age/SellAgeGate";
import { StatePage } from "@/features/portal/StatePage";
import { londonYearMonth, type YearMonth } from "@/lib/age";
import type { MarketplaceCategory } from "@/lib/content-settings";
import { MARKET_UK_ONLY } from "@/lib/marketplace/listing-fields";
import { appealPath } from "@/lib/moderation/notices";
import type { Currency } from "@/lib/money";
import { MarketDraftNotice } from "./MarketDraftNotice";
import { SafetyBanner } from "./MarketPage";
import { SellForm } from "./SellForm";
import type { SellDraft } from "./sell-model";

export type SellStandingView = {
  adult: boolean;
  barred: boolean;
  activeCount: number;
  activeMax: number;
  /** P4-04 (C-218): suspended from the Marketplace; the action's appeal page says why. */
  suspension?: { actionId: string } | null;
};

/** A staff or admin account can't sell (DECISIONS 10 Dec step C (1)): one page says so. */
export function NotASellerAccount(): React.JSX.Element {
  return (
    <StatePage
      page="market-not-seller"
      icon={Store}
      title="Selling is for customer accounts"
      message="Shop team and admin accounts can browse the Market but can't post listings."
      action={{ href: "/market", label: "Back to the Market" }}
    />
  );
}

/** IC-4: every shop this customer has joined is outside the UK, where the Market isn't open. */
export function MarketUkOnly(): React.JSX.Element {
  return (
    <StatePage
      page="market-uk-only"
      icon={Store}
      title="Not open where you are"
      message={MARKET_UK_ONLY}
      action={{ href: "/offers", label: "See offers" }}
    />
  );
}

/** "1 of 3 active listings used" (the reference's pill). */
export function ActiveCount({ count, max }: { count: number; max: number }): React.JSX.Element {
  return (
    <span
      className="bg-champagne text-ink text-small inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 font-semibold whitespace-nowrap"
      data-testid="sell-active-count"
    >
      <Icon icon={Tag} size={14} /> {String(count)} of {String(max)} active listings used
    </span>
  );
}

/** A page-wide notice in place of the form (not 18+ yet, an account that can't sell, the 3 in use). */
function Notice({
  testId,
  title,
  children,
  action,
}: {
  testId: string;
  title: string;
  children: React.ReactNode;
  action?: { href: string; label: string };
}): React.JSX.Element {
  return (
    <Card className="flex flex-col items-start gap-3 p-5 sm:p-6" data-testid={testId}>
      <Icon icon={ShieldAlert} size={32} className="text-gold-deep" />
      <h2 className="text-h3">{title}</h2>
      <div className="text-body text-ink-2 flex flex-col gap-2">{children}</div>
      {action ? (
        <TransitionLink
          href={action.href}
          prefetch={false}
          className={buttonClasses({ variant: "orbit", className: "mt-1" })}
        >
          {action.label}
        </TransitionLink>
      ) : null}
    </Card>
  );
}

/**
 * P4-04 (plan §4.3, D3, C-218): a suspended seller can't post, edit or renew; their listings are hidden from buyers.
 * Hide/show of the number stays on My listings. The appeal page has the reason and the appeal.
 */
export function SuspensionNotice({ actionId }: { actionId: string }): React.JSX.Element {
  return (
    <Notice
      testId="sell-suspended"
      title="You're suspended from the Market"
      action={{ href: appealPath(actionId), label: "See why and appeal" }}
    >
      <p>
        You can&apos;t post, edit or renew listings, and buyers can&apos;t see your listings while
        you&apos;re suspended.
      </p>
    </Notice>
  );
}

/**
 * Screen 11 (DESIGN §15, PRODUCT §13): "Sell an item" or "Edit listing". The form shows only to a customer who may
 * sell now; otherwise one notice says why (the server refuses the same cases on its own).
 */
export function SellPage({
  title,
  standing,
  categories,
  initial,
  edit,
  currencies,
  age,
  now,
}: {
  title: string;
  standing: SellStandingView;
  categories: readonly MarketplaceCategory[];
  initial: SellDraft;
  edit?: { listingId: string; version: number };
  /** DI-03: the currencies a new listing may use (pounds only while just the UK is on). */
  currencies?: readonly Currency[];
  /** P4-03: for a new listing, this London month and any under-18 answer still locking the question. */
  age?: { today: YearMonth; refusal: AgeRefusal | null };
  now: number;
}): React.JSX.Element {
  const full = !edit && standing.activeCount >= standing.activeMax;
  let body: React.JSX.Element;
  if (standing.barred)
    body = (
      <Notice testId="sell-barred" title="You can't post on the Market right now">
        <p>Your account can&apos;t post or change listings at the moment.</p>
      </Notice>
    );
  else if (standing.suspension) body = <SuspensionNotice actionId={standing.suspension.actionId} />;
  else if (!edit && !standing.adult)
    // Without `age` (no caller does this) the gate still holds: the question shows with no lock.
    body = (
      <SellAgeGate
        today={age?.today ?? londonYearMonth(new Date(now))}
        refusal={age?.refusal ?? null}
      />
    );
  else if (full)
    body = (
      <Notice
        testId="sell-full"
        title={`You have ${String(standing.activeMax)} active listings`}
        action={{ href: "/market/mine", label: "My listings" }}
      >
        <p>End one or mark it sold to post another.</p>
      </Notice>
    );
  else
    body = (
      <SellForm
        categories={categories}
        initial={initial}
        {...(edit ? { edit } : {})}
        {...(currencies ? { currencies } : {})}
        now={now}
      />
    );
  return (
    <div
      data-page="market-sell"
      className="mx-auto flex w-full max-w-[640px] flex-col gap-5 px-4 pt-6 pb-8 md:px-8 lg:max-w-[1200px] lg:px-10 lg:pt-10"
    >
      <header className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex min-w-0 flex-col gap-1">
          <h1 className="text-h1">{title}</h1>
          <p className="text-body text-ink-2">
            {edit
              ? "Changes show on your listing as soon as you save."
              : "List something in the Marketplace and reach buyers near you."}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <ActiveCount count={standing.activeCount} max={standing.activeMax} />
          <TransitionLink
            href="/market/mine"
            prefetch={false}
            className="text-small hit-44 inline-flex items-center gap-1.5 font-semibold underline"
          >
            <Icon icon={ListChecks} size={16} /> My listings
          </TransitionLink>
        </div>
      </header>
      <SafetyBanner compact />
      <MarketDraftNotice />
      {body}
    </div>
  );
}
