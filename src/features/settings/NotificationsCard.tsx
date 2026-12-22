"use client";

import { useState } from "react";
import { Badge, type BadgeTone } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Switch } from "@/components/ui/Switch";
import { toast } from "@/components/ui/Toast";
import { formatIsoDay } from "@/lib/format-date";
import { useSoundPreference } from "@/lib/preferences";
import { useHydrated } from "@/lib/use-hydrated";
import { saveNotificationsAction } from "./actions";
import { changedNotifications } from "./notification-changes";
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
  // What the server holds as far as this tab knows: a save sends only what differs (P3-D close QA Q1).
  const [saved, setSaved] = useState(initial);
  const { busy, signedOut, save } = useSettingsSave();
  return (
    <SettingsCard
      signedOut={signedOut}
      title="Notifications"
      description="What we tell you about, and how often."
      testId="settings-notifications"
      footer={
        <Button
          size={46}
          loading={busy}
          resultLabel="Saved"
          onClick={() => {
            const changes = changedNotifications(saved, prefs);
            if (Object.keys(changes).length === 0) {
              toast("Nothing has changed.");
              return;
            }
            const sent = prefs;
            void save(
              () => saveNotificationsAction({ shopId, ...changes }),
              "Notifications saved.",
            ).then((ok) => {
              if (ok !== false) setSaved(sent);
            });
          }}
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
      {/* DI-06: the shop app's install page (a full page load, so the browser reads that page's manifest). */}
      <a
        href="/install/shops"
        className="text-small text-ink inline-flex min-h-11 items-center self-start font-semibold underline underline-offset-4"
        data-testid="settings-install"
      >
        Install on your phone
      </a>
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
      "Your dashboard is read-only until you renew: no new offers, announcements or changes. You can still approve visits and confirm rewards, and your customers keep their gold.",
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

/**
 * How a shop renews (DR-M5): payments are recorded by the Moz Rewards team (PRODUCT §15), so the card says what the
 * reminder emails say (DECISIONS 3 Dec "P2-B close: renewal copy").
 */
const RENEW_HOW =
  "To renew, reply to one of our renewal emails and we'll send you the payment details.";
const SHOWS_RENEW_HOW: ReadonlySet<string> = new Set(["expiring", "grace", "restricted"]);

/**
 * The plan line under the status: its type and when it ends or ended (P2-10, DECISIONS 1 Dec "P2-05"). "Ends", not
 * "renews": nothing renews by itself (DR-M5).
 */
export function planDatesLine(
  status: string,
  plan: { type: "monthly" | "lifetime"; expiresOn: string | null } | null,
): string | null {
  if (!plan) return null;
  if (plan.type === "lifetime" || plan.expiresOn === null) return "Lifetime plan · never expires";
  const day = formatIsoDay(plan.expiresOn);
  return status === "grace" || status === "restricted"
    ? `Monthly plan · ended on ${day}`
    : `Monthly plan · ends on ${day}`;
}

/** Plan status, type and renewal date, read-only (PRODUCT §14; P2-10). Pass the effective status. */
export function PlanCard({
  status,
  plan = null,
}: {
  status: string;
  plan?: { type: "monthly" | "lifetime"; expiresOn: string | null } | null;
}): React.JSX.Element {
  const s = PLAN_STATUS[status] ?? { label: status, tone: "neutral" as const, detail: "" };
  const dates = planDatesLine(status, plan);
  return (
    <SettingsCard title="Plan" testId="settings-plan">
      <div className="flex flex-col gap-2">
        {/* The test id sits on the wrapper: Badge renders only its own props. */}
        <div data-testid="settings-plan-status" data-status={status}>
          <Badge tone={s.tone}>{s.label}</Badge>
        </div>
        {dates ? (
          <p className="text-body font-semibold" data-testid="settings-plan-dates">
            {dates}
          </p>
        ) : null}
        {s.detail ? <p className="text-body text-ink-2">{s.detail}</p> : null}
        {SHOWS_RENEW_HOW.has(status) ? (
          <p className="text-body text-ink-2" data-testid="settings-plan-renew">
            {RENEW_HOW}
          </p>
        ) : null}
      </div>
    </SettingsCard>
  );
}
