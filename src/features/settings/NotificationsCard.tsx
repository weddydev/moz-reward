"use client";

import { useState } from "react";
import { Badge, type BadgeTone } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Switch } from "@/components/ui/Switch";
import { useSoundPreference } from "@/lib/preferences";
import { useHydrated } from "@/lib/use-hydrated";
import { saveNotificationsAction } from "./actions";
import { SettingsCard } from "./SettingsCard";
import { useSettingsSave } from "./use-settings-save";

export type NotificationsView = {
  notifyRequests: boolean;
  notifyOwnerApprovals: boolean;
  notifyFeedback: boolean;
  weeklyEmail: boolean;
};

const SWITCHES: ReadonlyArray<{
  key: keyof NotificationsView;
  label: string;
  description: string;
}> = [
  {
    key: "notifyRequests",
    label: "New points requests",
    description: "When a customer asks for points.",
  },
  {
    key: "notifyOwnerApprovals",
    label: "Requests waiting for you",
    description: "When a request is over your team's limit and needs the owner.",
  },
  { key: "notifyFeedback", label: "New feedback", description: "When a customer leaves feedback." },
  {
    key: "weeklyEmail",
    label: "Weekly email",
    description: "A summary of your week, every Monday morning.",
  },
];

/** Notification preferences and the weekly email (PRODUCT §14): one save for the four switches. */
export function NotificationsCard({
  shopId,
  initial,
}: {
  shopId: string;
  initial: NotificationsView;
}): React.JSX.Element {
  const [prefs, setPrefs] = useState(initial);
  const { busy, save } = useSettingsSave();
  return (
    <SettingsCard
      title="Notifications"
      description="What we tell you about, and how often."
      testId="settings-notifications"
      footer={
        <Button
          size={46}
          loading={busy}
          resultLabel="Saved"
          onClick={() =>
            save(() => saveNotificationsAction({ shopId, ...prefs }), "Notifications saved.")
          }
          data-testid="settings-notifications-save"
        >
          Save notifications
        </Button>
      }
    >
      <div className="flex flex-col gap-3">
        {SWITCHES.map((s) => (
          <Switch
            key={s.key}
            label={s.label}
            description={s.description}
            checked={prefs[s.key]}
            onCheckedChange={(on) => {
              setPrefs((p) => ({ ...p, [s.key]: on }));
            }}
          />
        ))}
      </div>
    </SettingsCard>
  );
}

/**
 * Sounds on this device (DESIGN §9): a per-device preference that saves as soon as it changes, so it sits apart
 * from the shop's settings. Inert until hydrated, so a tap is never applied to the wrong value.
 */
export function DeviceCard(): React.JSX.Element {
  const hydrated = useHydrated();
  const { on, setOn } = useSoundPreference();
  return (
    <SettingsCard
      title="This device"
      description="Only changes this browser."
      testId="settings-device"
    >
      {/* data-hydrating: the E2E axe guard waits until React owns the switch (CI 43823399382). */}
      <div inert={!hydrated} data-hydrating={hydrated ? undefined : ""}>
        <Switch
          label="Sounds"
          description="A soft chime when a request arrives."
          checked={on}
          onCheckedChange={setOn}
        />
      </div>
    </SettingsCard>
  );
}

const PLAN_STATUS: Readonly<Record<string, { label: string; tone: BadgeTone; detail: string }>> = {
  pending: {
    label: "Awaiting activation",
    tone: "warning",
    detail: "We'll switch your plan on once your application is approved.",
  },
  active: { label: "Active", tone: "open", detail: "Everything is switched on." },
  expiring: {
    label: "Renewal due",
    tone: "warning",
    detail: "Your plan ends within 14 days. Renew to keep everything running.",
  },
  grace: {
    label: "Payment overdue",
    tone: "warning",
    detail: "Your plan has ended. Everything still works for 7 days; renew before then.",
  },
  restricted: {
    label: "Restricted",
    tone: "closed",
    detail:
      "You can't send new offers or announcements until you renew. You can still approve requests, and customers keep their gold.",
  },
  suspended: {
    label: "Suspended",
    tone: "closed",
    detail: "Contact Moz Rewards support to find out more.",
  },
  closed: {
    label: "Closed",
    tone: "closed",
    detail: "This shop is closed. Customers can redeem rewards for 30 days.",
  },
};

/** Plan status, read-only (PRODUCT §14). P2-10 adds the plan type and renewal date (DECISIONS 1 Dec). */
export function PlanCard({ status }: { status: string }): React.JSX.Element {
  const s = PLAN_STATUS[status] ?? { label: status, tone: "neutral" as const, detail: "" };
  return (
    <SettingsCard title="Plan" testId="settings-plan">
      <div className="flex flex-col gap-2">
        <div>
          <Badge tone={s.tone} data-testid="settings-plan-status">
            {s.label}
          </Badge>
        </div>
        {s.detail ? <p className="text-body text-ink-2">{s.detail}</p> : null}
      </div>
    </SettingsCard>
  );
}
