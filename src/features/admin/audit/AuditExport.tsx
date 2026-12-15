"use client";

import { useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { StepUpDialog } from "../StepUpDialog";
import { stepUpForAuditExportAction } from "./actions";
import { EXPORT_LIMITS_TEXT } from "./view";

/**
 * "Export CSV" (P2-15 plan §3, §10): a fresh code for exactly these filters (the step-up action binds the grant to
 * them), then a same-origin form POST of the same filters to the export route, which streams the file as a download.
 * No filter value is typed here: they come from the page's URL.
 */
export function AuditExport({
  params,
  tooLong,
}: {
  /** The page's filters as URL parameters (canonical keys only). */
  params: readonly (readonly [string, string])[];
  /** Over 92 days: the button is off and says why. */
  tooLong: boolean;
}): React.JSX.Element {
  const [open, setOpen] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const query = new URLSearchParams(params.map(([k, v]) => [k, v])).toString();
  return (
    <div className="flex flex-col gap-2 sm:items-end">
      <Button
        type="button"
        variant="orbit"
        size={46}
        disabled={tooLong}
        data-testid="audit-export"
        onClick={() => {
          setOpen(true);
        }}
      >
        Export CSV
      </Button>
      <p className="text-small text-ink-2 sm:text-right" data-testid="audit-export-limits">
        {EXPORT_LIMITS_TEXT}
      </p>
      <form ref={form} method="post" action="/api/admin/audit/export" hidden>
        {params.map(([k, v]) => (
          <input key={k} type="hidden" name={k} value={v} />
        ))}
      </form>
      <StepUpDialog
        open={open}
        description="Exporting the audit log needs a fresh check. Enter the code from your authenticator app, or use a passkey."
        confirm="Confirm and export"
        testId="audit-export-step-up"
        verify={(proof) => stepUpForAuditExportAction({ ...proof, query })}
        onClose={() => {
          setOpen(false);
        }}
        onConfirmed={() => {
          setOpen(false);
          form.current?.submit();
          return Promise.resolve();
        }}
      />
    </div>
  );
}
