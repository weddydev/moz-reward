"use client";

import { Ban, Flag } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { TransitionLink } from "@/components/motion/TransitionLink";
import { Button } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { ResponsiveDialog } from "@/components/ui/ResponsiveDialog";
import { leaveSheets } from "@/components/ui/sheet-history";
import { toast } from "@/components/ui/Toast";
import { ReportSheet } from "@/features/moderation/ReportSheet";
import { callAction } from "@/features/offers/call-action";
import { blockSellerAction } from "./actions";

type Target = { listingId: string } | { sellerCode: string };

/**
 * Report and Block on a listing and on a seller's profile (PRODUCT §13). Block asks once, then hides the seller's
 * listings from this customer (and stops either side revealing the other's number, P4-03); it is undone from Me.
 * Report opens P4-04's report sheet (reasons, free text, the acknowledgement with the review timeframe). Visitors are
 * asked to sign in for either.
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
    // The dialog's own history entry goes first, so Back from the Market lands on this page, not on the dialog's entry.
    await leaveSheets();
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
      <ReportSheet
        target={
          "listingId" in target
            ? { kind: "listing", targetId: target.listingId }
            : { kind: "seller", sellerCode: target.sellerCode }
        }
        open={open === "report"}
        onClose={() => {
          setOpen(null);
        }}
      />
      <ResponsiveDialog
        open={open === "block"}
        onClose={() => {
          setOpen(null);
        }}
        historyBack
        title={`Block ${sellerName}?`}
        description="You won't see their listings, and neither of you can reveal the other's number. You can unblock them from Me."
        footer={
          <div className="flex flex-col gap-2 sm:flex-row sm:justify-end">
            <Button
              className="w-full sm:w-auto"
              variant="ghost"
              celebrate={false}
              onClick={() => {
                setOpen(null);
              }}
            >
              Cancel
            </Button>
            <Button
              className="w-full sm:w-auto"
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
