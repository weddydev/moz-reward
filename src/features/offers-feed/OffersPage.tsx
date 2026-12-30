import { TransitionLink } from "@/components/motion/TransitionLink";
import { chipClasses } from "@/components/ui/chip-classes";
import type { CountryCode } from "@/lib/countries";
import {
  FEED_CATEGORIES,
  type FeedCategory,
  type FeedPage,
  type OfferCard,
} from "@/lib/offers/feed";
import { CountryLinks } from "./CountryLinks";
import { OfferStrip } from "./FeedCard";
import { offersHref, type OffersQuery } from "./href";
import { OffersBrowser } from "./OffersBrowser";
import { OffersSearch } from "./OffersSearch";
import { SavedOffers } from "./Saved";

/** The public offers feed, screen 7 (DESIGN §15, PRODUCT §8). Search and categories work as links, without scripts. */
export function OffersPage({
  query,
  countries,
  page,
  drops,
  featured,
  savedIds,
  signedIn,
  now,
  prompts = null,
}: {
  query: OffersQuery;
  /** IC-2: every country that is on; the row to choose one shows when there is a choice (`query.country`). */
  countries: readonly CountryCode[];
  page: FeedPage;
  drops: readonly OfferCard[];
  featured: readonly OfferCard[];
  savedIds: readonly string[];
  signedIn: boolean;
  now: Date;
  /** fix-qa-1212 Customer 6: "Get offers" cards for the viewer's shops not opted in (at most three). */
  prompts?: React.ReactNode;
}): React.JSX.Element {
  const at = now.toISOString();
  const { search, category, country } = query;
  const chips: readonly (readonly [FeedCategory | null, string])[] = [
    [null, "All"],
    ...Object.entries(FEED_CATEGORIES).map(([k, c]) => [k as FeedCategory, c.label] as const),
  ];
  return (
    <div
      data-page="offers"
      className="mx-auto flex w-full max-w-[560px] flex-col gap-6 px-4 pt-6 pb-8 md:max-w-none md:px-8 lg:max-w-[1280px] lg:px-10 lg:pt-10"
    >
      <header className="flex flex-col gap-1">
        <h1 className="text-h1">Offers</h1>
        <p className="text-body text-ink-2">From shops on Moz Rewards.</p>
        {signedIn ? (
          <TransitionLink
            href="/offers/saved"
            className="text-small hit-44 self-start font-semibold underline"
            data-testid="offers-saved-link"
          >
            Your saved and claimed offers
          </TransitionLink>
        ) : null}
      </header>
      {country ? <CountryLinks countries={countries} query={query} /> : null}
      {prompts}
      <SavedOffers signedIn={signedIn} initial={savedIds}>
        <OffersBrowser
          // Another country starts afresh on its own list: near me asks for the location again.
          key={country}
          page={page}
          eager={drops.length === 0 && featured.length === 0}
          query={query}
          now={at}
          search={<OffersSearch key={search ?? ""} {...query} />}
          categories={
            <nav aria-label="Categories">
              <ul className="-mx-4 flex [scrollbar-width:none] gap-2 overflow-x-auto px-4 py-0.5 md:mx-0 md:flex-wrap md:px-0">
                {chips.map(([key, label]) => (
                  <li key={label} className="shrink-0">
                    <TransitionLink
                      href={offersHref({ ...query, category: key })}
                      scroll={false}
                      prefetch={false}
                      className={chipClasses(key === category)}
                      aria-current={key === category ? "true" : undefined}
                    >
                      {label}
                    </TransitionLink>
                  </li>
                ))}
              </ul>
            </nav>
          }
          highlights={
            <>
              {drops.length > 0 ? (
                <section className="flex flex-col gap-2" data-testid="offers-drops">
                  <h2 className="text-h2">Today&rsquo;s Drops</h2>
                  <OfferStrip label="Today's Drops" offers={drops} now={at} eager priority />
                </section>
              ) : null}
              {featured.length > 0 ? (
                <section className="flex flex-col gap-2" data-testid="offers-featured">
                  <h2 className="text-h2">Featured shops · Ad</h2>
                  <OfferStrip
                    label="Featured shops · Ad"
                    offers={featured}
                    now={at}
                    featured
                    eager
                    priority={drops.length === 0}
                  />
                </section>
              ) : null}
            </>
          }
        />
      </SavedOffers>
    </div>
  );
}
