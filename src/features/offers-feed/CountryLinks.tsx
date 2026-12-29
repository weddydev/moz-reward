"use client";

import { TransitionLink } from "@/components/motion/TransitionLink";
import { chipClasses } from "@/components/ui/chip-classes";
import { COUNTRIES, type CountryCode } from "@/lib/countries";
import { countryCookie } from "@/lib/offers/country";
import { offersHref, type OffersQuery } from "./href";

/**
 * IC-2: the countries that are on, as plain links in the categories' style. A tap also remembers the choice (the
 * `moz-country` cookie); before the scripts run the address alone carries it.
 */
export function CountryLinks({
  countries,
  query,
}: {
  countries: readonly CountryCode[];
  query: OffersQuery;
}): React.JSX.Element {
  return (
    <nav aria-label="Country" data-testid="offers-countries">
      <ul className="-mx-4 flex [scrollbar-width:none] gap-2 overflow-x-auto px-4 py-0.5 md:mx-0 md:flex-wrap md:px-0">
        {countries.map((code) => (
          <li key={code} className="shrink-0">
            <TransitionLink
              href={offersHref({ ...query, country: code })}
              scroll={false}
              prefetch={false}
              className={chipClasses(code === query.country)}
              aria-current={code === query.country ? "true" : undefined}
              onClick={() => {
                document.cookie = countryCookie(code, window.location.protocol === "https:");
              }}
            >
              {COUNTRIES[code].name}
            </TransitionLink>
          </li>
        ))}
      </ul>
    </nav>
  );
}
