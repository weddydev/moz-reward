import { Lock } from "lucide-react";
import { TransitionLink } from "@/components/motion";
import { Icon } from "@/components/ui/Icon";

/**
 * P2-10: a shop page's note when its plan pauses changes (PRODUCT §15: restricted is read-only for edits, while
 * approvals, redemptions and reads keep working). The reason is `planBlockedMessage`, the same words the server
 * action answers with; the action's own `assertPlanAllows` stays the wall.
 */
export function PlanLockNotice({
  reason,
  link = true,
  testId = "plan-lock",
}: {
  reason: string | null;
  /** False on Settings itself, where the plan card is on the page. */
  link?: boolean;
  testId?: string;
}): React.JSX.Element | null {
  if (!reason) return null;
  return (
    <div
      role="note"
      data-testid={testId}
      data-tone="danger"
      className="border-danger bg-warning-tint flex flex-col gap-2 rounded-md border p-4 sm:flex-row sm:items-center sm:justify-between"
    >
      <p className="text-small flex min-w-0 items-start gap-2">
        <Icon icon={Lock} size={16} className="text-danger mt-0.5 shrink-0" />
        <span>{reason}</span>
      </p>
      {link ? (
        <TransitionLink
          href="/dashboard/settings"
          className="hit-44 text-small text-ink font-semibold underline underline-offset-2 sm:shrink-0"
        >
          View plan
        </TransitionLink>
      ) : null}
    </div>
  );
}

/**
 * Disables every native control inside (buttons, inputs, selects, file pickers) while `reason` is set, through a
 * `<fieldset disabled>` that doesn't change the layout (`display: contents`). Children render as they are otherwise.
 */
export function PlanLock({
  reason,
  children,
}: {
  reason: string | null;
  children: React.ReactNode;
}): React.JSX.Element {
  if (!reason) return <>{children}</>;
  return (
    <fieldset disabled data-plan-locked="" className="contents">
      {children}
    </fieldset>
  );
}
