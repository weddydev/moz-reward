"use client";

import { useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { cardClasses } from "@/components/ui/card-classes";
import { EmptyState } from "@/components/ui/EmptyState";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { TextField } from "@/components/ui/TextField";
import { callAction } from "@/features/offers/call-action";
import type { ListingPage } from "@/lib/marketplace/feed";
import { onUkClock } from "@/lib/uk-clock";
import { formValue } from "@/lib/use-hydrated";
import { moreListingsAction, nearListingsAction } from "./actions";
import { ListingGrid } from "./ListingCard";
import type { MarketHrefQuery } from "./view";

type Mode = "all" | "near";

const MODES = [
  { value: "all", label: "All listings" },
  { value: "near", label: "Near me · 25 km" },
] as const;

const PLACE_ERROR = {
  invalid: "Enter a postcode district or a full postcode, like NW1.",
  not_found: "We couldn't find that area. Check it and try again.",
  unavailable: "We can't look up areas right now. The listings below are from everywhere.",
} as const;

const FAILED = "We couldn't load more listings. Please try again.";

/**
 * The Market's list (P4-01, plan §4): every live listing (server-rendered first page, "Show more" after it) or those
 * within 25 km of a postcode district the buyer types. The district lives in this component's memory and travels in
 * the action's POST body only: never the URL, a cookie or a cache key (plan §9 MUST 5).
 */
export function MarketBrowser({
  page,
  query,
  now,
}: {
  page: ListingPage;
  query: MarketHrefQuery;
  now: number;
}): React.JSX.Element {
  const [mode, setMode] = useState<Mode>("all");
  const [extra, setExtra] = useState<{ base: ListingPage; page: ListingPage } | null>(null);
  const [near, setNear] = useState<{ place: string; page: ListingPage } | null>(null);
  const [placeError, setPlaceError] = useState<string | null>(null);
  const [looking, setLooking] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState<string | null>(null);
  const request = useRef(0);

  function choose(next: Mode): void {
    setMode(next);
    setMoreError(null);
    request.current++;
    setLoadingMore(false);
  }

  async function lookUp(e: React.SubmitEvent<HTMLFormElement>): Promise<void> {
    e.preventDefault();
    if (looking) return;
    const place = formValue(e.currentTarget, "place").trim();
    if (!place || place.length > 10) {
      setPlaceError(PLACE_ERROR.invalid);
      return;
    }
    setLooking(true);
    setPlaceError(null);
    const res = await callAction(() => nearListingsAction({ ...query, cursor: null, place }));
    setLooking(false);
    if (!res.ok) {
      setPlaceError(res.error.message);
      return;
    }
    if (res.data.kind !== "found") {
      setPlaceError(PLACE_ERROR[res.data.kind]);
      return;
    }
    setNear({ place, page: { cards: res.data.cards, next: res.data.next } });
  }

  const all = extra?.base === page ? extra.page : page;
  const shown = mode === "all" ? all : (near?.page ?? null);

  async function more(): Promise<void> {
    if (!shown?.next || loadingMore) return;
    const seq = ++request.current;
    setLoadingMore(true);
    setMoreError(null);
    const cursor = shown.next;
    const place = near?.place;
    const res =
      mode === "near" && place
        ? await callAction(() => nearListingsAction({ ...query, cursor, place }))
        : await callAction(() => moreListingsAction({ ...query, cursor }));
    if (seq !== request.current) return;
    setLoadingMore(false);
    if (!res.ok) {
      setMoreError(res.error.message);
      return;
    }
    const got = "kind" in res.data ? (res.data.kind === "found" ? res.data : null) : res.data;
    if (!got) {
      setMoreError(FAILED);
      return;
    }
    const joined = { cards: [...shown.cards, ...got.cards], next: got.next };
    if (mode === "near") setNear((n) => (n ? { ...n, page: joined } : n));
    else setExtra({ base: page, page: joined });
  }

  const filtered = query.search !== null || query.category !== null;
  const heading = mode === "near" ? "Near you" : filtered ? "Listings found" : "Latest listings";
  return (
    <section aria-labelledby="market-list" className="flex min-w-0 flex-col gap-4">
      <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
        <h2 id="market-list" className="text-h2">
          {heading}
        </h2>
        <div className="md:w-[340px] md:shrink-0">
          <SegmentedControl label="Where" options={MODES} value={mode} onChange={choose} />
        </div>
      </div>
      {mode === "near" ? (
        <div className={cardClasses("placed", "flex flex-col gap-3 p-5")} data-testid="market-near">
          <form
            noValidate
            onSubmit={(e) => void lookUp(e)}
            className="flex flex-col gap-3 sm:flex-row sm:items-start"
          >
            <TextField
              name="place"
              label={onUkClock() ? "Your postcode district" : "UK postcode district"}
              autoComplete="off"
              autoCapitalize="characters"
              maxLength={10}
              error={placeError ?? undefined}
              className="sm:flex-1"
            />
            <Button type="submit" loading={looking} celebrate={false}>
              Find listings
            </Button>
          </form>
          <p className="text-caption text-ink-2">
            We only use the district (like NW1), to find listings nearby. We never store it.
          </p>
        </div>
      ) : null}
      {shown && shown.cards.length > 0 ? (
        <ListingGrid listings={shown.cards} now={now} eager={mode === "all"} />
      ) : null}
      {shown && shown.cards.length === 0 ? (
        <div className={cardClasses()} data-testid="market-empty">
          {mode === "near" ? (
            <EmptyState
              title="Nothing within 25 km"
              message="No listings near that district right now. See listings from everywhere instead."
              action={
                <Button
                  variant="orbit"
                  celebrate={false}
                  onClick={() => {
                    choose("all");
                  }}
                >
                  See all listings
                </Button>
              }
            />
          ) : (
            <EmptyState
              title={filtered ? "No listings match" : "No listings yet"}
              message={
                filtered
                  ? "Try another word or category."
                  : "New listings show here as soon as they are live."
              }
            />
          )}
        </div>
      ) : null}
      {moreError ? (
        <p role="alert" className="text-small text-danger">
          {moreError}
        </p>
      ) : null}
      {shown?.next ? (
        <Button
          variant="orbit"
          loading={loadingMore}
          celebrate={false}
          onClick={() => void more()}
          className="self-center"
          data-testid="market-more"
        >
          Show more
        </Button>
      ) : null}
    </section>
  );
}
