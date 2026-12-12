"use client";

import { useRef, useState } from "react";
import { DOWNLOAD_COPY, type DownloadResult, fetchFileDownload } from "@/lib/file-download";

/**
 * A file link that stays in the page (fix-qa-1212 group 1: Admin 1 invoices and credit notes, Customer 4 receipts).
 * A PDF answer (receipts) is saved through `<a download>` with the route's file name.
 * The press fetches the file route (`fetchFileDownload`) instead of navigating to it, so a file that isn't ready is a
 * status line beside the button and one whose job failed for good is an alert, never the API's JSON in a tab. Where
 * the caller may ask for the file again (`retry`: the admin's invoices and credit notes), the alert offers Try again,
 * which asks the same route with `?retry=1`; the server decides whether the file is asked for again (M6).
 */

type Note =
  { kind: "status"; text: string } | { kind: "alert"; text: string; failed: boolean } | null;

function noteOf(result: DownloadResult): Note {
  switch (result.kind) {
    case "saved":
      return null;
    case "preparing":
      return { kind: "status", text: result.message };
    case "failed":
      return { kind: "alert", text: result.message, failed: true };
    case "signed-out":
      return { kind: "alert", text: DOWNLOAD_COPY.signedOut, failed: false };
    case "error":
      return { kind: "alert", text: result.message, failed: false };
  }
}

const withRetry = (href: string): string => `${href}${href.includes("?") ? "&" : "?"}retry=1`;

export function FileDownloadButton({
  href,
  ariaLabel,
  testId,
  retry = false,
  block = false,
  className = "hit-44 text-small inline-flex items-center gap-1 font-semibold underline underline-offset-2",
  children,
}: {
  href: string;
  ariaLabel?: string;
  testId?: string;
  /** The caller may ask for a failed file again (admin invoices and credit notes, receipts). */
  retry?: boolean;
  /** Full width (a sheet's footer button), the messages under it. */
  block?: boolean;
  className?: string;
  children: React.ReactNode;
}): React.JSX.Element {
  // One request at a time: a double tap must not fetch twice. The ref closes the gap before React re-renders.
  const inFlight = useRef(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<Note>(null);

  async function run(target: string): Promise<void> {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    try {
      setNote(noteOf(await fetchFileDownload(target)));
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  return (
    <span
      className={
        block
          ? "flex w-full flex-col items-stretch gap-1"
          : "inline-flex flex-col items-start gap-1"
      }
    >
      <button
        type="button"
        className={className}
        aria-label={ariaLabel}
        aria-busy={busy || undefined}
        data-testid={testId}
        data-href={href}
        onClick={() => void run(href)}
      >
        {children}
      </button>
      {note?.kind === "status" ? (
        <span className="text-small text-ink-2" role="status">
          {note.text}
        </span>
      ) : null}
      {note?.kind === "alert" ? (
        <span className="text-small text-danger flex flex-wrap items-center gap-2">
          <span role="alert">{note.text}</span>
          {note.failed && retry ? (
            <button
              type="button"
              className="hit-44 font-semibold underline underline-offset-2"
              aria-busy={busy || undefined}
              data-testid={testId ? `${testId}-retry` : undefined}
              onClick={() => void run(withRetry(href))}
            >
              Try again
            </button>
          ) : null}
        </span>
      ) : null}
    </span>
  );
}
