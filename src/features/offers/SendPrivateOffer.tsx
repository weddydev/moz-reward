"use client";

import { Send } from "lucide-react";
import dynamic from "next/dynamic";
import { useState } from "react";
import { BottomSheet } from "@/components/ui/BottomSheet";
import { Button } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { SidePanel } from "@/components/ui/SidePanel";
import type { OfferSegment } from "@/lib/offers/rules";
import { DESKTOP_QUERY, useMediaQuery } from "@/lib/use-media-query";

/** The form (and the offer editor's helpers) load when the panel opens. */
const PrivateOfferForm = dynamic(
  () => import("./PrivateOfferForm").then((m) => m.PrivateOfferForm),
  { ssr: false },
);

/** Who gets it: one member (their profile), or a group chosen in the form (the Customers page; null: none yet). */
export type PrivateTarget =
  { membershipId: string; name: string } | { segment: OfferSegment | null };

/**
 * "Send private offer" (P3-06, PRODUCT §8, §14). The answer is always the same: who received it would reveal who accepts
 * marketing. The caller shows it only to people who can manage offers.
 */
export function SendPrivateOffer({
  shopId,
  target,
  country,
  block = false,
}: {
  shopId: string;
  target: PrivateTarget;
  /** DI-03: the shop's country: the end is picked on its clock (none: the UK). */
  country?: string;
  block?: boolean;
}): React.JSX.Element {
  const [open, setOpen] = useState(false);
  const desktop = useMediaQuery(DESKTOP_QUERY);
  const Overlay = desktop ? SidePanel : BottomSheet;
  const close = (): void => {
    setOpen(false);
  };
  return (
    <>
      <Button
        size={46}
        variant="orbit"
        block={block}
        icon={<Icon icon={Send} size={18} />}
        onClick={() => {
          setOpen(true);
        }}
        data-testid="private-offer-open"
      >
        Send private offer
      </Button>
      <Overlay
        open={open}
        onClose={close}
        historyBack
        title="Send private offer"
        description={"name" in target ? `To ${target.name}` : "To a group of your members"}
      >
        {open ? (
          <PrivateOfferForm shopId={shopId} target={target} country={country} onSent={close} />
        ) : null}
      </Overlay>
    </>
  );
}
