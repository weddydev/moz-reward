import {
  Baby,
  Bike,
  BookOpen,
  Car,
  Gem,
  LayoutGrid,
  type LucideIcon,
  Plus,
  ShieldCheck,
  Shirt,
  Smartphone,
  Sofa,
  Laptop,
  Tag,
} from "lucide-react";
import { TransitionLink } from "@/components/motion/TransitionLink";
import { buttonClasses } from "@/components/ui/button-classes";
import { chipClasses } from "@/components/ui/chip-classes";
import { Icon } from "@/components/ui/Icon";
import type { MarketplaceCategory } from "@/lib/content-settings";
import type { ListingPage } from "@/lib/marketplace/feed";
import { MarketBrowser } from "./MarketBrowser";
import { MarketPolicyLinks } from "./MarketPolicyLinks";
import { MarketSearch } from "./MarketSearch";
import { marketHref, type MarketHrefQuery } from "./view";

/** An icon per seeded category slug; a category added later in content settings gets the tag. */
const CATEGORY_ICON: Record<string, LucideIcon> = {
  electronics: Laptop,
  mobiles: Smartphone,
  home: Sofa,
  fashion: Shirt,
  kids: Baby,
  sports: Bike,
  books: BookOpen,
  vehicles: Car,
  collectibles: Gem,
  other: LayoutGrid,
};

/** The safety line every Market screen carries (PRODUCT §13, COMPLIANCE §4). */
export function SafetyBanner({ compact = false }: { compact?: boolean }): React.JSX.Element {
  return (
    <aside
      className="bg-champagne text-ink flex items-start gap-3 rounded-lg px-4 py-3"
      data-testid="market-safety"
      aria-label="Stay safe"
    >
      <Icon icon={ShieldCheck} size={24} className="mt-0.5" />
      <div className="flex flex-col gap-0.5">
        <p className="text-body font-semibold">Meet in public. Never pay in advance.</p>
        {compact ? null : (
          <p className="text-small">
            Look at the item before you pay, and never share bank or card details.
          </p>
        )}
      </div>
    </aside>
  );
}

/** The Market, screen 9 (DESIGN §15, PRODUCT §13). Search and categories work as links, without scripts. */
export function MarketPage({
  query,
  page,
  categories,
  signedIn,
  now,
}: {
  query: MarketHrefQuery;
  page: ListingPage;
  categories: readonly MarketplaceCategory[];
  signedIn: boolean;
  now: number;
}): React.JSX.Element {
  const { search, category } = query;
  const chips: readonly (readonly [string | null, string, LucideIcon])[] = [
    [null, "All", LayoutGrid],
    ...categories.map((c) => [c.slug, c.label, CATEGORY_ICON[c.slug] ?? Tag] as const),
  ];
  return (
    <div
      data-page="market"
      className="mx-auto flex w-full max-w-[560px] flex-col gap-5 px-4 pt-6 pb-8 md:max-w-none md:px-8 lg:max-w-[1360px] lg:px-10 lg:pt-10"
    >
      <header className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <h1 className="text-h1">Market</h1>
          <p className="text-body text-ink-2">Buy and sell with people near you.</p>
        </div>
        <div className="flex shrink-0 flex-wrap items-center justify-end gap-x-4 gap-y-2">
          {signedIn ? (
            <TransitionLink
              href="/market/mine"
              prefetch={false}
              className="text-small hit-44 inline-flex items-center font-semibold underline"
              data-testid="market-mine"
            >
              My listings
            </TransitionLink>
          ) : null}
          <TransitionLink
            href={
              signedIn ? "/market/sell" : `/sign-in?returnTo=${encodeURIComponent("/market/sell")}`
            }
            prefetch={false}
            className={buttonClasses({ size: 46, className: "shrink-0" })}
            data-testid="market-sell"
          >
            <Icon icon={Plus} size={18} /> Sell
          </TransitionLink>
        </div>
      </header>
      <MarketSearch key={search ?? ""} search={search} category={category} />
      <div className="flex flex-col gap-5 lg:grid lg:grid-cols-[220px_minmax(0,1fr)] lg:items-start lg:gap-8">
        <nav aria-label="Categories" className="lg:sticky lg:top-6">
          <ul className="-mx-4 flex [scrollbar-width:none] gap-2 overflow-x-auto px-4 py-0.5 md:mx-0 md:flex-wrap md:px-0 lg:flex-col">
            {chips.map(([slug, label, glyph]) => (
              <li key={label} className="shrink-0">
                <TransitionLink
                  href={marketHref({ search, category: slug })}
                  scroll={false}
                  prefetch={false}
                  className={chipClasses(slug === category)}
                  aria-current={slug === category ? "true" : undefined}
                >
                  <Icon icon={glyph} size={16} /> {label}
                </TransitionLink>
              </li>
            ))}
          </ul>
        </nav>
        <div className="flex min-w-0 flex-col gap-5">
          <SafetyBanner compact />
          <MarketBrowser page={page} query={query} now={now} />
        </div>
      </div>
      <MarketPolicyLinks />
    </div>
  );
}
