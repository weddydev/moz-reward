"use client";

import { Share2 } from "lucide-react";
import { useRef, useState } from "react";
import { Button, type ButtonSize, type ButtonVariant } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { SignInAgain } from "@/features/auth/SignInAgain";
import type { CardSize, ShareCardKind } from "@/lib/share-cards-base";
import { deliverCard, downloadFile, fetchCardFile, ShareCardFetchError } from "./deliver";

/** What the button says after the click, in its status line (a share needs no words: the sheet showed). */
export const SHARE_CARD_COPY = {
  downloaded: "Card saved to your downloads.",
  failed: "We couldn't make your card just now. Please try again.",
  signedOut: "Please sign in to continue.",
} as const;

/**
 * Share a card (P3-12; DESIGN §11): fetches the PNG of the customer's own reward, ingot or recap and hands it to
 * the share sheet (`navigator.share({ files })`) where the browser can share files, else downloads it. A closed
 * share sheet says nothing. The card starts loading on focus or press (not on hover: every hover would render a PNG
 * on the web process, P3-D close L7), so the share usually runs inside the click's gesture (Safari needs that); if
 * the gesture has expired by then, the card downloads instead.
 */
export function ShareCardButton({
  kind,
  subject,
  size = "portrait",
  variant = "orbit",
  buttonSize = 46,
  children = "Share",
  testId,
}: {
  kind: ShareCardKind;
  subject: string;
  size?: CardSize;
  variant?: ButtonVariant;
  buttonSize?: ButtonSize;
  children?: React.ReactNode;
  testId?: string;
}): React.JSX.Element {
  const card = useRef<Promise<File> | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const [signedOut, setSignedOut] = useState(false);

  const warm = (): Promise<File> => {
    card.current ??= fetchCardFile(kind, subject, size).catch((err: unknown) => {
      card.current = null; // the next press tries again
      throw err;
    });
    return card.current;
  };

  const share = async (): Promise<boolean> => {
    setNote("");
    setSignedOut(false);
    setBusy(true);
    try {
      const file = await warm();
      const done = await deliverCard(file, navigator, downloadFile);
      if (done === "downloaded") setNote(SHARE_CARD_COPY.downloaded);
      return done !== "cancelled";
    } catch (err) {
      // A 401 is an ended session, not a card we couldn't make (P3-D close QA Q3).
      const ended = err instanceof ShareCardFetchError && err.status === 401;
      setSignedOut(ended);
      setNote(ended ? SHARE_CARD_COPY.signedOut : SHARE_CARD_COPY.failed);
      return false;
    } finally {
      setBusy(false);
    }
  };

  return (
    <span className="inline-flex flex-col items-start">
      <Button
        variant={variant}
        size={buttonSize}
        icon={<Icon icon={Share2} size={18} />}
        loading={busy}
        celebrate={false}
        onPointerDown={() => void warm().catch(() => undefined)}
        onFocus={() => void warm().catch(() => undefined)}
        onClick={share}
        data-testid={testId}
      >
        {children}
      </Button>
      <span
        role="status"
        // Always in the page (a live region added or unhidden with its text may not be announced).
        className="text-small text-ink-2 mt-1 empty:mt-0"
        data-testid={testId ? `${testId}-note` : undefined}
      >
        {note}
        {signedOut ? (
          <>
            {" "}
            <SignInAgain base="/sign-in" testId={testId ? `${testId}-sign-in` : undefined} />
          </>
        ) : null}
      </span>
    </span>
  );
}
