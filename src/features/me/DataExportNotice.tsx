"use client";

import { useEffect, useRef, useState } from "react";
import { buttonClasses } from "@/components/ui/button-classes";
import { Card } from "@/components/ui/Card";

/** How long before a second press may fetch the file again (each press counts one of the 5 downloads). */
const AGAIN_MS = 5_000;

/**
 * Me's notice when a copy of the customer's data is ready (P2-13 plan §5 [10], PRODUCT §17): until when, how many
 * downloads are left, and a Download button. A plain form POST to `/api/me/data-export` (Origin-checked; the
 * answer is the zip, so the page stays, or a 303 back to `/me?data=<reason>`); a double tap counts once.
 */
export function DataExportNotice({
  requestId,
  availableUntil,
  downloadsLeft,
}: {
  requestId: string;
  /** Already formatted (UK time). */
  availableUntil: string;
  downloadsLeft: number;
}): React.JSX.Element {
  const sent = useRef(false);
  const again = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [pending, setPending] = useState(false);
  useEffect(
    () => () => {
      clearTimeout(again.current);
    },
    [],
  );

  return (
    <Card className="flex flex-col gap-3 p-5 sm:p-6" data-testid="me-export-notice">
      <h2 className="text-h3">Your data is ready</h2>
      <p className="text-body">
        Download a copy of the data Moz Rewards holds about you, as a zip file, until{" "}
        <span className="font-semibold">{availableUntil}</span>.{" "}
        {downloadsLeft === 1 ? "1 download left." : `${String(downloadsLeft)} downloads left.`}
      </p>
      <form
        method="post"
        action="/api/me/data-export"
        className="flex flex-col gap-2"
        onSubmit={(e) => {
          if (sent.current) {
            e.preventDefault();
            return;
          }
          sent.current = true;
          setPending(true);
          again.current = setTimeout(() => {
            sent.current = false;
            setPending(false);
          }, AGAIN_MS);
        }}
      >
        <input type="hidden" name="requestId" value={requestId} />
        <div>
          <button
            type="submit"
            className={buttonClasses({ variant: "molten" })}
            aria-disabled={pending}
            data-testid="me-export-download"
          >
            {pending ? "Starting your download…" : "Download my data"}
          </button>
        </div>
        {/* A live region from the start (so it is announced), out of sight until it has something to say. */}
        <p className={pending ? "text-ink-2 text-sm" : "sr-only"} role="status">
          {pending ? "Your download should start in a moment." : ""}
        </p>
      </form>
    </Card>
  );
}
