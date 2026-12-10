import { Gamepad2 } from "lucide-react";
import { TransitionLink } from "@/components/motion/TransitionLink";
import { buttonClasses } from "@/components/ui/button-classes";
import { Card } from "@/components/ui/Card";
import { Icon } from "@/components/ui/Icon";
import { Ingot } from "@/components/ui/Ingot";
import { cx } from "@/lib/cx";

/**
 * The Wallet's daily game card (C-63 from P1-07; DESIGN §15 screen 3): Stack the Gold with Play, opening `/game`.
 * Mobile: below the summary strip; desktop: in the right column between rewards and activity (the page places
 * it). The copy promises nothing the game doesn't give: rewards arrive per shop with P4-07.
 */
export function GameCard({ className }: { className?: string }): React.JSX.Element {
  return (
    <Card
      className={cx("relative flex items-center gap-4 overflow-hidden p-5", className)}
      data-testid="wallet-game-card"
    >
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <h2 className="text-h3 flex items-center gap-2">
          <Icon icon={Gamepad2} className="text-gold-deep" />
          Stack the Gold
        </h2>
        <p className="text-small text-ink-2">
          A quick game of timing: stack the gold bars as high as you can.
        </p>
        <TransitionLink
          href="/game"
          direction="forward"
          className={buttonClasses({ variant: "molten", size: 46, className: "self-start" })}
          data-testid="wallet-game-play"
        >
          Play
        </TransitionLink>
      </div>
      {/* The ingot fills its box (`w-full`), so the box sets its size. */}
      <div className="w-24 shrink-0" aria-hidden="true">
        <Ingot gold={1} size={1} decorative />
      </div>
    </Card>
  );
}
