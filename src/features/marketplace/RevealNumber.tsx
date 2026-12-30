"use client";

import { Copy, EyeOff, Phone } from "lucide-react";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { TransitionLink } from "@/components/motion/TransitionLink";
import { Button } from "@/components/ui/Button";
import { buttonClasses } from "@/components/ui/button-classes";
import { cardClasses } from "@/components/ui/card-classes";
import { Icon } from "@/components/ui/Icon";
import { AgeRefused, type AgeRefusal } from "@/features/age/AgeRefused";
import { networkErrorMessage } from "@/features/auth/network";
import type { YearMonth } from "@/lib/age";
import { lazyModule, useLazyModule } from "@/lib/lazy-module";
import {
  REVEAL_MESSAGES,
  REVEAL_PATH,
  REVEAL_TURNSTILE_ACTION,
  revealAnswer,
  type RevealCardState,
} from "@/lib/marketplace/reveal";
import { sayAgain } from "@/lib/say-again";

/**
 * Code the card needs only after a tap, fetched then (P4-10 criterion 6): the 18+ sheet (preloaded on pointerdown or
 * focus of Reveal) and the security check (from the 6th reveal of the day).
 */
const loadAgeSheet = lazyModule(() => import("@/features/age/AgeCheck"));
const loadTurnstile = lazyModule(() => import("@/components/security/Turnstile"));

/** Who is looking, as the listing page knows it before any tap (plan §7 "Screens"). */
export type RevealViewer =
  | { kind: "visitor"; signIn: string }
  | { kind: "own" }
  | { kind: "staff" }
  | { kind: "customer"; adult: boolean; refusal: AgeRefusal | null; today: YearMonth };

/** A state line in the card: hidden number, ended, gone, the daily limit, a failure. */
function Line({
  testId,
  children,
  alert = false,
}: {
  testId: string;
  children: React.ReactNode;
  alert?: boolean;
}): React.JSX.Element {
  return (
    <p
      className={alert ? "text-body text-danger" : "text-body text-ink-2"}
      role={alert ? "alert" : "status"}
      data-testid={testId}
    >
      {children}
    </p>
  );
}

/**
 * The listing's contact (P4-03, PRODUCT §13; plan §3.5, §7; §9 MUST 2). The number is never in the page: a tap asks
 * `POST /api/market/reveal`, and the answer lives in this component's state only (gone on reload; a same-day repeat
 * is free). The `tel:` link and the copy button carry no number in `aria-label`, `title`, `name` or `alt`, so a
 * Sentry click breadcrumb can't record it. By state: a visitor signs in first; a customer not yet confirmed 18+ gets
 * the age sheet, then the reveal runs once; from the 6th reveal of the day the security check shows here and the
 * reveal runs when it passes; hidden, ended, gone and limit states say so. The seller sees a link to hide it.
 */
export function RevealNumber({
  listingId,
  viewer,
  hidden,
}: {
  listingId: string;
  viewer: RevealViewer;
  /** The seller hid their number when the page loaded (it may change before the tap; the server decides). */
  hidden: boolean;
}): React.JSX.Element {
  const router = useRouter();
  const [state, setState] = useState<RevealCardState | null>(hidden ? { kind: "hidden" } : null);
  const [adult, setAdult] = useState(viewer.kind === "customer" && viewer.adult);
  const [refusal, setRefusal] = useState<AgeRefusal | null>(
    viewer.kind === "customer" ? viewer.refusal : null,
  );
  const [ageOpen, setAgeOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  // A Turnstile token is single-use: each "check" answer mounts a fresh widget.
  const [checkRound, setCheckRound] = useState(0);
  // One request at a time: a double tap, or the check's token arriving twice, never sends two.
  const inFlight = useRef(false);
  const ageCheck = useLazyModule(loadAgeSheet, ageOpen, () => {
    setAgeOpen(false);
    setState({ kind: "error", message: networkErrorMessage() });
  });
  const turnstile = useLazyModule(loadTurnstile, state?.kind === "check", () => {
    setState({ kind: "error", message: networkErrorMessage() });
  });
  const preloadAgeSheet = (): void => {
    if (viewer.kind === "customer" && !adult) loadAgeSheet().catch(() => undefined);
  };

  async function reveal(turnstileToken?: string): Promise<void> {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    let next: RevealCardState;
    try {
      const res = await fetch(REVEAL_PATH, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        cache: "no-store",
        body: JSON.stringify({ listingId, ...(turnstileToken ? { turnstileToken } : {}) }),
      });
      next = revealAnswer(res.status, await res.json().catch(() => null));
    } catch {
      next = { kind: "error", message: networkErrorMessage() };
    }
    inFlight.current = false;
    setBusy(false);
    if (next.kind === "signIn") {
      router.push(next.href);
      return;
    }
    if (next.kind === "age") {
      setAdult(false);
      setAgeOpen(true);
      return;
    }
    if (next.kind === "check") setCheckRound((n) => n + 1);
    setState(next);
  }

  async function copy(display: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(display);
      setCopied(sayAgain("Number copied.", copied));
    } catch {
      setCopied(sayAgain("Couldn't copy. Press and hold the number to copy it.", copied));
    }
  }

  let body: React.JSX.Element;
  if (viewer.kind === "own")
    body = (
      <p className="text-body text-ink-2" data-testid="reveal-own">
        Buyers who are signed in can reveal your number.{" "}
        <TransitionLink
          href="/market/mine"
          prefetch={false}
          direction="forward"
          className="font-semibold underline underline-offset-2"
          data-testid="reveal-own-hide"
        >
          Hide my number
        </TransitionLink>
      </p>
    );
  else if (viewer.kind === "visitor")
    body = (
      <TransitionLink
        href={viewer.signIn}
        prefetch={false}
        className={buttonClasses({ variant: "orbit", block: true })}
        data-testid="reveal-sign-in"
      >
        <Icon icon={Phone} size={18} /> Sign in to reveal number
      </TransitionLink>
    );
  else if (viewer.kind === "staff")
    body = (
      <Line testId="reveal-staff">Shop team and admin accounts can&apos;t contact sellers.</Line>
    );
  else if (refusal) body = <AgeRefused refusal={refusal} testId="reveal-age-refused" />;
  else if (state?.kind === "shown")
    body = (
      <div className="flex flex-col gap-3" data-testid="reveal-shown">
        <a
          href={`tel:${state.number.e164}`}
          className={buttonClasses({ variant: "orbit", block: true })}
          data-testid="reveal-call"
        >
          <Icon icon={Phone} size={18} /> <span>Call {state.number.display}</span>
        </a>
        <button
          type="button"
          className="text-small hit-44 inline-flex items-center gap-1.5 self-start font-semibold underline"
          onClick={() => void copy(state.number.display)}
          data-testid="reveal-copy"
        >
          <Icon icon={Copy} size={16} /> Copy number
        </button>
        {copied ? (
          <p className="text-small text-ink-2" role="status" data-testid="reveal-copied">
            {copied}
          </p>
        ) : null}
      </div>
    );
  else if (state?.kind === "hidden")
    body = (
      <p
        className="text-body text-ink-2 inline-flex items-center gap-2"
        data-testid="reveal-hidden"
      >
        <Icon icon={EyeOff} size={18} /> {REVEAL_MESSAGES.hidden}
      </p>
    );
  else if (state?.kind === "ended")
    body = <Line testId="reveal-ended">{REVEAL_MESSAGES.ended}</Line>;
  else if (state?.kind === "gone") body = <Line testId="reveal-gone">{REVEAL_MESSAGES.gone}</Line>;
  else if (state?.kind === "own") body = <Line testId="reveal-own">{REVEAL_MESSAGES.own}</Line>;
  else if (state?.kind === "limit")
    body = (
      // The day's limit is a fact about today, not a failure: a status line (P4-A close design LOW).
      <Line testId="reveal-limit">{state.message}</Line>
    );
  else
    body = (
      <div className="flex flex-col gap-3">
        {state?.kind === "check" ? (
          <div className="flex flex-col gap-2" data-testid="reveal-check">
            <p className="text-small text-ink-2">{state.message}</p>
            {turnstile ? (
              <turnstile.Turnstile
                key={checkRound}
                action={REVEAL_TURNSTILE_ACTION}
                onToken={(token) => {
                  if (token) void reveal(token);
                }}
              />
            ) : null}
          </div>
        ) : (
          <Button
            block
            variant="orbit"
            loading={busy}
            celebrate={false}
            onPointerDown={preloadAgeSheet}
            onFocus={preloadAgeSheet}
            onClick={() => {
              if (adult) void reveal();
              else setAgeOpen(true);
            }}
            data-testid="reveal-button"
          >
            <Icon icon={Phone} size={18} /> Reveal number
          </Button>
        )}
        {state?.kind === "error" ? (
          <Line testId="reveal-error" alert>
            {state.message}
          </Line>
        ) : null}
      </div>
    );

  return (
    <div className={cardClasses("placed", "flex flex-col gap-3 p-4")} data-testid="reveal-card">
      <h2 className="text-h3">Contact the seller</h2>
      {body}
      {viewer.kind === "customer" && ageCheck ? (
        <ageCheck.AgeSheet
          open={ageOpen}
          onClose={() => {
            setAgeOpen(false);
          }}
          today={viewer.today}
          onConfirmed={() => {
            setAgeOpen(false);
            setAdult(true);
            void reveal();
          }}
          onRefused={(r) => {
            setRefusal(r);
          }}
        />
      ) : null}
    </div>
  );
}
