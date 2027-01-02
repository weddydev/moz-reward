"use client";

import { useEffect, useRef } from "react";
import { usePressDown } from "@/components/motion/press-down";
import { usePauseOffscreen } from "@/components/motion/usePauseOffscreen";
import { buttonClasses } from "@/components/ui/button-classes";
import { isChunkLoadError, reportUnlessChunkLoad } from "@/lib/chunk-load";
import { useHydrated } from "@/lib/use-hydrated";
import { StateMark } from "./StateMark";

/** The server's reference for an error it already logged; absent on an error thrown in the browser. */
function digestOf(error: unknown): string | null {
  if (typeof error !== "object" || error === null || !("digest" in error)) return null;
  return typeof error.digest === "string" && error.digest.length > 0 ? error.digest : null;
}

/**
 * The page an `error.tsx` shows (P0-12, C-04): a generic line and the error's reference, never the error's
 * own text (it can carry internals). A server error is already logged and sent to Sentry under its digest;
 * one thrown in the browser is handed to `reportError`, which the browser Sentry handler picks up.
 *
 * Every page carries this component (the root `error.tsx`), so its button is a plain one in the molten classes with
 * the press alone, and the ripple, lean and sparks are attached once their code has loaded (P5-14). Without that code
 * (offline is a likely reason to be here) the button still presses and tries again.
 */
export function RouteError({
  error,
  retry,
  as: Tag = "div",
}: {
  error: unknown;
  retry: () => void;
  as?: "main" | "div";
}): React.JSX.Element {
  const hydrated = useHydrated();
  const digest = digestOf(error);
  useEffect(() => {
    if (digest === null && typeof reportError === "function") reportError(error);
  }, [error, digest]);
  // React.lazy keeps a failed import for good, so trying again in place would fail every time: fetch the page afresh.
  const tryAgain = (): void => {
    if (isChunkLoadError(error)) window.location.reload();
    else retry();
  };
  const button = useRef<HTMLButtonElement>(null);
  usePressDown(button);
  usePauseOffscreen(button);
  useEffect(() => {
    let stop: (() => void) | null = null;
    let live = true;
    import("@/components/motion/molten-press")
      .then(({ moltenPress }) => {
        if (live && button.current) stop = moltenPress(button.current);
      })
      .catch(reportUnlessChunkLoad);
    return () => {
      live = false;
      stop?.();
    };
  }, []);
  return (
    <Tag
      {...(Tag === "main" ? { id: "main" } : {})}
      data-page="error"
      data-state-body=""
      className="mx-auto flex w-full max-w-md flex-1 flex-col items-center justify-center gap-4 px-5 py-16 text-center"
    >
      <div role="alert" className="flex flex-col items-center gap-4">
        <StateMark icon="alert" tone="danger" />
        <h1 className="text-h1">Something went wrong</h1>
        <p className="text-body text-ink-2">
          Please try again. If it keeps happening, get in touch and we&apos;ll put it right.
        </p>
      </div>
      {/* A client handler: disabled until hydrated so an early press isn't lost (C-20). */}
      <button
        ref={button}
        type="button"
        className={buttonClasses({ className: "mt-2" })}
        disabled={!hydrated}
        onClick={tryAgain}
      >
        <span className="m-txt">Try again</span>
      </button>
      {digest ? (
        <p className="text-small text-ink-2 [overflow-wrap:anywhere]">
          Reference: <span data-error-digest>{digest}</span>
        </p>
      ) : null}
    </Tag>
  );
}
