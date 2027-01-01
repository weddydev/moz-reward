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
import { useHydrated } from "@/lib/use-hydrated";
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
  // What the boxes held when they were last the shop's: only a changed one is sent, so a link an admin took off since
  // this page opened isn't put back (P5-14).
  const [base, setBase] = useState(initial);
  const { busy, errors, attempt, clearError, signedOut, save } = useSettingsSave();
  // KI-137: the fields are React state; a link typed before hydration would be wiped (CI 49018024573, WebKit).
  const hydrated = useHydrated();

  const saveChanges = async () => {
    const sent = form;
    const changed = SOCIAL_NETWORKS.filter((n) => sent[n] !== base[n]);
    const links = Object.fromEntries(changed.map((n) => [n, sent[n]]));
    const res = await save(() => saveSocialLinksAction({ shopId, links }), "Social links saved.");
    if (!res) return false;
    const now = { ...sent };
    for (const n of SOCIAL_NETWORKS) if (!changed.includes(n)) now[n] = res.links[n] ?? "";
    setBase(now);
    // A box typed in meanwhile keeps its words.
    setForm((f) => {
      const next = { ...f };
      for (const n of SOCIAL_NETWORKS) if (f[n] === sent[n]) next[n] = now[n];
      return next;
    });
    return res;
  };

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
          disabled={!hydrated}
          resultLabel="Saved"
          onClick={saveChanges}
          data-testid="settings-social-save"
        >
          Save links
        </Button>
      }
    >
      <fieldset
        disabled={!hydrated}
        data-hydrating={hydrated ? undefined : ""}
        data-social-form
        className="contents"
      >
        {/* One link a row: side by side cut the example addresses at every width but a phone's. */}
        <div className="grid gap-4">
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
      </fieldset>
    </SettingsCard>
  );
}
