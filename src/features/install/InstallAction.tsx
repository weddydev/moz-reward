"use client";

import { Check, Download } from "lucide-react";
import Link from "next/link";
import { useEffect, useId, useState } from "react";
import { buttonClasses } from "@/components/ui/button-classes";
import { Card } from "@/components/ui/Card";
import { Icon } from "@/components/ui/Icon";
import { isIosDevice } from "@/lib/push-support";
import { sayAgain } from "@/lib/say-again";
import { useHydrated } from "@/lib/use-hydrated";
import { IosSteps } from "./IosSteps";
import { installPageState, isMobileBrowser } from "./page-state";
import { inInstalledApp, startInstall, useInstall } from "./store";
import "./install.css";

export type InstallActionProps = {
  /** The installed app's name, as on the home screen. */
  appName: string;
  /** Where the installed app opens, for "Open …" once it is installed. */
  openHref: string;
  openLabel: string;
  /** The page's own address as a QR (module units), for a computer: "Scan to install on your phone". */
  qr: { size: number; d: string };
};

/** The browser-menu steps for a browser that offers no prompt now (Samsung Internet, Firefox, a prompt used up). */
function MenuSteps({ appName, id }: { appName: string; id: string }): React.JSX.Element {
  const steps = [
    <>
      Open your browser&apos;s menu: <strong>⋮</strong> or <strong>☰</strong>. On a computer, the
      install icon at the end of the address bar works too.
    </>,
    <>
      Tap <strong>Install app</strong> or <strong>Add to Home screen</strong>.
    </>,
    <>
      Confirm, then open <strong>{appName}</strong> from your home screen.
    </>,
  ];
  return (
    <ol className="text-body flex flex-col gap-4" data-testid="install-menu-steps" id={id}>
      {steps.map((text, i) => (
        <li
          key={i}
          className="install-step flex items-center gap-4"
          style={{ "--step": i } as React.CSSProperties}
        >
          <span
            aria-hidden="true"
            className="bg-champagne text-gold-deep text-h3 grid size-14 shrink-0 place-items-center rounded-md"
          >
            {i + 1}
          </span>
          <span className="min-w-0 flex-1">{text}</span>
        </li>
      ))}
    </ol>
  );
}

/**
 * The install pages' one action (DI-06): every platform's way to install, all through the P5-03 install flow
 * (`useInstall` / `startInstall`; the prompt caught by the <head> script). The server renders "Install now", so the
 * button is there from the first paint; after hydration the platform decides (`installPageState`). The buttons are
 * plain `<button>`s in the molten classes (`buttonClasses`): the `Button` component's ripple, sparks and magnetic
 * lean are ~23 KB of initial JS this page can't afford (DECISIONS 22 Dec "DI-06 initial JS").
 */
export function InstallAction({
  appName,
  openHref,
  openLabel,
  qr,
}: InstallActionProps): React.JSX.Element {
  const { mode } = useInstall();
  const hydrated = useHydrated();
  const [accepted, setAccepted] = useState(false);
  const [appInstalled, setAppInstalled] = useState(false);
  const [promptSeen, setPromptSeen] = useState(false);
  const [help, setHelp] = useState(false);
  const [copied, setCopied] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);
  const helpId = useId();

  // A prompt offered this visit, once used, isn't offered again until a reload (set while rendering, React's
  // pattern for state that follows a value).
  if (mode === "prompt" && !promptSeen) setPromptSeen(true);
  useEffect(() => {
    const installed = (): void => {
      setAppInstalled(true);
    };
    window.addEventListener("appinstalled", installed);
    return () => {
      window.removeEventListener("appinstalled", installed);
    };
  }, []);

  const state = installPageState({
    hydrated,
    mode,
    inApp: hydrated && inInstalledApp(),
    appInstalled,
    accepted,
    promptSpent: promptSeen,
    ios: hydrated && isIosDevice(navigator),
    mobile: hydrated && isMobileBrowser(navigator),
  });

  const panel = (children: React.ReactNode, testId: string): React.JSX.Element => (
    <Card className="text-ink flex flex-col gap-4 p-5" data-testid={testId}>
      {children}
    </Card>
  );

  let action: React.ReactNode;
  let below: React.ReactNode = null;
  if (state === "success" || state === "installed") {
    action = (
      <Link
        href={openHref}
        prefetch={false}
        className={buttonClasses({ variant: "molten" })}
        data-testid="install-open"
      >
        <Icon icon={Check} size={20} />
        {openLabel}
      </Link>
    );
    below =
      state === "success" ? (
        <p className="install-lede text-body" data-testid="install-success">
          {appName} is installed. You&apos;ll find it on your home screen.
        </p>
      ) : (
        <p className="install-lede text-body" data-testid="install-installed">
          Installed. {appName} is already on this device.
        </p>
      );
  } else if (state === "ios-other") {
    action = (
      <button
        type="button"
        className={buttonClasses({ variant: "molten" })}
        data-testid="install-copy"
        onClick={() => {
          navigator.clipboard.writeText(`${location.origin}${location.pathname}`).then(
            () => {
              if (copied) sayAgain("Link copied", "Link copied");
              setCopied(true);
            },
            () => {
              setCopyFailed(true);
            },
          );
        }}
      >
        <span aria-live="polite">{copied ? "Link copied" : "Copy link"}</span>
      </button>
    );
    below = (
      <p className="install-lede text-body" data-testid="install-open-safari">
        Open this page in <strong>Safari</strong> to install: copy the link, then paste it into
        Safari&apos;s address bar.
        {copyFailed ? (
          <>
            {" "}
            The address is{" "}
            <span className="install-chip-label font-semibold [overflow-wrap:anywhere] select-all">
              {`${location.origin}${location.pathname}`}
            </span>
            .
          </>
        ) : null}
      </p>
    );
  } else if (state === "desktop-qr") {
    action = null;
    below = panel(
      <div className="flex items-center gap-5">
        <svg
          role="img"
          aria-label={`QR code for this page: scan it to install ${appName} on your phone`}
          viewBox={`-2 -2 ${String(qr.size + 4)} ${String(qr.size + 4)}`}
          className="bg-surface size-36 shrink-0 rounded-md"
          shapeRendering="crispEdges"
          data-testid="install-qr"
        >
          <path d={qr.d} fill="currentColor" />
        </svg>
        <div className="flex flex-col gap-1">
          <h2 className="text-h3">Scan to install on your phone</h2>
          <p className="text-small text-ink-2">
            Point your phone&apos;s camera at the code, open the page and tap Install now.
          </p>
        </div>
      </div>,
      "install-desktop",
    );
  } else {
    // pending (server), prompt, ios-guide, menu: one "Install now".
    const steps = state === "ios-guide" || state === "menu";
    action = (
      <button
        type="button"
        className={buttonClasses({ variant: "molten" })}
        aria-expanded={steps ? help : undefined}
        aria-controls={steps && help ? helpId : undefined}
        data-testid="install-now"
        data-state={state}
        onClick={() => {
          if (state === "prompt") {
            void startInstall().then((ok) => {
              if (ok) setAccepted(true);
            });
            return;
          }
          if (steps) setHelp(true);
        }}
      >
        <Icon icon={Download} size={20} />
        Install now
      </button>
    );
    if (steps && help)
      below = panel(
        state === "ios-guide" ? (
          <>
            <h2 className="text-h3">Add {appName} to your home screen</h2>
            <IosSteps testId="install-page-ios-steps" open={false} />
          </>
        ) : (
          <>
            <h2 className="text-h3">Install from your browser&apos;s menu</h2>
            <MenuSteps appName={appName} id={helpId} />
          </>
        ),
        "install-help",
      );
  }

  return (
    <div className="flex flex-col gap-4" data-testid="install-action" data-state={state}>
      {action ? (
        <div className="flex min-h-[54px] flex-wrap items-center gap-3">{action}</div>
      ) : null}
      <div
        aria-live="polite"
        className="flex flex-col gap-4"
        id={state === "ios-guide" ? helpId : undefined}
      >
        {below}
      </div>
    </div>
  );
}
