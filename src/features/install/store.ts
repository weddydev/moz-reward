"use client";

import { useSyncExternalStore } from "react";
import { OUR_APP_REFERRER } from "@/lib/android-app";
import {
  chipVisible,
  dismissedAt,
  INSTALL_KEY,
  INSTALLED,
  type InstallMode,
  installMode,
  isIosSafari,
} from "@/lib/install-mode";
import { ANDROID_APP_KEY, type InstallPromptEvent } from "@/lib/install-prepaint";

/**
 * The one install flow of a tab (P5-03): the header chip, Me's "Install app" row and the landing page's button all
 * read it with `useInstall` and start it with `startInstall`. The prompt itself is caught by the <head> script
 * (`install-prepaint.ts`); this follows it and everything else that changes the answer. The server, and the first
 * render, say "hidden": only the browser knows.
 */
export type InstallState = { mode: InstallMode; chip: boolean; guideOpen: boolean };

const HIDDEN: InstallState = { mode: "hidden", chip: false, guideOpen: false };
const STANDALONE = "(display-mode: standalone)";

let state = HIDDEN;
let guideOpen = false;
/** The browser's prompt is on screen: a second tap does nothing, and what was tapped stays put. */
let prompting = false;
/** What was written this visit, for a browser that refuses storage. */
let written: string | null = null;
const listeners = new Set<() => void>();

function read(): string | null {
  try {
    return window.localStorage.getItem(INSTALL_KEY);
  } catch {
    return written;
  }
}

function remember(value: string): void {
  written = value;
  try {
    window.localStorage.setItem(INSTALL_KEY, value);
  } catch {
    // Storage refused: the answer holds until the page is left.
  }
}

function openedByAndroidApp(): boolean {
  try {
    if (window.sessionStorage.getItem(ANDROID_APP_KEY) !== null) return true;
  } catch {
    // Storage refused: this page's own referrer still tells.
  }
  return OUR_APP_REFERRER.test(document.referrer);
}

function standalone(): boolean {
  const nav = navigator as Navigator & { standalone?: boolean };
  return nav.standalone === true || window.matchMedia(STANDALONE).matches;
}

/** Running as an installed app (standalone) or inside our Android app: the install pages say "Installed" (DI-06). */
export function inInstalledApp(): boolean {
  return standalone() || openedByAndroidApp();
}

function refresh(): void {
  const mode = installMode({
    standalone: standalone(),
    androidApp: openedByAndroidApp(),
    iosSafari: isIosSafari(navigator),
    promptReady: prompting || Boolean(window.__mozInstall),
  });
  const next = { mode, chip: chipVisible(mode, read(), Date.now()), guideOpen };
  if (next.mode === state.mode && next.chip === state.chip && next.guideOpen === state.guideOpen)
    return;
  state = next;
  for (const l of [...listeners]) l();
}

function onPrompt(e: Event): void {
  e.preventDefault();
  window.__mozInstall = e as InstallPromptEvent;
  refresh();
}

function onInstalled(): void {
  window.__mozInstall = null;
  guideOpen = false;
  remember(INSTALLED);
  refresh();
}

function subscribe(listener: () => void): () => void {
  if (listeners.size === 0) {
    window.addEventListener("beforeinstallprompt", onPrompt);
    window.addEventListener("appinstalled", onInstalled);
    // Answered in another tab; opened as an app window; a tab left open past the 14 days.
    window.addEventListener("storage", refresh);
    window.matchMedia(STANDALONE).addEventListener("change", refresh);
    document.addEventListener("visibilitychange", refresh);
  }
  listeners.add(listener);
  refresh();
  return () => {
    listeners.delete(listener);
    if (listeners.size > 0) return;
    window.removeEventListener("beforeinstallprompt", onPrompt);
    window.removeEventListener("appinstalled", onInstalled);
    window.removeEventListener("storage", refresh);
    window.matchMedia(STANDALONE).removeEventListener("change", refresh);
    document.removeEventListener("visibilitychange", refresh);
  };
}

export const installState = (): InstallState => state;

export function useInstall(): InstallState {
  return useSyncExternalStore(subscribe, installState, () => HIDDEN);
}

/** Closes the iPhone guide. "Not now" is a dismissal; closing it any other way isn't (the steps are in Safari's bar). */
export function closeGuide(dismissed = false): void {
  guideOpen = false;
  if (dismissed) remember(dismissedAt(Date.now()));
  refresh();
}

/** Opens the browser's install prompt, or the iPhone guide. False when nothing came of it. */
export async function startInstall(): Promise<boolean> {
  if (prompting) return false;
  if (state.mode === "ios-guide") {
    guideOpen = true;
    refresh();
    return true;
  }
  const offer = window.__mozInstall;
  if (!offer) return false;
  // A prompt can be shown once: whatever the answer, it is spent (the browser offers a new one when it can).
  window.__mozInstall = null;
  prompting = true;
  try {
    await offer.prompt();
    const { outcome } = await offer.userChoice;
    remember(outcome === "accepted" ? INSTALLED : dismissedAt(Date.now()));
    return outcome === "accepted";
  } catch {
    // The browser wouldn't show it: nobody answered, so nothing is remembered.
    return false;
  } finally {
    prompting = false;
    refresh();
  }
}

/** Test helper. */
export function __resetInstall(): void {
  state = HIDDEN;
  guideOpen = false;
  prompting = false;
  written = null;
}
