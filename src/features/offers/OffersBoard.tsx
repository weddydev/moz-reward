"use client";

import { CalendarClock, Plus, Repeat2, Zap } from "lucide-react";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { TransitionLink } from "@/components/motion";
import { Badge, type BadgeTone } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { buttonClasses } from "@/components/ui/button-classes";
import { Card } from "@/components/ui/Card";
import { EmptyState } from "@/components/ui/EmptyState";
import { Icon } from "@/components/ui/Icon";
import { Modal } from "@/components/ui/Modal";
import { Tabs } from "@/components/ui/Tabs";
import { toast } from "@/components/ui/Toast";
import { PlanLockNotice } from "@/features/dashboard/PlanLock";
import type { OfferPhase } from "@/lib/offers/rules";
import { endOfferEarlyAction } from "./actions";
import { callAction } from "./call-action";
import { OFFER_TAB_LABELS, OFFER_TABS, type OfferTab, PHASE_LABELS, tabOf } from "./editor-model";
import { offerWhen } from "./when";

/** One row of the Offers page (the server's `OfferView`, trimmed to what the list shows). */
export type OfferRow = {
  id: string;
  kind: "shop" | "daily_drop";
  title: string;
  phase: OfferPhase;
  startsAt: string | null;
  endsAt: string | null;
  endedAt: string | null;
  claimedCount: number;
  stockLimit: number | null;
  bannerUrl: string | null;
};

const PHASE_TONE: Readonly<Record<OfferPhase, BadgeTone>> = {
  draft: "neutral",
  scheduled: "business",
  running: "open",
  ended: "closed",
  removed: "warning",
};

const EMPTY: Readonly<Record<OfferTab, { title: string; message: string }>> = {
  live: {
    title: "No live offers",
    message: "Publish an offer or a Daily Drop and it shows here while customers can claim it.",
  },
  scheduled: { title: "Nothing scheduled", message: "Offers that start later wait here." },
  drafts: { title: "No drafts", message: "Save an offer as a draft to finish it later." },
  ended: { title: "No ended offers", message: "Offers that have finished show here." },
};

/**
 * The Offers page (P3-04, PRODUCT §8, plan §5): tabs Live · Scheduled · Drafts · Ended (kept in the URL), each
 * offer with its banner, phase, dates and claims; "New offer" and the Re-post card (yesterday's Drop, when today
 * has none) for the owner and staff the owner allowed; End early on a live or scheduled offer (asks first). The
 * others read the list. A paused plan locks new offers and Drops (End early is never locked: it adds nothing).
 */
export function OffersBoard({
  shopId,
  tab: initialTab,
  offers,
  canManage,
  repost,
  locks,
  country,
  dropEnds = null,
}: {
  shopId: string;
  tab: OfferTab;
  offers: readonly OfferRow[];
  canManage: boolean;
  repost: { id: string; title: string } | null;
  locks: { offer: string | null; drop: string | null };
  /** DI-03: the shop's country: the offers' times are on its clock (none: the UK). */
  country?: string;
  /** When a Drop ends on a non-UK shop's clock (`dropEndTime`). */
  dropEnds?: string | null;
}): React.JSX.Element {
  const router = useRouter();
  const [tab, setTab] = useState<OfferTab>(initialTab);
  // The dialog stays mounted while it closes, so focus returns to the row's button.
  const [ending, setEnding] = useState<OfferRow | null>(null);
  const [endOpen, setEndOpen] = useState(false);
  const counts = useMemo(() => {
    const c: Record<OfferTab, number> = { live: 0, scheduled: 0, drafts: 0, ended: 0 };
    for (const o of offers) c[tabOf(o.phase)] += 1;
    return c;
  }, [offers]);
  const shown = offers.filter((o) => tabOf(o.phase) === tab);
  const bothLocked = locks.offer !== null && locks.drop !== null;

  return (
    <div className="flex flex-col gap-5" data-testid="offers-board">
      <div className="flex flex-col gap-1">
        <h1 className="text-h1">Offers</h1>
        <p className="text-body text-ink-2">Offers and Daily Drops your customers can claim.</p>
      </div>
      {canManage && !bothLocked ? (
        <TransitionLink
          href="/dashboard/offers/new"
          className={buttonClasses({ className: "w-full sm:w-auto sm:self-start" })}
          data-testid="offers-new"
        >
          <Icon icon={Plus} />
          New offer
        </TransitionLink>
      ) : null}
      {canManage ? <PlanLockNotice reason={locks.offer ?? locks.drop} /> : null}
      {!canManage ? (
        <p className="text-small text-ink-2" data-testid="offers-read-only">
          You can see the shop&apos;s offers. Ask the owner if you need to create or change them.
        </p>
      ) : null}
      {canManage && repost && locks.drop === null ? (
        <Card
          className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between"
          data-testid="offers-repost"
        >
          <div className="flex min-w-0 items-start gap-3">
            <span className="bg-champagne text-gold-deep grid size-10 shrink-0 place-items-center rounded-xl">
              <Icon icon={Zap} size={20} />
            </span>
            <div className="flex min-w-0 flex-col">
              <span className="text-body font-semibold">
                Post yesterday&apos;s Daily Drop again?
              </span>
              <span className="text-small text-ink-2 truncate">{repost.title}</span>
            </div>
          </div>
          <TransitionLink
            href={`/dashboard/offers/new?from=${repost.id}`}
            className={buttonClasses({ variant: "orbit", size: 46, className: "w-full sm:w-auto" })}
            data-testid="offers-repost-open"
          >
            <Icon icon={Repeat2} size={16} />
            Re-post
          </TransitionLink>
        </Card>
      ) : null}
      <Tabs
        label="Offers"
        items={OFFER_TABS.map((t) => ({ value: t, label: OFFER_TAB_LABELS[t], count: counts[t] }))}
        value={tab}
        onChange={(t) => {
          setTab(t);
          // The list is already here: the URL keeps the tab for a refresh or a shared link, nothing reloads.
          const url = t === "live" ? "/dashboard/offers" : `/dashboard/offers?tab=${t}`;
          window.history.replaceState(null, "", url);
        }}
      >
        {shown.length === 0 ? (
          <Card className="p-2">
            <EmptyState title={EMPTY[tab].title} message={EMPTY[tab].message} />
          </Card>
        ) : (
          <ul className="flex flex-col gap-3" data-testid="offers-list">
            {shown.map((o) => (
              <li key={o.id}>
                <OfferListItem
                  offer={o}
                  when={offerWhen(o, country, dropEnds)}
                  canManage={canManage}
                  onEnd={() => {
                    setEnding(o);
                    setEndOpen(true);
                  }}
                />
              </li>
            ))}
          </ul>
        )}
      </Tabs>
      {ending ? (
        <EndEarlyDialog
          open={endOpen}
          shopId={shopId}
          offer={ending}
          onClose={() => {
            setEndOpen(false);
          }}
          onDone={() => {
            setEndOpen(false);
            toast("The offer has ended.", "success");
            router.refresh();
          }}
        />
      ) : null}
    </div>
  );
}

function OfferListItem({
  offer: o,
  when,
  canManage,
  onEnd,
}: {
  offer: OfferRow;
  when: string;
  canManage: boolean;
  onEnd: () => void;
}): React.JSX.Element {
  const live = o.phase === "running" || o.phase === "scheduled";
  return (
    <Card
      className="flex flex-col gap-3 p-3 sm:flex-row sm:items-center sm:gap-4"
      data-testid="offer-row"
      data-offer-id={o.id}
    >
      <TransitionLink
        href={`/dashboard/offers/${o.id}`}
        className="flex min-w-0 flex-1 items-center gap-3 sm:gap-4"
      >
        <span className="bg-surface-2 border-line aspect-video w-28 shrink-0 overflow-hidden rounded-sm border sm:w-36">
          {o.bannerUrl ? (
            // A sized CDN variant (ARCHITECTURE §8); banners are always shown whole at 16:9.
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={o.bannerUrl}
              alt=""
              decoding="async"
              loading="lazy"
              className="size-full object-cover"
            />
          ) : null}
        </span>
        <span className="flex min-w-0 flex-col gap-1">
          <span className="flex flex-wrap items-center gap-2">
            <Badge tone={PHASE_TONE[o.phase]}>{PHASE_LABELS[o.phase]}</Badge>
            {o.kind === "daily_drop" ? (
              <Badge tone="happy-hour" icon={<Icon icon={Zap} size={14} />}>
                Daily Drop
              </Badge>
            ) : null}
          </span>
          <span className="text-body line-clamp-2 font-semibold [overflow-wrap:anywhere]">
            {o.title}
          </span>
          <span className="text-small text-ink-2 flex items-start gap-1">
            <Icon icon={CalendarClock} size={14} className="mt-0.5 shrink-0" />
            <span>{when}</span>
          </span>
          <span className="text-small text-ink-2">
            {String(o.claimedCount)} claimed
            {o.stockLimit !== null ? ` of ${String(o.stockLimit)}` : ""}
          </span>
        </span>
      </TransitionLink>
      {canManage && live ? (
        <Button
          variant="ghost"
          size={46}
          onClick={onEnd}
          className="self-end sm:self-center"
          data-testid="offer-end-early"
        >
          End early
        </Button>
      ) : null}
    </Card>
  );
}

/** End early, after a confirmation: the offer stops now for everyone; claims already made stay valid. */
export function EndEarlyDialog({
  open,
  shopId,
  offer,
  onClose,
  onDone,
}: {
  open: boolean;
  shopId: string;
  offer: { id: string; title: string };
  onClose: () => void;
  onDone: () => void;
}): React.JSX.Element {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function end(): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      const res = await callAction(() => endOfferEarlyAction({ shopId, offerId: offer.id }));
      if (!res.ok) {
        setError(res.error.message);
        return;
      }
      onDone();
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="End this offer now?"
      description={`“${offer.title}” stops at once and customers can't claim it any more. Claims already made stay valid.`}
      footer={
        <div className="flex w-full flex-col gap-2 sm:flex-row-reverse">
          <Button
            variant="destructive"
            block
            loading={busy}
            onClick={() => void end()}
            data-testid="offer-end-confirm"
          >
            End offer
          </Button>
          <Button variant="ghost" block onClick={onClose}>
            Keep it running
          </Button>
        </div>
      }
    >
      {error ? (
        <p role="alert" className="text-small text-danger">
          {error}
        </p>
      ) : null}
    </Modal>
  );
}
