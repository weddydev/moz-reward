"use client";

import { Heart } from "lucide-react";
import { createContext, useCallback, useContext, useMemo, useRef, useState } from "react";
import { TransitionLink } from "@/components/motion/TransitionLink";
import { IconButton } from "@/components/ui/IconButton";
import { toast } from "@/components/ui/Toast";
import { callAction } from "@/features/offers/call-action";
import { cx } from "@/lib/cx";
import { useHydrated } from "@/lib/use-hydrated";
import { saveOfferAction } from "./actions";
import { signInTo } from "./sign-in";

type Saved = {
  signedIn: boolean;
  isSaved: (id: string) => boolean;
  toggle: (id: string, next: boolean) => void;
  /** The saved ones among offers loaded after the page. */
  add: (ids: readonly string[]) => void;
};
const SavedContext = createContext<Saved | null>(null);

export function useSaved(): Saved {
  const saved = useContext(SavedContext);
  if (!saved) throw new Error("useSaved needs a SavedOffers provider");
  return saved;
}

/** The customer's bookmarks on this page: one state, so an offer shown twice (Drops and the list) agrees. */
export function SavedOffers({
  signedIn,
  initial,
  children,
}: {
  signedIn: boolean;
  initial: readonly string[];
  children: React.ReactNode;
}): React.JSX.Element {
  /** What changed since the render: a later page's bookmarks and the customer's own toggles. */
  const [changed, setChanged] = useState<ReadonlyMap<string, boolean>>(new Map());
  const latest = useRef(new Map<string, number>());

  const set = useCallback((id: string, on: boolean): void => {
    setChanged((m) => new Map(m).set(id, on));
  }, []);

  const toggle = useCallback(
    (id: string, next: boolean): void => {
      const seq = (latest.current.get(id) ?? 0) + 1;
      latest.current.set(id, seq);
      set(id, next);
      void callAction(() => saveOfferAction({ offerId: id, saved: next })).then((res) => {
        // A later press owns the bookmark now.
        if (latest.current.get(id) !== seq) return;
        if (res.ok) {
          if (next) toast("Offer saved");
          return;
        }
        set(id, !next);
        toast(
          res.error.code === "NOT_FOUND" ? "This offer is no longer available." : res.error.message,
          "error",
        );
      });
    },
    [set],
  );

  const add = useCallback((ids: readonly string[]): void => {
    if (ids.length === 0) return;
    setChanged((m) => {
      const next = new Map(m);
      for (const id of ids) if (!next.has(id)) next.set(id, true);
      return next;
    });
  }, []);

  const value = useMemo<Saved>(
    () => ({
      signedIn,
      isSaved: (id) => changed.get(id) ?? initial.includes(id),
      toggle,
      add,
    }),
    [signedIn, changed, initial, toggle, add],
  );
  return <SavedContext value={value}>{children}</SavedContext>;
}

/** Save an offer: the reference's heart toggle. A visitor is sent to sign in and comes back to the offer. */
export function SaveButton({
  offerId,
  title,
  small = false,
}: {
  offerId: string;
  title: string;
  /** On a card: the 44 px size. */
  small?: boolean;
}): React.JSX.Element {
  const { signedIn, isSaved, toggle } = useSaved();
  const hydrated = useHydrated();
  const size = small ? "m-save-small" : undefined;
  if (!signedIn) {
    return (
      <TransitionLink
        href={signInTo(offerId)}
        prefetch={false}
        aria-label={`Sign in to save ${title}`}
        className={cx("m-ico-btn", size)}
        data-testid="offer-save"
      >
        <Heart aria-hidden="true" />
      </TransitionLink>
    );
  }
  return (
    <IconButton
      icon={Heart}
      variant="round"
      label={`Save ${title}`}
      pressed={isSaved(offerId)}
      onPressedChange={(next) => {
        toggle(offerId, next);
      }}
      disabled={!hydrated}
      className={cx("disabled:opacity-100", size)}
      data-testid="offer-save"
    />
  );
}
