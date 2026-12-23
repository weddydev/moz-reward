"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { buttonClasses } from "@/components/ui/button-classes";
import { StepUpDialog } from "@/features/admin/StepUpDialog";
import { isChunkLoadError } from "@/lib/chunk-load";
import { cx } from "@/lib/cx";
import { LAST_OWNER_PASSKEY_MESSAGE } from "@/lib/passkeys";
import { useHydrated } from "@/lib/use-hydrated";
import { networkErrorMessage, thrownErrorMessage } from "./network";
import { removePasskeyAction, stepUpForPasskeyAddAction } from "./passkey-actions";
import { PasskeyStepUpProvider, useWebAuthn } from "./passkey-step-up";

export type PasskeyRow = {
  id: string;
  name: string | null;
  /** "7 Nov 2026", or null when the plugin stored no date. */
  added: string | null;
  /** Synced across the account's devices (iCloud Keychain, Google Password Manager…). */
  synced: boolean;
};

/** A passkey's label: its name, else when it was added. */
const labelOf = (p: PasskeyRow): string =>
  p.name?.trim() || (p.added ? `Passkey added ${p.added}` : "Passkey");

/** The library's terse English becomes ours; our own server messages (step-up, MFA) pass through. */
function addErrorText(error: {
  code?: string | undefined;
  message?: string | undefined;
  status?: number | undefined;
}): string {
  // Our auth hook's refusals (no fresh step-up, no MFA session, Redis down) carry our own wording.
  if ((error.status === 403 || error.status === 503) && error.message) return error.message;
  switch (error.code) {
    case "ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED":
      return "This device already has a passkey for your account.";
    case "ERROR_CEREMONY_ABORTED":
    case "REGISTRATION_CANCELLED":
    case "ERROR_INVALID_DOMAIN":
    case "ERROR_INVALID_RP_ID":
    case "ERROR_PASSTHROUGH_SEE_CAUSE_PROPERTY":
    case "UNKNOWN_ERROR":
      return "No passkey was added. Try again when you're ready.";
    case undefined:
    default:
      return "No passkey was added. Please try again.";
  }
}

/**
 * Passkeys on the staff security page (P5-07 plan row 6; design check HIGH-3). Adding and removing each need a
 * fresh step-up (the authenticator code, or an existing passkey) in the shared "Confirm it's you" dialog; the add
 * ceremony then runs in the browser (user verification required by the server). An admin owner's last passkey has
 * no Remove button: the server refuses it too, and a lost device goes through another owner's 2FA reset.
 * `required`: the admin gate sent an owner without a passkey here, so the page says why and where to go next.
 * No motion: a rarely used, functional screen (as the devices list).
 */
export function PasskeyManager({
  passkeys,
  adminOwner,
  required,
}: {
  passkeys: ReadonlyArray<PasskeyRow>;
  adminOwner: boolean;
  required: boolean;
}): React.JSX.Element {
  const router = useRouter();
  const hydrated = useHydrated();
  const webAuthn = useWebAuthn();
  // Until hydrated the button shows (disabled), so a WebAuthn browser never flashes the "can't" line.
  const supported = !hydrated || webAuthn;
  const [dialog, setDialog] = useState<
    { kind: "add" } | { kind: "remove"; row: PasskeyRow } | null
  >(null);
  const [adding, setAdding] = useState(false);
  const [status, setStatus] = useState<{ tone: "ok" | "error"; text: string } | null>(null);

  const lastOwnerPasskey = adminOwner && passkeys.length <= 1;
  const enrolled = passkeys.length > 0;

  /** After the step-up: the browser's create-a-passkey prompt, then the stored passkey's audit row and email. */
  async function register(): Promise<void> {
    setDialog(null);
    setAdding(true);
    setStatus(null);
    try {
      const { passkeyAuthClient } = await import("@/lib/auth-client-passkey");
      const res = await passkeyAuthClient.passkey.addPasskey({});
      if (res.error) {
        setStatus({ tone: "error", text: addErrorText(res.error) });
        return;
      }
      setStatus({ tone: "ok", text: "Passkey added." });
      router.refresh();
    } catch (err) {
      // The passkey code couldn't be fetched (offline, a deploy replaced it: KI-384): no bug, and trying again helps.
      const text = isChunkLoadError(err) ? networkErrorMessage() : thrownErrorMessage(err);
      setStatus({ tone: "error", text });
    } finally {
      setAdding(false);
    }
  }

  return (
    <PasskeyStepUpProvider hasPasskey={enrolled}>
      <section
        aria-labelledby="passkeys-heading"
        className="flex flex-col gap-4"
        data-testid="passkeys"
        data-hydrating={hydrated ? undefined : ""}
      >
        <h2 id="passkeys-heading" tabIndex={-1} className="text-h3 outline-none">
          Passkeys
        </h2>
        {required && !enrolled ? (
          <p role="alert" className="bg-champagne rounded-md p-3" data-testid="passkey-required">
            Admin owners need a passkey. Add one on this device to open the admin pages.
          </p>
        ) : (
          <p className="text-body text-ink-2">
            Sign in with your fingerprint, face or screen lock instead of a code.
          </p>
        )}
        {required && enrolled ? (
          <Link
            href="/admin"
            className={buttonClasses({ block: true })}
            data-testid="passkey-continue"
          >
            Continue to admin
          </Link>
        ) : null}

        {enrolled ? (
          <ul
            className="border-line divide-line flex flex-col divide-y rounded-md border"
            data-testid="passkey-list"
          >
            {passkeys.map((p) => (
              <li
                key={p.id}
                className="flex flex-wrap items-center gap-3 p-4"
                data-testid="passkey-row"
              >
                <div className="min-w-0 flex-1 basis-48">
                  <p className="flex flex-wrap items-center gap-2 font-semibold wrap-break-word">
                    {labelOf(p)}
                    {p.synced ? <Badge tone="business">Synced</Badge> : null}
                  </p>
                  {p.added && p.name ? (
                    <p className="text-small text-ink-2">Added {p.added}</p>
                  ) : null}
                </div>
                {lastOwnerPasskey ? null : (
                  <Button
                    variant="orbit"
                    size={46}
                    disabled={!hydrated || adding}
                    onClick={() => {
                      setStatus(null);
                      setDialog({ kind: "remove", row: p });
                    }}
                    aria-label={`Remove ${labelOf(p)}`}
                    data-testid="passkey-remove"
                  >
                    Remove
                  </Button>
                )}
              </li>
            ))}
          </ul>
        ) : null}
        {lastOwnerPasskey && enrolled ? (
          <p className="text-small text-ink-2" data-testid="passkey-last-owner">
            {LAST_OWNER_PASSKEY_MESSAGE}
          </p>
        ) : null}

        {supported ? (
          <Button
            variant={enrolled ? "orbit" : "molten"}
            block
            loading={adding}
            disabled={!hydrated}
            onClick={() => {
              setStatus(null);
              setDialog({ kind: "add" });
            }}
            data-testid="passkey-add"
          >
            Add a passkey
          </Button>
        ) : (
          <p className="text-small text-ink-2" data-testid="passkey-unsupported">
            This browser can&apos;t create passkeys. Try another browser or device.
          </p>
        )}

        <p
          role="status"
          aria-live="polite"
          className={cx("empty:sr-only", status?.tone === "error" ? "text-danger" : "text-ink-2")}
          data-testid="passkey-status"
        >
          {status?.text ?? ""}
        </p>
      </section>

      <StepUpDialog
        open={dialog?.kind === "add"}
        description="Adding a passkey lets it sign in to this account. Enter the code from your authenticator app."
        confirm="Confirm and continue"
        testId="passkey-add-step-up"
        verify={(proof) => stepUpForPasskeyAddAction(proof)}
        onClose={() => {
          setDialog(null);
        }}
        onConfirmed={register}
      />
      <StepUpDialog
        open={dialog?.kind === "remove"}
        description="A removed passkey can't sign in to this account any more. Enter the code from your authenticator app."
        confirm="Confirm and remove"
        destructive
        testId="passkey-remove-step-up"
        verify={(proof) =>
          dialog?.kind === "remove"
            ? removePasskeyAction({ passkeyId: dialog.row.id, ...proof })
            : Promise.resolve({ ok: true, data: null })
        }
        onClose={() => {
          setDialog(null);
        }}
        onConfirmed={() => {
          setDialog(null);
          setStatus({ tone: "ok", text: "Passkey removed." });
          router.refresh();
          return Promise.resolve();
        }}
      />
    </PasskeyStepUpProvider>
  );
}
