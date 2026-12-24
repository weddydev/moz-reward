"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "@/components/ui/Toast";
import { networkErrorMessage } from "@/features/auth/network";
import { setFeatureFlag } from "@/features/flags/actions";
import { FLAG_STALE_MESSAGE, flagInEffect, type FlagState } from "@/lib/flag-switches";

/**
 * One switch on Content settings (fu-A-switches): it sends the value the admin asked for with the version the page
 * showed. The card shows what the last change stored until the page's refresh brings a newer row; from then on the page
 * decides again. A switch someone else changed meanwhile is said and the page refreshed, so the card shows theirs.
 */
export function useFlagSwitch(given: FlagState): {
  flag: FlagState;
  saving: boolean;
  /** The problem to show, or null when it was stored or already told in a toast. */
  set: (enabled: boolean, success: string) => Promise<string | null>;
} {
  const router = useRouter();
  const [saving, setSaving] = useState(false);
  const [mine, setMine] = useState<{ over: string | null; enabled: boolean; version: string }>();
  const flag: FlagState =
    mine && mine.over === given.version
      ? {
          ...given,
          stored: mine.enabled,
          on: flagInEffect({ ...given, stored: mine.enabled }),
          version: mine.version,
        }
      : given;

  async function set(enabled: boolean, success: string): Promise<string | null> {
    setSaving(true);
    try {
      const res = await setFeatureFlag({ key: flag.key, enabled, base: flag.version });
      if (res.ok) {
        setMine({ over: given.version, enabled, version: res.data.version });
        toast(success, "success");
        router.refresh();
        return null;
      }
      if (res.error.code === "CONFLICT" && res.error.message === FLAG_STALE_MESSAGE) {
        toast(res.error.message, "error");
        router.refresh();
        return null;
      }
      return res.error.message;
    } catch {
      // Offline or a server error: nothing is known to be stored, so the switch stays as the page showed it.
      return networkErrorMessage();
    } finally {
      setSaving(false);
    }
  }

  return { flag, saving, set };
}
