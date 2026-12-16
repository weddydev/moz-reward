"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Result } from "@/features/offers/call-action";
import { reducedMotionNow } from "@/lib/motion/anim";
import { celebrate } from "@/lib/motion/press";
import { VAULT } from "@/lib/motion/vault";
import { useUpdateHold } from "@/lib/use-update-hold";
import { redeemCodeStatusAction } from "./actions";
import { REDEMPTION_HINT_EVENT } from "./hint";

export const NO_CONNECTION = "No connection. Try again.";

export type CodeData = { codeId: string; code: string; expiresAt: number; serverNow: number };

export type CodeFlowState<T extends CodeData> =
  | { kind: "idle" }
  | { kind: "pending" }
  /** `receivedAt`: the phone's clock when the response arrived (C-81). */
  | { kind: "code"; code: T & { receivedAt: number }; expired: boolean }
  | { kind: "redeemed" }
  | { kind: "error"; message: string; signIn?: boolean };

/**
 * A one-time code on screen (a reward's, P1-16; a claimed offer's, P3-06): asks for it, shows it when the response
 * arrives and never before the press's sparks lead, and asks the server after each realtime hint whether the shop
 * confirmed it or a newer code replaced it. Focus follows the content that replaced the pressed control (WCAG 2.4.3):
 * put `root` on the slot and `data-focus-target` on what takes the focus.
 */
export function useCodeFlow<T extends CodeData>(
  ask: () => Promise<Result<T>>,
  onConfirmed?: () => void,
): {
  state: CodeFlowState<T>;
  root: React.RefObject<HTMLDivElement | null>;
  request: (from: HTMLElement | null, e?: React.MouseEvent<HTMLButtonElement>) => void;
  expire: () => void;
} {
  const [state, setState] = useState<CodeFlowState<T>>({ kind: "idle" });
  // A live code (a reward's or a claimed offer's) is never lost to an app update (P5-02).
  useUpdateHold(
    "redeem-code",
    state.kind === "pending" || (state.kind === "code" && !state.expired),
  );
  const timer = useRef<number | undefined>(undefined);
  const latest = useRef({ ask, onConfirmed });
  useEffect(() => {
    latest.current = { ask, onConfirmed };
  });
  useEffect(
    () => () => {
      window.clearTimeout(timer.current);
    },
    [],
  );

  const root = useRef<HTMLDivElement>(null);
  /** Focus was in the slot when the state changed: the new content takes it. */
  const focusInside = useRef(false);
  const noteFocus = useCallback((): void => {
    focusInside.current = root.current?.contains(document.activeElement) ?? false;
  }, []);

  const request = useCallback(
    (from: HTMLElement | null, e?: React.MouseEvent<HTMLButtonElement>): void => {
      noteFocus();
      // Sparks and coins, as every button (human, 27 Nov 2026).
      if (from && e) celebrate(from, e);
      const pressedAt = Date.now();
      setState({ kind: "pending" });
      const settle = (next: CodeFlowState<T>, receivedAt: number): void => {
        const show = (): void => {
          setState(next);
        };
        // The code waits for the press's sparks to lead (none under reduced motion, so no wait either).
        const wait = reducedMotionNow() ? 0 : VAULT.redeem.codeDelayMs - (receivedAt - pressedAt);
        if (wait > 0) timer.current = window.setTimeout(show, wait);
        else show();
      };
      latest.current.ask().then(
        (res) => {
          const receivedAt = Date.now();
          settle(
            res.ok
              ? { kind: "code", code: { ...res.data, receivedAt }, expired: false }
              : {
                  kind: "error",
                  message: res.error.message,
                  signIn: res.error.code === "UNAUTHENTICATED",
                },
            receivedAt,
          );
        },
        () => {
          settle({ kind: "error", message: NO_CONNECTION }, Date.now());
        },
      );
    },
    [noteFocus],
  );

  const shown =
    state.kind === "code" ? `code:${state.code.codeId}:${String(state.expired)}` : state.kind;
  // In the layout phase: any later, and `keepFocus` has already put the focus on the block round the old button.
  useLayoutEffect(() => {
    if (shown === "pending" || shown === "idle") return;
    const active = document.activeElement;
    const lost = !active || active === document.body || !root.current?.contains(active);
    const target = root.current?.querySelector<HTMLElement>("[data-focus-target]");
    if (focusInside.current && lost) target?.focus({ preventScroll: true });
    focusInside.current = false;
  }, [shown]);

  const expire = useCallback((): void => {
    setState((s) => (s.kind === "code" ? { ...s, expired: true } : s));
  }, []);

  const codeId = state.kind === "code" ? state.code.codeId : null;
  useEffect(() => {
    if (!codeId) return;
    const check = (): void => {
      noteFocus();
      // No connection: the next hint (or the reconnect's) asks again.
      void redeemCodeStatusAction({ codeId }).then(
        (res) => {
          if (!res.ok) return;
          if (res.data.status === "confirmed") {
            setState({ kind: "redeemed" });
            latest.current.onConfirmed?.();
          } else if (res.data.status === "voided") {
            // A newer code (another tab) or a leave: this one is dead.
            expire();
          }
        },
        () => undefined,
      );
    };
    // Back to this tab: another tab may have made a newer code meanwhile (voiding this one, with no hint), so ask
    // again (P1-D close QA MINOR 3).
    const onVisible = (): void => {
      if (document.visibilityState === "visible") check();
    };
    window.addEventListener(REDEMPTION_HINT_EVENT, check);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.removeEventListener(REDEMPTION_HINT_EVENT, check);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [codeId, expire, noteFocus]);

  return { state, root, request, expire };
}
