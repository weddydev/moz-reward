import { dismissToast, toast } from "@/components/ui/Toast";
import { setUpdateStarting, subscribeUpdateHold, updatesHeld } from "@/lib/update-hold";

/** An open app looks for a new version when it comes back to the front, at most this often. */
export const UPDATE_CHECK_MS = 60 * 60_000;
/** After a tap: how long the new version may take to start before the toast is offered again. */
export const APPLY_TIMEOUT_MS = 10_000;

/** The reload after an update; an object so a unit test can observe it (jsdom's is unforgeable). */
export const updatePage = {
  reload: (): void => {
    window.location.reload();
  },
};

/** The version the person closed the toast for: not offered again until the next page load or a newer one. */
let declined: ServiceWorker | null = null;
/** The version the person tapped "Update" for; kept here because the next portal's shell starts this prompt again. */
let tapped: ServiceWorker | null = null;

/**
 * Offers a waiting version (P5-02, PRODUCT §18 "Update prompt"): a toast that stays until it is answered. It is hidden
 * while a flow holds updates back (update-hold.ts) and while the phone is offline, where the reload would swap a
 * working page for the offline one. Only a tap applies the version, and only the tab that was tapped reloads, once;
 * a hold taken between the tap and the new version's start delays that reload until it is released. The tap counts
 * however late the version starts.
 *
 * A version can also introduce itself (sw.js "find-update"): WebKit gives a tab the registration as it was when asked
 * for, and never says what changed until the tab received it. With the page still starting up that is long enough for a
 * whole install, and `registration.waiting` then stays empty for as long as the tab lives (KI-502).
 */
export function startUpdatePrompt(sw: ServiceWorkerContainer): () => void {
  let registration: ServiceWorkerRegistration | undefined;
  let introduced: ServiceWorker | null = null;
  let introducedWaits = false;
  let shown: number | null = null;
  let applying = tapped !== null;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let checkedAt = Date.now();
  const off = new AbortController();
  const on = { signal: off.signal };

  const waitingVersion = (): ServiceWorker | null => {
    if (registration?.waiting) return registration.waiting;
    // Only "installing" can be a state this tab never heard the end of; any later one is true.
    const waits =
      introduced?.state === "installed" || (introduced?.state === "installing" && introducedWaits);
    return waits ? introduced : null;
  };

  const hide = (): void => {
    if (shown !== null) dismissToast(shown);
    shown = null;
  };

  const sync = (): void => {
    if (off.signal.aborted) return;
    if (tapped?.state === "redundant") forget();
    if (tapped?.state === "activated") {
      hide();
      // Started, whatever still delays the reload: nothing has to leave the old worker alone any more (KI-370).
      setUpdateStarting(false);
      if (updatesHeld()) return;
      forget();
      off.abort();
      updatePage.reload();
      return;
    }
    const worker = waitingVersion();
    const offer =
      worker !== null && worker !== declined && !applying && !updatesHeld() && navigator.onLine;
    if (!offer) {
      hide();
      return;
    }
    shown ??= toast("Update available", "info", {
      label: "Update",
      onPress: apply,
      onDismiss: () => {
        declined = waitingVersion();
        shown = null;
        forget();
      },
    });
  };

  function apply(): void {
    shown = null;
    const worker = waitingVersion();
    // Another tab applied it a moment ago: this one carries on as it is.
    if (!worker) return;
    tapped = worker;
    applying = true;
    setUpdateStarting(true);
    worker.postMessage({ type: "apply-update" });
    offerAgainLater();
  }

  function offerAgainLater(): void {
    clearTimeout(timeout);
    timeout = setTimeout(() => {
      applying = false;
      sync();
    }, APPLY_TIMEOUT_MS);
  }

  function forget(): void {
    tapped = null;
    applying = false;
    setUpdateStarting(false);
    clearTimeout(timeout);
  }

  const follow = (worker: ServiceWorker | null): void => {
    worker?.addEventListener("statechange", sync, on);
  };

  if (applying) offerAgainLater();
  if (tapped) follow(tapped);
  sw.addEventListener("controllerchange", sync, on);
  sw.addEventListener(
    "message",
    (event) => {
      const data = event.data as { type?: unknown; waiting?: unknown } | null;
      if (data?.type !== "new-version") return;
      introduced = event.source as ServiceWorker | null;
      // Its `state` here can be as old as the registration ("installing" until the next change, which is heard).
      introducedWaits = data.waiting === true;
      follow(introduced);
      sync();
    },
    on,
  );
  const unsubscribe = subscribeUpdateHold(sync);
  window.addEventListener("online", sync, on);
  window.addEventListener("offline", sync, on);
  document.addEventListener(
    "visibilitychange",
    () => {
      if (document.hidden) return;
      // A version that began to wait while this tab was away: WebKit may not have told it (`updatefound`).
      sync();
      if (!registration || Date.now() - checkedAt < UPDATE_CHECK_MS) return;
      checkedAt = Date.now();
      // Offline, or the script can't be fetched: the next time.
      registration.update().catch(() => undefined);
    },
    on,
  );

  // Resolves once a version is active, so a first install is never offered as an update.
  sw.ready
    .then((reg) => {
      if (off.signal.aborted) return;
      registration = reg;
      reg.addEventListener(
        "updatefound",
        () => {
          follow(reg.installing);
        },
        on,
      );
      follow(reg.installing);
      follow(reg.waiting);
      sync();
      // From here on the tab hears every change; what it missed before, the running version knows.
      if (!reg.waiting && !tapped) reg.active?.postMessage({ type: "find-update" });
    })
    .catch(() => undefined);

  return () => {
    off.abort();
    unsubscribe();
    clearTimeout(timeout);
    hide();
  };
}
