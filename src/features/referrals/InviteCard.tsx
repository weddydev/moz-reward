"use client";

import { Copy, Gift, Share2 } from "lucide-react";
import { useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { Icon } from "@/components/ui/Icon";
import { withNetworkGuard } from "@/features/auth/network";
import { SignInAgain } from "@/features/auth/SignInAgain";
import { referralLink } from "@/lib/referral-invite";
import { sayAgain } from "@/lib/say-again";
import { useHydrated } from "@/lib/use-hydrated";
import { inviteCodeAction } from "./actions";
import { inviteBonusLine, inviteShareText } from "./view";

/**
 * "Invite a friend" on the member's shop page (P3-11, PRODUCT §4, §10; extended from the reference: Card, Button and
 * Icon primitives). Shown while the shop is live and has referrals on. The member's own link is the shop's landing
 * page with their code (`/s/<shop>?ref=<code>`); the code is created the first time they ask for it (a tap, never a
 * page view), then shown on every visit. Share opens the system share sheet where there is one; Copy puts the link
 * on the clipboard; the link itself is selectable text, so a long press copies it too.
 */
export function InviteCard({
  shopId,
  shopName,
  shopCode,
  origin,
  bonusGold,
  code: initialCode,
}: {
  shopId: string;
  shopName: string;
  shopCode: string;
  /** The app's public origin (APP_URL), so the link is the same on every device. */
  origin: string;
  bonusGold: number;
  /** The member's code when they already have one. */
  code: string | null;
}): React.JSX.Element {
  const hydrated = useHydrated();
  const [code, setCode] = useState(initialCode);
  const [pending, setPending] = useState(false);
  const [status, setStatus] = useState<{ text: string; error: boolean; signIn?: boolean } | null>(
    null,
  );
  const inFlight = useRef(false);
  const link = code ? referralLink(origin, shopCode, code) : null;
  const canShare = hydrated && typeof navigator.share === "function";

  async function getLink(): Promise<void> {
    if (inFlight.current) return;
    inFlight.current = true;
    setPending(true);
    setStatus(null);
    const res = await withNetworkGuard(() => inviteCodeAction({ shopId }));
    inFlight.current = false;
    setPending(false);
    if (!res.ok) {
      setStatus({ text: res.message, error: true });
      return;
    }
    if (!res.value.ok) {
      setStatus({
        text: res.value.error.message,
        error: true,
        signIn: res.value.error.code === "UNAUTHENTICATED",
      });
      return;
    }
    setCode(res.value.data.code);
  }

  async function share(): Promise<void> {
    if (!link) return;
    try {
      await navigator.share({
        title: shopName,
        text: inviteShareText(shopName, bonusGold),
        url: link,
      });
    } catch (err) {
      // The person closed the share sheet: not an error, nothing to say.
      if (err instanceof DOMException && err.name === "AbortError") return;
      setStatus({ text: "Couldn't share just now. Copy the link instead.", error: true });
    }
  }

  async function copy(): Promise<void> {
    if (!link) return;
    try {
      await navigator.clipboard.writeText(link);
      setStatus({ text: sayAgain("Link copied.", status?.text), error: false });
    } catch {
      const failed = "Couldn't copy. Press and hold the link to copy it.";
      setStatus({ text: sayAgain(failed, status?.text), error: true });
    }
  }

  return (
    <Card className="flex flex-col gap-4 p-5" data-testid="invite-card">
      <div className="flex flex-col gap-1">
        <h2 className="text-h2 flex items-center gap-2">
          <Icon icon={Gift} className="text-gold-deep" /> Invite a friend
        </h2>
        <p className="text-body text-ink-2" data-testid="invite-bonus">
          {inviteBonusLine(bonusGold)}
        </p>
      </div>
      {link ? (
        <>
          <p
            className="text-small border-line bg-surface-2 rounded-xl border px-3 py-2 break-all select-all"
            data-testid="invite-link"
          >
            {link}
          </p>
          <div className="flex flex-wrap gap-3">
            {canShare ? (
              <Button
                size={46}
                icon={<Icon icon={Share2} size={18} />}
                onClick={() => void share()}
                data-testid="invite-share"
              >
                Share invite
              </Button>
            ) : null}
            <Button
              size={46}
              variant={canShare ? "orbit" : "molten"}
              icon={<Icon icon={Copy} size={18} />}
              onClick={() => void copy()}
              data-testid="invite-copy"
            >
              Copy link
            </Button>
          </div>
        </>
      ) : (
        <div>
          <Button
            size={46}
            loading={pending}
            disabled={!hydrated}
            onClick={() => void getLink()}
            data-testid="invite-get"
          >
            Get my invite link
          </Button>
        </div>
      )}
      <p
        role="status"
        // Empty, it takes no room: the negative margin cancels the card's gap (P3-D close design LOW).
        className={`${status?.error ? "text-small text-danger" : "text-small text-ink-2"} empty:-mt-4`}
        data-testid="invite-status"
      >
        {status?.text ?? ""}
        {status?.signIn ? (
          <>
            {" "}
            <SignInAgain base="/sign-in" testId="invite-sign-in" />
          </>
        ) : null}
      </p>
    </Card>
  );
}
