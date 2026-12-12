"use client";

import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { TextField } from "@/components/ui/TextField";
import {
  SOCIAL_LABEL,
  SOCIAL_LINK_MAX,
  SOCIAL_NETWORKS,
  type SocialNetwork,
} from "@/lib/social-links";
import { saveSocialLinksAction } from "./actions";
import { SettingsCard } from "./SettingsCard";
import { useSettingsSave } from "./use-settings-save";

export type SocialView = Record<SocialNetwork, string>;

const PLACEHOLDER: Record<SocialNetwork, string> = {
  instagram: "@brewandbloom",
  facebook: "facebook.com/brewandbloom",
  tiktok: "@brewandbloom",
  whatsapp: "07700 900123",
  x: "@brewandbloom",
  website: "https://brewandbloom.co.uk",
};

const INPUT_MODE: Partial<Record<SocialNetwork, "tel" | "url">> = {
  whatsapp: "tel",
  facebook: "url",
  website: "url",
};

/**
 * fix-qa-1212 Visitor 3: the shop's social links (Instagram, Facebook, TikTok, WhatsApp, X, website), shown as icons
 * on the shop's page. Each field takes a link or a handle; the server stores the network's own https link.
 */
export function SocialCard({
  shopId,
  initial,
}: {
  shopId: string;
  initial: SocialView;
}): React.JSX.Element {
  const [form, setForm] = useState(initial);
  const { busy, errors, attempt, clearError, signedOut, save } = useSettingsSave();

  return (
    <SettingsCard
      signedOut={signedOut}
      title="Social links"
      description="Shown as icons on your shop page. Leave a box empty to hide that one."
      testId="settings-social"
      footer={
        <Button
          size={46}
          loading={busy}
          resultLabel="Saved"
          onClick={() =>
            save(() => saveSocialLinksAction({ shopId, links: form }), "Social links saved.")
          }
          data-testid="settings-social-save"
        >
          Save links
        </Button>
      }
    >
      <div className="grid gap-4 sm:grid-cols-2">
        {SOCIAL_NETWORKS.map((network) => (
          <TextField
            key={network}
            label={SOCIAL_LABEL[network]}
            name={network}
            placeholder={PLACEHOLDER[network]}
            inputMode={INPUT_MODE[network]}
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            maxLength={SOCIAL_LINK_MAX}
            value={form[network]}
            error={errors[network]}
            errorKey={attempt}
            onChange={(e) => {
              const value = e.target.value;
              setForm((f) => ({ ...f, [network]: value }));
              clearError(network);
            }}
          />
        ))}
      </div>
    </SettingsCard>
  );
}
