"use client";

import { useId } from "react";
import { Card } from "@/components/ui/Card";
import { SignInAgain } from "@/features/auth/SignInAgain";
import { useHydrated } from "@/lib/use-hydrated";

/**
 * One Settings section (P2-05): a placed card with its heading, a line on what it changes, the fields, and its own
 * save. Each card saves on its own (DECISIONS 1 Dec), so a refusal in one never loses edits in another.
 *
 * The fields and the buttons wait for hydration (KI-137): the fields are React state, so text typed before it was wiped.
 */
export function SettingsCard({
  title,
  description,
  children,
  footer,
  testId,
  signedOut = false,
}: {
  title: string;
  description?: React.ReactNode;
  children: React.ReactNode;
  footer?: React.ReactNode;
  testId: string;
  /** The last save found the session ended (`useSettingsSave().signedOut`): say so with a way back (QA Q3). */
  signedOut?: boolean;
}): React.JSX.Element {
  const id = useId();
  const hydrated = useHydrated();
  const gate = {
    disabled: !hydrated,
    "data-hydrating": hydrated ? undefined : "",
    className: "contents",
  };
  return (
    <section aria-labelledby={id} data-testid={testId}>
      <Card className="flex flex-col gap-4 p-5 sm:p-6">
        <div className="flex flex-col gap-1">
          <h2 id={id} className="text-h3">
            {title}
          </h2>
          {description ? <p className="text-body text-ink-2">{description}</p> : null}
        </div>
        <fieldset {...gate}>{children}</fieldset>
        {signedOut ? (
          <p role="alert" className="text-small text-danger" data-testid="settings-signed-out">
            Please sign in to continue.{" "}
            <SignInAgain base="/staff/sign-in" testId="settings-sign-in" />
          </p>
        ) : null}
        {footer ? (
          <fieldset {...gate}>
            <div className="flex flex-wrap items-center gap-3">{footer}</div>
          </fieldset>
        ) : null}
      </Card>
    </section>
  );
}
