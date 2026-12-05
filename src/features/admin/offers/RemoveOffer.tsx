"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { toast } from "@/components/ui/Toast";
import { REMOVE_REASON } from "@/lib/offers/claims";
import { removeOfferAction } from "./actions";
import { problemOf, ReasonDialog } from "../ReasonDialog";

/** Removes a misleading offer with a reason (P3-06, PRODUCT §16). */
export function RemoveOffer({
  offerId,
  title,
}: {
  offerId: string;
  title: string;
}): React.JSX.Element {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        size={46}
        variant="ghost"
        aria-label={`Remove ${title}`}
        onClick={() => {
          setOpen(true);
        }}
        data-testid="offer-remove"
      >
        Remove
      </Button>
      <ReasonDialog
        open={open}
        title="Remove this offer?"
        description="It disappears for customers at once and its claims stop working. The shop's owners are told."
        confirm="Remove offer"
        destructive
        testId="offer-remove"
        max={REMOVE_REASON.max}
        onClose={() => {
          setOpen(false);
        }}
        submit={async (reason) => {
          const res = await removeOfferAction({ offerId, reason });
          if (!res.ok) return problemOf(res.error);
          setOpen(false);
          toast("Offer removed");
          router.refresh();
          return null;
        }}
      />
    </>
  );
}
