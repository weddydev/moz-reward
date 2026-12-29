"use client";

import { CalendarClock, Plus, PoundSterling, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { EmptyState } from "@/components/ui/EmptyState";
import { Icon } from "@/components/ui/Icon";
import { type Column, Table } from "@/components/ui/Table";
import { toast } from "@/components/ui/Toast";
import { callAction } from "@/features/offers/call-action";
import { COUNTRIES } from "@/lib/countries";
import { FEATURED_LIMITS } from "@/lib/featured-slots";
import { useHydrated } from "@/lib/use-hydrated";
import { DESKTOP_QUERY, useMediaQuery } from "@/lib/use-media-query";
import { cancelFeaturedSlotAction } from "./actions";
import { PaymentDialog } from "./PaymentDialog";
import { SlotDialog } from "./SlotDialog";
import { ConfirmDialog } from "../customers/ConfirmDialog";
import type { CountryPlaces, SlotRowView } from "./rows";

type Open =
  | { kind: "book" }
  | { kind: "move"; slot: SlotRowView }
  | { kind: "cancel"; slot: SlotRowView }
  | { kind: "pay"; slot: SlotRowView }
  | null;

/**
 * Featured slots (P3-13, PRODUCT §10, §16): admin owner and finance see how many of each country's 3 places are taken now, book
 * a slot for a shop, move or cancel a running or upcoming one, and record a slot's payment by hand. Running and
 * upcoming slots (and cancelled ones still ahead) first, then the latest ended ones. A table from the desktop
 * breakpoint, cards below it.
 */
export function FeaturedBoard({
  current,
  ended,
  taken,
  today,
}: {
  current: SlotRowView[];
  ended: SlotRowView[];
  taken: CountryPlaces[];
  today: string;
}): React.JSX.Element {
  const router = useRouter();
  const desktop = useMediaQuery(DESKTOP_QUERY);
  const hydrated = useHydrated();
  const [open, setOpen] = useState<Open>(null);
  const close = (): void => {
    setOpen(null);
  };
  const done = (message: string): void => {
    setOpen(null);
    toast(message, "success");
    router.refresh();
  };

  const actions = (r: SlotRowView): React.ReactNode => {
    if (!r.canMove && !r.canCancel && !r.canPay) return null;
    return (
      <div className="flex flex-wrap gap-2">
        {r.canMove ? (
          <Button
            size={46}
            variant="ghost"
            icon={<Icon icon={CalendarClock} size={16} />}
            onClick={() => {
              setOpen({ kind: "move", slot: r });
            }}
            aria-label={`Move the slot for ${r.shop}`}
            data-testid="featured-move"
          >
            Move
          </Button>
        ) : null}
        {r.canPay ? (
          <Button
            size={46}
            variant="ghost"
            icon={<Icon icon={PoundSterling} size={16} />}
            onClick={() => {
              setOpen({ kind: "pay", slot: r });
            }}
            aria-label={`Record the payment for ${r.shop}`}
            data-testid="featured-pay"
          >
            Payment
          </Button>
        ) : null}
        {r.canCancel ? (
          <Button
            size={46}
            variant="ghost"
            icon={<Icon icon={X} size={16} />}
            onClick={() => {
              setOpen({ kind: "cancel", slot: r });
            }}
            aria-label={`Cancel the slot for ${r.shop}`}
            data-testid="featured-cancel"
          >
            Cancel
          </Button>
        ) : null}
      </div>
    );
  };

  const columns: ReadonlyArray<Column<SlotRowView>> = [
    {
      key: "shop",
      header: "Shop",
      width: "18%",
      cell: (r) => (
        <div className="flex min-w-0 flex-col">
          <span className="truncate font-semibold">{r.shop}</span>
          <span className="text-small text-ink-2">
            <span className="font-mono">{r.code}</span>
            {r.country ? ` · ${r.country}` : null}
          </span>
        </div>
      ),
    },
    { key: "when", header: "When (UK time)", width: "26%", cell: (r) => r.when },
    {
      key: "state",
      header: "State",
      width: "7.5rem",
      cell: (r) => <Badge tone={r.tone}>{r.phaseLabel}</Badge>,
    },
    {
      key: "payment",
      header: "Payment",
      cell: (r) => (
        <span className={r.payment ? undefined : "text-ink-2"} data-testid="featured-payment">
          {r.payment ?? "Not recorded"}
        </span>
      ),
    },
    { key: "action", header: "Actions", width: "17rem", cell: actions },
  ];

  const list = (rows: SlotRowView[], caption: string, empty: React.ReactNode) =>
    rows.length === 0 ? (
      <Card>{empty}</Card>
    ) : desktop ? (
      <Table
        caption={caption}
        columns={columns}
        rows={rows}
        rowKey={(r) => r.id}
        rowAttrs={(r) => ({
          "data-testid": "featured-row",
          "data-slot-id": r.id,
          "data-phase": r.phase,
        })}
        empty={empty}
      />
    ) : (
      // The server can't know the width, so a desktop gets these cards until React swaps in the table: inert until
      // hydrated, so an early tap waits for the live layout instead of being lost (KI-321).
      <ul
        aria-label={caption}
        className="flex flex-col gap-3"
        inert={!hydrated}
        data-hydrating={hydrated ? undefined : ""}
      >
        {rows.map((r) => (
          <li key={r.id} data-testid="featured-row" data-slot-id={r.id} data-phase={r.phase}>
            <Card className="flex flex-col gap-2 p-4">
              <div className="flex items-start justify-between gap-2">
                <div className="flex min-w-0 flex-col">
                  <span className="font-semibold [overflow-wrap:anywhere]">{r.shop}</span>
                  <span className="text-small text-ink-2">
                    <span className="font-mono">{r.code}</span>
                    {r.country ? ` · ${r.country}` : null}
                  </span>
                </div>
                <Badge tone={r.tone} className="shrink-0">
                  {r.phaseLabel}
                </Badge>
              </div>
              <p className="text-small text-ink-2">{r.when}</p>
              <p className="text-small" data-testid="featured-payment">
                {r.payment ?? <span className="text-ink-2">Payment not recorded</span>}
              </p>
              {actions(r)}
            </Card>
          </li>
        ))}
      </ul>
    );

  return (
    <div className="flex flex-col gap-6" data-testid="featured">
      <Card className="flex flex-col gap-4 p-5 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-col gap-1">
          {taken.map((c) => (
            <p key={c.country} className="text-h3" data-testid="featured-taken">
              {taken.length > 1 ? `${COUNTRIES[c.country].name}: ` : ""}
              {c.taken} of {FEATURED_LIMITS.maxConcurrent} places taken now
            </p>
          ))}
          <p className="text-small text-ink-2">
            Featured shops show first in the offers feed, always labelled &ldquo;Featured&rdquo;.
          </p>
        </div>
        <Button
          icon={<Icon icon={Plus} size={18} />}
          onClick={() => {
            setOpen({ kind: "book" });
          }}
          data-testid="featured-book"
        >
          Book a slot
        </Button>
      </Card>

      <section aria-labelledby="featured-current" className="flex flex-col gap-3">
        <h2 id="featured-current" className="text-h3">
          Running and upcoming
        </h2>
        <div data-testid="featured-current-list">
          {list(
            current,
            "Running and upcoming slots, soonest first",
            <EmptyState
              title="No slots booked"
              message="Book a slot to feature a shop in the offers feed."
            />,
          )}
        </div>
      </section>

      <section aria-labelledby="featured-ended" className="flex flex-col gap-3">
        <h2 id="featured-ended" className="text-h3">
          Recently ended
        </h2>
        <div data-testid="featured-ended-list">
          {list(
            ended,
            "Recently ended slots, latest first",
            <EmptyState title="Nothing ended yet" message="Ended slots show here." />,
          )}
        </div>
      </section>

      {open?.kind === "book" || open?.kind === "move" ? (
        <SlotDialog
          key={open.kind === "move" ? open.slot.id : "book"}
          slot={open.kind === "move" ? open.slot : null}
          onClose={close}
          onDone={done}
        />
      ) : null}
      {open?.kind === "pay" ? (
        <PaymentDialog
          key={open.slot.id}
          slot={open.slot}
          today={today}
          onClose={close}
          onDone={done}
        />
      ) : null}
      <ConfirmDialog
        open={open?.kind === "cancel"}
        title={open?.kind === "cancel" ? `Cancel the slot for ${open.slot.shop}?` : "Cancel slot?"}
        description="The shop leaves the Featured block at once and its place is free for another booking. A recorded payment stays on the slot."
        confirm="Cancel slot"
        destructive
        testId="featured-cancel"
        onClose={close}
        run={async () => {
          if (open?.kind !== "cancel") return null;
          const res = await callAction(() => cancelFeaturedSlotAction({ slotId: open.slot.id }));
          if (!res.ok) return res.error.message;
          done(`Slot for ${open.slot.shop} cancelled.`);
          return null;
        }}
      />
    </div>
  );
}
