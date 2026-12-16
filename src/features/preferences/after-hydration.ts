import { watchA11y } from "@/lib/a11y-watch";
import { applyTier } from "@/lib/motion/tier";
import type { AccountState } from "@/lib/preferences";
import { connectAccount, watchOtherTabs, watchSystemMotion } from "@/lib/preferences-account";
import { savePreferences } from "./actions";

/**
 * What every page runs once it works, in a chunk of its own so no first load carries it (P5-09). The watchers start
 * when the module loads, once, and run until the page goes.
 */
applyTier(); // the pre-paint script set it; this keeps it right (and honours a /dev/motion override)
watchOtherTabs();
watchSystemMotion();
watchA11y();

/** Reconciles the device with the customer's profile, and saves later changes to it. */
export function connect(account: AccountState): void {
  void connectAccount(account, async (values) => {
    const result = await savePreferences(values);
    return result.ok ? { ok: true, saved: result.data.saved } : { ok: false };
  });
}
