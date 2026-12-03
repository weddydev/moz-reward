"use client";

import { CheckCircle2 } from "lucide-react";
import { Icon } from "@/components/ui/Icon";

/**
 * The `/join` answer (P2-08): received, or already received from this email in the last 24 hours. Focused as it
 * mounts (after the commit), so screen readers and keyboards land on the answer.
 */
export function JoinResult({
  status,
  email,
}: {
  status: "received" | "already_received";
  email: string;
}): React.JSX.Element {
  return (
    <div
      id="join-result"
      ref={(el) => {
        el?.focus();
      }}
      tabIndex={-1}
      role="status"
      className="flex flex-col items-start gap-3 outline-none"
      data-testid={`join-${status === "received" ? "received" : "already"}`}
    >
      <Icon icon={CheckCircle2} size={32} className="text-success" />
      {status === "received" ? (
        <>
          <h2 className="text-h2">Application received</h2>
          <p className="text-body">
            Thanks! We&apos;ve emailed a confirmation to{" "}
            <span className="font-semibold wrap-anywhere">{email}</span>. We&apos;ll review your
            application and email you as soon as we&apos;ve decided.
          </p>
        </>
      ) : (
        <>
          <h2 className="text-h2">We already have your application</h2>
          <p className="text-body">
            We received an application from{" "}
            <span className="font-semibold wrap-anywhere">{email}</span> in the last 24 hours, so
            there&apos;s no need to send another. We&apos;ll email you as soon as we&apos;ve
            reviewed it. If something needs changing, just reply to our confirmation email.
          </p>
        </>
      )}
    </div>
  );
}
