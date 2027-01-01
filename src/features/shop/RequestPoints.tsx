"use client";

import { Clock, WifiOff } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { Icon } from "@/components/ui/Icon";
import { toast } from "@/components/ui/Toast";
import { newId } from "@/lib/id";
import { BUTTON } from "@/lib/motion/controls";
import { requestDeclinedText } from "@/lib/request-declined";
import { useHydrated } from "@/lib/use-hydrated";
import { useOnline } from "@/lib/use-online";
import { useUpdateHold } from "@/lib/use-update-hold";
import { requestPointsAction } from "./actions";
import { QUEUE_FLUSH_EVENT, REQUEST_OPEN_TOAST } from "./QueuedRequestSender";
import { REQUEST_REJECTED_EVENT, type RequestRejected } from "./request-hint";
import { browserQueueStorage, enqueueRequest, QUEUE_EVENT, queuedFor } from "./request-queue";
import { RequestLocation, type RequestPosition } from "./RequestLocation";
import { pendingRequestText } from "./view";

/** The reference's toast after a request (Molten `index.html`: `.shop-body .btn-molten`). */
export const REQUEST_SENT_TOAST = "Request sent. The shop will approve it shortly.";
export const REQUEST_QUEUED_TEXT =
  "You’re offline, so your request is saved on this phone. We’ll send it when you’re back online.";
/** The queued card once the phone says it is online again, while the saved tap is on its way (or retrying). */
export const REQUEST_SENDING_TEXT = "You’re back online. Sending your saved request…";
export type OpenRequestView = { status: "pending" | "awaiting_owner"; requestedAt: string };

const tapKey = (): string =>
  typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : newId();

/**
 * "Request points" on the member's shop page (P1-11, PRODUCT §5; Molten reference `.shop-body .btn-molten`:
 * sparks and coins from the press point (coins on every button, human 27 Nov 2026), the label rolls to "Request sent", and a toast). With a request
 * open (pending or awaiting the owner) the page shows its pending state instead; it updates live (the layout's
 * realtime stream refreshes the page on `request_created` and `request_decided`); a rejection is also said in a
 * toast, in the bell's words.
 *
 * Each tap gets one idempotency key; a second tap while the first is on its way does nothing, and a retry sends
 * the same key, so the server makes one request. A tap with no connection is queued on the phone
 * (request-queue.ts) and `QueuedRequestSender` sends it, with the same key, when the phone is back online.
 */
export function RequestPoints({
  shopId,
  shopName,
  open,
  userId,
  country,
}: {
  shopId: string;
  shopName: string;
  open: OpenRequestView | null;
  /** The signed-in customer: a tap queued offline is theirs alone (request-queue.ts). */
  userId: string;
  /** DI-03: the shop's country: "Sent at" is on its clock (none: the UK). */
  country?: string | undefined;
}): React.JSX.Element {
  const router = useRouter();
  const inFlight = useRef(false);
  const online = useOnline();
  const hydrated = useHydrated(); // a tap before React owns the button would be lost (FOLLOWUPS 438)
  const [queued, setQueued] = useState(false);
  useUpdateHold("pending-request", open !== null || queued);
  // After a successful tap the button stays for its label roll before the pending state takes its place.
  const [rolling, setRolling] = useState(false);
  // P4-08 (H2): the position the customer chose to add, for the next request only (never stored on the phone).
  const position = useRef<RequestPosition | null>(null);

  useEffect(() => {
    const read = (): void => {
      setQueued(queuedFor(browserQueueStorage(), userId, shopId, new Date()) !== null);
    };
    read();
    window.addEventListener(QUEUE_EVENT, read);
    window.addEventListener("storage", read);
    return () => {
      window.removeEventListener(QUEUE_EVENT, read);
      window.removeEventListener("storage", read);
    };
  }, [shopId, userId]);

  useEffect(() => {
    const say = (e: Event): void => {
      if ((e as CustomEvent<RequestRejected>).detail.shopId === shopId)
        toast(requestDeclinedText(shopName));
    };
    window.addEventListener(REQUEST_REJECTED_EVENT, say);
    return () => {
      window.removeEventListener(REQUEST_REJECTED_EVENT, say);
    };
  }, [shopId, shopName]);

  // The swap to the pending card follows the Button's own roll (`onRollEnd`, design review M1, P1-C close); this
  // timer is only a fallback for a roll that never ran (the button gone before the answer).
  useEffect(() => {
    if (!rolling) return;
    const t = setTimeout(() => {
      setRolling(false);
    }, BUTTON.labelBackMs + 1000);
    return () => {
      clearTimeout(t);
    };
  }, [rolling]);

  const queue = (key: string, at: string): void => {
    const now = new Date();
    // The queued card (role=status) says it where the button was; no toast repeating it.
    if (enqueueRequest(browserQueueStorage(), { userId, shopId, key, at }, now)) {
      window.dispatchEvent(new Event(QUEUE_EVENT));
    } else {
      toast("You’re offline. Check your connection and try again.", "error");
    }
  };

  async function send(): Promise<boolean> {
    if (inFlight.current) return false;
    inFlight.current = true;
    const key = tapKey();
    const at = new Date().toISOString();
    try {
      if (typeof navigator !== "undefined" && !navigator.onLine) {
        queue(key, at);
        return false;
      }
      let res: Awaited<ReturnType<typeof requestPointsAction>>;
      try {
        const pos = position.current;
        res = await requestPointsAction({
          shopId,
          idempotencyKey: key,
          clientRequestedAt: at,
          ...(pos ? { position: pos } : {}),
        });
      } catch {
        // No answer (offline, dropped connection): keep the tap with its key and send it later.
        queue(key, at);
        return false;
      }
      if (!res.ok) {
        toast(res.error.message, "error");
        return false;
      }
      // Sent: the position went with this one request and is forgotten.
      position.current = null;
      if (res.data.outcome === "open") {
        toast(REQUEST_OPEN_TOAST);
        router.refresh();
        return false;
      }
      setRolling(true);
      toast(REQUEST_SENT_TOAST, "success");
      router.refresh();
      return true;
    } finally {
      inFlight.current = false;
    }
  }

  if (open && !rolling) {
    const text = pendingRequestText(open, shopName, country);
    return (
      <Card
        // A quiet rise where the button was (design review M1): the taller card doesn't just appear.
        // No live region: the toast has just said the request was sent.
        className="stagger-item flex items-start gap-3 p-5"
        data-testid="request-pending"
        data-status={open.status}
      >
        <Icon icon={Clock} className="text-gold-deep mt-1 shrink-0" />
        <div className="flex min-w-0 flex-col gap-1">
          <p className="text-h2">{text.title}</p>
          <p className="text-body text-ink-2" data-testid="request-pending-text">
            {text.body}
          </p>
          <p className="text-small text-ink-2">{text.expiry}</p>
        </div>
      </Card>
    );
  }

  if (queued) {
    return (
      <Card
        className="stagger-item flex items-start gap-3 p-5"
        role="status"
        data-testid="request-queued"
      >
        <Icon icon={online ? Clock : WifiOff} className="text-gold-deep mt-1 shrink-0" />
        <div className="flex min-w-0 flex-col items-start gap-3">
          <div className="flex flex-col gap-1">
            <p className="text-h2">Request saved</p>
            <p className="text-body text-ink-2">
              {online ? REQUEST_SENDING_TEXT : REQUEST_QUEUED_TEXT}
            </p>
          </div>
          {online ? (
            <Button
              size={46}
              variant="orbit"
              onClick={() => {
                window.dispatchEvent(new Event(QUEUE_FLUSH_EVENT));
              }}
            >
              Send now
            </Button>
          ) : null}
        </div>
      </Card>
    );
  }

  return (
    <>
      <Button
        block
        resultLabel="Request sent"
        onClick={send}
        onRollEnd={() => {
          setRolling(false);
        }}
        disabled={!hydrated}
        data-hydrating={hydrated ? undefined : ""}
        data-testid="request-points"
      >
        Request points
      </Button>
      <RequestLocation
        onChange={(p) => {
          position.current = p;
        }}
      />
    </>
  );
}
