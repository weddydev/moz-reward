import { ChevronLeft } from "lucide-react";
import { TransitionLink } from "@/components/motion/TransitionLink";
import { Icon } from "@/components/ui/Icon";
import { InAppSettings, NotificationSettings } from "@/features/notifications/NotificationSettings";
import { PushDeviceCard } from "@/features/notifications/PushDeviceCard";
import { INBOX_PATH } from "@/lib/notification-inbox";
import { requireCustomer } from "@/server/authz";
import { gateCustomerRoute } from "@/server/portal/gate";
import { listOwnNotificationShops } from "@/server/repos/memberships";
import { readOwnCategoryPreferences } from "@/server/repos/notification-preferences";
import type { Metadata } from "next";

export const metadata: Metadata = { title: "Notification settings" };

/**
 * Notification settings (P3-07; PRODUCT §9): this device's push (the browser's permission as it is) and sounds, then the
 * kinds of offers and each shop's consent and mute. The caller's own rows only. One column on phones; from 1024px the
 * device settings and the offer settings side by side, in the same order as on a phone (P3-C close D3).
 */
export default async function NotificationSettingsPage(): Promise<React.JSX.Element> {
  const principal = await gateCustomerRoute("/notifications/settings");
  const scope = await requireCustomer(principal);
  const [categories, shops] = await Promise.all([
    readOwnCategoryPreferences(scope),
    listOwnNotificationShops(scope),
  ]);
  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col gap-5 px-4 pt-6 pb-10 lg:max-w-5xl lg:px-8 lg:pt-10">
      <TransitionLink
        href={INBOX_PATH}
        direction="back"
        className="hit-44 text-small text-ink-2 inline-flex items-center gap-1 self-start font-semibold"
      >
        <Icon icon={ChevronLeft} size={18} /> Notifications
      </TransitionLink>
      <div className="flex flex-col gap-1">
        <h1 className="text-h1">Notification settings</h1>
        <p className="text-body text-ink-2">Choose what reaches you, and where.</p>
      </div>
      <div
        className="grid gap-5 lg:grid-cols-2 lg:items-start"
        data-testid="notification-settings-grid"
      >
        <div className="flex min-w-0 flex-col gap-5">
          <PushDeviceCard />
          <InAppSettings />
        </div>
        <div className="flex min-w-0 flex-col gap-5">
          <NotificationSettings categories={categories} shops={shops} />
        </div>
      </div>
    </div>
  );
}
