"use client";

import { Flag } from "lucide-react";
import { useState } from "react";
import { Icon } from "@/components/ui/Icon";
import { ReportSheet, type ReportTarget } from "./ReportSheet";
import { reportSheetTitle } from "./view";

/**
 * "Report this offer" / "Report this feedback" (P4-04 plan §5): a quiet text button that opens the report sheet. The
 * listing and seller entries live in `SellerActions` beside Block.
 */
export function ReportButton({ target }: { target: ReportTarget }): React.JSX.Element {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        className="text-small text-ink-2 hover:text-ink hit-44 inline-flex items-center gap-1.5 self-start font-semibold underline"
        onClick={() => {
          setOpen(true);
        }}
        data-testid="report-open"
      >
        <Icon icon={Flag} size={16} /> {reportSheetTitle(target.kind)}
      </button>
      <ReportSheet
        target={target}
        open={open}
        onClose={() => {
          setOpen(false);
        }}
      />
    </>
  );
}
