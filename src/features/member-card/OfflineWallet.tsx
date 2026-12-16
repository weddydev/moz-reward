"use client";

import { useEffect, useState } from "react";
import { Card } from "@/components/ui/Card";
import { ProgressBar } from "@/components/ui/ProgressBar";
import { AVAILABILITY_TEXT, totalText } from "@/features/wallet/view";
import { formatDateTime } from "@/lib/format-date";
import type { WalletSnapshot } from "@/lib/wallet-snapshot";
import { offlineWallet } from "./card-cache";

/**
 * The Wallet as it was when the phone last saw it (P5-02, PRODUCT §18): read only, with its time, never as if it were
 * live. Nothing kept (or not this card's owner's) shows nothing: the member card above says what to do.
 */
export function OfflineWallet(): React.JSX.Element | null {
  const [kept, setKept] = useState<{ wallet: WalletSnapshot; receivedAt: number } | null>(null);
  useEffect(() => {
    let live = true;
    void offlineWallet().then((k) => {
      if (live) setKept(k);
    });
    return () => {
      live = false;
    };
  }, []);
  if (!kept || kept.wallet.shops.length === 0) return null;
  const { shops, totals } = kept.wallet;
  const more = totals.shops - shops.length;
  return (
    <section
      aria-labelledby="offline-wallet"
      className="flex w-full flex-col gap-3"
      data-testid="offline-wallet"
    >
      <div className="flex flex-col gap-1">
        <h2 id="offline-wallet" className="text-h2">
          Your wallet
        </h2>
        <p className="text-small text-ink-2" data-testid="offline-wallet-asof">
          As of {formatDateTime(new Date(kept.receivedAt))}. {totals.gold.toLocaleString("en-GB")}{" "}
          {totalText(totals.shops)}.
        </p>
      </div>
      <ul className="flex flex-col gap-3">
        {shops.map((shop, i) => (
          // Two shops may share a name; the snapshot holds no ids and never reorders.
          <li key={`${String(i)}-${shop.name}`}>
            <Card className="flex flex-col gap-2 p-4">
              <p className="text-body font-semibold wrap-anywhere">{shop.name}</p>
              <ProgressBar value={shop.progress} label={`Progress at ${shop.name}`} />
              <p className="text-small text-ink-2">
                {shop.availability === "live" ? shop.line : AVAILABILITY_TEXT[shop.availability]}
              </p>
            </Card>
          </li>
        ))}
      </ul>
      {more > 0 ? (
        <p className="text-small text-ink-2">
          And {more.toLocaleString("en-GB")} more when you&rsquo;re online.
        </p>
      ) : null}
    </section>
  );
}
