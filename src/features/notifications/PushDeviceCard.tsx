"use client";

import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import type { PushState } from "@/lib/push-support";
import { InstallSteps } from "./InstallSteps";
import { usePush } from "./use-push";

const STATUS: Record<PushState, string> = {
  unsupported: "This browser can't show notifications. Everything still arrives in your inbox.",
  webview:
    "Notifications aren't available inside this app's built-in browser. Everything still arrives in your inbox.",
  "needs-install":
    "iPhone and iPad show notifications only for apps on your home screen. Add Moz Rewards there, then turn them on in the app.",
  denied:
    "Notifications are blocked for Moz Rewards in your browser settings. Allow them there and they'll start again; we won't ask here.",
  off: "Notifications are off on this device. Your inbox still gets everything.",
  on: "Notifications are on for this device.",
};

/**
 * "On this device" in the notification settings (P3-07): the browser's own permission, shown as it is. Off → one press
 * to turn on (the browser asks then, never on load); denied or revoked → said plainly, no button and no re-prompt; on
 * → turn off for this device (the server forgets it first). Push can be turned on here at any time, also after the
 * explainer's "Not now".
 */
export function PushDeviceCard(): React.JSX.Element {
  const { state, busy, message, turnOn, turnOff } = usePush();
  return (
    <Card
      className="flex flex-col gap-3 p-5"
      data-testid="push-device"
      data-state={state ?? "checking"}
    >
      <h2 className="text-h3">On this device</h2>
      <p className="text-body text-ink-2" data-testid="push-device-status" aria-live="polite">
        {state ? STATUS[state] : "Checking this device…"}
      </p>
      {state === "needs-install" ? <InstallSteps /> : null}
      {message ? (
        <p role="alert" className="text-small text-danger" data-testid="push-device-error">
          {message}
        </p>
      ) : null}
      {state === "off" ? (
        <Button
          className="self-start"
          loading={busy}
          onClick={() => void turnOn()}
          data-testid="push-turn-on"
        >
          Turn on notifications
        </Button>
      ) : null}
      {state === "on" ? (
        <Button
          variant="ghost"
          className="self-start"
          loading={busy}
          onClick={() => void turnOff()}
          data-testid="push-turn-off"
        >
          Turn off on this device
        </Button>
      ) : null}
    </Card>
  );
}
