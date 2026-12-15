"use client";

import { useCallback, useEffect, useState } from "react";
import {
  PUSH_CHANGED_EVENT,
  type PushState,
  readPushState,
  turnOffPush,
  turnOnPush,
} from "./push-client";

/**
 * This browser's push state for the explainer and the settings card (P3-07). Read after mount (the server can't know
 * it) and again when the browser's permission changes (a block in site settings shows at once, never re-asks).
 * `turnOn` must be called from a press: it asks for permission first.
 */
export function usePush(): {
  state: PushState | null;
  busy: boolean;
  message: string | null;
  turnOn: () => Promise<boolean>;
  turnOff: () => Promise<void>;
} {
  const [state, setState] = useState<PushState | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    const read = (): void => {
      void readPushState().then((s) => {
        if (live) setState(s);
      });
    };
    read();
    window.addEventListener(PUSH_CHANGED_EVENT, read);
    let status: PermissionStatus | null = null;
    if (!("permissions" in navigator))
      return () => {
        live = false;
        window.removeEventListener(PUSH_CHANGED_EVENT, read);
      };
    void navigator.permissions
      .query({ name: "notifications" })
      .then((s) => {
        if (!live) return;
        status = s;
        s.addEventListener("change", read);
      })
      .catch(() => undefined);
    return () => {
      live = false;
      window.removeEventListener(PUSH_CHANGED_EVENT, read);
      status?.removeEventListener("change", read);
    };
  }, []);

  const turnOn = useCallback(async (): Promise<boolean> => {
    setBusy(true);
    setMessage(null);
    const res = await turnOnPush();
    setBusy(false);
    if (res.ok) {
      setState("on");
      return true;
    }
    setState(res.state);
    setMessage(res.message || null);
    return false;
  }, []);

  const turnOff = useCallback(async (): Promise<void> => {
    setBusy(true);
    setMessage(null);
    const res = await turnOffPush();
    setBusy(false);
    if (res.ok) setState("off");
    else setMessage(res.message);
  }, []);

  return { state, busy, message, turnOn, turnOff };
}
