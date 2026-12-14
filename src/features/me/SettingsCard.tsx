import { BellRing } from "lucide-react";
import { Card } from "@/components/ui/Card";
import { PreferenceToggles } from "@/features/preferences/PreferenceToggles";
import { MenuRow } from "./MenuRow";

/**
 * Me's Settings (fix-qa-1212 Customer 5; P5-01): the row to notification settings (this device's push and sounds,
 * the kinds of offers and each shop's consent and mute), then this device's display choices (animations, sounds),
 * which are saved on the device and, signed in, to the account.
 */
export function SettingsCard(): React.JSX.Element {
  return (
    <Card className="flex flex-col gap-3 p-5 sm:p-6" data-testid="me-settings">
      <h2 className="text-h3">Settings</h2>
      <MenuRow
        href="/notifications/settings"
        icon={BellRing}
        title="Notifications and offers"
        detail="Push, sounds and the offers each shop sends you"
      />
      <div className="border-line border-t pt-4">
        <PreferenceToggles />
      </div>
    </Card>
  );
}
