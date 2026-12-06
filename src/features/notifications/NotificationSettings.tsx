"use client";

import { useRef, useState } from "react";
import { Card } from "@/components/ui/Card";
import { Switch } from "@/components/ui/Switch";
import { withNetworkGuard } from "@/features/auth/network";
import { setShopMutedAction } from "@/features/shop/actions";
import { marketingConsentParts } from "@/lib/marketing-consent";
import {
  categoryConsentParts,
  MARKETING_CATEGORIES,
  type MarketingCategory,
} from "@/lib/notification-preferences";
import { useSoundPreference } from "@/lib/preferences";
import { setNotificationCategoryAction, setShopMarketingAction } from "./actions";

type ActionReply = { ok: true } | { ok: false; error: { message: string } };

/**
 * One switch saved at once: it flips immediately and goes back with the server's message if the save is refused (or
 * the network fails). A later press owns the switch, so an older answer can't undo it.
 */
function SavedSwitch({
  initial,
  save,
  label,
  description,
  testId,
}: {
  initial: boolean;
  save: (next: boolean) => Promise<ActionReply>;
  label: string;
  description: string;
  testId: string;
}): React.JSX.Element {
  const [on, setOn] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const seq = useRef(0);
  async function toggle(next: boolean): Promise<void> {
    const mine = ++seq.current;
    setOn(next);
    setError(null);
    const res = await withNetworkGuard(() => save(next));
    if (mine !== seq.current) return;
    const message = !res.ok ? res.message : !res.value.ok ? res.value.error.message : null;
    if (message) {
      setOn(!next);
      setError(message);
    }
  }
  return (
    <div className="flex flex-col gap-1" data-testid={testId}>
      <Switch
        checked={on}
        onCheckedChange={(next) => void toggle(next)}
        label={label}
        description={description}
      />
      {error ? (
        <p role="alert" className="text-small text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}

export type SettingsShop = {
  shopId: string;
  name: string;
  marketingOptIn: boolean;
  muted: boolean;
};

/**
 * The notification settings (P3-07; PRODUCT §9, COMPLIANCE §3): the kinds of offers (global categories), each shop's
 * "offers and news" consent and mute. Sounds are `InAppSettings`, beside this device's push (P3-C close D3). Category and opt-in changes are consent changes, recorded with the
 * wording each switch shows (`recordConsentChange`, MUST 15); every sender checks them at send time.
 */
export function NotificationSettings({
  categories,
  shops,
}: {
  categories: Record<MarketingCategory, boolean>;
  shops: readonly SettingsShop[];
}): React.JSX.Element {
  return (
    <>
      <Card className="flex flex-col gap-4 p-5" data-testid="notification-categories">
        <div className="flex flex-col gap-1">
          <h2 className="text-h3">Kinds of offers</h2>
          <p className="text-small text-ink-2">
            For shops you&rsquo;ve said yes to. Updates about your points, rewards and account
            always arrive.
          </p>
        </div>
        {MARKETING_CATEGORIES.map((category) => {
          const { label, details } = categoryConsentParts(category);
          return (
            <SavedSwitch
              key={category}
              initial={categories[category]}
              label={label}
              description={details}
              testId={`category-${category}`}
              save={(enabled) => setNotificationCategoryAction({ category, enabled })}
            />
          );
        })}
      </Card>
      <Card className="flex flex-col gap-4 p-5" data-testid="notification-shops">
        <div className="flex flex-col gap-1">
          <h2 className="text-h3">Your shops</h2>
          <p className="text-small text-ink-2">
            Muting a shop stops its offers and its phone notifications. Updates about your points
            still show in your inbox.
          </p>
        </div>
        {shops.length === 0 ? (
          <p className="text-body text-ink-2">Join a shop and its settings will show here.</p>
        ) : (
          <ul className="flex flex-col" aria-label="Your shops">
            {shops.map((shop) => {
              const consent = marketingConsentParts(shop.name);
              return (
                <li
                  key={shop.shopId}
                  className="border-line flex flex-col gap-3 border-b py-4 first:pt-0 last:border-b-0 last:pb-0"
                  data-testid="notification-shop"
                >
                  <h3 className="text-body font-semibold">{shop.name}</h3>
                  <SavedSwitch
                    initial={shop.marketingOptIn}
                    label={consent.question}
                    description={consent.details}
                    testId="shop-marketing"
                    save={(optedIn) => setShopMarketingAction({ shopId: shop.shopId, optedIn })}
                  />
                  <SavedSwitch
                    initial={shop.muted}
                    label="Mute notifications"
                    description={`No messages from ${shop.name} until you turn this off.`}
                    testId="shop-muted"
                    save={(muted) => setShopMutedAction({ shopId: shop.shopId, muted })}
                  />
                </li>
              );
            })}
          </ul>
        )}
      </Card>
    </>
  );
}

/** "In the app": sounds (this device's own setting), shown with the push card (P3-C close D3). */
export function InAppSettings(): React.JSX.Element {
  const sound = useSoundPreference();
  return (
    <Card className="flex flex-col gap-4 p-5" data-testid="notification-in-app">
      <h2 className="text-h3">In the app</h2>
      <Switch
        label="Sounds"
        description="Soft chimes when gold arrives. Notifications on your phone use its own sound."
        checked={sound.on}
        onCheckedChange={sound.setOn}
      />
    </Card>
  );
}
