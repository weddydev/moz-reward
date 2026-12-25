/**
 * Web Push in the browser (P3-07; PRODUCT §9, DESIGN §11; security design MUSTs 1, 7). Permission is asked only from a
 * press (`turnOnPush` calls `Notification.requestPermission()` first thing in the click), never on load; a denied or
 * revoked permission is shown, never re-asked. iOS offers push only to the installed app (standalone): in a browser tab
 * the state is "needs-install" and the screens show the Add to Home Screen steps instead.
 *
 * `rebindPush` runs on each signed-in load: an existing subscription is tied to the current session again (MUST 7), and
 * one made with an older VAPID key is replaced (MUST 1). It never asks for permission, and it only re-binds the signed-in
 * user's own device: a browser last subscribed by someone else is turned off here, never moved to whoever signed in
 * (only their own press may move it, MUST 6). Registration happens in
 * production builds only, like the member card's worker (in `next dev` it would keep dev files).
 */
import { clientEnv } from "@/lib/env";
import { base64UrlToBytes, isIosDevice, type PushState, sameKey } from "@/lib/push-support";
import { isAndroidWebView } from "@/lib/webview";
import { pushRestorable, restorePush, subscribePush, unsubscribePush } from "./push-actions";

export type { PushState };

const vapidKey = (): Uint8Array<ArrayBuffer> | null => {
  const key = clientEnv.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
  return key ? base64UrlToBytes(key) : null;
};

const pushApis = (): boolean =>
  typeof window !== "undefined" &&
  "serviceWorker" in navigator &&
  "PushManager" in window &&
  "Notification" in window;

function standalone(): boolean {
  const nav = navigator as Navigator & { standalone?: boolean };
  return nav.standalone === true || window.matchMedia("(display-mode: standalone)").matches;
}

async function existingRegistration(): Promise<ServiceWorkerRegistration | undefined> {
  try {
    return await navigator.serviceWorker.getRegistration("/");
  } catch {
    return undefined;
  }
}

/** A worker that can't install (its script or the shell is unreachable) must not leave the button spinning (P5-02). */
export const READY_TIMEOUT_MS = 10_000;

async function registration(): Promise<ServiceWorkerRegistration> {
  await navigator.serviceWorker.register("/sw.js", { scope: "/", updateViaCache: "none" });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error("service worker not ready"));
    }, READY_TIMEOUT_MS);
  });
  return Promise.race([navigator.serviceWorker.ready, late]).finally(() => {
    clearTimeout(timer);
  });
}

/** Fired when a load's check gave this browser its subscription back or dropped it, so an open screen reads again. */
export const PUSH_CHANGED_EVENT = "moz:push-changed";
const changed = (): void => {
  window.dispatchEvent(new Event(PUSH_CHANGED_EVENT));
};

/** One tab at a time: a second tab must not judge a subscription the first has made but not saved yet (P5-02). */
async function oneTab(run: () => Promise<void>): Promise<void> {
  if ("locks" in navigator) await navigator.locks.request("moz-push", run);
  else await run();
}

/** What this browser can do now. Reads only; never prompts. */
export async function readPushState(): Promise<PushState> {
  if (isAndroidWebView(navigator.userAgent)) return "webview";
  if (process.env.NODE_ENV !== "production" || !vapidKey()) return "unsupported";
  if (isIosDevice(navigator) && !standalone()) return "needs-install";
  if (!pushApis()) return "unsupported";
  if (Notification.permission === "denied") return "denied";
  if (Notification.permission !== "granted") return "off";
  const sub = await (await existingRegistration())?.pushManager.getSubscription();
  return sub ? "on" : "off";
}

function subscriptionInput(sub: PushSubscription): {
  endpoint: string;
  keys: { p256dh: string; auth: string };
} {
  const json = sub.toJSON();
  return {
    endpoint: json.endpoint ?? sub.endpoint,
    keys: { p256dh: json.keys?.["p256dh"] ?? "", auth: json.keys?.["auth"] ?? "" },
  };
}

/**
 * A subscription made with the current key. One made with another key (MUST 1) is replaced: `beforeDrop` runs first (a
 * press uses it to make the server forget the old endpoint), and the old endpoint is returned as `replaced`.
 */
async function currentSubscription(
  reg: ServiceWorkerRegistration,
  key: Uint8Array<ArrayBuffer>,
  beforeDrop?: (endpoint: string) => Promise<unknown>,
): Promise<{ sub: PushSubscription; replaced: string | null }> {
  const existing = await reg.pushManager.getSubscription();
  if (existing && sameKey(existing.options.applicationServerKey, key))
    return { sub: existing, replaced: null };
  if (existing) {
    await beforeDrop?.(existing.endpoint).catch(() => undefined);
    await existing.unsubscribe().catch(() => false);
  }
  const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
  return { sub, replaced: existing?.endpoint ?? null };
}

export type TurnOnResult = { ok: true } | { ok: false; state: PushState; message: string };

const FAILED = "We couldn't turn on notifications. Please try again.";

/** Call straight from a press: asks for permission (the first await), subscribes, saves it for this session. */
export async function turnOnPush(): Promise<TurnOnResult> {
  const key = vapidKey();
  if (!pushApis() || !key) return { ok: false, state: "unsupported", message: FAILED };
  let permission: NotificationPermission;
  try {
    permission = await Notification.requestPermission();
  } catch {
    return { ok: false, state: "off", message: FAILED };
  }
  if (permission === "denied")
    return {
      ok: false,
      state: "denied",
      message: "Notifications are blocked for this site in your browser settings.",
    };
  if (permission !== "granted") return { ok: false, state: "off", message: "" };
  try {
    const { sub } = await currentSubscription(await registration(), key, (endpoint) =>
      unsubscribePush({ endpoint }),
    );
    const res = await subscribePush(subscriptionInput(sub));
    if (!res.ok) {
      // Refused for good on this session (P5-14): kept, the browser's copy would read as "on" and never ring.
      if (res.error.code === "MFA_REQUIRED") await sub.unsubscribe().catch(() => false);
      return { ok: false, state: "off", message: res.error.message };
    }
    return { ok: true };
  } catch {
    return { ok: false, state: "off", message: FAILED };
  }
}

/** Turns push off for this browser: the server forgets it first, then the browser. */
export async function turnOffPush(): Promise<{ ok: boolean; message: string }> {
  try {
    const sub = await (await existingRegistration())?.pushManager.getSubscription();
    // Also without one: the server forgets this session's, and that push was on here (P5-02).
    const res = await unsubscribePush(sub ? { endpoint: sub.endpoint } : {});
    if (!res.ok) return { ok: false, message: res.error.message };
    await sub?.unsubscribe().catch(() => false);
    return { ok: true, message: "" };
  } catch {
    return { ok: false, message: "We couldn't turn off notifications. Please try again." };
  }
}

/**
 * On a signed-in load: re-binds this browser's subscription to the current session (MUST 7) and replaces one made with
 * an older key (MUST 1). Only when permission was already granted and a subscription exists; never prompts; silent.
 * When the server holds no row of the signed-in user for it (someone else subscribed this browser, or the row is gone),
 * the browser's subscription is dropped too, so the screens show push as off and only a press turns it on.
 * With permission but no subscription (the phone cleared the site's storage), it is made again when the server
 * remembers that push was on here in this very session (P5-02).
 * The answer: true when nothing of someone else's can ring here any more; false when a subscription may still be here
 * and the server didn't say whose it is (a limit, an error, no network). A phone that changed hands needs it (P5-13).
 */
export async function rebindPush(): Promise<boolean> {
  const key = vapidKey();
  if (process.env.NODE_ENV !== "production" || !key || !pushApis()) return true;
  if (Notification.permission !== "granted") return true;
  try {
    let settled = false;
    await oneTab(async () => {
      settled = await rebindOrRestore(key);
    });
    return settled;
  } catch {
    // Push service unreachable, or a browser that wants a press to subscribe again: the settings screen can.
    return false;
  }
}

/** `rebindPush`'s work and answer. */
async function rebindOrRestore(key: Uint8Array<ArrayBuffer>): Promise<boolean> {
  const reg = await existingRegistration();
  if (reg && (await reg.pushManager.getSubscription())) {
    const { sub, replaced } = await currentSubscription(reg, key);
    const res = await subscribePush({
      ...subscriptionInput(sub),
      rebind: true,
      ...(replaced === null ? {} : { previousEndpoint: replaced }),
    });
    // A team account whose second step is open gets no push here (P5-14), so whoever this subscription belongs to, it
    // goes, as one the server holds for someone else does: the last person's pushes must not go on. Any other refusal
    // (a limit, an error) says nothing about whose it is: it stays.
    if (!res.ok && res.error.code !== "MFA_REQUIRED") return false;
    if (res.ok && res.data.subscribed) return true;
    const dropped = await sub.unsubscribe().catch(() => false);
    changed();
    return dropped;
  }
  const answer = await pushRestorable({});
  if (!answer.ok || !answer.data.restorable) return true;
  const { sub } = await currentSubscription(await registration(), key);
  // Refused or unreachable: a subscription the server doesn't hold would show push as on and never ring.
  const saved = await restorePush(subscriptionInput(sub)).catch(() => null);
  if (!saved?.ok) await sub.unsubscribe().catch(() => false);
  changed();
  return true;
}
