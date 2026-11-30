"use client";

import { Eye } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { formatUkPhone } from "./view";

type Answer = { data?: { phoneE164: string }; error?: { code: string; message: string } };

/**
 * The member's phone number, hidden until someone asks (P2-03, PRODUCT §14). A reveal is a POST to
 * `/api/customers/phone` (a `no-store` answer): the server checks the owner, or staff the owner allowed, counts it
 * against the per-person and per-shop limits and writes one reveal-log row before it opens the number. Nothing is
 * kept: leaving the page hides the number again.
 */
export function PhoneReveal({
  shopId,
  membershipId,
}: {
  shopId: string;
  membershipId: string;
}): React.JSX.Element {
  const [phone, setPhone] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const reveal = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/customers/phone", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ shopId, membershipId }),
        credentials: "same-origin",
        cache: "no-store",
      });
      const body = (await res.json().catch(() => ({}))) as Answer;
      if (res.ok && body.data) {
        setPhone(body.data.phoneE164);
        return;
      }
      setError(
        res.status === 404
          ? "No phone number on file."
          : (body.error?.message ?? "We couldn't show the number. Please try again."),
      );
    } catch {
      setError("You're offline. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  };

  if (phone) {
    return (
      <a
        href={`tel:${phone}`}
        className="font-semibold tabular-nums underline"
        data-testid="customer-phone"
      >
        {formatUkPhone(phone)}
      </a>
    );
  }
  return (
    <span className="flex flex-wrap items-center gap-2">
      <span className="text-ink-2" data-testid="customer-phone-hidden">
        Phone hidden
      </span>
      <Button
        size={46}
        variant="ghost"
        icon={<Icon icon={Eye} size={18} />}
        loading={busy}
        onClick={() => void reveal()}
        data-testid="customer-phone-reveal"
      >
        Reveal
      </Button>
      {error ? (
        <span role="alert" className="text-small text-danger" data-testid="customer-phone-error">
          {error}
        </span>
      ) : null}
    </span>
  );
}
