"use client";

import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { withNetworkGuard } from "@/features/auth/network";
import { useHydrated } from "@/lib/use-hydrated";
import { requestMyDataExportAction } from "./actions";

/**
 * Privacy and data → "Download my data" (P5-01 plan §3; PRODUCT §17). One open export at a time: while one is being
 * made the card says so with the day it was asked for (asking again answers with that one, never a second job). A
 * ready copy shows Me's download notice above this card, whose own button then asks for a new one, by that name. The
 * refusals (3 in 30 days, a deletion under way) come from the service and are shown as they are. The copy arrives by
 * email and on Me, for `fileDays` days.
 */
export function ExportCard({
  pendingSince,
  ready,
  fileDays,
}: {
  /** Already formatted (UK date) when a copy is being made, else null. */
  pendingSince: string | null;
  /** A copy is ready: the notice above has the "Download my data" button. */
  ready: boolean;
  fileDays: number;
}): React.JSX.Element {
  const router = useRouter();
  const hydrated = useHydrated();
  const busy = useRef(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function ask(): Promise<void> {
    if (busy.current) return;
    busy.current = true;
    setSending(true);
    setError(null);
    const res = await withNetworkGuard(() => requestMyDataExportAction({}));
    busy.current = false;
    setSending(false);
    if (!res.ok) {
      setError(res.message);
      return;
    }
    if (!res.value.ok) {
      setError(res.value.error.message);
      return;
    }
    router.refresh(); // the pending state comes from the server, with its date
  }

  return (
    <Card className="flex flex-col gap-3 p-5 sm:p-6" data-testid="privacy-export">
      <h2 className="text-h3">Download my data</h2>
      <p className="text-body text-ink-2">
        A copy of everything Moz Rewards holds about you, as a zip file (JSON and CSV). We email you
        a link when it&apos;s ready, and it shows on Me. The link works for {fileDays} days.
      </p>
      {pendingSince ? (
        <p className="text-body font-semibold" role="status" data-testid="privacy-export-pending">
          We&apos;re preparing your copy (asked for on {pendingSince}). We&apos;ll email you when
          it&apos;s ready.
        </p>
      ) : (
        <div>
          <Button
            variant="orbit"
            loading={sending}
            disabled={!hydrated}
            onClick={() => void ask()}
            data-testid="privacy-export-ask"
          >
            {ready ? "Ask for a new copy" : "Download my data"}
          </Button>
        </div>
      )}
      <p role="alert" className="text-danger text-small empty:sr-only">
        {error ?? ""}
      </p>
    </Card>
  );
}
