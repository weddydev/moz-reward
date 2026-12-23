"use client";

import { UserPlus } from "lucide-react";
import { useRouter } from "next/navigation";
import { useId, useRef, useState } from "react";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { Icon } from "@/components/ui/Icon";
import { ResponsiveDialog } from "@/components/ui/ResponsiveDialog";
import { Select } from "@/components/ui/Select";
import { SoftBreaks } from "@/components/ui/SoftBreaks";
import { type Column, Table } from "@/components/ui/Table";
import { TextField } from "@/components/ui/TextField";
import { toast } from "@/components/ui/Toast";
import { networkErrorMessage } from "@/features/auth/network";
import { SettingsCard } from "@/features/settings/SettingsCard";
import { ADMIN_TEAM_ROLES, type AdminTeamRole } from "@/lib/admin-team";
import { useHydrated } from "@/lib/use-hydrated";
import { DESKTOP_QUERY, useMediaQuery } from "@/lib/use-media-query";
import type { ActionResult } from "@/server/actionTemplate";
import {
  changeAdminRoleAction,
  inviteAdminAction,
  removeAdminAction,
  resendAdminInviteAction,
  resetAdminSecondFactorAction,
  revokeAdminInviteAction,
  stepUpForAdminTeamAction,
} from "./actions";
import {
  ROLE_OPTIONS,
  SIGNED_OUT_PATH,
  stepUpCopy,
  type TeamChange,
  type TeamInviteView,
  type TeamMemberView,
  teamSuccessMessage,
} from "./view";
import { ConfirmDialog } from "../customers/ConfirmDialog";
import { PasswordLinkDialog } from "../password-link/PasswordLinkDialog";
import { StepUpDialog } from "../StepUpDialog";

/**
 * The admin Team page (P2-15, PRODUCT §2 + §16; plan docs/phases/P2-15-plan.md §2, §10): admin owner only. Every
 * admin with their role and second factor, the open invites, and the changes an owner makes. A change is sent once
 * as it is: the server answers with its refusal (already on the team, last owner…) before any code is asked for, or
 * with MFA_REQUIRED, which opens "Confirm it's you" for that exact change and sends it again once the code is taken.
 * Revoking an invite needs no code (it only removes access). Your own demotion or removal signs you out.
 */

type Outcome = ActionResult<{ signedOut: boolean }>;

const isRole = (v: string): v is AdminTeamRole =>
  (ADMIN_TEAM_ROLES as readonly string[]).includes(v);

async function send(c: TeamChange): Promise<Outcome> {
  const map = async <T,>(
    p: Promise<ActionResult<T>>,
    signedOut: (d: T) => boolean = () => false,
  ): Promise<Outcome> => {
    const res = await p;
    return res.ok ? { ok: true, data: { signedOut: signedOut(res.data) } } : res;
  };
  switch (c.action) {
    case "invite":
      return map(inviteAdminAction({ email: c.email, role: c.role }));
    case "resend":
      return map(resendAdminInviteAction({ inviteId: c.inviteId }));
    case "role":
      return map(changeAdminRoleAction({ userId: c.userId, role: c.role }), (d) => d.signedOut);
    case "remove":
      return map(removeAdminAction({ userId: c.userId }), (d) => d.signedOut);
    case "reset":
      return map(resetAdminSecondFactorAction({ userId: c.userId }));
  }
}

type DialogKind = "invite" | "manage" | "step-up" | "revoke" | "password-link";

export function TeamBoard({
  members,
  invites,
}: {
  members: TeamMemberView[];
  invites: TeamInviteView[];
}): React.JSX.Element {
  const router = useRouter();
  const [dialog, setDialog] = useState<DialogKind | null>(null);
  const [pending, setPending] = useState<TeamChange | null>(null);
  const [managing, setManaging] = useState<TeamMemberView | null>(null);
  const [revoking, setRevoking] = useState<TeamInviteView | null>(null);
  const [resending, setResending] = useState<string | null>(null);
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteRole, setInviteRole] = useState<AdminTeamRole>("support");

  const nameOf = (c: TeamChange): string =>
    "userId" in c ? (members.find((m) => m.userId === c.userId)?.name ?? "") : "";

  /** Sends one change; the problem to show, or null (saved, or waiting for its step-up). Offline is a problem too. */
  async function run(c: TeamChange): Promise<string | null> {
    let res: Outcome;
    try {
      res = await send(c);
    } catch {
      return networkErrorMessage();
    }
    if (res.ok) {
      setPending(null);
      setDialog(null);
      if (c.action === "invite") setInviteEmail("");
      if (res.data.signedOut) {
        // Your own role changed or you left the team: this session has ended.
        router.push(SIGNED_OUT_PATH);
        return null;
      }
      toast(teamSuccessMessage(c, nameOf(c)), "success");
      router.refresh();
      return null;
    }
    if (res.error.code === "MFA_REQUIRED") {
      setPending(c);
      setDialog("step-up");
      return null;
    }
    return res.error.fieldErrors?.["email"]?.[0] ?? res.error.message;
  }

  async function resend(invite: TeamInviteView): Promise<void> {
    setResending(invite.id);
    try {
      const problem = await run({ action: "resend", inviteId: invite.id });
      if (problem) toast(problem, "error");
    } finally {
      setResending(null);
    }
  }

  const step = pending ? stepUpCopy(pending, nameOf(pending)) : null;

  return (
    <>
      <MembersCard
        members={members}
        onInvite={() => {
          setDialog("invite");
        }}
        onManage={(m) => {
          setManaging(m);
          setDialog("manage");
        }}
      />
      <InvitesCard
        invites={invites}
        resending={resending}
        onResend={(i) => void resend(i)}
        onRevoke={(i) => {
          setRevoking(i);
          setDialog("revoke");
        }}
      />
      <InviteDialog
        open={dialog === "invite"}
        email={inviteEmail}
        role={inviteRole}
        onEmail={setInviteEmail}
        onRole={setInviteRole}
        onClose={() => {
          setDialog(null);
        }}
        submit={() => run({ action: "invite", email: inviteEmail.trim(), role: inviteRole })}
      />
      <ManageDialog
        open={dialog === "manage"}
        member={managing}
        onClose={() => {
          setDialog(null);
        }}
        run={run}
        onPasswordLink={() => {
          setDialog("password-link");
        }}
      />
      {managing ? (
        <PasswordLinkDialog
          key={managing.userId}
          open={dialog === "password-link"}
          onClose={() => {
            setDialog(null);
          }}
          target={{ userId: managing.userId, name: managing.name, shopId: null, role: "admin" }}
        />
      ) : null}
      <StepUpDialog
        open={dialog === "step-up"}
        description={step?.description ?? ""}
        confirm={step?.confirm ?? "Confirm"}
        destructive={step?.destructive ?? false}
        testId="team-step-up"
        verify={(proof) =>
          pending
            ? stepUpForAdminTeamAction({ ...proof, for: pending })
            : Promise.resolve({ ok: true, data: { confirmed: true } })
        }
        onClose={() => {
          setPending(null);
          setDialog(null);
        }}
        onConfirmed={async () => {
          if (!pending) return;
          const problem = await run(pending);
          if (problem) {
            // Back where the change started, with the server's answer (e.g. the team changed meanwhile).
            setDialog(
              pending.action === "invite"
                ? "invite"
                : pending.action === "resend"
                  ? null
                  : "manage",
            );
            toast(problem, "error");
          }
        }}
      />
      <ConfirmDialog
        open={dialog === "revoke"}
        title="Revoke this invite?"
        description={
          revoking
            ? `The link sent to ${revoking.email} stops working. You can invite them again later.`
            : ""
        }
        confirm="Revoke invite"
        destructive
        testId="team-revoke"
        onClose={() => {
          setDialog(null);
        }}
        run={async () => {
          if (!revoking) return null;
          const res = await revokeAdminInviteAction({ inviteId: revoking.id });
          if (!res.ok) return res.error.message;
          setDialog(null);
          toast(`The invite for ${revoking.email} was revoked.`, "success");
          router.refresh();
          return null;
        }}
      />
    </>
  );
}

/** In the table a long name or address is cut short (full text on hover); in the phone list it wraps. */
function MemberName({ m, wrap = false }: { m: TeamMemberView; wrap?: boolean }): React.JSX.Element {
  const fit = wrap ? "[overflow-wrap:anywhere]" : "truncate";
  return (
    <div className="flex min-w-0 flex-col">
      <span className="flex min-w-0 items-center gap-2">
        <span className={`min-w-0 font-semibold ${fit}`} title={wrap ? undefined : m.name}>
          {m.name}
        </span>
        {m.self ? (
          <Badge tone="private" className="shrink-0">
            You
          </Badge>
        ) : null}
      </span>
      <span className={`text-ink-2 ${fit}`} title={wrap ? undefined : m.email}>
        {wrap ? <SoftBreaks text={m.email} /> : m.email}
      </span>
      {m.passwordLink === null ? null : (
        <span className="text-caption text-ink-2" data-testid="team-password-link">
          {m.passwordLink}
        </span>
      )}
    </div>
  );
}

function TwoFactor({ m }: { m: TeamMemberView }): React.JSX.Element {
  return (
    <span className="flex min-w-0 flex-col items-start gap-0.5">
      <Badge tone={m.twoFactor.tone}>
        <span data-testid="team-member-2fa">{m.twoFactor.label}</span>
      </Badge>
      <span className="text-caption text-ink-2">{m.twoFactor.detail}</span>
    </span>
  );
}

function MemberAction({
  m,
  onManage,
}: {
  m: TeamMemberView;
  onManage: (m: TeamMemberView) => void;
}): React.JSX.Element {
  if (!m.active) {
    return <Badge tone="closed">Removed</Badge>;
  }
  // P5-07 (plan row 7): sealed; the break-glass CLI manages it (RUNBOOK "Break-glass account").
  if (m.breakGlass) {
    return (
      <Badge tone="private" data-testid="team-member-break-glass">
        Break-glass
      </Badge>
    );
  }
  return (
    <button
      type="button"
      className="text-small pressable hit-44 font-semibold underline underline-offset-2"
      aria-label={`Manage ${m.name}`}
      onClick={() => {
        onManage(m);
      }}
      data-testid="team-manage-open"
    >
      Manage
    </button>
  );
}

function MembersCard({
  members,
  onInvite,
  onManage,
}: {
  members: TeamMemberView[];
  onInvite: () => void;
  onManage: (m: TeamMemberView) => void;
}): React.JSX.Element {
  const desktop = useMediaQuery(DESKTOP_QUERY);
  const hydrated = useHydrated();
  const columns: ReadonlyArray<Column<TeamMemberView>> = [
    { key: "name", header: "Admin", width: "34%", cell: (m) => <MemberName m={m} /> },
    {
      key: "role",
      header: "Role",
      width: "8rem",
      cell: (m) => (
        <Badge tone={m.role === "owner" ? "featured" : "neutral"}>
          <span data-testid="team-member-role">{m.roleLabel}</span>
        </Badge>
      ),
    },
    { key: "2fa", header: "Two-step", width: "14rem", cell: (m) => <TwoFactor m={m} /> },
    {
      key: "added",
      header: "Added",
      width: "11rem",
      cell: (m) => (
        <span className="flex flex-col">
          <span>{m.added}</span>
          {m.invitedBy ? (
            <span className="text-caption text-ink-2 truncate">by {m.invitedBy}</span>
          ) : null}
        </span>
      ),
    },
    {
      key: "actions",
      header: "Actions",
      width: "7rem",
      cell: (m) => <MemberAction m={m} onManage={onManage} />,
    },
  ];
  const rowAttrs = (m: TeamMemberView) => ({
    "data-testid": "team-member-row",
    "data-user-id": m.userId,
    "data-active": m.active ? "true" : "false",
  });
  return (
    <SettingsCard
      title="Admins"
      description="Everyone who can use the admin console. Each change needs a code from your authenticator app."
      testId="team-members"
      footer={
        <Button
          size={46}
          celebrate={false}
          icon={<Icon icon={UserPlus} size={18} />}
          onClick={onInvite}
          data-testid="team-invite-open"
        >
          Invite an admin
        </Button>
      }
    >
      {desktop ? (
        <Table
          caption="Admin team"
          columns={columns}
          rows={members}
          rowKey={(m) => m.userId}
          rowAttrs={rowAttrs}
        />
      ) : (
        // The server can't know the width, so a desktop gets these cards until React swaps in the table: inert until
        // hydrated, so an early tap waits for the live layout instead of being lost (KI-321).
        <ul
          aria-label="Admin team"
          className="flex flex-col gap-3"
          inert={!hydrated}
          data-hydrating={hydrated ? undefined : ""}
        >
          {members.map((m) => (
            <li
              key={m.userId}
              className="border-line flex flex-col gap-2 border-b pb-3 last:border-b-0 last:pb-0"
              {...rowAttrs(m)}
            >
              <div className="flex items-start justify-between gap-3">
                <MemberName m={m} wrap />
                <Badge tone={m.role === "owner" ? "featured" : "neutral"} className="shrink-0">
                  <span data-testid="team-member-role">{m.roleLabel}</span>
                </Badge>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <TwoFactor m={m} />
                <MemberAction m={m} onManage={onManage} />
              </div>
              <span className="text-caption text-ink-2">
                Added {m.added}
                {m.invitedBy ? ` by ${m.invitedBy}` : ""}
              </span>
            </li>
          ))}
        </ul>
      )}
    </SettingsCard>
  );
}

function InviteActions({
  invite,
  resending,
  onResend,
  onRevoke,
}: {
  invite: TeamInviteView;
  resending: boolean;
  onResend: () => void;
  onRevoke: () => void;
}): React.JSX.Element {
  const link = "text-small pressable hit-44 font-semibold underline underline-offset-2";
  return (
    <span className="flex flex-wrap items-center gap-4">
      <button
        type="button"
        className={link}
        disabled={resending}
        aria-label={`Resend the invite to ${invite.email}`}
        onClick={onResend}
        data-testid="team-invite-resend"
      >
        {resending ? "Resending…" : "Resend"}
      </button>
      <button
        type="button"
        className={`${link} text-danger`}
        aria-label={`Revoke the invite to ${invite.email}`}
        onClick={onRevoke}
        data-testid="team-invite-revoke"
      >
        Revoke
      </button>
    </span>
  );
}

function InvitesCard({
  invites,
  resending,
  onResend,
  onRevoke,
}: {
  invites: TeamInviteView[];
  resending: string | null;
  onResend: (i: TeamInviteView) => void;
  onRevoke: (i: TeamInviteView) => void;
}): React.JSX.Element {
  const desktop = useMediaQuery(DESKTOP_QUERY);
  const hydrated = useHydrated();
  const actions = (i: TeamInviteView) => (
    <InviteActions
      invite={i}
      resending={resending === i.id}
      onResend={() => {
        onResend(i);
      }}
      onRevoke={() => {
        onRevoke(i);
      }}
    />
  );
  const status = (i: TeamInviteView) => (
    <Badge tone={i.status.tone}>
      <span data-testid="team-invite-status">{i.status.label}</span>
    </Badge>
  );
  const columns: ReadonlyArray<Column<TeamInviteView>> = [
    {
      key: "email",
      header: "Email",
      width: "30%",
      cell: (i) => (
        <span className="block truncate" title={i.email}>
          {i.email}
        </span>
      ),
    },
    { key: "role", header: "Role", width: "8rem", cell: (i) => i.roleLabel },
    {
      key: "kind",
      header: "Type",
      width: "9rem",
      cell: (i) => (
        <span className="flex flex-col">
          <span>{i.kindLabel}</span>
          <span className="text-caption text-ink-2">{i.invited}</span>
        </span>
      ),
    },
    { key: "status", header: "Status", width: "15rem", cell: status },
    { key: "actions", header: "Actions", width: "11rem", cell: actions },
  ];
  const rowAttrs = (i: TeamInviteView) => ({
    "data-testid": "team-invite-row",
    "data-invite-id": i.id,
  });
  return (
    <SettingsCard
      title="Open invites"
      description="Invites waiting to be accepted. A join invite lasts 72 hours, a re-enrolment link 24 hours; Resend starts the time again."
      testId="team-invites"
    >
      {invites.length === 0 ? (
        <EmptyState
          title="No open invites"
          message="Invites you send show here until they're accepted."
        />
      ) : desktop ? (
        <Table
          caption="Open invites"
          columns={columns}
          rows={invites}
          rowKey={(i) => i.id}
          rowAttrs={rowAttrs}
        />
      ) : (
        // The server can't know the width, so a desktop gets these cards until React swaps in the table: inert until
        // hydrated, so an early tap waits for the live layout instead of being lost (KI-321).
        <ul
          aria-label="Open invites"
          className="flex flex-col gap-3"
          inert={!hydrated}
          data-hydrating={hydrated ? undefined : ""}
        >
          {invites.map((i) => (
            <li
              key={i.id}
              className="border-line flex flex-col gap-2 border-b pb-3 last:border-b-0 last:pb-0"
              {...rowAttrs(i)}
            >
              <span className="font-semibold">
                <SoftBreaks text={i.email} />
              </span>
              <span className="text-small text-ink-2">
                {i.roleLabel} · {i.kindLabel} · {i.invited}
              </span>
              <div className="flex flex-wrap items-center justify-between gap-3">
                {status(i)}
                {actions(i)}
              </div>
            </li>
          ))}
        </ul>
      )}
    </SettingsCard>
  );
}

function InviteDialog({
  open,
  email,
  role,
  onEmail,
  onRole,
  onClose,
  submit,
}: {
  open: boolean;
  email: string;
  role: AdminTeamRole;
  onEmail: (v: string) => void;
  onRole: (v: AdminTeamRole) => void;
  onClose: () => void;
  submit: () => Promise<string | null>;
}): React.JSX.Element {
  const [error, setError] = useState<string | undefined>();
  const [tries, setTries] = useState(0);
  const [busy, setBusy] = useState(false);
  const formId = useId();
  const field = useRef<HTMLInputElement>(null);

  async function go(): Promise<void> {
    setBusy(true);
    try {
      const problem = await submit();
      if (problem) {
        setError(problem);
        setTries((n) => n + 1);
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <ResponsiveDialog
      open={open}
      onClose={() => {
        setError(undefined);
        onClose();
      }}
      title="Invite an admin"
      description="They get an email with a link that works for 72 hours. They set a password and an authenticator app before they can sign in."
      initialFocus={field}
      footer={
        <Button
          block
          celebrate={false}
          type="submit"
          form={formId}
          loading={busy}
          disabled={email.trim() === ""}
          data-testid="team-invite-confirm"
        >
          Continue
        </Button>
      }
    >
      <form
        id={formId}
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (!busy && email.trim() !== "") void go();
        }}
      >
        <TextField
          ref={field}
          label="Email address"
          type="email"
          inputMode="email"
          autoComplete="off"
          maxLength={254}
          value={email}
          onChange={(e) => {
            onEmail(e.target.value);
            setError(undefined);
          }}
          error={error}
          errorKey={tries}
          data-testid="team-invite-email"
        />
        <Select
          label="Role"
          options={ROLE_OPTIONS}
          value={role}
          onChange={(e) => {
            if (isRole(e.target.value)) onRole(e.target.value);
          }}
          hint={role === "owner" ? "Owners manage the team. Every other owner is told." : undefined}
          data-testid="team-invite-role"
        />
      </form>
    </ResponsiveDialog>
  );
}

function ManageDialog({
  open,
  member,
  onClose,
  run,
  onPasswordLink,
}: {
  open: boolean;
  member: TeamMemberView | null;
  onClose: () => void;
  run: (c: TeamChange) => Promise<string | null>;
  onPasswordLink: () => void;
}): React.JSX.Element {
  const [role, setRole] = useState<AdminTeamRole | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState<TeamChange["action"] | null>(null);
  const [forUser, setForUser] = useState<string | null>(null);

  // A different admin opened: start from their role, with no old answer showing.
  if (member && member.userId !== forUser) {
    setForUser(member.userId);
    setRole(member.role);
    setProblem(null);
  }
  const chosen = role ?? member?.role ?? "support";

  async function go(c: TeamChange): Promise<void> {
    setBusy(c.action);
    setProblem(null);
    try {
      setProblem(await run(c));
    } finally {
      setBusy(null);
    }
  }

  return (
    <ResponsiveDialog
      open={open}
      onClose={() => {
        setProblem(null);
        setForUser(null);
        onClose();
      }}
      title={member ? `Manage ${member.name}` : "Manage admin"}
      description={member ? `${member.email} · ${member.twoFactor.detail}` : undefined}
    >
      {member ? (
        <div className="flex flex-col gap-5" data-testid="team-manage">
          {member.self ? (
            <p className="text-small text-ink-2" data-testid="team-manage-self">
              This is you. Changing your own role or leaving the team signs you out. There must
              always be an admin owner.
            </p>
          ) : null}
          <form
            className="flex flex-col gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              if (!busy && chosen !== member.role) {
                void go({ action: "role", userId: member.userId, role: chosen });
              }
            }}
          >
            <Select
              label="Role"
              options={ROLE_OPTIONS}
              value={chosen}
              onChange={(e) => {
                if (isRole(e.target.value)) setRole(e.target.value);
                setProblem(null);
              }}
              hint={
                member.self
                  ? "A role change signs you out everywhere."
                  : "A role change signs them out everywhere."
              }
              data-testid="team-role-select"
            />
            <Button
              size={46}
              celebrate={false}
              type="submit"
              loading={busy === "role"}
              disabled={chosen === member.role || busy !== null}
              data-testid="team-role-save"
            >
              Change role
            </Button>
          </form>
          <div className="border-line flex flex-col gap-3 border-t pt-4">
            {member.can.passwordLink ? (
              <div className="flex flex-col gap-1">
                <Button
                  size={46}
                  variant="ghost"
                  celebrate={false}
                  disabled={busy !== null}
                  onClick={onPasswordLink}
                  data-testid="team-password-link-open"
                >
                  Send password link
                </Button>
                <span className="text-small text-ink-2">
                  For a forgotten password: they get an email to choose a new one. Two-step stays as
                  it is.
                </span>
              </div>
            ) : null}
            {member.can.reset ? (
              <div className="flex flex-col gap-1">
                <Button
                  size={46}
                  variant="ghost"
                  celebrate={false}
                  loading={busy === "reset"}
                  disabled={busy !== null}
                  onClick={() => go({ action: "reset", userId: member.userId })}
                  data-testid="team-reset"
                >
                  Reset two-step verification
                </Button>
                <span className="text-small text-ink-2">
                  For a lost phone: their app and passkeys stop working and they get a link to set
                  them up again.
                </span>
              </div>
            ) : null}
            <Button
              size={46}
              variant="destructive"
              loading={busy === "remove"}
              disabled={busy !== null}
              onClick={() => go({ action: "remove", userId: member.userId })}
              data-testid="team-remove"
            >
              {member.self ? "Leave the team" : "Remove from team"}
            </Button>
          </div>
          {problem ? (
            <p role="alert" className="text-body text-danger" data-testid="team-manage-error">
              {problem}
            </p>
          ) : null}
        </div>
      ) : null}
    </ResponsiveDialog>
  );
}
