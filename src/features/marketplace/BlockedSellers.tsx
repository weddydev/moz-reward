"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { unblockSellerAction } from "./actions";

export type BlockedSellerItem = {
  sellerCode: string;
  name: string;
  /** Already formatted (UK date). */
  blockedOn: string;
};

/**
 * Me's "Blocked sellers" (P4-01 step E, PRODUCT §13): the sellers this customer blocked from a listing or a profile,
 * each with Unblock. Blocking hides their listings from the customer and stops either side revealing the other's
 * number; unblocking brings the listings back. Shown while the Market is on; only first name + initial and the date.
 */
export function BlockedSellers({ blocks }: { blocks: BlockedSellerItem[] }): React.JSX.Element {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [gone, setGone] = useState<ReadonlySet<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [said, setSaid] = useState("");
  const shown = blocks.filter((b) => !gone.has(b.sellerCode));

  async function unblock(b: BlockedSellerItem): Promise<void> {
    setBusy(b.sellerCode);
    setError(null);
    const res = await unblockSellerAction({ sellerCode: b.sellerCode });
    setBusy(null);
    if (!res.ok) {
      setError(res.error.message);
      return;
    }
    setGone((prev) => new Set(prev).add(b.sellerCode));
    setSaid(`${b.name} is unblocked. Their listings show in the Market again.`);
    router.refresh();
  }

  return (
    <Card className="flex flex-col gap-3 p-5 sm:p-6" data-testid="me-blocked-sellers">
      <h2 className="text-h3">Blocked sellers</h2>
      <p className="text-body text-ink-2">
        You don&apos;t see their listings, and neither of you can reveal the other&apos;s number.
      </p>
      {shown.length === 0 ? (
        <p className="text-body" data-testid="me-blocked-none">
          You haven&apos;t blocked anyone.
        </p>
      ) : (
        <ul className="divide-line flex flex-col divide-y">
          {shown.map((b) => (
            <li
              key={b.sellerCode}
              className="flex min-h-14 items-center justify-between gap-3 py-2"
              data-testid="me-blocked-seller"
            >
              <span className="flex min-w-0 flex-col">
                <span className="text-body font-semibold [overflow-wrap:anywhere]">{b.name}</span>
                <span className="text-small text-ink-2">Blocked {b.blockedOn}</span>
              </span>
              <Button
                variant="orbit"
                loading={busy === b.sellerCode}
                celebrate={false}
                onClick={() => unblock(b)}
                aria-label={`Unblock ${b.name}`}
                data-testid="me-unblock"
              >
                Unblock
              </Button>
            </li>
          ))}
        </ul>
      )}
      {/* A live region from the start (so it is announced). */}
      <p className={said ? "text-small text-ink-2" : "sr-only"} role="status">
        {said}
      </p>
      {error ? (
        <p role="alert" className="text-small text-danger" data-testid="me-blocked-error">
          {error}
        </p>
      ) : null}
    </Card>
  );
}
