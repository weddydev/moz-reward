"use client";

import { Megaphone } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { Icon } from "@/components/ui/Icon";
import { toast } from "@/components/ui/Toast";
import { OFFERS_ACCEPTED_EVENT } from "@/lib/push-support";
import { acceptShopMarketingAction } from "./actions";

/**
 * fix-qa-1212 Customer 6 (human, 12 Dec; PECR, COMPLIANCE §3): a member who hasn't opted in to a shop's offers sees
 * the consent question and one clear "Get offers" button. Nothing is on by default: the tap is the consent, recorded
 * with this exact wording (the join sheet's text and version) and source `prompt`. Once given, the card goes; turning
 * it off again is in the notification settings. The wording and its version come from the server render, and the tap
 * sends the version shown: a stale one is refused (CONFLICT) and `router.refresh()` brings the current wording, as the
 * join sheet does (security design L11). A yes also tells the page (`OFFERS_ACCEPTED_EVENT`), whose push explainer
 * then offers notifications. `onNotNow` (the Wallet) adds "Not now".
 */
export function OffersPrompt({
  shopId,
  shopName,
  consent,
  testId = "offers-prompt",
  onNotNow,
}: {
  shopId: string;
  shopName: string;
  /** `MARKETING_CONSENT_VERSION` and `marketingConsentParts(shopName)`, rendered on the server. */
  consent: { version: string; question: string; details: string };
  testId?: string;
  onNotNow?: () => void;
}): React.JSX.Element | null {
  const router = useRouter();
  const [state, setState] = useState<"ask" | "busy" | "done">("ask");
  const { question, details } = consent;
  if (state === "done") return null;

  const accept = async (): Promise<void> => {
    setState("busy");
    const res = await acceptShopMarketingAction({ shopId, consentVersion: consent.version });
    if (res.ok) {
      setState("done");
      window.dispatchEvent(new Event(OFFERS_ACCEPTED_EVENT));
      toast(`You'll get offers from ${shopName}.`, "success");
    } else {
      setState("ask");
      toast(res.error.message, "error");
      // The wording changed since this page was rendered: fetch the current text and ask again.
      if (res.error.code === "CONFLICT") router.refresh();
    }
  };

  return (
    // A shop name of one very long word breaks, in the question and on the button, instead of widening the page.
    <Card
      className="flex min-w-0 flex-col gap-3 p-5 [overflow-wrap:anywhere]"
      data-testid={testId}
      data-shop={shopId}
    >
      <div className="flex items-start gap-3">
        <span className="bg-champagne text-gold-deep flex size-10 shrink-0 items-center justify-center rounded-full">
          <Icon icon={Megaphone} size={20} />
        </span>
        <div className="flex min-w-0 flex-col gap-1">
          <h2 className="text-body font-semibold">{question}</h2>
          <p className="text-small text-ink-2">{details}</p>
        </div>
      </div>
      <div className="flex flex-col gap-2">
        <Button
          variant="orbit"
          size={46}
          loading={state === "busy"}
          onClick={() => void accept()}
          data-testid={`${testId}-accept`}
        >
          <span className="min-w-0 [overflow-wrap:anywhere]">Get offers from {shopName}</span>
        </Button>
        {onNotNow ? (
          <Button
            variant="ghost"
            size={46}
            disabled={state === "busy"}
            onClick={onNotNow}
            data-testid={`${testId}-not-now`}
          >
            Not now
          </Button>
        ) : null}
      </div>
    </Card>
  );
}
