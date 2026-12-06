import { ChevronLeft } from "lucide-react";
import { TransitionLink } from "@/components/motion/TransitionLink";
import { Icon } from "@/components/ui/Icon";
import { NotificationSettings } from "@/features/notifications/NotificationSettings";
import { PushDeviceCard } from "@/features/notifications/PushDeviceCard";
import { INBOX_PATH } from "@/lib/notification-inbox";
import { requireCustomer } from "@/server/authz";
import { gateCustomerRoute } from "@/server/portal/gate";
import { listOwnNotificationShops } from "@/server/repos/memberships";
import { readOwnCategoryPreferences } from "@/server/repos/notification-preferences";
import type { Metadata } from "next";

export const metadata: Metadata = { title: "Notification settings" };

/**
 * Notification settings (P3-07; PRODUCT §9): this device's push (the browser's permission as it is), the kinds of offers,
 * each shop's consent and mute, and sounds. The caller's own rows only.
 */
export default async function NotificationSettingsPage(): Promise<React.JSX.Element> {
  const principal = await gateCustomerRoute("/notifications/settings");
  const scope = await requireCustomer(principal);
  const [categories, shops] = await Promise.all([
    readOwnCategoryPreferences(scope),
    listOwnNotificationShops(scope),
  ]);
  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col gap-5 px-4 pt-6 pb-10 lg:pt-10">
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
      <PushDeviceCard />
      <NotificationSettings categories={categories} shops={shops} />
    </div>
  );
}
