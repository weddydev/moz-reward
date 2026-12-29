"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { EmptyState } from "@/components/ui/EmptyState";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { Skeleton } from "@/components/ui/Skeleton";
import { TextField } from "@/components/ui/TextField";
import { callAction } from "@/features/offers/call-action";
import { coarsePosition, type LngLat } from "@/lib/geo";
import type { FeedPage } from "@/lib/offers/feed";
import { formValue } from "@/lib/use-hydrated";
import { type FeedAnswer, moreOffersAction, nearMeAction, type NearMeAnswer } from "./actions";
import { FeedCard, FIRST_SCREEN_CARDS } from "./FeedCard";
import { setPosition, usePosition } from "./position";
import { useSaved } from "./Saved";
import type { OffersQuery } from "./href";

type Mode = "all" | "near";
/** Near me's answer for one position and query; `key` tells an old answer from the current one. */
type Near = { key: string; page: FeedPage | null; error: string | null };

const MODES = [
  { value: "all", label: "All offers" },
  { value: "near", label: "Near me · 5 km" },
] as const;

const POSTCODE_ERROR = {
  invalid: "Enter a full UK postcode, like NW1 7JL.",
  not_found: "We couldn't find that postcode. Check it and try again.",
  unavailable: "We can't look up postcodes right now. Please try again in a moment.",
} as const;

/**
 * Whether this device's clock could be the UK's (UTC, or UTC+1 in summer). Anyone further off is told the box takes a UK
 * postcode; asked only once the location was refused, in the browser.
 */
const onUkClock = (): boolean => [0, -60].includes(new Date().getTimezoneOffset());

const FAILED = "We couldn't load offers. Please try again.";

const keyOf = (at: LngLat, q: Pick<OffersQuery, "search" | "category">): string =>
  JSON.stringify([at.lat, at.lng, q.search, q.category]);

/**
 * The feed's list (P3-05, plan §5): all offers (server-rendered first page, "Show more" after it) or the ones within
 * 5 km. The position is asked for only when "Near me" is chosen, lives in memory, and travels in request bodies only.
 */
export function OffersBrowser({
  page,
  eager,
  query,
  now,
  search,
  categories,
  highlights,
}: {
  page: FeedPage;
  /**
   * The list is the first thing with a photo (no strips above it): its first photo takes high priority. Its first
   * row loads at once either way: under the strips its top still shows on a phone's first screen (fix-qa-1212).
   */
  eager: boolean;
  query: OffersQuery;
  now: string;
  search: React.ReactNode;
  categories: React.ReactNode;
  /** Today's Drops and Featured; shown over the whole feed only. */
  highlights: React.ReactNode;
}): React.JSX.Element {
  const { add } = useSaved();
  const { search: text, category, country } = query;
  // IC-2: outside the UK there is no postcode look-up, so only the phone's own location counts.
  const locationOnly = country !== null && country !== "GB";
  const position = usePosition(country);
  // Back from an offer opened in Near me: the position is still in memory, so the list returns.
  const [chosen, setChosen] = useState<Mode | null>(null);
  const mode: Mode = chosen ?? (position ? "near" : "all");

  const [extra, setExtra] = useState<{ base: FeedPage; page: FeedPage } | null>(null);
  const [near, setNear] = useState<Near | null>(null);
  const [locating, setLocating] = useState(false);
  const [askPostcode, setAskPostcode] = useState<string | null>(null);
  const [postcodeError, setPostcodeError] = useState<string | null>(null);
  const [looking, setLooking] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState<string | null>(null);
  const request = useRef(0);

  const key = position ? keyOf(position, query) : null;
  const current = near !== null && near.key === key ? near : null;

  useEffect(() => {
    if (mode !== "near" || !position || current) return;
    let live = true;
    const q = { search: text, category };
    void callAction(() => nearMeAction({ ...q, country, after: null, from: position })).then(
      (res) => {
        if (!live) return;
        const found = res.ok && res.data.kind === "found" ? res.data : null;
        if (found) add(found.savedIds);
        setNear({
          key: keyOf(position, q),
          page: found,
          error: found ? null : res.ok ? FAILED : res.error.message,
        });
      },
    );
    return () => {
      live = false;
    };
  }, [mode, position, current, text, category, country, add]);

  function locate(): void {
    // Denied, unsupported or too slow: the postcode field is the way on (outside the UK, the browser's setting).
    const noPosition = (): void => {
      setLocating(false);
      setAskPostcode(
        locationOnly
          ? "Allow your location in your browser to see offers near you."
          : onUkClock()
            ? "We couldn't get your location. Enter a postcode instead."
            : "We couldn't get your location. Allow it in your browser to see offers near you, or enter a UK postcode.",
      );
    };
    if (!("geolocation" in navigator)) {
      noPosition();
      return;
    }
    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => {
        setLocating(false);
        setAskPostcode(null);
        setPosition(coarsePosition({ lat: coords.latitude, lng: coords.longitude }), country);
      },
      noPosition,
      { enableHighAccuracy: false, timeout: 10_000, maximumAge: 300_000 },
    );
  }

  function choose(next: Mode): void {
    setChosen(next);
    setMoreError(null);
    request.current++;
    setLoadingMore(false);
    if (next === "near" && !position) locate();
  }

  async function lookUp(e: React.SubmitEvent<HTMLFormElement>): Promise<void> {
    e.preventDefault();
    if (looking) return;
    const postcode = formValue(e.currentTarget, "postcode");
    if (!postcode || postcode.length > 10) {
      setPostcodeError(POSTCODE_ERROR.invalid);
      return;
    }
    setLooking(true);
    setPostcodeError(null);
    const res = await callAction(() => nearMeAction({ ...query, after: null, from: { postcode } }));
    setLooking(false);
    if (!res.ok) {
      setPostcodeError(res.error.message);
      return;
    }
    if (res.data.kind !== "found") {
      setPostcodeError(POSTCODE_ERROR[res.data.kind]);
      return;
    }
    const { centre, savedIds } = res.data;
    add(savedIds);
    setNear({ key: keyOf(centre, query), page: res.data, error: null });
    setAskPostcode(null);
    setPosition(centre, country);
  }

  const all = extra?.base === page ? extra.page : page;
  const shown = mode === "all" ? all : (current?.page ?? null);

  async function more(): Promise<void> {
    if (!shown?.next || loadingMore) return;
    const seq = ++request.current;
    setLoadingMore(true);
    setMoreError(null);
    const after = shown.next;
    const res = await callAction<FeedAnswer | NearMeAnswer>(() =>
      mode === "near" && position
        ? nearMeAction({ ...query, after, from: position })
        : moreOffersAction({ ...query, after }),
    );
    if (seq !== request.current) return;
    setLoadingMore(false);
    if (!res.ok || !("cards" in res.data)) {
      setMoreError(res.ok ? FAILED : res.error.message);
      return;
    }
    const got = res.data;
    add(got.savedIds);
    const joined = { cards: [...shown.cards, ...got.cards], next: got.next };
    if (mode === "near") setNear((n) => (n && n.key === key ? { ...n, page: joined } : n));
    else setExtra({ base: page, page: joined });
  }

  const filtered = text !== null || category !== null;
  const heading = mode === "near" ? "Offers near you" : filtered ? "Offers found" : "All offers";
  return (
    <>
      <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between lg:gap-6">
        <div className="min-w-0 lg:max-w-md lg:flex-1">{search}</div>
        <div className="lg:w-[360px] lg:shrink-0">
          <SegmentedControl label="Where" options={MODES} value={mode} onChange={choose} />
        </div>
      </div>
      <div className="flex flex-col gap-6 lg:grid lg:grid-cols-[220px_minmax(0,1fr)] lg:items-start lg:gap-8">
        {categories}
        <div className="flex min-w-0 flex-col gap-8">
          {mode === "all" && !filtered ? highlights : null}
          <section aria-labelledby="offers-list" className="flex flex-col gap-4">
            <h2 id="offers-list" className="text-h2">
              {heading}
            </h2>
            {mode === "near" && askPostcode && locationOnly ? (
              <Card className="flex flex-col items-start gap-4 p-5" data-testid="near-location">
                <p role="status" className="text-body text-ink-2">
                  {askPostcode}
                </p>
                <Button
                  variant="orbit"
                  size={46}
                  loading={locating}
                  celebrate={false}
                  onClick={locate}
                >
                  Try again
                </Button>
              </Card>
            ) : null}
            {mode === "near" && askPostcode && !locationOnly ? (
              <Card className="flex flex-col gap-4 p-5" data-testid="near-postcode">
                <p role="status" className="text-body text-ink-2">
                  {askPostcode}
                </p>
                <form
                  noValidate
                  onSubmit={(e) => void lookUp(e)}
                  className="flex flex-col gap-3 sm:flex-row sm:items-start"
                >
                  <TextField
                    name="postcode"
                    label={onUkClock() ? "Postcode" : "UK postcode"}
                    autoComplete="postal-code"
                    autoCapitalize="characters"
                    maxLength={10}
                    error={postcodeError ?? undefined}
                    className="sm:flex-1"
                  />
                  <Button type="submit" loading={looking} celebrate={false}>
                    Find offers
                  </Button>
                </form>
                <p className="text-caption text-ink-2">
                  We use your location once, to find offers nearby. We never store it.
                </p>
              </Card>
            ) : null}
            {mode === "near" && current?.error ? (
              <div role="alert" className="flex flex-col items-start gap-3">
                <p className="text-body text-danger">{current.error}</p>
                <Button
                  variant="orbit"
                  size={46}
                  celebrate={false}
                  onClick={() => {
                    setNear(null);
                  }}
                >
                  Try again
                </Button>
              </div>
            ) : null}
            {mode === "near" && (locating || (position && !current)) ? (
              <div role="status" className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
                <span className="sr-only">Finding offers near you</span>
                {[0, 1, 2].map((i) => (
                  <Skeleton key={i} className="aspect-[4/3] w-full" rounded="lg" />
                ))}
              </div>
            ) : null}
            {shown && shown.cards.length > 0 ? (
              <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3" data-testid="offers-list">
                {shown.cards.map((offer, i) => (
                  <li key={offer.id}>
                    <FeedCard
                      offer={offer}
                      now={now}
                      eager={i < FIRST_SCREEN_CARDS}
                      priority={eager && i === 0}
                    />
                  </li>
                ))}
              </ul>
            ) : null}
            {shown && shown.cards.length === 0 ? (
              <Card data-testid="offers-empty">
                {mode === "near" ? (
                  <EmptyState
                    title="No offers within 5 km"
                    message="Nothing near you right now. See offers from every shop instead."
                    action={
                      <Button
                        variant="orbit"
                        celebrate={false}
                        onClick={() => {
                          choose("all");
                        }}
                      >
                        See all offers
                      </Button>
                    }
                  />
                ) : (
                  <EmptyState
                    title={filtered ? "No offers match" : "No offers right now"}
                    message={
                      filtered
                        ? "Try another word or category."
                        : "New offers from shops show here as soon as they start."
                    }
                  />
                )}
              </Card>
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
                data-testid="offers-more"
              >
                Show more
              </Button>
            ) : null}
          </section>
        </div>
      </div>
    </>
  );
}
