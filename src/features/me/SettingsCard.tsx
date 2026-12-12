import { BellRing, ChevronRight } from "lucide-react";
import { TransitionLink } from "@/components/motion/TransitionLink";
import { Card } from "@/components/ui/Card";
import { Icon } from "@/components/ui/Icon";

/**
 * Me's Settings (fix-qa-1212 Customer 5): one row to notification settings (this device's push and sounds, the kinds
 * of offers and each shop's consent and mute). Me's full menu is P5-01.
 */
export function SettingsCard(): React.JSX.Element {
  return (
    <Card className="flex flex-col gap-3 p-5 sm:p-6" data-testid="me-settings">
      <h2 className="text-h3">Settings</h2>
      <TransitionLink
        href="/notifications/settings"
        direction="forward"
        className="hover:text-ink flex min-h-14 items-center gap-3 py-2"
      >
        <Icon icon={BellRing} size={20} className="text-ink-2 shrink-0" />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="text-body font-semibold">Notifications and offers</span>
          <span className="text-small text-ink-2">
            Push, sounds and the offers each shop sends you
          </span>
        </span>
        <Icon icon={ChevronRight} size={18} className="text-ink-2 shrink-0" />
      </TransitionLink>
    </Card>
  );
}
