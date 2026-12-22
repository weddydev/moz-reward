import { Crown, Share, SquarePlus } from "lucide-react";
import { Icon } from "@/components/ui/Icon";
import "./install.css";

function Step({
  n,
  picture,
  children,
}: {
  n: number;
  picture: React.ReactNode;
  children: React.ReactNode;
}): React.JSX.Element {
  return (
    <li
      className="install-step flex items-center gap-4"
      style={{ "--step": n } as React.CSSProperties}
    >
      <span
        aria-hidden="true"
        className="bg-champagne text-gold-deep grid size-14 shrink-0 place-items-center rounded-md"
      >
        {picture}
      </span>
      <span className="min-w-0 flex-1">{children}</span>
    </li>
  );
}

/**
 * The guide's steps, animated as in the sheet. The install pages (DI-06) show the first three inline, below their
 * button, with their own app name left out (the last step names the customer app).
 */
export function IosSteps({
  testId,
  open = true,
  className,
}: {
  testId: string;
  /** The fourth step ("Open Moz Rewards from your home screen"). */
  open?: boolean;
  className?: string;
}): React.JSX.Element {
  return (
    <ol className={className ?? "text-body flex flex-col gap-4"} data-testid={testId}>
      <Step n={0} picture={<Icon icon={Share} size={24} className="install-share" />}>
        Tap <strong>Share</strong> in Safari&apos;s toolbar. Can&apos;t see it? Tap{" "}
        <strong>•••</strong> first.
      </Step>
      <Step n={1} picture={<Icon icon={SquarePlus} size={24} className="install-add" />}>
        Scroll down and tap <strong>Add to Home Screen</strong>.
      </Step>
      <Step
        n={2}
        picture={
          <span className="install-switch">
            <span className="install-switch-on" />
            <span className="install-switch-knob" />
          </span>
        }
      >
        Keep <strong>Open as Web App</strong> on if you see it, then tap <strong>Add</strong>.
      </Step>
      {open ? (
        <Step n={3} picture={<Icon icon={Crown} size={24} className="install-icon" />}>
          Open <strong>Moz Rewards</strong> from your home screen.
        </Step>
      ) : null}
    </ol>
  );
}
