"use client";

import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { toast } from "@/components/ui/Toast";
import { exitViewAsAction } from "@/features/admin/shops/view-as-actions";
import { formatTime } from "@/lib/format-date";

/** The banner's "changes are off" line: the viewed page's disabled controls are described by it. */
export const VIEW_AS_REASON_ID = "view-as-reason";

/**
 * The view-as banner (P2-12 plan §3): a persistent bar at the top of the shop shell while an admin views a shop
 * read-only. Exit ends the view (audited) and goes back to the shop's admin page with a full load, so the shop shell
 * and its gate don't linger.
 */
export function ViewAsBanner({
  shopName,
  endsAt,
}: {
  shopName: string;
  endsAt: string;
}): React.JSX.Element {
  const [busy, setBusy] = useState(false);
  const exit = async (): Promise<void> => {
    setBusy(true);
    const res = await exitViewAsAction({});
    if (!res.ok) {
      setBusy(false);
      toast(res.error.message, "error");
      return;
    }
    window.location.assign(res.data.shopId ? `/admin/shops/${res.data.shopId}` : "/admin");
  };
  return (
    <div
      role="status"
      data-testid="view-as-banner"
      className="border-line bg-surface-2 text-body sticky top-0 z-40 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b px-4 py-2"
    >
      <p className="min-w-0">
        Viewing <strong className="font-semibold">{shopName}</strong> as admin · read-only · ends{" "}
        <time dateTime={endsAt}>{formatTime(new Date(endsAt))}</time>
        <span id={VIEW_AS_REASON_ID} className="text-small text-ink-2 block">
          Changes are turned off while you view this shop.
        </span>
      </p>
      <Button variant="ghost" size={46} onClick={() => void exit()} disabled={busy}>
        Exit view
      </Button>
    </div>
  );
}
