import { watchA11y } from "@/lib/a11y-watch";
import type { AccountState } from "@/lib/preferences";
import { connectAccount, watchOtherTabs, watchSystemMotion } from "@/lib/preferences-account";
import { savePreferences } from "./actions";

/**
 * What every page runs once it works, in a chunk of its own so no first load carries it (P5-09). The watchers start
 * when the module loads, once, and run until the page goes.
 */
watchOtherTabs();
watchSystemMotion();
watchA11y();

/** Reconciles the device with the customer's profile, and saves later changes to it. */
export function connect(account: AccountState): void {
  void connectAccount(account, async (values) => {
    if (typeof account === "string") return { ok: false }; // no profile: connectAccount never saves
    const result = await savePreferences({ ...values, owner: account.owner });
    // `other`: the browser is signed in as someone else by now (another tab). Unsent, and theirs is left alone.
    if (!result.ok || result.data.other) return { ok: false };
    return { ok: true, saved: result.data.saved };
  });
}
