"use client";

import { RotateCw, WifiOff } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { OfflineMemberCard } from "./MemberQrCard";
import { OfflineWallet } from "./OfflineWallet";

/** The offline shell's content (P1-14; P5-02 the Wallet): what happened, the card, the Wallet, and a way back. */
export function OfflineView(): React.JSX.Element {
  return (
    <>
      <div className="flex flex-col items-center gap-2 text-center">
        <Icon icon={WifiOff} className="text-gold-deep" />
        <h1 className="text-h1">You&rsquo;re offline</h1>
        <p className="text-body text-ink-2">
          Your member card still works at the counter. What this phone saved is below; the rest
          comes back when you&rsquo;re online.
        </p>
      </div>
      <OfflineMemberCard />
      <OfflineWallet />
      <Button
        variant="orbit"
        onClick={() => {
          window.location.reload();
        }}
      >
        <Icon icon={RotateCw} /> Try again
      </Button>
    </>
  );
}
