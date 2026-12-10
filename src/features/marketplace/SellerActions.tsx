"use client";

import { Ban, Flag } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { TransitionLink } from "@/components/motion/TransitionLink";
import { Button } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { ResponsiveDialog } from "@/components/ui/ResponsiveDialog";
import { toast } from "@/components/ui/Toast";
import { callAction } from "@/features/offers/call-action";
import { blockSellerAction } from "./actions";

type Target = { listingId: string } | { sellerCode: string };

/**
 * Report and Block on a listing and on a seller's profile (PRODUCT §13). Block asks once, then hides the seller's
 * listings from this customer (and stops either side revealing the other's number, P4-03); it is undone from Me.
 * Report opens its sheet: the report form (reasons, free text, acknowledgement with the 48 h timeframe) is P4-04's;
 * until then the sheet offers the block, which takes effect at once. Visitors are asked to sign in for either.
 */
export function SellerActions({
  target,
  sellerName,
  about,
  signedIn,
  returnTo,
}: {
  target: Target;
  sellerName: string;
  /** What Report names: this listing, or the seller. */
  about: "listing" | "seller";
  signedIn: boolean;
  /** Where a visitor comes back to after signing in. */
  returnTo: string;
}): React.JSX.Element {
  const router = useRouter();
  const [open, setOpen] = useState<"report" | "block" | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const reportLabel = about === "listing" ? "Report this listing" : "Report this seller";
  const signIn = `/sign-in?returnTo=${encodeURIComponent(returnTo)}`;

  async function block(): Promise<void> {
    if (busy) return;
    setBusy(true);
    setError(null);
    const res = await callAction(() => blockSellerAction(target));
    setBusy(false);
    if (!res.ok) {
      setError(res.error.message);
      return;
    }
    setOpen(null);
    toast(`${sellerName} is blocked. You won't see their listings.`, "success");
    router.push("/market");
  }

  if (!signedIn)
    return (
      <div className="flex flex-wrap items-center gap-x-6 gap-y-2" data-testid="seller-actions">
        <TransitionLink
          href={signIn}
          prefetch={false}
          className="text-small hit-44 inline-flex items-center gap-1.5 font-semibold underline"
        >
          <Icon icon={Flag} size={16} /> Sign in to report or block
        </TransitionLink>
      </div>
    );

  return (
    <div className="flex flex-wrap items-center gap-x-6 gap-y-2" data-testid="seller-actions">
      <button
        type="button"
        className="text-small hit-44 inline-flex items-center gap-1.5 font-semibold underline"
        onClick={() => {
          setOpen("report");
        }}
        data-testid="market-report"
      >
        <Icon icon={Flag} size={16} /> {reportLabel}
      </button>
      <button
        type="button"
        className="text-small hit-44 inline-flex items-center gap-1.5 font-semibold underline"
        onClick={() => {
          setError(null);
          setOpen("block");
        }}
        data-testid="market-block"
      >
        <Icon icon={Ban} size={16} /> Block {sellerName}
      </button>
      <ResponsiveDialog
        open={open === "report"}
        onClose={() => {
          setOpen(null);
        }}
        title={reportLabel}
        description="Reporting with a reason opens with the Market's moderation. Until then you can block this seller: their listings leave your Market at once."
        footer={
          <div className="flex flex-col gap-2 sm:flex-row sm:justify-end">
            <Button
              variant="ghost"
              celebrate={false}
              onClick={() => {
                setOpen(null);
              }}
            >
              Close
            </Button>
            <Button
              variant="destructive"
              onClick={() => {
                setError(null);
                setOpen("block");
              }}
              data-testid="market-report-block"
            >
              Block {sellerName}
            </Button>
          </div>
        }
      />
      <ResponsiveDialog
        open={open === "block"}
        onClose={() => {
          setOpen(null);
        }}
        title={`Block ${sellerName}?`}
        description="You won't see their listings, and neither of you can reveal the other's number. You can unblock them from Me."
        footer={
          <div className="flex flex-col gap-2 sm:flex-row sm:justify-end">
            <Button
              variant="ghost"
              celebrate={false}
              onClick={() => {
                setOpen(null);
              }}
            >
              Cancel
            </Button>
            <Button
              variant="destructive"
              loading={busy}
              onClick={() => void block()}
              data-testid="market-block-confirm"
            >
              Block
            </Button>
          </div>
        }
      >
        {error ? (
          <p role="alert" className="text-small text-danger">
            {error}
          </p>
        ) : null}
      </ResponsiveDialog>
    </div>
  );
}
