"use client";

import { PartyPopper } from "lucide-react";
import { useEffect, useState } from "react";
import { Card } from "@/components/ui/Card";
import { Icon } from "@/components/ui/Icon";

/**
 * The welcome after a first join, once (W6). `?welcome=1` (set by the join sheet) shows it and then leaves the
 * address, so a refresh, a bookmark or Back opens the plain shop page; nothing is stored. While the page is open the
 * card stays, also when the page's data is fetched again. A join from the shop page itself first draws the member's page
 * without it, then the address brings it: `show` turning true shows it too.
 */
export function JoinWelcome({
  show,
  shopName,
}: {
  show: boolean;
  shopName: string;
}): React.JSX.Element | null {
  const [shown, setShown] = useState(show);
  const [lastShow, setLastShow] = useState(show);
  if (show !== lastShow) {
    setLastShow(show);
    if (show) setShown(true);
  }

  useEffect(() => {
    if (!show) return;
    // A tick later: Next.js patches history in its own effect, after this one (as in `RateVisit`).
    const timer = window.setTimeout(() => {
      const url = new URL(window.location.href);
      if (!url.searchParams.has("welcome")) {
        // The page the router kept from before, opened again with Back: it has been shown.
        setShown(false);
        return;
      }
      url.searchParams.delete("welcome");
      window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
    });
    return () => {
      window.clearTimeout(timer);
    };
  }, [show]);

  if (!shown) return null;
  return (
    <Card
      className="flex items-start gap-3 p-5"
      role="status"
      data-testid="join-welcome"
      data-rise={5}
    >
      <Icon icon={PartyPopper} className="text-gold-deep mt-1 shrink-0" />
      <div className="flex flex-col gap-1">
        <p className="text-h2">Welcome to {shopName}</p>
        <p className="text-body text-ink-2">
          You&rsquo;re a member now. Collect gold on every visit and it builds towards rewards.
        </p>
      </div>
    </Card>
  );
}
