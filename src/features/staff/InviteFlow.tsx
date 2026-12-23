"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useId, useState } from "react";
import { TextField } from "@/components/ui/TextField";
import { primaryButtonClass, secondaryButtonClass } from "@/features/auth/AuthCard";
import { EnrolTotp } from "@/features/auth/EnrolTotp";
import { withNetworkGuard } from "@/features/auth/network";
import { SignOutButton } from "@/features/auth/SignOutButton";
import { authClient } from "@/lib/auth-client";
import { INVITE_PATH, inviteDonePath } from "@/lib/staff-invite";
import { useHydrated } from "@/lib/use-hydrated";
import { acceptInviteAction, holdInviteAction, startInviteAccountAction } from "./invite-actions";

/** Which team the link is for, and whether it invites or re-enrols after a two-step reset (the server's InviteView). */
type InviteTeamView =
  | {
      team: "shop";
      inviteKind: "join" | "reenrol";
      shopName: string;
      role: "owner" | "staff";
      email: string;
    }
  | {
      team: "admin";
      inviteKind: "join" | "reenrol";
      role: "owner" | "support" | "moderator" | "finance";
      email: string;
    };

export type InviteFlowState =
  | { kind: "closed" }
  | ({ kind: "create" | "verify-email" | "enrol" | "sign-in" | "join" } & InviteTeamView)
  | ({ kind: "set-password"; name: string } & InviteTeamView)
  | ({ kind: "other-account"; signedInAs: string } & InviteTeamView);

const ADMIN_ROLE_PHRASE = {
  owner: "an Owner",
  support: "Support",
  moderator: "Moderator",
  finance: "Finance",
} as const;

/** "Join The Copper Kettle", "Join the admin team", "Finish" (re-enrolment). */
function joinLabel(view: InviteTeamView): string {
  if (view.inviteKind === "reenrol") return "Finish";
  return view.team === "shop" ? `Join ${view.shopName}` : "Join the admin team";
}
const BACK_HERE = encodeURIComponent(INVITE_PATH);

/**
 * The staff invite page's steps (P2-04). The token arrives in the link, is moved at once into an HttpOnly cookie
 * (holdInviteAction) and dropped from the address bar, so it never sits in history or a returnTo. Then, by the
 * account behind the invited address: create one (name + password), prove a customer account by email link first,
 * sign in to an existing staff account, or join. A new password leads straight into turning on two-step
 * verification under this invite; joining ends every session, so the last step is signing in with the code.
 */
export function InviteFlow({
  state,
  tokenInUrl,
}: {
  state: InviteFlowState;
  tokenInUrl: string | null;
}): React.JSX.Element {
  const router = useRouter();
  const [held, setHeld] = useState(tokenInUrl === null);
  const [step, setStep] = useState<"form" | "enrol">(state.kind === "enrol" ? "enrol" : "form");

  // No router.refresh() after the hold: the page already rendered this invite's state from the token, and the page
  // segment is keyed by its search params, so a refresh of the token-less URL remounts the form and wipes what the
  // invitee has typed (and, cut short by leaving the page, logs "Failed to fetch RSC payload" on WebKit).
  useEffect(() => {
    if (!tokenInUrl) return;
    let cancelled = false;
    void holdInviteAction({ token: tokenInUrl }).then(() => {
      if (cancelled) return;
      window.history.replaceState(null, "", INVITE_PATH);
      setHeld(true);
    });
    return () => {
      cancelled = true;
    };
  }, [tokenInUrl]);

  if (state.kind === "closed") {
    return (
      <div className="flex flex-col gap-3" data-testid="invite-closed">
        {/* One wording for every link, invite or two-step reset: a closed one says nothing about it (P2-C close QA). */}
        <p className="text-body">
          This link no longer works. Ask the person who invited you, or Moz Rewards, for a new one.
        </p>
        <Link className={secondaryButtonClass} href="/">
          Go to Moz Rewards
        </Link>
      </div>
    );
  }

  const address = (
    <span className="text-ink font-semibold [overflow-wrap:anywhere]">{state.email}</span>
  );
  const reenrol = state.inviteKind === "reenrol";
  const intro = reenrol ? (
    <p className="text-body text-ink-2" data-testid="invite-intro">
      Your two-step verification was reset. Set up your authenticator app again for {address}
      {state.team === "shop" ? (
        <>
          {" "}
          at <span className="text-ink font-semibold">{state.shopName}</span>
        </>
      ) : null}
      .
    </p>
  ) : state.team === "shop" ? (
    <p className="text-body text-ink-2" data-testid="invite-intro">
      You&apos;re invited to join <span className="text-ink font-semibold">{state.shopName}</span>{" "}
      as {state.role === "owner" ? "an owner" : "a member of the team"}, with {address}.
    </p>
  ) : (
    <p className="text-body text-ink-2" data-testid="invite-intro">
      You&apos;re invited to join the{" "}
      <span className="text-ink font-semibold">Moz Rewards admin team</span> as{" "}
      {ADMIN_ROLE_PHRASE[state.role]}, with {address}.
    </p>
  );

  async function join(): Promise<string | null> {
    const res = await acceptInviteAction({});
    if (res.ok) {
      // Joining ended every session (a role change), and a re-enrolment's session isn't MFA-verified: sign in
      // with the password and the code.
      router.push(inviteDonePath(res.data));
      return null;
    }
    if (res.error.code === "REAUTH_REQUIRED") {
      router.push(`/staff/sign-in?returnTo=${BACK_HERE}`);
      return null;
    }
    return res.error.message;
  }

  if (step === "enrol") {
    return (
      <div className="flex flex-col gap-4" data-testid="invite-enrol">
        {intro}
        <EnrolTotp afterEnrol={join} />
      </div>
    );
  }

  switch (state.kind) {
    case "create":
    case "set-password":
      return (
        <div className="flex flex-col gap-4">
          {intro}
          <AccountForm
            email={state.email}
            name={state.kind === "set-password" ? state.name : ""}
            disabled={!held}
            onSignedIn={() => {
              setStep("enrol");
            }}
          />
        </div>
      );
    case "verify-email":
      return (
        <div className="flex flex-col gap-3" data-testid="invite-verify-email">
          {intro}
          <p className="text-body">
            This address already has a Moz Rewards account. Sign in with an email link first, so we
            know it&apos;s yours, then come back here to set a password.
          </p>
          <a className={primaryButtonClass} href={`/sign-in?returnTo=${BACK_HERE}`}>
            Sign in with an email link
          </a>
        </div>
      );
    case "sign-in":
      return (
        <div className="flex flex-col gap-3" data-testid="invite-sign-in">
          {intro}
          <p className="text-body">
            {reenrol
              ? "Sign in with your password first, then connect your authenticator app."
              : "Sign in with your password and authenticator app to accept."}
          </p>
          <a className={primaryButtonClass} href={`/staff/sign-in?returnTo=${BACK_HERE}`}>
            {reenrol ? "Sign in" : "Sign in to accept"}
          </a>
        </div>
      );
    case "join":
      return (
        <JoinButton
          intro={intro}
          label={joinLabel(state)}
          busyLabel={reenrol ? "Finishing…" : "Joining…"}
          join={join}
        />
      );
    case "other-account":
      return (
        <div className="flex flex-col gap-3" data-testid="invite-other-account">
          {intro}
          <p className="text-body">
            You&apos;re signed in as <span className="font-semibold">{state.signedInAs}</span>. Sign
            out, then open the {reenrol ? "link" : "invite link"} from your email again.
          </p>
          <SignOutButton to="/" />
        </div>
      );
    case "enrol":
      // Shown through `step === "enrol"` above; kept here so the switch covers every state.
      return <EnrolTotp afterEnrol={join} />;
  }
}

function JoinButton({
  intro,
  label,
  busyLabel,
  join,
}: {
  intro: React.ReactNode;
  label: string;
  busyLabel: string;
  join: () => Promise<string | null>;
}): React.JSX.Element {
  const hydrated = useHydrated();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="flex flex-col gap-3" data-testid="invite-join">
      {intro}
      <button
        type="button"
        className={primaryButtonClass}
        disabled={!hydrated || busy}
        onClick={() => {
          setBusy(true);
          void join().then((problem) => {
            setError(problem);
            setBusy(false);
          });
        }}
      >
        {busy ? busyLabel : label}
      </button>
      {error ? (
        <p role="alert" className="text-danger text-small">
          {error}
        </p>
      ) : null}
    </div>
  );
}

function AccountForm({
  email,
  name: initialName,
  disabled,
  onSignedIn,
}: {
  email: string;
  name: string;
  disabled: boolean;
  onSignedIn: () => void;
}): React.JSX.Element {
  const hydrated = useHydrated();
  const ids = { name: useId(), password: useId(), confirm: useId(), error: useId() };
  const [name, setName] = useState(initialName);
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [errors, setErrors] = useState<Record<string, string | undefined>>({});
  const [busy, setBusy] = useState(false);

  async function submit(e: React.SubmitEvent<HTMLFormElement>): Promise<void> {
    e.preventDefault();
    if (name.trim() === "") {
      setErrors({ name: "Enter your name." });
      return;
    }
    if (password.length < 12) {
      setErrors({ password: "Use at least 12 characters." });
      return;
    }
    if (password !== confirm) {
      setErrors({ confirm: "The passwords don't match." });
      return;
    }
    setBusy(true);
    setErrors({});
    try {
      const res = await startInviteAccountAction({ name, password });
      if (!res.ok) {
        const f = res.error.fieldErrors ?? {};
        setErrors({
          password: f["password"]?.[0],
          form: f["password"] ? undefined : res.error.message,
        });
        return;
      }
      // Sign in through the normal endpoint (its lockout and limits apply), then turn on the authenticator.
      const signIn = await withNetworkGuard(() => authClient.signIn.email({ email, password }));
      if (!signIn.ok || signIn.value.error) {
        setErrors({
          form: signIn.ok ? "We couldn't sign you in. Please try again." : signIn.message,
        });
        return;
      }
      onSignedIn();
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(e) => void submit(e)}
      noValidate
      data-testid="invite-account"
    >
      <TextField
        id={ids.name}
        label="Your name"
        autoComplete="name"
        value={name}
        onChange={(e) => {
          setName(e.target.value);
        }}
        error={errors["name"]}
        maxLength={80}
      />
      <TextField
        id={ids.password}
        label="Choose a password"
        hint="At least 12 characters."
        type="password"
        autoComplete="new-password"
        value={password}
        onChange={(e) => {
          setPassword(e.target.value);
        }}
        error={errors["password"]}
      />
      <TextField
        id={ids.confirm}
        label="Type it again"
        type="password"
        autoComplete="new-password"
        value={confirm}
        onChange={(e) => {
          setConfirm(e.target.value);
        }}
        error={errors["confirm"]}
      />
      {errors["form"] ? (
        <p id={ids.error} role="alert" className="text-danger text-small">
          {errors["form"]}
        </p>
      ) : null}
      <button type="submit" className={primaryButtonClass} disabled={!hydrated || busy || disabled}>
        {busy ? "Setting up…" : "Continue"}
      </button>
    </form>
  );
}
