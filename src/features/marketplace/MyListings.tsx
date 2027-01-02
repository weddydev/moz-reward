"use client";

import { ImageOff, Plus } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { TransitionLink } from "@/components/motion/TransitionLink";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { buttonClasses } from "@/components/ui/button-classes";
import { Card } from "@/components/ui/Card";
import { EmptyState } from "@/components/ui/EmptyState";
import { Icon } from "@/components/ui/Icon";
import { ResponsiveDialog } from "@/components/ui/ResponsiveDialog";
import { Switch } from "@/components/ui/Switch";
import { toast } from "@/components/ui/Toast";
import { appealView, type OwnActionView } from "@/features/moderation/view";
import { callAction, type Result } from "@/features/offers/call-action";
import { MARKET_UK_ONLY, priceLabel } from "@/lib/marketplace/listing-fields";
import { appealPath } from "@/lib/moderation/notices";
import type { Currency } from "@/lib/money";
import {
  deleteListingAction,
  markListingSoldAction,
  renewListingAction,
  setListingPhoneHiddenAction,
} from "./actions";
import { type MyListingView, myListingView } from "./sell-model";
import "./market.css";

/** One of the seller's listings as the page hands it over (the service's `OwnListing`). */
export type MyListingItem = {
  id: string;
  status: "pending_review" | "active" | "sold" | "ended" | "removed";
  title: string;
  pricePence: number;
  currency?: Currency;
  expiresAt: string;
  endedAt: string | null;
  /** P4-03: the seller hid their number on this listing. */
  phoneHidden: boolean;
  photoUrl: string | null;
};

type Act = "renew" | "sold" | "remove";

const DONE: Readonly<Record<Act, string>> = {
  renew: "Renewed: your listing runs for 30 more days.",
  sold: "Marked sold. It has left the Market.",
  remove: "Deleted. It has left the Market.",
};

/**
 * My listings (P4-01 step G2, PRODUCT §13 "renew one tap"): every one of the seller's listings with its state and
 * the actions that state allows (edit, renew, mark sold, delete; the service decides again). Delete asks once; the
 * rest act at once. Each change refreshes the page from the server.
 */
export function MyListings({
  listings,
  decisions = {},
  suspended = false,
  closed = false,
  now,
}: {
  listings: readonly MyListingItem[];
  /** P4-04: a listing's latest removal or warning (its reason and appeal), by listing id (QA Q3: warnings too). */
  decisions?: Readonly<Record<string, OwnActionView>>;
  /** P4-04 (C-218): suspended sellers can't edit or renew; mark sold, delete and hide/show stay. */
  suspended?: boolean;
  /** IC-4: all their shops are outside the UK, so the Market is closed to them: no edit, renew or new listing. */
  closed?: boolean;
  now: number;
}): React.JSX.Element {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [errors, setErrors] = useState<Readonly<Record<string, string>>>({});
  const [confirm, setConfirm] = useState<MyListingItem | null>(null);
  const [hiddenNow, setHiddenNow] = useState<Readonly<Record<string, boolean>>>({});

  async function act(l: MyListingItem, what: Act): Promise<void> {
    if (busy) return;
    setBusy(`${l.id}:${what}`);
    setErrors((e) => ({ ...e, [l.id]: "" }));
    const run = (): Promise<Result<unknown>> =>
      what === "renew"
        ? renewListingAction({ listingId: l.id })
        : what === "sold"
          ? markListingSoldAction({ listingId: l.id })
          : deleteListingAction({ listingId: l.id });
    const res = await callAction(run);
    setBusy(null);
    if (!res.ok) {
      setErrors((e) => ({ ...e, [l.id]: res.error.message }));
      return;
    }
    setConfirm(null);
    toast(DONE[what], "success");
    router.refresh();
  }

  /** P4-03 (plan §5.1): hide or show the number; the switch shows the new state at once and goes back on a refusal. */
  async function setHidden(l: MyListingItem, hidden: boolean): Promise<void> {
    if (busy) return;
    setBusy(`${l.id}:hidden`);
    setHiddenNow((h) => ({ ...h, [l.id]: hidden }));
    setErrors((e) => ({ ...e, [l.id]: "" }));
    const res = await callAction(() => setListingPhoneHiddenAction({ listingId: l.id, hidden }));
    setBusy(null);
    if (!res.ok) {
      setHiddenNow(({ [l.id]: _gone, ...rest }) => rest);
      setErrors((e) => ({ ...e, [l.id]: res.error.message }));
      return;
    }
    toast(
      hidden ? "Your number is hidden on this listing." : "Your number is shown again.",
      "success",
    );
    router.refresh();
  }

  if (listings.length === 0)
    return (
      <Card className="p-2">
        <EmptyState
          title="No listings yet"
          message={
            closed ? MARKET_UK_ONLY : "Sell something you no longer need to people near you."
          }
          action={
            closed ? undefined : (
              <TransitionLink href="/market/sell" prefetch={false} className={buttonClasses()}>
                <Icon icon={Plus} size={18} /> Sell an item
              </TransitionLink>
            )
          }
        />
      </Card>
    );

  return (
    <>
      <ul className="flex flex-col gap-3" data-testid="my-listings">
        {listings.map((l) => {
          const base = myListingView(l, now);
          const shown = suspended ? suspendedView(base) : base;
          const v = closed ? { ...shown, edit: false, renew: false } : shown;
          const decision = decisions[l.id];
          // A removal shows on the removed listing; a warning on whatever the listing is now.
          const removal =
            decision && (decision.action === "warn" || l.status === "removed")
              ? decision
              : undefined;
          const error = errors[l.id];
          return (
            <li key={l.id}>
              <Card
                className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:gap-4"
                data-testid="my-listing"
                data-listing-id={l.id}
              >
                {/* A grid, so "Hide my number" takes the card's full width below `sm` (not squeezed beside the
                    photo at 320) and stays near its label on wide screens (P4-A close QA Q6, design LOW). */}
                <div className="grid min-w-0 flex-1 grid-cols-[auto_minmax(0,1fr)] items-start gap-x-3 gap-y-2 sm:items-center sm:gap-x-4">
                  <span className="m-mine-thumb sm:row-span-3">
                    {l.photoUrl ? (
                      // The owner's own streamed preview (photos are private until a listing is live).
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={l.photoUrl} alt="" loading="lazy" decoding="async" />
                    ) : (
                      <Icon icon={ImageOff} size={24} />
                    )}
                  </span>
                  <div className="flex min-w-0 flex-1 flex-col gap-1">
                    <span className="flex flex-wrap items-center gap-2">
                      <Badge tone={v.tone} data-testid="my-listing-state">
                        {v.label}
                      </Badge>
                      <span className="text-body font-semibold">
                        {priceLabel(l.pricePence, l.currency)}
                      </span>
                    </span>
                    <TransitionLink
                      href={`/market/${l.id}`}
                      prefetch={false}
                      className="text-body hit-44 font-semibold [overflow-wrap:anywhere] underline-offset-2 hover:underline"
                    >
                      {l.title}
                    </TransitionLink>
                    <span className="text-small text-ink-2">{v.line}</span>
                    {removal ? <RemovalLine removal={removal} now={now} /> : null}
                  </div>
                  {base.edit ? (
                    <div
                      className="col-span-2 sm:col-span-1 sm:col-start-2 sm:max-w-[400px]"
                      data-testid="my-listing-phone"
                    >
                      <Switch
                        label="Hide my number"
                        description={
                          (hiddenNow[l.id] ?? l.phoneHidden)
                            ? "Hidden: buyers see that you've hidden it."
                            : "Shown: buyers who are 18 or over can reveal it."
                        }
                        checked={hiddenNow[l.id] ?? l.phoneHidden}
                        disabled={busy !== null}
                        onCheckedChange={(hidden) => void setHidden(l, hidden)}
                      />
                    </div>
                  ) : null}
                  {error ? (
                    <p
                      role="alert"
                      className="text-small text-danger col-span-2 sm:col-span-1 sm:col-start-2"
                    >
                      {error}
                    </p>
                  ) : null}
                </div>
                <div className="flex flex-wrap gap-2 sm:justify-end">
                  {v.edit ? (
                    <TransitionLink
                      href={`/market/sell/${l.id}`}
                      prefetch={false}
                      className={buttonClasses({ variant: "orbit", size: 46 })}
                      aria-label={`Edit ${l.title}`}
                      data-testid="my-listing-edit"
                    >
                      Edit
                    </TransitionLink>
                  ) : null}
                  {v.renew ? (
                    <Button
                      variant="orbit"
                      size={46}
                      celebrate={false}
                      loading={busy === `${l.id}:renew`}
                      onClick={() => void act(l, "renew")}
                      aria-label={`Renew ${l.title}`}
                      data-testid="my-listing-renew"
                    >
                      Renew
                    </Button>
                  ) : null}
                  {v.sold ? (
                    <Button
                      variant="orbit"
                      size={46}
                      celebrate={false}
                      loading={busy === `${l.id}:sold`}
                      onClick={() => void act(l, "sold")}
                      aria-label={`Mark ${l.title} sold`}
                      data-testid="my-listing-sold"
                    >
                      Mark sold
                    </Button>
                  ) : null}
                  {v.remove ? (
                    <Button
                      variant="ghost"
                      size={46}
                      onClick={() => {
                        setConfirm(l);
                      }}
                      aria-label={`Delete ${l.title}`}
                      data-testid="my-listing-delete"
                    >
                      Delete
                    </Button>
                  ) : null}
                </div>
              </Card>
            </li>
          );
        })}
      </ul>
      <ResponsiveDialog
        open={confirm !== null}
        onClose={() => {
          setConfirm(null);
        }}
        historyBack
        title="Delete this listing?"
        description="It leaves the Market at once and can't be brought back. Its photos and contact number are removed 30 days later."
        footer={
          <div className="flex flex-col gap-2 sm:flex-row sm:justify-end">
            <Button
              className="w-full sm:w-auto"
              variant="ghost"
              celebrate={false}
              onClick={() => {
                setConfirm(null);
              }}
            >
              Cancel
            </Button>
            <Button
              className="w-full sm:w-auto"
              variant="destructive"
              loading={confirm !== null && busy === `${confirm.id}:remove`}
              onClick={() => {
                if (confirm) void act(confirm, "remove");
              }}
              data-testid="my-listing-delete-confirm"
            >
              Delete
            </Button>
          </div>
        }
      >
        {confirm && errors[confirm.id] ? (
          <p role="alert" className="text-small text-danger">
            {errors[confirm.id]}
          </p>
        ) : null}
      </ResponsiveDialog>
    </>
  );
}

/**
 * A removed or warned listing's reason and its appeal (P4-04 plan §4.3; QA Q3): the reason the seller was given, and
 * where to appeal.
 */
function RemovalLine({ removal, now }: { removal: OwnActionView; now: number }): React.JSX.Element {
  const view = appealView(removal, now);
  const warned = removal.action === "warn";
  const appeal: Readonly<Record<typeof view.state, string>> = {
    can_appeal: `See why and appeal by ${view.until}`,
    open: "Appeal sent",
    granted: "Appeal successful",
    denied: warned ? "Appeal decided: the warning stands" : "Appeal decided: the removal stands",
    expired: "See the decision",
  };
  return (
    <span className="text-small flex flex-col gap-1" data-testid="my-listing-removal">
      {warned ? (
        <span className="text-ink font-semibold" data-testid="my-listing-warned">
          You were warned about this listing
        </span>
      ) : null}
      {removal.reason ? (
        <span className="[overflow-wrap:anywhere]" dir="auto">
          Reason: {removal.reason}
        </span>
      ) : null}
      <TransitionLink
        href={appealPath(removal.actionId)}
        prefetch={false}
        className="hit-44 self-start font-semibold underline"
        data-testid="my-listing-appeal"
      >
        {appeal[view.state]}
      </TransitionLink>
    </span>
  );
}

/**
 * Suspended from the Market (C-218; QA Q4): no edit or renew, and a live listing is hidden from buyers until the
 * suspension is lifted, so it doesn't say "Live".
 */
function suspendedView(base: MyListingView): MyListingView {
  const hidden =
    base.label === "Live"
      ? {
          label: "Hidden while suspended",
          tone: "closed" as const,
          line: "Buyers can't see it until your suspension is lifted.",
        }
      : {};
  return { ...base, ...hidden, edit: false, renew: false };
}
