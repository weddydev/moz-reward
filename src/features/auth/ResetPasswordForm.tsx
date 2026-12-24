"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useRef, useState } from "react";
import { TextField } from "@/components/ui/TextField";
import {
  FORGOT_PASSWORD_PATH,
  PASSWORD_CHANGED_PATH,
  PASSWORD_RESET_MESSAGES,
} from "@/lib/password-reset";
import { PASSWORD_LENGTH_MESSAGE, passwordLengthOk } from "@/lib/password-rules";
import { formString, useHydrated } from "@/lib/use-hydrated";
import { primaryButtonClass } from "./AuthCard";
import { thrownErrorMessage } from "./network";
import { completePasswordResetAction } from "./password-reset-actions";
import { PreparingHint } from "./PreparingHint";
import { useLinkToken } from "./use-link-token";

/**
 * Where an emailed password link lands (P5-14, docs/plans/fu-A-pwreset.md rules 6 and 7). Opening it changes nothing;
 * the token goes to the server in the action's body, with the new password. It signs nobody in: the sign-in page says
 * what happened and asks for the new password and the code.
 */
export function ResetPasswordForm(): React.JSX.Element {
  const link = useLinkToken();
  /** The token the server called dead: another link opened in this tab starts afresh. */
  const [dead, setDead] = useState<string | null>(null);
  if (link.kind === "missing") {
    return (
      <NoLink testId="password-link-missing">
        Open the link from your email again. If it no longer works, ask for a new one.
      </NoLink>
    );
  }
  if (link.kind === "broken" || (link.kind === "ready" && link.token === dead)) {
    return (
      <NoLink testId="password-link-dead" focus={link.kind === "ready" || link.replaced}>
        {PASSWORD_RESET_MESSAGES.dead}
      </NoLink>
    );
  }
  const token = link.kind === "ready" ? link.token : null;
  return <NewPassword token={token} onDead={setDead} />;
}

function NoLink({
  testId,
  focus = false,
  children,
}: {
  testId: string;
  /** It replaced the form: someone had just sent it, or opened a broken link over it. */
  focus?: boolean;
  children: React.ReactNode;
}): React.JSX.Element {
  return (
    <>
      <p
        ref={(el) => {
          if (focus) el?.focus();
        }}
        tabIndex={-1}
        role="status"
        className="text-body outline-none"
        data-testid={testId}
      >
        {children}
      </p>
      <Link href={FORGOT_PASSWORD_PATH} prefetch={false} className={primaryButtonClass}>
        Ask for a new link
      </Link>
    </>
  );
}

type Errors = { password?: string | undefined; repeat?: string | undefined; form?: string };

function NewPassword({
  token,
  onDead,
}: {
  /** Null until the page is interactive. */
  token: string | null;
  onDead: (token: string) => void;
}): React.JSX.Element {
  const router = useRouter();
  const hydrated = useHydrated();
  const preparingId = useId();
  const [errors, setErrors] = useState<Errors>({});
  const [tries, setTries] = useState(0);
  const [busy, setBusy] = useState(false);
  const fields = {
    password: useRef<HTMLInputElement>(null),
    repeat: useRef<HTMLInputElement>(null),
  };
  // Synchronous: a fast double submit would otherwise spend the link and then call it dead.
  const inFlight = useRef(false);

  function refuse(on: "password" | "repeat", text: string): void {
    setErrors({ [on]: text });
    fields[on].current?.focus();
  }

  async function save(e: React.SubmitEvent<HTMLFormElement>): Promise<void> {
    e.preventDefault();
    if (inFlight.current || !token) return;
    setTries((n) => n + 1);
    const data = new FormData(e.currentTarget);
    const password = formString(data.get("password"));
    if (!passwordLengthOk(password)) {
      refuse("password", PASSWORD_LENGTH_MESSAGE);
      return;
    }
    if (password !== formString(data.get("repeat"))) {
      refuse("repeat", "The passwords don't match.");
      return;
    }
    inFlight.current = true;
    setErrors({});
    setBusy(true);
    try {
      const res = await completePasswordResetAction({ token, password });
      if (res.ok) {
        router.replace(PASSWORD_CHANGED_PATH);
        return; // still busy: the page is on its way out
      }
      setBusy(false);
      inFlight.current = false;
      const onPassword = res.error.fieldErrors?.["password"]?.[0];
      if (res.error.code === "NOT_FOUND") onDead(token);
      else if (onPassword) refuse("password", onPassword);
      else setErrors({ form: res.error.message });
    } catch (err) {
      setBusy(false);
      inFlight.current = false;
      setErrors({ form: thrownErrorMessage(err) });
    }
  }

  return (
    <>
      <p className="text-ink-2">This signs you out everywhere.</p>
      <form
        method="post"
        onSubmit={(e) => void save(e)}
        className="flex flex-col gap-3"
        noValidate
        data-testid="reset-password-form"
      >
        {/* No maxLength: a password manager's longer one would be cut short without a word. */}
        <TextField
          ref={fields.password}
          label="New password"
          hint={PASSWORD_LENGTH_MESSAGE}
          type="password"
          autoComplete="new-password"
          required
          name="password"
          error={errors.password}
          errorKey={tries}
        />
        <TextField
          ref={fields.repeat}
          label="Type it again"
          type="password"
          autoComplete="new-password"
          required
          name="repeat"
          error={errors.repeat}
          errorKey={tries}
        />
        {errors.form ? (
          <p role="alert" className="text-danger text-sm">
            {errors.form}
          </p>
        ) : null}
        <button
          type="submit"
          className={primaryButtonClass}
          disabled={!hydrated || busy}
          data-hydrating={hydrated ? undefined : ""}
          aria-describedby={hydrated ? undefined : preparingId}
        >
          {busy ? "Saving…" : "Save new password"}
        </button>
        <PreparingHint id={preparingId} hydrated={hydrated} what="Choosing a new password" />
      </form>
    </>
  );
}
